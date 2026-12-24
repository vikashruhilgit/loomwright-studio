// 2026-12-11 (owner): the Queue tab's live or parked runs, each with its own queue items. One card per run in this
// checkout whose run file is not done and that the kernel still lists (`planRunState`: running, parked or stranded;
// a retired run, or one read from the meta branch, is not here). The card keeps #429's run state and Resume in its head
// (`PlanRunHead`, `PlanRunBody`), then lists the run's items in the owner's order: Done, In progress, Next and Parked
// (`queueItems`), each with its lane (a link to that lane on the Lanes page) and its PRs. Start lives on the Automate
// runs tab, so a card offers no second Start. Its lanes' waiting questions are answered on the card (2026-12-12), with
// the Approvals screen's form over the kernel-held lane cards (`approvals/LaneQuestionAnswer.tsx`). Every run-file and Loomwright value renders as React text only; a PR
// opens only through the app's link allowlist (a plain GitHub pull URL).
import { useLayoutEffect, useState } from "react";
import type { LoomwrightAutomateRun, StudioBridge } from "../../api/contract";
import { Badge } from "../../components/Badge/Badge";
import { openExternalUrl } from "../integrations/actions";
import { safe } from "../settings/model";
import { readAutomateRuns, replyProblem, usePolledRead } from "./cockpit-api";
import { Chevron, Note } from "./parts";
import { PlanRunBody, PlanRunHead } from "./PlanRunStatus";
import type { PlanRunCalls } from "./PlanRunStatus";
import { QUEUE_GROUPS, QUEUE_GROUP_WORDS, planRunState, queueItems } from "./planRun";
import type { PlanRunReads, PlanRunState, QueueItemRow } from "./planRun";
import { laneLink, workspaceLink } from "./route";
import { putOffWords } from "./lane-tries";
import { CopyButton } from "../../components/CopyValue/CopyValue";
import { LaneQuestionAnswers, pendingLaneCards } from "../approvals/LaneQuestionAnswer";
import { useResource } from "../../store/react";

type Run = Extract<LoomwrightAutomateRun, { readonly kind: "run" }>;

/** How many runs the Queue tab reads to find the unfinished ones (newest first; a checkout has one live at a time). */
export const QUEUE_RUNS_READ = 50;

/** The run as a one-run plan it owns, so `planRunState` reads it the way its plan's row does. */
export function runStateOf(run: Run, reads: PlanRunReads): PlanRunState {
  return planRunState({ runs: [{ run_id: run.run_id, status: run.status, origin: run.origin, parallel: run.parallel, waves: run.waves ?? null, own: true }] }, reads);
}

function ItemRow({ api, workspace, runId, row }: { readonly api: StudioBridge; readonly workspace: number; readonly runId: string; readonly row: QueueItemRow }) {
  const { item, lane } = row;
  return (
    <li className="loomwright-item" data-testid="loomwright-queue-item" data-group={row.group} data-check={item.check}>
      <span className="loomwright-mono">{safe(item.path)}</span>
      {item.check === "abandoned" ? <Badge tone="neutral">Abandoned</Badge> : null}
      {lane === null ? null : (
        <span className="loomwright-item-evidence" data-testid="loomwright-queue-item-lane">
          <a className="loomwright-link loomwright-mono" href={laneLink(workspace, runId, lane.lane)}>{`Lane ${safe(lane.lane)}`}</a>
          <span className="loomwright-quiet">{` ${lane.put_off === undefined ? safe(lane.state.replace(/_/g, " ")) : putOffWords(lane.put_off)}${lane.questions > 0 ? ", a question waits" : ""}`}</span>
        </span>
      )}
      {item.prs.length === 0 ? null : (
        <span className="loomwright-item-evidence" data-testid="loomwright-queue-item-prs">
          {item.prs.map((pr) => (
            <span key={pr.url} className="loomwright-copyable">
              <button type="button" className="loomwright-link" title={safe(pr.url)} onClick={() => void openExternalUrl(api, pr.url)}>
                {pr.kind === "wave" ? `Wave PR #${pr.number}` : `PR #${pr.number}`}
              </button>
              <CopyButton value={pr.url} what="PR link" quiet />
            </span>
          ))}
        </span>
      )}
      {item.reason === null ? null : <span className="loomwright-quiet loomwright-item-evidence">{safe(item.reason)}</span>}
      {item.current && item.current_status !== null ? <span className="loomwright-quiet loomwright-item-evidence">{`Now: ${safe(item.current_status)}${item.branch === null ? "" : ` on ${safe(item.branch)}`}`}</span> : null}
    </li>
  );
}

/**
 * The run's lane questions waiting on the owner (2026-12-12), answered on the card with the Approvals screen's form: the
 * kernel-held cards of this run, from the shared approvals read. Nothing while none waits.
 */
function RunQuestions({ api, runId }: { readonly api: StudioBridge; readonly runId: string }) {
  const approvals = useResource("approvals", api);
  const count = pendingLaneCards(approvals?.data?.approvals, runId).length;
  if (count === 0) return null;
  return (
    <section className="loomwright-group" aria-label={`Questions waiting in ${safe(runId)}`} data-testid="loomwright-queue-run-questions">
      <h4 className="loomwright-label">{`Waiting on you (${count})`}</h4>
      <LaneQuestionAnswers api={api} run={runId} />
    </section>
  );
}

function RunCard({ api, workspace, run, state, reads, calls }: { readonly api: StudioBridge; readonly workspace: number; readonly run: Run; readonly state: PlanRunState; readonly reads: PlanRunReads; readonly calls: PlanRunCalls }) {
  const [doneOpen, setDoneOpen] = useState(false);
  const plan = { kind: "plan" as const, origin: run.origin, path: run.source?.value ?? run.run_id, title: run.title, items: [] };
  const lanes = reads.lanes.find((l) => l.parent_run_id === run.run_id)?.lanes ?? [];
  const rows = queueItems(run, lanes);
  return (
    <li className="loomwright-group loomwright-run" data-testid="loomwright-queue-run-card" data-run={run.run_id}>
      <div className="loomwright-plan-head">
        <span className="loomwright-item-main">
          <span>{run.title === "" ? safe(run.run_id) : safe(run.title)}</span>
        </span>
        <PlanRunHead state={state} plan={plan} start={undefined} calls={calls} />
      </div>
      <p className="loomwright-quiet" data-testid="loomwright-queue-run-facts">
        {[run.source === null ? null : safe(run.source.value), `${run.checked} of ${run.items.length} ${run.items.length === 1 ? "item" : "items"} checked off`, run.parallel === null ? null : `${run.parallel} lanes at once`]
          .filter((p): p is string => p !== null)
          .join(" · ")}
        {" · "}
        <a className="loomwright-link" href={`${workspaceLink(workspace, "automate-runs")}?run=${encodeURIComponent(run.run_id)}`}>
          Timeline
        </a>
      </p>
      <PlanRunBody state={state} plan={plan} start={undefined} calls={calls} workspace={workspace} />
      {/* Only on the cards `shown` reports (running or parked): the Lanes rows defer to exactly those, so a question has one form. */}
      {state.kind === "running" || state.kind === "parked" ? <RunQuestions api={api} runId={run.run_id} /> : null}
      {QUEUE_GROUPS.map((group) => {
        const inGroup = rows.filter((r) => r.group === group);
        if (inGroup.length === 0) return null;
        const listId = `loomwright-queue-${run.run_id}-${group}`;
        const open = group !== "done" || doneOpen;
        return (
          <section key={group} className="loomwright-group" aria-label={QUEUE_GROUP_WORDS[group]} data-testid="loomwright-queue-group" data-group={group}>
            {group === "done" ? (
              <button type="button" className="loomwright-group-toggle" aria-expanded={open} aria-controls={listId} onClick={() => setDoneOpen(!doneOpen)}>
                <Chevron />
                {QUEUE_GROUP_WORDS[group]}
                <Badge tone="neutral">{String(inGroup.length)}</Badge>
              </button>
            ) : (
              <h4 className="loomwright-label">{`${QUEUE_GROUP_WORDS[group]} (${inGroup.length})`}</h4>
            )}
            {open ? (
              <ul className="loomwright-items" id={listId} aria-label={`${QUEUE_GROUP_WORDS[group]} in ${safe(run.run_id)}`}>
                {inGroup.map((row, index) => (
                  <ItemRow key={`${row.item.path}-${index}`} api={api} workspace={workspace} runId={run.run_id} row={row} />
                ))}
              </ul>
            ) : null}
          </section>
        );
      })}
      {rows.length === 0 ? <Note>This run's Queue holds no items.</Note> : null}
    </li>
  );
}

/**
 * The live or parked runs of this checkout, each with its items. `onShown` is told which runs a card shows, so the tab
 * drops their separate parked cards (and keeps any whose card is not here).
 */
export function QueueRuns({ api, workspace, pollMs, reads, calls, onShown }: { readonly api: StudioBridge; readonly workspace: number; readonly pollMs: number; readonly reads: PlanRunReads; readonly calls: PlanRunCalls; readonly onShown: (runIds: readonly string[]) => void }) {
  const { read } = usePolledRead(
    `queue-runs:${workspace}`,
    () => readAutomateRuns(api, workspace, 0, QUEUE_RUNS_READ),
    (body) => body.runs.some((r) => r.kind === "run" && r.origin === "checkout" && r.status !== "done"),
    pollMs,
  );
  const page = read.lastOk;
  const cards = (page?.runs ?? [])
    // A lane's run file is one lane of its parent's card, never a card of its own (the kernel nests it; an orphan stays out).
    .filter((r): r is Run => r.kind === "run" && r.origin === "checkout" && r.status !== "done" && (r.lane ?? null) === null)
    .map((run) => ({ run, state: runStateOf(run, reads) }))
    .filter((c) => c.state.kind !== "start");
  const shown = cards.flatMap((c) => (c.state.kind === "running" || c.state.kind === "parked" ? [c.run.run_id] : [])).join("\n");
  // A layout effect, so the tab drops its own control for these runs before the card's form is painted (no frame shows both).
  useLayoutEffect(() => {
    onShown(shown === "" ? [] : shown.split("\n"));
  }, [shown, onShown]);
  return (
    <section className="loomwright-group" aria-label="Live and parked runs" data-testid="loomwright-queue-runs">
      <h3 className="loomwright-label">Live and parked runs</h3>
      {page === undefined ? (
        <Note testId="loomwright-queue-runs-state">
          {read.latest === undefined || read.latest.kind === "ok" ? "Reading this project's runs…" : `The runs can't be read: ${replyProblem("GET /loomwright/workspaces/:id/automate-runs", read.latest)}.`}
        </Note>
      ) : cards.length === 0 ? (
        <p className="loomwright-note" data-testid="loomwright-queue-runs-none">
          {"No run is live or parked in this project. "}
          <a className="loomwright-link" href={workspaceLink(workspace, "automate-runs")}>
            Start one on Automate runs
          </a>
        </p>
      ) : (
        <ul className="loomwright-items" aria-label="Runs in this project">
          {cards.map(({ run, state }) => (
            <RunCard key={run.run_id} api={api} workspace={workspace} run={run} state={state} reads={reads} calls={calls} />
          ))}
        </ul>
      )}
    </section>
  );
}
