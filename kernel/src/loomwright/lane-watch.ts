// lq8 (D60): the kernel's watch over a parallel `/automate` run's lanes. Loomwright's lanes are `claude -p` sessions the
// kernel does not start (`nohup` from the coordinator's Bash), so the kernel keeps them under its controls from outside:
//
// 1. Link: each parallel parent run in a checkout where a kernel run session with a parallel launch is live is linked
//    (`lane_runs`) to that session and its crew member (single drain: one kernel run session per checkout, so a
//    running parallel parent there is that session's run). A later resume's session becomes the run's coordinator.
// 2. Usage: every lane and lane-phase stream log (live, and Loomwright's salvage copy after removal) is read forward
//    from where the last read stopped (`./lane-usage.ts`), into the `budget` ledger against the crew member (D24).
// 3. Billing (owner, 2026-12-07, question b revised): each lane session's `system/init` `apiKeySource` is recorded; any
//    value but `none` (the CLI's own login; a key means Studio's or another key reached Loomwright's work) stops the run
//    (its coordinator and lanes) once, with one event and one notify.
// 4. Stop: when the run's coordinator ended by the owner's Stop or Kill, its lanes are stopped through Loomwright's own
//    commands (`../loomwright/lanes.ts` `stopLane`). `POST /stop-all` calls `stopAllLanes` itself (the loop is stopped
//    then). Each stop appends one `lane_stop` event naming every lane's outcome.
//
// The watch runs as the loomwright part's due work, at most every `LANE_WATCH_MS`; a stop runs off the tick (never
// awaited by it, one at a time per run), since `lane-remove` can take minutes.

import { existsSync, readdirSync, readFileSync, statSync, openSync, readSync, closeSync } from "node:fs";
import { join } from "node:path";
import { appendEvent } from "../loop/internal.js";
import type { Store } from "../store/store.js";
import { readSessionLoomwright } from "../sessions/loomwright-path.js";
import { isTerminalStatus } from "../sessions/types.js";
import type { SessionStatus } from "../sessions/types.js";
import { isLaneName, lanesRootOf, readLaneTable, realStopDeps, stopLane } from "./lanes.js";
import type { LaneStopOutcome, StopLaneDeps } from "./lanes.js";
import { pendingOf, readStream, recordShares } from "../automate/lane-usage.js";
import { runLaunchOf } from "../automate/run-sessions.js";
import { liveRunSessions } from "../automate/run-queue.js";
import { isRunId, parseRunFile } from "../automate/run-state.js";
import { runFileParallel, runFlagWords, runFlagsOf } from "../automate/run-flags.js";

/** How often the watch reads (per store). */
export const LANE_WATCH_MS = 15_000;
/** The most bytes one read takes from one log (the rest waits for the next read). */
export const LANE_LOG_READ_MAX = 8 * 1024 * 1024;
/** The only `apiKeySource` a lane may run on (D60). */
export const LANE_LOGIN_KEY_SOURCE = "none";

export const LANE_STOP_EVENT = "lane_stop";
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

/**
 * The owner command a parallel launch's coordinator was started with, rebuilt from its checked payload: a backlog's
 * `/loomwright:automate --backlog <path> <flags>` (no `--inline-phases`), or a resume's `--resume <run_id>`; `undefined`
 * for a launch that is not parallel.
 */
export function parallelOwnerCommand(run: Readonly<Record<string, unknown>>, parentIsParallel: boolean): string | undefined {
  if (run.kind === "resume" && isRunId(run.run_id) && parentIsParallel) return `/loomwright:automate --resume ${run.run_id}`;
  if ((run.kind === undefined || run.kind === "backlog") && typeof run.backlog === "string") {
    let flags;
    try {
      flags = runFlagsOf(run.flags, () => new TypeError("flags"));
    } catch {
      return undefined;
    }
    if (flags.parallel === undefined) return undefined;
    return ["/loomwright:automate", "--backlog", run.backlog, ...runFlagWords(flags)].join(" ");
  }
  return undefined;
}

/** The checkout's parallel parent runs: each `<run_id>.lanes` table whose run file reads and says `parallel`. */
export function parallelParents(checkout: string): { readonly runId: string; readonly status: string }[] {
  const dir = join(checkout, ".supervisor", "automate");
  let names: string[];
  try {
    names = readdirSync(dir).filter((n) => n.endsWith(".lanes"));
  } catch {
    return [];
  }
  const out: { runId: string; status: string }[] = [];
  for (const name of names) {
    const runId = name.slice(0, -".lanes".length);
    if (!isRunId(runId)) continue;
    try {
      const text = readFileSync(join(dir, `${runId}.md`), "utf8");
      const run = parseRunFile(runId, text);
      if (run !== undefined && runFileParallel(text) !== null) out.push({ runId, status: run.status });
    } catch {
      // No run file: not a parent this watch can attribute.
    }
  }
  return out;
}

/** Link every running parallel parent in a live parallel kernel session's checkout (step 1). Answers the rows it wrote. */
export function linkLaneRuns(store: Store, at: Date): number {
  let wrote = 0;
  for (const live of liveRunSessions(store)) {
    const launch = runLaunchOf(store, live.id);
    if (launch === undefined) continue;
    const parents = parallelParents(live.checkout);
    for (const parent of parents) {
      if (parent.status !== "running") continue;
      if (launch.run.kind === "resume" && launch.run.run_id !== parent.runId) continue;
      const command = parallelOwnerCommand(launch.run, true);
      if (command === undefined) continue;
      const changes = store
        .prepare(
          `INSERT INTO lane_runs (checkout, parent_run_id, coordinator_session, agent, owner_command, linked_at) VALUES (?, ?, ?, ?, ?, ?)
           ON CONFLICT (checkout, parent_run_id) DO UPDATE SET coordinator_session = excluded.coordinator_session, agent = excluded.agent,
             owner_command = excluded.owner_command, settled_at = NULL
           WHERE excluded.coordinator_session > lane_runs.coordinator_session`,
        )
        .run(live.checkout, parent.runId, live.id, launch.agent, command, at.toISOString()).changes;
      wrote += changes;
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

/** Whether an event of `kind` already names `laneRun` (and, when given, `session`). */
function seen(store: Store, kind: string, laneRun: number, session?: number): boolean {
  return (
    store
      .prepare<[string, number, number | null, number | null], number>(
        "SELECT 1 FROM events WHERE kind = ? AND json_extract(payload_json, '$.lane_run') = ? AND (? IS NULL OR session_id = ?) LIMIT 1",
      )
      .pluck()
      .get(kind, laneRun, session ?? null, session ?? null) !== undefined
  );
}

/** Runs one stop of `run`'s lanes at a time per run (a second request joins the first). */
const inFlight = new WeakMap<Store, Map<number, Promise<LaneStopOutcome[]>>>();

/**
 * Stop `run`'s live lanes through Loomwright (`stopLane` per lane of its table that is not already removed), and append
 * one `lane_stop` event with every outcome (`why`: `owner_stop`, `owner_kill`, `stop_all`, `lane_auth_not_cli_login`).
 * Answers the outcomes; never throws.
 */
export function stopRunLanes(store: Store, sessions: Pick<LaneWatchSessions, "getSession">, run: LaneRunRow, mode: "stop" | "kill", why: string, deps: StopLaneDeps = realStopDeps): Promise<LaneStopOutcome[]> {
  let runs = inFlight.get(store);
  if (runs === undefined) {
    runs = new Map();
    inFlight.set(store, runs);
  }
  const joined = runs.get(run.id);
  if (joined !== undefined) return joined;
  const work = (async (): Promise<LaneStopOutcome[]> => {
    const outcomes: LaneStopOutcome[] = [];
    let error: string | undefined;
    try {
      const path = sessions.getSession(run.coordinator_session)?.loomwright_path ?? null;
      if (path === null) throw new Error("the coordinator session's Loomwright install is not recorded");
      const install = readSessionLoomwright(path).installPath;
      const table = readLaneTable(run.checkout, run.parent_run_id);
      if (table === undefined) throw new Error("the lane table cannot be read");
      for (const row of table) {
        if (row.state === "removed" || row.state === "abandoned") continue;
        outcomes.push(await stopLane(deps, install, run.checkout, run.parent_run_id, row, mode));
      }
    } catch (err) {
      error = err instanceof Error ? err.message.split("\n")[0] : String(err);
    }
    try {
      appendEvent(store, LANE_STOP_EVENT, { sessionId: run.coordinator_session, taskId: null }, { lane_run: run.id, parent_run_id: run.parent_run_id, checkout: run.checkout, mode, why, lanes: outcomes, ...(error === undefined ? {} : { error }) }, new Date().toISOString());
    } catch {
      // The stop ran either way.
    }
    return outcomes;
  })().finally(() => runs?.delete(run.id));
  runs.set(run.id, work);
  return work;
}

/** Stop every open linked run's lanes (`POST /stop-all`). */
export async function stopAllLanes(store: Store, sessions: Pick<LaneWatchSessions, "getSession">, deps: StopLaneDeps = realStopDeps): Promise<{ readonly parent_run_id: string; readonly lanes: LaneStopOutcome[] }[]> {
  const out: { parent_run_id: string; lanes: LaneStopOutcome[] }[] = [];
  for (const run of openLaneRuns(store)) out.push({ parent_run_id: run.parent_run_id, lanes: await stopRunLanes(store, sessions, run, "kill", "stop_all", deps) });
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
      void sessions.stopSession(run.coordinator_session, { mode: "kill" }).catch(() => undefined);
      void stopRunLanes(store, sessions, run, "kill", LANE_AUTH_EVENT, deps);
      continue;
    }
    // Step 4: the coordinator ended by the owner's Stop or Kill: stop its lanes, once per coordinator session.
    const coord = sessions.getSession(run.coordinator_session);
    if (coord !== undefined && isTerminalStatus(coord.status as SessionStatus)) {
      const reason = endReason(store, run.coordinator_session);
      if ((reason === "owner_stop" || reason === "owner_kill") && !seen(store, LANE_STOP_EVENT, run.id, run.coordinator_session)) {
        void stopRunLanes(store, sessions, run, reason === "owner_kill" ? "kill" : "stop", reason, deps);
      }
    }
    // Settle: the parent run reads done and this pass added nothing new.
    try {
      const text = readFileSync(join(run.checkout, ".supervisor", "automate", `${run.parent_run_id}.md`), "utf8");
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
