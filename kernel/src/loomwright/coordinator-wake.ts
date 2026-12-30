// D63: the kernel keeps a parallel `/automate` run's coordinator present for its lanes' events, by waking it.
//
// Loomwright's lane protocol (18.11.4, `skills/automate-loop/lanes.md` per-wave loop step 8) has the coordinator arm
// `automate-lanes.sh lane-wait` as a BACKGROUND command whose exit re-invokes the coordinator session, and names
// `/automate --resume <run_id>` as the durable form of the same poll: "a resumable step, not an in-session wait. Each
// `/automate --resume <run_id>` reconciles every lane and reports". A kernel run session is short (invariant 2): the
// session manager closes the SDK input on the first `result`, so the CLI exits right after the coordinator's turn and
// takes its background `lane-wait` with it (seen in run automate-2026-12-08-223227: session 339 armed `lane-wait` at
// 17:04:10 and completed at 17:04:21). (Since D68, bug 7, the session manager holds the input open while the CLI reports
// live background work, up to its ceiling, so a background `lane-wait` keeps the coordinator session live and wakes it
// in-session, as Loomwright intends; this module then reads `coordinator_live` and stands by. It still covers the turn
// that ends with no background work, and the ceiling.) Nothing then handles a lane that parks for the coordinator: a `scope_hold`
// waiting for `lane-scope-check` / `lane-scope-decide`, a `stalled` lane, a `ready_for_release` wave end, or a lane
// whose wave PR the owner merged (step 10: "after the owner merges, each `/automate --resume <run_id>` re-runs
// `lane-convert-ready` … then `fleet-closeout`").
//
// So the kernel stands in for `lane-wait`'s wake, not for the coordinator: it reads `lane-status --json` (Loomwright's
// read-only contract) for each linked run (`lane_runs`), and when a lane enters a state `lane-wait` would report, it
// queues ONE resume of that run, `/loomwright:automate --resume <run_id>` (the same launch an owner's Resume makes, with
// `coordinator_wake` set), through the event queue and `../automate/launch.ts`. The resumed coordinator, Loomwright,
// decides everything: what the lane needs, whether to ask the owner (AUT-OVERLAP, LP-SCOPE), whether to build the wave.
// This module never answers a lane question, never runs a lane subcommand that writes, and never decides a re-gate.
//
// Which states wake (mirrors `lane-wait`'s rule in `scripts/automate-lanes.d/status.sh` `lanes_wait`): every lane state
// except the live ones (`created`, `running`) and the ones the coordinator itself drives (`awaiting_merge`,
// `awaiting_go`, `done`, `removed`, `abandoned`). A deny-list, as `lane-wait`'s is, so a state Loomwright adds later
// fails toward a wake. Two differences, both because Studio has no in-session poll: `answer_pending` and
// `held_for_load` (live for `lane-wait`, which runs beside a coordinator that re-polls them) wake too, since only a
// coordinator `--resume` delivers a held answer (`lane-answer --deliver-pending`) or retries a held launch; and a lane
// question (`awaiting_input`) does NOT wake, because it is the owner's (or, for a kind the owner allowed, the project
// Manager's, D64) and Studio already relays it (the Queue tab's lane answer, the `kernel:lane-question` notification,
// `./lane-view.ts`, and the Manager's wake, `../automate/run-events.ts`); a woken coordinator would only ask it
// again as a second card. A wave PR the owner merged (`waves[].state` `merged`) wakes too.
//
// Once per event: a key (`state L1 scope_hold`, `wave <pr> merged`) wakes once, recorded by the `coordinator_wake`
// event that names it and the resume that carries it (the append-only `events` log is the ledger, `seenKeys`); like `lane-wait`'s seen ledger, a state key is dropped once the lane has left that
// state (a `coordinator_wake_cleared` event), so a lane that stalls again is an event again. D106: a merge key is the
// exception, spent once woken for: a PR merges once, so `wave <pr> merged` re-read after Loomwright's read dropped it
// mid-closeout (live, #1206 at 13:33:15Z and back at 13:35:02Z on 2026-12-15) is not news. Several keys seen in one pass are one wake. A key seen while a
// wake is already queued for the run is recorded against that wake (its session reconciles every lane at start).
//
// When it does not wake (and records nothing, so the key wakes once these clear): the kill switch is engaged; the
// project's Automate mode is Manual (the owner drives it); the run file does not read `running` (paused, done: the
// owner's to resume); the run lock is held by a live process (a coordinator is running, perhaps the owner's own in a
// terminal); a kernel run session is live in the checkout (single drain: one coordinator per checkout, and no wake
// while one is live); the coordinator's last session did not end `completed` or `interrupted` (the owner stopped or
// killed it, or it failed: the owner decides; D87: a kernel restart's `interrupted` ran nothing and is no one's decision); or its lanes were stopped. Budgets, the cap and admission apply at the launch, as for any
// run session. The launch checks the run again (`staleCoordinatorWake`) before it starts.
//
// D81: a wake the kernel's own policy spent. A key wakes once, so a woken coordinator whose turn the kernel's command
// policy refused (a `tool_decision` deny that is not a hold) ends `completed` with its lanes where they were, and no
// later pass wakes it again: the keys are still current and already seen (`nothing_new`). Seen in run
// automate-2026-12-09-005520 on 2026-12-12: session 499, woken for `state L8 ready_for_release`, was refused
// `git -C <L9 lane> merge --no-ff …` (`checkout_confinement`); the policy was fixed (#448) and installed, and the run
// sat for the owner's Resume. The policy is code in this kernel process, so it can only have changed since a
// coordinator session that the kernel running now did not decide. So, once per such session, the first pass of a
// later kernel process re-arms the run's current keys (`policyRearm`): a `coordinator_wake_rearmed` event, which
// itself releases those keys from the seen ledger (no `coordinator_wake_cleared`: the lanes did not move), then the
// ordinary wake in the same transaction. Only when every other gate passes
// too (`wakeBlock`: the kill switch, Manual mode, the owner's Stop or Kill, a live coordinator or run session, the run
// lock; and no launch already queued), nothing waits for the owner (no lane `awaiting_input`, no pending approval of
// that session or of the run's lanes, no call of that session the owner refused), and never for a merged wave's keys
// (those go through Loomwright's resumer claim, bug 6). A coordinator that is refused again ends a new session, which
// a later kernel restart may re-arm once more: one extra wake per restart at most, never a loop within one process.

import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { isKillSwitchEngaged } from "../api/kill-switch.js";
import { appendEvent } from "../loop/internal.js";
import { enqueueEvent } from "../loop/queue.js";
import type { Store } from "../store/store.js";
import { readLoomwrightActionMode } from "../store/migrations/027_loomwright_cockpit.js";
import { readActiveRunState } from "../automate/retired-runs.js";
import { AUTOMATE_RUN_KEY, latestRunSessionOf, runLaunchOf } from "../automate/run-sessions.js";
import { liveRunSessions } from "../automate/run-queue.js";
import { resolvedPath } from "../protected-paths.js";
import { hasEnded } from "../sessions/types.js";
import type { StartReason } from "../sessions/start-reason.js";
import { autoResumeLines, autoResumeScriptOf } from "./auto-resume.js";
import { settleWatchdogCards, watchLanes, watchdogReleased } from "./lane-watchdog.js";
import { stepLoopHold } from "../sessions/step-loop.js";
import { settleStallCards, watchRunStall } from "./run-stall.js";
import { watchRunRefill } from "./run-refill.js";
import { watchUpdateWake } from "./update-wake.js";
import { cutShortWords } from "../sessions/ending.js";
import { recoveryKeyOf, recoveryOf } from "./coordinator-recovery.js";
import { openRunStepsOf } from "../sessions/run-steps.js";
import { RUN_LOGIN_BLOCK, runLoginHold } from "../sessions/run-login.js";
import { requestWake } from "./wake-supervisor.js";
import { recheckRunCards } from "../sessions/step-loop.js";
import { LANE_STOP_EVENT, LANE_WATCH_MS, openLaneRuns } from "./lane-watch.js";
import { setupStopHeld } from "./setup-card.js";
import { LANE_OWNER_STOPPED_STATE, withOwnerStop } from "./lane-owner-stop.js";
import type { LaneRunRow } from "./lane-watch.js";
import { NOT_MISTAKE_DENY_REASONS } from "../brain/studio-view.js";
import { isSlotHold } from "../automate/lane-slots.js";
import { holderAlive } from "./run-lock.js";
import { COORDINATOR_WAKE_HELD_BLOCKED_EVENT, COORDINATOR_WAKE_HELD_EVENT, COORDINATOR_WAKE_HELD_RELEASED_EVENT, heldBlockWhy, heldMerges, heldPrOf, isLaneOnlyClaim, isLaneOnlyClaimDeferral, isLegacyQuestionHold, isQuestionHold, lastHeldBlock, mootHeld, questionOpen } from "./held-merge.js";
import type { HeldMerge } from "./held-merge.js";
import { firstLine, isLaneName, laneScriptOf, parentRunFileOf, runScript } from "./lanes.js";
import type { PsRead } from "./lanes.js";
import type { ScriptRun } from "./lanes.js";

/** The event a wake appends: the linked run, the keys it carries and the queued resume. */
export const COORDINATOR_WAKE_EVENT = "coordinator_wake";
/** The event that drops keys whose lane has left that state, so re-entering it is an event again. */
export const COORDINATOR_WAKE_CLEARED_EVENT = "coordinator_wake_cleared";
/**
 * The event of a resume claim the kernel asked Loomwright for and did not use: `fire` answered "resumed" (the claim now
 * names the kernel's host launcher), but a block (the kill switch, Manual mode, the owner's Stop) landed while it ran.
 * Records no key, so the merge wakes again once the block clears; see `ownClaim`.
 */
export const COORDINATOR_WAKE_UNLAUNCHED_EVENT = "coordinator_wake_unlaunched";
/** D81: the event of a re-arm after a kernel policy denial: the linked run, the denied session and the keys it re-arms. */
export const COORDINATOR_WAKE_REARMED_EVENT = "coordinator_wake_rearmed";
/**
 * D101: the run's lane and wave states as the lane watch last read them, recorded only when they differ from the last
 * record: `{lane_run, parent_run_id, run_status, lanes: {<lane>: <state>}, waves: {<pr>: <state>}}`. A step that ended
 * well and whose woken coordinator re-armed it with no such change between is a wake that moved nothing
 * (`../sessions/step-loop.ts`).
 */
export const LANE_STATES_EVENT = "lane_states_seen";
/** When this kernel process started: the command policy it enforces is the one compiled into it (D81). */
export const KERNEL_STARTED_AT: Date = new Date(Date.now() - Math.round(process.uptime() * 1000));
/** The queue `source_ref` prefix of a wake (`lw-coordinator-wake:<lane_run>:<n>`). */
export const COORDINATOR_WAKE_REF = "lw-coordinator-wake";
/** The cockpit command whose Automate mode the wake respects (`../loomwright/actions.ts` `PAGE_RUN_COMMAND`). */
const AUTOMATE_ACTION = "automate";

/** Lane states in which the lane is working: no wake (`lane-wait`'s live set, less `answer_pending` and `held_for_load`). */
export const LANE_WORKING_STATES: readonly string[] = Object.freeze(["created", "running"]);
/**
 * D119: a lane held for a slot of the owner's lanes at once (`../automate/lane-slots.ts`): Loomwright's `held_for_load`
 * whose hold is the kernel's slot hold. The kernel releases it when a slot comes free, so it never wakes the coordinator
 * and is never a stuck wait (D87).
 */
export const LANE_SLOT_HELD_STATE = "held_for_slot";
/** D304: the kernel's own word for a lane stopped for a changed setup, while that is the owner's to answer on a card. */
export const LANE_SETUP_STOPPED_STATE = "waits_for_setup";
/** Lane states the coordinator itself drives: no wake (`lane-wait`'s quiet set, 18.11.4), D119's slot hold, and a lane the owner stopped. */
export const LANE_QUIET_STATES: readonly string[] = Object.freeze(["awaiting_merge", "awaiting_go", "done", "removed", "abandoned", LANE_SLOT_HELD_STATE, LANE_OWNER_STOPPED_STATE, LANE_SETUP_STOPPED_STATE]);
/** The owner's lane question: relayed by Studio's lane answer, never a wake. */
export const LANE_QUESTION_STATE = "awaiting_input";

/**
 * One lane of `lane-status --json` as the wake reads it. D149: `scope_wait` (a Serialize hold: the lane it runs after,
 * and whether Loomwright reads that lane released) and `path` (the lane's own checkout, where its merge watcher's
 * marker lives) let the watchdog tell a wait on purpose from a stall; both absent in fixtures that predate them.
 */
export interface WakeDocLane {
  readonly lane: string;
  readonly state: string;
  readonly pr?: string | null;
  readonly scope_wait?: { readonly after: string; readonly ready: boolean } | null;
  readonly path?: string | null;
  /** D159: the lane's Queue item, so the refill watch knows which items hold a lane; absent in fixtures that predate it. */
  readonly item?: string | null;
  /** D180: how many unanswered questions the lane holds (`questions`), absent when none or unread. */
  readonly questions?: number;
}

/** What the wake reads from `lane-status --json`. */
export interface WakeDoc {
  readonly run_status: string | null;
  /** D118: each lane's PR (`pr`, a github.com pull URL, else null); absent in fixtures that predate it. */
  readonly lanes: readonly WakeDocLane[];
  /** D118: Loomwright's `wave_mode` (`off` is per-PR mode, loomwright#1200); null or absent reads wave mode. */
  readonly wave_mode?: string | null;
  /** `lanes`: the wave's own lanes (`status-read.sh` `waves[].lanes`); empty when Loomwright did not list them. */
  readonly waves: readonly { readonly pr: string; readonly state: string | null; readonly lanes: readonly string[] }[];
  /** D209: the lanes Loomwright holds (`hold`), so it refuses to start them; absent when none. */
  readonly held_lanes?: readonly string[];
}

const oneLine = (v: unknown, max: number): string | null => {
  if (typeof v !== "string") return null;
  const t = v.replace(/[\u0000-\u001f\u007f]+/g, " ").trim();
  return t === "" ? null : t.slice(0, max);
};

/** `lane-status --json`'s run status, lane states and wave PRs. Pure; a document that does not parse reads `undefined`. */
export function parseWakeDoc(out: string): WakeDoc | undefined {
  let doc: unknown;
  try {
    doc = JSON.parse(out.trim().split("\n").filter((l) => l.startsWith("{")).pop() ?? "");
  } catch {
    return undefined;
  }
  if (typeof doc !== "object" || doc === null) return undefined;
  const d = doc as { run_status?: unknown; lanes?: unknown; waves?: unknown; wave_mode?: unknown };
  if (!Array.isArray(d.lanes)) return undefined;
  const lanes: WakeDocLane[] = [];
  const held: string[] = [];
  for (const raw of d.lanes) {
    if (typeof raw !== "object" || raw === null) continue;
    const r = raw as Record<string, unknown>;
    if (!isLaneName(r.lane)) continue;
    if (typeof r.hold === "object" && r.hold !== null) held.push(r.lane);
    // Loomwright's fail-safe read is `unknown`; an unreadable state is one too, and wakes (toward a wake, as lane-wait).
    const state = oneLine(r.state, 60) ?? "unknown";
    // A lane the owner stopped is theirs to bring back, never the coordinator's (`./lane-owner-stop.ts`).
    // D119: the kernel's own slot hold (its reason is the slot marker) is the kernel's to release, not the coordinator's.
    lanes.push({ lane: r.lane, state: state === "held_for_load" && isSlotHold(r.hold) ? LANE_SLOT_HELD_STATE : withOwnerStop(state, r.hold), pr: pullUrlOf(r.pr), ...optional("scope_wait", scopeWaitOf(r.scope_wait)), ...optional("path", lanePathOf(r.path)), ...optional("item", oneLine(r.item, 500)), ...optional("questions", Array.isArray(r.questions) && r.questions.length > 0 ? r.questions.length : null) });
  }
  const waves: { pr: string; state: string | null; lanes: string[] }[] = [];
  for (const raw of Array.isArray(d.waves) ? d.waves : []) {
    if (typeof raw !== "object" || raw === null) continue;
    const r = raw as Record<string, unknown>;
    const pr = oneLine(r.pr, 300);
    const own = Array.isArray(r.lanes) ? r.lanes.filter((l): l is string => typeof l === "string" && isLaneName(l)) : [];
    if (pr !== null) waves.push({ pr, state: oneLine(r.state, 20), lanes: own });
  }
  return { run_status: oneLine(d.run_status, 20), lanes, waves, wave_mode: oneLine(d.wave_mode, 10), ...(held.length === 0 ? {} : { held_lanes: held }) };
}

/** D149: `{[key]: value}`, or nothing when `value` is null, so a document that names neither reads as before. Pure. */
const optional = <K extends string, V>(key: K, value: V | null): { [k in K]?: V } => (value === null ? {} : ({ [key]: value } as { [k in K]?: V }));

/** D149: a lane's `scope_wait` (`{after: "L<n>", ready: bool}`), else null. Pure. */
export function scopeWaitOf(v: unknown): { readonly after: string; readonly ready: boolean } | null {
  if (typeof v !== "object" || v === null) return null;
  const w = v as Record<string, unknown>;
  return isLaneName(w.after) && typeof w.ready === "boolean" ? { after: w.after, ready: w.ready } : null;
}

/** D149: a lane's checkout as Loomwright reports it: an absolute path with no `..` segment or control character, else null. Pure. */
export function lanePathOf(v: unknown): string | null {
  if (typeof v !== "string" || !v.startsWith("/") || v.length > 1024 || /[\u0000-\u001f\u007f]/.test(v)) return null;
  return v.split("/").includes("..") ? null : v;
}

/** A github.com pull request URL as Loomwright reports it, else null (lane-status text is data, invariant 3). Pure. */
export function pullUrlOf(v: unknown): string | null {
  return typeof v === "string" && /^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/pull\/\d+$/.test(v) ? v : null;
}

/** D118: whether `doc` is a per-PR run (`wave_mode: off`): each lane's PR merges on its own, and no wave PR is built. */
export const isPerPrDoc = (doc: Pick<WakeDoc, "wave_mode">): boolean => doc.wave_mode === "off";

/**
 * D118: the plain reason of each key a wake carries, in the order given: the kernel's own record of why it woke the
 * coordinator (the wake event's `reasons`, and the woken session's note). Lane names are checked; a PR is named only as
 * a github.com pull URL. Pure.
 */
export function wakeReasonsOf(keys: readonly string[], doc: WakeDoc): string[] {
  return keys.map((k) => {
    const wave = /^wave (\S+) merged$/.exec(k);
    if (wave !== null) return `wave PR ${pullUrlOf(wave[1]) ?? "(unnamed)"} merged`;
    // D123: `recoveryKeyOf`'s key, the kernel's own event: the run's coordinator died mid-turn.
    const dead = /^coordinator (\d+) killed$/.exec(k);
    if (dead !== null) return `coordinator session ${dead[1]} died mid-turn`;
    const st = /^state (L\d{1,2}) ([a-z_]{1,40})$/.exec(k);
    if (st === null) return "a lane event Loomwright reported";
    const [, lane, state] = st as unknown as [string, string, string];
    if (state === "merged") {
      const pr = doc.lanes.find((l) => l.lane === lane)?.pr ?? null;
      return `${lane}'s PR ${pr ?? "(unnamed)"} merged`;
    }
    return `${lane} reads ${state}`;
  });
}

/** The keys of every event in `doc` that is the coordinator's to handle, sorted. Pure. */
export function wakeKeysOf(doc: WakeDoc): string[] {
  const keys = new Set<string>();
  for (const l of doc.lanes) {
    if (LANE_WORKING_STATES.includes(l.state) || LANE_QUIET_STATES.includes(l.state) || l.state === LANE_QUESTION_STATE) continue;
    keys.add(`state ${l.lane} ${l.state}`);
  }
  for (const w of doc.waves) if (w.state === "merged") keys.add(`wave ${w.pr} merged`);
  return [...keys].sort();
}

/** What the wake needs from the session manager and the host. */
export interface CoordinatorWakeDeps {
  readonly run?: ScriptRun;
  /** The coordinator session's recorded Loomwright install path. */
  readonly installOf: (sessionId: number) => string | undefined;
  readonly getSession: (id: number) => { readonly status: string } | undefined;
  readonly now: () => Date;
  readonly killSwitchEngaged?: () => boolean;
  /**
   * The lane command env of a coordinator session (`SessionManager.laneCommandEnv`), for Loomwright's resumer (bug 6).
   * Absent: a merged wave wakes the coordinator directly, as before (no resumer is run).
   */
  readonly envOf?: (coordinatorSession: number) => NodeJS.ProcessEnv;
  /** Whether a claim's holder pid runs (`run-lock.ts` `holderAlive`, by default). Injected by the tests. */
  readonly holderAlive?: (pid: number) => boolean;
  /** D149: reads a process's command line (`./lanes.ts` `psRead`, by default), for a lane's merge watcher. Injected by the tests. */
  readonly ps?: PsRead;
  /** When this kernel process started (`KERNEL_STARTED_AT`, by default), for D81's re-arm. Injected by the tests. */
  readonly kernelStartedAt?: Date;
}

/**
 * Bug 6: the host launcher Studio gives Loomwright's resumer (`LOOMWRIGHT_AUTO_RESUME_LAUNCHER`, "a host that runs
 * coordinators itself sets it"). The kernel, not the script, starts the coordinator: the launcher only has to exist and
 * return, and the kernel queues its resume once the script says it resumed. `/usr/bin/true` ignores its arguments.
 */
export const HOST_LAUNCHER = "/usr/bin/true";
/**
 * D118: the note a coordinator woken for queue event `queueId` reads: the `reasons` its wake recorded (`applyWake`),
 * every one the kernel's own words (`wakeReasonsOf`), or `undefined` when its wake recorded none. Reads only.
 */
export function wakeReasonNote(store: Store, queueId: number, opts: { readonly exceptStep?: string } = {}): string | undefined {
  const rows = store
    .prepare<[string, number], string>("SELECT payload_json FROM events WHERE kind = ? AND json_valid(payload_json) AND json_extract(payload_json, '$.queue_id') = ? ORDER BY id")
    .pluck()
    .all(COORDINATOR_WAKE_EVENT, queueId);
  const reasons: string[] = [];
  for (const raw of rows) {
    const p = JSON.parse(raw) as { reasons?: unknown; transition?: unknown };
    // D124: the step's own end is told by D114's note; only what joined that launch is added here.
    if (opts.exceptStep !== undefined && p.transition === `step ${opts.exceptStep}`) continue;
    const r = p.reasons;
    if (Array.isArray(r)) for (const x of r) if (typeof x === "string" && !reasons.includes(x)) reasons.push(x);
  }
  if (reasons.length === 0) return undefined;
  return `Why this session was started (the kernel's record): ${reasons.slice(0, 20).join("; ")}. Reconcile the run as Loomwright's protocol says for these events.`.slice(0, 2_000);
}

/**
 * D160: the start reason of the coordinator session a wake's queued resume starts (`../automate/launch.ts`): every
 * `coordinator_wake` event recorded against queue row `queueId` (the one that queued it and any that joined it), their
 * keys and owners in record order, deduplicated. `owner` is the wake owner D124 names (`lane_watch`, `watchdog`,
 * `run_step`, `refill`, `recovery`, `stall`, …); an event from before D124 that names none reads `lane_watch`, which was
 * then the only one.
 */
export function wakeStartReason(store: Store, queueId: number, laneRun: number, runId: string, extra: Readonly<Record<string, string | number>> = {}): StartReason {
  const rows = store
    .prepare<[string, number], string>("SELECT payload_json FROM events WHERE kind = ? AND json_valid(payload_json) AND json_extract(payload_json, '$.queue_id') = ? ORDER BY id")
    .pluck()
    .all(COORDINATOR_WAKE_EVENT, queueId);
  const keys: string[] = [];
  const owners: string[] = [];
  for (const raw of rows) {
    const p = JSON.parse(raw) as { keys?: unknown; owner?: unknown };
    if (Array.isArray(p.keys)) for (const k of p.keys) if (typeof k === "string" && !keys.includes(k)) keys.push(k);
    const owner = typeof p.owner === "string" && p.owner !== "" ? p.owner : "lane_watch";
    if (!owners.includes(owner)) owners.push(owner);
  }
  return { kind: "coordinator_wake", detail: { lane_run: laneRun, run_id: runId, keys, owners, ...extra } };
}

/** One `fire --trigger wave_closed` call's ceiling (it reads the PR, `lane-status` and the run lock). */
const FIRE_TIMEOUT_MS = 60_000;
/**
 * The least time between two fires for one merged wave after an answer the kernel retries. Each held `wave_closed` fire
 * appends a line to the run file's `## Progress` (probe, 2026-12-10), so a retry every pass would flood it.
 */
export const FIRE_RETRY_MS = 300_000;
/**
 * D182: the wait after a hold on a lane-only claim (D181): the next lane pass. Such a hold writes nothing (19.0.0
 * `_ar_claim` answers `held — claimed by pid …` before `_ar_records` runs, so no `## Progress` line), so FIRE_RETRY_MS's
 * reason does not apply. And it must not be FIRE_RETRY_MS: the kernel's own scan (`./auto-resume.ts`, D67) takes that
 * claim every AUTO_RESUME_SCAN_MS (also 5 minutes) from the same due-work tick, so a fire retried 5 minutes after it met
 * the scan meets the next scan too. Live, run automate-2026-12-17-202218 on 2026-12-23: the kernel started at 14:55:36Z
 * and the scan at 15:26:11.99Z (install, pid 30060) and the kept L24 merge's fire at 15:26:15.98Z, both from the same
 * tick, with no record, no Progress line and no claim file left; and again at 15:31:15.83Z and 15:31:19.59Z.
 */
export const CLAIM_RETRY_MS = LANE_WATCH_MS;

/**
 * What Loomwright's resumer decided for a merged wave (bug 6): it resumed the coordinator under its claim (the kernel
 * starts it), it held (another resumer has the claim, another driver is live, or the run's own rule holds it), or it
 * could not be run (nothing recorded; the next pass fires again).
 */
export type MergeDecision =
  | { readonly kind: "resumed"; readonly lines: readonly string[]; readonly retried?: readonly string[] }
  | { readonly kind: "held"; readonly wave: string; readonly lanes: readonly string[]; readonly lines: readonly string[]; readonly pr: string; readonly question?: true; readonly retried?: readonly string[] }
  | { readonly kind: "failed"; readonly why: string };
// D180: `retried` names the held merge keys a fire was given again (`./held-merge.ts`), and `question` a hold for an
// open owner question, which the kernel keeps instead of recording as handled.

/** D180: the plain reason of a merge key that waited for an owner question, the kernel's own words. */
const HELD_REASON = " (held while a question to the owner was open)";


/** A key a merged wave carries: the wave's own and its lanes' `merged` states. */
const isMergeKey = (k: string): boolean => k.startsWith("wave ") || / merged$/.test(k);

/** The reason of session `id`'s last `session_status` event (`owner_stop`, `update_hold`, ...), or null. */
export function endReason(store: Store, id: number): string | null {
  const payload = store.prepare<[number], string>("SELECT payload_json FROM events WHERE kind = 'session_status' AND session_id = ? ORDER BY id DESC LIMIT 1").pluck().get(id);
  try {
    const r = payload === undefined ? undefined : (JSON.parse(payload) as { reason?: unknown }).reason;
    return typeof r === "string" ? r : null;
  } catch {
    return null;
  }
}

/** The pending (not yet started) launch of `runId` in `checkout`, a resume or a continuation, by queue id. */
export function queuedLaunchOf(store: Store, runId: string, checkout: string): number | undefined {
  const want = resolve(checkout);
  const rows = store
    .prepare<[string], { id: number; checkout: unknown }>(
      `SELECT q.id, json_extract(q.payload_json, '$.${AUTOMATE_RUN_KEY}.checkout') AS checkout FROM event_queue q
        WHERE q.status = 'pending' AND q.kind = 'message' AND json_valid(q.payload_json)
          AND json_extract(q.payload_json, '$.${AUTOMATE_RUN_KEY}.kind') IN ('resume', 'continue')
          AND json_extract(q.payload_json, '$.${AUTOMATE_RUN_KEY}.run_id') = ?
          AND NOT EXISTS (SELECT 1 FROM work_steps w WHERE w.key = 'event:' || q.id || ':automate-run' AND w.status = 'done')
        ORDER BY q.id`,
    )
    .all(runId);
  return rows.find((r) => typeof r.checkout === "string" && resolve(r.checkout) === want)?.id;
}

/**
 * The keys of linked run `laneRun` already woken for and still current: the append-only `events` log replayed in order,
 * each `coordinator_wake` adding its keys and each `coordinator_wake_cleared` or `coordinator_wake_rearmed` (D81: the
 * re-arm releases its keys itself, then the wake after it in the same transaction adds them again) removing its keys.
 */
export function seenKeys(store: Store, laneRun: number): Set<string> {
  const rows = store
    .prepare<[string, string, string, number], { kind: string; keys: string | null; deferred_to: unknown; lines: string | null }>(
      `SELECT kind, json_extract(payload_json, '$.keys') AS keys, json_extract(payload_json, '$.deferred_to') AS deferred_to, json_extract(payload_json, '$.lines') AS lines FROM events
        WHERE kind IN (?, ?, ?) AND json_valid(payload_json) AND json_extract(payload_json, '$.lane_run') = ? ORDER BY id`,
    )
    .all(COORDINATOR_WAKE_EVENT, COORDINATOR_WAKE_CLEARED_EVENT, COORDINATOR_WAKE_REARMED_EVENT, laneRun);
  const seen = new Set<string>();
  for (const row of rows) {
    // D180: a pre-D180 record of a merge held for an open question woke no one; `./held-merge.ts` holds its keys.
    if (row.kind === COORDINATOR_WAKE_EVENT && legacyHoldRow(row)) continue;
    let keys: unknown;
    try {
      keys = JSON.parse(row.keys ?? "[]");
    } catch {
      continue;
    }
    if (!Array.isArray(keys)) continue;
    for (const k of keys) if (typeof k === "string") (row.kind === COORDINATOR_WAKE_EVENT ? seen.add(k) : seen.delete(k));
  }
  return seen;
}

/**
 * D106: every key a `coordinator_wake` of linked run `laneRun` ever carried (a wake, a joined wake, a merge handed to
 * Loomwright's resumer), clears and re-arms notwithstanding; `beforeId` bounds it to wakes recorded before that event.
 * A merge key in it is spent for good: a PR merges once, so the same `wave <pr> merged` or `state <lane> merged` seen
 * again after Loomwright's read dropped it for a while is the same event, not a new one. Reads only.
 */
export function everWokenKeys(store: Store, laneRun: number, beforeId?: number): Set<string> {
  const rows = store
    .prepare<[string, number, number], { keys: string | null; deferred_to: unknown; lines: string | null }>(
      "SELECT json_extract(payload_json, '$.keys') AS keys, json_extract(payload_json, '$.deferred_to') AS deferred_to, json_extract(payload_json, '$.lines') AS lines FROM events WHERE kind = ? AND json_valid(payload_json) AND json_extract(payload_json, '$.lane_run') = ? AND id < ? ORDER BY id",
    )
    .all(COORDINATOR_WAKE_EVENT, laneRun, beforeId ?? Number.MAX_SAFE_INTEGER);
  const out = new Set<string>();
  for (const row of rows) {
    // D180: a merge held for an open question was never woken for, so it is not spent (D106) until a wake carries it.
    if (legacyHoldRow(row)) continue;
    let keys: unknown;
    try {
      keys = JSON.parse(row.keys ?? "[]");
    } catch {
      continue;
    }
    if (Array.isArray(keys)) for (const k of keys) if (typeof k === "string") out.add(k);
  }
  return out;
}

/** D180: whether a `coordinator_wake` row (its `deferred_to` and `lines` columns) is a pre-D180 question hold. */
function legacyHoldRow(row: { readonly deferred_to: unknown; readonly lines: string | null }): boolean {
  if (row.deferred_to === null || row.deferred_to === undefined || row.lines === null) return false;
  try {
    // D181: likewise a merge recorded as handed to a lane-only claim (the kernel's own scan's), which no one took over.
    const payload = { deferred_to: row.deferred_to, lines: JSON.parse(row.lines) as unknown };
    return isLegacyQuestionHold(payload) || isLaneOnlyClaimDeferral(payload);
  } catch {
    return false;
  }
}

/**
 * D106: whether `keys`, carried by wake event `wakeId` of linked run `laneRun`, only repeat events already woken for:
 * every one a merge key an earlier wake carried. Such a wake (the kernel before D106 queued them, live 125140) is not
 * news. A state key is never a repeat here: a wake carries one only once the lane left and re-entered that state (D63).
 */
export function isRepeatWake(store: Store, laneRun: number, wakeId: number, keys: readonly unknown[]): boolean {
  if (keys.length === 0) return false;
  const ever = everWokenKeys(store, laneRun, wakeId);
  return keys.every((k) => typeof k === "string" && isMergeKey(k) && ever.has(k));
}

/** D106: whether `key` may wake now: not in the seen ledger, and not a merge key a wake of the run already carried. */
function isFreshKey(key: string, seen: ReadonlySet<string>, ever: ReadonlySet<string>): boolean {
  return !seen.has(key) && !(isMergeKey(key) && ever.has(key));
}

/** The saved workspace a linked run's Automate mode is read from: its launch's `workspace_id`, else the checkout's. */
function workspaceOf(store: Store, run: LaneRunRow, launchRun: Readonly<Record<string, unknown>>): number | undefined {
  if (typeof launchRun.workspace_id === "number") return launchRun.workspace_id;
  const want = resolve(run.checkout);
  return store.prepare<[], { id: number; path: string }>("SELECT id, path FROM saved_workspaces ORDER BY id").all().find((w) => resolve(w.path) === want)?.id;
}

/** Whether the run file still reads `running` (its own read, beside `lane-status`'s `run_status`). */
function runFileRunning(checkout: string, runId: string): boolean {
  try {
    return /^## Status:\s*running\s*$/m.test(readFileSync(join(checkout, ".supervisor", "automate", `${runId}.md`), "utf8"));
  } catch {
    return false;
  }
}

/** Why the coordinator of `run` must not be woken now, or `undefined`. Reads only. */
export function wakeBlock(store: Store, run: LaneRunRow, doc: WakeDoc, deps: Pick<CoordinatorWakeDeps, "getSession" | "killSwitchEngaged">): string | undefined {
  if ((deps.killSwitchEngaged ?? (() => isKillSwitchEngaged(store)))()) return "kill_switch";
  if (doc.run_status !== "running" || !runFileRunning(run.checkout, run.parent_run_id)) return `run_not_running: ${doc.run_status ?? "unreadable"}`;
  const coord = deps.getSession(run.coordinator_session);
  if (coord === undefined) return "coordinator_unknown";
  if (!hasEnded(coord.status)) return "coordinator_live";
  // D102: the run login (`cli-login`) expired and its card is pending: a coordinator on it would only fail the same way.
  if (runLoginHold(store, run) !== undefined) return RUN_LOGIN_BLOCK;
  // D87: a coordinator a kernel restart interrupted ran nothing since; the kernel ended it, not the owner, so its run
  // wakes as after a completed turn. A stopped, failed or abandoned one is the owner's to resume. D123: except a failed
  // one whose CLI process died mid-turn, once (`recoveryOf`): no one decided that end either.
  // D266: nor of one whose last answer was cut short: its turn is over, and its run wakes as after a completed one.
  if (coord.status !== "completed" && coord.status !== "interrupted" && !(coord.status === "failed" && (cutShortWords(store, run.coordinator_session) !== undefined || recoveryOf(store, run) !== undefined))) return `coordinator_${coord.status}`;
  const reason = endReason(store, run.coordinator_session);
  if (reason === "owner_stop" || reason === "owner_kill") return reason;
  const stopped = store
    .prepare<[string, number, number], number>("SELECT 1 FROM events WHERE kind = ? AND session_id = ? AND json_extract(payload_json, '$.lane_run') = ? LIMIT 1")
    .pluck()
    .get(LANE_STOP_EVENT, run.coordinator_session, run.id);
  if (stopped !== undefined) return "lanes_stopped";
  const want = resolvedPath(run.checkout);
  const live = liveRunSessions(store).find((s) => s.checkout === want);
  if (live !== undefined) return `run_session_live: session ${live.id}`;
  const state = readActiveRunState(store, run.checkout);
  if (!state.ok) return `run_state_unreadable: ${state.reason}`;
  if (state.lock.held) return "run_lock_held";
  const launch = runLaunchOf(store, run.coordinator_session);
  if (launch === undefined) return "no_kernel_launch";
  const ws = workspaceOf(store, run, launch.run);
  if (ws !== undefined && readLoomwrightActionMode(store, ws, AUTOMATE_ACTION) === "manual") return "automate_mode_manual";
  return undefined;
}

/**
 * Blocks that will clear by themselves (a wake follows once they do); every other block means no wake is coming for now
 * (the kill switch, Manual mode, the owner's Stop or Kill, a failed coordinator, a run that is not running, ...).
 */
const PASSING_BLOCKS: readonly string[] = Object.freeze(["coordinator_live", "run_session_live", "run_lock_held", "run_state_unreadable"]);

/** The latest `coordinator_wake` event of linked run `laneRun` that names `key`: its queued resume. */
function wakeFor(store: Store, laneRun: number, key: string): { readonly queue_id: number } | undefined {
  const rows = store
    .prepare<[string, number], string>(`SELECT payload_json FROM events WHERE kind = ? AND json_valid(payload_json) AND json_extract(payload_json, '$.lane_run') = ? ORDER BY id DESC`)
    .pluck()
    .all(COORDINATOR_WAKE_EVENT, laneRun);
  for (const raw of rows) {
    const p = JSON.parse(raw) as { keys?: unknown; queue_id?: unknown };
    if (Array.isArray(p.keys) && p.keys.includes(key) && typeof p.queue_id === "number") return { queue_id: p.queue_id };
  }
  return undefined;
}

/**
 * Whether the owner's notification of `lane`'s `scope_hold` in `run` (`./lane-view.ts`) goes out now (`notify`) or waits
 * for the coordinator Studio wakes for it (`hold`), D63 with the owner's follow-up of 2026-12-08: a scope hold is the
 * coordinator's re-gate, and Loomwright asks the owner only when the check is not clear, so the owner hears of a hold
 * only once the woken coordinator's turn has ended with the lane still held (Loomwright left it to the owner).
 * - The hold's wake is recorded (`seenKeys` holds `state <lane> scope_hold`): `hold` until the resume carrying it has
 *   started and its session has ended; then `notify`, unless that session holds a pending approval (the coordinator
 *   asked the owner itself, AUT-OVERLAP or LP-SCOPE: that card is the owner's notice), or while a later run session of
 *   the run is queued or live (the continuation of that card, once decided). A resume that started no session
 *   (a stored skip) is `notify`.
 * - No wake recorded yet: `hold` while a wake is coming (nothing blocks it, or only a block that clears by itself);
 *   `notify` when none is (the kill switch, Manual mode, the owner's Stop or Kill, ...), as before D63.
 * - D87: `notify` once the watchdog released the hold (`./lane-watchdog.ts`): the hold sat with no card and nothing
 *   coming for the owner's period, so a `hold` read above was not followed by anything.
 * Reads only.
 */
export function scopeHoldNotice(store: Store, run: LaneRunRow, lane: string, deps: Pick<CoordinatorWakeDeps, "getSession" | "killSwitchEngaged">): "notify" | "hold" {
  const key = `state ${lane} scope_hold`;
  // D87: the watchdog found this hold with no card and nothing coming for the owner's period, and released it.
  if (watchdogReleased(store, run.id, lane)) return "notify";
  if (seenKeys(store, run.id).has(key)) {
    const wake = wakeFor(store, run.id, key);
    if (wake === undefined) return "notify";
    const step = store.prepare<[string], string | null>("SELECT result_json FROM work_steps WHERE key = ? AND status = 'done'").pluck().get(`event:${wake.queue_id}:automate-run`);
    if (step === undefined) {
      // Not started yet: still queued (it will run), or the event failed or was dropped (nothing will).
      const status = store.prepare<[number], string>("SELECT status FROM event_queue WHERE id = ?").pluck().get(wake.queue_id);
      return status === "pending" || status === "processing" ? "hold" : "notify";
    }
    let session: unknown;
    try {
      session = (JSON.parse(step ?? "{}") as { session_id?: unknown }).session_id;
    } catch {
      return "notify";
    }
    if (typeof session !== "number") return "notify";
    const row = deps.getSession(session);
    if (row !== undefined && !hasEnded(row.status)) return "hold";
    const asked = store.prepare<[number], number>("SELECT 1 FROM approvals WHERE requesting_session = ? AND status = 'pending' LIMIT 1").pluck().get(session);
    if (asked !== undefined) return "hold";
    // The owner decided that card: its continuation (a `continue` of the same run) is queued or running and will act.
    if (queuedLaunchOf(store, run.parent_run_id, run.checkout) !== undefined) return "hold";
    if (liveRunSessions(store).some((s) => s.checkout === resolvedPath(run.checkout))) return "hold";
    return "notify";
  }
  const block = wakeBlock(store, run, { run_status: "running", lanes: [], waves: [] }, deps);
  return block === undefined || PASSING_BLOCKS.some((b) => block === b || block.startsWith(`${b}:`)) ? "hold" : "notify";
}

/** The `at` of session `id`'s last `session_status` event, or `undefined`. */
function endedAt(store: Store, id: number): string | undefined {
  return store.prepare<[number], string>("SELECT at FROM events WHERE kind = 'session_status' AND session_id = ? ORDER BY id DESC LIMIT 1").pluck().get(id);
}

/**
 * D81: the kernel policy denials of `run`'s last coordinator session (the newer of the linked coordinator and the run's
 * newest kernel run session, `latestRunSessionOf`) that leave its current `keys` worth one more wake under this kernel
 * process, or `undefined`. That session must have ended `completed` or cut short (not the owner's Stop or Kill). The keys are
 * re-armed only when the session ended before this process
 * started (the policy that refused it is not the one running now), it was refused at least one call that is not a
 * hold (`NOT_MISTAKE_DENY_REASONS`), it was not re-armed before, and nothing waits for the owner: no lane
 * `awaiting_input`, no pending approval of the session or of the run's lanes, no approval of the session the owner
 * denied. Merged-wave keys are left out (Loomwright's resumer owns the wave close). Reads only; `wakeBlock` is the
 * caller's.
 */
export function policyRearm(store: Store, run: LaneRunRow, doc: WakeDoc, keys: readonly string[], deps: Pick<CoordinatorWakeDeps, "kernelStartedAt">): { readonly session: number; readonly denials: readonly string[]; readonly keys: readonly string[] } | undefined {
  const rearm = keys.filter((k) => !isMergeKey(k));
  if (rearm.length === 0) return undefined;
  if (doc.lanes.some((l) => l.state === LANE_QUESTION_STATE)) return undefined;
  // D101: a kernel run step of the run not yet seen to end (by the kernel's ledger, live or not: a gone group is recorded
  // died by the next check) will wake the coordinator itself when it ends (D95). The refused session went on to arm it,
  // so its turn was not spent, and a re-arm now only starts a second coordinator beside that step (live, 2026-12-15:
  // 17:18Z re-armed 640's turn while its lane-wait ran, and 643 started a second lane-wait; 18:06Z did the same for 647).
  if (openRunStepsOf(store, run.checkout, run.parent_run_id, () => true).length > 0) return undefined;
  // The run's newest kernel run session: a resume that refused work may never have been linked (it ended before the
  // lane watch's next pass), so `coordinator_session` alone can name an older one (live: 507 beside linked 505).
  const session = Math.max(run.coordinator_session, latestRunSessionOf(store, run.checkout, run.parent_run_id) ?? 0);
  const status = store.prepare<[number], string>("SELECT status FROM sessions WHERE id = ?").pluck().get(session);
  if (status !== "completed" && cutShortWords(store, session) === undefined) return undefined;
  const reason = endReason(store, session);
  if (reason === "owner_stop" || reason === "owner_kill") return undefined;
  const ended = endedAt(store, session);
  if (ended === undefined || Date.parse(ended) >= (deps.kernelStartedAt ?? KERNEL_STARTED_AT).getTime()) return undefined;
  const done = store
    .prepare<[string, number, number], number>("SELECT 1 FROM events WHERE kind = ? AND json_valid(payload_json) AND json_extract(payload_json, '$.lane_run') = ? AND json_extract(payload_json, '$.session') = ? LIMIT 1")
    .pluck()
    .get(COORDINATOR_WAKE_REARMED_EVENT, run.id, session);
  if (done !== undefined) return undefined;
  const owner = store
    .prepare<[number, number, number], number>(
      `SELECT 1 FROM approvals WHERE (status = 'pending' AND (requesting_session = ? OR (json_valid(payload_json) AND json_extract(payload_json, '$.lane_run') = ?)))
          OR (status = 'denied' AND requesting_session = ?) LIMIT 1`,
    )
    .pluck()
    .get(session, run.id, session);
  if (owner !== undefined) return undefined;
  const holds = NOT_MISTAKE_DENY_REASONS.map(() => "?").join(", ");
  const denials = store
    .prepare<(number | string)[], string>(
      `SELECT DISTINCT COALESCE(json_extract(payload_json, '$.tool'), 'tool') || ': ' || COALESCE(json_extract(payload_json, '$.reason'), 'denied') FROM events
        WHERE session_id = ? AND kind = 'tool_decision' AND json_valid(payload_json) AND json_extract(payload_json, '$.decision') = 'deny'
          AND COALESCE(json_extract(payload_json, '$.reason'), '') NOT IN (${holds}) ORDER BY 1 LIMIT 5`,
    )
    .pluck()
    .all(session, ...NOT_MISTAKE_DENY_REASONS);
  if (denials.length === 0) return undefined;
  return { session, denials, keys: rearm };
}

/**
 * D78: what will resume run `runId` in `checkout` without the owner, or `undefined` when nothing will (only then is the
 * run stalled): a kernel run session live in the checkout (a coordinator, D68's held-open session with its background
 * `lane-wait` included); a launch of the run queued (a coordinator wake, a resume, a continuation); the run lock held by
 * a live process (Loomwright's own auto-resume, or the owner's coordinator in a terminal); or the kernel's lane watcher
 * armed for one of the run's open linked runs (D63: nothing blocks its next wake, or only a block that clears by
 * itself), so the next lane event resumes the coordinator. Reads only; the watcher's part reads no Loomwright.
 */
export function resumeComing(store: Store, checkout: string, runId: string, deps: Pick<CoordinatorWakeDeps, "killSwitchEngaged"> = {}): string | undefined {
  const want = resolvedPath(checkout);
  const live = liveRunSessions(store).find((s) => s.checkout === want);
  if (live !== undefined) return `coordinator_live: run session ${live.id}`;
  const queued = queuedLaunchOf(store, runId, checkout);
  if (queued !== undefined) return `resume_queued: queue ${queued}`;
  // D95: a kernel run step still runs for the run, by the kernel's own ledger, never by a session's words.
  const step = openRunStepsOf(store, checkout, runId)[0];
  if (step !== undefined) return `kernel_step_live: step ${step.step} (pid ${step.pid})`;
  const state = readActiveRunState(store, checkout);
  if (state.ok && state.lock.held) return "run_lock_held";
  const getSession = (id: number): { readonly status: string } | undefined => store.prepare<[number], { status: string }>("SELECT status FROM sessions WHERE id = ?").get(id);
  for (const run of openLaneRuns(store)) {
    if (run.parent_run_id !== runId || resolvedPath(run.checkout) !== want) continue;
    const block = wakeBlock(store, run, { run_status: "running", lanes: [], waves: [] }, { getSession, ...deps });
    // D123: a coordinator killed mid-turn is woken once by the next lane pass (every `LANE_WATCH_MS`).
    const recovery = block === undefined ? recoveryOf(store, run) : undefined;
    if (recovery !== undefined && !seenKeys(store, run.id).has(recoveryKeyOf(recovery.session))) return `recovery_wake: the kernel wakes the coordinator once on its next lane pass, after session ${recovery.session} died mid-turn (${recovery.error})`;
    if (block === undefined || PASSING_BLOCKS.some((b) => block === b || block.startsWith(`${b}:`))) return `watcher_armed: linked run ${run.id}`;
  }
  return undefined;
}

/** The attribution fields a resume carries, copied from the coordinator's own checked launch payload. */
const ATTRIBUTION = ["repo", "checkout", "playbook", "playbook_version", "task", "source_session", "workspace_id", "started_by"] as const;

/**
 * A bare `--resume` of `runId` copied from a kernel run launch's attribution (its repo, checkout, playbook or page
 * workspace, ...): what a coordinator wake queues, and (D93) what the update hold queues for a run it stopped.
 */
export function resumeRunOf(launch: { readonly run: Readonly<Record<string, unknown>> }, runId: string): Record<string, unknown> {
  const resume: Record<string, unknown> = { kind: "resume", run_id: runId };
  for (const f of ATTRIBUTION) if (launch.run[f] !== undefined) resume[f] = launch.run[f];
  return resume;
}

/** What one pass did for one linked run. */
export type WakeOutcome =
  | { readonly lane_run: number; readonly woke: true; readonly queue_id: number; readonly keys: readonly string[] }
  | { readonly lane_run: number; readonly woke: false; readonly why: string; readonly keys: readonly string[] };

/**
 * Record `keys` of `run` and act on them, in one transaction: drop recorded keys no longer current; then, for the keys
 * not yet recorded, join a wake already queued for the run, or queue one now (unless `wakeBlock` says why not, which
 * records nothing). Answers what it did. Exported for the tests; `wakeCoordinators` is the caller.
 */
export function applyWake(store: Store, run: LaneRunRow, doc: WakeDoc, deps: Pick<CoordinatorWakeDeps, "getSession" | "killSwitchEngaged" | "now" | "holderAlive" | "kernelStartedAt">, merge?: MergeDecision): WakeOutcome {
  // D123: a coordinator whose CLI died mid-turn is an event of its own (`recoveryOf`), beside the lanes' states.
  const recovery = recoveryOf(store, run);
  const recoveryKey = recovery === undefined ? undefined : recoveryKeyOf(recovery.session);
  const keys = recoveryKey === undefined ? wakeKeysOf(doc) : [...wakeKeysOf(doc), recoveryKey].sort();
  const at = deps.now().toISOString();
  return store.transaction((): WakeOutcome => {
    const ref = { sessionId: run.coordinator_session, taskId: null };
    const seen = seenKeys(store, run.id);
    const cleared = [...seen].filter((k) => !keys.includes(k));
    if (cleared.length > 0) appendEvent(store, COORDINATOR_WAKE_CLEARED_EVENT, ref, { lane_run: run.id, parent_run_id: run.parent_run_id, keys: cleared }, at);
    // D180: the merges kept for an owner question. One whose lane (or every lane of its wave) reads closed out
    // (`removed`, `abandoned`) is released: the coordinator's closeout already ran. One merely absent from this read is
    // kept (a read can drop an entry for a while, D106). The rest
    // ride along on any wake this pass queues or joins (its session reconciles every lane), and are fired again once
    // the question clears (`mergeDecision`). Never fresh keys of their own: they would wake outside the resumer's claim.
    const heldNow = heldMerges(store, run.id);
    const moot = heldNow.filter((h) => mootHeld(h, doc)).map((h) => h.key);
    if (moot.length > 0) appendEvent(store, COORDINATOR_WAKE_HELD_RELEASED_EVENT, ref, { lane_run: run.id, parent_run_id: run.parent_run_id, keys: moot, why: "closed_out" }, at);
    const pending = heldNow.map((h) => h.key).filter((k) => !moot.includes(k));
    const ever = everWokenKeys(store, run.id);
    let fresh = keys.filter((k) => isFreshKey(k, seen, ever) && !pending.includes(k));
    const retried = merge?.kind === "failed" ? undefined : merge?.retried;
    const queued = queuedLaunchOf(store, run.parent_run_id, run.checkout);
    // `wakeBlock` reads only, and nothing this pass writes before the second site changes what it reads: read it once.
    let blockRead: { readonly why: string | undefined } | undefined;
    const blockNow = (): string | undefined => (blockRead ??= { why: wakeBlock(store, run, doc, deps) }).why;
    // The kernel's own words for each key; a merge that waited for an owner question says so.
    const reasonsOf = (ks: readonly string[], heldKeys: readonly string[]): string[] => ks.map((k) => `${wakeReasonsOf([k], doc)[0] ?? k}${heldKeys.includes(k) ? HELD_REASON : ""}`);
    if (fresh.length === 0 && retried === undefined) {
      // D81: the keys were spent on a coordinator the kernel's own policy refused; a later kernel may wake it once more.
      // D108: never past a pending step-loop hold: a re-arm re-delivers keys already woken for (D101), so it is no news.
      const rearm = queued === undefined && blockNow() === undefined && stepLoopHold(store, run) === undefined ? policyRearm(store, run, doc, keys, deps) : undefined;
      if (rearm === undefined) return { lane_run: run.id, woke: false, why: "nothing_new", keys: [] };
      appendEvent(store, COORDINATOR_WAKE_REARMED_EVENT, ref, { lane_run: run.id, parent_run_id: run.parent_run_id, session: rearm.session, denials: rearm.denials, keys: rearm.keys, kernel_started_at: (deps.kernelStartedAt ?? KERNEL_STARTED_AT).toISOString() }, at);
      fresh = [...rearm.keys];
    }
    if (queued !== undefined) {
      // A resume of this run is already waiting: its session reconciles every lane at start, so it carries these too.
      // D124: through the supervisor, so its reasons reach that launch's note.
      const ride = pending.filter((k) => !fresh.includes(k));
      const all = [...fresh, ...ride];
      requestWake(store, run, { owner: "lane_watch", keys: all, reasons: reasonsOf(all, ride), now: deps.now() });
      return { lane_run: run.id, woke: false, why: `joined_queued: ${queued}`, keys: all };
    }
    const block = blockNow();
    if (block !== undefined) {
      // The block wins. A claim Loomwright handed the kernel for this pass goes unused: say so, so it is not lost.
      if (merge?.kind === "resumed") appendEvent(store, COORDINATOR_WAKE_UNLAUNCHED_EVENT, ref, { lane_run: run.id, parent_run_id: run.parent_run_id, checkout: run.checkout, why: block, lines: merge.lines }, at);
      return { lane_run: run.id, woke: false, why: block, keys: fresh };
    }
    // The merge decision governs only the merge's own keys; the run's other fresh keys (another lane's scope hold,
    // stall or park) take the ordinary wake below in the same pass (review of #415: a fire the kernel retries must not
    // hold them back, nor `scopeHoldNotice`'s notice with them).
    let wakeKeys: readonly string[] = fresh;
    let notWoken: Omit<Extract<WakeOutcome, { woke: false }>, "lane_run"> | undefined;
    // D180: the keys of a fresh merge held for an owner question this pass, with the hold's record.
    let holdNow: { readonly keys: readonly string[]; readonly pr: string; readonly lines: readonly string[] } | undefined;
    if (merge?.kind === "failed") {
      wakeKeys = fresh.filter((k) => !isMergeKey(k));
      notWoken = { woke: false, why: `loomwright_resumer_failed: ${merge.why}`, keys: fresh };
    } else if (merge?.kind === "held") {
      // The holder is the kernel's own unused claim (its launcher was /usr/bin/true, so nothing drives the run): not
      // another resumer. Record nothing for the merge; once Loomwright's claim grace runs out, the next fire reclaims it.
      const own = ownClaim(merge.lines, deps.holderAlive ?? ((pid) => holderAlive(pid, null)));
      // Its lanes' `merged` keys too, when the wave lists them; a wave that lists none credits every lane `merged`
      // key (recording fewer would let a lane key wake a second coordinator beside the resumer that holds the run).
      // Only the wave `fire` named: another wave merged in the same read is fired on its own.
      const ofWave = (k: string): boolean => (merge.lanes.length === 0 ? true : merge.lanes.some((l) => k === `state ${l} merged`));
      const handled = merge.retried ?? fresh.filter((k) => k === merge.wave || (isMergeKey(k) && !k.startsWith("wave ") && ofWave(k)));
      wakeKeys = fresh.filter((k) => !isMergeKey(k));
      if (own !== undefined) {
        notWoken = { woke: false, why: `own_claim_grace: ${own}`, keys: [] };
      } else if (merge.question === true) {
        // D180: an open owner question hands the run to no one, and Loomwright keeps no held `wave_closed`: the kernel
        // keeps the merge (a fire given again is already held) for the wake that carries it, at most once.
        if (merge.retried === undefined) holdNow = { keys: handled, pr: merge.pr, lines: merge.lines };
        notWoken = { woke: false, why: `loomwright_resumer_held_question: ${merge.lines[0] ?? "held"}`, keys: [] };
      } else {
        // Loomwright's resumer owns the wave close: its claim's holder (or the live driver) reconciles every lane. The
        // merge keys are recorded as handled, so no later pass wakes a second coordinator for them.
        appendEvent(store, COORDINATOR_WAKE_EVENT, ref, { lane_run: run.id, parent_run_id: run.parent_run_id, checkout: run.checkout, keys: handled, deferred_to: "loomwright_auto_resume", lines: merge.lines }, at);
        notWoken = { woke: false, why: `loomwright_resumer_held: ${merge.lines[0] ?? "held"}`, keys: handled };
      }
    } else if (retried !== undefined) {
      // D180: the resumer resumed the coordinator for a merge the kernel kept: it is this wake's own.
      wakeKeys = [...fresh, ...retried.filter((k) => !fresh.includes(k))];
    }
    const recordHold = (): void => {
      if (holdNow !== undefined) appendEvent(store, COORDINATOR_WAKE_HELD_EVENT, ref, { lane_run: run.id, parent_run_id: run.parent_run_id, checkout: run.checkout, keys: holdNow.keys, pr: holdNow.pr, lines: holdNow.lines }, at);
    };
    if (wakeKeys.length === 0) {
      recordHold();
      return { lane_run: run.id, ...(notWoken ?? { woke: false, why: "nothing_new", keys: [] }) };
    }
    // D180: a coordinator woken anyway reconciles every lane, so the merges kept for an owner question ride along.
    const waited = [...pending, ...(holdNow?.keys ?? [])];
    const ride = waited.filter((k) => !wakeKeys.includes(k));
    const all = [...wakeKeys, ...ride];
    // D118: the wake carries its reason, the kernel's own words for each key (the woken session reads them too).
    // D124: the lane watch is the one owner of a lane or wave event; the supervisor queues it.
    // D123: a wake that includes a dead coordinator's key names that session, so the launch can say how it died.
    const recovering = recovery !== undefined && recoveryKey !== undefined && all.includes(recoveryKey);
    const w = requestWake(store, run, { owner: "lane_watch", keys: all, reasons: reasonsOf(all, waited), now: deps.now(), ...(merge?.kind === "resumed" ? { extra: { via: "loomwright_auto_resume", lines: merge.lines } } : {}), ...(recovering ? { opts: { wakeRecovery: recovery.session } } : {}) });
    // A wake refused (D162's limit, no kernel launch) recorded no key: a merge held this pass is still kept.
    if (!w.woke && w.why !== "joined") recordHold();
    if (!w.woke) return { lane_run: run.id, woke: false, why: w.why === "joined" ? `joined_queued: ${w.queue_id}` : w.why, keys: all };
    return { lane_run: run.id, woke: true, queue_id: w.queue_id, keys: all };
  });
}

/**
 * Queue one resume of `run`'s coordinator carrying `keys` (the launch an owner's Resume makes, with `coordinator_wake`
 * set) and record its `coordinator_wake` event with `extra`; answers the queue id, or `undefined` when the coordinator
 * has no kernel launch to copy (nothing queued). With `opts.wakeStep` (D114: a kernel run step's end), the resume names
 * that step as `wake_step`; with `opts.wakeRecovery` (D123: a coordinator killed mid-turn) the dead session as
 * `wake_recovery`, and with `opts.wakeContinue` (the owner's Continue) its `lane_continue_requested` event. Writes only; every gate is the caller's, and the launch checks the run
 * again before it starts (`staleCoordinatorWake`, single drain, admission). Call it inside a transaction.
 */
export function queueCoordinatorWake(
  store: Store,
  run: LaneRunRow,
  keys: readonly string[],
  now: Date,
  extra: Readonly<Record<string, unknown>> = {},
  opts: { readonly wakeStep?: string; readonly wakeRecovery?: number; readonly wakeContinue?: number } = {},
): number | undefined {
  const launch = runLaunchOf(store, run.coordinator_session);
  if (launch === undefined) return undefined;
  // D114: a step end's wake names the step (never its words); the launch re-reads its end from the ledger (`stepWakeNote`).
  // D123: likewise a recovery wake names the dead session, and the owner's Continue its recorded event.
  const resume: Record<string, unknown> = {
    ...resumeRunOf(launch, run.parent_run_id),
    coordinator_wake: run.id,
    ...(opts.wakeStep === undefined ? {} : { wake_step: opts.wakeStep }),
    ...(opts.wakeRecovery === undefined ? {} : { wake_recovery: opts.wakeRecovery }),
    ...(opts.wakeContinue === undefined ? {} : { wake_continue: opts.wakeContinue }),
  };
  const n = (store.prepare<[string, number], number>("SELECT COUNT(*) FROM events WHERE kind = ? AND json_extract(payload_json, '$.lane_run') = ?").pluck().get(COORDINATOR_WAKE_EVENT, run.id) ?? 0) + 1;
  const q = enqueueEvent(store, { kind: "message", payload: { agent: launch.agent, [AUTOMATE_RUN_KEY]: resume }, sourceRef: `${COORDINATOR_WAKE_REF}:${run.id}:${n}` }, now);
  appendEvent(store, COORDINATOR_WAKE_EVENT, { sessionId: run.coordinator_session, taskId: null }, { lane_run: run.id, parent_run_id: run.parent_run_id, checkout: run.checkout, keys: [...keys], queue_id: q.id, joined: false, ...extra }, now.toISOString());
  return q.id;
}

/** The pid in a `fire` line: `resumed the coordinator (pid <n>)` or `held — claimed by pid <n>`. */
function claimPidOf(lines: readonly string[], re: RegExp): string | undefined {
  for (const l of lines) {
    const m = re.exec(l);
    if (m?.[1] !== undefined) return m[1];
  }
  return undefined;
}

/**
 * When a held `fire` names, as the claim's holder, a pid that no longer runs, answers that held line; else `undefined`.
 * Loomwright keeps a claim live for its grace window after handing it to a launcher (`_ar_claim_live`), so a holder that
 * has exited is a host launcher's handover: the kernel's own `/usr/bin/true`, whose coordinator the kernel then did not
 * start (a block landed during the fire, `COORDINATOR_WAKE_UNLAUNCHED_EVENT`; or the kernel died before recording the
 * answer, invariant 2). Nothing drives the run, so nothing is recorded; past the grace the next fire reclaims the claim.
 * A resumer's own `claude -p` runs while it drives the run, so its claim reads live and is another's (reviews of #415).
 * Liveness is `kill -0` only: a pid reused within the grace would read live, and record the merge as handled.
 */
function ownClaim(lines: readonly string[], alive: (pid: number) => boolean): string | undefined {
  const held = claimPidOf(lines, /claimed by pid (\d+)/);
  if (held === undefined || alive(Number(held))) return undefined;
  return lines.find((l) => l.includes(`claimed by pid ${held}`)) ?? "held";
}

/**
 * The `held — <reason>` answers of `automate-auto-resume.sh fire --trigger wave_closed` (Loomwright 18.13.1 and 18.14.0,
 * `docs/evidence/auto-resume-wave-closed-fire-probe-2026-12-10.md`: probed where a scratch run could reach them, the rest
 * read from the script's source and listed there) that mean the run is in other hands: another
 * resumer's claim, another live driver, or a rule the owner set (`pause_after_wave`, `auto_resume: off`, a token ceiling,
 * an open owner question). Only these record the merge as handled, except the open owner question (D180): it hands the
 * run to no one, so `isQuestionHold` keeps the merge for a later wake (`./held-merge.ts`). Every other answer, an unknown
 * one included (a later Loomwright's rewording), is retried: the kernel fails toward the wake, never toward silence.
 */
const DEFERRING_HOLDS: readonly string[] = Object.freeze([
  "claimed by pid ", // D181: not when the claim names a lane-only trigger (`isLaneOnlyClaim`, checked first)
  "another resumer is reclaiming the claim",
  "claim taken by another resumer",
  "another driver is live",
  "pause_after_wave is on",
  "the owner stopped auto-resume",
  "the token ceiling was hit",
  "the run token ceiling was hit",
  "a question to the owner is open",
]);
const RESUMED = /^auto-resume: wave_closed — resumed the coordinator \(pid \d+\)/;
const HELD = "auto-resume: held — ";

/** Reads `fire`'s lines: resumed, a deferring hold, or `undefined` (retry). Exported for the tests. */
export function fireAnswer(lines: readonly string[]): "resumed" | "held" | undefined {
  if (lines.some((l) => RESUMED.test(l))) return "resumed";
  // D181: a claim for a trigger that never starts a coordinator hands the merge to no one: retried.
  if (isLaneOnlyClaim(lines)) return undefined;
  const held = lines.find((l) => l.startsWith(HELD));
  if (held !== undefined && DEFERRING_HOLDS.some((h) => held.slice(HELD.length).startsWith(h))) return "held";
  return undefined;
}

/** When each store's merged waves last got an answer the kernel retries (`<lane_run> <pr>` to when, and that answer); memory only. */
const retryAfter = new WeakMap<Store, Map<string, { readonly until: number; readonly why: string }>>();

/**
 * Bug 6: a merged wave is Loomwright's `wave_closed` trigger, which its own wave watcher (armed by `wave-build`) also
 * fires. Two resumers must never both start a coordinator, and Loomwright's resumers share one O_EXCL resume claim
 * (`automate-auto-resume.sh` "TWO RESUMERS NEVER BOTH DRIVE A RUN"), so the kernel fires the trigger through the script,
 * under that claim, with the host launcher seam: `fire <run file> --trigger wave_closed --pr <wave>`. The script decides
 * (merged? another driver live per `run-lock.sh probe`? the claim held? `pause_after_wave`? an owner question open?);
 * the kernel starts its coordinator only when the script says it resumed one. The claim, handed to the launcher with
 * Loomwright's grace window, then stops the watcher's own fire until the kernel's session holds the run lock.
 *
 * Its `decision` is `undefined` (the kernel wakes as before) when no fresh `wave … merged` key, a resume already queued,
 * a kernel block (checked first: the kill switch, Manual mode, the owner's Stop never reach the script), no env, or an
 * install older than the resumer. D182: when a merge is kept (D180), `heldWhy` says why this pass did not deliver it,
 * for `recordHeldBlock`. Never throws.
 */
async function mergeDecision(store: Store, r: LaneRunRow, doc: WakeDoc, install: string, deps: CoordinatorWakeDeps, run: ScriptRun): Promise<MergeCall> {
  const seen = seenKeys(store, r.id);
  const ever = everWokenKeys(store, r.id);
  // D180: a merge held for an open question is fired again only once no question reads open, and never as a fresh one.
  const held = heldMerges(store, r.id).filter((h) => !mootHeld(h, doc));
  const fresh = mergeTargetOf(doc, seen, ever, new Set(held.map((h) => h.key)));
  const target = fresh ?? heldTargetOf(held, doc);
  // D182: why a kept merge is not delivered this pass, in the kernel's own words. `recordHeldBlock` records it, once,
  // only when a merge is still kept after the pass (a fresh merge this fire held for a question included).
  if (target === undefined) return { decision: undefined, heldWhy: questionOpen(doc) ? "a question to the owner reads open in lane-status" : "Loomwright's lane-status names no PR for the kept merge" };
  const m = await mergeDecisionFor(store, r, doc, install, deps, run, target);
  // Another merge is fired first; a kept one follows on a later pass. When that fresh fire delivered nothing (held for a
  // question, a retry, a kernel block), its own reason is why the kept one waits too, so it is kept. Only a fire that
  // resumed the coordinator, or one with no reason, falls back to naming the fresh key (its own text is about that key).
  if (fresh === undefined || held.length === 0) return m;
  const firedFirst = `another merge is fired first (${fresh.key})`;
  return { decision: m.decision, heldWhy: m.decision?.kind === "resumed" ? firedFirst : (m.heldWhy ?? firedFirst) };
}

/** What a merge fire did for one pass (D182: `heldWhy` says why a kept merge was not delivered, when one was kept). */
interface MergeCall {
  readonly decision: MergeDecision | undefined;
  readonly heldWhy?: string;
}

/** The fire for `target`; `heldWhy` names why it delivered nothing (read only when a kept merge exists). Never throws. */
async function mergeDecisionFor(store: Store, r: LaneRunRow, doc: WakeDoc, install: string, deps: CoordinatorWakeDeps, run: ScriptRun, target: MergeTarget): Promise<MergeCall> {
  if (deps.envOf === undefined) return { decision: undefined, heldWhy: "this kernel runs no Loomwright resumer (no lane command env)" };
  const queued = queuedLaunchOf(store, r.parent_run_id, r.checkout);
  // A queued resume carries a kept merge itself (`applyWake` joins it): nothing to say.
  if (queued !== undefined) return { decision: undefined };
  const block = wakeBlock(store, r, doc, deps);
  if (block !== undefined) return { decision: undefined, heldWhy: `the coordinator may not be woken now: ${block}` };
  const script = autoResumeScriptOf(install);
  if (!existsSync(script)) return { decision: undefined, heldWhy: "the coordinator's Loomwright install has no automate-auto-resume.sh" };
  const ledger = retryAfter.get(store) ?? new Map<string, { readonly until: number; readonly why: string }>();
  retryAfter.set(store, ledger);
  const slot = `${r.id} ${target.pr}`;
  const nowMs = deps.now().getTime();
  const wait = ledger.get(slot);
  if (wait !== undefined && nowMs < wait.until) {
    const why = `the last fire for ${target.pr} (${wait.why}) is retried after ${new Date(wait.until).toISOString()}`;
    // A held merge's keys are not in this read's fresh keys, so there is nothing for a failure to hold back.
    if (target.retried !== undefined) return { decision: undefined, heldWhy: why };
    return { decision: { kind: "failed", why: `retry_wait: ${why}` }, heldWhy: why };
  }
  const retry = (why: string, afterMs = FIRE_RETRY_MS): MergeCall => {
    ledger.set(slot, { until: nowMs + afterMs, why });
    return { decision: { kind: "failed", why }, heldWhy: `the fire for ${target.pr} answered ${why}` };
  };
  let env: NodeJS.ProcessEnv;
  try {
    env = { ...deps.envOf(r.coordinator_session), LOOMWRIGHT_AUTO_RESUME_LAUNCHER: HOST_LAUNCHER };
  } catch (err) {
    return retry(`no lane command env: ${firstLine(err instanceof Error ? err.message : String(err))}`);
  }
  const res = await run(script, ["fire", parentRunFileOf(r.parent_run_id), "--trigger", "wave_closed", "--pr", target.pr], { cwd: r.checkout, env, timeoutMs: FIRE_TIMEOUT_MS });
  const lines = autoResumeLines(res.stdout);
  if (res.code !== 0 || lines.length === 0) return retry(firstLine(res.stderr) || firstLine(res.stdout) || `exit ${String(res.code)}`);
  const answer = fireAnswer(lines);
  // D182: a lane-only claim (D181) writes nothing, so it is retried on the next pass, never FIRE_RETRY_MS later.
  if (answer === undefined && isLaneOnlyClaim(lines)) return retry(lines.find((l) => isLaneOnlyClaim([l])) ?? "a lane-only claim", CLAIM_RETRY_MS);
  // Not merged per the script's own PR read, lane status unreadable, an unknown line: retried, nothing recorded.
  if (answer === undefined) return retry(lines[0] ?? "no answer");
  const retried = target.retried === undefined ? {} : { retried: target.retried };
  if (answer === "held" && isQuestionHold(lines)) {
    // D180: kept, and fired again once the question clears; no sooner than FIRE_RETRY_MS (each held fire writes Progress).
    ledger.set(slot, { until: nowMs + FIRE_RETRY_MS, why: lines[0] ?? "a question to the owner is open" });
    return { decision: { kind: "held", wave: target.key, lanes: target.lanes, lines, pr: target.pr, question: true, ...retried }, heldWhy: `the fire for ${target.pr} answered ${lines[0] ?? "held"}` };
  }
  ledger.delete(slot);
  if (answer === "resumed") return { decision: { kind: "resumed", lines, ...retried }, heldWhy: `the fire for ${target.pr} resumed the coordinator, and no wake took the merge` };
  return { decision: { kind: "held", wave: target.key, lanes: target.lanes, lines, pr: target.pr, ...retried }, heldWhy: `the fire for ${target.pr} answered ${lines[0] ?? "held"}` };
}

/**
 * D182: record why `run`'s kept merges were not delivered this pass, once per change of reason or of the kept keys: a
 * `coordinator_wake_held_blocked` event. Nothing when no merge is kept after the pass (it was delivered, released or
 * handed over). Call it after `applyWake`. Writes one event at most.
 */
export function recordHeldBlock(store: Store, run: LaneRunRow, doc: WakeDoc, why: string | undefined, now: Date): boolean {
  const keys = heldMerges(store, run.id)
    .filter((h) => !mootHeld(h, doc))
    .map((h) => h.key);
  if (keys.length === 0) return false;
  const reason = heldBlockWhy(why ?? "no fire was due this pass");
  const last = lastHeldBlock(store, run.id);
  if (last !== undefined && last.why === reason && last.keys.length === keys.length && last.keys.every((k, i) => k === keys[i])) return false;
  appendEvent(store, COORDINATOR_WAKE_HELD_BLOCKED_EVENT, { sessionId: run.coordinator_session, taskId: null }, { lane_run: run.id, parent_run_id: run.parent_run_id, keys, why: reason }, now.toISOString());
  return true;
}

/**
 * D180: the held merge to fire again, once `doc` reads no owner question open: the oldest held key whose PR is known,
 * with every held key fired with the same PR (a wave and its lanes). Pure.
 */
function heldTargetOf(held: readonly HeldMerge[], doc: WakeDoc): MergeTarget | undefined {
  if (held.length === 0 || questionOpen(doc)) return undefined;
  for (const h of held) {
    const pr = heldPrOf(h, doc);
    if (pr === null) continue;
    return { pr, key: h.key, lanes: [], retried: held.filter((x) => (heldPrOf(x, doc) ?? "") === pr).map((x) => x.key) };
  }
  return undefined;
}

/** What one merge fire names: the PR, the merge key, the wave's lanes, and (D180) the held keys it fires again. */
interface MergeTarget {
  readonly pr: string;
  readonly key: string;
  readonly lanes: readonly string[];
  readonly retried?: readonly string[];
}

/**
 * What a merge fire names: a merged wave not yet handled (D69), else, in per-PR mode (D118), a merged lane not yet
 * handled whose PR Loomwright names. A per-PR lane's merge is the same `wave_closed` trigger its own merge watcher fires
 * (`automate-merge-watch.sh` "AUTO-RESUME (single-lane and per-PR mode only)"), so it goes under the same claim. A wave
 * run's lane reading `merged` belongs to its wave, and a lane with no named PR keeps D63's direct wake. Pure.
 */
function mergeTargetOf(doc: WakeDoc, seen: ReadonlySet<string>, ever: ReadonlySet<string>, held: ReadonlySet<string>): MergeTarget | undefined {
  const fresh = (k: string): boolean => isFreshKey(k, seen, ever) && !held.has(k);
  const wave = doc.waves.find((w) => w.state === "merged" && fresh(`wave ${w.pr} merged`));
  if (wave !== undefined) return { pr: wave.pr, key: `wave ${wave.pr} merged`, lanes: wave.lanes };
  if (!isPerPrDoc(doc)) return undefined;
  const lane = doc.lanes.find((l) => l.state === "merged" && l.pr !== null && l.pr !== undefined && fresh(`state ${l.lane} merged`));
  return lane?.pr == null ? undefined : { pr: lane.pr, key: `state ${lane.lane} merged`, lanes: [lane.lane] };
}

/** Act on the run cards the owner has decided. Judges no elapsed time. Never throws. */
export function settleRunCards(store: Store, now: Date): void {
  try {
    // D87: a watchdog card the owner decided queues its wake (or leaves the lane) before this pass reads the waits.
    settleWatchdogCards(store, now);
  } catch {
    // Tried again on a later pass.
  }
  try {
    // D91: likewise a stall card the owner decided.
    settleStallCards(store, now);
  } catch {
    // Tried again on a later pass.
  }
}

/** `doc` with each lane that waits for the owner's answer to a setup change reading so (D304). Reads only. */
function withSetupStops(store: Store, run: LaneRunRow, doc: WakeDoc | undefined, now: Date): WakeDoc | undefined {
  if (doc === undefined || doc.lanes.every((l) => LANE_WORKING_STATES.includes(l.state) || LANE_QUIET_STATES.includes(l.state))) return doc;
  const read = readActiveRunState(store, run.checkout);
  const lanes = read.ok ? (read.runs.find((f) => f.run_id === run.parent_run_id)?.lane_runs ?? []) : [];
  if (!lanes.some((l) => l.setup_stop !== undefined)) return doc;
  const waits = (l: WakeDocLane): boolean => setupStopHeld(store, run.parent_run_id, l.lane, lanes.find((f) => f.lane === l.lane)?.setup_stop, now);
  return { ...doc, lanes: doc.lanes.map((l) => (!LANE_WORKING_STATES.includes(l.state) && !LANE_QUIET_STATES.includes(l.state) && waits(l) ? { ...l, state: LANE_SETUP_STOPPED_STATE } : l)) };
}

/** One pass: read every open linked run's `lane-status --json` and wake its coordinator where an event needs it. Never throws. */
export async function wakeCoordinators(store: Store, deps: CoordinatorWakeDeps): Promise<WakeOutcome[]> {
  const run = deps.run ?? runScript;
  const out: WakeOutcome[] = [];
  settleRunCards(store, deps.now());
  try {
    // D103: each pending kernel card of a run re-checked against its own premise (a wake queued since makes a watchdog
    // or stall card moot).
    recheckRunCards(store, deps.now());
  } catch {
    // Tried again on a later pass.
  }
  for (const r of openLaneRuns(store)) {
    try {
      const install = deps.installOf(r.coordinator_session);
      if (install === undefined) continue;
      const res = await run(laneScriptOf(install), ["lane-status", parentRunFileOf(r.parent_run_id), "--json"], { cwd: r.checkout, timeoutMs: 30_000 });
      const doc = withSetupStops(store, r, parseWakeDoc(res.stdout), deps.now());
      // Unreadable: no key is added or dropped; read again on a later pass (fail safe, as Loomwright's own observation).
      if (doc === undefined) {
        out.push({ lane_run: r.id, woke: false, why: `lane_status_unreadable: ${firstLine(res.stdout) || firstLine(res.stderr) || `exit ${String(res.code)}`}`, keys: [] });
        continue;
      }
      try {
        // D101: the same read, recorded when the run's lane or wave states changed (a step loop's progress signal).
        recordLaneStates(store, r, doc, deps.now());
      } catch {
        // Recorded on a later pass.
      }
      try {
        const merge = await mergeDecision(store, r, doc, install, deps, run);
        out.push(applyWake(store, r, doc, deps, merge.decision));
        // D182: a merge the kernel keeps never waits in silence: why it was not delivered, once per change.
        try {
          recordHeldBlock(store, r, doc, merge.heldWhy, deps.now());
        } catch {
          // Recorded on a later pass.
        }
        try {
          // D209: a lane stuck since before a Loomwright update gets one wake for it. Before the watchdog, which yields to it.
          watchUpdateWake(store, r, doc, deps);
        } catch {
          // Tried again on a later pass.
        }
        // D87: the same read, for the watchdog: a wait nothing acts on gets a wake or a card within the owner's period.
        watchLanes(store, r, doc, deps);
      } finally {
        // D91: the same read, for the run as a whole: a run with nothing working, coming or pending reaches the owner.
        // After the wake and the watchdog (a wake they queued is something coming), and whatever either of them threw.
        try {
          watchRunStall(store, r, doc, deps);
        } catch {
          // Tried again on a later pass.
        }
      }
      try {
        // D159: the same read, for a per-PR run's free lane: a coordinator that ended with an item able to start is
        // woken once for that set of items. After the lane watch's wake (a wake it queued joins this one).
        await watchRunRefill(store, r, doc, install, deps, run);
      } catch {
        // Tried again on a later pass.
      }
    } catch {
      // A run that can't be read or recorded now is tried again on a later pass; it never fails the due work.
    }
  }
  return out;
}

/** A lane-status read as the record D101 compares: run status, each lane's state and each wave's, in a stable order. */
function laneStatesOf(doc: WakeDoc): { readonly run_status: string | null; readonly lanes: Record<string, string>; readonly waves: Record<string, string | null> } {
  const lanes: Record<string, string> = {};
  for (const l of [...doc.lanes].sort((a, b) => a.lane.localeCompare(b.lane))) lanes[l.lane] = l.state;
  const waves: Record<string, string | null> = {};
  for (const w of [...doc.waves].sort((a, b) => a.pr.localeCompare(b.pr))) waves[w.pr] = w.state;
  return { run_status: doc.run_status, lanes, waves };
}

/**
 * D101: record `run`'s lane and wave states from this pass's read when they differ from the last record (or none was
 * made yet). Answers whether it recorded. Exported for the tests; `wakeCoordinators` is the caller.
 */
export function recordLaneStates(store: Store, run: LaneRunRow, doc: WakeDoc, now: Date): boolean {
  const states = laneStatesOf(doc);
  const last = store
    .prepare<[string, number], string>("SELECT payload_json FROM events WHERE kind = ? AND json_valid(payload_json) AND json_extract(payload_json, '$.lane_run') = ? ORDER BY id DESC LIMIT 1")
    .pluck()
    .get(LANE_STATES_EVENT, run.id);
  if (last !== undefined) {
    const p = JSON.parse(last) as { run_status?: unknown; lanes?: unknown; waves?: unknown };
    if (JSON.stringify({ run_status: p.run_status ?? null, lanes: p.lanes, waves: p.waves }) === JSON.stringify(states)) return false;
  }
  appendEvent(store, LANE_STATES_EVENT, { sessionId: null, taskId: null }, { lane_run: run.id, parent_run_id: run.parent_run_id, ...states }, now.toISOString());
  return true;
}

/** One pass at a time per store, at most every `LANE_WATCH_MS`. */
const wakePass = new WeakMap<Store, { last: number; running: boolean }>();

/** D95: the next `coordinatorWakeDue` runs a pass at once (a system wake: every live run is read again now). */
export function forceCoordinatorWakePass(store: Store): void {
  const state = wakePass.get(store);
  if (state !== undefined) state.last = Number.NEGATIVE_INFINITY;
}

/** The due-work entry: start `wakeCoordinators` off the tick (never awaited), throttled and one pass at a time. */
export function coordinatorWakeDue(store: Store, deps: CoordinatorWakeDeps): void {
  const nowMs = deps.now().getTime();
  const state = wakePass.get(store) ?? { last: Number.NEGATIVE_INFINITY, running: false };
  if (state.running || nowMs - state.last < LANE_WATCH_MS) return;
  state.last = nowMs;
  state.running = true;
  wakePass.set(store, state);
  void wakeCoordinators(store, deps)
    .catch(() => [])
    .finally(() => {
      state.running = false;
    });
}
