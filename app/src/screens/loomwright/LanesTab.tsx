// The Lanes page (`#/loomwright/<id>/lanes?run=<parent run id>`): one kernel-started parallel `/automate` run, one block
// per lane (`GET …/lanes/:run_id`, `kernel/src/loomwright/lane-page.ts`). Each block shows:
//
//   - where the lane stands (the kernel's own `readLanesOf`, the read behind the Tasks card's lane summary) and
//     Loomwright's finer word when it says more;
//   - its step strip (Loomwright's timeline: Pick, Plan, Build, Heal, Drain, Decide, Merge), start time and elapsed;
//   - who acts next on it (D118: the lane, Loomwright's coordinator, the owner, or nobody, from Loomwright's state);
//   - tokens (the kernel's count from the lane's stream logs), the wave PR it goes out in (a wave run only), branch, PR and CI (the kernel's PR tracker,
//     only for a PR it tracks; Loomwright's CI slot when the lane queues for one);
//   - recent progress lines from the lane's newest stream log;
//   - its pending question, answered with the Queue tab's own `QuestionRow` (a scope hold with its `ScopeHoldRow`), through
//     `POST …/lanes/answer`, the one answer path;
//   - Stop: the kernel's `stopLane` (Loomwright's `lane-remove --stop`, never a kill), asked first;
//   - D123: for a lane Loomwright reads stalled (its process gone, its work kept), a "stalled" badge (never the kernel's
//     "stopped"), why in plain words with Loomwright's reason, and Continue: one wake of the run's coordinator through
//     `POST …/lanes/continue`, off while something will move the run anyway. Its Running now row says the same, never
//     the dead session's last log line;
//   - D80: its files (Loomwright's `lane-status --json --scope`) and each open PR into the base that shares one, with
//     Loomwright's conflict grade (`./MergeOverlap.tsx`). Read on a slow timer with its own "Check merges again", never
//     on every poll; without a GitHub connection the page says the open PRs can't be read.
//
// 2026-12-23 (owner): every lane is one row (lane, state, the item's short title, its step, elapsed, PR, Stop) that opens
// to the full block; done and abandoned lanes start folded, the rest open, and Expand all / Collapse all act on every
// lane. The list sorts Working first (what waits on the owner, then what runs, then done, then abandoned), Newest
// first or Oldest first. The page's head is one line: the run, its counts, tokens and lanes at once. What waits on the
// owner shows under it whatever the sort or folds, and so does the run's coordinator while it waits on the owner's
// reply. The pool, Loomwright's slot plan, lanes at once's Change, the coordinator (when it can't be replied to) and
// the merge check fold behind Run details. The workspace card's Lanes link (`&focus=working`) scrolls
// the head into view.
//
// D118: above the lanes, the run's lane pool: a per-PR run (`wave: off`) says each lane's PR merges on its own.
// D173: the pool reads "Running K of N lanes now" from the live lane states and "17 items left: 3 running, 7 waiting
// on files L11 is changing, …"; Loomwright's last fill (`lane-status --json` `fill`) follows as "Loomwright's plan at
// <time>", one line per slot that still holds, in Loomwright's words, saying whether the owner can free it.
//
// Above the lanes, the run's coordinator: its newest session's last message and, once that turn has ended, the Tasks
// card's own reply box (`RunReply`, `POST /automate/paused-runs/:run_id/reply`), which continues that session. The
// kernel refuses it while a run lock is held or a run session is live (never a second coordinator), and says why.
//
// The page and the coordinator block each have Refresh (busy while reading) and the time of their newest good read. A
// read that fails keeps the last good one on show, says why ("took too long" for a slow kernel, never "could not be
// reached"), labels each lane's state with that read's time, and keeps reading until a read lands.
//
// With no `?run=` (2026-12-11, owner), the page shows Running now first: each unfinished run's working lanes with their
// state, step, waiting question, item and newest log line, each lane one click (`&lane=`) from its full block, which
// opens and scrolls into view. A lane's waiting question is answered on its row (2026-12-12): the kernel-held card with
// the Approvals screen's form (`approvals/LaneQuestionAnswer.tsx`), or a link to the lane's block when no card is held. History, the finished runs, follows. Everything from Loomwright
// and the logs renders as React text only; PR links only for github.com URLs. The page never merges, never edits a lane
// or a run file, and the kernel refuses its Stop and its notes to a kernel-started session.
import { useEffect, useId, useRef, useState } from "react";
import type { ReactNode } from "react";
import type { LaneContinueResponse, LaneContinueState, LaneDetail, LaneEnd, LaneGuardOff, LaneGuardOffResponse, LaneNetwork, LaneNetworkRetryResponse, LaneRecheck, LaneRecheckLast, LaneRecheckResponse, LaneParallelResponse, LanesAtOnce, LanesAtOnceLast, LaneFill, LaneFillSlot, LaneLogLine, LanePool, LanePageView, LaneStopResponse, LaneTellState, PausedRunsResponse } from "../../api/contract";
import type { Reply } from "../schedules/model";
import { Badge } from "../../components/Badge/Badge";
import type { BadgeTone } from "../../components/Badge/Badge";
import { Button } from "../../components/Button/Button";
import { printable } from "../approvals/printable";
import { LaneQuestionAnswers, pendingLaneCards } from "../approvals/LaneQuestionAnswer";
import { useResource } from "../../store/react";
import { safe } from "../settings/model";
import { durationText } from "../sessions/model";
import { PowerStrip } from "../power/PowerStrip";
import { SlowedLine, asleepText } from "./slowed";
import { RunReply, SessionReport, canReply, replyToRun, sessionReportHead } from "../tasks/ParkedRunCard";
import { changeLanesAtOnce, continueOneLane, recheckLanePr, relaunchGuardOff, retryLaneNetwork, readLanePage, readLanes, readTellStatus, send, stopOneLane, tellOneLane, usePolledRead } from "./cockpit-api";
import { HeldAnswerLine, PrLink, QuestionRow, ScopeHoldRow, ScopeOutcomeNote, asksOwner, laneWaitsFor, tokenWords } from "./LaneRuns";
import type { ScopeOutcome } from "./LaneRuns";
import { timeText } from "./model";
import { Chevron, Note, ReadNote } from "./parts";
import { foldTries, putOffWords, rowCounts, triesWords } from "./lane-tries";
import type { TabProps } from "./ProjectTabs";
import { laneLink, lanesLink, workspaceLink } from "./route";
import { ClippedValue } from "../../components/CopyValue/CopyValue";
import { countText } from "../../components/format";
import { LaneFiles, OverlapSummary, lanesOverlapOf, useLanesOverlap } from "./MergeOverlap";
import type { LaneOverlap } from "./MergeOverlap";
import { LaneNotes } from "./LaneNotes";
import { Loading, LoadingLine, SkeletonLines } from "../../components/Loader/Loader";
import { navigation, useDraft, useGoneAfterReturn, useKept } from "../../shell/navigation";
import { WORDS } from "../../platform/words";
import { FailureLine } from "../../components/Failure/Failure";
import { type FailedStep, type Failure, asSentence } from "../../components/Failure/failure-model";
import { replyFailed } from "../schedules/model";
import { Unreadable } from "./reads";

/** Where a lane stands, in the owner's words, and its badge tone. */
const KERNEL_STATE: Readonly<Record<string, { readonly words: string; readonly tone: BadgeTone }>> = Object.freeze({
  running: { words: "running", tone: "accent" },
  awaiting_input: { words: "waiting on you", tone: "attention" },
  resuming: { words: "resuming from its answer", tone: "accent" },
  done: { words: "done", tone: "ok" },
  // D168: its work is finished (merged, closed out by its own run file); only the coordinator's close-out is left.
  closing: { words: "finished — Loomwright is closing it out", tone: "ok" },
  abandoned: { words: "abandoned", tone: "neutral" },
  stopped: { words: "stopped", tone: "parked" },
});

/** The CI word of the kernel's PR tracker. */
const CI_WORDS: Readonly<Record<string, string>> = Object.freeze({ green: "passing", pending: "running", failing: "failing", none: "no checks" });

/** A lane's step strip mark per Loomwright step state. */
const STEP_MARK: Readonly<Record<string, string>> = Object.freeze({ done: "✓", active: "●", waiting: "?", held: "‖", trouble: "!", pending: "○" });

/**
 * D123: whether Loomwright reads the lane stalled: its process is gone and its work is kept (`stalled`, or `died`). The
 * kernel's own word for it is "stopped", so the badge says stalled instead, with Loomwright's reason and Continue.
 */
export const laneStalled = (lane: Pick<LaneDetail, "state" | "owner_stop">): boolean => lane.owner_stop == null && (lane.state === "stalled" || lane.state === "died");

/** Whether nothing runs the lane because the owner stopped it: it asks nothing of them, and never reads stalled. */
const stoppedByOwner = (lane: Pick<LaneDetail, "owner_stop">): boolean => lane.owner_stop?.state === "stopped";

/** A lane's state block, right under its head: what is happening and what the owner can do. */
function LaneNow({ tone, children, ...rest }: { readonly tone?: "attention"; readonly children: ReactNode; readonly "data-testid"?: string }) {
  return (
    <div className="lanes-state" data-tone={tone} {...rest}>
      {children}
    </div>
  );
}

/** What the owner rarely needs (Loomwright's own words, the guard-off relaunch), folded in a state block. */
function LaneMore({ children }: { readonly children: ReactNode }) {
  return (
    <details className="lanes-more">
      <summary>Details</summary>
      <div className="lanes-more-body">{children}</div>
    </details>
  );
}

/** What a press on a lane came to; `failure` when it didn't work, for the actual error. */
export interface LaneSaid {
  readonly text: string;
  readonly problem: boolean;
  readonly failure?: Failure;
}

const laneFailed = (failure: Failure): LaneSaid => ({ text: failure.text, problem: true, failure });

function LaneSaidLine({ said, testId, as: Tag = "span", quiet = "loomwright-quiet" }: { readonly said: LaneSaid; readonly testId: string; readonly as?: "span" | "p"; readonly quiet?: string }) {
  return (
    <FailureLine report={said.failure?.report}>
      <Tag className={said.problem ? "loomwright-problem" : quiet} role={said.problem ? "alert" : "status"} data-testid={testId}>
        {said.text}
      </Tag>
    </FailureLine>
  );
}

/** D123: what Continue said, by the kernel's answer. */
function continueSaid(lane: string, reply: Reply<LaneContinueResponse>): LaneSaid {
  if (reply.kind === "ok") {
    if (reply.body.outcome === "started") return { text: `${safe(lane)} is running again.`, problem: false };
    if (reply.body.outcome === "waiting") return { text: `${safe(lane)} starts by itself once this ${WORDS.computer} has room for it.`, problem: false };
    return reply.body.outcome === "queued"
      ? { text: `Continuing ${safe(lane)}: the run's coordinator was woken and picks it up.`, problem: false }
      : { text: `A resume of this run was already on its way; it picks ${safe(lane)} up.`, problem: false };
  }
  return laneFailed(replyFailed(reply, { action: "Continue a lane", request: "POST /loomwright/workspaces/:id/lanes/continue", undone: "nothing was continued", check: "Read the lane before you press it again." }));
}

/**
 * D123: Continue on a stalled lane: one click, no confirm (it only wakes the run's coordinator, which Loomwright drives).
 * Off, with the kernel's reason, while something will move the run anyway (a coordinator working, a resume queued, a
 * kernel step running). The kernel checks again and refuses a second wake. `quiet`: on a lane the owner stopped
 * themselves it is offered, never pressed on them.
 */
export function ContinueLane({ api, workspace, parentRunId, lane, state, onContinued, quiet = false }: { readonly quiet?: boolean; readonly api: TabProps["api"]; readonly workspace: number; readonly parentRunId: string; readonly lane: string; readonly state: LaneContinueState; readonly onContinued: () => void }) {
  const [busy, setBusy] = useState(false);
  const [said, setSaid] = useState<LaneSaid | null>(null);
  const go = async (): Promise<void> => {
    setBusy(true);
    const reply = await continueOneLane(api, workspace, { parent_run_id: parentRunId, lane });
    setBusy(false);
    setSaid(continueSaid(lane, reply));
    onContinued();
  };
  const coming = state.state === "coming";
  return (
    <span className="lanes-continue" data-testid="lanes-continue" data-state={state.state}>
      <Button size="row" variant={quiet ? "secondary" : "primary"} loading={busy} disabled={busy || coming || (said !== null && !said.problem)} onClick={() => void go()} data-testid="lanes-continue-button">
        {`Continue ${safe(lane)}`}
      </Button>
      {said !== null ? (
        <LaneSaidLine said={said} testId="lanes-continue-said" />
      ) : coming && state.why !== null ? (
        <span className="loomwright-quiet" data-testid="lanes-continue-why">
          {quiet ? "Off while the run is busy." : safe(state.why)}
        </span>
      ) : null}
    </span>
  );
}

/** Whether a lane's work is over for the owner: removed (done), closing out (D168), or abandoned. Nothing to stop or tell. */
const laneFinished = (state: LaneDetail["kernel_state"]): boolean => state === "done" || state === "closing" || state === "abandoned";

/** Whether the lane may still be stopped: on the table and neither finished (D168: closing included) nor abandoned. */
function stoppable(lane: LaneDetail, settled: boolean): boolean {
  return !settled && lane.kernel_state !== null && !laneFinished(lane.kernel_state);
}

/** Whether `text` is Loomwright's or GitHub's "merged", in any case. */
const isMerged = (text: string | null): boolean => text !== null && text.toLowerCase() === "merged";

/**
 * D168: whether what was read says the lane's PR merged: Loomwright's `merged`, or its `done` for a lane with a PR
 * (Loomwright counts a `done` lane as landed: closed out after its merge), the PR state, or its built wave's state.
 */
const laneMerged = (lane: Pick<LaneDetail, "state" | "pr" | "pr_state" | "wave">): boolean =>
  isMerged(lane.state) || (lane.state === "done" && lane.pr !== null) || isMerged(lane.pr_state) || (lane.wave !== null && lane.wave.pr !== null && isMerged(lane.wave.state));

/**
 * Whether a lane is completed, so it shows as one line until the owner opens it: done (Loomwright removed it),
 * closing (D168: its work finished, its close-out still to run), abandoned, or not working with its PR merged. A lane with a pending question never is: the owner must see it.
 */
export function laneCompleted(lane: Pick<LaneDetail, "kernel_state" | "state" | "pr_state" | "questions">): boolean {
  if (lane.questions.length > 0) return false;
  if (laneFinished(lane.kernel_state)) return true;
  if (lane.kernel_state === "running" || lane.kernel_state === "awaiting_input" || lane.kernel_state === "resuming") return false;
  return isMerged(lane.pr_state) || isMerged(lane.state);
}

/** Milliseconds of an ISO time, NaN when it does not parse. */
const ms = (iso: string | null): number => (iso === null ? Number.NaN : new Date(iso).getTime());

/** The lane's elapsed time: start to end, or to now while it is in flight. */
export function laneElapsed(lane: Pick<LaneDetail, "started_at" | "ended_at" | "kernel_state" | "holds" | "owner_stop" | "asleep">, now: number): string {
  const start = ms(lane.started_at);
  if (!Number.isFinite(start)) return "—";
  let end = ms(lane.ended_at);
  if (!Number.isFinite(end) && lane.owner_stop?.state === "stopped") end = ms(lane.owner_stop.at);
  if (!Number.isFinite(end)) {
    const live = lane.kernel_state === "running" || lane.kernel_state === "awaiting_input" || lane.kernel_state === "resuming";
    if (!live) return "—";
    end = now;
  }
  const waited = heldMs(lane.holds, start, end);
  // The hours a lane sat held (a scope re-gate, a Serialize behind another lane) are not work: shown apart, from the
  // lane's own recorded holds, and the whole span when they can't be read.
  // D222: nor are the hours the Mac slept, which its details show as "Mac asleep".
  const asleep = lane.asleep?.working_ms ?? 0;
  const working = durationText(Math.max(0, end - start - waited - asleep));
  return waited > 0 ? `working ${working} · waited ${durationText(waited)}` : asleep > 0 ? `working ${working}` : working;
}

/** How long `holds` overlap `[start, end]`, each open hold counted to `end`; 0 for none or unread. */
function heldMs(holds: LaneDetail["holds"], start: number, end: number): number {
  let sum = 0;
  for (const h of holds ?? []) {
    const from = Math.max(ms(h.from), start);
    const to = Math.min(h.to === null ? end : ms(h.to), end);
    if (Number.isFinite(from) && Number.isFinite(to) && to > from) sum += to - from;
  }
  return Math.min(sum, end - start);
}

/**
 * The wave line of a wave run's lane (D118: what the lane's work goes out in, never "being worked now"): `Wave 2
 * (open)` for a built wave, `Wave 3, whose PR is not built yet` for the wave its lanes still work on. A per-PR run's lanes have
 * no wave (Loomwright reports none), so the page shows no wave line for them.
 */
export function waveText(wave: LaneDetail["wave"]): string | null {
  if (wave === null) return null;
  const name = wave.wave === null ? "A wave" : `Wave ${wave.wave}`;
  if (wave.state === "working") return `${name}, whose PR is not built yet`;
  return `${name}${wave.state === null ? "" : ` (${safe(wave.state)})`}`;
}

/** D118: `Running 2 of 3 lanes`, Loomwright's own count from its last fill. */
export function fillHead(fill: LaneFill): string {
  return `Running ${fill.running} of ${fill.max} ${fill.max === 1 ? "lane" : "lanes"}`;
}

/** D118: one slot's line, Loomwright's words: `Slot 2: <reason> (you can free it: <fix>)` or `(clears when: <fix>)`. */
export function fillSlotText(slot: LaneFillSlot): string {
  const fix = slot.fix === null ? "" : slot.fixable ? ` (you can free it: ${safe(slot.fix)})` : ` (clears when: ${safe(slot.fix)})`;
  return `Slot ${slot.slot}: ${safe(slot.text)}${fix}`;
}

/**
 * D173: the pool's head from the live lane states: `Running 3 of 5 lanes`, or `3 lanes running` when the run's limit
 * doesn't read. Never Loomwright's fill record's own K, which is written only at a fill and goes stale.
 */
export function poolHead(pool: LanePool): string {
  if (pool.max === null) return `${pool.running} ${pool.running === 1 ? "lane" : "lanes"} running`;
  return `Running ${pool.running} of ${pool.max} ${pool.max === 1 ? "lane" : "lanes"}`;
}

/** D173: `17 items left: 3 running, 7 waiting on files L11 is changing, …`, or that the queue is empty. */
export function poolQueueText(queue: NonNullable<LanePool["queue"]>): string {
  if (queue.left === 0) return "No item is left in the queue.";
  const parts = queue.groups.map((g) => `${g.count} ${safe(g.words)}`);
  return `${queue.left} ${queue.left === 1 ? "item" : "items"} left: ${parts.join(", ")}.`;
}

/** D173: the label of Loomwright's last fill record, which the pool now shows as its plan at that time. */
export function planHead(pool: LanePool): string {
  const at = pool.plan_at === null ? "Loomwright's plan" : `Loomwright's plan at ${timeText(pool.plan_at)}`;
  const dropped = pool.dropped === 0 ? "" : ` (${pool.dropped} of its slots left out: their items run or started since)`;
  return `${at}, for the slots it found free then${dropped}:`;
}

/**
 * D118, D173: the run's lane pool above its lanes. A per-PR run says its lane PRs merge on their own. The pool leads
 * with the lanes running now (the live lane states, the same read as each lane below) and every queued item grouped by
 * why it waits. Loomwright's last fill record follows as its plan at that time, without the slots that no longer hold:
 * Loomwright writes it only when it fills its slots, so lanes that start later never rewrite it. An older kernel sends
 * no `pool`, and the page shows the record as before. Nothing is shown that Loomwright and the kernel did not report.
 */
function LanePool({ run }: { readonly run: LanePageView }) {
  const fill = run.fill ?? null;
  const pool = run.pool ?? null;
  if (run.mode !== "per_pr" && fill === null && pool === null) return null;
  return (
    <div className="loomwright-area" data-testid="lanes-pool">
      {run.mode === "per_pr" ? <p data-testid="lanes-mode">Each lane's PR merges on its own: this run builds no wave PR.</p> : null}
      {pool !== null ? (
        <>
          <p data-testid="lanes-fill">
            <strong>{poolHead(pool)}</strong>
            <span className="loomwright-quiet">{" now"}</span>
          </p>
          {pool.queue === null ? null : <p data-testid="lanes-queue">{poolQueueText(pool.queue)}</p>}
          {pool.slots.length === 0 ? null : (
            <>
              <p className="loomwright-quiet" data-testid="lanes-plan-head">
                {planHead(pool)}
              </p>
              <ul className="loomwright-items" aria-label="Loomwright's plan for its free slots">
                {pool.slots.map((sl) => (
                  <li key={sl.slot} className="loomwright-item" data-testid="lanes-fill-slot" data-slot={sl.slot}>
                    {fillSlotText(sl)}
                  </li>
                ))}
              </ul>
            </>
          )}
        </>
      ) : fill === null ? null : (
        <>
          <p data-testid="lanes-fill">
            <strong>{fillHead(fill)}</strong>
            {fill.at === null ? null : <span className="loomwright-quiet">{` at Loomwright's last fill, ${timeText(fill.at)}`}</span>}
          </p>
          {fill.slots.length === 0 ? null : (
            <ul className="loomwright-items" aria-label="Why the other slots run no lane">
              {fill.slots.map((sl) => (
                <li key={sl.slot} className="loomwright-item" data-testid="lanes-fill-slot" data-slot={sl.slot}>
                  {fillSlotText(sl)}
                </li>
              ))}
            </ul>
          )}
        </>
      )}
    </div>
  );
}

/** A read's local clock time, `HH:MM:SS`. */
export function clockText(ms: number): string {
  const at = new Date(ms);
  return [at.getHours(), at.getMinutes(), at.getSeconds()].map((n) => String(n).padStart(2, "0")).join(":");
}

/**
 * Why the newest read of the lanes failed while an older good one shows, in words. A read that ran past its deadline
 * says so ("took too long"), never "could not be reached": the kernel was answering, only slowly (2026-12-10).
 */
export function staleLanesText(failed: Exclude<Reply<unknown>, { readonly kind: "ok" }>, readAt: string, why: string): string {
  if (failed.kind === "unreachable" && failed.timedOut === true) return `The lanes took too long to read; showing the read from ${readAt}. Reading again.`;
  return `The lanes can't be read again: ${why}. Showing the read from ${readAt}.`;
}

/** Refresh (reads again now; busy while a read is in flight) and the time of the newest good read. */
function ReadControl({ reading, lastOkAt, onRefresh, label, testId }: { readonly reading: boolean; readonly lastOkAt: number | undefined; readonly onRefresh: () => void; readonly label: string; readonly testId: string }) {
  return (
    <span className="loomwright-quiet" data-testid={testId}>
      <Button size="row" variant="secondary" loading={reading} disabled={reading} onClick={onRefresh} aria-label={label} data-testid={`${testId}-refresh`}>
        {reading ? "Reading…" : "Refresh"}
      </Button>{" "}
      <span data-testid={`${testId}-at`}>{lastOkAt === undefined ? "Not read yet" : `Read at ${clockText(lastOkAt)}`}</span>
    </span>
  );
}

/** Ticks every second while `on`, for the live elapsed time. */
function useNow(on: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!on) return undefined;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [on]);
  return now;
}

/** The step strip. `idle`: nothing runs the lane, so the step it was on is not shown as going on. */
function StepStrip({ lane, idle }: { readonly lane: LaneDetail; readonly idle: boolean }) {
  if (lane.steps.length === 0) return <p className="loomwright-quiet" data-testid="lanes-steps-none">Loomwright reports no steps for this lane yet.</p>;
  return (
    <ol className="lanes-steps" aria-label={`Steps of ${safe(lane.lane)}`} data-testid="lanes-steps">
      {lane.steps.map((s) => {
        const halted = idle && s.state === "active";
        const words = halted ? "not finished" : safe(s.state);
        return (
          <li key={s.id === "" ? s.name : s.id} className="lanes-step" data-state={halted ? "pending" : s.state} data-testid="lanes-step" title={s.started_at === null ? words : `${words}${halted ? ", started" : " since"} ${timeText(s.started_at)}`}>
            <span aria-hidden="true">{STEP_MARK[halted ? "pending" : s.state] ?? "·"}</span> {safe(s.name)}
            <span className="lanes-visually-hidden">{` (${words})`}</span>
          </li>
        );
      })}
    </ol>
  );
}

/** A tool call in the owner's words; a tool Studio has no words for is named. */
const TOOL_WORDS: Readonly<Record<string, string>> = Object.freeze({
  Bash: "Ran a command",
  Read: "Read a file",
  Edit: "Changed a file",
  Write: "Wrote a file",
  Grep: "Searched the files",
  Glob: "Searched the files",
  Agent: "Started a helper",
  Task: "Started a helper",
  Skill: "Used a skill",
});

/** One progress line's words. Pure. */
export function progressText(l: Pick<LaneLogLine, "kind" | "tool" | "text">): string {
  if (l.kind !== "tool") return safe(l.text);
  const did = TOOL_WORDS[l.tool ?? ""] ?? (l.tool === null ? "Used a tool" : `Used ${safe(l.tool)}`);
  return l.text === "" ? did : `${did}: ${safe(l.text)}`;
}

function ProgressLines({ lines }: { readonly lines: readonly LaneLogLine[] }) {
  if (lines.length === 0) return <p className="loomwright-quiet" data-testid="lanes-progress-none">No progress lines in its stream log yet.</p>;
  return (
    <ol className="lanes-progress" aria-label="Recent progress" data-testid="lanes-progress">
      {lines.map((l, i) => (
        <li key={`${i}:${l.at ?? ""}`} className="lanes-progress-line" data-kind={l.kind}>
          <span className="lanes-progress-at">{l.at === null ? "" : `${timeText(l.at)} `}</span>
          <span>{progressText(l)}</span>
        </li>
      ))}
    </ol>
  );
}

/** What a Stop came to. `again`: the lane may still run, so Stop is offered once more. `detail` is Loomwright's (data). */
interface StopSaid {
  readonly lead: string;
  readonly rest: string;
  readonly problem: boolean;
  readonly again: boolean;
  readonly detail: string;
  /** The lane is gone from the run: what it says stays true when the lane reads finished. */
  readonly closed: boolean;
  /** The press itself failed: the actual error. */
  readonly failure?: Failure;
}

/** What the kernel's answer to a Stop means for the owner. Pure. */
export function stopSaid(lane: string, reply: Reply<LaneStopResponse>): StopSaid {
  const l = safe(lane);
  const base = { rest: "", problem: false, again: false, detail: "", closed: false };
  if (reply.kind !== "ok") {
    const failure = replyFailed(reply, { action: "Stop a lane", request: "POST /loomwright/workspaces/:id/lanes/stop", undone: "nothing was stopped", check: `The state beside ${l} is read again every few seconds.` });
    return { ...base, lead: failure.text, problem: failure.report.happened === "no", failure };
  }
  const { outcome, detail } = reply.body.outcome;
  if (outcome === "removed") return { ...base, lead: `You stopped ${l}.`, rest: "Its work was already saved, so Loomwright closed the lane.", closed: true };
  if (outcome === "stopped") return { ...base, lead: `You stopped ${l}.`, rest: "Its work is kept." };
  if (outcome === "not_running") return { ...base, lead: `${l} was not running, so there was nothing to stop.` };
  if (outcome === "term_sent") return { ...base, lead: `${l} is still running.`, rest: "It was asked to stop and has not stopped yet.", problem: true, again: true, detail: `Loomwright says: ${safe(detail)}` };
  return { ...base, lead: `${l} could not be stopped.`, problem: true, again: true, detail: detail === "" ? "" : `Loomwright says: ${safe(detail)}` };
}

/** Why Loomwright kept a stopped lane, in plain words, from its refusal to remove it; else its own words. Pure. */
export function stopKeptWords(detail: string): string {
  if (/metadata not pushed/.test(detail)) return "Its latest notes are not saved to GitHub yet, so Loomwright kept the lane.";
  if (/commit\(s\) not on origin/.test(detail)) return "Some of its commits are not on GitHub yet, so Loomwright kept the lane.";
  if (/dirty working tree/.test(detail)) return "It has changes that are not committed yet, so Loomwright kept the lane.";
  return `Loomwright says: ${safe(detail)}`;
}

/** The owner's Stop on one lane: asked first, then the kernel's `stopLane`, and what it came to. */
function useStopLane({ api, workspace, parentRunId, lane, onStopped }: { readonly api: TabProps["api"]; readonly workspace: number; readonly parentRunId: string; readonly lane: LaneDetail; readonly onStopped: () => void }) {
  const [phase, setPhase] = useState<"idle" | "asking" | "busy">("idle");
  const [said, setSaid] = useState<StopSaid | null>(null);
  // Once the kernel's read says who stopped the lane, that is the record: a lane started again later has none of it.
  const known = lane.owner_stop != null;
  useEffect(() => {
    if (known) setSaid(null);
  }, [known]);
  const go = async (): Promise<void> => {
    setSaid(null);
    setPhase("busy");
    const reply = await stopOneLane(api, workspace, { parent_run_id: parentRunId, lane: lane.lane });
    setPhase("idle");
    setSaid(stopSaid(lane.lane, reply));
    onStopped();
  };
  return {
    asking: phase === "asking",
    stopping: phase === "busy" || lane.owner_stop?.state === "stopping",
    said: said === null || (laneFinished(lane.kernel_state) && !said.closed) ? null : said,
    ask: () => {
      setSaid(null);
      setPhase("asking");
    },
    cancel: () => setPhase("idle"),
    go,
  };
}

/** The Stop question, that it is stopping, or what the Stop came to: a block of its own under the lane's head. */
function StopBlock({ lane, stop }: { readonly lane: string; readonly stop: ReturnType<typeof useStopLane> }) {
  const l = safe(lane);
  const question = useRef<HTMLDivElement>(null);
  const { asking, stopping, said } = stop;
  // The Stop button turns off under the question, so the keyboard goes on from the question itself.
  useEffect(() => {
    if (asking) question.current?.focus({ preventScroll: true });
  }, [asking]);
  if (stopping) {
    return (
      <LaneNow data-testid="lanes-stopping">
        <p role="status">
          <strong>{`Stopping ${l}.`}</strong> This can take up to 3 minutes. You can leave this page.
        </p>
      </LaneNow>
    );
  }
  if (asking) {
    return (
      <div ref={question} tabIndex={-1} role="group" aria-label={`Stop ${l}?`} className="lanes-state" data-testid="lanes-stop-question">
        <div>
          <p>
            <strong>{`Stop ${l}?`}</strong>
          </p>
          <p>It stops working, and nothing it has done is lost. If some of that work is not saved to GitHub yet, the lane stays here so you can continue it.</p>
        </div>
        <div className="lanes-acts">
          <Button size="row" variant="danger" onClick={() => void stop.go()} data-testid="lanes-stop-confirm">
            {`Stop ${l}`}
          </Button>
          <Button size="row" variant="ghost" onClick={stop.cancel} data-testid="lanes-stop-cancel">
            Cancel
          </Button>
        </div>
      </div>
    );
  }
  if (said === null) return null;
  return (
    <LaneNow {...(said.problem ? { tone: "attention" as const } : {})} data-testid="lanes-stop-said">
      <FailureLine report={said.failure?.report}>
        <p role={said.problem ? "alert" : "status"}>
          <strong>{said.lead}</strong>
          {said.rest === "" ? null : ` ${said.rest}`}
        </p>
      </FailureLine>
      {said.again ? (
        <div className="lanes-acts">
          <Button size="row" variant="secondary" onClick={() => void stop.go()} data-testid="lanes-stop-again">
            {`Stop ${l} again`}
          </Button>
        </div>
      ) : null}
      {said.detail === "" ? null : (
        <LaneMore>
          <p>{said.detail}</p>
        </LaneMore>
      )}
    </LaneNow>
  );
}

/**
 * A lane's state badge. From a read that failed since (`staleAt`, the good read's time) the state is that read's,
 * labelled with its time and never toned as if current. When the kernel could not read where the lanes stand
 * (`lane_states_read` false), "can't be read now", never "stopped" or "not on the lane table". A lane held after a
 * Serialize answer waits for another lane on purpose: "waiting for L5", never "stopped" (live 2026-12-19, L6).
 */
function LaneStateBadge({ lane, statesRead, staleAt, stopping = lane.owner_stop?.state === "stopping" }: { readonly stopping?: boolean; readonly lane: LaneDetail; readonly statesRead: boolean; readonly staleAt: string | null }) {
  // D184: a lane that was put off says so and who has its item now, never "abandoned".
  if (lane.put_off != null) {
    const words = putOffWords(lane.put_off);
    return staleAt === null ? <Badge tone={lane.put_off.item === "waiting" ? "parked" : "neutral"}>{words}</Badge> : <Badge tone="neutral">{`last read ${staleAt}: ${words}`}</Badge>;
  }
  // D179: a lane that left the run without landing says how it ended, never a bare "abandoned" or "done".
  if (lane.end != null) {
    const e = laneEndBadge(lane.end, lane.kernel_state);
    return staleAt === null ? (
      <Badge tone={e.tone}>
        {e.words}
      </Badge>
    ) : (
      <Badge tone="neutral">{`last read ${staleAt}: ${e.words}`}</Badge>
    );
  }
  if (stopping || stoppedByOwner(lane)) {
    const words = stopping ? "stopping" : "stopped by you";
    return <Badge tone="neutral">{staleAt === null ? words : `last read ${staleAt}: ${words}`}</Badge>;
  }
  // D123: never "stopped" for a lane Loomwright reads stalled: its process is gone and its work waits for Continue.
  if (laneStalled(lane) && staleAt === null) return <Badge tone="attention">stalled</Badge>;
  const waits = laneWaitsFor(lane.questions);
  if (waits !== null && staleAt === null) return <Badge tone="parked">{`waiting for ${safe(waits)}`}</Badge>;
  if (lane.kernel_state === null) return <Badge tone="neutral">{statesRead ? "not on the lane table" : "can't be read now"}</Badge>;
  const ks = lane.kernel_state === "closing" && laneMerged(lane) ? { words: "merged — Loomwright is closing it out", tone: "ok" as const } : KERNEL_STATE[lane.kernel_state];
  const words = ks?.words ?? safe(lane.kernel_state);
  if (staleAt !== null) return <Badge tone="neutral">{`last read ${staleAt}: ${words}`}</Badge>;
  return ks === undefined ? <Badge tone="neutral">not on the lane table</Badge> : <Badge tone={ks.tone}>{ks.words}</Badge>;
}

/** D179: the outcome word of a lane that left the run without landing, and its tone. An unknown outcome reads "ended". */
const END_OUTCOME: Readonly<Record<string, { readonly words: string; readonly tone: BadgeTone }>> = Object.freeze({
  deferred: { words: "deferred", tone: "neutral" },
  superseded: { words: "superseded", tone: "neutral" },
  stopped: { words: "stopped", tone: "parked" },
  failed: { words: "failed", tone: "parked" },
});

/** D179: the gate or state that ended a lane, in short plain words, when it names no blocker lane. */
const END_WHY: Readonly<Record<string, string>> = Object.freeze({
  no_pr_stop: "no PR",
  "LP-SCOPE": "scope grew",
  "AUT-DRIFT": "requirement changed",
  pr_closed: "PR closed",
  owner_stop: "you stopped it",
});

/** `L15`, `L15 and L19`, `L15 and 2 more`. Pure. */
function lanesWords(lanes: readonly string[]): string {
  if (lanes.length <= 2) return lanes.map(safe).join(" and ");
  return `${safe(lanes[0] as string)} and ${lanes.length - 1} more`;
}

/**
 * D179: the badge of a lane that left the run without landing, from Loomwright's `end`: the outcome, the short why
 * ("deferred — clash with L15, cleared"). D184: a lane the table reads `abandoned` that was stopped (a drop, a closed PR)
 * says "abandoned", as the head counts it. Pure.
 */
export function laneEndBadge(end: LaneEnd, kernelState: LaneDetail["kernel_state"] = null): { readonly words: string; readonly tone: BadgeTone } {
  const o = end.outcome === null ? { words: "ended", tone: "neutral" as const } : (END_OUTCOME[end.outcome] ?? { words: "ended", tone: "neutral" as const });
  const blockers = end.blocker?.lanes.map((l) => l.lane) ?? [];
  const why = blockers.length > 0 ? `clash with ${lanesWords(blockers)}${end.blocker?.cleared === true ? ", cleared" : ""}` : end.reason_code === null ? null : (END_WHY[end.reason_code] ?? null);
  const head = end.outcome === "stopped" && kernelState === "abandoned" ? "abandoned" : o.words;
  return { words: why === null ? head : `${head} — ${why}`, tone: o.tone };
}

/** D179: what became of the lane's item, in plain words ("retried as L21", "done by L17", "dropped"). Pure. */
export function laneFateText(fate: NonNullable<LaneEnd["item_fate"]>): string {
  if (fate.state === "requeued") return fate.lane === null ? "queued to run again" : `retried as ${safe(fate.lane)}`;
  if (fate.state === "done_by") return fate.lane === null ? "done" : `done by ${safe(fate.lane)}`;
  return "dropped";
}

/**
 * D179: whether the owner's Retry is offered: only for an item Loomwright really gave up on (the lane stopped or failed
 * and its item was dropped). Never for a deferred, requeued, superseded or done one: Loomwright runs those again itself.
 */
export function laneRetryable(lane: Pick<LaneDetail, "end">): boolean {
  const end = lane.end;
  return end != null && (end.outcome === "stopped" || end.outcome === "failed") && end.item_fate?.state === "dropped";
}

/**
 * D179: why the lane ended and what became of its item, in Loomwright's words: its reason, what it clashed with and
 * whether that cleared (else when it frees), the shared files, the item's fate, and for a dropped item the owner's Retry: starting it again from Requirements.
 */
function EndNote({ api, workspace, lane, end, settled }: { readonly api: TabProps["api"]; readonly workspace: number; readonly lane: LaneDetail; readonly end: LaneEnd; readonly settled: boolean }) {
  const b = end.blocker;
  const fate = end.item_fate;
  return (
    <div className="lanes-end" data-testid="lanes-end" data-outcome={end.outcome ?? "unknown"}>
      {/* D184: a put-off lane's row already says why. */}
      {end.reason === null || lane.put_off != null ? null : <p className="lanes-end-reason" data-testid="lanes-end-reason">{safe(end.reason)}</p>}
      <dl className="loomwright-facts">
        {fate === null ? null : (
          <div>
            <dt>The item</dt>
            <dd data-testid="lanes-end-fate" data-fate={fate.state}>
              {laneFateText(fate)}
              {fate.pr === null ? null : (
                <>
                  {" in "}
                  <PrLink api={api} pr={fate.pr} />
                </>
              )}
            </dd>
          </div>
        )}
        {b === null || b.lanes.length === 0 ? null : (
          <div>
            <dt>Clashed with</dt>
            <dd data-testid="lanes-end-blocker">
              {b.lanes.map((l, i) => (
                <span key={l.lane} className="lanes-end-blocker">
                  {i === 0 ? null : ", "}
                  <span className="loomwright-mono">{safe(l.lane)}</span>
                  {l.pr === null ? null : (
                    <>
                      {" "}
                      <PrLink api={api} pr={l.pr} />
                    </>
                  )}
                </span>
              ))}
              <span className="loomwright-quiet" data-testid="lanes-end-cleared">
                {b.cleared ? " · cleared since" : end.clears_when === null ? " · still holds" : ` · ${safe(end.clears_when)}`}
              </span>
            </dd>
          </div>
        )}
        {/* With no blocker lane (a no-PR stop's defer), when it runs again is the owner's step; moot once done, dropped or tried again. */}
        {end.clears_when === null || (b !== null && b.lanes.length > 0) || fate?.state === "done_by" || fate?.state === "dropped" || (fate !== null && fate.lane !== null) ? null : (
          <div>
            <dt>Runs again when</dt>
            <dd data-testid="lanes-end-clears">{safe(end.clears_when)}</dd>
          </div>
        )}
      </dl>
      {b === null || b.paths.length === 0 ? null : (
        <details className="lanes-end-files" data-testid="lanes-end-files">
          <summary className="loomwright-quiet">{`Shared ${countText(b.paths_total)} ${b.paths_total === 1 ? "file" : "files"}`}</summary>
          <ul className="loomwright-mono lanes-end-paths">
            {b.paths.map((p) => (
              <li key={p}>{safe(p)}</li>
            ))}
            {b.paths_total > b.paths.length ? <li className="loomwright-quiet">{`and ${countText(b.paths_total - b.paths.length)} more`}</li> : null}
          </ul>
        </details>
      )}
      {laneRetryable(lane) && !settled ? (
        <p className="lanes-end-retry" data-testid="lanes-end-retry">
          <span className="loomwright-quiet">Loomwright gave this item up. </span>
          <a className="loomwright-link" href={workspaceLink(workspace, "requirements")} data-testid="lanes-end-retry-go">
            Retry it from Requirements
          </a>
        </p>
      ) : null}
    </div>
  );
}

/** 2026-12-23 (owner): the lane list's orders. Working first is the default: what needs the owner, then what runs. */
export type LaneSort = "working" | "newest" | "oldest";

export const LANE_SORTS: readonly { readonly value: LaneSort; readonly words: string }[] = Object.freeze([
  { value: "working", words: "Working first" },
  { value: "newest", words: "Newest first" },
  { value: "oldest", words: "Oldest first" },
]);

/** A lane's number (`L12` is 12), NaN for a name in another shape. */
const laneNumber = (lane: Pick<LaneDetail, "lane">): number => {
  const m = /^L([0-9]+)$/.exec(lane.lane);
  return m === null ? Number.NaN : Number(m[1]);
};

/** Newest first: the higher lane number (Loomwright numbers lanes as it starts them), then the later start. */
function newerFirst(a: Pick<LaneDetail, "lane" | "started_at">, b: Pick<LaneDetail, "lane" | "started_at">): number {
  const na = laneNumber(a);
  const nb = laneNumber(b);
  if (Number.isFinite(na) && Number.isFinite(nb) && na !== nb) return nb - na;
  const sa = ms(a.started_at);
  const sb = ms(b.started_at);
  if (Number.isFinite(sa) && Number.isFinite(sb) && sa !== sb) return sb - sa;
  return b.lane.localeCompare(a.lane);
}

/**
 * Whether the lane waits on the owner now: a question that asks the owner, a stalled lane (Continue), a lane stopped on
 * the network that nothing retries (Retry), or a PR that moved since it parked (Re-check). Such a lane is never folded
 * away by default and always heads the page.
 */
export function laneNeedsOwner(lane: Pick<LaneDetail, "kernel_state" | "state" | "questions" | "network" | "recheck" | "owner_stop">): boolean {
  // The owner's own Stop, running or done, asks nothing of them.
  if (lane.owner_stop != null) return false;
  return lane.questions.some(asksOwner) || lane.kernel_state === "awaiting_input" || laneStalled(lane) || networkRetryable(lane) || lane.recheck != null;
}

/** Working first: needs the owner, then running (and a lane the owner stopped, which stays where they stopped it), then the rest still open (D184: a put-off lane waiting to be tried again too), then done, then abandoned. */
export function laneWorkRank(lane: LaneDetail): number {
  if (laneNeedsOwner(lane)) return 0;
  if (lane.kernel_state === "running" || lane.kernel_state === "resuming" || lane.owner_stop != null) return 1;
  if (!laneCompleted(lane) || lane.put_off?.item === "waiting") return 2;
  return lane.kernel_state === "abandoned" ? 4 : 3;
}

/** The lanes in `sort` order; ties within Working first's bands read newest first. Pure. */
export function sortLanes(lanes: readonly LaneDetail[], sort: LaneSort): LaneDetail[] {
  const list = [...lanes];
  if (sort === "newest") return list.sort(newerFirst);
  if (sort === "oldest") return list.sort((a, b) => newerFirst(b, a));
  return list.sort((a, b) => laneWorkRank(a) - laneWorkRank(b) || newerFirst(a, b));
}

/** Whether a lane opens in full by default: a working, parked or questioned lane does; a done or abandoned one is one row. */
export const laneOpenByDefault = (lane: Pick<LaneDetail, "kernel_state" | "state" | "pr_state" | "questions">): boolean => !laneCompleted(lane);

/**
 * A requirement file's path as a short title: `.supervisor/requirements/archive-approved/09-headless-runs-end.md`
 * reads "Headless runs end", its date stamp or list number dropped. The full path stays the title's tooltip. Pure.
 */
export function laneItemTitle(item: string): string {
  const base = item.slice(item.lastIndexOf("/") + 1).replace(/\.md$/i, "");
  const words = base
    .replace(/^[0-9]{4}-[0-9]{2}-[0-9]{2}(?:-[0-9]{4,6})?-/, "")
    .replace(/^[0-9]+[a-z]?-/, "")
    .replace(/[-_]+/g, " ")
    .trim();
  if (words === "") return safe(item);
  return safe(`${words.charAt(0).toUpperCase()}${words.slice(1)}`);
}

/** `101,660,119` as `101.7M`: the header's compact token count (the exact count is its tooltip). Pure. */
export function compactCount(n: number): string {
  if (n >= 1e9) return `${(n / 1e9).toFixed(1)}B`;
  if (n >= 1e6) return `${(n / 1e6).toFixed(1)}M`;
  if (n >= 1e4) return `${Math.round(n / 1e3)}K`;
  return countText(n);
}

/** The step a lane is on as a chip in its row: the step's own mark and tone, as in the step strip. */
function StepChip({ lane }: { readonly lane: LaneDetail }) {
  const step = lane.steps.find((st) => st.state === "active" || st.state === "waiting" || st.state === "held" || st.state === "trouble");
  if (step === undefined || laneCompleted(lane) || laneStalled(lane) || stoppedByOwner(lane)) return null;
  return (
    <span className="lanes-step lanes-row-step" data-state={step.state} data-testid="lanes-row-step" title={`Step: ${safe(step.name)} (${safe(step.state)})`}>
      <span aria-hidden="true">{STEP_MARK[step.state] ?? "·"}</span> {safe(step.name)}
    </span>
  );
}

function LaneBlock({
  api,
  workspace,
  run,
  lane,
  now,
  onChanged,
  staleAt,
  focused = false,
  open,
  onToggle,
  onWriting,
  overlap,
  pollMs,
  tries = [],
  triesOpen = false,
  onToggleTries,
  renderTry,
}: {
  readonly api: TabProps["api"];
  readonly workspace: number;
  readonly run: LanePageView;
  readonly lane: LaneDetail;
  readonly now: number;
  readonly onChanged: () => void;
  readonly staleAt: string | null;
  /** 2026-12-11: the lane a `&lane=` link names: opened in full and scrolled to. */
  readonly focused?: boolean;
  /** 2026-12-23: whether the block shows in full; the page holds it (Expand all, Collapse all). */
  readonly open: boolean;
  readonly onToggle: () => void;
  /** The owner writes to this lane: its block stays in full when the lane finishes, with the words in view. */
  readonly onWriting: () => void;
  /** D80: its files and the open PRs that share them, when Loomwright's check was read. */
  readonly overlap?: LaneOverlap | undefined;
  /** The page's read interval; a note whose send's answer never arrived is asked about at most this often (D116). */
  readonly pollMs: number;
  /** D184: the item's earlier tries, folded under this lane (newest first), and how the page draws one: its own block. */
  readonly tries?: readonly LaneDetail[];
  readonly triesOpen?: boolean;
  readonly onToggleTries?: () => void;
  readonly renderTry?: (lane: LaneDetail) => ReactNode;
}) {
  const wave = waveText(lane.wave);
  const [outcome, setOutcome] = useState<ScopeOutcome | null>(null);
  const rowRef = useRef<HTMLLIElement>(null);
  useEffect(() => {
    if (focused) rowRef.current?.scrollIntoView?.({ block: "start" });
  }, [focused]);
  const bodyId = useId();
  const stop = useStopLane({ api, workspace, parentRunId: run.parent_run_id, lane, onStopped: onChanged });
  const { stopping } = stop;
  const badge = <LaneStateBadge lane={lane} statesRead={run.lane_states_read !== false} staleAt={staleAt} stopping={stopping} />;
  // Nothing runs it and it is not stopping: its own block says why, once.
  const stalled = laneStalled(lane) && !stopping;
  const mineStopped = stoppedByOwner(lane) && !stopping;
  // D184: a put-off lane's badge says where its item went; its fate is not said twice.
  const fate = lane.put_off != null ? null : (lane.end?.item_fate ?? null);
  const triesId = useId();
  // D168: a closing lane's badge already says Loomwright's done or merged.
  const closingSaid = lane.kernel_state === "closing" && (lane.state === "done" || lane.state === "merged");
  const lwState = lane.state === null || lane.state === lane.kernel_state || closingSaid || stopping || lane.owner_stop != null || (laneStalled(lane) && staleAt === null) ? null : safe(lane.state.replace(/_/g, " "));
  const rowProps = { ref: rowRef, "data-focused": focused ? "true" : undefined, "data-testid": "lanes-lane", "data-lane": lane.lane, "data-state": lane.kernel_state ?? "unknown", "data-stale": staleAt === null ? undefined : "true", "data-collapsed": open ? undefined : "true", "data-nav-place": `Lane ${safe(lane.lane)}` };
  const elapsed = laneElapsed(lane, now);
  // One row, open or folded: lane, state, the item's short title, its step, elapsed, PR, and Stop on a live lane.
  const head = (
    <div className="lanes-row" data-testid="lanes-lane-summary">
      <h3 className="lanes-row-name loomwright-mono">
        <button type="button" className="loomwright-disclose lanes-disclose" aria-expanded={open} aria-controls={bodyId} aria-label={`${open ? "Hide" : "Show"} ${safe(lane.lane)} in full`} onClick={onToggle} data-testid="lanes-lane-toggle">
          <Chevron />
          {safe(lane.lane)}
        </button>
      </h3>
      {badge}
      <span className="lanes-row-title" title={lane.item === null ? undefined : safe(lane.item)} data-testid="lanes-title">
        {lane.item === null ? <span className="loomwright-quiet">No item read</span> : laneItemTitle(lane.item)}
      </span>
      {fate === null ? null : (
        <span className="lanes-row-fate" data-testid="lanes-row-fate" data-fate={fate.state}>
          {laneFateText(fate)}
        </span>
      )}
      <span className="lanes-row-meta">
        <StepChip lane={lane} />
        {elapsed === "—" ? null : (
          <span className="loomwright-quiet lanes-row-elapsed" data-testid="lanes-elapsed">
            {elapsed}
          </span>
        )}
        <span className="lanes-row-pr" data-testid="lanes-pr">
          {lane.pr === null ? fate?.state === "done_by" && fate.pr !== null ? <PrLink api={api} pr={fate.pr} /> : <span className="loomwright-quiet">no PR</span> : <PrLink api={api} pr={lane.pr} />}
          {lane.pr_state === null ? null : <span className="loomwright-quiet">{` ${safe(lane.pr_state)}`}</span>}
        </span>
        {!stoppable(lane, run.settled) || mineStopped || stop.said?.again === true ? null : (
          <Button size="row" variant="secondary" loading={stopping} disabled={stopping || stop.asking} onClick={stop.ask} aria-label={stopping ? `Stopping ${safe(lane.lane)}` : `Stop ${safe(lane.lane)}`} data-testid="lanes-stop-ask">
            {stopping ? "Stopping" : "Stop"}
          </Button>
        )}
      </span>
    </div>
  );
  const why = lane.put_off == null ? null : (
    <p className="loomwright-quiet lanes-put-off" data-testid="lanes-put-off">
      {safe(lane.put_off.reason)}
    </p>
  );
  const slowed = <SlowedLine slowed={lane.slowed} />;
  const stopBlock = <StopBlock lane={lane.lane} stop={stop} />;
  const earlier = tries.length === 0 ? null : (
    <div className="lanes-tries" data-testid="lanes-tries">
      <button type="button" className="loomwright-disclose lanes-disclose loomwright-quiet" aria-expanded={triesOpen} aria-controls={triesId} aria-label={`${triesOpen ? "Hide" : "Show"} ${triesWords(tries.length)} of ${safe(lane.lane)}'s item`} onClick={onToggleTries} data-testid="lanes-tries-toggle">
        <Chevron />
        {triesWords(tries.length)}
      </button>
      {triesOpen ? (
        <ul id={triesId} className="loomwright-rows lanes-tries-rows" aria-label={`Earlier tries of ${safe(lane.lane)}'s item`}>
          {tries.map((t) => renderTry?.(t))}
        </ul>
      ) : null}
    </div>
  );
  if (!open) {
    return (
      <li className="loomwright-row lanes-lane lanes-lane-collapsed" {...rowProps}>
        {head}
        {stopBlock}
        {slowed}
        {why}
        {earlier}
      </li>
    );
  }
  return (
    <li className="loomwright-row lanes-lane" {...rowProps}>
      {head}
      {stopBlock}
      {slowed}
      {why}
      {earlier}
      <div id={bodyId} className="lanes-lane-body">
        {lane.end != null ? <EndNote api={api} workspace={workspace} lane={lane} end={lane.end} settled={run.settled} /> : null}
        {mineStopped && lane.end == null ? <OwnerStopped api={api} workspace={workspace} run={run} lane={lane} onChanged={onChanged} /> : null}
        {stalled && lane.end == null ? <StalledNote api={api} workspace={workspace} run={run} lane={lane} onChanged={onChanged} /> : null}
        {lane.questions.length === 0 || stopping ? null : (
          <LaneNow {...(lane.questions.some(asksOwner) ? { tone: "attention" as const } : {})}>
            <ul className="loomwright-items" aria-label={`Questions from ${safe(lane.lane)}`} data-testid="lanes-questions">
              {lane.questions.map((q) =>
                q.scope === undefined ? (
                  <QuestionRow key={q.tool_use_id} api={api} workspace={workspace} parentRunId={run.parent_run_id} q={q} onAnswered={onChanged} />
                ) : (
                  <ScopeHoldRow
                    key={q.tool_use_id}
                    api={api}
                    workspace={workspace}
                    parentRunId={run.parent_run_id}
                    q={q}
                    scope={q.scope}
                    onAnswered={(o) => {
                      setOutcome(o);
                      onChanged();
                    }}
                  />
                ),
              )}
            </ul>
          </LaneNow>
        )}
        {outcome === null ? null : <ScopeOutcomeNote outcome={outcome} />}
        {lane.reason === null || lane.end != null || stalled || mineStopped || stopping ? null : (
          <p className="loomwright-quiet" data-testid="lanes-reason">
            {safe(lane.reason)}
          </p>
        )}
        {lane.guard_off == null ? null : <GuardOffNote lane={lane.lane} guardOff={lane.guard_off} />}
        {/* D163: stopped because GitHub could not be reached, where Loomwright's own retries stand, and the owner's Retry. */}
        {lane.network == null ? null : <NetworkNote lane={lane.lane} network={lane.network} />}
        {networkRetryable(lane) && !run.settled ? <NetworkRetry api={api} workspace={workspace} parentRunId={run.parent_run_id} lane={lane.lane} onRetried={onChanged} /> : null}
        {/* D174: the lane's PR moved since it parked for the merge: the owner's Re-check runs Loomwright's review on it. */}
        {lane.recheck == null || run.settled ? null : <RecheckPr api={api} workspace={workspace} parentRunId={run.parent_run_id} lane={lane.lane} recheck={lane.recheck} onRechecked={onChanged} />}
        {lane.recheck_last == null ? null : <RecheckLastNote lane={lane.lane} last={lane.recheck_last} />}
        {/* D149: a wait the stuck-lane watchdog leaves alone, and why: it is not stuck. */}
        {lane.waiting_for === undefined || lane.waiting_for === null ? null : <p className="loomwright-quiet" data-testid="lanes-waiting-for">{`Waiting on purpose for ${safe(lane.waiting_for)}. The stuck-lane watchdog leaves it alone.`}</p>}
        <StepStrip lane={lane} idle={laneStalled(lane) || stoppedByOwner(lane)} />
        <dl className="loomwright-facts lanes-facts">
          <div>
            <dt>Started</dt>
            <dd data-testid="lanes-started">{lane.started_at === null ? "—" : timeText(lane.started_at)}</dd>
          </div>
          {lane.asleep == null || lane.asleep.total_ms < 60_000 ? null : (
            <div>
              <dt>{WORDS.computer} asleep</dt>
              <dd data-testid="lanes-asleep">{asleepText(lane.asleep.total_ms)}</dd>
            </div>
          )}
          <div>
            <dt>Tokens</dt>
            <dd data-testid="lanes-tokens">{`${countText(lane.counted_tokens)}${lane.partial ? " or more" : ""}`}</dd>
          </div>
          {lane.next == null ? null : (
            <div>
              <dt>Who acts next</dt>
              <dd data-testid="lanes-next" data-who={lane.next.who}>
                {stopping ? "Nobody: it is stopping" : safe(lane.next.words)}
              </dd>
            </div>
          )}
          <div>
            <dt>Checks</dt>
            <dd data-testid="lanes-ci">
              {lane.ci !== null ? (CI_WORDS[lane.ci] ?? safe(lane.ci)) : lane.pr === null ? "No PR yet" : "not tracked by Studio"}
              {lane.ci_slot?.state === "waiting" ? <span className="loomwright-quiet">{` (waiting for a CI slot${lane.ci_slot.position === null ? "" : `, position ${lane.ci_slot.position}`})`}</span> : null}
            </dd>
          </div>
        </dl>
        {lane.item === null && lwState === null && wave === null && lane.branch === null && overlap === undefined ? null : (
          <dl className="lanes-about">
            {lane.item === null ? null : (
              <>
                <dt>Item</dt>
                <dd className="loomwright-mono" data-testid="lanes-item">
                  {safe(lane.item)}
                </dd>
              </>
            )}
            {lane.branch === null ? null : (
              <>
                <dt>Branch</dt>
                <dd data-testid="lanes-branch">
                  <ClippedValue value={safe(lane.branch)} what="branch" mono />
                </dd>
              </>
            )}
            {lwState === null ? null : (
              <>
                <dt>Loomwright</dt>
                <dd data-testid="lanes-lw-state">{lwState}</dd>
              </>
            )}
            {wave === null ? null : (
              <>
                <dt>Goes out in</dt>
                <dd data-testid="lanes-wave">
                {wave}
                {lane.wave?.pr == null ? null : (
                  <>
                    {" "}
                    <PrLink api={api} pr={lane.wave.pr} />
                  </>
                )}
                </dd>
              </>
            )}
            {overlap === undefined ? null : (
              <>
                <dt>Files</dt>
                <dd>
                  <LaneFiles overlap={overlap} />
                </dd>
              </>
            )}
          </dl>
        )}
        <LaneNotes lane={lane} />
        <TellLane api={api} workspace={workspace} parentRunId={run.parent_run_id} lane={lane.lane} tell={lane.tell} finished={laneFinished(lane.kernel_state)} wave={lane.wave !== null} stopping={stopping} onSent={onChanged} onWriting={onWriting} pollMs={pollMs} />
        <section className="lanes-section">
          <h4 className="lanes-heading">Recent progress</h4>
          <ProgressLines lines={lane.progress} />
        </section>
      </div>
    </li>
  );
}

interface LaneStateProps {
  readonly api: TabProps["api"];
  readonly workspace: number;
  readonly run: LanePageView;
  readonly lane: LaneDetail;
  readonly onChanged: () => void;
}

/**
 * A lane the owner stopped: who stopped it and when, and Continue beside it, never the main button. It promises that the
 * lane stays stopped only when the kernel says Loomwright holds it (D208); else the coordinator may start it again.
 */
function OwnerStopped({ api, workspace, run, lane, onChanged }: LaneStateProps) {
  const l = safe(lane.lane);
  const canContinue = lane.continue != null && !run.settled;
  const detail = lane.owner_stop?.detail ?? "";
  return (
    <LaneNow data-testid="lanes-owner-stopped">
      <p>
        <strong>{`You stopped ${l} at ${timeText(lane.owner_stop?.at ?? "")}.`}</strong>
        {lane.owner_stop?.held === true
          ? ` It stays stopped until you continue it.${canContinue ? " Its work is kept, and Continue picks it up where it left off." : " Its work is kept."}`
          : ` Its work is kept. ${canContinue ? "Continue picks it up where it left off. The run's coordinator may also start it again." : "The run's coordinator may start it again."}`}
      </p>
      {canContinue && lane.continue != null ? (
        <div className="lanes-acts">
          <ContinueLane api={api} workspace={workspace} parentRunId={run.parent_run_id} lane={lane.lane} state={lane.continue} onContinued={onChanged} quiet />
        </div>
      ) : null}
      {detail === "" && !canContinue ? null : (
        <LaneMore>
          {detail === "" ? null : <p data-testid="lanes-owner-stopped-detail">{stopKeptWords(detail)}</p>}
          {canContinue ? <GuardOffRelaunch api={api} workspace={workspace} parentRunId={run.parent_run_id} lane={lane.lane} onRelaunched={onChanged} /> : null}
        </LaneMore>
      )}
    </LaneNow>
  );
}

/** D123: a lane that ended by itself: its process is gone with its work kept, Continue first, Loomwright's reason folded. */
function StalledNote({ api, workspace, run, lane, onChanged }: LaneStateProps) {
  const canContinue = lane.continue != null && !run.settled;
  return (
    <LaneNow tone="attention" data-testid="lanes-stalled">
      <p>
        <strong>{`${safe(lane.lane)} ended before it finished.`}</strong>
        {` Its work is kept.${canContinue ? " Continue picks it up where it left off." : ""}`}
      </p>
      {run.settled ? null : (
        <div className="lanes-acts">
          {lane.continue == null ? null : <ContinueLane api={api} workspace={workspace} parentRunId={run.parent_run_id} lane={lane.lane} state={lane.continue} onContinued={onChanged} />}
          <GuardOffRelaunch api={api} workspace={workspace} parentRunId={run.parent_run_id} lane={lane.lane} onRelaunched={onChanged} />
        </div>
      )}
      {lane.reason === null ? null : (
        <LaneMore>
          <p data-testid="lanes-reason">{`Loomwright says: ${safe(lane.reason)}`}</p>
        </LaneMore>
      )}
    </LaneNow>
  );
}

/** D156: what the guard-off relaunch said, by the kernel's answer. */
function guardOffSaid(lane: string, reply: Reply<LaneGuardOffResponse>): LaneSaid {
  if (reply.kind === "ok") return { text: `${safe(lane)} was relaunched once with the test-integrity guard off (${safe(reply.body.line)}).`, problem: false };
  return laneFailed(replyFailed(reply, { action: "Relaunch a lane with the guard off", request: "POST /loomwright/workspaces/:id/lanes/guard-off-relaunch", undone: "nothing was relaunched", check: "Read the lane before you press it again." }));
}

/**
 * D156: the owner's one-shot relaunch of a stalled lane with Loomwright's test-integrity guard off. It always asks first,
 * because it lifts a safety guard: the kernel runs Loomwright's own resume for the lane once, with the opt-out in that
 * launch's environment only. Nothing stores it, so the lane's later resumes (Continue included) run with the guard on.
 */
export function GuardOffRelaunch({ api, workspace, parentRunId, lane, onRelaunched }: { readonly api: TabProps["api"]; readonly workspace: number; readonly parentRunId: string; readonly lane: string; readonly onRelaunched: () => void }) {
  const [phase, setPhase] = useState<"idle" | "asking" | "busy">("idle");
  const [said, setSaid] = useState<LaneSaid | null>(null);
  const go = async (): Promise<void> => {
    setPhase("busy");
    const reply = await relaunchGuardOff(api, workspace, { parent_run_id: parentRunId, lane });
    setPhase("idle");
    setSaid(guardOffSaid(lane, reply));
    onRelaunched();
  };
  return (
    <div className="lanes-guard-off" data-asking={phase === "asking" ? "true" : undefined} data-testid="lanes-guard-off">
      {phase === "asking" ? (
        <>
          <p data-testid="lanes-guard-off-question">
            {`Relaunch ${safe(lane)} once with Loomwright's test-integrity guard off? The guard stops a lane from editing the files that check its own work (tests, hooks, guards). Use this only when the lane's task has to change those files, as the lane asked. Studio runs Loomwright's own resume for ${safe(lane)} one time, with the guard off for that launch only. Its later resumes, Continue included, run with the guard on.`}
          </p>
          <Button size="row" variant="danger" onClick={() => void go()} data-testid="lanes-guard-off-confirm">
            {`Relaunch ${safe(lane)} with the guard off`}
          </Button>
          <Button size="row" variant="ghost" onClick={() => setPhase("idle")}>
            Cancel
          </Button>
        </>
      ) : (
        <Button size="row" variant="ghost" loading={phase === "busy"} disabled={phase === "busy" || (said !== null && !said.problem)} onClick={() => setPhase("asking")} data-testid="lanes-guard-off-ask">
          Continue once with the guard off
        </Button>
      )}
      {said === null ? null : (
        <LaneSaidLine said={said} testId="lanes-guard-off-said" />
      )}
    </div>
  );
}

/** D156: a lane that was relaunched with the test-integrity guard off says so plainly, and that it was the owner's choice. */
export function GuardOffNote({ lane, guardOff }: { readonly lane: string; readonly guardOff: LaneGuardOff }) {
  return (
    <p className="lanes-guard-off-note" role="note" data-testid="lanes-guard-off-note">
      {guardOff.kept === true
        ? `You chose at ${timeText(guardOff.at)} to relaunch ${safe(lane)} once with the test-integrity guard off. Loomwright kept the answer and relaunches it that way when the run's load allows. Its later resumes run with the guard on.`
        : `${safe(lane)} was relaunched with the test-integrity guard off at ${timeText(guardOff.at)}: your choice, for that one launch. Its later resumes run with the guard on.`}
    </p>
  );
}

/** D163: a lane parked on the network that nothing runs now: the owner's Retry acts (the kernel checks again). */
export function networkRetryable(lane: Pick<LaneDetail, "network" | "kernel_state">): boolean {
  return lane.network != null && lane.network.state !== "retrying" && lane.kernel_state === "stopped";
}

/** D163: why the lane stopped and what happens next, plainly; Loomwright's failing call and error line under it. */
export function NetworkNote({ lane, network }: { readonly lane: string; readonly network: LaneNetwork }) {
  const step = network.step === null ? "" : ` (${safe(network.step)})`;
  const text =
    network.state === "retrying"
      ? `${safe(lane)} is retrying: GitHub could not be reached earlier, and Loomwright is re-running its review drain (retry ${network.used} of ${network.max}).`
      : network.state === "waiting"
        ? `${safe(lane)} stopped: network — GitHub could not be reached${step}. Loomwright retries it on its own once GitHub answers (${network.used} of ${network.max} retries used). Retry now runs that retry yourself.`
        : `${safe(lane)} stopped: network — GitHub could not be reached${step}, and all ${network.max} of Loomwright's retries are used, so it will not retry on its own. Retry once GitHub is reachable again.`;
  return (
    <div className="lanes-network" role="note" data-testid="lanes-network">
      <p data-testid="lanes-network-said">{text}</p>
      {network.error === null ? null : <p className="loomwright-quiet" data-testid="lanes-network-error">{`Loomwright: ${safe(network.error)}`}</p>}
    </div>
  );
}

/** D163: what the Retry said, by the kernel's answer. */
function networkRetrySaid(lane: string, reply: Reply<LaneNetworkRetryResponse>): LaneSaid {
  if (reply.kind === "ok") return { text: `${safe(lane)} is retrying: Loomwright retook its PR and is re-running its review drain (${safe(reply.body.line)}).`, problem: false };
  return laneFailed(replyFailed(reply, { action: "Retry a lane", request: "POST /loomwright/workspaces/:id/lanes/network-retry", undone: "nothing was retried", check: "Read the lane before you press it again." }));
}

/**
 * D163: the owner's Retry of a lane parked because GitHub could not be reached. The kernel runs Loomwright's own resume
 * for the lane (`lane-launch --resume-run`), whose RECONCILE re-drains it once — never a second drain: it acts only on
 * a lane nothing runs now.
 */
export function NetworkRetry({ api, workspace, parentRunId, lane, onRetried }: { readonly api: TabProps["api"]; readonly workspace: number; readonly parentRunId: string; readonly lane: string; readonly onRetried: () => void }) {
  const [busy, setBusy] = useState(false);
  const [said, setSaid] = useState<LaneSaid | null>(null);
  const go = async (): Promise<void> => {
    setBusy(true);
    const reply = await retryLaneNetwork(api, workspace, { parent_run_id: parentRunId, lane });
    setBusy(false);
    setSaid(networkRetrySaid(lane, reply));
    onRetried();
  };
  return (
    <div className="lanes-network-retry" data-testid="lanes-network-retry">
      <Button size="row" variant="secondary" loading={busy} disabled={busy || (said !== null && !said.problem)} onClick={() => void go()} data-testid="lanes-network-retry-go">
        Retry now
      </Button>
      {said === null ? null : (
        <LaneSaidLine said={said} testId="lanes-network-retry-said" />
      )}
    </div>
  );
}

/** D175: what the owner's Change said, by the kernel's answer. */
export function lanesAtOnceSaid(reply: Reply<LaneParallelResponse>): LaneSaid {
  if (reply.kind !== "ok") return laneFailed(replyFailed(reply, { action: "Change how many lanes run at once", request: "POST /loomwright/workspaces/:id/lanes/parallel", undone: "nothing was changed", check: "Look at the number here before you change it again." }));
  const b = reply.body;
  if (b.effect === "unchanged") return { text: `The run already runs ${b.to} lanes at once; nothing changed.`, problem: false };
  if (b.effect === "lowered")
    return { text: `Changed to ${b.to} lanes at once${b.from === null ? "" : ` (was ${b.from})`}. Running lanes keep running; no new lane starts until fewer than ${b.to} hold a slot.`, problem: false };
  const resumed = b.wake !== null && b.wake.startsWith("woke:") ? " Loomwright resumed the run's coordinator to start them." : "";
  return { text: `Changed to ${b.to} lanes at once${b.from === null ? "" : ` (was ${b.from})`}. Loomwright starts lanes in the new free slots at its next fill.${resumed}`, problem: false };
}

/** D175: the owner's newest Change of the count, from the kernel's event. */
export function lanesAtOnceLastText(last: LanesAtOnceLast): string {
  const when = timeText(last.at);
  if (!last.ok) return `Your change to ${last.to} lanes at once at ${when} didn't happen: ${safe(last.said) || "Loomwright gave no reason"}`;
  return `You changed this run to ${last.to} lanes at once at ${when}${last.from === null ? "" : ` (was ${last.from})`}.`;
}

/**
 * D175: a live per-PR run's lanes at once, and the owner's Change: Loomwright's declared `automate-lane-parallel`
 * (2 to 10). A raise lets Loomwright's next fill start lanes; a lower stops none. Shown with why not when the run
 * can't change (a wave run, a finished one, an install without the action).
 */
export function LanesAtOnceControl({ api, workspace, parentRunId, view, last, onChanged }: { readonly api: TabProps["api"]; readonly workspace: number; readonly parentRunId: string; readonly view: LanesAtOnce; readonly last: LanesAtOnceLast | null; readonly onChanged: () => void }) {
  const [want, setWant] = useState<number>(view.value);
  // A new count read from Loomwright (this Change, or one from elsewhere) resets the pick to it.
  useEffect(() => setWant(view.value), [view.value]);
  const [busy, setBusy] = useState(false);
  const [said, setSaid] = useState<LaneSaid | null>(null);
  const id = useId();
  const choices = Array.from({ length: view.max - view.min + 1 }, (_, i) => i + view.min);
  const go = async (): Promise<void> => {
    if (busy || want === view.value) return;
    setBusy(true);
    const reply = await changeLanesAtOnce(api, workspace, { parent_run_id: parentRunId, lanes: want });
    setBusy(false);
    setSaid(lanesAtOnceSaid(reply));
    onChanged();
  };
  return (
    <div className="loomwright-area lanes-at-once" data-testid="lanes-at-once" data-value={view.value} data-changeable={view.changeable ? "true" : "false"}>
      <p>
        <strong data-testid="lanes-at-once-value">{`${view.value} lanes at once`}</strong>
        <span className="loomwright-quiet">{" in this run"}</span>
      </p>
      {view.changeable ? (
        <p className="loomwright-start-actions">
          <label htmlFor={id}>Change to</label>{" "}
          <select id={id} className="field-control" value={String(want)} disabled={busy} onChange={(e) => { setWant(Number(e.target.value)); setSaid(null); }} data-testid="lanes-at-once-pick">
            {choices.map((n) => (
              <option key={n} value={String(n)}>
                {String(n)}
              </option>
            ))}
          </select>{" "}
          <Button size="row" variant="secondary" loading={busy} disabled={busy || want === view.value} onClick={() => void go()} data-testid="lanes-at-once-change">
            Change
          </Button>
          <span className="loomwright-quiet">{" More lanes start at Loomwright's next fill; fewer stops no running lane."}</span>
        </p>
      ) : (
        <p className="loomwright-quiet" data-testid="lanes-at-once-why">{safe(view.why ?? "")}</p>
      )}
      {said === null ? null : (
        <LaneSaidLine said={said} testId="lanes-at-once-said" as="p" quiet="loomwright-note" />
      )}
      {said !== null || last === null ? null : <p className="loomwright-quiet" data-testid="lanes-at-once-last">{lanesAtOnceLastText(last)}</p>}
    </div>
  );
}

/** D174: a commit's short form, as GitHub shows it. */
const shortSha = (sha: string): string => safe(sha.slice(0, 7));

/** D174: why the Re-check is offered, plainly: the PR changed since the lane parked, and what Re-check does. */
export function recheckText(recheck: LaneRecheck): string {
  return `Its PR changed since it parked (was ${shortSha(recheck.parked_sha)}, now ${shortSha(recheck.head_sha)}). Re-check runs Loomwright's review on the new version; it never merges.`;
}

/** D174: what the Re-check said, by the kernel's answer. */
function recheckSaid(lane: string, reply: Reply<LaneRecheckResponse>): LaneSaid {
  if (reply.kind === "ok") return { text: `${safe(lane)} is being re-checked: Loomwright is reviewing ${shortSha(reply.body.head_sha)} and parks it again for your merge when it is done (${safe(reply.body.line)}).`, problem: false };
  return laneFailed(replyFailed(reply, { action: "Review a lane's PR again", request: "POST /loomwright/workspaces/:id/lanes/recheck", undone: "nothing was reviewed", check: "Read the lane before you press it again." }));
}

/**
 * D174: the owner's "Re-check this PR" on a lane parked for the merge whose PR head moved since it parked. The kernel
 * checks every fact again and runs Loomwright's declared `automate-lane-redrain`; one press at a time, and never a merge.
 */
export function RecheckPr({ api, workspace, parentRunId, lane, recheck, onRechecked }: { readonly api: TabProps["api"]; readonly workspace: number; readonly parentRunId: string; readonly lane: string; readonly recheck: LaneRecheck; readonly onRechecked: () => void }) {
  const [busy, setBusy] = useState(false);
  const [said, setSaid] = useState<LaneSaid | null>(null);
  const go = async (): Promise<void> => {
    if (busy) return;
    setBusy(true);
    const reply = await recheckLanePr(api, workspace, { parent_run_id: parentRunId, lane });
    setBusy(false);
    setSaid(recheckSaid(lane, reply));
    onRechecked();
  };
  return (
    <div className="lanes-recheck" role="note" data-testid="lanes-recheck">
      <p data-testid="lanes-recheck-why">{recheckText(recheck)}</p>
      <Button size="row" variant="secondary" loading={busy} disabled={busy || (said !== null && !said.problem)} onClick={() => void go()} data-testid="lanes-recheck-go">
        Re-check this PR
      </Button>
      {said === null ? null : (
        <LaneSaidLine said={said} testId="lanes-recheck-said" />
      )}
    </div>
  );
}

/** D174: the lane's newest owner Re-check and how it went, from the kernel's event. */
export function RecheckLastNote({ lane, last }: { readonly lane: string; readonly last: LaneRecheckLast }) {
  const moved = last.parked_sha === "" || last.head_sha === "" ? "" : ` (${shortSha(last.parked_sha)} → ${shortSha(last.head_sha)})`;
  return (
    <p className="loomwright-quiet" role="note" data-testid="lanes-recheck-last">
      {last.ok
        ? `You re-checked ${safe(lane)}'s PR at ${timeText(last.at)}${moved}: Loomwright started its review on the new version.`
        : `Your re-check of ${safe(lane)}'s PR at ${timeText(last.at)}${moved} did not start: ${safe(last.said) || "Loomwright gave no reason"}`}
    </p>
  );
}

/** Loomwright's bound on a note to a lane (`--owner-note-file`: at most 8 KiB of UTF-8). */
export const TELL_LANE_MAX_BYTES = 8 * 1024;

/** Why "Tell this lane" is off for a lane, in the owner's words (the kernel's `tell`). */
export const TELL_LANE_WHY: Readonly<Record<Exclude<LaneTellState, "ready" | "ready_working">, string>> = Object.freeze({
  needs_loomwright: "Can't be sent: telling a lane something needs Loomwright 18.13.0 or later. Update Loomwright, then send it.",
  working: "You can write to it once it pauses. This Loomwright can't pass a note to a working lane, so its PR may merge first.",
  starting: "It is starting again; you can send this once it is working.",
  waiting_question: "Answer its question first.",
  closed: "The run has finished; nothing more can be told to this lane.",
});

/** UTF-8 bytes of `text`, as Loomwright counts the note. */
const utf8Bytes = (text: string): number => new TextEncoder().encode(text).length;

/** D116: the most milliseconds between two asks of where a note stands, after its send's answer never arrived. */
export const TELL_CONFIRM_MS = 2000;

/** D116: how many asks that get no answer before the box says it can't tell (a `pending` answer never counts). */
export const TELL_CONFIRM_TRIES = 5;

/** D116: the most asks in all, past Loomwright's own 180 s lane-launch bound at the longest interval. */
const TELL_CONFIRM_MAX_ASKS = 120;

/** What the box says after a send. `sent`: Loomwright queued it. `checking`: the answer never arrived, so it asks. */
type TellSaid = { readonly tone: "sent" | "problem" | "checking"; readonly text: string; readonly failure?: Failure };
const TELL: FailedStep = { action: "Send a note to a lane", request: "POST /loomwright/workspaces/:id/lanes/tell", undone: "nothing was sent", check: "Read the lane before you send it again." };
const tellFailed = (failure: Failure): TellSaid => ({ tone: "problem", text: failure.text, failure });

/** A sent note, by which of Loomwright's two commands took it: `lane-note` leaves it for a working lane, the other resumed a parked one. */
const sentText = (lane: string, noteId: string, line: string): string =>
  line.startsWith("lane-note:")
    ? `Sent to ${safe(lane)}.`
    : `Sent to ${safe(lane)}. Loomwright queued your note${noteId === "" ? "" : ` (${safe(noteId)})`} and resumed the lane; it reads it once, as your input.`;

/** Nothing written yet. */
const NO_NOTE: { readonly text: string; readonly id: string } = Object.freeze({ text: "", id: "" });

/** A fresh id for one note the owner writes (D116): the kernel never queues one id twice. */
const newNoteId = (): string => crypto.randomUUID();

const pause = (ms: number): Promise<void> => new Promise((done) => setTimeout(done, ms));

/**
 * "Tell this lane": the owner's note to one lane. For a parked one the kernel writes it to a file Loomwright reads
 * (`lane-launch --resume-run <lane run> --owner-note-file`, Loomwright 18.13.0 on), which queues it and resumes the
 * lane's own run; the lane's driver records it and hands it to the lane once, as untrusted owner input. Send is on only
 * when the kernel says `ready` (a parked lane, a capable install) or `ready_working`; otherwise the reason shows as a
 * status, before Send. A working lane (`ready_working`) is never interrupted: Loomwright keeps the note, hands it over at
 * the lane's next step and holds the lane's own merge until then (`lane-note`), and `LaneNotes` shows where it stands.
 * A lane that finishes with a note unsent keeps the box, so the words are never lost; any other finished lane has none.
 *
 * D116 (live 2026-12-16): the send's answer can fail to arrive (a slow kernel, a dropped connection) while the note is
 * queued. Each note carries the app's own id (`client_note_id`, new when the text changes), so the box then asks the
 * kernel where that note stands and says "Sent" when it was queued; a second Send of the same note never queues it twice.
 * The lane resumed by a sent note reads "working", and that is said as what the note did, never as a refusal. The box is
 * never disabled, only read-only while a send runs, so a lane read that turns the lane untellable never takes the focus
 * from a note being written (a disabled textarea drops it, and the next keys go to the window's shortcuts).
 */
function TellLane({ api, workspace, parentRunId, lane, tell, finished, wave, stopping = false, onSent, onWriting, pollMs }: { readonly finished: boolean; readonly wave: boolean; readonly onWriting: () => void; readonly stopping?: boolean; readonly api: TabProps["api"]; readonly workspace: number; readonly parentRunId: string; readonly lane: string; readonly tell: LaneTellState; readonly onSent: () => void; readonly pollMs: number }) {
  const id = useId();
  // D191: the note is kept while the window is open, with its id, so sending it again after going away never queues it twice.
  const [note, setNote] = useDraft(`lane-note:${workspace}:${parentRunId}:${lane}`, NO_NOTE);
  const { text } = note;
  const [busy, setBusy] = useState(false);
  const [said, setSaid] = useState<TellSaid | null>(null);
  const noteId = useRef(note.id === "" ? newNoteId() : note.id);
  const box = useRef<HTMLTextAreaElement>(null);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const ready = (tell === "ready" || tell === "ready_working") && !stopping && !finished;
  const bytes = utf8Bytes(text);
  const tooLong = bytes > TELL_LANE_MAX_BYTES;
  const blank = text.trim() === "";
  const edit = (next: string): void => {
    // Another text is another note: a new id, so a send of it is never taken for the last one.
    if (next !== text) noteId.current = newNoteId();
    setNote(next === "" ? NO_NOTE : { text: next, id: noteId.current });
    if (said?.tone !== "checking") setSaid(null);
    if (next !== "") onWriting();
  };
  /** Asks where the note stands until the kernel says, or until it has not answered `TELL_CONFIRM_TRIES` times. */
  const confirm = async (cid: string, failure: Failure): Promise<TellSaid> => {
    const every = Math.min(pollMs, TELL_CONFIRM_MS);
    let unanswered = 0;
    for (let ask = 0; ask < TELL_CONFIRM_MAX_ASKS; ask += 1) {
      if (ask > 0) await pause(every);
      if (!mounted.current) break;
      const read = await readTellStatus(api, workspace, cid, { parent_run_id: parentRunId, lane });
      if (read.kind === "ok") {
        const st = read.body;
        if (st.state === "sent") return { tone: "sent", text: sentText(lane, st.note_id, st.line) };
        if (st.state === "not_sent") return { tone: "problem", text: safe(st.message === "" ? `Not sent to ${lane}: ${st.error.replace(/_/g, " ")}.` : st.message) };
        if (st.state === "none") return { tone: "problem", text: `Not sent to ${safe(lane)}: the kernel never got the note. Send it again; the same note is never queued twice.`, failure };
        if (mounted.current) setSaid({ tone: "checking", text: `Sending to ${safe(lane)}: ${tell === "ready_working" ? "Loomwright has not answered yet." : "Loomwright is still starting the lane with your note."}` });
        continue;
      }
      unanswered += 1;
      if (unanswered >= TELL_CONFIRM_TRIES) break;
    }
    return { tone: "problem", text: `Studio can't tell yet whether ${safe(lane)} got the note. Read the lane before sending again; sending this same note again never queues it twice.`, failure };
  };
  const send = async (): Promise<void> => {
    setBusy(true);
    setSaid(null);
    const cid = noteId.current;
    const reply = await tellOneLane(api, workspace, { parent_run_id: parentRunId, lane, note: text, client_note_id: cid });
    let outcome: TellSaid;
    if (reply.kind === "ok") outcome = { tone: "sent", text: sentText(lane, reply.body.note_id, reply.body.line) };
    else if (reply.kind === "refused") outcome = tellFailed(replyFailed(reply, TELL));
    else {
      // The answer never arrived: the note may be queued. Ask before saying anything about it.
      const failure = replyFailed(reply, TELL);
      if (mounted.current) setSaid({ tone: "checking", text: `The kernel didn't answer; checking whether ${safe(lane)} got the note…` });
      outcome = await confirm(cid, failure);
    }
    // Sent: the note is over, also when the owner has moved on meanwhile.
    if (outcome.tone === "sent") setNote((now) => (now.id === cid ? NO_NOTE : now));
    if (!mounted.current) return;
    setBusy(false);
    setSaid(outcome);
    if (outcome.tone === "sent") noteId.current = newNoteId();
    // A Send click leaves focus on the button; give it back to the box when nothing else took it.
    if (document.activeElement === null || document.activeElement === document.body) box.current?.focus({ preventScroll: true });
    onSent();
  };
  // "Working" is the pre-check before Send. Once this box's note resumed the lane, it is what the note did.
  const resumedByNote = said?.tone === "sent" && (tell === "working" || tell === "starting");
  const why = ready || busy || resumedByNote ? null : stopping ? "It is stopping." : finished ? "This lane has finished, so it can't read a note." : tell === "ready" || tell === "ready_working" ? null : TELL_LANE_WHY[tell];
  // D130: the box starts folded while there is nothing to send to (the lane works, waits on its own question, or is
  // closed) and no draft; the reason stays in view on the fold, quietly, since it is a state, not an error. It opens by
  // itself when the lane can be told, or with a draft, a send or its answer, and the owner can open it to draft early.
  // D116: a lane read only ever opens it. Once open it stays open, whatever the lane reads next, so a racy read never
  // hides a box the owner has clicked into; only the owner's own click on the summary folds it again. The owner's fold
  // holds until a new reason to open arrives (the lane becomes tellable again, a send starts, or its answer comes), so
  // state and the native <details> never disagree and a send's answer is never left inside a folded box.
  const wants = ready || text !== "" || busy || said !== null;
  const reason = wants ? `${ready}|${text !== ""}|${busy}|${said === null ? "" : `${said.tone}:${said.text}`}` : "";
  const [stays, setStays] = useState(wants);
  const [folded, setFolded] = useState(false);
  const [seen, setSeen] = useState(reason);
  if (reason !== seen) {
    setSeen(reason);
    if (wants) setFolded(false);
  }
  if (wants && !stays) setStays(true);
  const open = !folded && (wants || stays);
  if (finished && text === "" && !busy) return null;
  return (
    <details
      className="loomwright-tell lanes-tell"
      open={open}
      // The browser fires toggle for React's own opening too; only the owner's own open or close differs from `open`.
      onToggle={(e) => {
        const now = e.currentTarget.open;
        if (now === open) return;
        setFolded(!now);
        if (now) setStays(true);
      }}
      aria-label={`Tell ${safe(lane)}`}
      data-testid="lanes-tell"
      data-tell={tell}
    >
      <summary>
        <Chevron />
        <span className="loomwright-tell-title">Tell this lane</span>
        {why === null ? null : (
          <span id={`${id}-why`} className="loomwright-quiet" role="status" data-tone="attention" data-testid="lanes-tell-status">
            {why}
          </span>
        )}
      </summary>
      <div className="loomwright-tell-body">
        <label className="loomwright-sr-only" htmlFor={id}>
          Tell this lane
        </label>
        <textarea
          ref={box}
          id={id}
          className="field-control"
          rows={2}
          value={text}
          readOnly={busy}
          aria-readonly={busy ? "true" : undefined}
          onChange={(e) => edit(e.target.value)}
          aria-describedby={`${id}-why`}
          data-testid="lanes-tell-text"
        />
        <div className="loomwright-ready-foot">
          <Button variant="secondary" size="row" disabled={!ready || blank || tooLong} loading={busy} onClick={() => void send()} data-testid="lanes-tell-send">
            Send to lane
          </Button>
          {why !== null ? null : (
            <span id={`${id}-why`} className={tooLong ? "loomwright-problem" : "loomwright-quiet"} data-testid="lanes-tell-size">
              {tooLong
                ? `${bytes} bytes; Loomwright takes at most ${TELL_LANE_MAX_BYTES} (8 KiB).`
                : resumedByNote
                  ? tell === "starting"
                    ? `${safe(lane)} is starting again with your note.`
                    : `${safe(lane)} is working on your note; you can write to it again once it pauses.`
                  : tell === "ready_working"
                  ? `${safe(lane)} is working. It reads this when its current step ends, and its PR won't merge on its own before then${wave ? ", but the wave's PR doesn't wait for it" : ""}. Plain text; no home-folder paths, e-mail addresses or tokens.`
                  : "Sending a note starts the lane again. Plain text; no home-folder paths, e-mail addresses or tokens."}
            </span>
          )}
        </div>
        {said === null ? null : (
          <FailureLine report={said.failure?.report}>
            <p className={said.tone === "problem" ? "loomwright-problem" : "loomwright-quiet"} role={said.tone === "problem" ? "alert" : "status"} data-testid="lanes-tell-said" data-said={said.tone}>
              {said.text}
            </p>
          </FailureLine>
        )}
      </div>
    </details>
  );
}

/** Why a reply can't be sent now, in the owner's words (the kernel's `reply_blocked`). */
const REPLY_BLOCK_WORDS: Readonly<Record<string, string>> = Object.freeze({
  run_live: "It is working now, or something else holds the run; you can reply once its turn ends.",
  continuation_queued: "Your reply is queued; the run carries on from it next.",
  resume_queued: "The run is about to carry on by itself; you can reply after that turn.",
  lanes_running: "Another run's lanes are working in this project; you can reply once they finish.",
  kill_switch_engaged: "Everything is stopped; turn the stop off to reply.",
});

/** The run's coordinator, from the Tasks card's own read (`GET /automate/paused-runs`); one read for the page. An empty `runId` reads nothing. */
function useCoordinator(api: TabProps["api"], workspace: number, runId: string, pollMs: number) {
  const { read, reload, reading, lastOkAt } = usePolledRead(runId === "" ? "" : `lane-coordinator:${workspace}:${runId}`, () => send<PausedRunsResponse>(api, { method: "GET", path: "/automate/paused-runs" }), () => true, pollMs);
  const run = runId === "" ? undefined : read.lastOk?.runs.find((r) => r.run_id === runId && r.workspace_id === workspace);
  return { run, reload, reading, lastOkAt };
}

/** The run's coordinator: its last message and the reply box. */
function CoordinatorReply({ api, coordinator }: { readonly api: TabProps["api"]; readonly coordinator: ReturnType<typeof useCoordinator> }) {
  const { run, reload, reading, lastOkAt } = coordinator;
  const last = run?.last_session ?? null;
  if (run === undefined || last === null) return null;
  const blocked = run.reply_blocked;
  return (
    <section className="loomwright-area" aria-label="The run's coordinator" data-testid="lanes-coordinator">
      <div className="loomwright-bar">
        <h4 className="loomwright-label">{`The run's coordinator (session #${last.id})`}</h4>
        <ReadControl reading={reading} lastOkAt={lastOkAt} onRefresh={reload} label="Refresh the coordinator" testId="lanes-coordinator-read" />
      </div>
      {last.message === null ? null : (
        <p className="loomwright-quiet parked-run-last" data-testid="lanes-coordinator-report">
          <SessionReport run={run} message={last.message} testId="lanes-coordinator-last" head={sessionReportHead(last.id)} className="parked-run-last-text" />
        </p>
      )}
      <RunReply
        run={run}
        offline={false}
        onReply={async (r, text) => {
          const result = await replyToRun(api, r, text);
          reload();
          return result;
        }}
      />
      {blocked === undefined || blocked === null || last.status === "running" || last.status === "starting" ? null : (
        <p className="loomwright-quiet" data-testid="lanes-coordinator-blocked">
          {REPLY_BLOCK_WORDS[blocked] ?? "You can't reply to it now."}
        </p>
      )}
    </section>
  );
}

/**
 * The header's counts, in the owner's order; zeros left out except running and waiting on you. D184: they count the rows
 * below: an earlier try is not a lane of its own, a put-off lane is "deferred", and "abandoned" is only what was dropped.
 */
export function laneCountParts(c: NonNullable<LanePageView["counts"]>): readonly { readonly kind: string; readonly n: number; readonly words: string }[] {
  const rows = rowCounts(c);
  const parts = [
    { kind: "running", n: c.running, words: "running" },
    { kind: "waiting", n: c.waiting, words: "waiting on you" },
    { kind: "done", n: c.done, words: "done" },
    { kind: "closing", n: c.closing ?? 0, words: "closing out" },
    { kind: "stopped", n: c.stopped, words: "stopped" },
    { kind: "deferred", n: rows.deferred, words: "deferred" },
    { kind: "abandoned", n: rows.abandoned, words: "abandoned" },
    { kind: "tries", n: rows.tries, words: rows.tries === 1 ? "earlier try" : "earlier tries" },
  ];
  return parts.filter((p) => p.n > 0 || p.kind === "running" || p.kind === "waiting");
}

/** Why a lane needs the owner, in one short line for the page's head. */
export function needsOwnerWords(lane: LaneDetail): string {
  const asks = lane.questions.filter(asksOwner).length;
  if (asks > 0) return asks === 1 ? "asks you a question" : `asks you ${asks} questions`;
  if (laneStalled(lane)) return "stalled: Continue picks it up";
  if (networkRetryable(lane)) return "stopped: GitHub could not be reached";
  if (lane.recheck != null) return "its PR changed since it parked: Re-check it";
  return "waits on you";
}

/**
 * 2026-12-23 (owner): what waits on the owner, at the top whatever the sort or fold: one line per lane, with Show,
 * which opens the lane's block and scrolls to it, where its own answer, Continue, Retry or Re-check is.
 */
function NeedsYou({ lanes, onShow }: { readonly lanes: readonly LaneDetail[]; readonly onShow: (lane: string) => void }) {
  if (lanes.length === 0) return null;
  return (
    <section className="lanes-needs" aria-label="Waiting on you" data-testid="lanes-needs-you">
      <ul className="lanes-needs-list">
        {lanes.map((l) => (
          <li key={l.lane} className="lanes-needs-row" data-lane={l.lane} data-testid="lanes-needs-you-lane">
            <span className="lanes-needs-mark" aria-hidden="true" />
            <span>
              <strong className="loomwright-mono">{safe(l.lane)}</strong>
              {` ${needsOwnerWords(l)}`}
              {l.item === null ? null : <span className="loomwright-quiet">{` · ${laneItemTitle(l.item)}`}</span>}
            </span>
            <Button size="row" variant="secondary" onClick={() => onShow(l.lane)} data-testid="lanes-needs-you-show">
              {`Show ${safe(l.lane)}`}
            </Button>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** The Run details fold's summary: how many items are left, then what the fold holds (no coordinator once it waits on the owner above the fold). Pure. */
export function detailsSummary(run: Pick<LanePageView, "pool">, coordinatorInFold: boolean = true): string {
  const queue = run.pool?.queue ?? null;
  const holds = coordinatorInFold ? "lane slots, coordinator and merge check" : "lane slots and merge check";
  if (queue === null) return `${holds.charAt(0).toUpperCase()}${holds.slice(1)}`;
  const left = queue.left === 0 ? "No item left" : `${queue.left} ${queue.left === 1 ? "item" : "items"} left`;
  return `${left} · ${holds}`;
}

/** Where the page keeps whether a lane's earlier tries show, beside the lanes' own folds. */
const triesKey = (lane: string): string => `tries:${lane}`;

const RUN_LANES_ROUTE = "GET /loomwright/workspaces/:id/lanes/:run_id";

/** One run's Lanes page. */
function RunLanesPage({ api, workspace, runId, focusLane, focusWorking, pollMs }: { readonly api: TabProps["api"]; readonly workspace: number; readonly runId: string; readonly focusLane: string | null; readonly focusWorking: boolean; readonly pollMs: number }) {
  const { read, reload, reading, lastOkAt } = usePolledRead(`lane-page:${workspace}:${runId}`, () => readLanePage(api, workspace, runId), (body) => !body.run.settled, pollMs);
  const run = read.lastOk?.run;
  const overlap = useLanesOverlap(api, workspace, runId, pollMs, run !== undefined && !run.settled);
  const live = run !== undefined && !run.settled && run.lanes.some((l) => l.kernel_state === "running" || l.kernel_state === "awaiting_input" || l.kernel_state === "resuming");
  const now = useNow(live);
  const failed = read.latest !== undefined && read.latest.kind !== "ok" ? read.latest : undefined;
  // Read only while the page has its Run details (an unsettled run), as before the coordinator could move out of it.
  const coordinator = useCoordinator(api, workspace, run === undefined || run.settled ? "" : run.parent_run_id, pollMs);
  const [sort, setSort] = useKept<LaneSort>(`lanes:${workspace}:${runId}:sort`, "working");
  // The owner's own opens and folds, by lane; a lane the owner never touched follows `laneOpenByDefault`.
  const [folds, setFolds] = useKept<ReadonlyMap<string, boolean>>(`lanes:${workspace}:${runId}:folds`, () => new Map());
  const [shown, setShown] = useState<string | null>(focusLane);
  // A `&lane=` link followed while the page is open opens and scrolls to that lane too.
  useEffect(() => setShown(focusLane), [focusLane]);
  // D191: Back or Forward to a run or a lane that has gone lands on its nearest parent, and says so.
  const runGone = run === undefined && failed?.kind === "refused" && failed.status === 404;
  const laneGone = run !== undefined && focusLane !== null && !run.lanes.some((l) => l.lane === focusLane);
  useGoneAfterReturn(runGone || laneGone ? "gone" : run === undefined ? "reading" : "here", () => {
    if (runGone) navigation.fallBack(workspaceLink(workspace, "lanes"), "That run is no longer there, so these are the project's runs.");
    else navigation.fallBack(lanesLink(workspace, runId), `Lane ${safe(focusLane ?? "")} is no longer in this run, so these are the run's lanes.`);
  });
  const sortId = useId();
  const pageRef = useRef<HTMLElement>(null);
  // The workspace card's Lanes link (`&focus=working`): once the lanes are read, the page's head and its working lanes are in view.
  const arrived = useRef(false);
  const hasRun = run !== undefined;
  useEffect(() => {
    if (!focusWorking || !hasRun || arrived.current || focusLane !== null) return;
    arrived.current = true;
    // The page's head (counts, what waits on you) and the list under it, clear of the sticky tab strip.
    const head = pageRef.current;
    if (head === null) return;
    const tabs = document.querySelector(".loomwright-tabs");
    head.style.scrollMarginTop = `${Math.ceil(tabs?.getBoundingClientRect().height ?? 0) + 8}px`;
    head.scrollIntoView?.({ block: "start" });
  }, [focusWorking, hasRun, focusLane]);
  if (run === undefined) {
    return (
      <>
        {failed !== undefined ? null : (
          <Loading text="Reading the run's lanes…" testId="lanes-state" onRetry={reload}>
            <SkeletonLines shape="cards" />
          </Loading>
        )}
        {failed === undefined ? null : (
          <Unreadable latest={failed} route={RUN_LANES_ROUTE} of={runId}>
            {/* A run the kernel doesn't know: its own sentence says it all. */}
            {(why) => <Note testId="lanes-state">{failed.kind === "refused" && failed.status === 404 && failed.message !== undefined ? asSentence(why) : `The lanes can't be read: ${why}.`}</Note>}
          </Unreadable>
        )}
        {failed === undefined ? null : <ReadControl reading={reading} lastOkAt={lastOkAt} onRefresh={reload} label="Read the lanes again" testId="lanes-read" />}
      </>
    );
  }
  const staleAt = failed !== undefined && lastOkAt !== undefined ? clockText(lastOkAt) : null;
  const overlapByLane = run.settled || overlap.view === null || !overlap.view.supported ? undefined : lanesOverlapOf(overlap.view, run.parent_run_id);
  const tokens = run.lanes.reduce((n, l) => n + l.counted_tokens, 0);
  const atOnce = run.lanes_at_once?.value ?? run.pool?.max ?? null;
  const isOpen = (l: LaneDetail): boolean => folds.get(l.lane) ?? (l.lane === shown || laneOpenByDefault(l));
  const setAll = (open: boolean): void => setFolds(new Map(run.lanes.flatMap((l) => [[l.lane, open] as const, [triesKey(l.lane), open] as const])));
  const lanes = sortLanes(run.lanes, sort);
  // D184: one row per item: a lane's earlier tries fold under it, closed until opened or a link names one of them.
  const groups = foldTries(lanes);
  const triesOpen = (l: LaneDetail, tries: readonly LaneDetail[]): boolean => folds.get(triesKey(l.lane)) ?? tries.some((t) => t.lane === shown);
  const toggle = (key: string, was: boolean): void => setFolds((prev) => new Map([...prev, [key, !was]]));
  const needs = run.settled ? [] : lanes.filter(laneNeedsOwner);
  const show = (lane: string): void => {
    setFolds((prev) => new Map([...prev, [lane, true]]));
    // A new value each time, so a second Show of the same lane scrolls to it again.
    setShown(null);
    setTimeout(() => setShown(lane), 0);
  };
  const block = (l: LaneDetail, tries: readonly LaneDetail[] = []): ReactNode => (
    <LaneBlock
      key={l.lane}
      api={api}
      workspace={workspace}
      run={run}
      lane={l}
      now={now}
      onChanged={reload}
      staleAt={staleAt}
      focused={l.lane === shown}
      open={isOpen(l)}
      onToggle={() => toggle(l.lane, isOpen(l))}
      onWriting={() => setFolds((prev) => (prev.get(l.lane) === true ? prev : new Map([...prev, [l.lane, true]])))}
      overlap={overlapByLane?.get(l.lane)}
      pollMs={pollMs}
      tries={tries}
      triesOpen={triesOpen(l, tries)}
      onToggleTries={() => toggle(triesKey(l.lane), triesOpen(l, tries))}
      renderTry={block}
    />
  );
  const hasDetails = !run.settled;
  // 2026-12-23 (owner): a coordinator waiting on the owner's reply shows at the top, under what waits on you; otherwise it stays in Run details.
  const coordinatorOnTop = hasDetails && coordinator.run !== undefined && canReply(coordinator.run);
  return (
    <section ref={pageRef} className="loomwright-area lanes-page" aria-label={`Lanes of ${safe(run.parent_run_id)}`} data-testid="lanes-page" data-run={run.parent_run_id}>
      {/* 2026-12-23 (owner): one compact head: the run, its counts, tokens and lanes at once; the rest folds below. */}
      <header className="lanes-head">
        <span className="loomwright-mono lanes-head-run">{safe(run.parent_run_id)}</span>
        {run.settled ? <Badge tone="neutral">Finished</Badge> : null}
        {run.counts === null ? (
          <span className="loomwright-quiet" data-testid="lanes-summary">
            No lane on the table yet.
          </span>
        ) : (
          <ul className="lanes-counts" aria-label={`${rowCounts(run.counts).total} ${rowCounts(run.counts).total === 1 ? "lane" : "lanes"}`} data-testid="lanes-summary">
            {laneCountParts(run.counts).map((p) => (
              <li key={p.kind} data-kind={p.kind} data-zero={p.n === 0 ? "true" : undefined} data-testid="lanes-count">
                <strong>{p.n}</strong> {p.words}
              </li>
            ))}
          </ul>
        )}
        <span className="loomwright-quiet" title={`${tokenWords(tokens)} across lanes, counted against ${safe(run.agent)}`} data-testid="lanes-total-tokens">
          {`${compactCount(tokens)} tokens`}
        </span>
        {atOnce === null || run.settled ? null : (
          <span className="loomwright-quiet" data-testid="lanes-head-at-once">
            {`${atOnce} at once`}
          </span>
        )}
        <ReadControl reading={reading} lastOkAt={lastOkAt} onRefresh={reload} label="Read the lanes again" testId="lanes-read" />
      </header>
      {failed === undefined || staleAt === null ? null : <Unreadable latest={failed} route={RUN_LANES_ROUTE} of={runId}>{(why) => <Note testId="lanes-stale">{staleLanesText(failed, staleAt, why)}</Note>}</Unreadable>}
      {run.read_error === null ? null : <Note testId="lanes-read-error">{`Loomwright's lane state can't be read now (${safe(run.read_error)}); the kernel's own reads still show.`}</Note>}
      <NeedsYou lanes={needs} onShow={show} />
      {/* Between lanes the card's Lanes link still opens here: say it, rather than leave "0 running" to be read as a fault. */}
      {run.settled || live || needs.length > 0 || run.lanes.length === 0 || run.lane_states_read === false ? null : <Note testId="lanes-idle">No lane is working right now. The run is still open, and its lanes so far are below.</Note>}
      {coordinatorOnTop ? <CoordinatorReply api={api} coordinator={coordinator} /> : null}
      {hasDetails ? (
        <details className="loomwright-tell lanes-details" data-testid="lanes-details">
          <summary>
            <Chevron />
            <span className="loomwright-tell-title">Run details</span>
            <span className="loomwright-quiet">{detailsSummary(run, !coordinatorOnTop)}</span>
          </summary>
          <div className="lanes-details-body">
            <LanePool run={run} />
            {/* D175: the run's lanes at once, and the owner's Change through Loomwright's automate-lane-parallel. */}
            {run.lanes_at_once == null ? null : <LanesAtOnceControl api={api} workspace={workspace} parentRunId={run.parent_run_id} view={run.lanes_at_once} last={run.lanes_at_once_last ?? null} onChanged={reload} />}
            {coordinatorOnTop ? null : <CoordinatorReply api={api} coordinator={coordinator} />}
            <OverlapSummary view={overlap.view} reading={overlap.reading} onRefresh={overlap.refresh} failed={overlap.failed} />
          </div>
        </details>
      ) : null}
      {run.lanes.length === 0 ? (
        <Note testId="lanes-none">No lane has started yet.</Note>
      ) : (
        <div className="lanes-list-wrap">
          <div className="lanes-list-bar" data-testid="lanes-list-bar">
            <label htmlFor={sortId} className="loomwright-quiet">
              Sort
            </label>
            <select id={sortId} className="field-control lanes-sort" value={sort} onChange={(e) => setSort(e.target.value as LaneSort)} data-testid="lanes-sort">
              {LANE_SORTS.map((s) => (
                <option key={s.value} value={s.value}>
                  {s.words}
                </option>
              ))}
            </select>
            <span className="lanes-list-bar-end">
              <Button size="row" variant="ghost" onClick={() => setAll(true)} data-testid="lanes-expand-all">
                Expand all
              </Button>
              <Button size="row" variant="ghost" onClick={() => setAll(false)} data-testid="lanes-collapse-all">
                Collapse all
              </Button>
            </span>
          </div>
          <ul className="loomwright-rows lanes-list" data-testid="lanes-list">
            {groups.map(({ lane: l, tries }) => block(l, tries))}
          </ul>
        </div>
      )}
      <p className="loomwright-quiet">
        Answers and the run's own controls are also on the <a className="loomwright-link" href={workspaceLink(workspace, "queue")}>Queue tab</a>.
      </p>
    </section>
  );
}

/** The step a lane is on: its active (or waiting, held, in-trouble) step's name, else null. */
export function currentStep(lane: Pick<LaneDetail, "steps">): string | null {
  const step = lane.steps.find((st) => st.state === "active" || st.state === "waiting" || st.state === "held" || st.state === "trouble");
  return step === undefined ? null : step.name;
}

/**
 * A lane's waiting question on its Running now row (2026-12-12): the kernel-held card answered in place, with the
 * Approvals screen's form. A question with no card (a scope hold, or one the kernel holds no card for) links to the
 * lane's block, which answers it with Loomwright's `lane-answer`.
 */
function WaitingQuestion({ api, workspace, runId, lane, onAnswered }: { readonly api: TabProps["api"]; readonly workspace: number; readonly runId: string; readonly lane: string; readonly onAnswered: () => void }) {
  const approvals = useResource("approvals", api);
  const cards = pendingLaneCards(approvals?.data?.approvals, runId, lane);
  if (cards.length === 0) {
    return (
      <a className="loomwright-link loomwright-item-evidence" href={laneLink(workspace, runId, lane)} data-testid="lanes-now-answer-link">
        {`Answer ${safe(lane)}'s question`}
      </a>
    );
  }
  return <LaneQuestionAnswers api={api} run={runId} lane={lane} onAnswered={onAnswered} />;
}

/** One unfinished run's live lanes for Running now, each one click from its block (log, steps and question). */
function RunningRun({ api, workspace, runId, pollMs }: { readonly api: TabProps["api"]; readonly workspace: number; readonly runId: string; readonly pollMs: number }) {
  const { read, reload } = usePolledRead(`lane-page:${workspace}:${runId}`, () => readLanePage(api, workspace, runId), (body) => !body.run.settled, pollMs);
  const run = read.lastOk?.run;
  if (run === undefined) {
    return (
      <li className="loomwright-item" data-testid="lanes-now-run" data-run={runId}>
        <a className="loomwright-link loomwright-mono" href={lanesLink(workspace, runId)}>
          {safe(runId)}
        </a>
        {read.latest === undefined || read.latest.kind === "ok" ? <LoadingLine text="Reading its lanes…" className="loomwright-quiet" onRetry={reload} /> : <Unreadable latest={read.latest} route={RUN_LANES_ROUTE} of={runId}>{(why) => <span className="loomwright-quiet">{` Its lanes can't be read: ${why}.`}</span>}</Unreadable>}
      </li>
    );
  }
  const live = run.lanes.filter((l) => !laneCompleted(l));
  // D184: a put-off lane finished nothing.
  const done = run.lanes.filter((l) => laneCompleted(l) && l.put_off == null).length;
  return (
    <li className="loomwright-group loomwright-run" data-testid="lanes-now-run" data-run={runId}>
      <div className="loomwright-item-main">
        <a className="loomwright-link loomwright-mono" href={lanesLink(workspace, runId)}>
          {safe(runId)}
        </a>
        <span className="loomwright-quiet" data-testid="lanes-now-count">
          {run.pool != null ? `${poolHead(run.pool)}${done > 0 ? `, ${done} finished` : ""}` : run.fill == null ? `${live.length} ${live.length === 1 ? "lane" : "lanes"} working${done > 0 ? `, ${done} finished` : ""}` : `${fillHead(run.fill)}${done > 0 ? `, ${done} finished` : ""}`}
        </span>
      </div>
      {live.length === 0 ? (
        <Note>No lane is working right now.</Note>
      ) : (
        <ul className="loomwright-items" aria-label={`Lanes working in ${safe(runId)}`}>
          {live.map((l) => {
            const step = currentStep(l);
            // Only what asks the owner: a lane waiting for another lane (a decided Serialize) has nothing to answer.
            const asks = l.questions.filter(asksOwner);
            const waits = laneWaitsFor(l.questions);
            const latest = l.progress.length === 0 ? null : l.progress[l.progress.length - 1];
            return (
              <li key={l.lane} className="loomwright-item" data-testid="lanes-now-lane" data-lane={l.lane} data-nav-place={`Lane ${safe(l.lane)}`}>
                <span className="loomwright-item-main">
                  <a className="loomwright-link loomwright-mono" href={laneLink(workspace, runId, l.lane)} data-testid="lanes-now-open">
                    {safe(l.lane)}
                  </a>
                  <LaneStateBadge lane={l} statesRead={run.lane_states_read !== false} staleAt={null} />
                  {step === null || laneStalled(l) || stoppedByOwner(l) ? null : <span data-testid="lanes-now-step">{`Step: ${safe(step)}`}</span>}
                  {asks.length === 0 ? null : (
                    <Badge tone="attention">{asks.length === 1 ? "A question waits" : `${asks.length} questions wait`}</Badge>
                  )}
                </span>
                {l.item === null ? null : <span className="loomwright-mono loomwright-quiet loomwright-item-evidence">{safe(l.item)}</span>}
                <SlowedLine slowed={l.slowed} />
                {waits === null ? null : (
                  <span className="loomwright-item-evidence" data-testid="lanes-now-waits">
                    {`${safe(l.lane)} waits for ${safe(waits)} (you chose Serialize). It goes on once ${safe(waits)} is ready for release or finished. Nothing to answer.`}
                  </span>
                )}
                {l.next == null ? null : (
                  <span className="loomwright-quiet loomwright-item-evidence" data-testid="lanes-now-next">
                    {`Next: ${safe(l.next.words)}`}
                  </span>
                )}
                {l.questions.map((q) => (q.held_answer === undefined ? null : <HeldAnswerLine key={q.tool_use_id} lane={l.lane} held={q.held_answer} />))}
                {laneStalled(l) ? (
                  // D123: the log's last line is the dead session's ("result: success"), not where the lane stands.
                  <span className="loomwright-item-evidence">
                    <span className="loomwright-quiet" data-testid="lanes-now-stalled">{`Stalled${step === null ? "" : ` at ${safe(step)}`}: its session ended without finishing, and nothing is running it.`}</span>
                    {l.continue == null ? null : <ContinueLane api={api} workspace={workspace} parentRunId={runId} lane={l.lane} state={l.continue} onContinued={reload} />}
                  </span>
                ) : stoppedByOwner(l) ? (
                  <span className="loomwright-item-evidence">
                    <span className="loomwright-quiet" data-testid="lanes-now-owner-stopped">{`You stopped it at ${timeText(l.owner_stop?.at ?? "")}. ${l.owner_stop?.held === true ? "It stays stopped until you continue it." : "The run's coordinator may start it again."}`}</span>
                    {l.continue == null ? null : <ContinueLane api={api} workspace={workspace} parentRunId={runId} lane={l.lane} state={l.continue} onContinued={reload} quiet />}
                  </span>
                ) : latest === undefined || latest === null ? null : (
                  <ClippedValue value={printable(latest.text, false)} what="log line" className="loomwright-quiet" testId="lanes-now-log" />
                )}
                {asks.length === 0 ? null : <WaitingQuestion api={api} workspace={workspace} runId={runId} lane={l.lane} onAnswered={reload} />}
              </li>
            );
          })}
        </ul>
      )}
    </li>
  );
}

/**
 * No run picked (2026-12-11, owner): Running now first, each unfinished run's working lanes one click from their block
 * (its log, steps and question); then History, the finished runs, each a link to its Lanes page.
 */
function PickRun({ api, workspace, pollMs }: { readonly api: TabProps["api"]; readonly workspace: number; readonly pollMs: number }) {
  const { read, reload } = usePolledRead(`lanes:${workspace}`, () => readLanes(api, workspace), (body) => body.runs.some((r) => !r.settled), pollMs);
  const runs = read.lastOk?.runs;
  // D191: Back to the row of a lane that has left the runs working now: the list is its parent, and it says so.
  const leftLane = /^Lane (.+)$/.exec(navigation.leftFrom ?? "")?.[1];
  const listed = leftLane === undefined || runs?.some((r) => !r.settled && r.lanes.some((l) => l.lane === leftLane)) === true;
  useGoneAfterReturn(listed ? "here" : runs === undefined ? "reading" : "gone", () => navigation.fallBack(workspaceLink(workspace, "lanes"), `Lane ${leftLane ?? ""} is no longer in a run that is working now. Finished runs are under History.`));
  if (runs === undefined) {
    return <ReadNote testId="lanes-state" latest={read.latest} reading="Reading the parallel runs…" failed="The parallel runs can't be read" route="GET /loomwright/workspaces/:id/lanes" shape="rows" onRetry={reload} />;
  }
  if (runs.length === 0) return <Note testId="lanes-no-runs">No parallel run started from Studio in this project yet. A run started with --parallel shows its lanes here.</Note>;
  const running = runs.filter((r) => !r.settled);
  const history = runs.filter((r) => r.settled);
  return (
    <div className="loomwright-area" data-testid="lanes-runs">
      <section className="loomwright-group" aria-label="Running now" data-testid="lanes-now">
        <h3 className="loomwright-label">Running now</h3>
        {running.length === 0 ? (
          <Note testId="lanes-now-none">No parallel run is working in this project now.</Note>
        ) : (
          <ul className="loomwright-items" aria-label="Runs working now">
            {running.map((r) => (
              <RunningRun key={r.lane_run} api={api} workspace={workspace} runId={r.parent_run_id} pollMs={pollMs} />
            ))}
          </ul>
        )}
      </section>
      <section className="loomwright-group" aria-label="History" data-testid="lanes-history">
        <h3 className="loomwright-label">History</h3>
        {history.length === 0 ? (
          <Note testId="lanes-history-none">No parallel run has finished here yet.</Note>
        ) : (
          <ul className="loomwright-items" aria-label="Finished runs">
            {history.map((r) => (
              <li key={r.lane_run} className="loomwright-item" data-testid="lanes-history-run">
                <a className="loomwright-link loomwright-mono" href={lanesLink(workspace, r.parent_run_id)}>
                  {safe(r.parent_run_id)}
                </a>
                <span className="loomwright-quiet">{` ${r.lanes.length} ${r.lanes.length === 1 ? "lane" : "lanes"}, finished`}</span>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}

/** The project's Lanes page: `?run=` picks the run, `&lane=` the lane it opens on. */
export function LanesTab({ api, workspace, args, pollMs }: TabProps) {
  const runId = args.run;
  return (
    <>
      <PowerStrip api={api} />
      {runId === undefined || runId === "" ? (
        <PickRun api={api} workspace={workspace} pollMs={pollMs} />
      ) : (
        <RunLanesPage api={api} workspace={workspace} runId={runId} focusLane={args.lane ?? null} focusWorking={args.focus === "working"} pollMs={pollMs} />
      )}
    </>
  );
}
