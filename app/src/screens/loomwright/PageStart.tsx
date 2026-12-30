// lq5: starting a page run of `/automate`, shared by every plan row that offers Start (the Runs tab's Plans, D188)
// and by the ticked items of the Requirements tab (D194, `PickedStart.tsx`). A start is the cockpit's `automate` start with exactly
// `{args: ["--backlog", <path>, ...flags]}` (lq2, D56; lq8, D60: the owner's optional `--limit`, `--parallel` and
// `--max-tokens`, under Options, empty meaning Loomwright's default); the kernel keeps the action's owner-set mode (Manual shows the command,
// Ask raises an approval card, Auto queues the Manager's run). A listed plan doc can start whether the page read it
// from this checkout or from the meta branch: in branch mode the plan and its requirements live on the meta branch,
// and `/automate` pulls them into the working tree at the start of the run and syncs them back. A folder backlog
// says why not. Start is off, with the reason, while the project has no Manager. Kernel text renders as React text only.
// D170: when the checkout's live run is a per-PR parallel run that can take more items, the kernel adds the plan's open
// items to it instead of queueing a second run; the row says what was added, or why it couldn't join and was queued.
// That start answers `running` while Loomwright adds the items, so the row reads the start again until it settles.
// D186: a Start in Ask waits on an approval card, usually approved on another screen, so the row follows that start too,
// and picks it up again when the owner comes back: its answer always shows here.
// D175: opening Options reads Loomwright's own `parallel-resolve` once (`GET …/parallel-resolve`): a repo with an
// owner-set lanes-at-once default prefills Parallel with it, and a Parallel left at that value sends no flag (the same
// run). "One item at a time" sends `--parallel 0`, Loomwright's sequential run whatever the default says.
import { useEffect, useId, useRef, useState } from "react";
import type { LoomwrightActionMode, LoomwrightActionRun, LoomwrightActionStartBody, LoomwrightBacklogPlan, LoomwrightWorkspaceResponse, ParallelPrefill, RunQueueResponse, StudioBridge } from "../../api/contract";
import { Button } from "../../components/Button/Button";
import { TextField } from "../../components/Input/Input";
import { safe } from "../settings/model";
import { POLL_MS, readActionRun, readManager, readParallelPrefill, setMode, startAction, usePolledRead } from "./cockpit-api";
import { leftOutOf } from "./ActionCard";
import { effectiveMode } from "./model";
import { actionLink, workspaceLink } from "./route";
import { useKept } from "../../shell/navigation";
import { FailureLine, FailureText } from "../../components/Failure/Failure";
import type { Failure } from "../../components/Failure/failure-model";
import { replyFailed } from "../schedules/model";
import type { FailedReply } from "../../components/Failure/ReadFailure";
import { Unreadable } from "./reads";

/** The cockpit action a page start sends (lq2). */
export const PAGE_RUN_ACTION = "automate";

/** Why `plan` can't be started from the page, or null when it can. A plan doc can, from the checkout or the meta branch; a folder backlog cannot. */
export function planStartBlock(plan: Pick<LoomwrightBacklogPlan, "kind" | "origin">): string | null {
  if (plan.kind === "folder") return "A folder backlog can't be started from the page: Start takes a plan doc.";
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
  // lq8 (D60): lanes inherit the run's credential, so Parallel needs Loomwright runs on the CLI login (Settings, "Loomwright runs bill to").
  parallel_single_item: "Parallel runs only a plan with 2 or more items still to do; leave Parallel empty for this one.",
  parallel_needs_cli_login: "Parallel runs lanes that bill to the run's credential, so Loomwright runs must use the CLI login. Choose it for Loomwright runs in Settings first, or leave Parallel empty.",
  // D175: the kernel asks Loomwright how many lanes a run without --parallel takes, and starts nothing it can't read.
  parallel_zero_unsupported: "This Loomwright is older than One item at a time (Loomwright 18.34.0). Leave Parallel empty instead: on this install that already runs one item at a time.",
  parallel_unresolved: "Studio couldn't read this project's lanes-at-once default from Loomwright, so it started nothing rather than guess. Type a number in Parallel, or tick One item at a time.",
});

/** lq8 (D60): Loomwright's `--parallel` bounds, as the kernel checks them. */
export const PARALLEL_MIN = 1;
export const PARALLEL_MAX = 10;

/** D60 (owner, 2026-12-06): Parallel is offered only for a plan with this many items or more still to do. */
export const PARALLEL_MIN_OPEN_ITEMS = 2;

/**
 * Whether a plan with `items` may run in parallel mode: two or more items still to do, counted as the kernel counts them
 * at the start (`openItemCount`, D186): unticked in the plan, and not stamped done or abandoned in their own file. Pure.
 */
export function parallelOffered(items: readonly Pick<LoomwrightBacklogPlan["items"][number], "checked" | "status">[]): boolean {
  return items.filter((i) => !i.checked && i.status !== "done" && i.status !== "abandoned").length >= PARALLEL_MIN_OPEN_ITEMS;
}

/** The owner's three optional Loomwright flags for a Start, as typed (empty: Loomwright's own default). */
export interface StartFlagsText {
  readonly limit: string;
  readonly parallel: string;
  readonly maxTokens: string;
  /** D175: the owner's "One item at a time": `--parallel 0`, whatever Parallel or the project's default says. */
  readonly sequential?: boolean;
}

export const NO_FLAGS: StartFlagsText = Object.freeze({ limit: "", parallel: "", maxTokens: "" });

/** A positive whole number written plainly (as the kernel's `parseRunFlagArgs` reads it), or undefined. */
function whole(text: string): number | undefined {
  const t = text.trim();
  return /^[1-9]\d{0,14}$/.test(t) ? Number(t) : undefined;
}

/**
 * The words after `--backlog <path>` for `flags` (`--limit`, `--parallel`, `--max-tokens`, each only when set), or each
 * field's problem. No Studio default: an empty field sends nothing (invariant 1). D175: `sequential` sends
 * `--parallel 0`; a Parallel equal to the project's own default (`parallelDefault`, Loomwright's `parallel-resolve`)
 * sends nothing, since Loomwright runs that count anyway. Pure.
 */
export function startFlagArgs(flags: StartFlagsText, parallelDefault: number | null = null): { readonly args: readonly string[] } | { readonly problems: Readonly<Partial<Record<keyof StartFlagsText, string>>> } {
  const problems: Partial<Record<keyof StartFlagsText, string>> = {};
  const args: string[] = [];
  const limit = flags.limit.trim() === "" ? null : whole(flags.limit);
  if (limit === undefined) problems.limit = "A whole number from 1, or empty.";
  else if (limit !== null) args.push("--limit", String(limit));
  const parallel = flags.sequential === true || flags.parallel.trim() === "" ? null : whole(flags.parallel);
  if (flags.sequential === true) args.push("--parallel", "0");
  else if (parallel === undefined || (parallel !== null && parallel > PARALLEL_MAX)) problems.parallel = `A whole number from ${PARALLEL_MIN} to ${PARALLEL_MAX}, or empty.`;
  else if (parallel !== null && parallel !== parallelDefault) args.push("--parallel", String(parallel));
  const maxTokens = flags.maxTokens.trim() === "" ? null : whole(flags.maxTokens);
  if (maxTokens === undefined) problems.maxTokens = "A whole number of tokens, or empty.";
  else if (maxTokens !== null) args.push("--max-tokens", String(maxTokens));
  return Object.keys(problems).length > 0 ? { problems } : { args };
}

/** D175: the Parallel hint, from what Loomwright says a run without --parallel takes here. */
export function parallelHint(prefill: ParallelPrefill | null): string {
  const lanes = `Lanes at once, ${PARALLEL_MIN} to ${PARALLEL_MAX}. What happens to their PRs is set in Settings, under Merging and lanes.`;
  if (prefill?.state === "profile")
    return `${lanes} Filled from this project's default (${prefill.value}, in Settings); empty also runs ${prefill.value}. Tick One item at a time to run them in this checkout one by one.`;
  if (prefill?.state === "unreadable") return `${lanes} Studio couldn't read this project's default from Loomwright now; set a number, or tick One item at a time.`;
  return `${lanes} Empty: one item at a time in this checkout.`;
}

/** The refusals the kernel already words for the owner (D194): which ticked item is in the way, and why. */
const SAID_BY_KERNEL: ReadonlySet<string> = new Set(["items_not_ready", "items_finished"]);

/** This refusal in the page's own words; undefined when it has none and the shared sentence says it. */
export function startRefusalText(error: string, message: string | undefined): string | undefined {
  if (SAID_BY_KERNEL.has(error) && message !== undefined) return safe(message);
  return START_REFUSALS[error];
}

/** What a Start answered, as the row shows it. `leftOut` (D293): the plan's items it did not take, and where they are. */
export type StartShown = StartAnswer & { readonly leftOut?: string };
type StartAnswer =
  | { readonly kind: "manual"; readonly text: string }
  | { readonly kind: "ask"; readonly approval: number | null }
  | { readonly kind: "queued"; readonly queueId: number | null; readonly text: string; readonly why?: string }
  /** D170: the start added the plan's items to the live run (the kernel's words, already plain). */
  | { readonly kind: "added"; readonly text: string }
  /** D170 (2026-12-22): every open item was already in the live run's Queue, so nothing was added or queued. */
  | { readonly kind: "already"; readonly text: string }
  /** `failure`: the press itself failed; without it, a start that ended badly. */
  | { readonly kind: "problem"; readonly text: string; readonly failure?: Failure };

/**
 * A settled page start's run as the row shows it (D170): `added: <words>` is what joined the live run; `queued: run queue
 * <id>, <manager>'s run — <why>` is a run queued behind the live one, with why it couldn't join; a plain `queued:` is as
 * before. Any other status is a problem shown as the kernel wrote it. Pure.
 */
export function startShownOf(run: Pick<LoomwrightActionRun, "status" | "outcome"> & Partial<Pick<LoomwrightActionRun, "args">>): StartShown {
  const answer = answerOf(run);
  const leftOut = run.status === "done" ? leftOutOf(run) : undefined;
  return leftOut === undefined ? answer : { ...answer, leftOut };
}

function answerOf(run: Pick<LoomwrightActionRun, "status" | "outcome">): StartAnswer {
  const outcome = run.outcome ?? "";
  if (run.status === "done" && outcome.startsWith("added: ")) return { kind: "added", text: safe(outcome.slice("added: ".length)) };
  if (run.status === "done" && outcome.startsWith("already: ")) return { kind: "already", text: safe(outcome.slice("already: ".length)) };
  if (run.status === "done") {
    const dash = outcome.indexOf(" — ");
    const why = outcome.startsWith("queued: ") && dash > 0 ? safe(outcome.slice(dash + 3)) : undefined;
    return { kind: "queued", queueId: queuedIdOf(outcome), text: safe(outcome === "" ? "Queued." : outcome), ...(why === undefined || why === "" ? {} : { why }) };
  }
  // The kernel's words for the owner's own Deny; a card that is gone keeps its own.
  if (run.status === "denied" && (outcome === "" || outcome.startsWith("the owner denied it"))) return { kind: "problem", text: "You declined the approval card, so nothing started." };
  // D194: the same refusal, found when an approved card came to start.
  const said = /^([a-z_]+): (.+)$/s.exec(outcome);
  if (said !== null && SAID_BY_KERNEL.has(said[1] as string)) return { kind: "problem", text: safe(said[2] as string) };
  return { kind: "problem", text: `The start ended ${safe(run.status)}${run.outcome === null ? "" : `: ${safe(run.outcome)}`}.` };
}

/**
 * How long a Start that is adding items to a live run is followed: the kernel's add may run up to 10 minutes on a loaded
 * machine (D183, `QUEUE_ADD_TIMEOUT_MS`), so a little longer than that. An add with no answer settles as a queued run
 * whose why says when the kernel tries again; a later try revises the start's outcome, shown in Actions.
 */
export const FOLLOW_START_MS = 660_000;

/** The queue id in a page start's outcome (`queued: run queue <id>, <manager>'s run`), or null. */
export function queuedIdOf(outcome: string | null): number | null {
  const m = /run queue (\d+)/.exec(outcome ?? "");
  return m === null ? null : Number(m[1]);
}

/** Why a queued run waits, in words: the kernel's line without its code. */
export function waitingWords(waiting: string | null): string {
  if (waiting === null) return "Waiting its turn.";
  if (waiting.startsWith("project_busy: ")) return safe(waiting.slice("project_busy: ".length));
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
  manual: "Automate is set to Manual for this project: your own Start queues the Manager's run at once, and Wright or a signal never starts one. To have Wright or a signal start it, set Automate to Ask or Auto.",
  ask: "Automate is set to Ask: each Start first raises an approval card, and the run is queued once you approve it.",
  auto: "Automate is set to Auto: Start queues the Manager's run at once, or adds its items to the running run when that run can take them.",
});

/** Whether Start can be used in this project now, and how it behaves: read once per tab, shared by every row. */
export interface StartContext {
  readonly api: StudioBridge;
  readonly workspace: number;
  /** Why no row can start now (no Manager, no `/automate`, still reading), or null. */
  readonly blocked: string | null;
  /** The failed read behind `blocked`, when that is why. */
  readonly unread?: FailedReply;
  readonly mode: LoomwrightActionMode | null;
  /** The queue as last read, for "Queued at position N" (absent: the row links to the Queue tab). */
  readonly queue?: RunQueueResponse;
  readonly onStarted?: () => void;
  /** How often a running start is read again (D170); default `POLL_MS`. A seam for tests. */
  readonly pollMs?: number;
}

/**
 * D186: this window's starts that have not answered yet, by project and plan. The owner leaves the page to approve a
 * start's card, which unmounts the row; the row reads its start here when it is back.
 */
const UNANSWERED = new Map<string, number>();

/** Forget every unanswered start. A seam for tests. */
export function forgetStarts(): void {
  UNANSWERED.clear();
}

/**
 * Read start `run` every `pollMs` until it settles, then answer with how it shows; null once `live` says the row is
 * gone. While it waits on its approval card or adds items to the live run, `onWaiting` hears of it. The card may wait
 * for as long as the owner likes; the add is followed for at most `FOLLOW_START_MS`.
 */
async function followStart(api: StudioBridge, run: number, pollMs: number, live: () => boolean, onWaiting: (run: LoomwrightActionRun) => void): Promise<StartShown | null> {
  let until: number | null = null;
  for (;;) {
    const reply = await readActionRun(api, run);
    if (!live()) return null;
    if (reply.kind === "ok") {
      const { status } = reply.body.run;
      if (status !== "running" && status !== "awaiting_approval") return startShownOf(reply.body.run);
      onWaiting(reply.body.run);
      if (status === "running") until ??= Date.now() + FOLLOW_START_MS;
    }
    if (until !== null && Date.now() >= until) return { kind: "problem", text: "The start is still adding items to the running run. Its outcome shows in Actions once it settles." };
    await new Promise((done) => setTimeout(done, pollMs));
    if (!live()) return null;
  }
}

/** The tab's start context: the `automate` action's mode and whether the project has a Manager. */
export function useStartContext(api: StudioBridge, workspace: number, data: LoomwrightWorkspaceResponse, pollMs: number): Omit<StartContext, "queue" | "onStarted"> {
  const manager = usePolledRead(`start-manager:${workspace}`, () => readManager(api, workspace), () => false, pollMs);
  const entry = data.actions.find((a) => a.name === PAGE_RUN_ACTION);
  const { latest } = manager.read;
  const unread = entry !== undefined && manager.read.lastOk === undefined && latest !== undefined && latest.kind !== "ok" ? latest : undefined;
  let blocked: string | null = null;
  if (entry === undefined) blocked = "This project's Loomwright install lists no /automate command.";
  else if (manager.read.lastOk === undefined)
    blocked = unread === undefined ? "Reading the Manager…" : "Nothing can start while the Manager can't be read.";
  else if (manager.read.lastOk.manager === null) blocked = "Start needs a Manager: pick one in Settings. A page run is the Manager's run.";
  return { api, workspace, blocked, ...(unread === undefined ? {} : { unread }), mode: entry === undefined ? null : effectiveMode(entry) };
}

/**
 * The line above a Start list: what Start does in this mode (with a link to change it), or why it is off. In Manual it
 * also offers "Ask before each Start": the same `PUT …/modes` the Actions card writes, so "set Automate to Ask" is a
 * button, not homework. The answer's mode shows at once; the workspace's next read carries it to every row.
 */
export function StartNote({ ctx }: { readonly ctx: StartContext }) {
  const [setTo, setSetTo] = useState<{ readonly from: LoomwrightActionMode | null; readonly mode: LoomwrightActionMode } | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<Failure | null>(null);
  if (ctx.unread !== undefined) {
    return (
      <Unreadable latest={ctx.unread} route="GET /loomwright/workspaces/:id/manager">
        {(why) => (
          <p className="loomwright-note" data-testid="loomwright-start-why">
            {`The Manager can't be read: ${why}. Nothing can start until it can.`}
          </p>
        )}
      </Unreadable>
    );
  }
  if (ctx.blocked !== null) {
    return (
      <p className="loomwright-note" data-testid="loomwright-start-why">
        {ctx.blocked}{" "}
        {ctx.blocked.startsWith("Start needs a Manager") ? (
          <a className="loomwright-link" href={workspaceLink(ctx.workspace, "manager")}>
            Open Settings
          </a>
        ) : null}
      </p>
    );
  }
  if (ctx.mode === null) return null;
  // A mode set here holds until the workspace read changes the mode it was set from.
  const mode = setTo !== null && setTo.from === ctx.mode ? setTo.mode : ctx.mode;
  const toAsk = async (): Promise<void> => {
    setBusy(true);
    setProblem(null);
    const reply = await setMode(ctx.api, ctx.workspace, PAGE_RUN_ACTION, "ask");
    setBusy(false);
    if (reply.kind !== "ok") {
      setProblem(replyFailed(reply, { action: "Change how an action starts", request: "PUT /loomwright/workspaces/:id/modes", undone: "nothing was changed", check: "Look at the action before you change it again." }));
      return;
    }
    setSetTo({ from: ctx.mode, mode: reply.body.modes.find((m) => m.action === PAGE_RUN_ACTION)?.mode ?? "ask" });
  };
  return (
    <>
      <p className="loomwright-quiet" data-testid="loomwright-start-mode" data-mode={mode}>
        {MODE_WORDS[mode]}{" "}
        {mode === "manual" ? (
          <>
            <Button size="row" variant="secondary" loading={busy} onClick={() => void toAsk()} data-testid="loomwright-start-to-ask">
              Ask before each Start
            </Button>{" "}
          </>
        ) : null}
        <a className="loomwright-link" href={actionLink(ctx.workspace, PAGE_RUN_ACTION)}>
          Change it in Actions
        </a>
      </p>
      <FailureText failure={problem} className="loomwright-problem" testId="loomwright-start-mode-problem" />
    </>
  );
}

/** One start control: whether it is busy, what the kernel answered, and the press. */
export interface StartControl {
  readonly busy: boolean;
  readonly shown: StartShown | null;
  readonly start: (body: LoomwrightActionStartBody) => Promise<void>;
  /** Take the answer off the screen. */
  readonly clear: () => void;
}

/** Start the project's run and follow it to its answer. `startKey` names what is started, so an unanswered start is found again (`UNANSWERED`). */
export function useStart(ctx: StartContext, startKey: string): StartControl {
  const [busy, setBusy] = useState(false);
  const [shown, setShown] = useState<StartShown | null>(null);
  // D186: the start this row waits on, picked up again after the row was gone (`UNANSWERED`).
  const [following, setFollowing] = useState<number | null>(() => UNANSWERED.get(startKey) ?? null);
  const onStarted = useRef(ctx.onStarted);
  onStarted.current = ctx.onStarted;
  const pollMs = ctx.pollMs ?? POLL_MS;
  useEffect(() => {
    if (following === null) return;
    let live = true;
    const waiting = (run: LoomwrightActionRun): void => {
      // D170: `running` is Loomwright adding the items to the live run.
      setBusy(run.status === "running");
      setShown(run.status === "awaiting_approval" ? { kind: "ask", approval: run.approval_id } : null);
    };
    void followStart(ctx.api, following, pollMs, () => live, waiting).then((answer) => {
      if (answer === null) return;
      UNANSWERED.delete(startKey);
      setFollowing(null);
      setBusy(false);
      setShown(answer);
      onStarted.current?.();
    });
    return () => {
      live = false;
    };
  }, [following, startKey, ctx.api, pollMs]);
  const start = async (body: LoomwrightActionStartBody): Promise<void> => {
    UNANSWERED.delete(startKey);
    setFollowing(null);
    setBusy(true);
    setShown(null);
    const reply = await startAction(ctx.api, ctx.workspace, PAGE_RUN_ACTION, body);
    setBusy(false);
    if (reply.kind !== "ok") {
      const words = reply.kind === "refused" ? startRefusalText(reply.error, reply.message) : undefined;
      const failure = replyFailed(reply, { action: "Start a run", request: "POST /loomwright/workspaces/:id/actions/:action/start", undone: "nothing was started", check: "Look at the runs before you start it again.", refused: () => words });
      setShown({ kind: "problem", text: failure.text, failure });
    }
    else if (reply.body.mode === "manual") setShown({ kind: "manual", text: safe(reply.body.step) });
    else if (reply.body.run.status === "awaiting_approval" || reply.body.run.status === "running") {
      // Read the start again until it settles: the owner's card (D186), then Loomwright's add to the live run (D170).
      const { id, status, approval_id } = reply.body.run;
      if (status === "running") setBusy(true);
      else setShown({ kind: "ask", approval: approval_id });
      UNANSWERED.set(startKey, id);
      setFollowing(id);
    } else setShown(startShownOf(reply.body.run));
    ctx.onStarted?.();
  };
  return { busy, shown, start, clear: () => setShown(null) };
}

/** A start whose press failed: its sentence and the actual error. */
const StartFailed = ({ failure }: { readonly failure: Failure }) => (
  <FailureLine report={failure.report}>
    <span className="loomwright-problem" role="status" data-testid="loomwright-plan-start-outcome" data-kind="problem">
      {failure.text}
    </span>
  </FailureLine>
);

/** What a start answered, in words. */
export function StartOutcome({ shown, queue }: { readonly shown: StartShown | null; readonly queue: RunQueueResponse | undefined }) {
  if (shown === null) return null;
  if (shown.kind === "problem" && shown.failure !== undefined) return <StartFailed failure={shown.failure} />;
  return (
    <span className={shown.kind === "problem" ? "loomwright-problem" : "loomwright-note"} role="status" data-testid="loomwright-plan-start-outcome" data-kind={shown.kind}>
      {shown.kind === "manual" ? `Nothing ran: ${shown.text}` : null}
      {shown.kind === "ask" ? (
        shown.approval === null ? (
          "Waiting on your approval card."
        ) : (
          <a href={`#/approvals/${shown.approval}`} data-testid="loomwright-plan-start-approval">{`Waiting on your approval (#${shown.approval}); once approved it starts, joins the running run, or waits its turn behind it.`}</a>
        )
      ) : null}
      {shown.kind === "queued" ? (shown.why === undefined ? queuedWords(shown, queue) : `Couldn't join the running run: ${shown.why} ${queuedWords(shown, queue)}`) : null}
      {shown.kind === "added" || shown.kind === "already" ? shown.text : null}
      {shown.kind === "problem" ? shown.text : null}
      {shown.leftOut === undefined ? null : <span data-testid="loomwright-plan-start-left-out">{` ${shown.leftOut}`}</span>}
    </span>
  );
}

/** The run options a start carries, as typed; kept with the step, not as a draft (D191): options left over from another visit must not ride along unseen with a fresh Start. */
export interface StartOptions {
  readonly open: boolean;
  readonly setOpen: (open: boolean) => void;
  readonly canParallel: boolean;
  readonly flags: StartFlagsText;
  readonly set: (key: "limit" | "parallel" | "maxTokens", value: string) => void;
  readonly setSequential: (on: boolean) => void;
  readonly parallelShown: string;
  readonly prefill: ParallelPrefill | null;
  /** The words after what is started, or each field's problem. */
  readonly checked: ReturnType<typeof startFlagArgs>;
}

export function useStartOptions(ctx: StartContext, key: string, canParallel: boolean): StartOptions {
  const [open, setOpen] = useKept(`start:${key}:options`, false);
  const [flags, setFlags] = useKept<StartFlagsText>(`start:${key}:flags`, NO_FLAGS);
  // D175: what Loomwright says a run without --parallel takes here, read once when Options opens; the typed Parallel
  // replaces the prefill only once the owner edits it.
  const [prefill, setPrefill] = useState<ParallelPrefill | null>(null);
  const [parallelTouched, setParallelTouched] = useKept(`start:${key}:parallel`, false);
  useEffect(() => {
    if (!open || prefill !== null || !canParallel) return;
    let live = true;
    void readParallelPrefill(ctx.api, ctx.workspace).then((reply) => {
      if (live) setPrefill(reply.kind === "ok" ? reply.body.prefill : { state: "unreadable", why: "it couldn't be read" });
    });
    return () => {
      live = false;
    };
  }, [open, prefill, canParallel, ctx.api, ctx.workspace]);
  const parallelDefault = prefill?.state === "profile" ? prefill.value : null;
  const parallelShown = parallelTouched || parallelDefault === null ? flags.parallel : String(parallelDefault);
  const checked = startFlagArgs(canParallel ? { ...flags, parallel: parallelShown } : { ...flags, parallel: "", sequential: false }, parallelDefault);
  const set: StartOptions["set"] = (field, value) => {
    if (field === "parallel") setParallelTouched(true);
    setFlags({ ...flags, [field]: value });
  };
  return { open, setOpen, canParallel, flags, set, setSequential: (sequential) => setFlags({ ...flags, sequential }), parallelShown, prefill, checked };
}

/** The options' fields. `limitHint` says what an empty Limit means for this start. */
export function StartOptionFields({ options, limitHint = "Items this run processes. Empty: Loomwright's default (5)." }: { readonly options: StartOptions; readonly limitHint?: string }) {
  const { canParallel, flags, parallelShown, prefill } = options;
  const problems = "problems" in options.checked ? options.checked.problems : {};
  const parallelDefault = prefill?.state === "profile" ? prefill.value : null;
  return (
    <span className="loomwright-start-flags" data-testid="loomwright-plan-start-flags">
      <TextField label="Limit" hint={limitHint} inputMode="numeric" value={flags.limit} error={problems.limit} onChange={(e) => options.set("limit", e.target.value)} data-testid="loomwright-start-limit" />
      {canParallel ? (
        <>
          <TextField
            label="Parallel"
            hint={parallelHint(prefill)}
            inputMode="numeric"
            value={flags.sequential === true ? "" : parallelShown}
            disabled={flags.sequential === true}
            error={problems.parallel}
            onChange={(e) => options.set("parallel", e.target.value)}
            data-testid="loomwright-start-parallel"
            data-prefill={parallelDefault === null ? undefined : String(parallelDefault)}
          />
          {prefill === null || prefill.state === "unsupported" ? null : (
            <label data-testid="loomwright-start-sequential-label">
              <input type="checkbox" checked={flags.sequential === true} onChange={(e) => options.setSequential(e.target.checked)} data-testid="loomwright-start-sequential" />{" "}
              One item at a time
            </label>
          )}
        </>
      ) : (
        <span className="loomwright-quiet" data-testid="loomwright-start-parallel-off">Parallel: offered only when the plan has 2 or more items still to do.</span>
      )}
      <TextField label="Max tokens" hint="Loomwright's ceiling for the whole run. Empty: none." inputMode="numeric" value={flags.maxTokens} error={problems.maxTokens} onChange={(e) => options.set("maxTokens", e.target.value)} data-testid="loomwright-start-max-tokens" />
    </span>
  );
}

/** One plan's Start button and, after a start, what the kernel answered. */
export function StartButton({ ctx, plan, label = "Start" }: { readonly ctx: StartContext; readonly plan: Pick<LoomwrightBacklogPlan, "kind" | "origin" | "path" | "title" | "items">; readonly label?: string }) {
  const startKey = `${ctx.workspace}:${plan.path}`;
  const { busy, shown, start } = useStart(ctx, startKey);
  // D60 (owner, 2026-12-06): a single item never runs in parallel mode, so Parallel is offered only with 2+ items to do.
  const options = useStartOptions(ctx, `${startKey}:${label}`, parallelOffered(plan.items));
  const own = planStartBlock(plan);
  const { checked } = options;
  const why = own ?? ctx.blocked ?? ("problems" in checked ? "Fix the run options first." : null);
  // Why Start is off is never only a tooltip (keyboard, touch and screen readers never see `title`). The row's own
  // reason (a folder backlog, the options) shows under the buttons; the project-wide reason is already shown once
  // above the list (StartNote), so the row repeats it only to assistive tech. Either way the button names it.
  const whyId = useId();
  const whyShown = why !== null && why !== ctx.blocked;
  const name = plan.title === "" ? plan.path.slice(plan.path.lastIndexOf("/") + 1) : plan.title;
  return (
    <span className="loomwright-start" data-testid="loomwright-plan-start" data-plan={plan.path}>
      <span className="loomwright-start-actions">
        <Button size="row" variant="secondary" loading={busy} disabled={why !== null} title={why ?? undefined} aria-describedby={why === null ? undefined : whyId} aria-label={label === "Start" ? `Start a run of ${safe(name)}` : `${label} of ${safe(name)}`} onClick={() => ("args" in checked ? void start({ args: ["--backlog", plan.path, ...checked.args] }) : undefined)} data-testid="loomwright-plan-start-button">
          {label}
        </Button>
        {own === null ? (
          <Button size="row" variant="ghost" aria-expanded={options.open} onClick={() => options.setOpen(!options.open)} data-testid="loomwright-plan-start-options">
            {options.open ? "Hide options" : "Options"}
          </Button>
        ) : null}
      </span>
      {why === null ? null : (
        <span id={whyId} className={whyShown ? "loomwright-quiet" : "loomwright-sr-only"} data-testid="loomwright-plan-start-why">
          {why}
        </span>
      )}
      {own === null && options.open ? <StartOptionFields options={options} /> : null}
      <StartOutcome shown={shown} queue={ctx.queue} />
    </span>
  );
}
