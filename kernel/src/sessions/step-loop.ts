// D98: the kernel stops waking a coordinator whose kernel run step keeps failing the same way, and asks the owner once.
//
// Live case, run automate-2026-12-09-005520, 2026-12-15 07:47Z–07:55Z (owner's store, read only). D95 made a
// coordinator's backgrounded Loomwright step the kernel's own process, and its end wakes the coordinator
// (`./run-steps.ts` `settle`). Three coordinators in a row re-ran `automate-wave.sh wave-build`, and each build was
// refused or stopped at once: session 607's step exited 1 ("local branch … -w1 already exists", event 123584), 609's
// exited 2 ("STOPPED — conflict merging L17 (PR #1195)", 123671), 611's exited 1 ("-w1 holds a stopped build's
// conflict pack", 123768). Each coordinator ended its turn saying "the kernel is building the wave PR" without acting
// on the STOPPED line, and each step end woke a new one (events 123606, 123673, 123770): about one coordinator every
// two minutes at $0.5–1.6 each on the API key (sessions 607–613 `model_usage_json`), with a Manager stop wake
// between, and no owner card. Nothing on the lanes, the PRs or from the owner changed between those wakes.
//
// So, before a step's end wakes its coordinator, `stepLoopOf` reads the kernel's own ledger (never a session's words:
// a coordinator's "the kernel is building the wave PR" is a claim, D95/D97) for the chain that ends in this step:
// - the run's earlier ended steps (same run, same checkout), newest first, while each is the SAME step (`stepKind`:
//   the Loomwright script and its subcommand, `automate-wave.sh wave-build`) and FAILED (`isFailedEnd`: exited non-zero
//   or died; a `killed` step is the owner's, and never wakes anyway);
// - with no progress between one link's end and the next (`progressBetween`): a lane or wave event D63 saw (a
//   `coordinator_wake` with keys and no `by`, which a merged wave PR is), a lane answered, noted or stopped, the owner's
//   reply or Resume of the run, the owner's yes on a kernel card of the run, or the run retired.
// A link's exit code and last line are NOT compared: Loomwright's refusal changes words and code as its own state
// moves (live: 1, 2, 1, three different lines) while nothing the kernel can see moved. What a result means stays
// Loomwright's (invariant 1); the kernel reads only "the same step failed again, and nothing new came in between".
//
// The chain's length minus one is its repeats. At `STEP_LOOP_REPEAT_CEILING` repeats the kernel stops waking: the step
// settles `looped` and the run gets ONE kernel-held card (`STEP_LOOP_CARD_SOURCE`) naming the step, each failed end's
// exit code and last line, and the coordinator's last words shown as its own unchecked report. A yes queues one resume
// of the coordinator (the owner's yes is progress, so the chain starts again from there); a no leaves the run, which
// stays on the Tasks page, where its card's Retire retires it. Later failed ends of the same chain wake nothing and ask
// nothing more. The card is withdrawn when the chain is broken some other way (a progress event, or the step ending
// well). There is no wall-clock window: elapsed time is not progress, so two failures an hour apart are as much a loop
// as two a minute apart. Lifecycle stays the kernel's (invariant 2); the owner is never given a command to type.
//
// D101 (live, same run, 2026-12-15 16:49Z–18:06Z): host-run `lane-wait` steps that exited 0 ("lane-wait: relaunch — …")
// woke coordinators 643, 645 and 647, and each re-armed lane-wait without running `lane-launch`. D98 counted none of
// them, because no end failed. So an end that exited 0 starts a second kind of chain (`no_progress`): the run's earlier
// well ends of the same step, with no progress between them. Progress here also includes a change in the run's lane or
// wave states, which the lane watch records (`lane_states_seen`, `../loomwright/coordinator-wake.ts`). A D81 re-arm's
// wake is a link in either chain, never progress: it re-delivers keys already woken for. The ceiling and the card are
// D98's. Failed and well ends never chain together.
//
// D114 (live, same run, 2026-12-16): card #212 said "wave-build failed 3 times in a row", but two of the three were
// Loomwright refusing a second wave-build of the run while another held its lock (steps …3deba8 and …f50a3e, each
// "wave-build: refused — another wave-build for … is running (lock …, holder pid …)", exit 1); only …78f8ea failed. A
// lock refusal is a duplicate start, not a failed build: `isLockRefusal` reads it from the step's own last line, whole and
// exact, and anything else (an unknown or cut line, another code or run) still counts. A refusal is no link of any chain:
// it neither feeds one nor ends one.

import { ownerMessage } from "../automate/owner-words.js";
import { STEP_LOOP_CARD_SOURCE, requestApproval } from "../approvals/store.js";
import { AUTOMATE_RUN_KEY } from "../automate/run-sessions.js";
import { appendEvent } from "../loop/internal.js";
import { recordNotification } from "../notifications/record.js";
import { resolvedPath } from "../protected-paths.js";
import type { Store } from "../store/store.js";
import { COORDINATOR_WAKE_EVENT, COORDINATOR_WAKE_REARMED_EVENT, COORDINATOR_WAKE_REF, LANE_STATES_EVENT, isRepeatWake } from "../loomwright/coordinator-wake.js";
import { requestWake } from "../loomwright/wake-supervisor.js";
import { lastCoordinatorMessage } from "../loomwright/run-stall.js";
import { KERNEL_CARD_WAKE_BYS, ownerDecisionProgress, recheckKernelCards } from "./kernel-cards.js";
import type { CardRecheck } from "./kernel-cards.js";
import { openLaneRuns } from "../loomwright/lane-watch.js";
import type { LaneRunRow } from "../loomwright/lane-watch.js";

export { STEP_LOOP_CARD_SOURCE };

/**
 * The most repeats of one failing step the kernel wakes a coordinator for. The first failed end wakes (the coordinator
 * reads the result and acts: Loomwright's protocol); one repeat wakes (the coordinator may have made a change the
 * kernel can't see, such as resolving a conflict pack, and a second try is how it finds out); the second repeat is a
 * loop: two coordinators in a row read the same step failing and did nothing the kernel can see.
 */
export const STEP_LOOP_REPEAT_CEILING = 2;
/** A wake withheld because the step's chain reached the ceiling: `{step, run_id, lane_run, kind, repeats, steps, approval_id}`. */
export const RUN_STEP_LOOP_EVENT = "run_step_loop";
/** A step-loop card's decision acted on, or the card withdrawn: `{approval_id, lane_run, outcome}`. Once per card. */
export const RUN_STEP_LOOP_SETTLED_EVENT = "run_step_loop_settled";
/** The notification source of a step-loop card. */
export const RUN_STEP_LOOP_SOURCE = "kernel:run-step-loop";
/** The `by` of the coordinator wake a yes on the card queues. */
export const STEP_LOOP_CARD_WAKE_BY = "step_loop_card";
/** The card's display bound. */
const MAX_DISPLAY = 4_000;

/** One link of a chain, from the kernel's ledger: a step's end, or (D101) a D81 re-arm's wake, which brought no news. */
export interface StepLink {
  readonly via: "step" | "rearm";
  /** The step's id, or `rearm:<event id>` for a re-arm. */
  readonly step: string;
  readonly session: number;
  readonly command: string;
  readonly outcome: string;
  readonly code: number | null;
  readonly last_line: string | null;
  /** The `run_step_ended` (or `coordinator_wake_rearmed`) event's id and time. */
  readonly end_id: number;
  readonly at: string;
}

/**
 * What a chain's step ends have in common: `failed` (D98: each exited non-zero or died), or `no_progress` (D101: each
 * exited 0, and nothing the kernel can see moved between them, so each woken coordinator re-armed the step and changed
 * nothing in the run's lanes, waves, owner events or PRs).
 */
export type StepChain = "failed" | "no_progress";

/** The chain of same steps that ends in one step's end, newest first, and its repeats (length minus one). */
export interface StepLoop {
  readonly kind: string;
  readonly chain: StepChain;
  readonly links: readonly StepLink[];
  readonly repeats: number;
}

/** A command's script and subcommand: `automate-wave.sh wave-build` (a step's identity for a loop and a card's title). */
export function stepKind(command: string): string {
  const words = command.trim().split(/\s+/);
  const script = words.findIndex((w) => /\.sh$/.test(w));
  if (script < 0) return words.slice(0, 3).join(" ");
  return [words[script]?.split("/").pop(), words[script + 1]].filter((w) => w !== undefined).join(" ");
}

/** Whether a `run_step_ended` payload is a failure: exited non-zero, or died with no exit status. `killed` is the owner's. */
export function isFailedEnd(p: { readonly outcome?: unknown; readonly code?: unknown }): boolean {
  if (p.outcome === "died") return true;
  return p.outcome === "exited" && typeof p.code === "number" && p.code !== 0;
}

interface EndedRow {
  readonly id: number;
  readonly at: string;
  readonly payload: Record<string, unknown>;
}

/** The run's steps' markers by step id (their `run_step_started` payloads). */
function markersOf(store: Store, runId: string, checkout: string): Map<string, Record<string, unknown>> {
  const rows = store
    .prepare<[string, string], string>(
      "SELECT payload_json FROM events WHERE kind = 'run_step_started' AND json_valid(payload_json) AND json_extract(payload_json, '$.run_id') = ? AND json_extract(payload_json, '$.checkout') = ? ORDER BY id",
    )
    .pluck()
    .all(runId, checkout);
  const out = new Map<string, Record<string, unknown>>();
  for (const r of rows) {
    const p = JSON.parse(r) as Record<string, unknown>;
    if (typeof p.step === "string") out.set(p.step, p);
  }
  return out;
}

function linkOf(row: EndedRow, marker: Record<string, unknown> | undefined): StepLink | undefined {
  if (marker === undefined || typeof row.payload.step !== "string") return undefined;
  return {
    via: "step",
    step: row.payload.step,
    session: typeof marker.session === "number" ? marker.session : 0,
    command: typeof marker.command === "string" ? marker.command : "",
    outcome: typeof row.payload.outcome === "string" ? row.payload.outcome : "ended",
    code: typeof row.payload.code === "number" ? row.payload.code : null,
    last_line: typeof row.payload.last_line === "string" ? row.payload.last_line : null,
    end_id: row.id,
    at: row.at,
  };
}

/** The step kind whose lock refusal D114 reads: Loomwright's `wave-build`. */
const WAVE_BUILD_KIND = "automate-wave.sh wave-build";

function escapeRe(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * D114: whether a step's end is Loomwright's lock refusal of a second `wave-build` of the same run: a duplicate start
 * that another build of the run already holds, not a failed build. Read from the step's own output, fail closed: kind
 * `automate-wave.sh wave-build`, exited 1, and the whole last line exactly Loomwright 18.24.0's `_wb_refuse @lock_busy`
 * text naming this run and this run's lock (`automate-wave.sh` line 575, pinned by its own `test-wave-build.sh` W3i):
 * `wave-build: refused — another wave-build for <run_id> is running (lock <checkout>/.supervisor/automate/<run_id>.wave-build.lock, holder pid <n>)`.
 * Anything else (another code, another run, a reworded or cut line, a line with more after it) is not one, so it still
 * counts as a failure. Pure.
 */
export function isLockRefusal(kind: string, runId: string, p: { readonly outcome?: unknown; readonly code?: unknown; readonly last_line?: unknown }): boolean {
  if (kind !== WAVE_BUILD_KIND || p.outcome !== "exited" || p.code !== 1 || typeof p.last_line !== "string") return false;
  const run = escapeRe(runId);
  return new RegExp(`^wave-build: refused — another wave-build for ${run} is running \\(lock /.+/\\.supervisor/automate/${run}\\.wave-build\\.lock, holder pid \\d+\\)$`).test(p.last_line);
}

/** Whether a ended-step payload exited 0: the step ran to its end and reported (D101). */
export function isWellEnd(p: { readonly outcome?: unknown; readonly code?: unknown }): boolean {
  return p.outcome === "exited" && p.code === 0;
}

/**
 * Whether `coordinator_wake` event `wakeId` of linked run `laneRun` is a D81 re-arm's wake: the run's newest wake-ledger
 * event before it is a `coordinator_wake_rearmed` (both are written in one transaction, the re-arm first). Its keys are
 * keys already woken for, so it is not news (D101).
 */
function isRearmWake(store: Store, laneRun: number, wakeId: number): boolean {
  const kind = store
    .prepare<[string, string, number, number], string>(
      "SELECT kind FROM events WHERE kind IN (?, ?) AND json_valid(payload_json) AND json_extract(payload_json, '$.lane_run') = ? AND id < ? ORDER BY id DESC LIMIT 1",
    )
    .pluck()
    .get(COORDINATOR_WAKE_EVENT, COORDINATOR_WAKE_REARMED_EVENT, laneRun, wakeId);
  return kind === COORDINATOR_WAKE_REARMED_EVENT;
}

/**
 * The first progress event of linked run `run` with an id in (`fromId`, `toId`), as a short reason, or `undefined`.
 * Progress is what the kernel itself recorded about the run's lanes, PRs or owner; never a session's words. A D81
 * re-arm's wake is not progress (D101: it re-delivers keys already woken for), nor is a wake that only repeats a merge an
 * earlier wake of the run carried (D106: a merged wave PR re-read is the same event). With `laneStates` (D101's chains of steps
 * that ended well), a change in the run's lane or wave states the lane watch recorded (`lane_states_seen`) is progress
 * too: a coordinator that acted on the step's report moved a lane. Reads only.
 */
export function progressBetween(store: Store, run: Pick<LaneRunRow, "id" | "parent_run_id" | "checkout">, fromId: number, toId: number, opts: { readonly laneStates?: boolean } = {}): string | undefined {
  const rows = store
    .prepare<[number, number], { id: number; kind: string; payload_json: string }>(
      `SELECT id, kind, payload_json FROM events WHERE id > ? AND id < ? AND json_valid(payload_json)
         AND kind IN ('coordinator_wake', 'lane_answered', 'lane_note_sent', 'lane_stop', 'run_reply_sent', 'automate_run_retired', 'event_enqueued', 'approval_decided', '${LANE_STATES_EVENT}')
       ORDER BY id`,
    )
    .all(fromId, toId);
  for (const r of rows) {
    const p = JSON.parse(r.payload_json) as Record<string, unknown>;
    const ofRun = p.lane_run === run.id || p.parent_run_id === run.parent_run_id || p.run_id === run.parent_run_id;
    if (r.kind === LANE_STATES_EVENT) {
      if (opts.laneStates === true && p.lane_run === run.id) return `lane_states: event ${r.id}`;
      continue;
    }
    if (r.kind === COORDINATOR_WAKE_EVENT) {
      if (p.lane_run !== run.id) continue;
      // D63's lane or wave event (no `by`), or a wake on the owner's yes to a kernel card of the run.
      if (p.by === undefined && Array.isArray(p.keys) && p.keys.length > 0) {
        if (isRearmWake(store, run.id, r.id)) continue;
        // D106: a wake that only repeats a merge an earlier wake of the run carried is not news.
        if (isRepeatWake(store, run.id, r.id, p.keys as unknown[])) continue;
        return `lane_event: event ${r.id} (${(p.keys as unknown[]).join(", ")})`;
      }
      // D103: the wake a yes on any kernel card of the run queued (D102's run-login retry included).
      if (typeof p.by === "string" && KERNEL_CARD_WAKE_BYS.includes(p.by)) return `owner_yes: event ${r.id} (${p.by})`;
      continue;
    }
    if (r.kind === "approval_decided") {
      // D103: the owner's yes on any kernel-held card of the run. D109: never a no, on any of them (it queues nothing).
      const why = ownerDecisionProgress(store, run, r.id, p);
      if (why !== undefined) return why;
      continue;
    }
    if (r.kind === "event_enqueued") {
      // The owner's Resume of the run (`gui/paused-runs.ts`): a run launch queued with no source ref; every kernel wake has one.
      if (typeof p.source_ref === "string" && p.source_ref.startsWith(`${COORDINATOR_WAKE_REF}:`)) continue;
      if (typeof p.queue_id !== "number") continue;
      const q = store.prepare<[number], string>("SELECT payload_json FROM event_queue WHERE id = ?").pluck().get(p.queue_id);
      if (q === undefined) continue;
      let launch: unknown;
      try {
        launch = (JSON.parse(q) as Record<string, unknown>)[AUTOMATE_RUN_KEY];
      } catch {
        continue;
      }
      if (typeof launch === "object" && launch !== null && (launch as { run_id?: unknown }).run_id === run.parent_run_id && p.source_ref == null) return `owner_resume: event ${r.id}`;
      continue;
    }
    if (r.kind === "automate_run_retired") {
      if (p.run_id === run.parent_run_id) return `run_retired: event ${r.id}`;
      continue;
    }
    if (ofRun) return `${r.kind}: event ${r.id}`;
  }
  return undefined;
}

/** The run's D81 re-arms, as chain links (D101: each woke a coordinator for keys already woken for). */
function rearmLinksOf(store: Store, laneRun: number): StepLink[] {
  return store
    .prepare<[string, number], { id: number; at: string; session: number | null }>(
      "SELECT id, at, json_extract(payload_json, '$.session') AS session FROM events WHERE kind = ? AND json_valid(payload_json) AND json_extract(payload_json, '$.lane_run') = ? ORDER BY id",
    )
    .all(COORDINATOR_WAKE_REARMED_EVENT, laneRun)
    .map((r) => ({ via: "rearm" as const, step: `rearm:${r.id}`, session: typeof r.session === "number" ? r.session : 0, command: "", outcome: "rearmed", code: null, last_line: null, end_id: r.id, at: r.at }));
}

/**
 * The chain of same steps of `run` that ends in step `step`'s end, or `undefined` when that end neither failed nor
 * exited 0 (a `killed` step is the owner's). D98: a failed end chains back through the run's earlier failed ends of the
 * same step. D101: an end that exited 0 chains back through the run's earlier same steps that exited 0, with the run's
 * lane and wave states unchanged between them (`progressBetween` with `laneStates`). In both, a D81 re-arm's wake between
 * is a link too (a wake with no news), and any progress event, another step, or an end of the other kind ends the chain.
 * Reads the ledger only.
 */
export function stepLoopOf(store: Store, run: Pick<LaneRunRow, "id" | "parent_run_id" | "checkout">, checkout: string, step: string): StepLoop | undefined {
  const markers = markersOf(store, run.parent_run_id, checkout);
  const ends = store
    .prepare<[string, string], { id: number; at: string; payload_json: string }>(
      "SELECT id, at, payload_json FROM events WHERE kind = 'run_step_ended' AND json_valid(payload_json) AND json_extract(payload_json, '$.run_id') = ? AND json_extract(payload_json, '$.checkout') = ? ORDER BY id",
    )
    .all(run.parent_run_id, checkout)
    .map((r) => ({ id: r.id, at: r.at, payload: JSON.parse(r.payload_json) as Record<string, unknown> }));
  const at = ends.findIndex((e) => e.payload.step === step);
  if (at < 0) return undefined;
  const end = ends[at] as EndedRow;
  const last = linkOf(end, markers.get(step));
  if (last === undefined) return undefined;
  // D114: a lock refusal is a duplicate start, never a link: it neither ends a chain nor feeds one.
  const refused = (e: EndedRow, command: string): boolean => isLockRefusal(stepKind(command), run.parent_run_id, e.payload);
  if (refused(end, last.command)) return undefined;
  const chain: StepChain | undefined = isFailedEnd(end.payload) ? "failed" : isWellEnd(end.payload) ? "no_progress" : undefined;
  if (chain === undefined) return undefined;
  const sameChain = chain === "failed" ? isFailedEnd : isWellEnd;
  const opts = { laneStates: chain === "no_progress" };
  const kind = stepKind(last.command);
  // The run's earlier ends and re-arms, newest first.
  const earlier: (StepLink | { readonly other: true; readonly end_id: number })[] = [
    ...ends
      .slice(0, at)
      .filter((e) => !refused(e, String(markers.get(String(e.payload.step))?.command ?? "")))
      .map((e) => {
        const link = linkOf(e, markers.get(String(e.payload.step)));
        return link !== undefined && sameChain(e.payload) && stepKind(link.command) === kind ? link : { other: true as const, end_id: e.id };
      }),
    ...rearmLinksOf(store, run.id).filter((l) => l.end_id < end.id),
  ].sort((a, b) => b.end_id - a.end_id);
  const links: StepLink[] = [last];
  for (const item of earlier) {
    if ("other" in item) break;
    if (progressBetween(store, run, item.end_id, (links[links.length - 1] as StepLink).end_id, opts) !== undefined) break;
    links.push(item);
  }
  return { kind, chain, links, repeats: links.length - 1 };
}

/** The step-loop cards of linked run `laneRun`: id, status, the chain's first step, and when requested. */
function cardsOf(store: Store, laneRun: number): { readonly id: number; readonly status: string; readonly first: string | null; readonly requested_at: string }[] {
  return store
    .prepare<[string, number], { id: number; status: string; first: string | null; requested_at: string }>(
      `SELECT id, status, json_extract(payload_json, '$.first_step') AS first, requested_at FROM approvals
        WHERE requesting_session IS NULL AND json_valid(payload_json) AND json_extract(payload_json, '$.source') = ? AND json_extract(payload_json, '$.lane_run') = ? ORDER BY id`,
    )
    .all(STEP_LOOP_CARD_SOURCE, laneRun);
}

function oneLine(text: string, max: number): string {
  const t = text.replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ").trim();
  return t.length <= max ? t : `${t.slice(0, max - 1)}…`;
}

/** One link as a card line: a step's end with its exit status and last line, or a re-arm's wake. */
function linkLine(l: StepLink): string {
  if (l.via === "rearm") return `After a kernel restart, the kernel woke the coordinator again at ${l.at} for keys already woken for (a re-arm of session ${l.session}'s turn, which its policy had refused a call).`;
  return `Session ${l.session}'s step ${l.outcome === "died" ? "died with no exit status" : `exited ${l.code ?? "?"}`} at ${l.at}: ${oneLine(l.last_line ?? "(no output)", 400)}`;
}

/** What a chain did, in a few words: "failed 3 times in a row" or "woke 3 coordinators in a row with nothing moving". */
export function chainWords(chain: StepChain, links: number): string {
  return chain === "failed" ? `failed ${links} times in a row` : `woke ${links} coordinators in a row with nothing moving`;
}

/** The card's display: what failed, how often, what the kernel did, the choices, then the coordinator's words. Pure but for the message read. */
function displayOf(run: LaneRunRow, loop: StepLoop, message: ReturnType<typeof lastCoordinatorMessage>): string {
  const oldestFirst = [...loop.links].reverse();
  const head = [
    `Run: ${run.parent_run_id} in ${run.checkout}`,
    loop.chain === "failed"
      ? `The kernel ran \`${loop.kind}\` for the run's coordinator ${oldestFirst.length} times in a row, and it failed each time, with no new lane, PR or owner event in between. Each failure woke a new coordinator, so the kernel has stopped waking it.`
      : `The kernel woke the run's coordinator ${oldestFirst.length} times in a row for \`${loop.kind}\`, and each time it re-armed the same step with no lane or wave changing state and no PR or owner event in between: the coordinators changed nothing the kernel can see. So the kernel has stopped waking it.`,
    ...oldestFirst.map((l, i) => `${i + 1}. ${linkLine(l)}`),
  ];
  const tail = [
    loop.chain === "failed"
      ? "Approve (Resume it): the kernel queues one resume of the run's coordinator. Do first whatever the report above says the run waits on."
      : "Approve (Resume it): the kernel queues one resume of the run's coordinator. The lines above are the step's report to its coordinator (Loomwright's words), which no coordinator acted on.",
    "Deny (Leave it): the run stays as it is, on the Tasks page, and nothing more is asked about this step. To retire the run, use Retire on its card there.",
  ];
  const label = message === undefined ? "The coordinator left no report Studio can read." : `Session ${message.from === "kernel_session" ? String(message.session) : "(Loomwright's resumer)"}'s report, in plain words (Studio hasn't checked it, and leaves out commands, file paths and tool names):`;
  const fixed = [...head, label, ...tail].join("\n").length + 2;
  const body = message === undefined ? [] : [oneLine(ownerMessage(message.text), Math.max(200, MAX_DISPLAY - fixed))];
  return [...head, label, ...body, ...tail].join("\n").slice(0, MAX_DISPLAY);
}

/** What the kernel did with a looped step: the card raised, the pending one named, or none because this chain was asked already. */
export interface LoopCard {
  readonly approval_id: number | null;
  readonly card: "raised" | "pending" | "already_asked";
}

/**
 * Withhold the wake for a looped step and ask the owner once: a card unless one of the run's step-loop cards is pending
 * or this chain (by its first step) was already asked. Records `run_step_loop`. Call inside the settle's transaction.
 */
export function holdLoopedStep(store: Store, run: LaneRunRow, loop: StepLoop, now: Date): LoopCard {
  const at = now.toISOString();
  const last = loop.links[0] as StepLink;
  const first = loop.links[loop.links.length - 1] as StepLink;
  const cards = cardsOf(store, run.id);
  const pending = cards.find((c) => c.status === "pending");
  const asked = cards.find((c) => c.first === first.step);
  let result: LoopCard;
  if (pending !== undefined) result = { approval_id: pending.id, card: "pending" };
  else if (asked !== undefined) result = { approval_id: asked.id, card: "already_asked" };
  else {
    const message = lastCoordinatorMessage(store, run);
    const card = requestApproval(
      store,
      {
        agent: run.agent,
        sessionId: null,
        action: `Run ${run.parent_run_id}: ${loop.kind} ${chainWords(loop.chain, loop.links.length)}, so the kernel stopped waking its coordinator`.slice(0, 200),
        payload: {
          source: STEP_LOOP_CARD_SOURCE,
          lane_run: run.id,
          parent_run_id: run.parent_run_id,
          checkout: run.checkout,
          kind: loop.kind,
          chain: loop.chain,
          first_step: first.step,
          last_step: last.step,
          repeats: loop.repeats,
          steps: [...loop.links].reverse().map((l) => ({ via: l.via, step: l.step, session: l.session, outcome: l.outcome, code: l.code, last_line: l.last_line, at: l.at })),
        },
        source: "tool",
        notify: false,
        display: displayOf(run, loop, message),
      },
      now,
    );
    recordNotification(
      store,
      {
        source: RUN_STEP_LOOP_SOURCE,
        title: `Run ${run.parent_run_id} needs you: ${loop.kind} ${loop.chain === "failed" ? "keeps failing" : "keeps waking its coordinator for nothing"}`.slice(0, 200),
        body: (loop.chain === "failed"
          ? `The kernel ran ${loop.kind} ${loop.links.length} times in a row for the run's coordinator and it failed each time (last: ${oneLine(last.last_line ?? "no output", 600)}). It stopped waking the coordinator. Card ${card.id} in Approvals resumes it on your yes.`
          : `The kernel woke the run's coordinator ${loop.links.length} times in a row for ${loop.kind}, and each time it re-armed the step with nothing in the run moving (last report: ${oneLine(last.last_line ?? "no output", 600)}). It stopped waking the coordinator. Card ${card.id} in Approvals resumes it on your yes.`
        ).slice(0, 2_000),
        sessionId: last.session,
        about: { card: card.id, checkout: run.checkout, run: run.parent_run_id },
      },
      now,
    );
    result = { approval_id: card.id, card: "raised" };
  }
  appendEvent(
    store,
    RUN_STEP_LOOP_EVENT,
    { sessionId: last.session, taskId: null },
    { step: last.step, run_id: run.parent_run_id, lane_run: run.id, kind: loop.kind, chain: loop.chain, repeats: loop.repeats, ceiling: STEP_LOOP_REPEAT_CEILING, steps: [...loop.links].reverse().map((l) => l.step), approval_id: result.approval_id, card: result.card },
    at,
  );
  return result;
}

/**
 * Act on each decided step-loop card not yet settled: a yes queues one resume of the coordinator unless the run is
 * closed or a launch of it is already queued; a no leaves the run. Once per card (`run_step_loop_settled`). A pending
 * card whose chain was broken since it was asked is withdrawn by D103's shared re-check (`recheckRunCards`). Answers
 * the settlements.
 */
export function settleStepLoopCards(store: Store, now: Date): { readonly approval_id: number; readonly outcome: string }[] {
  const rows = store
    .prepare<[string, string], { id: number; status: string; action: string; decided_by: string | null; payload_json: string }>(
      `SELECT a.id, a.status, a.action, a.decided_by, a.payload_json FROM approvals a WHERE a.status != 'pending' AND a.requesting_session IS NULL AND json_valid(a.payload_json)
         AND json_extract(a.payload_json, '$.source') = ?
         AND NOT EXISTS (SELECT 1 FROM events e WHERE e.kind = ? AND json_extract(e.payload_json, '$.approval_id') = a.id) ORDER BY a.id`,
    )
    .all(STEP_LOOP_CARD_SOURCE, RUN_STEP_LOOP_SETTLED_EVENT);
  const out: { approval_id: number; outcome: string }[] = [];
  const at = now.toISOString();
  for (const row of rows) {
    store.transaction(() => {
      const p = JSON.parse(row.payload_json) as { lane_run?: unknown };
      const run = openLaneRuns(store).find((r) => r.id === p.lane_run);
      let outcome: string;
      let queueId: number | undefined;
      if (row.status !== "approved") outcome = "left";
      else if (run === undefined) outcome = "not_woken";
      else {
        // D124: through the supervisor (joined to a queued launch, or one wake that says why).
        const w = requestWake(store, run, { owner: "step_loop_card", transition: `card ${row.id}`, reasons: [`the owner approved card #${row.id} (${row.action})`], now, extra: { approval_id: row.id } });
        if (w.woke) queueId = w.queue_id;
        outcome = w.woke ? "woke" : "not_woken";
      }
      appendEvent(store, RUN_STEP_LOOP_SETTLED_EVENT, { sessionId: null, taskId: null }, { approval_id: row.id, lane_run: p.lane_run, outcome, decided_by: row.decided_by, ...(queueId === undefined ? {} : { queue_id: queueId }) }, at);
      out.push({ approval_id: row.id, outcome });
    });
  }
  return out;
}

/** D98/D101's own rule for pending step-loop card `approvalId` (payload `p`), for D103's shared re-check. */
export function stepLoopBroken(store: Store, run: LaneRunRow, approvalId: number, p: Record<string, unknown>): string | undefined {
  return brokenSince(store, run, approvalId, typeof p.kind === "string" ? p.kind : "", p.chain === "no_progress" ? "no_progress" : "failed");
}

/** The block a step-loop hold names (D108): the watchdog, a D81 re-arm and another step's end wake nothing past it. */
export const STEP_LOOP_BLOCK = "step_loop_hold";

/**
 * D108: the step-loop card that holds linked run `run`'s coordinator, or `undefined`. The run's newest step-loop card
 * holds while it is pending, or the owner said no to it (D98's "Leave it": the run stays as it is), and its chain still
 * stands (`stepLoopBroken` reads no progress since it was asked). A progress event breaks the chain, so the news that
 * broke it wakes as ever (D63), and D103's re-check withdraws a pending card. While it holds, no kernel timer or
 * re-delivery wakes the coordinator: D87's watchdog takes no step (no wake, and no card beside this one), a D81 re-arm
 * waits, and another step's end settles `held`. Only the owner's own decision moves it: a yes on the card queues the
 * one resume (`settleStepLoopCards`), and the owner's Resume or Retire of the run is progress. A card the kernel
 * withdrew holds nothing. Reads only.
 */
export function stepLoopHold(store: Store, run: LaneRunRow): number | undefined {
  const newest = store
    .prepare<[string, number], { id: number; status: string; decided_by: string | null; payload_json: string }>(
      `SELECT id, status, decided_by, payload_json FROM approvals WHERE requesting_session IS NULL AND json_valid(payload_json)
         AND json_extract(payload_json, '$.source') = ? AND json_extract(payload_json, '$.lane_run') = ? ORDER BY id DESC LIMIT 1`,
    )
    .get(STEP_LOOP_CARD_SOURCE, run.id);
  if (newest === undefined) return undefined;
  const holds = newest.status === "pending" || (newest.status === "denied" && newest.decided_by !== null && newest.decided_by !== "kernel");
  if (!holds) return undefined;
  return stepLoopBroken(store, run, newest.id, JSON.parse(newest.payload_json) as Record<string, unknown>) === undefined ? newest.id : undefined;
}

/** D103: re-check every pending kernel-held card of a linked run, each by its own rule, and withdraw the moot ones. */
export function recheckRunCards(store: Store, now: Date): CardRecheck[] {
  return recheckKernelCards(store, now, stepLoopBroken);
}

/**
 * Why a pending card's chain no longer stands: a progress event of the run since the card (for a D101 chain, a lane or
 * wave changing state too), or (D98) the same step ending well. A D101 chain's step ending well again is the chain
 * going on, so only progress withdraws its card.
 */
function brokenSince(store: Store, run: LaneRunRow, approvalId: number, kind: string, chain: StepChain): string | undefined {
  const asked = store.prepare<[number], number>("SELECT id FROM events WHERE kind = 'approval_requested' AND json_extract(payload_json, '$.id') = ? ORDER BY id LIMIT 1").pluck().get(approvalId);
  if (asked === undefined) return undefined;
  const top = (store.prepare<[], number>("SELECT COALESCE(MAX(id), 0) FROM events").pluck().get() ?? 0) + 1;
  const progress = progressBetween(store, run, asked, top, { laneStates: chain === "no_progress" });
  if (progress !== undefined) return progress;
  if (chain === "no_progress") return undefined;
  const markers = markersOf(store, run.parent_run_id, resolvedPath(run.checkout));
  const ends = store
    .prepare<[number, string], { id: number; payload_json: string }>("SELECT id, payload_json FROM events WHERE kind = 'run_step_ended' AND id > ? AND json_valid(payload_json) AND json_extract(payload_json, '$.run_id') = ? ORDER BY id")
    .all(asked, run.parent_run_id);
  for (const e of ends) {
    const p = JSON.parse(e.payload_json) as Record<string, unknown>;
    const command = markers.get(String(p.step))?.command;
    if (typeof command === "string" && stepKind(command) === kind && !isFailedEnd(p) && p.outcome !== "killed") return `step_ended_well: event ${e.id}`;
  }
  return undefined;
}
