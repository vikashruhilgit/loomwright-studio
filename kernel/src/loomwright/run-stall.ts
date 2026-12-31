// D91: the run stall net, D87's watchdog widened from a lane's wait to the whole run.
//
// D87 watches each lane that waits for its coordinator. It never sees a run whose lanes all sit in a state the coordinator
// drives (`awaiting_merge`, `awaiting_go`: D63's quiet set) while the coordinator itself has stopped. Seen live, run
// automate-2026-12-09-005520, 2026-12-14 about 02:20Z: `wave-build` stopped on a merge conflict, the coordinator ended
// its turn asking the owner to "settle the clash" in plain text (its last words sit in Loomwright's resumer log,
// `<run>.auto-resume.log`, beside `auto-resume: held — nothing to resume (answer)`), the Manager escalated it with no card,
// every lane read `awaiting_merge`, no kernel session ran and no card was pending. The run sat silent for about an hour.
//
// So, once per coordinator-wake pass (`./coordinator-wake.ts`, the same `lane-status --json` read, no Loomwright call of
// its own), each linked run is checked for a stall (`stallBlock`), with no knowledge of waves, conflicts or any one
// stop (invariant 1). A run is stalled when every one of these holds:
// - its run file (Loomwright's contract, read by `../automate/run-state.ts`) is not finished: `running` or `paused`, and
//   not retired;
// - no lane is working: none in a working state (`LANE_WORKING_STATES`), none with a live process (`lanesInFlight`), and
//   no lane wait D87 owns (`waitKeysOf`: those get D87's wake or card, never a second one from here);
// - nothing is starting or running for it: no live run lock holder (a coordinator Loomwright's own resumer started
//   holds it), no live kernel session in the checkout or of its coordinator, no launch of the run queued, and no session
//   or queued wake of the project's Manager FOR THIS PROJECT (one crew member may be the Manager of many projects, so
//   its work elsewhere never masks a stall here);
// - no card is pending for it (the run's lanes, its coordinator's sessions, or the run named), this net's own card aside;
// - and the owner did not stop it: not the kill switch, not the owner's Stop or Kill of its coordinator, not the owner's
//   stop of its lanes, and not the update hold's stop. That hold ("Update when ready") is PR #472, open when this landed:
//   it ends a session it stops with reason `update_hold` and skips this whole pass while it stands. Nothing on main
//   writes `update_hold` yet, so the reason is listed ahead of it, and is a no-op until #472 merges.
// A stall is a ledger entry (`run_stall_started` / `run_stall_ended`, the append-only log, so a restart keeps it). Once a
// stall has lasted the owner's watchdog period (D87's setting, `config/lane-watchdog.json`: the same period, and `off`
// turns this off too), the owner gets ONE kernel-held card (`RUN_STALL_CARD_SOURCE`) and a notification: the run, how
// long it has been still, its lanes, and the coordinator's newest message (`lastCoordinatorMessage`: the kernel's own run
// session's last words or the last result Loomwright's resumer logged, whichever is newer), shown as data. A yes queues
// one resume of the coordinator (the launch checks the run again); a no leaves the run, and nothing more is asked for that
// stall. The card goes when the stall ends, or (D103, `../sessions/kernel-cards.ts`) once a coordinator wake of the run is
// queued or a run session of it starts. Lifecycle stays the kernel's (invariant 2); the Manager is not asked, since a
// stalled run is one no one else acted on.

import { openRunFile } from "../fence/read-plain.js";
import { ownerMessage } from "../automate/owner-words.js";
import { closeSync, fstatSync, readSync } from "node:fs";
import { join, resolve } from "node:path";
import { isKillSwitchEngaged } from "../api/kill-switch.js";
import { RUN_STALL_CARD_SOURCE, requestApproval } from "../approvals/store.js";
import { CLAIMED_ELSEWHERE } from "../automate/held-elsewhere.js";
import { readActiveRunState } from "../automate/retired-runs.js";
import { liveRunSessions } from "../automate/run-queue.js";
import { AUTOMATE_RUN_KEY, lastSessionMessage, latestRunSessionOf } from "../automate/run-sessions.js";
import { MANAGER_RUN_REF } from "../automate/stale-run-wake.js";
import { isRunId, lanesInFlight } from "../automate/run-state.js";
import { appendEvent } from "../loop/internal.js";
import { recordNotification } from "../notifications/record.js";
import { resolvedPath } from "../protected-paths.js";
import { RUN_LOGIN_BLOCK, runLoginHold } from "../sessions/run-login.js";
import { STEP_LOOP_BLOCK, stepLoopHold } from "../sessions/step-loop.js";
import { hasEnded } from "../sessions/types.js";
import { WAKE_CAME_OUTCOME, withdrawKernelCard } from "../sessions/kernel-cards.js";
import { asleepMsBetween } from "../loop/system-wake.js";
import type { Store } from "../store/store.js";
import { setupStopHeld } from "./setup-card.js";
import { LANE_SETUP_STOPPED_STATE, LANE_WORKING_STATES, endReason, queuedLaunchOf } from "./coordinator-wake.js";
import { LANE_OWNER_STOPPED_STATE } from "./lane-owner-stop.js";
import { requestWake } from "./wake-supervisor.js";
import type { CoordinatorWakeDeps, WakeDoc } from "./coordinator-wake.js";
import { readLaneWatchdog, waitKeysOf } from "./lane-watchdog.js";
import { LANE_AUTH_EVENT, LANE_STOP_EVENT, openLaneRuns } from "./lane-watch.js";
import { openRunStepsOf } from "../sessions/run-steps.js";
import type { LaneRunRow } from "./lane-watch.js";

export { RUN_STALL_CARD_SOURCE };

/** The events: a stall starts or ends, the net asks the owner, a stall card's decision is acted on. */
export const RUN_STALL_STARTED_EVENT = "run_stall_started";
export const RUN_STALL_ENDED_EVENT = "run_stall_ended";
export const RUN_STALL_EVENT = "run_stall";
export const RUN_STALL_SETTLED_EVENT = "run_stall_settled";
/** The notification source of a stall card. */
export const RUN_STALL_SOURCE = "kernel:run-stall";
/** How much of the end of Loomwright's resumer log is read for the coordinator's last result. */
export const RESUMER_LOG_TAIL_BYTES = 512 * 1024;
/** The card's display bound (`MAX_APPROVAL_DISPLAY`) and the most of the coordinator's message the payload keeps. */
const MAX_DISPLAY = 4_000;
const MAX_MESSAGE = 4_000;
/** Session end reasons that are the owner's stop (or the update hold's, PR #472, not yet on main): never a stall. */
const STOPPED_REASONS: readonly string[] = Object.freeze(["owner_stop", "owner_kill", "update_hold"]);
/** The `source_ref` prefix of every Manager wake (`../automate/run-events.ts`). */
const MANAGER_WAKE_PREFIX = "lw-manager";
/** How many of a Manager's newest wakes are read for a live or queued one (a live session's wake is among its newest). */
const MANAGER_WAKES_READ = 200;

/** The newest thing the run's coordinator said: where it came from, the text (model text: data), and when. */
export interface CoordinatorMessage {
  readonly from: "kernel_session" | "loomwright_resumer";
  readonly text: string;
  readonly at: string | null;
  readonly session?: number;
}

/** Model text as data: control characters gone (lines and tabs kept), trimmed, cut to `max` with an ellipsis. Pure. */
function cleaned(text: string, max: number): string {
  const t = text.replace(/\r\n?/g, "\n").replace(/[\u0000-\u0008\u000b-\u001f\u007f]+/g, "").trim();
  return t.length <= max ? t : `${t.slice(0, max - 1)}…`;
}

/** The last `bytes` of `path` as UTF-8 (a first, partial line dropped), or `undefined` when it can't be read. Never throws. */
function tailOf(path: string, bytes: number): string | undefined {
  let fd: number;
  try {
    fd = openRunFile(path);
  } catch {
    return undefined;
  }
  try {
    const size = fstatSync(fd).size;
    const start = Math.max(0, size - bytes);
    const buffer = Buffer.alloc(size - start);
    let total = 0;
    while (total < buffer.length) {
      const n = readSync(fd, buffer, total, buffer.length - total, start + total);
      if (n === 0) break;
      total += n;
    }
    const text = buffer.subarray(0, total).toString("utf8");
    return start === 0 ? text : text.slice(text.indexOf("\n") + 1);
  } catch {
    return undefined;
  } finally {
    try {
      closeSync(fd);
    } catch {
      // The read already has its answer.
    }
  }
}

/**
 * The last result a coordinator that Loomwright's resumer started wrote to the run's resumer log, or `undefined`.
 * Loomwright declares the file (`capabilities.json`: `automate-auto-resume.sh` appends `>>` "the coordinator log
 * `<run_id>.auto-resume.log`"); what it holds is the coordinator's own `claude -p --output-format stream-json` output,
 * whose `{"type":"result","result":…}` line is the CLI's documented last message. Every other line is skipped.
 */
export function resumerLogMessage(checkout: string, runId: string): CoordinatorMessage | undefined {
  if (!isRunId(runId)) return undefined;
  const text = tailOf(join(checkout, ".supervisor", "automate", `${runId}.auto-resume.log`), RESUMER_LOG_TAIL_BYTES);
  if (text === undefined) return undefined;
  const lines = text.split("\n");
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const line = (lines[i] as string).trim();
    if (!line.startsWith("{")) continue;
    let doc: unknown;
    try {
      doc = JSON.parse(line);
    } catch {
      continue;
    }
    if (typeof doc !== "object" || doc === null) continue;
    const d = doc as { type?: unknown; result?: unknown; written_at?: unknown };
    if (d.type !== "result" || typeof d.result !== "string" || d.result.trim() === "") continue;
    const at = typeof d.written_at === "string" && !Number.isNaN(Date.parse(d.written_at)) ? d.written_at : null;
    return { from: "loomwright_resumer", text: cleaned(d.result, MAX_MESSAGE), at };
  }
  return undefined;
}

/**
 * The coordinator's newest message: the run's newest kernel run session's last words (or its linked coordinator's) and
 * the resumer log's last result, whichever is newer; a log line with no time loses to a session that has one. Reads only.
 */
export function lastCoordinatorMessage(store: Store, run: LaneRunRow): CoordinatorMessage | undefined {
  const id = latestRunSessionOf(store, run.checkout, run.parent_run_id) ?? run.coordinator_session;
  const said = lastSessionMessage(store, id);
  const ended = store.prepare<[number], string | null>("SELECT ended_at FROM sessions WHERE id = ?").pluck().get(id) ?? null;
  const kernel: CoordinatorMessage | undefined = said === null || said.trim() === "" ? undefined : { from: "kernel_session", text: cleaned(said, MAX_MESSAGE), at: ended, session: id };
  const logged = resumerLogMessage(run.checkout, run.parent_run_id);
  if (kernel === undefined || logged === undefined) return kernel ?? logged;
  if (logged.at === null) return kernel;
  if (kernel.at === null) return logged;
  return Date.parse(logged.at) > Date.parse(kernel.at) ? logged : kernel;
}

/** The run's kernel sessions whose cards and stops count: its linked coordinator and its newest run session. */
function runSessionsOf(store: Store, run: LaneRunRow): number[] {
  const latest = latestRunSessionOf(store, run.checkout, run.parent_run_id);
  return latest === undefined || latest === run.coordinator_session ? [run.coordinator_session] : [run.coordinator_session, latest];
}

/** The pending card that puts the run in front of someone, this net's own aside, or `undefined`. */
function pendingCardOf(store: Store, run: LaneRunRow): number | undefined {
  const sessions = runSessionsOf(store, run);
  return store
    .prepare<(number | string)[], number>(
      `SELECT id FROM approvals WHERE status = 'pending'
         AND NOT (json_valid(payload_json) AND json_extract(payload_json, '$.source') IS ? AND requesting_session IS NULL)
         AND (requesting_session IN (${sessions.map(() => "?").join(", ")})
           OR (json_valid(payload_json) AND (json_extract(payload_json, '$.lane_run') = ? OR json_extract(payload_json, '$.parent_run_id') = ? OR json_extract(payload_json, '$.run_id') = ?)))
       ORDER BY id LIMIT 1`,
    )
    .pluck()
    .get(RUN_STALL_CARD_SOURCE, ...sessions, run.id, run.parent_run_id, run.parent_run_id);
}

/**
 * Whether Manager wake `q` (a `lw-manager*` queue item) is for project `path` (workspace `workspaceId`): a run launch of
 * the checkout (`automate_run.checkout`), a run wake of the workspace (`lw-manager-run:<workspace>:…`), or a wake whose
 * text names the project as every run, stop, card and lane wake does ("… in project <path> …", `../automate/run-events.ts`).
 */
function wakeIsFor(q: { readonly source_ref: string; readonly payload_json: string }, path: string, workspaceId: number): boolean {
  if (q.source_ref.startsWith(`${MANAGER_RUN_REF}:${workspaceId}:`)) return true;
  let p: unknown;
  try {
    p = JSON.parse(q.payload_json);
  } catch {
    return false;
  }
  if (typeof p !== "object" || p === null) return false;
  const run = (p as Record<string, unknown>)[AUTOMATE_RUN_KEY];
  if (typeof run === "object" && run !== null && typeof (run as { checkout?: unknown }).checkout === "string" && resolve((run as { checkout: string }).checkout) === resolve(path)) return true;
  const text = (p as { text?: unknown }).text;
  return typeof text === "string" && text.includes(`in project ${path} `);
}

/**
 * The project's Manager busy on this project: a wake of it for the project still queued, or a session a wake for the
 * project started (`event:<queue id>:start-session`) still live. Its work for another project does not count. Reads only.
 */
function managerBusy(store: Store, checkout: string): string | undefined {
  const want = resolve(checkout);
  const slots = store.prepare<[], { manager: string; path: string; workspace_id: number }>("SELECT c.manager, w.path, c.workspace_id FROM loomwright_project_crew c JOIN saved_workspaces w ON w.id = c.workspace_id").all();
  for (const slot of slots.filter((s) => resolve(s.path) === want)) {
    const wakes = store
      .prepare<[string, string], { id: number; status: string; source_ref: string; payload_json: string; session: number | null }>(
        `SELECT q.id, q.status, q.source_ref, q.payload_json,
                (SELECT CASE WHEN json_valid(w.result_json) THEN json_extract(w.result_json, '$.session_id') END FROM work_steps w WHERE w.key = 'event:' || q.id || ':start-session') AS session
           FROM event_queue q WHERE q.source_ref LIKE ? || '%' AND json_valid(q.payload_json) AND json_extract(q.payload_json, '$.agent') = ?
          ORDER BY q.id DESC LIMIT ${MANAGER_WAKES_READ}`,
      )
      .all(MANAGER_WAKE_PREFIX, slot.manager)
      .filter((q) => wakeIsFor(q, slot.path, slot.workspace_id));
    const queued = wakes.find((q) => q.status === "pending");
    if (queued !== undefined) return `manager_wake_queued: queue ${queued.id}`;
    for (const q of wakes) {
      if (typeof q.session !== "number") continue;
      const status = store.prepare<[number], string>("SELECT status FROM sessions WHERE id = ?").pluck().get(q.session);
      if (status !== undefined && !hasEnded(status)) return `manager_live: session ${q.session}`;
    }
  }
  return undefined;
}

/**
 * Why linked run `run` is not stalled now, or `undefined` when it is: something works, is starting or running, a card is
 * pending, the run is finished, or the owner stopped it. `doc` is the pass's `lane-status --json` read. Reads only.
 */
export function stallBlock(store: Store, run: LaneRunRow, doc: WakeDoc, deps: Pick<CoordinatorWakeDeps, "getSession" | "killSwitchEngaged">, now = new Date()): string | undefined {
  if ((deps.killSwitchEngaged ?? (() => isKillSwitchEngaged(store)))()) return "kill_switch";
  // D102: the run login expired and its card is pending: that card is the owner's notice, and its Retry resumes the run.
  if (runLoginHold(store, run) !== undefined) return RUN_LOGIN_BLOCK;
  // D108: a step-loop card of the run holds it (pending, or the owner's "Leave it"), its chain standing: that card is the
  // owner's one notice, and only the owner's decision resumes the run.
  if (stepLoopHold(store, run) !== undefined) return STEP_LOOP_BLOCK;
  const read = readActiveRunState(store, run.checkout);
  if (!read.ok) return `run_state_unreadable: ${read.reason}`;
  const file = read.runs.find((r) => r.run_id === run.parent_run_id);
  if (file === undefined) return "run_file_gone";
  if (file.status !== "running" && file.status !== "paused") return `run_${file.status}`;
  // D298: every item it has left is being built in another run. It waits for that run, and Resume is the owner's.
  if (file.status === "paused" && file.pause_reason === CLAIMED_ELSEWHERE) return CLAIMED_ELSEWHERE;
  // D304: it, or a lane of it, waits for the owner's answer to a setup change: that card is their one notice.
  if (doc.lanes.some((l) => l.state === LANE_SETUP_STOPPED_STATE) || setupStopHeld(store, file.run_id, null, file.setup_stop, now)) return "setup_change";
  if (read.lock.held) return "run_lock_held";
  const working = doc.lanes.find((l) => LANE_WORKING_STATES.includes(l.state));
  if (working !== undefined) return `lane_working: ${working.lane} ${working.state}`;
  const live = lanesInFlight(file).find((l) => l.state !== "awaiting_input");
  if (live !== undefined) return `lane_in_flight: ${live.lane} ${live.state}`;
  const wait = waitKeysOf(doc)[0];
  if (wait !== undefined) return `lane_wait: ${wait}`;
  // The owner's stop counts while it is the run's latest word: a stop of an earlier coordinator session that a later
  // session already moved past (live, event 117517: session 549's lane stop, a day before the stall) is not one.
  for (const id of runSessionsOf(store, run)) {
    const reason = endReason(store, id);
    if (reason !== null && STOPPED_REASONS.includes(reason)) return `${reason}: session ${id}`;
    const stopped = store.prepare<[string, string, number, number], number>("SELECT 1 FROM events WHERE kind IN (?, ?) AND session_id = ? AND json_extract(payload_json, '$.lane_run') = ? LIMIT 1").pluck().get(LANE_STOP_EVENT, LANE_AUTH_EVENT, id, run.id);
    if (stopped !== undefined) return `lanes_stopped: session ${id}`;
  }
  const coord = deps.getSession(run.coordinator_session);
  if (coord !== undefined && !hasEnded(coord.status)) return `coordinator_live: session ${run.coordinator_session}`;
  const want = resolvedPath(run.checkout);
  const session = liveRunSessions(store).find((s) => s.checkout === want);
  if (session !== undefined) return `run_session_live: session ${session.id}`;
  const queued = queuedLaunchOf(store, run.parent_run_id, run.checkout);
  if (queued !== undefined) return `resume_queued: queue ${queued}`;
  // D95: a kernel run step of the run still runs; its end wakes the coordinator.
  const step = openRunStepsOf(store, run.checkout, run.parent_run_id)[0];
  if (step !== undefined) return `kernel_step_live: step ${step.step}`;
  const manager = managerBusy(store, run.checkout);
  if (manager !== undefined) return manager;
  const card = pendingCardOf(store, run);
  if (card !== undefined) return `card_pending: #${card}`;
  return undefined;
}

/** The open stall of linked run `laneRun` (its start event id and time), the ledger replayed, or `undefined`. */
export function openStall(store: Store, laneRun: number): { readonly id: number; readonly at: string } | undefined {
  const last = store
    .prepare<[string, string, number], { id: number; at: string; kind: string }>(
      "SELECT id, at, kind FROM events WHERE kind IN (?, ?) AND json_valid(payload_json) AND json_extract(payload_json, '$.lane_run') = ? ORDER BY id DESC LIMIT 1",
    )
    .get(RUN_STALL_STARTED_EVENT, RUN_STALL_ENDED_EVENT, laneRun);
  return last?.kind === RUN_STALL_STARTED_EVENT ? { id: last.id, at: last.at } : undefined;
}

/** The cards this net asked for stall `stall`, oldest first, each with its settled outcome (or `null`) and when. */
function cardsOf(store: Store, laneRun: number, stall: number): { readonly id: number; readonly outcome: string | null; readonly at: string }[] {
  return store
    .prepare<[string, string, string, number, number], { id: number; outcome: string | null; at: string }>(
      `SELECT a.id, (SELECT json_extract(e.payload_json, '$.outcome') FROM events e WHERE e.kind = ? AND json_extract(e.payload_json, '$.approval_id') = a.id ORDER BY e.id DESC LIMIT 1) AS outcome,
              COALESCE((SELECT e.at FROM events e WHERE e.kind = ? AND json_extract(e.payload_json, '$.approval_id') = a.id ORDER BY e.id DESC LIMIT 1), a.requested_at) AS at
         FROM approvals a WHERE a.requesting_session IS NULL AND json_valid(a.payload_json) AND json_extract(a.payload_json, '$.source') = ?
          AND json_extract(a.payload_json, '$.lane_run') = ? AND json_extract(a.payload_json, '$.stall') = ? ORDER BY a.id`,
    )
    .all(RUN_STALL_SETTLED_EVENT, RUN_STALL_SETTLED_EVENT, RUN_STALL_CARD_SOURCE, laneRun, stall);
}

/** Withdraw the pending stall cards of linked run `laneRun` (its stall ended): denied by the kernel, settled `withdrawn`. */
function withdrawCards(store: Store, laneRun: number, at: string): void {
  const rows = store
    .prepare<[string, number], { id: number; action: string }>(
      `SELECT id, action FROM approvals WHERE status = 'pending' AND requesting_session IS NULL AND json_valid(payload_json)
         AND json_extract(payload_json, '$.source') = ? AND json_extract(payload_json, '$.lane_run') = ?`,
    )
    .all(RUN_STALL_CARD_SOURCE, laneRun);
  for (const r of rows) withdrawKernelCard(store, { id: r.id, action: r.action, lane_run: laneRun }, RUN_STALL_SETTLED_EVENT, "run_stall_ended", "withdrawn", "run_stall_ended", at);
}

/** The card's display: the facts, then as much of the coordinator's message as fits `MAX_DISPLAY`. Pure. */
function displayOf(run: LaneRunRow, doc: WakeDoc, minutes: number, period: number, message: CoordinatorMessage | undefined): string {
  const lanes = doc.lanes.length === 0 ? "none" : doc.lanes.map((l) => `${l.lane} ${l.state === LANE_OWNER_STOPPED_STATE ? "stopped by you" : l.state}`).join(", ");
  const yours = doc.lanes.filter((l) => l.state === LANE_OWNER_STOPPED_STATE).map((l) => l.lane);
  const head = [
    `Run: ${run.parent_run_id} in ${run.checkout}`,
    `Still for ${minutes} min (the watchdog's period is ${period} min): no lane is working, no coordinator or Manager session is running or queued, and no card is pending.`,
    `Lanes: ${lanes}`,
    ...(yours.length === 0 ? [] : [`You stopped ${yours.join(", ")}: the run can't finish while ${yours.length === 1 ? "it stays" : "they stay"} stopped, and approving this does not start ${yours.length === 1 ? "it" : "them"}. Press Continue on the Lanes page to bring ${yours.length === 1 ? "it" : "one"} back.`]),
  ];
  const tail = [
    "Approve: the kernel queues one resume of the run's coordinator (do first whatever its message above says it waits on). The launch checks the run again.",
    "Deny: the run is left as it is, and nothing more is asked about this stop.",
    "To answer the coordinator in words, use Reply on the run's card in Tasks.",
  ];
  const where = message === undefined ? "" : message.from === "kernel_session" ? `session ${String(message.session)}` : "Loomwright's resumer log";
  const label = message === undefined ? "The coordinator left no message Studio can read." : `The coordinator's last message (${where}${message.at === null ? "" : `, ${message.at}`}), in plain words (D137: Studio leaves out commands, file paths and tool names):`;
  const fixed = [...head, label, ...tail].join("\n").length + 2;
  const body = message === undefined ? [] : [cleaned(ownerMessage(message.text), Math.max(200, MAX_DISPLAY - fixed))];
  return [...head, label, ...body, ...tail].join("\n").slice(0, MAX_DISPLAY);
}

/** What one pass did for one linked run's stall. */
export interface StallStep {
  readonly lane_run: number;
  readonly stall: number;
  readonly step: "card";
  readonly approval_id: number;
}

/**
 * One stall pass over linked run `run`, from the pass's `lane-status --json` read (`doc`): the ledger brought up to date
 * (a stall starts, or ends and its card is withdrawn), then, for a stall that has lasted the owner's period with no card
 * of it pending or settled `left`, the owner's card. Answers the step taken. Exported for the tests; `wakeCoordinators`
 * is the caller.
 */
export function watchRunStall(store: Store, run: LaneRunRow, doc: WakeDoc, deps: Pick<CoordinatorWakeDeps, "getSession" | "killSwitchEngaged" | "now">): StallStep | undefined {
  const now = deps.now();
  const at = now.toISOString();
  const ref = { sessionId: run.coordinator_session, taskId: null };
  return store.transaction((): StallStep | undefined => {
    const why = stallBlock(store, run, doc, deps, now);
    let stall = openStall(store, run.id);
    if (why !== undefined) {
      if (stall !== undefined) {
        appendEvent(store, RUN_STALL_ENDED_EVENT, ref, { lane_run: run.id, parent_run_id: run.parent_run_id, stall: stall.id, why }, at);
        withdrawCards(store, run.id, at);
      }
      return undefined;
    }
    if (stall === undefined) {
      appendEvent(store, RUN_STALL_STARTED_EVENT, ref, { lane_run: run.id, parent_run_id: run.parent_run_id, lanes: doc.lanes.map((l) => `${l.lane} ${l.state}`) }, at);
      stall = openStall(store, run.id) as { readonly id: number; readonly at: string };
    }
    const setting = readLaneWatchdog(store.dataDir).effective;
    if (setting.action === "off") return undefined;
    // One card at a time: a pending or unsettled card waits; a no ends the asking for this stall; a yes that queued
    // nothing (the run had no launch to copy) may be asked again after another period.
    const cards = cardsOf(store, run.id, stall.id);
    if (cards.some((c) => c.outcome === "left")) return undefined;
    const last = cards[cards.length - 1];
    if (last !== undefined && last.outcome === null) return undefined;
    const since = Date.parse(last?.at ?? stall.at);
    // Time asleep is not time without progress, as in the lane watchdog.
    const awakeSince = (from: number): number => now.getTime() - from - asleepMsBetween(store, from, now.getTime());
    const quietMs = awakeSince(since);
    if (!(quietMs >= setting.after_minutes * 60_000)) return undefined;
    const minutes = Math.floor(awakeSince(Date.parse(stall.at)) / 60_000);
    const message = lastCoordinatorMessage(store, run);
    const display = displayOf(run, doc, minutes, setting.after_minutes, message);
    const card = requestApproval(
      store,
      {
        agent: run.agent,
        sessionId: null,
        action: `Run ${run.parent_run_id} has stopped with nothing coming: it needs you`.slice(0, 200),
        payload: { source: RUN_STALL_CARD_SOURCE, lane_run: run.id, parent_run_id: run.parent_run_id, checkout: run.checkout, stall: stall.id, quiet_minutes: minutes, lanes: doc.lanes.map((l) => `${l.lane} ${l.state}`), message: message ?? null },
        source: "tool",
        notify: false,
        display,
      },
      now,
    );
    const said = message === undefined ? "The coordinator left no message Studio can read." : `The coordinator's last message, in plain words:\n${cleaned(ownerMessage(message.text), 3_000)}`;
    recordNotification(store, { source: RUN_STALL_SOURCE, title: `Run ${run.parent_run_id} needs you: stopped for ${minutes} min with nothing coming`.slice(0, 200), body: `${said}\nCard ${card.id} in Approvals resumes the coordinator on your yes.`.slice(0, 4_000), sessionId: run.coordinator_session, about: { card: card.id, checkout: run.checkout, run: run.parent_run_id } }, now);
    appendEvent(store, RUN_STALL_EVENT, ref, { lane_run: run.id, parent_run_id: run.parent_run_id, stall: stall.id, step: "card", approval_id: card.id, quiet_minutes: minutes, message_from: message?.from ?? null }, at);
    return { lane_run: run.id, stall: stall.id, step: "card", approval_id: card.id };
  });
}

/**
 * Act on each decided stall card not yet settled: a yes queues one resume of the run's coordinator (unless the run is
 * closed or a launch of it is already queued; the launch checks the run again), a no leaves the run (`left`). Once per
 * card (`run_stall_settled`). Answers the settlements.
 */
export function settleStallCards(store: Store, now: Date): { readonly approval_id: number; readonly outcome: string }[] {
  const rows = store
    .prepare<[string, string], { id: number; status: string; action: string; requested_at: string; decided_by: string | null; payload_json: string }>(
      `SELECT a.id, a.status, a.action, a.requested_at, a.decided_by, a.payload_json FROM approvals a WHERE a.status != 'pending' AND a.requesting_session IS NULL AND json_valid(a.payload_json)
         AND json_extract(a.payload_json, '$.source') = ?
         AND NOT EXISTS (SELECT 1 FROM events e WHERE e.kind = ? AND json_extract(e.payload_json, '$.approval_id') = a.id) ORDER BY a.id`,
    )
    .all(RUN_STALL_CARD_SOURCE, RUN_STALL_SETTLED_EVENT);
  const out: { approval_id: number; outcome: string }[] = [];
  for (const row of rows) {
    store.transaction(() => {
      const p = JSON.parse(row.payload_json) as { lane_run?: unknown; stall?: unknown };
      const run = openLaneRuns(store).find((r) => r.id === p.lane_run);
      let outcome: string;
      let queueId: number | undefined;
      if (row.status !== "approved") outcome = "left";
      else if (run === undefined) outcome = "not_woken";
      else {
        // D124: through the supervisor, as a watchdog card's yes (`settleWatchdogCards`).
        const w = requestWake(store, run, {
          owner: "run_stall_card",
          transition: `card ${row.id}`,
          reasons: [`the owner approved card #${row.id} (${row.action})`],
          now,
          extra: { approval_id: row.id, ...(typeof p.stall === "number" ? { stall: p.stall } : {}) },
          card: { id: row.id, requested_at: row.requested_at },
        });
        if (w.woke) queueId = w.queue_id;
        outcome = w.woke ? "woke" : w.why === "covered" ? WAKE_CAME_OUTCOME : "not_woken";
      }
      appendEvent(store, RUN_STALL_SETTLED_EVENT, { sessionId: null, taskId: null }, { approval_id: row.id, lane_run: p.lane_run, outcome, decided_by: row.decided_by, ...(queueId === undefined ? {} : { queue_id: queueId }) }, now.toISOString());
      out.push({ approval_id: row.id, outcome });
    });
  }
  return out;
}
