// lq8 (D60): the kernel's watch over a parallel `/automate` run's lanes. Loomwright's lanes are `claude -p` sessions the
// kernel does not start (`nohup` from the coordinator's Bash), so the kernel keeps them under its controls from outside:
//
// 1. Link: each parallel parent run in a checkout where a kernel run session with a parallel launch is live is linked
//    (`lane_runs`) to that session and its crew member (single drain: one kernel run session per checkout, so a
//    running parallel parent there is that session's run). A later resume's session becomes the run's coordinator. Every coordinator
//    session the kernel starts is also linked at its start, through the same one link (`./coordinator-link.ts`, D82).
// 2. Usage: every lane and lane-phase stream log (live, and Loomwright's salvage copy after removal) is read forward
//    from where the last read stopped (`./lane-usage.ts`), into the `budget` ledger against the crew member (D24).
// 3. Billing (owner, 2026-12-07, question b revised): each lane session's `system/init` `apiKeySource` is recorded; any
//    value but `none` (the CLI's own login; a key means Studio's or another key reached Loomwright's work) stops the run
//    (its coordinator and lanes) once, with one event and one notify.
// 4. Stop: when the run's coordinator ended by the owner's Stop or Kill, its lanes are stopped through Loomwright's own
//    commands (`../loomwright/lanes.ts` `stopLane`). `POST /stop-all` calls `stopAllLanes` itself (the loop is stopped
//    then). Each try appends one `lane_stop` event naming every lane's outcome, and one that left a lane running is tried
//    again (`./lane-stops.ts`, D311).
//
// The watch runs as the loomwright part's due work, at most every `LANE_WATCH_MS`; a stop runs off the tick (never
// awaited by it, one at a time per run), since `lane-remove` can take minutes.

import { existsSync, readdirSync, readFileSync, statSync, openSync, readSync, closeSync } from "node:fs";
import { join } from "node:path";
import { readPlain } from "../fence/read-plain.js";
import { appendEvent } from "../loop/internal.js";
import type { Store } from "../store/store.js";
import { killSwitchState } from "../api/kill-switch.js";
import { isTerminalStatus } from "../sessions/types.js";
import type { SessionStatus } from "../sessions/types.js";
import { isLaneName, lanesRootOf, realStopDeps } from "./lanes.js";
import type { StopLaneDeps } from "./lanes.js";
import { LANE_STOP_EVENT, LANE_STOP_RETRY_MS, openLaneStop, stopRunLanes } from "./lane-stops.js";
import type { RunLanesStopped } from "./lane-stops.js";
import { pendingOf, readStream, recordShares } from "../automate/lane-usage.js";
import { runLaunchOf } from "../automate/run-sessions.js";
import { liveRunSessions } from "../automate/run-queue.js";
import { isRunId, parseRunFile } from "../automate/run-state.js";
import { isParallel, runFlagWords, runFlagsOf } from "../automate/run-flags.js";
import { parallelParents } from "./parallel-parents.js";
import { linkCoordinator, resumeOwnerCommand } from "./coordinator-link.js";

export { LANE_STOP_EVENT, parallelParents, stopRunLanes };
export type { RunLanesStopped };

/** How often the watch reads (per store). */
export const LANE_WATCH_MS = 15_000;
/** The most bytes one read takes from one log (the rest waits for the next read). */
export const LANE_LOG_READ_MAX = 8 * 1024 * 1024;
/** The only `apiKeySource` a lane may run on (D60). */
export const LANE_LOGIN_KEY_SOURCE = "none";

export const LANE_AUTH_EVENT = "lane_auth_not_cli_login";

/** A linked parallel run. */
export interface LaneRunRow {
  readonly id: number;
  readonly checkout: string;
  readonly parent_run_id: string;
  readonly coordinator_session: number;
  readonly agent: string;
  readonly owner_command: string;
  readonly settled_at: string | null;
}

/** What the watch needs from the session manager (type only). */
export interface LaneWatchSessions {
  getSession(id: number): { readonly status: string; readonly loomwright_path: string | null; readonly agent: string | null } | undefined;
  stopSession(id: number, options?: { readonly mode?: "stop" | "kill" }): Promise<unknown>;
}

/** The kind a launch runs as: a continuation (23o) runs as the kind it continues (`of`), whose policy it keeps. */
export function launchKindOf(run: Readonly<Record<string, unknown>>): unknown {
  return run.kind === "continue" ? run.of : run.kind;
}

/**
 * The owner command a parallel launch's coordinator was started with, rebuilt from its checked payload: a backlog's
 * `/loomwright:automate --backlog <path> <flags>` (no `--inline-phases`), or a resume's `--resume <run_id>`; `undefined`
 * for a launch that is not parallel.
 */
export function parallelOwnerCommand(run: Readonly<Record<string, unknown>>, parentIsParallel: boolean): string | undefined {
  const kind = launchKindOf(run);
  if (kind === "resume" && isRunId(run.run_id) && parentIsParallel) return resumeOwnerCommand(run.run_id);
  if ((kind === undefined || kind === "backlog") && typeof run.backlog === "string") {
    let flags;
    try {
      flags = runFlagsOf(run.flags, () => new TypeError("flags"));
    } catch {
      return undefined;
    }
    if (!isParallel(flags)) return undefined;
    return ["/loomwright:automate", "--backlog", run.backlog, ...runFlagWords(flags)].join(" ");
  }
  return undefined;
}

/**
 * Link every running parallel parent in a live parallel kernel session's checkout (step 1), through the one link
 * (`./coordinator-link.ts`, D82): a new backlog run, whose id Loomwright makes after the launch, and any live
 * coordinator the start did not link. Answers the rows it wrote.
 */
export function linkLaneRuns(store: Store, at: Date): number {
  let wrote = 0;
  for (const live of liveRunSessions(store)) {
    const launch = runLaunchOf(store, live.id);
    if (launch === undefined) continue;
    const parents = parallelParents(live.checkout);
    for (const parent of parents) {
      if (parent.status !== "running") continue;
      if (launchKindOf(launch.run) === "resume" && launch.run.run_id !== parent.runId) continue;
      const command = parallelOwnerCommand(launch.run, true);
      if (command === undefined) continue;
      if (linkCoordinator(store, live.checkout, { parentRunId: parent.runId, ownerCommand: command }, live.id, launch.agent, at)) wrote += 1;
    }
  }
  return wrote;
}

/** The linked runs not yet settled. */
export function openLaneRuns(store: Store): LaneRunRow[] {
  return store.prepare<[], LaneRunRow>("SELECT id, checkout, parent_run_id, coordinator_session, agent, owner_command, settled_at FROM lane_runs WHERE settled_at IS NULL ORDER BY id").all();
}

/** One stream log to read: its path, lane, source and whether its process is known to have ended. */
export interface LogRef {
  readonly path: string;
  readonly lane: string;
  readonly source: string;
  readonly ended: boolean;
}

const PHASES = ["launch-pad", "supervisor", "drain"] as const;

/** A lane's phase logs under its `.supervisor` (live: `<lane>/.supervisor`, salvage: `<copy>/supervisor`). */
function phaseLogs(sup: string, lane: string, removed: boolean): LogRef[] {
  const dir = join(sup, "automate");
  let names: string[];
  try {
    names = readdirSync(dir).filter((n) => n.endsWith(".phase"));
  } catch {
    return [];
  }
  const out: LogRef[] = [];
  for (const name of names) {
    for (const phase of PHASES) {
      const path = join(dir, name, phase, "stream.log");
      if (existsSync(path)) out.push({ path, lane, source: `phase:${phase}`, ended: removed || existsSync(join(dir, name, phase, ".died")) });
    }
  }
  return out;
}

/** Every stream log of `run` (lane logs, live lanes' phase logs, salvage copies). */
export function laneLogsOf(run: Pick<LaneRunRow, "checkout" | "parent_run_id">): LogRef[] {
  const root = lanesRootOf(run.checkout, run.parent_run_id);
  let names: string[];
  try {
    names = readdirSync(root);
  } catch {
    return [];
  }
  const out: LogRef[] = [];
  for (const name of names) {
    const lane = /^(L[1-9]\d?)\.stream\.log$/.exec(name)?.[1];
    if (lane !== undefined) out.push({ path: join(root, name), lane, source: "lane", ended: existsSync(join(root, `${lane}.died`)) });
    else if (isLaneName(name)) out.push(...phaseLogs(join(root, name, ".supervisor"), name, false));
  }
  let salvage: string[] = [];
  try {
    salvage = readdirSync(join(root, "salvage"));
  } catch {
    // none yet
  }
  for (const copy of salvage) {
    const lane = /^(L[1-9]\d?)-/.exec(copy)?.[1];
    if (lane !== undefined) out.push(...phaseLogs(join(root, "salvage", copy, "supervisor"), lane, true));
  }
  return out;
}

/** Reads `path` from `from` up to the last newline, at most `LANE_LOG_READ_MAX` bytes. */
function readForward(path: string, from: number): { readonly text: string; readonly next: number } {
  const size = statSync(path).size;
  if (size <= from) return { text: "", next: size < from ? 0 : from };
  const len = Math.min(size - from, LANE_LOG_READ_MAX);
  const buf = Buffer.alloc(len);
  const fd = openSync(path, "r");
  try {
    readSync(fd, buf, 0, len, from);
  } finally {
    closeSync(fd);
  }
  const lastNl = buf.lastIndexOf(0x0a);
  if (lastNl < 0) return { text: "", next: from };
  return { text: buf.subarray(0, lastNl + 1).toString("utf8"), next: from + lastNl + 1 };
}

/** Reads every log of `run` forward (step 2) and records sessions' `apiKeySource` (step 3's input). Answers the counted tokens it added. */
export function scanLaneRun(store: Store, run: LaneRunRow, at: Date): number {
  let counted = 0;
  for (const log of laneLogsOf(run)) {
    try {
      const prev = store.prepare<[string], { read_bytes: number; pending_json: string | null }>("SELECT read_bytes, pending_json FROM lane_log_reads WHERE path = ?").get(log.path);
      const { text, next } = readForward(log.path, prev?.read_bytes ?? 0);
      // A log that shrank was rewritten: read it from the start (uuids keep every result counted once).
      const read = readStream(text, next < (prev?.read_bytes ?? 0) ? pendingOf(null) : pendingOf(prev?.pending_json ?? null), log.ended);
      counted += recordShares(store, { laneRun: run.id, lane: log.lane, source: log.source, coordinatorSession: run.coordinator_session, agent: run.agent }, read.shares, at);
      store.transaction(() => {
        for (const init of read.inits) {
          store
            .prepare("INSERT OR IGNORE INTO lane_sessions (claude_session, lane_run, lane, source, api_key_source, seen_at) VALUES (?, ?, ?, ?, ?, ?)")
            .run(init.session, run.id, log.lane, log.source, init.apiKeySource, at.toISOString());
        }
        store
          .prepare("INSERT INTO lane_log_reads (path, lane_run, read_bytes, pending_json) VALUES (?, ?, ?, ?) ON CONFLICT (path) DO UPDATE SET read_bytes = excluded.read_bytes, pending_json = excluded.pending_json")
          .run(log.path, run.id, next, JSON.stringify(read.pending));
      });
    } catch {
      // A log that cannot be read now is read on a later pass; it never fails the watch.
    }
  }
  return counted;
}

/** The lane sessions of `laneRun` whose `apiKeySource` is not `none`, the CLI login (D60: a key reached Loomwright's work). */
export function nonCliLoginSessions(store: Store, laneRun: number): { readonly claude_session: string; readonly lane: string; readonly api_key_source: string | null }[] {
  return store
    .prepare<[number, string], { claude_session: string; lane: string; api_key_source: string | null }>(
      "SELECT claude_session, lane, api_key_source FROM lane_sessions WHERE lane_run = ? AND (api_key_source IS NULL OR api_key_source <> ?) ORDER BY seen_at",
    )
    .all(laneRun, LANE_LOGIN_KEY_SOURCE);
}

/** Whether an event of `kind` already names `laneRun`. */
function seen(store: Store, kind: string, laneRun: number): boolean {
  return (
    store
      .prepare<[string, number], number>("SELECT 1 FROM events WHERE kind = ? AND json_extract(payload_json, '$.lane_run') = ? LIMIT 1")
      .pluck()
      .get(kind, laneRun) !== undefined
  );
}

/** Stop every open linked run's lanes (`POST /stop-all`). */
export async function stopAllLanes(store: Store, sessions: Pick<LaneWatchSessions, "getSession">, deps: StopLaneDeps = realStopDeps, now: () => Date = () => new Date()): Promise<({ readonly parent_run_id: string } & RunLanesStopped)[]> {
  const out: ({ readonly parent_run_id: string } & RunLanesStopped)[] = [];
  for (const run of openLaneRuns(store)) out.push({ parent_run_id: run.parent_run_id, ...(await stopRunLanes(store, sessions, run, "kill", "stop_all", deps, { now })) });
  return out;
}

/** The reason of session `id`'s last `session_status` event, or `null`. */
function endReason(store: Store, id: number): string | null {
  const payload = store.prepare<[number], string>("SELECT payload_json FROM events WHERE kind = 'session_status' AND session_id = ? ORDER BY id DESC LIMIT 1").pluck().get(id);
  try {
    const r = payload === undefined ? undefined : (JSON.parse(payload) as { reason?: unknown }).reason;
    return typeof r === "string" ? r : null;
  } catch {
    return null;
  }
}

/** The id of `run`'s last event of `kind` under its coordinator session, or 0. */
function lastEvent(store: Store, kind: string, run: LaneRunRow): number {
  return (
    store
      .prepare<[string, number, number], number>("SELECT id FROM events WHERE kind = ? AND session_id = ? AND json_extract(payload_json, '$.lane_run') = ? ORDER BY id DESC LIMIT 1")
      .pluck()
      .get(kind, run.coordinator_session, run.id) ?? 0
  );
}

/**
 * Whether Stop all, pressed at `since`, has looked at `run`'s lanes: a stop that began before it may have left out one that
 * was started again, also when it was written down later.
 */
const stopAllMade = (store: Store, run: LaneRunRow, since: string): boolean =>
  store
    .prepare<[string, number, number, string], number>("SELECT 1 FROM events WHERE kind = ? AND session_id = ? AND json_extract(payload_json, '$.lane_run') = ? AND coalesce(json_extract(payload_json, '$.since'), at) >= ? LIMIT 1")
    .pluck()
    .get(LANE_STOP_EVENT, run.coordinator_session, run.id, since) !== undefined;

/**
 * The stop of `run`'s lanes made at or after `at`, or still owed: the owner's Stop or Kill, Stop all, or a lane on a key.
 * What starts a lane by itself asks here before it, and again after it (D304). `tried`: when the latest stop that has
 * already looked at the lanes began (for one made once more, the first), or null when none has. That one is still made, by the watch or by Stop all, which
 * then finds every lane there is.
 */
export function lanesStopSince(store: Store, run: LaneRunRow, at: string): { readonly mode: "stop" | "kill"; readonly why: string; readonly tried: string | null } | undefined {
  const last = store
    .prepare<[string, number, number], { id: number; at: string; payload_json: string }>("SELECT id, at, payload_json FROM events WHERE kind = ? AND session_id = ? AND json_extract(payload_json, '$.lane_run') = ? ORDER BY id DESC LIMIT 1")
    .get(LANE_STOP_EVENT, run.coordinator_session, run.id);
  const p = last === undefined ? {} : (JSON.parse(last.payload_json) as { mode?: unknown; why?: unknown; since?: unknown; spare?: { after?: unknown } });
  const from = p.spare?.after ?? p.since;
  const began = last === undefined ? null : typeof from === "string" ? from : last.at;
  const halt = killSwitchState(store);
  if (halt.since !== null) return { mode: "kill", why: "stop_all", tried: stopAllMade(store, run, halt.since) ? began : null };
  if (lastEvent(store, LANE_AUTH_EVENT, run) > (last?.id ?? 0)) return { mode: "kill", why: LANE_AUTH_EVENT, tried: null };
  if (last === undefined) {
    // The owner's Stop of the coordinator that the watch hasn't acted on yet.
    const reason = endReason(store, run.coordinator_session);
    return reason === "owner_stop" || reason === "owner_kill" ? { mode: reason === "owner_kill" ? "kill" : "stop", why: reason, tried: null } : undefined;
  }
  return last.at >= at || openLaneStop(store, run) !== undefined ? { mode: p.mode === "kill" ? "kill" : "stop", why: String(p.why), tried: began } : undefined;
}

/**
 * Start the stop `run`'s lanes are owed, if any, off this pass: one never tried (the coordinator ended by the owner's Stop
 * or Kill, a lane on a key, or the kill switch), or the next try of one that is not done (D311). Read from the ledger, so
 * a stop a kernel restart cut short is still owed after it. Answers whether one is owed.
 */
function laneStopDue(store: Store, sessions: LaneWatchSessions, run: LaneRunRow, at: Date, deps: StopLaneDeps): boolean {
  // A try can take minutes, so its record is dated when it ends: the next one waits from there.
  const began = Date.now();
  const now = (): Date => new Date(at.getTime() + Date.now() - began);
  const coord = sessions.getSession(run.coordinator_session);
  const ended = coord === undefined || isTerminalStatus(coord.status as SessionStatus);
  const lastStop = lastEvent(store, LANE_STOP_EVENT, run);
  // The kill switch: `stop-all` stops the lanes itself, once every session ended; this finishes one that was cut short.
  const halt = killSwitchState(store);
  if (halt.since !== null && ended && !stopAllMade(store, run, halt.since)) {
    void stopRunLanes(store, sessions, run, "kill", "stop_all", deps, { now });
    return true;
  }
  // A lane on a key: the coordinator is killed first, so that it starts no lane meanwhile.
  const before = (): Promise<unknown> => (ended ? Promise.resolve() : sessions.stopSession(run.coordinator_session, { mode: "kill" }));
  if (lastEvent(store, LANE_AUTH_EVENT, run) > lastStop) {
    void stopRunLanes(store, sessions, run, "kill", LANE_AUTH_EVENT, deps, { now, before });
    return true;
  }
  const again = openLaneStop(store, run);
  if (again !== undefined && (ended || again.why === LANE_AUTH_EVENT)) {
    if (at.getTime() - Date.parse(again.at) >= LANE_STOP_RETRY_MS) void stopRunLanes(store, sessions, run, again.mode, again.why, deps, { again, now, before });
    return true;
  }
  const reason = ended && lastStop === 0 ? endReason(store, run.coordinator_session) : null;
  if (reason !== "owner_stop" && reason !== "owner_kill") return false;
  void stopRunLanes(store, sessions, run, reason === "owner_kill" ? "kill" : "stop", reason, deps, { now });
  return true;
}

/** The stops every open run is owed (`laneStopDue`), without the rest of the watch: while the kill switch has the loop stopped. */
export function laneStopsDue(store: Store, sessions: LaneWatchSessions, at: Date, deps: StopLaneDeps = realStopDeps): void {
  for (const run of openLaneRuns(store)) laneStopDue(store, sessions, run, at, deps);
}

/**
 * While the kill switch is on the loop is stopped, and the lane watch with it: this timer goes on with the lane stops
 * then, a kernel started with the switch on included. `also`: what else a stop still asks for then (D304). Answers what
 * ends it.
 */
export function startLaneStopTimer(store: Store, sessions: LaneWatchSessions, now: () => Date, deps: StopLaneDeps = realStopDeps, also?: () => Promise<void>): () => void {
  const timer = setInterval(() => {
    try {
      if (!killSwitchState(store).engaged) return;
      laneStopsDue(store, sessions, now(), deps);
      also?.().catch(() => undefined);
    } catch {
      // The store can't be read now: the next turn reads it again.
    }
  }, LANE_WATCH_MS);
  timer.unref();
  return () => clearInterval(timer);
}

/** One pass of the watch (steps 1 to 4). Stops run off the pass; the pass never awaits them. */
export function watchLanes(store: Store, sessions: LaneWatchSessions, at: Date, deps: StopLaneDeps = realStopDeps): void {
  linkLaneRuns(store, at);
  for (const run of openLaneRuns(store)) {
    scanLaneRun(store, run, at);
    // Step 3: a lane on anything but the CLI login (a key) stops the run, once.
    const bad = nonCliLoginSessions(store, run.id);
    if (bad.length > 0 && !seen(store, LANE_AUTH_EVENT, run.id)) {
      const ref = { sessionId: run.coordinator_session, taskId: null };
      const payload = { lane_run: run.id, parent_run_id: run.parent_run_id, checkout: run.checkout, sessions: bad.slice(0, 10) };
      appendEvent(store, LANE_AUTH_EVENT, ref, payload, at.toISOString());
      appendEvent(store, "notify", ref, { reason: LANE_AUTH_EVENT, ...payload }, at.toISOString());
    }
    // Step 4, and the stop step 3 asks for.
    const stopping = laneStopDue(store, sessions, run, at, deps);
    // Settle: the parent run reads done, no stop of it is under way and this pass added nothing new.
    if (stopping) continue;
    try {
      const text = readPlain(join(run.checkout, ".supervisor", "automate", `${run.parent_run_id}.md`));
      if (parseRunFile(run.parent_run_id, text)?.status === "done" && scanLaneRun(store, run, at) === 0) {
        store.prepare("UPDATE lane_runs SET settled_at = ? WHERE id = ?").run(at.toISOString(), run.id);
      }
    } catch {
      // Unreadable now: read again next pass.
    }
  }
}

const lastWatch = new WeakMap<Store, number>();

/** The due-work entry: `watchLanes` at most every `LANE_WATCH_MS` per store. */
export function laneWatchDue(store: Store, sessions: LaneWatchSessions | undefined, now: Date): void {
  if (sessions === undefined) return;
  const last = lastWatch.get(store);
  if (last !== undefined && now.getTime() - last < LANE_WATCH_MS) return;
  lastWatch.set(store, now.getTime());
  watchLanes(store, sessions, now);
}
