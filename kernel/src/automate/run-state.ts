// Loomwright's `/automate` run state, read from a checkout (phase 8 item 09). Read
// only: nothing here writes a run file, starts a run or touches the lock.
//
// Where it lives (probes p14 and p15 read it there; Loomwright 17.34.2,
// `skills/automate-loop/run-file.md`):
//   - run files: `<checkout>/.supervisor/automate/<run_id>.md`. A RUN file is a
//     file whose first line is `# Automate Run: <title>`; the same folder also
//     holds sidecars (`<run_id>.supervisor-result.md`, `<run_id>.review-heal-result.md`)
//     that carry no such title and are never runs. So a run file is found by its
//     title, never by its name or as "the last `.md`" (p15's sidecar trap).
//   - `## Status: running | paused | done`, and under `## Current` the item line
//     `- item: <path> | status: <s> | pr: <url> | branch: <b>`, `- pause_reason: <r>`
//     and, after a READY drain, `- ready_sha: <sha> | ready_at: <ISO> | termination_reason: <t>`.
//   - the run lock: `<checkout>/.supervisor/run.lock/meta` (tab-separated `key<TAB>value`,
//     with a `pid` key), `scripts/run-lock.sh`.
//   - a parallel run's lanes: `<checkout>/.supervisor/automate/<run_id>.lanes`, read for
//     every run not `done` through `../loomwright/lanes.ts` `liveLanesOf`. A parallel
//     run's coordinator launches its lanes and ends, releasing the lock, while the lanes
//     run on detached: a `running` run with lanes in flight is running, never stranded.
//   - a lane's own run file: Loomwright 18.x's `lane-convert-ready` places a converted lane's
//     run file, `<parent_run_id>-L<n>.md`, beside its parent's in the primary checkout
//     (`skills/automate-loop/run-file.md` "Inside a lane"). It is part of the parent run, never
//     a run of its own: the parent's `.lanes` table names it in its `run_id` column, and that
//     marker (not the file name) ties it to the parent (`lane_of`), so it is never listed as a
//     parked or paused run to resume or retire beside its coordinator (single drain).
//     D138: once the parent's table no longer names it (the lane was removed, or the table
//     is gone), Loomwright's own resume rule still skips it (`_resume_lane_skip`,
//     `automate-helpers.d/resume.sh`, 18.28.0): a title run id `<parent>-L<digits>` whose
//     parent is engine-minted (`automate-YYYY-MM-DD-HHMMSS`), or whose parent's run file sits
//     in the same folder, is a lane run, unless `.supervisor/lane.json` names it (this
//     checkout IS that lane). The kernel ties such a file to its parent the same way
//     (`laneByName`), so a lane file Loomwright never resumes never reads as a paused run.
//
// Fail closed: a folder, file or lock this module cannot read answers
// `{ok: false, reason}`, never "no runs", so a caller never reads an unreadable
// state as an idle one. Every value read from a file is data (a path, a URL, a
// branch name can come from a ticket): it is cut to one short line with no
// control characters before it is returned, and never run or interpolated.
//
// The `studio` CLI loads this module through the feature registry, so it imports
// only `node:` builtins and `../loomwright/lanes.ts` (itself only builtins): never
// the Agent SDK, the session manager or `kernel.ts`.
import { closeSync, lstatSync, readFileSync, readSync, readdirSync } from "node:fs";
import type { BigIntStats } from "node:fs";
import { join } from "node:path";
import { openRunFile, readRunText } from "../fence/read-plain.js";
import { isLaneDirOf, isRunId, psShared, readLaneTable, readLanesOf, shownLaneState } from "../loomwright/lanes.js";
import { countsWithTries, readLaneTries } from "../loomwright/lane-tries.js";
import type { LanePutOff } from "../loomwright/lane-tries.js";
import type { LaneCounts, LaneKernelState, LaneTableRow, LiveLane, PsRead } from "../loomwright/lanes.js";
import { CLAIMED_ELSEWHERE, heldElsewhere, heldItemsOf } from "./held-elsewhere.js";
import { setupStopIn } from "./setup-stop.js";
import type { SetupStop } from "./setup-stop.js";
import type { HeldElsewhere, HeldItem } from "./held-elsewhere.js";
import { programAt } from "../sessions/work-user.js";
import { oneLine } from "./text-rules.js";

/** The title line that makes a file in `.supervisor/automate/` a run file. */
export const RUN_FILE_TITLE = "# Automate Run:";

/** A run file larger than this is not read (a run file is a few KiB of lines): the state is unreadable. */
export const MAX_RUN_FILE_BYTES = 1024 * 1024;

/** The longest value kept from a run file's line. */
const MAX_VALUE = 300;

// `isRunId` lives in `../loomwright/lanes.ts` (D168: a lane's run file is found by it there, and this module imports
// that one); it is re-exported here for every existing caller.
export { isRunId };

/** `## Status:` of a run file. `unknown` for any other word. */
export type RunStatus = "running" | "paused" | "done" | "unknown";

/** The item a run file's `## Current` names. Every field but `item` and `status` may be absent. */
export interface CurrentItem {
  readonly item: string;
  /** The item's own status: `running`, `awaiting_merge`, `escalated`, `done`, … (Loomwright's list). */
  readonly status: string;
  readonly pr: string | null;
  readonly branch: string | null;
  readonly pause_reason: string | null;
  readonly ready_sha: string | null;
  readonly ready_at: string | null;
  readonly termination_reason: string | null;
}

/** One run file, as read. */
export interface RunFile {
  readonly run_id: string;
  readonly title: string;
  readonly status: RunStatus;
  readonly current: CurrentItem | null;
  /**
   * `## Current`'s `pause_reason`, read whether or not the block names an item
   * (23j): a run can pause before it picks one (`trail_pr_open` at its first
   * step), and `current` is `null` then.
   */
  readonly pause_reason: string | null;
  /**
   * A parallel run's lanes still in flight (`liveLanesOf`): running, waiting on the owner's answer, or resuming from
   * one. Absent or empty when the run has no lane table, none is in flight, or the run is `done`.
   */
  readonly lanes?: readonly LiveLane[];
  /** Every lane of a parallel run counted by where it stands (`readLanesOf`); absent with no lane row or for a `done` run. */
  readonly lane_counts?: LaneCounts;
  /**
   * Set on a lane's own run file (`<parent_run_id>-L<n>`) when a parent run in the same folder names it in its
   * `.lanes` table: the run is that parent's lane, never a run of its own. Absent on every other run, including one
   * whose id merely ends in `-L<n>` with no parent naming it.
   */
  readonly lane_of?: { readonly parent_run_id: string; readonly lane: string };
  /** A parallel run's every lane, in table order, as its card shows them (`RunLane`); absent with no lane row. */
  readonly lane_runs?: readonly RunLane[];
  /** D298: with `pause_reason: claimed_elsewhere`, what its last park line says is held, and by which run. */
  readonly held?: readonly HeldItem[];
  /** D304: only while Loomwright stopped it for its setup. */
  readonly setup_stop?: SetupStop;
}

/**
 * One lane of a parallel run, as its parent's card shows it: its name, item, where it stands and its PR. `state` is
 * the lane run file's current item status when Loomwright placed that file beside the parent's (a converted lane:
 * `awaiting_merge`, …), else where the lane stands as `readLanesOf` reads it (`running`, `awaiting_input`, `stopped`, …).
 * Every value is run-file or table text: data, cut to one line.
 */
export interface RunLane {
  readonly lane: string;
  readonly run_id: string | null;
  readonly item: string | null;
  readonly state: string;
  readonly pr: string | null;
  /** D184, display only: the lane was put off, not lost (`../loomwright/lane-tries.ts`). `state` still says `abandoned`. */
  readonly put_off?: LanePutOff;
  /** D304: only while Loomwright stopped the lane for its setup, and nothing runs it now. */
  readonly setup_stop?: SetupStop;
}

/** The lanes of `run` in flight, `[]` when none (or the field is absent). */
export function lanesInFlight(run: Pick<RunFile, "lanes">): readonly LiveLane[] {
  return run.lanes ?? [];
}

/** The run lock, as read. `held` is true when its recorded holder is alive. */
export interface RunLock {
  readonly held: boolean;
  readonly pid: number | null;
  /** D196: the `/automate` run its owner label names; absent when it names none. */
  readonly run_id?: string;
}

/** What `readRunState` answers. */
export type RunStateRead =
  | { readonly ok: true; readonly runs: readonly RunFile[]; readonly lock: RunLock }
  | { readonly ok: false; readonly reason: string };

/** A parked item: a paused run's current item that is not done (it waits on a person, a merge or a fix). */
export interface ParkedItem {
  readonly run_id: string;
  readonly item: string;
  readonly status: string;
  readonly pr: string | null;
  readonly pr_number: number | null;
  readonly branch: string | null;
  readonly reason: string | null;
  readonly ready_sha: string | null;
  readonly ready_at: string | null;
  /** A parallel run's lanes (`RunFile.lane_runs`); `[]` for a run with none. A lane is never a parked item of its own. */
  readonly lane_runs: readonly RunLane[];
}

/** `kernel_automate_state`'s answer, before the tool adds its repo. */
export interface RunSummary {
  readonly state: "live" | "parked" | "idle";
  /** The live run's id (a `running` run file); `null` when none is live, or when only the lock says so. */
  readonly run_id: string | null;
  readonly parked: readonly ParkedItem[];
}

/** One line, no control characters, at most `MAX_VALUE` characters. */
function clean(text: string): string {
  const line = oneLine(text);
  return line.length > MAX_VALUE ? `${line.slice(0, MAX_VALUE - 1)}…` : line;
}

/** `null` for an absent or `null` value. */
function valueOf(raw: string | undefined): string | null {
  if (raw === undefined) return null;
  const v = clean(raw);
  return v === "" || v === "null" ? null : v;
}

/** The `key: value` pairs of a `- a: x | b: y` line (the leading `- ` already removed). */
function pairsOf(line: string): Map<string, string> {
  const pairs = new Map<string, string>();
  for (const part of line.split(" | ")) {
    const at = part.indexOf(":");
    if (at <= 0) continue;
    const key = part.slice(0, at).trim();
    if (!pairs.has(key)) pairs.set(key, part.slice(at + 1).trim());
  }
  return pairs;
}

/** The run file's `## Current` block as an item, or `null` when it names none. */
function currentOf(lines: readonly string[]): CurrentItem | null {
  const start = lines.findIndex((l) => l.trim() === "## Current");
  if (start < 0) return null;
  let item: Map<string, string> | undefined;
  let pause: string | null = null;
  let ready: Map<string, string> | undefined;
  for (const line of lines.slice(start + 1)) {
    if (line.startsWith("## ")) break;
    if (!line.startsWith("- ")) continue;
    const body = line.slice(2);
    if (body.startsWith("item:") && item === undefined) item = pairsOf(body);
    else if (body.startsWith("pause_reason:") && pause === null) pause = valueOf(body.slice("pause_reason:".length));
    else if (body.startsWith("ready_sha:") && ready === undefined) ready = pairsOf(body);
  }
  const path = valueOf(item?.get("item"));
  const status = valueOf(item?.get("status"));
  if (item === undefined || path === null || status === null) return null;
  return {
    item: path,
    status,
    pr: valueOf(item.get("pr")),
    branch: valueOf(item.get("branch")),
    pause_reason: pause,
    ready_sha: valueOf(ready?.get("ready_sha")),
    ready_at: valueOf(ready?.get("ready_at")),
    termination_reason: valueOf(ready?.get("termination_reason")),
  };
}

/** `## Current`'s first `- pause_reason:` value, item or not. */
function pauseReasonOf(lines: readonly string[]): string | null {
  const start = lines.findIndex((l) => l.trim() === "## Current");
  if (start < 0) return null;
  for (const line of lines.slice(start + 1)) {
    if (line.startsWith("## ")) break;
    if (line.startsWith("- pause_reason:")) return valueOf(line.slice("- pause_reason:".length));
  }
  return null;
}

function statusOf(lines: readonly string[]): RunStatus {
  const line = lines.find((l) => l.startsWith("## Status:"));
  const word = line === undefined ? "" : (/^## Status:\s*([a-z_]+)/.exec(line)?.[1] ?? "");
  return word === "running" || word === "paused" || word === "done" ? word : "unknown";
}

/** The first bytes of a file as text, so a title check never loads a large sidecar. */
function head(path: string, bytes: number): string {
  const fd = openRunFile(path);
  try {
    const buf = Buffer.alloc(bytes);
    const n = readSync(fd, buf, 0, bytes, 0);
    return buf.subarray(0, n).toString("utf8");
  } finally {
    closeSync(fd);
  }
}

/** Parses a run file's text. `undefined` when it is not a run file (no title line first). */
export function parseRunFile(runId: string, text: string): RunFile | undefined {
  const lines = text.split(/\r?\n/);
  const first = lines[0] ?? "";
  if (!first.startsWith(RUN_FILE_TITLE)) return undefined;
  const pause_reason = pauseReasonOf(lines);
  const held = pause_reason === CLAIMED_ELSEWHERE ? heldItemsOf(lines) : [];
  const status = statusOf(lines);
  const stop = setupStopIn(lines, status, pause_reason);
  return { run_id: runId, title: clean(first.slice(RUN_FILE_TITLE.length)), status, current: currentOf(lines), pause_reason, ...(held.length === 0 ? {} : { held }), ...(stop === undefined ? {} : { setup_stop: stop }) };
}

/** Whether `pid` names a live process (`kill -0`: a process we may not signal is alive too). */
function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as { code?: unknown }).code === "EPERM";
  }
}

/** Whether the program a run file in `checkout` names by `pid` runs. When that can't be told, it does. */
function holds(checkout: string, pid: number): boolean {
  try {
    const known = programAt(checkout, pid);
    return known !== undefined && alive(known);
  } catch {
    return true;
  }
}

/**
 * The run lock of `checkout`. Absent (no `meta`) is not held; a `meta` whose `pid`
 * is not a plain positive integer has no holder to wait for, as `run-lock.sh` reads it.
 * A `meta` that cannot be read otherwise is thrown for the caller to fail closed on.
 */
function readLock(checkout: string): RunLock {
  let text: string;
  try {
    text = readRunText(join(checkout, ".supervisor", "run.lock", "meta"));
  } catch (err) {
    const code = (err as { code?: unknown }).code;
    if (code === "ENOENT" || code === "ENOTDIR") return { held: false, pid: null };
    throw err;
  }
  const line = text.split("\n").find((l) => l.startsWith("pid\t"));
  const raw = line === undefined ? "" : line.slice("pid\t".length).trim();
  if (!/^[1-9]\d{0,9}$/.test(raw)) return { held: false, pid: null };
  const pid = Number(raw);
  // `automate:<run_id>`, `automate-lanes:<run_id>` or `automate-closeout:<run_id>`: the run the holder drives.
  const named = text.split("\n").find((l) => l.startsWith("owner\t"))?.slice("owner\t".length).trim().match(/^automate(?:-lanes|-closeout)?:(.+)$/)?.[1];
  return { held: holds(checkout, pid), pid, ...(named === undefined || !isRunId(named) ? {} : { run_id: named }) };
}

/**
 * D122: what one run-folder `.md` file reads as, kept per folder and keyed on the file's `lstat`. Live, 2026-12-16
 * (kernel pid 12570), the main thread stalled 5 to 10 s at a time in `readFileSync` and `lstatSync` (a macOS `sample`:
 * 962 of 1,692 samples, mostly young-generation GC on the run files' text). A replay on a copy of the owner's data dir
 * and checkouts measured why: `readRunState` ran about 4 times a second (the unattended update check per saved
 * project, and the Manager stop wake's `activeRunId` and `resumeComing` per stop, on every 1 s tick), and each call
 * opened all ~1,750 `.md` files of the two Loomwright checkouts and read and parsed every run file (16 MB) again,
 * though almost none had changed: 503 reads in 120 s, 14.1 s of the main thread. Now an unchanged file is read once:
 * every call still `lstat`s each name, so a file Loomwright rewrote (in place or by rename: either moves its ctime, and a
 * rename its inode) is read again on that same call, and no caller ever sees older content than its own `lstat`. Reads only.
 */
type CachedRead = RunFile | "skip" | "run_file_name_unusable" | "run_file_too_large";

interface CacheEntry {
  readonly key: string;
  readonly read: CachedRead;
}

/** At most this many run folders are kept (each checkout is one; a test suite makes thousands); the least recently read goes first. */
const MAX_CACHED_FOLDERS = 64;

const runFileCache = new Map<string, Map<string, CacheEntry>>();

function folderCache(dir: string): Map<string, CacheEntry> {
  // Least recently used goes first: a hit moves the folder to the end of the Map's order, so a checkout read every
  // tick is never evicted by a burst of folders read once (a test suite's temp checkouts, say).
  let cache = runFileCache.get(dir);
  if (cache !== undefined) runFileCache.delete(dir);
  else cache = new Map();
  runFileCache.set(dir, cache);
  for (const old of runFileCache.keys()) {
    if (runFileCache.size <= MAX_CACHED_FOLDERS) break;
    runFileCache.delete(old);
  }
  return cache;
}

/** The names kept for `checkout`'s run folder, sorted. For the tests: the cache is otherwise invisible to a caller. */
export function cachedRunFileNames(checkout: string): string[] {
  return [...(runFileCache.get(join(checkout, ".supervisor", "automate"))?.keys() ?? [])].sort();
}

/**
 * Device, inode, size, and modification and change times to the nanosecond: any write or rename moves one. This
 * assumes the file system keeps nanosecond timestamps, as APFS (the owner's macOS) does. On one with coarser times
 * (HFS+ keeps seconds), a same-size in-place rewrite within the same second would keep the key and read stale until
 * the next change; a rename still moves the inode.
 */
function statKey(st: BigIntStats): string {
  return `${st.dev}:${st.ino}:${st.size}:${st.mtimeNs}:${st.ctimeNs}`;
}

/**
 * Run-folder file `name` in `dir`, through `cache`: `skip` when it is not a run file (a symlink or anything but a
 * regular file is not one Loomwright wrote; neither is a file without the run-file title, or one whose run file has no
 * usable status), else the reason the read fails, else the run. Read again only when its `lstat` changed. Throws what
 * `lstat` or a read throws, for the caller to fail closed on (an entry is kept only once its read succeeded).
 */
function cachedRunFile(cache: Map<string, CacheEntry>, dir: string, name: string): CachedRead {
  const path = join(dir, name);
  const st = lstatSync(path, { bigint: true });
  if (!st.isFile()) {
    cache.delete(name);
    return "skip";
  }
  const key = statKey(st);
  const kept = cache.get(name);
  if (kept !== undefined && kept.key === key) return kept.read;
  const read = readRunFileAt(path, name, st.size);
  cache.set(name, { key, read });
  return read;
}

/**
 * Whether run `runId`'s own file in `checkout` reads `done`: one file, never the whole folder. `false` when it is not
 * done, not there or not readable, so a caller goes on to the full read (`readRunState`).
 */
export function isRunFileDone(checkout: string, runId: string): boolean {
  if (!isRunId(runId)) return false;
  const dir = join(checkout, ".supervisor", "automate");
  try {
    const read = cachedRunFile(folderCache(dir), dir, `${runId}.md`);
    return typeof read === "object" && read.status === "done";
  } catch {
    return false;
  }
}

/** One run-folder file read as `readRunState` always has: the title first, then the name, the size and the text. */
function readRunFileAt(path: string, name: string, size: bigint): CachedRead {
  if (!head(path, RUN_FILE_TITLE.length + 1).startsWith(RUN_FILE_TITLE)) return "skip";
  const runId = name.slice(0, -".md".length);
  if (!isRunId(runId)) return "run_file_name_unusable";
  if (size > BigInt(MAX_RUN_FILE_BYTES)) return "run_file_too_large";
  const run = parseRunFile(runId, readRunText(path));
  // Shared by every later call while the file is unchanged, so no caller may change it.
  return run === undefined ? "skip" : deepFreeze(run);
}

function deepFreeze<T>(value: T): T {
  if (typeof value === "object" && value !== null && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const v of Object.values(value)) deepFreeze(v);
  }
  return value;
}

/**
 * Loomwright's run state in `checkout`: every run file found by its title, and the
 * run lock. A folder that does not exist is no runs; anything else that cannot be
 * read (the folder, a candidate file, an oversize run file, a run file whose name
 * is not a usable run id, the lock) is `{ok: false}` with the reason. Never throws.
 */
export function readRunState(checkout: string, opts: { readonly ps?: PsRead; readonly nowMs?: number } = {}): RunStateRead {
  try {
    const dir = join(checkout, ".supervisor", "automate");
    let names: string[];
    try {
      names = readdirSync(dir).filter((n) => n.endsWith(".md")).sort();
    } catch (err) {
      const code = (err as { code?: unknown }).code;
      if (code !== "ENOENT" && code !== "ENOTDIR") return { ok: false, reason: "run_folder_unreadable" };
      names = [];
    }
    const runs: RunFile[] = [];
    // Each run's lane table rows, and each not-done run's lane states (`readLanesOf`), for the lane pass below.
    const tables = new Map<string, readonly LaneTableRow[]>();
    const kernelStates = new Map<string, ReadonlyMap<string, LaneKernelState>>();
    const laneFiles = new Map<string, ReadonlyMap<string, RunFile>>();
    const tries = new Map<string, ReadonlyMap<string, LanePutOff>>();
    const cache = folderCache(dir);
    // A name no longer in the folder is dropped before any file is read, so an early return (a bad file the loop
    // fails closed on) still leaves the cache no larger than the folder.
    const present = new Set(names);
    for (const name of cache.keys()) if (!present.has(name)) cache.delete(name);
    for (const name of names) {
      const read = cachedRunFile(cache, dir, name);
      if (read === "skip") continue;
      if (read === "run_file_name_unusable" || read === "run_file_too_large") return { ok: false, reason: read };
      const run = read;
      const runId = run.run_id;
      if (run.status === "done") {
        // A done run's table only ties its lane files to it; one that can't be read ties none.
        const table = readLaneTable(checkout, runId);
        if (table !== undefined && table.length > 0) tables.set(runId, table);
        runs.push(run);
        continue;
      }
      // A lane table this cannot read fails the whole read closed: a run whose lanes may be working is never read idle.
      const lanes = readLanesOf(checkout, runId, opts.ps ?? psShared, opts.nowMs ?? Date.now());
      if (lanes === undefined) return { ok: false, reason: "lane_table_unreadable" };
      const table = readLaneTable(checkout, runId);
      if (table === undefined) return { ok: false, reason: "lane_table_unreadable" };
      if (table.length > 0) tables.set(runId, table);
      kernelStates.set(runId, new Map(lanes.states.map((l) => [l.lane, shownLaneState(l)])));
      laneFiles.set(runId, laneFolderFiles(checkout, runId, table, lanes.states));
      const putOff = readLaneTries(checkout, runId, table);
      tries.set(runId, putOff);
      runs.push({ ...run, ...(lanes.live.length === 0 ? {} : { lanes: lanes.live }), ...(lanes.counts === null ? {} : { lane_counts: countsWithTries(lanes.counts, putOff) }) });
    }
    return { ok: true, runs: withoutSettledLanes(withLanes(runs, tables, kernelStates, laneFiles, ownLaneRunId(checkout), tries)), lock: readLock(checkout) };
  } catch {
    return { ok: false, reason: "run_state_unreadable" };
  }
}

/**
 * D97: each unsettled lane's own run file in its lane folder (`<lane path>/.supervisor/automate/<lane run_id>.md`), by
 * lane. Loomwright keeps a converted lane's file there (live: `automate-2026-12-09-005520`'s L16 and L17 read
 * `awaiting_merge` with their PRs while the parent's card read them `stopped` with none). Read only for a row whose lane
 * is not done or abandoned, whose path is inside this run's lanes folder (`isLaneDirOf`), and whose file is a regular
 * file under the size cap that starts with the run-file title. Display data: a file that can't be read is skipped,
 * never a failed read. Reads only.
 */
function laneFolderFiles(checkout: string, parentRunId: string, table: readonly LaneTableRow[], states: readonly { readonly lane: string; readonly state: LaneKernelState }[]): ReadonlyMap<string, RunFile> {
  const out = new Map<string, RunFile>();
  const stateOf = new Map(states.map((l) => [l.lane, l.state]));
  for (const row of table) {
    const state = stateOf.get(row.lane);
    if (row.run_id === null || !isRunId(row.run_id) || state === "done" || state === "abandoned") continue;
    if (!isLaneDirOf(row.path, checkout, parentRunId)) continue;
    const path = join(row.path, ".supervisor", "automate", `${row.run_id}.md`);
    try {
      const st = lstatSync(path);
      if (!st.isFile() || st.size > MAX_RUN_FILE_BYTES) continue;
      const file = parseRunFile(row.run_id, readRunText(path));
      if (file !== undefined) out.set(row.lane, file);
    } catch {
      continue;
    }
  }
  return out;
}

/** D138: an engine-minted lane run id, `automate-YYYY-MM-DD-HHMMSS-L<digits>` (`_resume_lane_skip`'s first test). */
const ENGINE_LANE_ID = /^automate-\d{4}-\d{2}-\d{2}-\d{6}-L\d+$/;
/** D138: any id ending `-L<digits>`, with the parent and the lane as groups. */
const LANE_SUFFIX = /^(.+)-(L\d+)$/;

/** A run file's title run id: the first word after `# Automate Run:` (Loomwright's `_resume_title_run_id`), else its file's id. */
export function titleRunIdOf(run: Pick<RunFile, "run_id" | "title">): string {
  return run.title.trim().split(/\s+/)[0] || run.run_id;
}

/**
 * D138: the run id `<checkout>/.supervisor/lane.json` names (this checkout is that lane, and a lane resumes itself), or
 * `undefined` when there is no such file (or it names no run id). Loomwright's `_resume_lane_own`. A file that is there
 * but can't be read or parsed (a write cut short) is thrown, so `readRunState` fails closed, as `readLock` does: the
 * lane's own run file is never misread as its parent's.
 */
function ownLaneRunId(checkout: string): string | undefined {
  let text: string;
  try {
    text = readRunText(join(checkout, ".supervisor", "lane.json"));
  } catch (err) {
    const code = (err as { code?: unknown }).code;
    if (code === "ENOENT" || code === "ENOTDIR") return undefined;
    throw err;
  }
  const raw = JSON.parse(text) as unknown;
  const id = typeof raw === "object" && raw !== null ? (raw as { run_id?: unknown }).run_id : undefined;
  return typeof id === "string" && id !== "" ? id : undefined;
}

/**
 * D138: Loomwright's resume rule (`_resume_lane_skip`): the parent and lane of `titleId` when it is a lane run id that
 * Loomwright's resume always skips, else `undefined`. A lane id is `<parent>-L<digits>` of a real parent: the parent is
 * engine-minted, or `titleIds` (the folder's other runs' title ids) holds it. A hand-made `nightly-L3` with no `nightly`
 * run beside it is not a lane, and `ownLane` (this checkout's own lane run) never is. Pure.
 */
export function laneByName(titleId: string, titleIds: ReadonlySet<string>, ownLane?: string): { readonly parent_run_id: string; readonly lane: string } | undefined {
  const m = LANE_SUFFIX.exec(titleId);
  if (m === null) return undefined;
  if (ownLane !== undefined && titleId === ownLane) return undefined;
  const parent = m[1] as string;
  if (!ENGINE_LANE_ID.test(titleId) && !titleIds.has(parent)) return undefined;
  return { parent_run_id: parent, lane: m[2] as string };
}

/**
 * D154: `runs` without a lane's own run file whose parent run in the same read is gone for good: `done`, or (through
 * `ignored`, the caller's retired runs) retired. Such a file can still read `running` (a lane that ended without its
 * done stamp: live, `automate-2026-10-20-112616-L2` and `automate-2026-11-01-042119-L9` in the Studio checkout, both
 * parents done for weeks, no process), and every reader that counts `running` would call the workspace live. It is
 * not a run of its own (`lane_of`, single drain) and its parent says the run is over, so no reader sees it. A lane
 * whose parent is absent from the read is kept: nothing here says that run is over. Pure.
 */
export function withoutSettledLanes(runs: readonly RunFile[], ignored: ReadonlySet<string> = new Set()): RunFile[] {
  const over = new Set<string>(ignored);
  for (const run of runs) if (run.status === "done") for (const id of [run.run_id, titleRunIdOf(run)]) over.add(id);
  return runs.filter((run) => run.lane_of === undefined || !over.has(run.lane_of.parent_run_id));
}

/**
 * `runs` with each lane's run file tied to its parent (`lane_of`) and each parent's lanes listed (`lane_runs`). A run
 * is a lane when another run's `.lanes` table names its id in the `run_id` column (Loomwright's own marker), or (D138)
 * when Loomwright's resume rule skips it by its title run id (`laneByName`). Pure.
 */
function withLanes(
  runs: readonly RunFile[],
  tables: ReadonlyMap<string, readonly LaneTableRow[]>,
  kernelStates: ReadonlyMap<string, ReadonlyMap<string, LaneKernelState>>,
  laneFiles: ReadonlyMap<string, ReadonlyMap<string, RunFile>> = new Map(),
  ownLane?: string,
  tries: ReadonlyMap<string, ReadonlyMap<string, LanePutOff>> = new Map(),
): RunFile[] {
  const byId = new Map(runs.map((r) => [r.run_id, r]));
  const parentOf = new Map<string, { parent_run_id: string; lane: string }>();
  for (const [parent, rows] of tables) {
    for (const row of rows) {
      if (row.run_id !== null && row.run_id !== parent && !tables.has(row.run_id)) parentOf.set(row.run_id, { parent_run_id: parent, lane: row.lane });
    }
  }
  const titleIds = new Set(runs.map(titleRunIdOf));
  return runs.map((run) => {
    const lane = parentOf.get(run.run_id) ?? (tables.has(run.run_id) ? undefined : laneByName(titleRunIdOf(run), titleIds, ownLane));
    const rows = tables.get(run.run_id);
    const laneRuns =
      rows === undefined
        ? undefined
        : rows.map((row): RunLane => {
            // The lane's file beside the parent's, else (D97) its own in the lane's folder.
            const file = (row.run_id === null || parentOf.get(row.run_id)?.parent_run_id !== run.run_id ? undefined : byId.get(row.run_id)) ?? laneFiles.get(run.run_id)?.get(row.lane);
            const kernel = kernelStates.get(run.run_id)?.get(row.lane);
            const putOff = tries.get(run.run_id)?.get(row.lane);
            return {
              lane: row.lane,
              run_id: row.run_id === null ? null : clean(row.run_id),
              item: valueOf(file?.current?.item ?? row.item ?? undefined),
              state: clean(file === undefined ? (kernel ?? row.state ?? "unknown") : file.status === "done" ? "done" : (file.current?.status ?? file.status)),
              pr: file?.current?.pr ?? null,
              ...(putOff === undefined ? {} : { put_off: putOff }),
              ...(file?.setup_stop === undefined || kernel !== "stopped" ? {} : { setup_stop: file.setup_stop }),
            };
          });
    return { ...run, ...(lane === undefined ? {} : { lane_of: lane }), ...(laneRuns === undefined ? {} : { lane_runs: laneRuns }) };
  });
}

/** `<owner>/<repo>` and the number of a GitHub pull request URL, or `undefined`. */
export function parsePullUrl(url: string | null): { readonly repo: string; readonly number: number } | undefined {
  if (url === null) return undefined;
  const m = /^https:\/\/github\.com\/([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)\/pull\/([1-9]\d{0,9})$/.exec(url);
  return m === null ? undefined : { repo: `${m[1] as string}/${m[2] as string}`, number: Number(m[3]) };
}

/**
 * `live` when a run file reads `running`, the run lock's holder is alive, or a run has
 * lanes in flight (a second run is refused each way: single drain); else `parked`
 * when a paused run's current item is not done; else `idle`. Parked items are
 * listed in every case.
 */
export function summarizeRuns(read: Extract<RunStateRead, { ok: true }>): RunSummary {
  const running = read.runs.find((r) => r.status === "running");
  const parked: ParkedItem[] = [];
  for (const run of read.runs) {
    const cur = run.current;
    // A lane's own run file is its parent's, never a parked item of its own (a Resume or merge of it would drain beside the coordinator).
    if (run.lane_of !== undefined) continue;
    if (run.status !== "paused" || cur === null || cur.status === "done" || cur.status === "running") continue;
    parked.push({
      run_id: run.run_id,
      item: cur.item,
      status: cur.status,
      pr: cur.pr,
      pr_number: parsePullUrl(cur.pr)?.number ?? null,
      branch: cur.branch,
      reason: cur.pause_reason,
      ready_sha: cur.ready_sha,
      ready_at: cur.ready_at,
      lane_runs: run.lane_runs ?? [],
    });
  }
  const laned = read.runs.find((r) => lanesInFlight(r).length > 0);
  if (running !== undefined || read.lock.held || laned !== undefined) return { state: "live", run_id: running?.run_id ?? laned?.run_id ?? null, parked };
  return { state: parked.length > 0 ? "parked" : "idle", run_id: null, parked };
}

/**
 * A run the owner's Resume shows and acts on (23j, 23l): a `paused` run file, or
 * a stranded one (`stranded: true`): its file still reads `running` while the
 * run lock has no live holder, because the session that ran it ended mid-item.
 * A `running` parallel run whose coordinator ended while its lanes go on is listed
 * too, never stranded: `lanes` names them, and nothing may resume, retire or
 * discard it until they settle (`resumeWouldDoubleDrain`).
 */
export interface PausedRun {
  readonly run_id: string;
  readonly title: string;
  readonly pause_reason: string | null;
  /** The current item's path, or `null` when the run paused before it picked one. */
  readonly item: string | null;
  readonly pr: string | null;
  readonly stranded: boolean;
  /** The run's lanes in flight; `[]` when none. Non-empty means the run is going, not stranded or paused for good. */
  readonly lanes: readonly LiveLane[];
  /** Every lane of the run counted by where it stands, or `null` when it has none (a sequential run). */
  readonly lane_counts: LaneCounts | null;
  /** Every lane of a parallel run (`RunLane`: lane, state, PR), shown as rows in the run's own card; `[]` for none. */
  readonly lane_runs: readonly RunLane[];
  /**
   * D97: the run's lanes that are neither in flight (`lanes`) nor done nor abandoned, each with its row's state
   * (`awaiting_merge`, `stopped`, …): parked, waiting on the run's coordinator. With any, the run is a parallel run
   * between its coordinator's turns, never `stranded`; its Resume is that coordinator's `--resume`.
   */
  readonly parked_lanes: readonly { readonly lane: string; readonly state: string }[];
  /** D298: only while every item it has left is in another run: which run has what, and what that run is doing. */
  readonly held_elsewhere?: HeldElsewhere;
  /** D304: only while Loomwright stopped the run itself for its setup (`lane_runs` says it for a lane). */
  readonly setup_stop?: SetupStop;
}

/**
 * Whether `run` is stranded (23l, D97): its file reads `running`, no lane is in flight and none is parked, so its session
 * ended mid-item. The one rule Resume's list (`pausedRuns`) and the Loomwright update's waiting runs (`updateCheck`)
 * share. The run lock is the caller's check: a live holder means the run is running, never stranded. Pure.
 */
export function isStranded(run: Pick<RunFile, "status" | "lanes" | "lane_runs">): boolean {
  return run.status === "running" && lanesInFlight(run).length === 0 && parkedLanesOf(run).length === 0;
}

/** The lanes of `run` neither in flight, done nor abandoned, with their row's state (D97). Pure. */
export function parkedLanesOf(run: Pick<RunFile, "lanes" | "lane_runs">): { readonly lane: string; readonly state: string }[] {
  const live = new Set(lanesInFlight(run).map((l) => l.lane));
  return (run.lane_runs ?? []).filter((l) => !live.has(l.lane) && l.state !== "done" && l.state !== "abandoned").map((l) => ({ lane: l.lane, state: l.state }));
}

/**
 * Every run in `read` the owner may resume, in run-id order: each `paused` run
 * file, whether or not it names a current item (`summarizeRuns` lists only those
 * that do), and, only while the run lock has no live holder, each `running` one
 * (23l: stranded). A live holder means the run is running, so it is never listed
 * then. A `running` run with lanes in flight is listed with them and
 * `stranded: false`: its coordinator ended, its lanes did not. So is one whose
 * lanes are parked (`parked_lanes`, D97): they wait on its coordinator. Whether a kernel
 * session is still starting it is the caller's check.
 */
export function pausedRuns(read: Extract<RunStateRead, { ok: true }>): PausedRun[] {
  return read.runs
    // A lane's own run file is listed as a row of its parent's card, never as a run to resume or retire itself.
    .filter((r) => r.lane_of === undefined)
    .filter((r) => r.status === "paused" || (r.status === "running" && !read.lock.held))
    .map((r) => {
      const held = heldElsewhere(r, read, isStranded);
      return { ...pausedRunOf(r, isStranded(r)), ...(held === undefined ? {} : { held_elsewhere: held }) };
    });
}

/**
 * D196: the `running` run the run lock's live holder drives, or `undefined`. `pausedRuns` leaves it out, because nothing
 * may resume, retire or discard it, so it is read apart: only for showing that it works. The lock's owner label names
 * the run; a lock that names none (another command's) says nothing about a run file that reads `running`.
 */
export function goingRun(read: Extract<RunStateRead, { ok: true }>): PausedRun | undefined {
  if (!read.lock.held) return undefined;
  const run = read.runs.find((r) => r.run_id === read.lock.run_id && r.status === "running" && r.lane_of === undefined);
  return run === undefined ? undefined : pausedRunOf(run, false);
}

function pausedRunOf(r: RunFile, stranded: boolean): PausedRun {
  return {
    run_id: r.run_id,
    title: r.title,
    pause_reason: r.pause_reason,
    item: r.current?.item ?? null,
    pr: r.current?.pr ?? null,
    stranded,
    lanes: lanesInFlight(r),
    lane_counts: r.lane_counts ?? null,
    lane_runs: r.lane_runs ?? [],
    parked_lanes: parkedLanesOf(r),
    ...(r.setup_stop === undefined || (r.status === "running" && !stranded) ? {} : { setup_stop: r.setup_stop }),
  };
}

/**
 * Whether resuming `runId` would start a second drain (23l): the run lock has a
 * live holder, another run file reads `running`, or any run, this one included,
 * has lanes in flight (a parallel run's coordinator ended while its lanes go on:
 * a resume, retire or discard would act under them). Unlike `summarizeRuns`, the
 * run's own `running` status does not count: with no live holder and no lane in
 * flight it is stranded, and resuming it is how it continues.
 */
export function resumeWouldDoubleDrain(read: Extract<RunStateRead, { ok: true }>, runId: string, opts: ResumeAs = {}): boolean {
  return read.lock.held || read.runs.some((r) => (r.status === "running" && r.run_id !== runId) || (lanesInFlight(r).length > 0 && !(opts.coordinator === true && r.run_id === runId)));
}

/**
 * How a resume is asked for. `coordinator: true` is the kernel's coordinator wake (D63): the run's own coordinator
 * resumed to handle its lanes' events, which Loomwright's lane protocol does on every `/automate --resume <run_id>`
 * while the lanes run (`skills/automate-loop/lanes.md` per-wave loop step 8). Its own lanes in flight are then not a
 * second drain; a held lock, another `running` run and another run's lanes still are.
 */
export interface ResumeAs {
  readonly coordinator?: boolean;
}

/**
 * Why resuming `runId` would start a second drain, as the launch and the run queue word it, or `undefined` when it
 * would not: `run_live: run lock held`, `lanes_running: <run_id> (L1 awaiting_input, …)` (a run's lanes in flight, no
 * lock held), or `run_live: <run_id>` (another run file reads `running`).
 */
export function doubleDrainReason(read: Extract<RunStateRead, { ok: true }>, runId: string, opts: ResumeAs = {}): string | undefined {
  if (!resumeWouldDoubleDrain(read, runId, opts)) return undefined;
  if (read.lock.held) return "run_live: run lock held";
  const laned = opts.coordinator === true ? runWithLanes({ ...read, runs: read.runs.filter((r) => r.run_id !== runId) }) : runWithLanes(read);
  if (laned !== undefined) return `lanes_running: ${laned.run_id} (${laned.lanes.map((l) => `${l.lane} ${l.state}`).join(", ")})`;
  const other = read.runs.find((r) => r.status === "running" && r.run_id !== runId);
  return `run_live: ${other?.run_id ?? "run lock held"}`;
}

/** The first run in `read` with lanes in flight, and those lanes, or `undefined`. */
export function runWithLanes(read: Extract<RunStateRead, { ok: true }>): { readonly run_id: string; readonly lanes: readonly LiveLane[] } | undefined {
  const run = read.runs.find((r) => lanesInFlight(r).length > 0);
  return run === undefined ? undefined : { run_id: run.run_id, lanes: lanesInFlight(run) };
}

/**
 * The text of every run file in `checkout` (found by its title, a regular file
 * no larger than `MAX_RUN_FILE_BYTES`), for a caller that only needs to know
 * whether a run names a path (23i). A folder that does not exist is none; any
 * other failure throws, so a caller fails closed.
 */
export function runFileTexts(checkout: string): string[] {
  const dir = join(checkout, ".supervisor", "automate");
  let names: string[];
  try {
    names = readdirSync(dir).filter((n) => n.endsWith(".md"));
  } catch (err) {
    const code = (err as { code?: unknown }).code;
    if (code === "ENOENT" || code === "ENOTDIR") return [];
    throw err;
  }
  const texts: string[] = [];
  for (const name of names) {
    const path = join(dir, name);
    const st = lstatSync(path);
    if (!st.isFile() || !head(path, RUN_FILE_TITLE.length + 1).startsWith(RUN_FILE_TITLE)) continue;
    if (st.size > MAX_RUN_FILE_BYTES) throw new Error(`run_file_too_large: ${name}`);
    texts.push(readRunText(path));
  }
  return texts;
}
