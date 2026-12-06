// lq5: starting a page run of `/automate`, shared by every plan row that offers Start (the Automate runs tab's Backlogs
// section and the Queue tab's plan list). A start is the cockpit's `automate` start with exactly
// `{args: ["--backlog", <path>]}` (lq2, D56); the kernel keeps the action's owner-set mode (Manual shows the command,
// Ask raises an approval card, Auto queues the Manager's run). Only a plan doc of this checkout can start
// (`pageRunPlan`): a folder backlog or a plan read from the meta branch says why not. Start is off, with the reason,
// while the project has no Manager. Kernel text renders as React text only.
import { useState } from "react";
import type { LoomwrightActionMode, LoomwrightBacklogPlan, LoomwrightWorkspaceResponse, RunQueueResponse, StudioBridge } from "../../api/contract";
import { Button } from "../../components/Button/Button";
import { safe } from "../settings/model";
import { readManager, replyProblem, startAction, usePolledRead } from "./cockpit-api";
import { effectiveMode } from "./model";
import { actionLink, workspaceLink } from "./route";

/** The cockpit action a page start sends (lq2). */
export const PAGE_RUN_ACTION = "automate";

/** Why `plan` can't be started from the page, or null when it can (the kernel's `pageRunPlan` takes only these). */
export function planStartBlock(plan: Pick<LoomwrightBacklogPlan, "kind" | "origin">): string | null {
  if (plan.kind === "folder") return "A folder backlog can't be started from the page: Start takes a plan doc.";
  if (plan.origin !== "checkout") return "This plan is read from the meta branch, not this checkout, so the page can't start it.";
  return null;
}

/** A page start's refusal in the owner's words; an unknown code is shown escaped, never guessed. */
const START_REFUSALS: Readonly<Record<string, string>> = Object.freeze({
  no_manager_assigned: "This project has no Manager yet. Page runs are the Manager's runs: assign one first.",
  workspace_no_repo: "This folder has no GitHub repo, so a run started here could not open its PR.",
  invalid_backlog: "That plan doc is no longer one of this project's listed plans.",
  invalid_input: "The kernel refused the start's shape.",
  kill_switch_engaged: "Studio is stopped. Resume it first.",
  merge_refused: "The kernel never starts a merge from the page.",
  force_unlock_refused: "The kernel never forces Loomwright's run lock.",
});

export function startRefusalText(error: string, message: string | undefined): string {
  return START_REFUSALS[error] ?? `The kernel refused the start (${safe(error)})${message === undefined ? "" : `: ${safe(message)}`}.`;
}

/** What a Start answered, as the row shows it. */
export type StartShown =
  | { readonly kind: "manual"; readonly text: string }
  | { readonly kind: "ask"; readonly approval: number | null }
  | { readonly kind: "queued"; readonly queueId: number | null; readonly text: string }
  | { readonly kind: "problem"; readonly text: string };

/** The queue id in a page start's outcome (`queued: run queue <id>, <manager>'s run`), or null. */
export function queuedIdOf(outcome: string | null): number | null {
  const m = /run queue (\d+)/.exec(outcome ?? "");
  return m === null ? null : Number(m[1]);
}

/** Why a queued run waits, in words: the kernel's line without its `run_queued:` code. */
export function waitingWords(waiting: string | null): string {
  if (waiting === null) return "Waiting its turn.";
  return `Waiting: ${safe(waiting.replace(/^run_queued:\s*/, ""))}`;
}

/** Where a queued start stands: its position when the queue was read, else that it was queued. */
export function queuedWords(shown: Extract<StartShown, { kind: "queued" }>, queue: RunQueueResponse | undefined): string {
  if (shown.queueId === null) return shown.text;
  if (queue === undefined) return "Queued. See the Queue tab for its place.";
  const row = queue.queued.find((q) => q.queue_id === shown.queueId);
  if (row === undefined) return "Queued; it has already left the queue (started or removed).";
  return `Queued at position ${row.position}${row.waiting === null ? "." : `. ${waitingWords(row.waiting)}`}`;
}

/** What Start does in each mode, said plainly. */
export const MODE_WORDS: Readonly<Record<LoomwrightActionMode, string>> = Object.freeze({
  manual: "Automate is set to Manual for this project, so Start runs nothing: it only shows you the command to run yourself. To have Start queue the Manager's run, set Automate to Ask or Auto.",
  ask: "Automate is set to Ask: each Start first raises an approval card, and the run is queued once you approve it.",
  auto: "Automate is set to Auto: Start queues the Manager's run at once.",
});

/** Whether Start can be used in this project now, and how it behaves: read once per tab, shared by every row. */
export interface StartContext {
  readonly api: StudioBridge;
  readonly workspace: number;
  /** Why no row can start now (no Manager, no `/automate`, still reading), or null. */
  readonly blocked: string | null;
  readonly mode: LoomwrightActionMode | null;
  /** The queue as last read, for "Queued at position N" (absent: the row links to the Queue tab). */
  readonly queue?: RunQueueResponse;
  readonly onStarted?: () => void;
}

/** The tab's start context: the `automate` action's mode and whether the project has a Manager. */
export function useStartContext(api: StudioBridge, workspace: number, data: LoomwrightWorkspaceResponse, pollMs: number): Omit<StartContext, "queue" | "onStarted"> {
  const manager = usePolledRead(`start-manager:${workspace}`, () => readManager(api, workspace), () => false, pollMs);
  const entry = data.actions.find((a) => a.name === PAGE_RUN_ACTION);
  let blocked: string | null = null;
  if (entry === undefined) blocked = "This project's Loomwright install lists no /automate command.";
  else if (manager.read.lastOk === undefined)
    blocked = manager.read.latest === undefined || manager.read.latest.kind === "ok" ? "Reading the Manager…" : `The Manager can't be read: ${replyProblem("GET /loomwright/workspaces/:id/manager", manager.read.latest)}.`;
  else if (manager.read.lastOk.manager === null) blocked = "Start needs a Manager: pick one in Run settings. A page run is the Manager's run.";
  return { api, workspace, blocked, mode: entry === undefined ? null : effectiveMode(entry) };
}

/** The line above a Start list: what Start does in this mode (with a link to change it), or why it is off. */
export function StartNote({ ctx }: { readonly ctx: StartContext }) {
  if (ctx.blocked !== null) {
    return (
      <p className="loomwright-note" data-testid="loomwright-start-why">
        {ctx.blocked}{" "}
        {ctx.blocked.startsWith("Start needs a Manager") ? (
          <a className="loomwright-link" href={workspaceLink(ctx.workspace, "run-settings")}>
            Open Run settings
          </a>
        ) : null}
      </p>
    );
  }
  if (ctx.mode === null) return null;
  return (
    <p className="loomwright-quiet" data-testid="loomwright-start-mode" data-mode={ctx.mode}>
      {MODE_WORDS[ctx.mode]}{" "}
      <a className="loomwright-link" href={actionLink(ctx.workspace, PAGE_RUN_ACTION)}>
        Change it in Actions
      </a>
    </p>
  );
}

/** One plan's Start button and, after a start, what the kernel answered. */
export function StartButton({ ctx, plan }: { readonly ctx: StartContext; readonly plan: Pick<LoomwrightBacklogPlan, "kind" | "origin" | "path" | "title"> }) {
  const [busy, setBusy] = useState(false);
  const [shown, setShown] = useState<StartShown | null>(null);
  const own = planStartBlock(plan);
  const why = own ?? ctx.blocked;
  const name = plan.title === "" ? plan.path.slice(plan.path.lastIndexOf("/") + 1) : plan.title;
  const start = async (): Promise<void> => {
    setBusy(true);
    setShown(null);
    const reply = await startAction(ctx.api, ctx.workspace, PAGE_RUN_ACTION, { args: ["--backlog", plan.path] });
    setBusy(false);
    if (reply.kind === "refused") setShown({ kind: "problem", text: startRefusalText(reply.error, reply.message) });
    else if (reply.kind !== "ok") setShown({ kind: "problem", text: `Nothing started: ${replyProblem("POST …/actions/automate/start", reply)}.` });
    else if (reply.body.mode === "manual") setShown({ kind: "manual", text: safe(reply.body.step) });
    else if (reply.body.run.status === "awaiting_approval") setShown({ kind: "ask", approval: reply.body.run.approval_id });
    else if (reply.body.run.status === "done") setShown({ kind: "queued", queueId: queuedIdOf(reply.body.run.outcome), text: safe(reply.body.run.outcome ?? "Queued.") });
    else setShown({ kind: "problem", text: `The start ended ${safe(reply.body.run.status)}${reply.body.run.outcome === null ? "" : `: ${safe(reply.body.run.outcome)}`}.` });
    ctx.onStarted?.();
  };
  return (
    <span className="loomwright-start" data-testid="loomwright-plan-start" data-plan={plan.path}>
      <Button size="row" variant="secondary" loading={busy} disabled={why !== null} title={why ?? undefined} aria-label={`Start a run of ${safe(name)}`} onClick={() => void start()} data-testid="loomwright-plan-start-button">
        Start
      </Button>
      {own === null ? null : <span className="loomwright-quiet">{own}</span>}
      {shown === null ? null : (
        <span className={shown.kind === "problem" ? "loomwright-problem" : "loomwright-note"} role="status" data-testid="loomwright-plan-start-outcome" data-kind={shown.kind}>
          {shown.kind === "manual" ? `Nothing ran (Automate is Manual). To run it yourself: ${shown.text}` : null}
          {shown.kind === "ask" ? (
            shown.approval === null ? (
              "Waiting on your approval card."
            ) : (
              <a href={`#/approvals/${shown.approval}`} data-testid="loomwright-plan-start-approval">{`Waiting on your approval (#${shown.approval}); once approved it is queued.`}</a>
            )
          ) : null}
          {shown.kind === "queued" ? queuedWords(shown, ctx.queue) : null}
          {shown.kind === "problem" ? shown.text : null}
        </span>
      )}
    </span>
  );
}
