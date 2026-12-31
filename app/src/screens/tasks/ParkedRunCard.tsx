// A paused Loomwright run on the Tasks board (phase 8 item 23j): the "Parked run" card in the Parked column, and its
// Resume. A run that parks before it picked an item (for example `pause_reason: trail_pr_open`) has no task and no PR,
// so no other card shows it; this one is the owner's only way to continue it. A stranded run (23l: its session ended
// mid-item, so its file still reads `running` with no live lock holder) is drawn the same way, badged `stranded`. A
// parallel run whose coordinator ended while its lanes go on is going, not parked (D129): when the kernel's
// `board_column` reads `working` (its lanes in flight, nothing waiting on the owner) it is a "Working run" card in the
// Working column, badged `lanes running`, with no Resume, Retire or Discard at all (the kernel refuses each
// `lanes_running` until the lanes settle, so a greyed button would only read as stuck). One that waits on the owner
// (a lane's question, a held call, a paused file) stays a Parked run card with those controls off. Reply stays on in
// both (the kernel's `reply_blocked`): it continues the run's own coordinator, never a second one. Its
// reason line is one summary of every lane (`3 lanes: 2 running, 1 waiting on you, 0 done`), the waiting count
// highlighted when it is not 0, and links to the run's lanes on the Loomwright page when the checkout is a saved
// workspace there. Every lane is a row in the run's own card (`lane_runs`: lane, state, PR): a converted lane's run
// file is part of its parent run, never a card of its own, so the parent's Resume stays the only control (one drain).
//
// - The data is the kernel's `GET /automate/paused-runs` (`kernel/src/gui/paused-runs.ts`), read by `./TasksScreen.tsx`
//   on the board's own cadence (every refetch of `GET /tasks`).
// - Resume is `POST /automate/paused-runs/:run_id/resume` with the body exactly `{agent, checkout}`. It is enabled only
//   when the kernel says nothing blocks it (`blocked === null`); otherwise the card says why in plain words, and the
//   kernel checks it all again on the POST (a 409 or 404 is shown in the card). Off while the kernel is away.
// - Mechanism only: the kernel queues its own resume run; when to resume is the owner's click.
// - Reply: a run session can end its turn on a question to the owner. The card shows the run's newest session's last
//   message (`last_session`, model text: untrusted, a text child with its line breaks) and a reply box; Send is
//   `POST /automate/paused-runs/:run_id/reply`, which continues THAT session with the owner's words. A Resume would
//   start a new session that asks the same question again.
// - Retire (phase 8 item 27b): `POST /automate/paused-runs/:run_id/retire` with the body exactly `{agent, checkout}`,
//   after one confirm in the card. The kernel records that the owner set the run aside: it is no longer listed or
//   resumable, and no later handover carries its unfinished items. Since 28c the kernel also closes the run for
//   Loomwright through Loomwright's own abandon path; when Loomwright did not close it, the answer's `note` says so and
//   the screen shows it in the Parked column after the card has gone (`TasksScreen.tsx`). Off while the kernel is away
//   and while the run is live, a resume or continuation is queued, or a Discard or Retire is acting on the workspace
//   (the kernel refuses those with a 409, shown in the card); any other block (for example a run Studio didn't start)
//   does not stop it.
//   Focus is never dropped: opening the confirm moves it to "Retire run", closing it (Keep it, or a refused retire)
//   back to Retire, and a card that leaves the board while it holds focus reports it (`onFocusLost`), as a board card
//   does, so the board hands focus on.
// - Discard attempt (phase 8 item 23s): `./DiscardAttempt.tsx`, mounted in the foot when the screen wires `onDiscard`.
//   It reads the kernel's plan, lists exactly what would go, asks a second confirm for the remote branch, and shows
//   each step's outcome. Off on the same terms as Retire (offline, live or queued), and while a Discard of the
//   checkout runs (`blocked: "discard_running"`, which also turns Resume and Reply off).
//
// Every string from the run file (the title, the pause reason, the item, the PR URL) and the checkout path is
// untrusted: it passes through `printable` and is a text child only. The PR URL is shown as text, never an `href`
// (the window opens no links, as `../chat/integrationCards.tsx` does it).
import { useCallback, useEffect, useId, useRef, useState } from "react";
import type { ApiResult, PausedRunBlock, PausedRunReplyResponse, PausedRunResumeResponse, PausedRunRetireResponse, PausedRunView, PausedRunsResponse, StudioBridge, UnclosedRunView } from "../../api/contract";
import { Avatar } from "../../components/Avatar/Avatar";
import type { AvatarAgent } from "../../components/Avatar/Avatar";
import { Badge } from "../../components/Badge/Badge";
import { Button } from "../../components/Button/Button";
import { FailureLine } from "../../components/Failure/Failure";
import type { Failure } from "../../components/Failure/failure-model";
import { failed } from "../../components/Failure/failure-log";
import { Icon } from "../../components/icons";
import { printable } from "../approvals/printable";
import { HeldElsewhereLines } from "../loomwright/HeldElsewhereLines";
import { SetupStopLines } from "../loomwright/SetupStopLines";
import { laneStopWords, setupStopped } from "../loomwright/setup-stop";
import { CLAIMED_ELSEWHERE } from "../loomwright/held-elsewhere";
import { lanesLink } from "../loomwright/route";
import { foldTries, putOffWords, rowCounts, triesWords } from "../loomwright/lane-tries";
import { DiscardAttempt } from "./DiscardAttempt";
import type { DiscardCalls } from "./DiscardAttempt";
import { clockText, pausedRunColumn, pausedRunLabel, table } from "./model";
import "./ticket-pr.css";
import { CopyButton } from "../../components/CopyValue/CopyValue";
import { useDraft } from "../../shell/navigation";

// ---- the calls ---------------------------------------------------------------------------------

const NO_ANSWER = { ok: false, status: 0, connection: { state: "unreachable", reason: "connection_failed" } } as const;

/** One read of `GET /automate/paused-runs`. A throw, or a body that is not the response, is a failed read, never data. */
export async function readPausedRuns(api: StudioBridge): Promise<ApiResult<PausedRunsResponse>> {
  let result: ApiResult<PausedRunsResponse>;
  try {
    result = await api.request<PausedRunsResponse>({ method: "GET", path: "/automate/paused-runs" });
  } catch {
    return NO_ANSWER;
  }
  if (result.ok && !Array.isArray((result.body as Partial<PausedRunsResponse> | null)?.runs)) {
    return { ok: false, status: result.status, body: { error: "invalid_response" } };
  }
  return result;
}

/** Resume one paused run: the body is exactly `{agent, checkout}`, the run id a path param. */
export async function resumePausedRun(api: StudioBridge, run: Pick<PausedRunView, "agent" | "checkout" | "run_id">): Promise<ApiResult<PausedRunResumeResponse>> {
  try {
    return await api.request<PausedRunResumeResponse>({
      method: "POST",
      path: "/automate/paused-runs/:run_id/resume",
      params: { run_id: run.run_id },
      body: { agent: run.agent, checkout: run.checkout },
    });
  } catch {
    return NO_ANSWER;
  }
}

/** Retire one paused run (27b): the body is exactly `{agent, checkout}`, the run id a path param. */
export async function retirePausedRun(api: StudioBridge, run: Pick<PausedRunView, "agent" | "checkout" | "run_id">): Promise<ApiResult<PausedRunRetireResponse>> {
  try {
    return await api.request<PausedRunRetireResponse>({
      method: "POST",
      path: "/automate/paused-runs/:run_id/retire",
      params: { run_id: run.run_id },
      body: { agent: run.agent, checkout: run.checkout },
    });
  } catch {
    return NO_ANSWER;
  }
}

/** Runs a retired run's Loomwright close again: the body is exactly `{agent, checkout}`, the run id a path param. */
export async function closeRetiredRun(api: StudioBridge, run: Pick<UnclosedRunView, "agent" | "checkout" | "run_id">): Promise<ApiResult<PausedRunRetireResponse>> {
  try {
    return await api.request<PausedRunRetireResponse>({
      method: "POST",
      path: "/automate/paused-runs/:run_id/close",
      params: { run_id: run.run_id },
      body: { agent: run.agent, checkout: run.checkout },
    });
  } catch {
    return NO_ANSWER;
  }
}

/** The longest reply the kernel takes (`RUN_REPLY_MAX`). */
export const RUN_REPLY_MAX = 4000;

/** Reply to the run's last message: the body is exactly `{agent, checkout, text}`, the run id a path param. */
export async function replyToRun(api: StudioBridge, run: Pick<PausedRunView, "agent" | "checkout" | "run_id">, text: string): Promise<ApiResult<PausedRunReplyResponse>> {
  try {
    return await api.request<PausedRunReplyResponse>({
      method: "POST",
      path: "/automate/paused-runs/:run_id/reply",
      params: { run_id: run.run_id },
      body: { agent: run.agent, checkout: run.checkout, text },
    });
  } catch {
    return NO_ANSWER;
  }
}

// ---- the words -----------------------------------------------------------------------------------

/**
 * The 409 `discard_running` (23s): Resume, Reply and a second Discard are refused while a Discard clears the checkout.
 * Also the list's `blocked: "discard_running"` (declared before `BLOCK_WORDS`, which reads it at module load).
 */
export const DISCARD_RUNNING_TEXT = "A discard in this workspace is already running";

/** Why Resume is off, in the owner's words. */
const BLOCK_WORDS = table<string>({
  discard_running: DISCARD_RUNNING_TEXT,
  retire_running: "A retire in this workspace is still closing its run",
  lanes_running: "Its lanes are still working; wait for them to finish",
  no_kernel_run: "Studio didn't start this run",
  run_live: "A run is going in this workspace",
  resume_queued: "Resume queued",
  continuation_queued: "Your reply or decision is queued; the run carries on from it next",
  playbook_not_live: "Its playbook isn't live",
  manager_not_assigned: "Its project no longer has this Manager",
  agent_not_active: "Its crew member is off",
  kill_switch_engaged: "Studio is stopped",
  lock_settling: "Waiting for the stopped run's lock to clear",
} satisfies Record<PausedRunBlock, string>);

/** The plain words for a block (or a 409's `error`); an unknown word is shown escaped, never guessed. */
export function blockText(block: string): string {
  return BLOCK_WORDS[block] ?? printable(block);
}

/** What a refused or failed Resume says in the card. */
export function resumeFailure(result: ApiResult<unknown>): Failure {
  return failed(result, {
    action: "Resume a run",
    request: "POST /automate/paused-runs/:run_id/resume",
    undone: "nothing was resumed",
    check: "Look at where the run stands before you try again.",
    refused: (code, status) => (status === 409 ? `Couldn't resume: ${blockText(code)}.` : status === 404 ? "Couldn't resume: this run is no longer paused here." : undefined),
  });
}

/** The blocks that also stop a Retire: the run is live, a launch of it is queued, or a Discard or Retire is acting on its workspace (28c). */
const RETIRE_BLOCKS: ReadonlySet<PausedRunBlock> = new Set<PausedRunBlock>(["lanes_running", "run_live", "resume_queued", "continuation_queued", "discard_running", "retire_running"]);

/** Whether the list says the run can't be retired now (the kernel checks again on the POST). */
export function retireBlocked(run: Pick<PausedRunView, "blocked">): boolean {
  return run.blocked !== null && RETIRE_BLOCKS.has(run.blocked);
}

/** The retire-only 409 words (the rest are `blockText`'s). */
const RETIRE_WORDS = table<string>({
  approval_pending: "A held call of its run is waiting for your decision in Approvals",
});

/** What a refused or failed Retire says in the card. */
export function retireFailure(result: ApiResult<unknown>): Failure {
  return failed(result, {
    action: "Retire a run",
    request: "POST /automate/paused-runs/:run_id/retire",
    undone: "nothing was retired",
    check: "Look at where the run stands before you try again.",
    refused: (code, status) => (status === 409 ? `Couldn't retire: ${RETIRE_WORDS[code] ?? blockText(code)}.` : status === 404 ? "Couldn't retire: this run is no longer listed here." : undefined),
  });
}

/** What a refused or failed reply says in the card. */
export function replyFailure(result: ApiResult<unknown>): Failure {
  return failed(result, {
    action: "Reply to a run",
    request: "POST /automate/paused-runs/:run_id/reply",
    undone: "the reply was not sent",
    check: "Look at the run's session before you send it again.",
    refused: (code, status) =>
      code === "no_run_session" ? "Couldn't send: Studio started no session for this run to reply to." : status === 409 ? `Couldn't send: ${blockText(code)}.` : status === 404 ? "Couldn't send: this run is no longer paused here." : undefined,
  });
}

/**
 * Whether the card offers a reply: the kernel started a session for this run, it has ended, and the kernel's
 * `reply_blocked` is `null`. So a parallel run's coordinator gets a reply while its own lanes work (live, 2026-12-09:
 * the coordinator ended its turn asking how to handle a stalled lane, and the card offered nowhere to answer). An older
 * kernel without `reply_blocked`: nothing but a settling lock blocks.
 */
export function canReply(run: PausedRunView): boolean {
  const last = run.last_session;
  if (last === undefined || last === null || last.status === "running" || last.status === "starting") return false;
  if (run.reply_blocked !== undefined) return run.reply_blocked === null;
  return run.blocked === null || run.blocked === "lock_settling";
}

/**
 * How the card frames a parallel run (D97): `running` while any lane is in flight (its coordinator ended, they work
 * on), `parked` while none is but some wait on the coordinator (`parked_lanes`: `awaiting_merge`, `stopped`, …), and
 * `null` for a run with neither (a sequential run, or a parallel one whose every lane is done or abandoned). Both
 * kinds keep the parallel framing: the reply reaches the run's coordinator, never "the run".
 */
export function laneFraming(run: Pick<PausedRunView, "lanes" | "parked_lanes">): "running" | "parked" | null {
  if ((run.lanes ?? []).length > 0) return "running";
  return (run.parked_lanes ?? []).length > 0 ? "parked" : null;
}

/** The parked lanes in one line: `L16 awaiting merge, L17 awaiting merge` (run-file text, `printable`). */
export function parkedLanesText(parked: NonNullable<PausedRunView["parked_lanes"]>): string {
  return parked.map((l) => `${printable(l.lane)} ${printable(l.state).replace(/_/g, " ")}`).join(", ");
}

/** A slash command in model text: `/name` or `/plugin:name`, then its `--flag [value]` words; never a path (`/a/b`) or a URL. */
const COMMAND = /(?<![\w/:.])\/((?:[a-z][a-z0-9-]*:)?[a-z][a-z0-9-]*)(?![\w/.:-])((?:[ \t]+--?[A-Za-z][\w-]*(?:[ \t]+(?!-)[A-Za-z0-9._:-]+)?)*)/g;

/**
 * D97: the commands a run session's text tells the owner to type, once each, in order. `resume` is true for
 * `/automate --resume <this run>` (or `/loomwright:automate …`): exactly what the card's Resume queues (`/loomwright:automate
 * --resume <run_id>`), so the card points there. The owner never types a command in Studio. Pure.
 */
export function sessionCommands(message: string, runId: string): { readonly command: string; readonly resume: boolean }[] {
  const out: { command: string; resume: boolean }[] = [];
  for (const m of message.matchAll(COMMAND)) {
    const name = m[1] ?? "";
    const args = (m[2] ?? "").trim().replace(/[ \t]+/g, " ");
    const command = `/${name}${args === "" ? "" : ` ${args}`}`;
    if (out.some((c) => c.command === command)) continue;
    const resume = (name === "automate" || name === "loomwright:automate") && args === `--resume ${runId}`;
    out.push({ command, resume });
  }
  return out;
}

/**
 * A run session's last words as what they are (D97): that session's own report, which Studio has not checked against
 * the run, never the run's state. Live, 2026-12-15: session 602 told the owner "The wave PR is yours to merge … After
 * you merge it, run `/automate --resume …`" while no wave PR existed. Each command it tells the owner to type gets a
 * line under it: its own run's resume points to Resume (with why it is off, when it is), any other says Studio has no
 * button for it and points to the reply. The text is model text: `printable`, a text child only.
 */
export function SessionReport({
  run,
  message,
  testId,
  head,
  className = "parked-run-last-text",
  lines = true,
}: {
  readonly run: Pick<PausedRunView, "run_id" | "blocked">;
  readonly message: string;
  readonly testId: string;
  readonly head?: string;
  /** The text's class; the Queue row's one-line form passes its own. */
  readonly className?: string;
  /** Keep the text's line breaks (`printable`'s second argument). */
  readonly lines?: boolean;
}) {
  const commands = sessionCommands(message, run.run_id);
  return (
    <>
      {head === undefined ? null : <span className="parked-run-last-head">{head}</span>}
      <span className={className} data-testid={testId}>
        {printable(message, lines)}
      </span>
      {commands.map((c) => (
        <span key={c.command} className="ticket-foot-note parked-run-command" role="note" data-testid="session-report-command">
          {c.resume
            ? `It asks you to run ${printable(c.command)}. You don't type commands in Studio: Resume does exactly that.${run.blocked === null ? "" : ` Resume is off now: ${blockText(run.blocked)}.`}`
            : `It asks you to run ${printable(c.command)}. Studio has no button for that and you don't type commands here: reply to the run to have it do this.`}
        </span>
      ))}
    </>
  );
}

/** The head over a session's report (D97): whose words they are, and that Studio hasn't checked them. */
export function sessionReportHead(id: number | string, hash = true): string {
  return `Session ${hash ? "#" : ""}${id}'s report, in its own words (Studio hasn't checked it)`;
}

/** The lane summary as a link to the run's Lanes page on the Loomwright page, or text when the checkout is no saved workspace. */
function LaneSummaryLine({ counts, workspace, runId }: { readonly counts: LaneCounts; readonly workspace: number | null; readonly runId: string }) {
  const parts = laneSummary(counts);
  const text = (
    <>
      {parts.lead}
      {counts.waiting > 0 ? (
        <strong className="parked-run-waiting" data-testid="parked-run-lanes-waiting">
          {parts.waiting}
        </strong>
      ) : (
        parts.waiting
      )}
      {parts.tail}
    </>
  );
  return workspace === null ? (
    <span data-testid="parked-run-lanes">{text}</span>
  ) : (
    <a className="parked-run-lanes-link" href={lanesLink(workspace, runId)} title="Open this run's Lanes page" data-testid="parked-run-lanes">
      {text}
    </a>
  );
}

/** A lane's state in the owner's words. */
const LANE_STATE_WORDS = table<string>({ running: "running", awaiting_input: "waiting for your answer on the Loomwright page's Queue tab", resuming: "resuming from its answer" });

/** What a run with lanes in flight is doing, in one line: `Lanes still working: L1 running, L2 waiting for …`. */
export function lanesText(lanes: NonNullable<PausedRunView["lanes"]>): string {
  return `Lanes still working: ${lanes.map((l) => `${printable(l.lane)} ${LANE_STATE_WORDS[l.state] ?? printable(l.state)}`).join(", ")}`;
}

type LaneCounts = NonNullable<PausedRunView["lane_counts"]>;

/**
 * One lane of the run as a row in its card: `L2 · awaiting merge · PR: <url>` (the PR as text, never a link). D184: a lane
 * put off says so with why, and `tries` names the item's earlier lanes (`2 earlier tries: L18, L19`).
 */
export function laneRowText(l: NonNullable<PausedRunView["lane_runs"]>[number], tries: readonly { readonly lane: string }[] = []): string {
  const state = l.put_off === undefined && l.setup_stop !== undefined ? laneStopWords(l.setup_stop) : l.put_off === undefined ? printable(l.state).replace(/_/g, " ") : `${putOffWords(l.put_off)}: ${printable(l.put_off.reason)}`;
  const earlier = tries.length === 0 ? "" : `${triesWords(tries.length)}: ${tries.map((t) => printable(t.lane)).join(", ")}`;
  return [printable(l.lane), state, l.pr === null ? "" : `PR: ${printable(l.pr)}`, earlier].filter((x) => x !== "").join(" · ");
}

/** The one-line lane summary, in parts so the waiting count can be highlighted: `3 lanes: 2 running, ` `1 waiting on you` `, 0 done`. */
export function laneSummary(c: LaneCounts): { readonly lead: string; readonly waiting: string; readonly tail: string } {
  // D168: a lane whose work finished and that waits only for its close-out is "closing out", never "stopped".
  const closing = c.closing ?? 0;
  // D184: the counts of the rows below it: an earlier try is not a lane of its own, and one put off is never "abandoned".
  const rows = rowCounts(c);
  const extra = [closing > 0 ? `${closing} closing out` : "", c.stopped > 0 ? `${c.stopped} stopped` : "", rows.deferred > 0 ? `${rows.deferred} deferred` : "", rows.abandoned > 0 ? `${rows.abandoned} abandoned` : ""].filter((x) => x !== "");
  return {
    lead: `${rows.total} ${rows.total === 1 ? "lane" : "lanes"}: ${c.running} running, `,
    waiting: `${c.waiting} waiting on you`,
    tail: `, ${c.done} done${extra.map((x) => `, ${x}`).join("")}${rows.tries > 0 ? ` (and ${triesWords(rows.tries)})` : ""}`,
  };
}

/** The card's React key: a run id is unique only within its agent's checkout. */
export function parkedRunKey(run: Pick<PausedRunView, "agent" | "checkout" | "run_id">): string {
  return `paused:${run.agent}:${run.checkout}:${run.run_id}`;
}

// ---- drawing -------------------------------------------------------------------------------------

export interface ParkedRunCardProps {
  readonly run: PausedRunView;
  readonly agent: AvatarAgent;
  /** The kernel is not answering: Resume is off. */
  readonly offline: boolean;
  /** Sends the Resume (`resumePausedRun`) and, when it was queued, reads the board again. */
  readonly onResume: (run: PausedRunView) => Promise<ApiResult<unknown>>;
  /** Sends a reply (`replyToRun`) and, when it was queued, reads the board again. Absent: no reply box. */
  readonly onReply?: (run: PausedRunView, text: string) => Promise<ApiResult<unknown>>;
  /** Sends the Retire (`retirePausedRun`) and, when the kernel answered, reads the board again. Absent: no Retire. */
  readonly onRetire?: (run: PausedRunView) => Promise<ApiResult<unknown>>;
  /** 23s: reads the Discard plan and sends the Discard (`./DiscardAttempt.tsx`). Absent: no Discard attempt. */
  readonly onDiscard?: DiscardCalls;
  /** Told the card's key (`parkedRunKey`) when the card leaves the DOM while it holds focus, so the board hands focus on. */
  readonly onFocusLost?: (key: string) => void;
}

/**
 * The Parked run card: what the run is, whose and where, why it paused, and Resume (or why not). A run the kernel
 * reads as going (`board_column: "working"`, D129) is drawn as a Working run: its lanes and its reply, and none of
 * Resume, Retire or Discard.
 */
export function ParkedRunCard({ run, agent, offline, onResume, onReply, onRetire, onDiscard, onFocusLost }: ParkedRunCardProps) {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<Failure | undefined>();
  const [confirmRetire, setConfirmRetire] = useState(false);
  const [retiring, setRetiring] = useState(false);
  const [retireError, setRetireError] = useState<Failure | undefined>();
  const footRef = useRef<HTMLDivElement>(null);
  const retireRef = useRef<HTMLButtonElement>(null);
  const confirmYesRef = useRef<HTMLButtonElement>(null);
  const confirmWasOpen = useRef(false);
  // The confirm replaces the focused Retire (and closing it removes the focused "Retire run" or "Keep it"): move focus
  // with it, but only when focus was dropped or is still in the card's foot, never away from where the owner moved it.
  useEffect(() => {
    const wasOpen = confirmWasOpen.current;
    confirmWasOpen.current = confirmRetire;
    if (confirmRetire === wasOpen) return;
    const active = document.activeElement;
    if (active !== null && active !== document.body && !(footRef.current?.contains(active) ?? false)) return;
    (confirmRetire ? confirmYesRef : retireRef).current?.focus();
  }, [confirmRetire]);
  const cardKey = parkedRunKey(run);
  // Reports the card leaving the DOM while it holds focus (a retired run's card goes), as a board card does.
  const watch = useCallback(
    (node: HTMLLIElement | null) => {
      if (node === null || onFocusLost === undefined) return undefined;
      return () => {
        if (node.contains(document.activeElement)) onFocusLost(cardKey);
      };
    },
    [cardKey, onFocusLost],
  );
  const last = run.last_session ?? null;
  const untitled = run.title.trim() === "";
  const title = untitled ? `Run ${printable(run.run_id)}` : printable(run.title);
  const setupStop = setupStopped(run);
  const where = printable(run.repo ?? run.checkout);
  const blocked = run.blocked;
  const lanes = run.lanes ?? [];
  const framing = laneFraming(run);
  const laned = framing !== null;
  const counts = run.lane_counts ?? null;
  const laneRuns = run.lane_runs ?? [];
  const rows = foldTries(laneRuns);
  // Each lane's stop is said once: no list when the lines above name every lane with its reason, and a row would add nothing.
  const rowsSaid = setupStop !== undefined && rows.every(({ lane: l, tries }) => setupStop.lanes.includes(l.lane) && l.pr === null && tries.length === 0);
  const working = pausedRunColumn(run) === "work";

  const resume = async (): Promise<void> => {
    if (offline || blocked !== null || pending) return;
    setPending(true);
    setError(undefined);
    const result = await onResume(run);
    setPending(false);
    if (!result.ok) setError(resumeFailure(result));
  };

  const retireOff = offline || retireBlocked(run);
  const retire = async (): Promise<void> => {
    if (onRetire === undefined || retireOff || retiring) return;
    setRetiring(true);
    setRetireError(undefined);
    const result = await onRetire(run);
    setRetiring(false);
    setConfirmRetire(false);
    if (!result.ok) setRetireError(retireFailure(result));
  };

  return (
    <li className="ticket-card" ref={watch} data-testid={`parked-run-${run.run_id}`}>
      <div className="tasks-card ticket-face parked-run-face">
        <span className="tasks-card-kind">
          <span className="tasks-card-label">
            <Icon name="run" className="tasks-glyph" />
            {pausedRunLabel(run)}
          </span>
          <span className="tasks-card-state">
            <Badge tone={working ? "accent" : "parked"}>{framing === "running" ? `lanes running (${lanes.length})` : framing === "parked" ? `lanes parked (${(run.parked_lanes ?? []).length})` : setupStop?.whole === true ? (setupStop.waits ? "waiting for your yes" : "stopped") : run.stranded ? "stranded" : "paused"}</Badge>
          </span>
        </span>
        <span className="tasks-card-title" data-testid="parked-run-title">
          {title}
        </span>
        {/* 28n: the run's own id under its title (the title is the run file's, shared by every run of one backlog), so the run named in a message or a log is findable here. */}
        {untitled ? null : (
          <span className="parked-run-id-row">
            <span className="tasks-card-meta parked-run-text" data-testid="parked-run-id">
              {`Run ${printable(run.run_id)}`}
            </span>
            <CopyButton value={printable(run.run_id)} what="run id" />
          </span>
        )}
        <span className="tasks-card-why" data-testid="parked-run-reason">
          {setupStop === undefined ? null : <SetupStopLines stopped={setupStop} />}
          {setupStop === undefined || setupStop.whole ? null : " "}
          {!run.stranded && run.pause_reason === CLAIMED_ELSEWHERE ? <HeldElsewhereLines held={run.held_elsewhere} /> : null}
          {laned && counts !== null ? (
            <LaneSummaryLine counts={counts} workspace={run.workspace_id ?? null} runId={run.run_id} />
          ) : framing === "running"
            ? lanesText(lanes)
            : framing === "parked"
            ? `Lanes waiting for its coordinator: ${parkedLanesText(run.parked_lanes ?? [])}`
            : setupStop !== undefined && (setupStop.whole || run.pause_reason === null)
            ? null
            : run.stranded
            ? "Stopped mid-item: its session ended while the run was going"
            : run.pause_reason === CLAIMED_ELSEWHERE
              ? null
              : run.pause_reason === null
              ? "Paused"
              : `Paused: ${printable(run.pause_reason)}`}
        </span>
        {run.item === null ? null : (
          <span className="tasks-card-meta parked-run-text" data-testid="parked-run-item">
            {`Item: ${printable(run.item)}`}
          </span>
        )}
        {run.pr === null ? null : (
          <span className="tasks-card-meta parked-run-text" data-testid="parked-run-pr">
            {`PR: ${printable(run.pr)}`}
          </span>
        )}
        {laneRuns.length === 0 || rowsSaid ? null : (
          <ul className="tasks-card-meta parked-run-lane-rows" aria-label="Lanes" data-testid="parked-run-lane-rows">
            {rows.map(({ lane: l, tries }) => (
              <li key={l.lane} className="parked-run-text" data-testid={`parked-run-lane-${printable(l.lane)}`}>
                {laneRowText(l, tries)}
              </li>
            ))}
          </ul>
        )}
        {last === null || last.message === null ? null : (
          <span className="tasks-card-meta parked-run-last" data-testid="parked-run-last">
            <SessionReport run={run} message={last.message} testId="parked-run-last-text" head={sessionReportHead(last.id)} />
          </span>
        )}
        <span className="tasks-card-meta">
          <Avatar agent={agent} state={working ? "working" : "parked"} size={20} />
          <span className="parked-run-text" data-testid="parked-run-where">{`${agent.name} · ${where}`}</span>
        </span>
      </div>
      <div className="ticket-foot" ref={footRef} data-testid="parked-run-foot">
        {working ? null : (
          <>
            {blocked === null ? null : (
              <span className="ticket-foot-note" data-testid="parked-run-blocked">
                {blocked === "lock_settling" && clockText(run.resume_at) !== "" ? `Can resume at ${clockText(run.resume_at)}` : blockText(blocked)}
              </span>
            )}
            <Button
              variant={blocked === null && setupStop?.carded !== true ? "primary" : "secondary"}
              size="row"
              disabled={blocked !== null}
              loading={pending}
              aria-disabled={offline && blocked === null ? true : undefined}
              data-testid="parked-run-resume"
              onClick={() => void resume()}
            >
              Resume
            </Button>
            {onRetire === undefined || confirmRetire ? null : (
              <Button
                variant="ghost"
                size="row"
                disabled={retireOff}
                ref={retireRef}
                data-testid="parked-run-retire"
                onClick={() => {
                  setRetireError(undefined);
                  setConfirmRetire(true);
                }}
              >
                Retire
              </Button>
            )}
            {error === undefined ? null : (
              <FailureLine report={error.report}>
                <span className="ticket-foot-note ticket-foot-full" role="status" data-testid="parked-run-error">
                  {error.text}
                </span>
              </FailureLine>
            )}
            {onRetire === undefined || !confirmRetire ? null : (
              <>
                <span className="ticket-foot-note ticket-foot-full" data-testid="parked-run-retire-confirm">
                  Retire this run? Studio stops showing it, never hands its unfinished items to a later run, and asks Loomwright to close it, marking its unfinished items abandoned. This can take a minute.
                </span>
                <Button variant="danger" size="row" disabled={retireOff} loading={retiring} ref={confirmYesRef} data-testid="parked-run-retire-confirm-yes" onClick={() => void retire()}>
                  Retire run
                </Button>
                <Button variant="ghost" size="row" disabled={retiring} data-testid="parked-run-retire-cancel" onClick={() => setConfirmRetire(false)}>
                  Keep it
                </Button>
              </>
            )}
            {retireError === undefined ? null : (
              <FailureLine report={retireError.report}>
                <span className="ticket-foot-note ticket-foot-full" role="status" data-tone="danger" data-testid="parked-run-retire-error">
                  {retireError.text}
                </span>
              </FailureLine>
            )}
            {onDiscard === undefined ? null : <DiscardAttempt run={run} calls={onDiscard} off={retireOff || blocked === "discard_running"} />}
          </>
        )}
        {onReply === undefined ? null : <RunReply run={run} offline={offline} onReply={onReply} />}
      </div>
    </li>
  );
}

/**
 * The reply box for a run's newest session (`canReply`), on the Tasks and Queue cards and the Lanes page: Send is
 * `onReply` (`replyToRun`), which continues THAT session with the owner's words; a refusal shows in words. For a
 * parallel run it says the reply reaches the session that runs the lanes, while they keep working. Draws nothing when
 * the kernel says a reply can't be sent now.
 */
export function RunReply({ run, offline, onReply }: { readonly run: PausedRunView; readonly offline: boolean; readonly onReply: (run: PausedRunView, text: string) => Promise<ApiResult<unknown>> }) {
  const [draft, setDraft] = useDraft(`run-reply:${run.run_id}`, "");
  const [sending, setSending] = useState(false);
  const [replyNote, setReplyNote] = useState<{ readonly tone: "ok" | "attention" | "danger"; readonly text: string; readonly report?: Failure["report"] } | undefined>();
  const replyId = useId();
  const replyable = canReply(run);
  const framing = laneFraming(run);
  const laned = framing !== null;
  const send = async (): Promise<void> => {
    const text = draft.trim();
    if (offline || !replyable || sending || text === "" || text.length > RUN_REPLY_MAX) return;
    setSending(true);
    setReplyNote(undefined);
    const result = await onReply(run, text);
    setSending(false);
    if (result.ok) {
      // Only what was sent: words written meanwhile are the next reply.
      setDraft((now) => (now.trim() === text ? "" : now));
      // S9: a laned run's reply reaches its coordinator only; Loomwright can't pass a message on to a lane.
      setReplyNote(laned ? { tone: "attention", text: "Sent to the coordinator. Not delivered to any lane: the coordinator can't pass it on." } : { tone: "ok", text: "Sent. The run carries on from where it stopped." });
    } else setReplyNote({ tone: "danger", ...replyFailure(result) });
  };
  return (
    <>
      {!replyable ? null : (
        <form
          className="parked-run-reply ticket-foot-full"
          data-testid="parked-run-reply"
          onSubmit={(event) => {
            event.preventDefault();
            void send();
          }}
        >
          <label className="field-label" htmlFor={replyId}>
            {laned ? "Reply to the run's coordinator" : "Reply to the run"}
          </label>
          {laned ? (
            <span className="ticket-foot-note" data-testid="parked-run-reply-lanes">
              {framing === "parked" ? "Its lanes are parked, waiting for it." : "Its lanes keep working."} Your reply goes to the session that runs them, which carries on from it.
            </span>
          ) : null}
          {laned ? (
            <span className="ticket-foot-note" role="status" data-tone="attention" data-testid="parked-run-reply-lane-limit">
              Not delivered to lanes: this reply goes to the run&apos;s coordinator, not to a lane. To steer a lane, use Tell this lane on the Lanes tab, or answer its own question there.
            </span>
          ) : null}
          <div className="field">
            <textarea
              id={replyId}
              className="field-control"
              rows={2}
              maxLength={RUN_REPLY_MAX}
              disabled={sending || offline}
              placeholder="Answer its last message, for example: Redo it."
              value={draft}
              data-testid="parked-run-reply-text"
              onChange={(event) => setDraft(event.currentTarget.value)}
            />
          </div>
          <Button variant="secondary" size="row" type="submit" loading={sending} disabled={offline || draft.trim() === ""} data-testid="parked-run-reply-send">
            Send reply
          </Button>
        </form>
      )}
      {replyNote === undefined ? null : (
        <FailureLine report={replyNote.report}>
          <span className="ticket-foot-note ticket-foot-full" role="status" data-tone={replyNote.tone} data-testid="parked-run-reply-note">
            {replyNote.text}
          </span>
        </FailureLine>
      )}
    </>
  );
}

// ---- a retired run Loomwright did not close ----------------------------------------------------

/** Why Loomwright left a retired run open, in plain words (`reason` and `pause_reason` are script text: `printable`). */
export function unclosedText(run: Pick<UnclosedRunView, "outcome" | "reason" | "pause_reason">): string {
  const why = run.reason ?? run.pause_reason;
  const tail = why === null ? "" : `: ${printable(why)}`;
  switch (run.outcome) {
    case "parked":
      return `Loomwright paused it instead of closing it${tail}`;
    case "unsupported":
      return `Studio couldn't ask Loomwright to close it${tail}`;
    case "failed":
      return `Closing it for Loomwright failed${tail}`;
  }
}

/** What a refused or failed "Try closing again" says in the card. */
export function closeAgainFailure(result: ApiResult<unknown>): Failure {
  return failed(result, {
    action: "Close a retired run",
    request: "POST /automate/paused-runs/:run_id/close",
    undone: "nothing was run",
    check: "Look at where the run stands before you try again.",
    refused: (code, status) => (status === 409 ? `Couldn't try again now: ${RETIRE_WORDS[code] ?? blockText(code)}.` : status === 404 ? "This run isn't listed as unfinished any more." : undefined),
  });
}

export interface UnclosedRunCardProps {
  readonly run: UnclosedRunView;
  readonly offline: boolean;
  /** Runs the close again (`closeRetiredRun`) and, when the kernel answered, reads the board again. */
  readonly onCloseAgain: (run: UnclosedRunView) => Promise<ApiResult<PausedRunRetireResponse>>;
}

/**
 * A run the owner retired whose Loomwright close did not finish: Loomwright still reads it unfinished (its next
 * `/automate` start asks about it, and its lanes card stays), so the card stays here with "Try closing again".
 */
export function UnclosedRunCard({ run, offline, onCloseAgain }: UnclosedRunCardProps) {
  const [pending, setPending] = useState(false);
  const [note, setNote] = useState<{ readonly text: string; readonly report?: Failure["report"] } | undefined>();
  const title = printable(run.title).trim() === "" ? printable(run.run_id) : printable(run.title);
  const tryAgain = async (): Promise<void> => {
    if (offline || pending) return;
    setPending(true);
    setNote(undefined);
    const result = await onCloseAgain(run);
    setPending(false);
    if (!result.ok) setNote(closeAgainFailure(result));
    else if (!result.body.loomwright_closed) setNote({ text: typeof result.body.note === "string" && result.body.note !== "" ? printable(result.body.note) : "Loomwright still did not close it." });
  };
  return (
    <li className="ticket-card" data-testid={`unclosed-run-${run.run_id}`}>
      <div className="tasks-card ticket-face parked-run-face">
        <span className="tasks-card-kind">
          <span className="tasks-card-label">
            <Icon name="run" className="tasks-glyph" />
            Retired run
          </span>
          <span className="tasks-card-state">
            <Badge tone="parked">not closed</Badge>
          </span>
        </span>
        <span className="tasks-card-title" data-testid="unclosed-run-title">
          {title}
        </span>
        <span className="tasks-card-meta parked-run-text">{`Run ${printable(run.run_id)}`}</span>
        <span className="tasks-card-why" data-testid="unclosed-run-reason">
          {`You retired it, but Loomwright still has it open. ${unclosedText(run)}`}
        </span>
      </div>
      <div className="ticket-foot" data-testid="unclosed-run-foot">
        {note === undefined ? null : (
          <FailureLine report={note.report}>
            <span className="ticket-foot-note" role="status" data-testid="unclosed-run-note">
              {note.text}
            </span>
          </FailureLine>
        )}
        <Button variant="primary" size="row" loading={pending} aria-disabled={offline ? true : undefined} data-testid="unclosed-run-close" onClick={() => void tryAgain()}>
          Try closing again
        </Button>
      </div>
    </li>
  );
}
