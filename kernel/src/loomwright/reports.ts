// The Loomwright cockpit's reports engine (lc-2, D53): the kernel runs each report the active install resolves
// (`resolveCockpitContract(...).reports`) itself, as a plain read-only subprocess, never a Claude session.
//
// - A run executes the report's script by its exact path under the install (`isInsideResolved`, which follows
//   symlinks, admits it; nothing from a charter, a playbook or a report's output names a program), with `bash`, the
//   workspace as its cwd, the contract's host switch on (`<env>=1`, `<state_dir_env>` a kernel-owned state dir under
//   the data dir) and no credential variable, a timeout of `typical_seconds × 3` clamped to [60 s, 600 s] (600 s when
//   the source does not say), and stdout bounded to `REPORT_MAX_OUTPUT_BYTES`.
// - One run per workspace and report: a second refresh while one runs joins it (no second process).
// - D155: at most `REPORT_RUN_CONCURRENCY` report runs go on at once in this kernel, across every workspace; the rest
//   wait their turn (in order, a refresh that names its reports ahead of a whole-workspace one) and count as running.
//   A run's `started_at` is when it got its turn. A `timeout` row is retried by the due work (`runDueReportRetries`)
//   `REPORT_RETRY_BASE_MS × 2^n` after it finished, at most `REPORT_RETRY_MAX` times, and not while Loomwright's own
//   `machine-load` report reads `busy` or `overloaded`; a `failed` or `unreadable` row is never retried.
// - A good run's JSON is written atomically (temp file + rename, `writeFileAtomic`) to
//   `<dataDir>/loomwright-reports/<workspace_id>/<report>.json` and its `loomwright_report_results` row reads `ok`. A
//   run that exits non-zero is `failed`, one that hits the timeout is `timeout`, and one that prints what is not JSON
//   (or JSONL), prints too much, or answers a top-level `error` is `unreadable`; each with a one-line reason clipped to
//   `LOOMWRIGHT_REPORT_REASON_MAX`. A failed run never clears `result_path`: the last good body is served as stale,
//   never replaced by nothing.
// - A report the source marks `host_mode_safe: false`, or one the host-mode probe found writing to the checkout
//   (`HOST_MODE_UNSAFE_REPORTS`, by exact Loomwright version), is never run.
// - Signals (a JSON pointer and an op) are evaluated against each report's last good body (`evaluateSignals`).
// - Scheduled refresh is off by default (invariant 1: the kernel ships no interval). The owner sets a per-workspace
//   interval (whole minutes, at least 5) stored in the owner-only inspectable file `<dataDir>/config/
//   loomwright-schedules.json` (`config/` is protected from every session's file tools, `PROTECTED_DATA_DIRS`); an
//   entry whose `path` is not the saved workspace's path is ignored, so a reused workspace id never inherits one.
//   `runDueReportRefreshes` is the console due work's body: it skips everything while the kill switch is engaged and
//   every workspace that reads `missing` or `unreadable`.
//
// Every value a report prints is untrusted data (invariant 3): it is parsed as JSON, its strings clipped
// (`untrustedReportValue`), and never run, followed or rendered as markup.
//
// The engine functions take their dependencies injected (store, clock, install settings, runner), the
// `attempt-leftovers.ts` `JanitorRunner` idiom, so the console part (CLI-safe) and the kernel register one set. This
// module's value imports are CLI-safe leaves: `node:*`, the Loomwright adapter (`./active-install.js`,
// `./cockpit-contract.js`, `./bounded-read.js`), `../protected-paths.js`, `../auth/credential-env.js`,
// `../automate/text-rules.js`, `../api/kill-switch.js`, `../approvals/store.js` (`canonicalJson`), `../tools/handoff.js`
// and the migration's constant: never the Agent SDK, the session manager or `kernel.ts`
// (`kernel/test/feature-seams.test.ts` pins the console graph).
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { isKillSwitchEngaged } from "../api/kill-switch.js";
import { canonicalJson } from "../approvals/store.js";
import { stripCredentialEnv } from "../auth/credential-env.js";
import type { BaseEnv, ChildEnv } from "../auth/types.js";
import { UNSAFE_BODY_CHARS, oneLine } from "../automate/text-rules.js";
import type { LoomwrightInstallSettings } from "../loop/types.js";
import { isInsideResolved } from "../protected-paths.js";
import { LOOMWRIGHT_REPORT_REASON_MAX } from "../store/migrations/027_loomwright_cockpit.js";
import type { Store } from "../store/store.js";
import { writeFileAtomic } from "../tools/handoff.js";
import { execWork } from "../sessions/work-user.js";
import { resolveLoomwrightInstall } from "./active-install.js";
import { readBounded } from "./bounded-read.js";
import { resolveInstallCockpit } from "./pin-adoption.js";
import type { CockpitReport, CockpitSignal, CockpitSignalResolve, CockpitSource, ResolvedCockpitContract, SignalSeverity } from "./cockpit-contract.js";
import type { LoomwrightContract, LoomwrightHostSwitch } from "./contract.js";
import { sinceWrite } from "../store/since-write.js";

// ---- Constants ------------------------------------------------------------------------------------------------------

/** Where the good report bodies live, under the data dir: `<dir>/<workspace_id>/<report>.json`. */
export const LOOMWRIGHT_REPORTS_DIR = "loomwright-reports";

/** The owner's per-workspace refresh intervals, under the data dir (absent: every schedule off, the default). */
export const LOOMWRIGHT_SCHEDULES_FILE = join("config", "loomwright-schedules.json");

/** The host-mode state dirs report runs use, under the data dir: `<dir>/<workspace_id>` (beside the sessions' ones). */
export const LOOMWRIGHT_REPORTS_STATE_DIR = join("loomwright-state", "reports");

/** A report run's shortest timeout (60 s): a clamp on `typical_seconds × 3`, not a default. */
export const REPORT_MIN_TIMEOUT_MS = 60_000;
/** A report run's longest timeout (600 s), and the timeout of a report whose `typical_seconds` is unknown. */
export const REPORT_MAX_TIMEOUT_MS = 600_000;

/**
 * D155: the most report runs that go on at once in one kernel, across every workspace (a mechanism bound, invariant 1:
 * it decides nothing about what a report means). Live case 2026-12-18: nine reports started together under load ~144,
 * and two timed out.
 */
export const REPORT_RUN_CONCURRENCY = 3;

/** D155: a timed-out report's first automatic retry is due this long after the run finished; each later one doubles. */
export const REPORT_RETRY_BASE_MS = 10 * 60_000;
/** D155: the most automatic retries of one timed-out report (10, 20 and 40 minutes after); then it waits for a refresh. */
export const REPORT_RETRY_MAX = 3;
/** D155: while the machine reads busy, a due retry waits this long before it looks again (no try is spent). */
export const REPORT_RETRY_BUSY_WAIT_MS = 5 * 60_000;
/** D155: Loomwright's own load report, whose `state` gates a retry (`ok` only). */
export const MACHINE_LOAD_REPORT = "machine-load";

/** The most stdout a report run may print; more is `unreadable`. */
export const REPORT_MAX_OUTPUT_BYTES = 8 * 1024 * 1024;

/** The largest result file read back (the normalised JSON of a bounded stdout, plus slack for JSONL's brackets). */
const RESULT_FILE_MAX_BYTES = REPORT_MAX_OUTPUT_BYTES + 1024;

/** A finished run's status (`loomwright_report_results.status`, closed in SQL by migration 27). */
export const REPORT_STATUSES = ["ok", "failed", "timeout", "unreadable"] as const;
export type ReportStatus = (typeof REPORT_STATUSES)[number];

/** The shortest refresh interval the owner may set, in whole minutes. */
export const MIN_SCHEDULE_MINUTES = 5;
/** The longest accepted interval (ten years): a validity bound for the date math, not a default. */
export const MAX_SCHEDULE_MINUTES = 5_256_000;

/** A report name usable as one file name: no separator, no leading dot, so no traversal. */
const REPORT_FILE_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

/** The longest string a cached report value keeps (clipped with `…`). */
export const REPORT_STRING_MAX = 2_000;
/** The most entries an array or object of a cached report value keeps. */
export const REPORT_COLLECTION_MAX = 2_000;
/** The deepest nesting a cached report value keeps; deeper values read as `null`. */
export const REPORT_DEPTH_MAX = 32;

/**
 * The reports the host-mode probe found writing to the checkout, by exact Loomwright version: never run, whatever the
 * source says. A report the contract marks `host_mode_safe: false` is never run either. 18.3.0: every pinned report's
 * own header says it writes nothing to the checkout (`build-feature-scorecard.sh`, `build-loop-evidence.sh`: "writes
 * nothing"; `curation-status.sh`: "NEVER writes config.json"), so the set is empty until the probe
 * (`docs/evidence/lc-2-cockpit-engine.md`) records one with `git status --porcelain` before and after.
 */
export const HOST_MODE_UNSAFE_REPORTS: Readonly<Record<string, readonly string[]>> = Object.freeze({
  "18.3.0": Object.freeze([]),
  // 18.7.1: the same report scripts, run on a real workspace, left `git status --porcelain --ignored` unchanged.
  "18.7.1": Object.freeze([]),
  // 18.11.0: each report, run on a real workspace, left `git status --porcelain --ignored` unchanged.
  "18.11.0": Object.freeze([]),
  // 18.11.4: each report, run on a real workspace, left `git status --porcelain --ignored` unchanged. The janitor
  // report runs `finalize-empty --check` for its new `runfin` row, which returns before the run lock and writes nothing.
  "18.11.4": Object.freeze([]),
});

// ---- Small pure helpers ---------------------------------------------------------------------------------------------

/** `text` as one line, clipped to `LOOMWRIGHT_REPORT_REASON_MAX` characters (the column refuses a longer one). */
export function clipReportReason(text: string): string {
  const line = oneLine(text);
  return line.length > LOOMWRIGHT_REPORT_REASON_MAX ? `${line.slice(0, LOOMWRIGHT_REPORT_REASON_MAX - 1)}…` : line;
}

/**
 * A report run's timeout: `typical_seconds × 3`, clamped to [`REPORT_MIN_TIMEOUT_MS`, `REPORT_MAX_TIMEOUT_MS`];
 * `REPORT_MAX_TIMEOUT_MS` when the source does not say (`null`) or says something that is not a non-negative number.
 */
export function reportTimeoutMs(typicalSeconds: number | null): number {
  if (typicalSeconds === null || !Number.isFinite(typicalSeconds) || typicalSeconds < 0) return REPORT_MAX_TIMEOUT_MS;
  return Math.min(REPORT_MAX_TIMEOUT_MS, Math.max(REPORT_MIN_TIMEOUT_MS, typicalSeconds * 3 * 1000));
}

/**
 * Whether `report` must never run under Loomwright `pluginVersion`: its source marks it `host_mode_safe: false`, or
 * the probe-found set (`unsafe`, default `HOST_MODE_UNSAFE_REPORTS`) names it for that exact version.
 */
export function isHostModeUnsafe(report: Pick<CockpitReport, "name" | "host_mode_safe">, pluginVersion: string, unsafe: Readonly<Record<string, readonly string[]>> = HOST_MODE_UNSAFE_REPORTS): boolean {
  if (report.host_mode_safe === false) return true;
  const listed = Object.hasOwn(unsafe, pluginVersion) ? unsafe[pluginVersion] : undefined;
  return listed !== undefined && listed.includes(report.name);
}

/**
 * A report subprocess's environment: `base` without any credential or billing-routing variable
 * (`stripCredentialEnv`) and without the host-switch names (the kernel owns those two), then the host switch on:
 * `<env>=1` and `<state_dir_env>=<stateDir>`. Never mutates `base`.
 */
export function reportEnv(base: BaseEnv, hostSwitch: Pick<LoomwrightHostSwitch, "env" | "state_dir_env">, stateDir: string): ChildEnv {
  const env = stripCredentialEnv(base);
  delete env[hostSwitch.env];
  delete env[hostSwitch.state_dir_env];
  return { ...env, [hostSwitch.env]: "1", [hostSwitch.state_dir_env]: stateDir };
}

/** The relative result path of `report` for workspace `workspaceId` (under the data dir). */
export function reportResultPath(workspaceId: number, report: string): string {
  return join(LOOMWRIGHT_REPORTS_DIR, String(workspaceId), `${report}.json`);
}

/**
 * A report's stdout as one JSON value, or why it can't be read: a JSON document; else JSONL (every non-empty line a
 * JSON value) as the array of its lines; else unreadable. A top-level object with a non-null `error` (Loomwright's "no
 * `jq`" answer, for one) is unreadable with that error as the reason; `"error": null` is no error (18.3.0's
 * `build-feature-scorecard.sh --json` prints it on every good run: the lc-2 host-mode probe). Pure.
 */
export function parseReportOutput(out: string): { readonly ok: true; readonly body: unknown } | { readonly ok: false; readonly reason: string } {
  if (out.trim() === "") return { ok: false, reason: "empty output" };
  let body: unknown;
  try {
    body = JSON.parse(out);
  } catch {
    const lines = out.split("\n").filter((l) => l.trim() !== "");
    const parsed: unknown[] = [];
    for (const line of lines) {
      try {
        parsed.push(JSON.parse(line));
      } catch {
        return { ok: false, reason: "output is not JSON" };
      }
    }
    body = parsed;
  }
  if (typeof body === "object" && body !== null && !Array.isArray(body) && Object.hasOwn(body, "error") && (body as Record<string, unknown>).error !== null) {
    const error = (body as Record<string, unknown>).error;
    return { ok: false, reason: `report error: ${typeof error === "string" ? error : JSON.stringify(error) ?? "error"}` };
  }
  return { ok: true, body };
}

/**
 * `value` (parsed report JSON) as untrusted data the console can serve: every string (keys included) on one line
 * without control or bidi characters (`\n` and `\t` kept) and clipped to `REPORT_STRING_MAX`; arrays and objects cut
 * to `REPORT_COLLECTION_MAX` entries; nesting deeper than `REPORT_DEPTH_MAX` read as `null`. A new value; pure.
 */
export function untrustedReportValue(value: unknown, depth = 0): unknown {
  if (typeof value === "string") return clipString(value);
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value === "boolean" || value === null) return value;
  if (depth >= REPORT_DEPTH_MAX) return null;
  if (Array.isArray(value)) return value.slice(0, REPORT_COLLECTION_MAX).map((v) => untrustedReportValue(v, depth + 1));
  if (typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(value).slice(0, REPORT_COLLECTION_MAX)) {
      // A plain own data property: `__proto__` as a key is just a key, never the prototype.
      Object.defineProperty(out, clipString(key), { value: untrustedReportValue((value as Record<string, unknown>)[key], depth + 1), enumerable: true, writable: true, configurable: true });
    }
    return out;
  }
  return null;
}

function clipString(text: string): string {
  const clean = text.replace(UNSAFE_BODY_CHARS, " ");
  return clean.length > REPORT_STRING_MAX ? `${clean.slice(0, REPORT_STRING_MAX - 1)}…` : clean;
}

// ---- The runner ---------------------------------------------------------------------------------------------------

/** What a report run is given besides its script, args and cwd. */
export interface ReportRunOptions {
  readonly env: ChildEnv;
  readonly timeoutMs: number;
  readonly maxBytes: number;
}

/**
 * Runs a report script; injectable for tests (the `JanitorRunner` idiom plus env, timeout and bound). Resolves
 * stdout; rejects on a non-zero exit (with `stderr`), a timeout (`killed` / `signal`) or stdout over `maxBytes`
 * (`code: "ERR_CHILD_PROCESS_STDIO_MAXBUFFER"`), the shape `execFile` rejects with.
 */
export type ReportRunner = (script: string, args: readonly string[], cwd: string, options: ReportRunOptions) => Promise<string>;

/** The real runner: `bash <script> <args>` in `cwd`, with `options.env`, `options.timeoutMs` and `options.maxBytes`. */
export const runReportScript: ReportRunner = (script, args, cwd, options) =>
  new Promise((done, fail) => {
    execWork(
      "bash",
      [script, ...args],
      { cwd, env: options.env, encoding: "utf8", timeout: options.timeoutMs, maxBuffer: options.maxBytes, killSignal: "SIGTERM" },
      (err, stdout, stderr) => (err === null ? done(stdout) : fail(Object.assign(err, { stderr }))),
    );
  });

/** A rejected run's status and one-line reason. */
function runFailure(err: unknown, maxBytes: number): { readonly status: ReportStatus; readonly reason: string } {
  const e = (typeof err === "object" && err !== null ? err : {}) as { killed?: unknown; signal?: unknown; code?: unknown; stderr?: unknown; message?: unknown };
  if (e.code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER") return { status: "unreadable", reason: `output larger than ${maxBytes} bytes` };
  if (e.killed === true || e.signal === "SIGTERM" || e.signal === "SIGKILL") return { status: "timeout", reason: "timed out" };
  const line = typeof e.stderr === "string" ? e.stderr.split("\n").find((l) => l.trim() !== "") : undefined;
  const exit = typeof e.code === "number" ? `exit ${e.code}` : undefined;
  const text = line ?? (typeof e.message === "string" ? e.message : String(err));
  return { status: "failed", reason: clipReportReason(exit === undefined ? text : `${exit}: ${text}`) };
}

// ---- Rows ---------------------------------------------------------------------------------------------------------

/** One `loomwright_report_results` row. */
export interface ReportResultRow {
  readonly workspace_id: number;
  readonly report: string;
  readonly source: CockpitSource;
  readonly plugin_version: string;
  readonly started_at: string;
  readonly finished_at: string | null;
  readonly status: ReportStatus;
  readonly reason: string | null;
  /** The last good body, relative to the data dir; kept when a later run fails. */
  readonly result_path: string | null;
}

const ROW_COLUMNS = "workspace_id, report, source, plugin_version, started_at, finished_at, status, reason, result_path";

/** Every result row of `workspaceId`, by report name. */
export function readReportResults(store: Store, workspaceId: number): ReportResultRow[] {
  const rows: readonly ReportResultRow[] = sinceWrite(store, `report-results:${workspaceId}`, () =>
    store.prepare<[number], ReportResultRow>(`SELECT ${ROW_COLUMNS} FROM loomwright_report_results WHERE workspace_id = ? ORDER BY report`).all(workspaceId),
  );
  return [...rows];
}

/** A saved workspace as the engine needs it. */
export interface ReportWorkspace {
  readonly id: number;
  /** Absolute and resolved, as saved (`saved_workspaces.path`). */
  readonly path: string;
}

/** Whether `workspace` is still saved with the same path (a removed or reused id is not). */
function stillSaved(store: Store, workspace: ReportWorkspace): boolean {
  const path = store.prepare<[number], string>("SELECT path FROM saved_workspaces WHERE id = ?").pluck().get(workspace.id);
  return path === workspace.path;
}

interface Finished {
  readonly status: ReportStatus;
  readonly reason: string | null;
  /** Set only by a good run; a failed run keeps the row's `result_path`. */
  readonly resultPath?: string;
}

/**
 * Mark an existing row as running (migration 27: `finished_at` null while it runs): `started_at` set, its status,
 * reason and `result_path` kept, so the last good body stays served. A first run has no row yet (the status column
 * takes no "running" value), and its row is written when it ends.
 */
function markStarted(store: Store, workspaceId: number, report: string, startedAt: string): void {
  store.prepare<[string, number, string]>("UPDATE loomwright_report_results SET started_at = ?, finished_at = NULL WHERE workspace_id = ? AND report = ?").run(startedAt, workspaceId, report);
}

/** Upsert a finished run's row. A failed run leaves `result_path` as it was (stale, never nothing). */
function recordRun(store: Store, workspaceId: number, report: CockpitReport & { readonly source: CockpitSource }, pluginVersion: string, startedAt: string, finishedAt: string, run: Finished): void {
  store
    .prepare<[number, string, string, string, string, string, string, string | null, string | null]>(
      `INSERT INTO loomwright_report_results (workspace_id, report, source, plugin_version, started_at, finished_at, status, reason, result_path)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (workspace_id, report) DO UPDATE SET
         source = excluded.source, plugin_version = excluded.plugin_version, started_at = excluded.started_at,
         finished_at = excluded.finished_at, status = excluded.status, reason = excluded.reason,
         result_path = COALESCE(excluded.result_path, loomwright_report_results.result_path)`,
    )
    .run(workspaceId, report.name, report.source, pluginVersion, startedAt, finishedAt, run.status, run.reason === null ? null : clipReportReason(run.reason), run.resultPath ?? null);
}

// ---- Refresh --------------------------------------------------------------------------------------------------------

/** The install a workspace's reports run from. */
export interface ReportInstall {
  readonly installPath: string;
  readonly contract: LoomwrightContract;
}

/** What the engine reads from outside; every field but `store` and `now` has a default. */
export interface ReportsDeps {
  readonly store: Store;
  /** The kernel clock. */
  readonly now: () => Date;
  /** The kernel's Loomwright install settings (`configured`, `installedPluginsPath`). */
  readonly loomwright?: LoomwrightInstallSettings;
  /** The install for a workspace; default `resolveLoomwrightInstall` with the workspace as `projectPath`. Throws when none resolves. */
  readonly resolveInstall?: (workspacePath: string) => ReportInstall;
  /** Default `runReportScript`. */
  readonly run?: ReportRunner;
  /** The environment a run's env is built from (`reportEnv`); default `process.env`. */
  readonly baseEnv?: BaseEnv;
  /** Default `HOST_MODE_UNSAFE_REPORTS`. */
  readonly unsafeReports?: Readonly<Record<string, readonly string[]>>;
  /** One line per unexpected engine error (a run whose row could not be written); default stderr. */
  readonly warn?: (line: string) => void;
  /** D155: the most runs at once in this kernel; default `REPORT_RUN_CONCURRENCY`. */
  readonly concurrency?: number;
}

/** Why a refresh started nothing. */
export const REFRESH_REFUSALS = ["loomwright_unavailable", "no_host_switch", "unknown_report"] as const;
export type RefreshRefusal = (typeof REFRESH_REFUSALS)[number];

/** Why a named (or resolved) report was not run. */
export type RefreshSkip = "host_mode_unsafe" | "unsafe_name";

export type RefreshAnswer =
  | {
      readonly ok: true;
      /** Reports whose run this refresh started. */
      readonly started: readonly string[];
      /** Reports already running, which this refresh joined (no second process). */
      readonly joined: readonly string[];
      readonly skipped: readonly { readonly report: string; readonly reason: RefreshSkip }[];
      /** Settles (never rejects) once every started and joined run has finished and been recorded. */
      readonly done: Promise<void>;
    }
  | { readonly ok: false; readonly error: RefreshRefusal; readonly message: string };

/** The runs in flight, per store: `<workspace_id>\0<report>` → the run's promise. */
const IN_FLIGHT = new WeakMap<Store, Map<string, Promise<void>>>();

function inFlightOf(store: Store): Map<string, Promise<void>> {
  let map = IN_FLIGHT.get(store);
  if (map === undefined) {
    map = new Map();
    IN_FLIGHT.set(store, map);
  }
  return map;
}

const flightKey = (workspaceId: number, report: string): string => `${workspaceId}\0${report}`;

/** D155: the report runs going on now and those waiting their turn, per store (one kernel). */
interface RunQueue {
  active: number;
  readonly waiting: (() => void)[];
}
const RUN_QUEUES = new WeakMap<Store, RunQueue>();

function runQueueOf(store: Store): RunQueue {
  let queue = RUN_QUEUES.get(store);
  if (queue === undefined) {
    queue = { active: 0, waiting: [] };
    RUN_QUEUES.set(store, queue);
  }
  return queue;
}

/** The waiting turns of refreshes that named their reports (they go ahead of whole-workspace ones). */
const NAMED = new WeakSet<() => void>();

function boundOf(deps: Pick<ReportsDeps, "concurrency">): number {
  const n = deps.concurrency ?? REPORT_RUN_CONCURRENCY;
  return Number.isInteger(n) && n >= 1 ? n : REPORT_RUN_CONCURRENCY;
}

/**
 * Run `start` when a seat is free: at once (synchronously) when fewer than the bound run now, else when a run ends.
 * `front` waits ahead of every whole-workspace refresh already waiting. The seat is given back when `start` settles.
 */
function withSeat(deps: ReportsDeps, front: boolean, start: () => Promise<void>): Promise<void> {
  const queue = runQueueOf(deps.store);
  const go = (): Promise<void> =>
    start().finally(() => {
      queue.active -= 1;
      const next = queue.waiting.shift();
      if (next !== undefined) {
        queue.active += 1;
        next();
      }
    });
  if (queue.active < boundOf(deps)) {
    queue.active += 1;
    return go();
  }
  return new Promise<void>((done) => {
    const turn = (): void => void go().then(done, done);
    if (front) {
      // Ahead of the whole-workspace runs, behind earlier named ones (FIFO among the named).
      const at = queue.waiting.findIndex((w) => !NAMED.has(w));
      NAMED.add(turn);
      if (at === -1) queue.waiting.push(turn);
      else queue.waiting.splice(at, 0, turn);
    } else {
      queue.waiting.push(turn);
    }
  });
}

/** D155: how many report runs go on now and wait their turn in this kernel. */
export function reportRunLoad(store: Store): { readonly running: number; readonly waiting: number } {
  const queue = runQueueOf(store);
  return { running: queue.active, waiting: queue.waiting.length };
}

/** Whether report `report` of `workspaceId` is running now (in this kernel process). */
export function isReportRunning(store: Store, workspaceId: number, report: string): boolean {
  return inFlightOf(store).has(flightKey(workspaceId, report));
}

function defaultResolveInstall(settings: LoomwrightInstallSettings | undefined): (workspacePath: string) => ReportInstall {
  return (workspacePath) => {
    const { installPath, contract } = resolveLoomwrightInstall({ ...settings, projectPath: workspacePath });
    return { installPath, contract };
  };
}

const defaultWarn = (line: string): void => void process.stderr.write(`${line}\n`);

const messageOf = (err: unknown): string => clipReportReason(err instanceof Error ? err.message : String(err));

/**
 * Run `workspace`'s reports now: those named in `names`, or (`undefined`) every report its install resolves. Each
 * starts asynchronously when it gets one of the kernel's `REPORT_RUN_CONCURRENCY` seats (D155); one already running or
 * waiting is joined, never started twice. Refused before anything starts:
 * `loomwright_unavailable` (no install resolves for the workspace), `no_host_switch` (Studio runs Loomwright only in
 * host mode, D32) and `unknown_report` (a name the install does not resolve). A report that is host-mode unsafe
 * (`isHostModeUnsafe`) or whose name can't be a file name is skipped, never run. Never throws.
 */
export function refreshReports(deps: ReportsDeps, workspace: ReportWorkspace, names?: readonly string[]): RefreshAnswer {
  let install: ReportInstall;
  try {
    install = (deps.resolveInstall ?? defaultResolveInstall(deps.loomwright))(workspace.path);
  } catch (err) {
    return { ok: false, error: "loomwright_unavailable", message: `no Loomwright install resolves for ${workspace.path}: ${messageOf(err)}` };
  }
  const hostSwitch = install.contract.host_switch;
  if (hostSwitch === null) {
    return { ok: false, error: "no_host_switch", message: `Loomwright ${install.contract.plugin_version} has no host switch, and Studio runs its reports only in host mode` };
  }
  const cockpit = resolveInstallCockpit(install.contract, install.installPath, deps.store.dataDir);
  let reports = cockpit.reports;
  if (names !== undefined) {
    const unknown = names.find((n) => !reports.some((r) => r.name === n));
    if (unknown !== undefined) return { ok: false, error: "unknown_report", message: `Loomwright ${cockpit.plugin_version} declares no report ${JSON.stringify(clipReportReason(unknown))}` };
    reports = reports.filter((r) => names.includes(r.name));
  }

  const inFlight = inFlightOf(deps.store);
  const started: string[] = [];
  const joined: string[] = [];
  const skipped: { report: string; reason: RefreshSkip }[] = [];
  const waits: Promise<void>[] = [];
  for (const report of reports) {
    if (!REPORT_FILE_NAME.test(report.name)) {
      skipped.push({ report: clipReportReason(report.name), reason: "unsafe_name" });
      continue;
    }
    if (isHostModeUnsafe(report, cockpit.plugin_version, deps.unsafeReports)) {
      skipped.push({ report: report.name, reason: "host_mode_unsafe" });
      continue;
    }
    const key = flightKey(workspace.id, report.name);
    const running = inFlight.get(key);
    if (running !== undefined) {
      joined.push(report.name);
      waits.push(running);
      continue;
    }
    // D155: the run starts when it gets a seat (at once while fewer than the bound run); its start is marked then.
    const run = withSeat(deps, names !== undefined, () => {
      const startedAt = deps.now().toISOString();
      try {
        if (deps.store.isOpen) markStarted(deps.store, workspace.id, report.name, startedAt);
      } catch (err) {
        (deps.warn ?? defaultWarn)(`loomwright report ${report.name} for workspace ${workspace.id}: start not marked: ${messageOf(err)}`);
      }
      return runOne(deps, workspace, install, hostSwitch, cockpit.plugin_version, report, startedAt);
    }).finally(() => {
      if (inFlight.get(key) === run) inFlight.delete(key);
    });
    inFlight.set(key, run);
    started.push(report.name);
    waits.push(run);
  }
  return { ok: true, started, joined, skipped, done: Promise.all(waits).then(() => undefined) };
}

/** One report run, start to recorded row. Never rejects: an unexpected error goes to `warn`. */
async function runOne(
  deps: ReportsDeps,
  workspace: ReportWorkspace,
  install: ReportInstall,
  hostSwitch: LoomwrightHostSwitch,
  pluginVersion: string,
  report: CockpitReport & { readonly source: CockpitSource },
  startedAt: string,
): Promise<void> {
  const { store } = deps;
  let finished: Finished;
  let body: unknown;
  const script = resolve(install.installPath, report.script);
  if (!isInsideResolved(script, install.installPath)) {
    finished = { status: "failed", reason: "script is outside the install" };
  } else {
    let stateDir: string;
    try {
      stateDir = join(store.dataDir, LOOMWRIGHT_REPORTS_STATE_DIR, String(workspace.id));
      mkdirSync(stateDir, { recursive: true, mode: 0o700 });
      const out = await (deps.run ?? runReportScript)(script, report.args, workspace.path, {
        env: reportEnv(deps.baseEnv ?? process.env, hostSwitch, stateDir),
        timeoutMs: reportTimeoutMs(report.typical_seconds),
        maxBytes: REPORT_MAX_OUTPUT_BYTES,
      });
      if (Buffer.byteLength(out, "utf8") > REPORT_MAX_OUTPUT_BYTES) {
        finished = { status: "unreadable", reason: `output larger than ${REPORT_MAX_OUTPUT_BYTES} bytes` };
      } else {
        const parsed = parseReportOutput(out);
        if (parsed.ok) {
          body = parsed.body;
          finished = { status: "ok", reason: null, resultPath: reportResultPath(workspace.id, report.name) };
        } else {
          finished = { status: "unreadable", reason: parsed.reason };
        }
      }
    } catch (err) {
      finished = runFailure(err, REPORT_MAX_OUTPUT_BYTES);
    }
  }
  try {
    if (!store.isOpen) return;
    // A workspace removed (or its id reused by another folder) while the run went on gets nothing.
    if (!stillSaved(store, workspace)) return;
    if (finished.resultPath !== undefined) {
      try {
        writeFileAtomic(join(store.dataDir, finished.resultPath), JSON.stringify(body));
      } catch (err) {
        finished = { status: "failed", reason: `result not written: ${messageOf(err)}` };
      }
    }
    recordRun(store, workspace.id, report, pluginVersion, startedAt, deps.now().toISOString(), finished);
  } catch (err) {
    (deps.warn ?? defaultWarn)(`loomwright report ${report.name} for workspace ${workspace.id}: not recorded: ${messageOf(err)}`);
  }
}

/** What a report that takes input answered, or why it gave nothing. */
export type InputReportAnswer =
  | { readonly ok: true; readonly body: unknown; readonly plugin_version: string }
  | { readonly ok: false; readonly error: "loomwright_unavailable" | "not_declared" | "report_failed"; readonly message: string; readonly plugin_version: string | null };

/**
 * D294: run the declared report `name` once with its one input `input` filled with `value`, and give back what it
 * printed. Nothing is stored: the answer belongs to the value asked for. It takes one of the kernel's report seats like
 * any other run, in the same environment (host switch on, no credential), and never throws. `value` is one argv entry;
 * the caller has checked its form.
 */
export async function runInputReport(deps: ReportsDeps, workspace: ReportWorkspace, name: string, input: string, value: string): Promise<InputReportAnswer> {
  let install: ReportInstall;
  try {
    install = (deps.resolveInstall ?? defaultResolveInstall(deps.loomwright))(workspace.path);
  } catch (err) {
    return { ok: false, error: "loomwright_unavailable", message: messageOf(err), plugin_version: null };
  }
  const { host_switch: hostSwitch, plugin_version } = install.contract;
  const no = (error: "not_declared" | "report_failed", message: string): InputReportAnswer => ({ ok: false, error, message, plugin_version });
  const report = resolveInstallCockpit(install.contract, install.installPath, deps.store.dataDir).input_reports.find((r) => r.name === name);
  if (report === undefined || hostSwitch === null || isHostModeUnsafe(report, plugin_version, deps.unsafeReports)) return no("not_declared", `Loomwright ${plugin_version} has no report ${name} that Studio can run`);
  if (report.needs_input?.length !== 1 || report.needs_input[0] !== input || !report.args.includes(`<${input}>`)) return no("not_declared", `${name} takes another input than Studio knows`);
  const script = resolve(install.installPath, report.script);
  if (!isInsideResolved(script, install.installPath)) return no("report_failed", "script is outside the install");
  let answer = no("report_failed", "the report did not run");
  await withSeat(deps, true, async () => {
    try {
      const stateDir = join(deps.store.dataDir, LOOMWRIGHT_REPORTS_STATE_DIR, String(workspace.id));
      mkdirSync(stateDir, { recursive: true, mode: 0o700 });
      const out = await (deps.run ?? runReportScript)(script, report.args.map((a) => (a === `<${input}>` ? value : a)), workspace.path, {
        env: reportEnv(deps.baseEnv ?? process.env, hostSwitch, stateDir),
        timeoutMs: reportTimeoutMs(report.typical_seconds),
        maxBytes: REPORT_MAX_OUTPUT_BYTES,
      });
      const parsed = parseReportOutput(out);
      answer = parsed.ok ? { ok: true, body: parsed.body, plugin_version } : no("report_failed", clipReportReason(parsed.reason));
    } catch (err) {
      answer = no("report_failed", runFailure(err, REPORT_MAX_OUTPUT_BYTES).reason ?? "the report failed");
    }
  });
  return answer;
}

// ---- Cached results -------------------------------------------------------------------------------------------------

/** A cached body as read back: the parsed value and its fingerprint (sha256 of the stored bytes). */
export interface CachedReportBody {
  readonly body: unknown;
  readonly fingerprint: string;
}

/**
 * The last good body `row` names, or `undefined` (none, missing, too large, outside the workspace's reports dir, or
 * not JSON). Raw: serve it through `untrustedReportValue`.
 */
export function readCachedReportBody(dataDir: string, row: Pick<ReportResultRow, "workspace_id" | "result_path">): CachedReportBody | undefined {
  if (row.result_path === null) return undefined;
  const path = resolve(dataDir, row.result_path);
  if (!isInsideResolved(path, join(dataDir, LOOMWRIGHT_REPORTS_DIR, String(row.workspace_id)))) return undefined;
  const read = readBounded(path, RESULT_FILE_MAX_BYTES);
  if (read.kind !== "ok") return undefined;
  try {
    return { body: JSON.parse(read.text), fingerprint: createHash("sha256").update(read.text).digest("hex") };
  } catch {
    return undefined;
  }
}

/** One report as the overview shows it. */
export interface ReportView {
  readonly report: string;
  /** Where the report's declaration came from; `null` for a stored row the install no longer resolves. */
  readonly source: CockpitSource | null;
  /** `null` when it has never finished a run. */
  readonly status: ReportStatus | null;
  readonly reason: string | null;
  readonly plugin_version: string | null;
  readonly started_at: string | null;
  readonly finished_at: string | null;
  /** Whole seconds since the last run finished; `null` when none has, or while a run goes on (`finished_at` null). */
  readonly age_seconds: number | null;
  /** Whether a good body is cached. */
  readonly has_result: boolean;
  /** The last run failed and the body served is an earlier good one. */
  readonly stale: boolean;
  /** A run is going on now. */
  readonly running: boolean;
  /** Never run: the source or the host-mode probe marks it unsafe. */
  readonly host_mode_unsafe: boolean;
  /** Whether the install resolves it now (a stored row of a dropped report reads `false`). */
  readonly declared: boolean;
  /** D155: a timed-out report's automatic retry; `null` for any other status or while it runs. */
  readonly retry: ReportRetryView | null;
}

/** D155: when a timed-out report is retried on its own, and how many tries are left. */
export interface ReportRetryView {
  /** Whole seconds until the next retry is due (0: due now, waiting for the machine or the next tick); `null` with no tries left. */
  readonly next_in_seconds: number | null;
  readonly tries_left: number;
  readonly max_tries: number;
}

/** One signal against its report's last good body. */
export interface SignalEvaluation {
  readonly id: string;
  readonly report: string;
  readonly severity: SignalSeverity;
  readonly explain: string | null;
  readonly resolve: CockpitSignalResolve;
  /** `hit`: the op holds; `clear`: it does not; `no_result`: no good body; `no_field`: the pointer names nothing comparable. */
  readonly state: "hit" | "clear" | "no_result" | "no_field";
  /** The body the signal read is an earlier good one (its report's last run failed). */
  readonly stale: boolean;
  /**
   * `signalFingerprint`: sha256 of the signal and the value its field reads (not the whole body), `null` with no
   * body. A signal start dedupes on `id` + this, so only a change in the evaluated field starts a run again.
   */
  readonly fingerprint: string | null;
}

/** A body for `evaluateSignals`: the parsed value and whether it is stale. */
export interface SignalBody {
  readonly body: unknown;
  readonly stale: boolean;
}

/** The value at JSON pointer `pointer` (RFC 6901) in `doc`, or `undefined`. Own properties only. Pure. */
export function readJsonPointer(doc: unknown, pointer: string): unknown {
  if (pointer === "") return doc;
  if (!pointer.startsWith("/")) return undefined;
  let at: unknown = doc;
  for (const raw of pointer.slice(1).split("/")) {
    const token = raw.replace(/~1/g, "/").replace(/~0/g, "~");
    if (Array.isArray(at)) {
      if (!/^(?:0|[1-9][0-9]*)$/.test(token)) return undefined;
      const i = Number(token);
      if (i >= at.length) return undefined;
      at = at[i];
    } else if (typeof at === "object" && at !== null) {
      if (!Object.hasOwn(at, token)) return undefined;
      at = (at as Record<string, unknown>)[token];
    } else {
      return undefined;
    }
  }
  return at;
}

/** `hit` / `clear`, or `no_field` when `actual` can't be compared by `signal.op`. */
function judge(signal: Pick<CockpitSignal, "op" | "value">, actual: unknown): "hit" | "clear" | "no_field" {
  if (actual === undefined) return "no_field";
  const holds = (b: boolean): "hit" | "clear" => (b ? "hit" : "clear");
  switch (signal.op) {
    case "eq":
    case "ne": {
      if (actual !== null && typeof actual === "object") return "no_field";
      const equal = actual === signal.value;
      return holds(signal.op === "eq" ? equal : !equal);
    }
    case "gt":
    case "gte":
    case "lt":
    case "lte": {
      if (typeof actual !== "number" || !Number.isFinite(actual) || typeof signal.value !== "number") return "no_field";
      const v = signal.value;
      return holds(signal.op === "gt" ? actual > v : signal.op === "gte" ? actual >= v : signal.op === "lt" ? actual < v : actual <= v);
    }
    case "empty":
    case "non_empty": {
      let empty: boolean;
      if (actual === null) empty = true;
      else if (typeof actual === "string" || Array.isArray(actual)) empty = actual.length === 0;
      else if (typeof actual === "object") empty = Object.keys(actual).length === 0;
      else return "no_field";
      return holds(signal.op === "empty" ? empty : !empty);
    }
  }
}

/**
 * Each signal judged against its report's last good body in `bodies` (by report name): `no_result` when there is
 * none, `no_field` when the pointer names nothing (or nothing the op can compare), else `hit` or `clear`. Pure; reads
 * the body only through the pointer, so nothing in it is run or followed.
 */
export function evaluateSignals(signals: readonly CockpitSignal[], bodies: ReadonlyMap<string, SignalBody>): SignalEvaluation[] {
  return signals.map((signal) => {
    const found = bodies.get(signal.report);
    const base = { id: signal.id, report: signal.report, severity: signal.severity, explain: signal.explain, resolve: signal.resolve };
    if (found === undefined) return { ...base, state: "no_result", stale: false, fingerprint: null };
    const actual = readJsonPointer(found.body, signal.field);
    const state = judge(signal, actual);
    return { ...base, state, stale: found.stale, fingerprint: signalFingerprint(signal, actual, state) };
  });
}

/**
 * A signal's fingerprint: sha256 of the signal's id, field, op and value, the value its field reads in the body and
 * the op's result, as `canonicalJson` (`../approvals/store.ts`: keys sorted, so key order never changes it). Only what
 * the signal evaluates goes in, so a body that changes elsewhere (janitor's `generated_at`, another row) keeps the
 * fingerprint and a signal start dedupes on it within one hit episode (`endSignalEpisode`, `./actions.ts`). Pure.
 */
export function signalFingerprint(signal: Pick<CockpitSignal, "id" | "field" | "op" | "value">, actual: unknown, state: SignalEvaluation["state"]): string {
  return createHash("sha256")
    .update(canonicalJson({ id: signal.id, field: signal.field, op: signal.op, value: signal.value, actual: actual === undefined ? { absent: true } : { at: actual }, state }))
    .digest("hex");
}

/** One workspace's reports and signals, as `GET /loomwright/overview` shows them. */
export interface WorkspaceReportsView {
  readonly workspace_id: number;
  readonly reports: readonly ReportView[];
  readonly signals: readonly SignalEvaluation[];
  readonly schedule: ReportSchedule | null;
}

/** A workspace's report views and the bodies its signals read (raw), from its rows and `cockpit` (`null`: unresolved). */
function readWorkspace(store: Store, workspace: ReportWorkspace, cockpit: ResolvedCockpitContract | null, now: Date, unsafe: Readonly<Record<string, readonly string[]>>) {
  const rows = new Map(readReportResults(store, workspace.id).map((r) => [r.report, r]));
  const names = [...(cockpit?.reports.map((r) => r.name) ?? []), ...[...rows.keys()].filter((n) => !(cockpit?.reports.some((r) => r.name === n) ?? false))];
  const bodies = new Map<string, SignalBody>();
  const views: ReportView[] = names.map((name) => {
    const declared = cockpit?.reports.find((r) => r.name === name);
    const row = rows.get(name);
    const cached = row === undefined ? undefined : readCachedReportBody(store.dataDir, row);
    const stale = cached !== undefined && row !== undefined && row.status !== "ok";
    if (cached !== undefined) bodies.set(name, { body: cached.body, stale });
    const finished = row?.finished_at ?? null;
    const age = finished === null ? null : Math.max(0, Math.floor((now.getTime() - Date.parse(finished)) / 1000));
    return {
      report: clipString(name),
      source: declared?.source ?? null,
      status: row?.status ?? null,
      reason: row?.reason ?? null,
      plugin_version: row?.plugin_version ?? null,
      started_at: row?.started_at ?? null,
      finished_at: finished,
      age_seconds: age !== null && Number.isFinite(age) ? age : null,
      has_result: cached !== undefined,
      stale,
      running: isReportRunning(store, workspace.id, name),
      host_mode_unsafe: declared !== undefined && cockpit !== null && isHostModeUnsafe(declared, cockpit.plugin_version, unsafe),
      declared: declared !== undefined,
      retry: row === undefined || isReportRunning(store, workspace.id, name) ? null : retryView(store, row, now),
    };
  });
  return { views, bodies };
}

/**
 * `workspace`'s reports (each declared report, then any stored row the install no longer resolves), its signals
 * evaluated against the last good bodies, and its schedule: the overview's per-workspace data. `cockpit` is the
 * workspace's resolved cockpit, or `null` when no install resolves (then only stored rows, and no signals).
 */
export function workspaceReportsView(store: Store, workspace: ReportWorkspace, cockpit: ResolvedCockpitContract | null, now: Date, unsafe: Readonly<Record<string, readonly string[]>> = HOST_MODE_UNSAFE_REPORTS): WorkspaceReportsView {
  const { views, bodies } = readWorkspace(store, workspace, cockpit, now, unsafe);
  return { workspace_id: workspace.id, reports: views, signals: evaluateSignals(cockpit?.signals ?? [], bodies), schedule: readReportSchedule(store.dataDir, workspace) };
}

/** A cached body as `GET /loomwright/workspaces/:id` serves it: clipped untrusted data, never markup. */
export interface ServedReportBody {
  readonly report: string;
  readonly body: unknown;
  readonly stale: boolean;
  readonly fingerprint: string;
}

/** `workspace`'s cached bodies (each through `untrustedReportValue`), by report name. */
export function cachedReportBodies(store: Store, workspace: ReportWorkspace): ServedReportBody[] {
  const out: ServedReportBody[] = [];
  for (const row of readReportResults(store, workspace.id)) {
    const cached = readCachedReportBody(store.dataDir, row);
    if (cached === undefined) continue;
    out.push({ report: clipString(row.report), body: untrustedReportValue(cached.body), stale: row.status !== "ok", fingerprint: cached.fingerprint });
  }
  return out;
}

// ---- The owner's schedule -------------------------------------------------------------------------------------------

/** One workspace's schedule as stored (`config/loomwright-schedules.json`, keyed by workspace id). */
export interface ReportSchedule {
  /** The workspace's resolved path when it was set: an entry for another path is ignored. */
  readonly path: string;
  readonly interval_minutes: number;
  readonly set_at: string;
}

/** Whether `value` is a whole number of minutes the owner may set (`MIN_SCHEDULE_MINUTES` to `MAX_SCHEDULE_MINUTES`). */
function isInterval(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= MIN_SCHEDULE_MINUTES && value <= MAX_SCHEDULE_MINUTES;
}

/**
 * The owner's schedule input: `{interval_minutes: N}` (whole minutes, at least `MIN_SCHEDULE_MINUTES`) or
 * `{interval_minutes: null}` (off), exactly that key; anything else is refused with a plain sentence (the route's
 * `400 invalid_input`).
 */
export function parseReportScheduleInput(body: unknown): { readonly ok: true; readonly interval_minutes: number | null } | { readonly ok: false; readonly message: string } {
  const shape = "the body must be a JSON object {interval_minutes}: whole minutes (at least 5), or null to turn the schedule off";
  if (typeof body !== "object" || body === null || Array.isArray(body)) return { ok: false, message: shape };
  const keys = Object.keys(body);
  if (keys.length !== 1 || keys[0] !== "interval_minutes") return { ok: false, message: shape };
  const value = (body as { interval_minutes?: unknown }).interval_minutes;
  if (value === null) return { ok: true, interval_minutes: null };
  if (!isInterval(value)) return { ok: false, message: `interval_minutes must be whole minutes from ${MIN_SCHEDULE_MINUTES} to ${MAX_SCHEDULE_MINUTES}, or null` };
  return { ok: true, interval_minutes: value };
}

type RawSchedules = Record<string, unknown>;

/** The schedule file's raw object: `{}` when absent, `undefined` when it can't be read or is not a JSON object. */
function readRawSchedules(dataDir: string): RawSchedules | undefined {
  let text: string;
  try {
    text = readFileSync(join(dataDir, LOOMWRIGHT_SCHEDULES_FILE), "utf8");
  } catch (err) {
    return (err as { code?: unknown }).code === "ENOENT" ? {} : undefined;
  }
  try {
    const parsed: unknown = JSON.parse(text);
    return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed) ? (parsed as RawSchedules) : undefined;
  } catch {
    return undefined;
  }
}

/** A raw entry as a schedule, or `undefined` when it is not a valid one (a hand edit gone wrong reads as off). */
function scheduleOf(raw: unknown): ReportSchedule | undefined {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return undefined;
  const { path, interval_minutes, set_at } = raw as { path?: unknown; interval_minutes?: unknown; set_at?: unknown };
  if (typeof path !== "string" || path === "" || !isInterval(interval_minutes) || typeof set_at !== "string") return undefined;
  return { path, interval_minutes, set_at };
}

/**
 * `workspace`'s schedule, or `null` (off, the default): no file, no entry, an entry that is not valid, or an entry
 * whose `path` is not `workspace.path` (a reused id never inherits a removed workspace's schedule).
 */
export function readReportSchedule(dataDir: string, workspace: ReportWorkspace): ReportSchedule | null {
  const raw = readRawSchedules(dataDir);
  if (raw === undefined || !Object.hasOwn(raw, String(workspace.id))) return null;
  const schedule = scheduleOf(raw[String(workspace.id)]);
  return schedule !== undefined && schedule.path === workspace.path ? schedule : null;
}

/** Why a schedule write was refused. */
export type ScheduleWriteRefusal = "invalid_input" | "schedules_unreadable";

/**
 * Set (`intervalMinutes`) or clear (`null`) `workspace`'s schedule at `at`, written atomically (`writeFileAtomic`).
 * Every other entry is kept exactly as it is. Refused, writing nothing: `invalid_input` (not whole minutes from
 * `MIN_SCHEDULE_MINUTES`), `schedules_unreadable` (the file exists but is not a JSON object: never overwritten, so a
 * hand edit is not lost). The owner's console route is its only caller.
 */
export function setReportSchedule(
  dataDir: string,
  workspace: ReportWorkspace,
  intervalMinutes: number | null,
  at: Date,
): { readonly ok: true; readonly schedule: ReportSchedule | null } | { readonly ok: false; readonly error: ScheduleWriteRefusal; readonly message: string } {
  if (intervalMinutes !== null && !isInterval(intervalMinutes)) {
    return { ok: false, error: "invalid_input", message: `interval_minutes must be whole minutes from ${MIN_SCHEDULE_MINUTES} to ${MAX_SCHEDULE_MINUTES}, or null` };
  }
  const raw = readRawSchedules(dataDir);
  if (raw === undefined) return { ok: false, error: "schedules_unreadable", message: `${LOOMWRIGHT_SCHEDULES_FILE} is not a JSON object; fix or remove it first` };
  const next: RawSchedules = {};
  for (const key of Object.keys(raw)) if (key !== String(workspace.id)) Object.defineProperty(next, key, { value: raw[key], enumerable: true, writable: true, configurable: true });
  let schedule: ReportSchedule | null = null;
  if (intervalMinutes !== null) {
    schedule = { path: workspace.path, interval_minutes: intervalMinutes, set_at: at.toISOString() };
    next[String(workspace.id)] = schedule;
  }
  writeFileAtomic(join(dataDir, LOOMWRIGHT_SCHEDULES_FILE), `${JSON.stringify(next, null, 2)}\n`);
  return { ok: true, schedule };
}

/**
 * Drop `workspaceId`'s entry (the workspace was removed); whether one was dropped. An absent or unreadable file, or
 * no entry, writes nothing. Never throws: a failed write is left to the path check (`readReportSchedule`).
 */
export function dropReportSchedule(dataDir: string, workspaceId: number): boolean {
  try {
    const raw = readRawSchedules(dataDir);
    if (raw === undefined || !Object.hasOwn(raw, String(workspaceId))) return false;
    const next: RawSchedules = {};
    for (const key of Object.keys(raw)) if (key !== String(workspaceId)) Object.defineProperty(next, key, { value: raw[key], enumerable: true, writable: true, configurable: true });
    writeFileAtomic(join(dataDir, LOOMWRIGHT_SCHEDULES_FILE), `${JSON.stringify(next, null, 2)}\n`);
    return true;
  } catch {
    return false;
  }
}

// ---- Due work -----------------------------------------------------------------------------------------------------

/** A saved workspace with its fresh state, as `listSavedWorkspaces` answers it. */
export interface ScheduledWorkspace extends ReportWorkspace {
  readonly state: "ready" | "missing" | "unreadable";
}

/** The due work's extra dependency: the saved workspaces read now (the console's `listSavedWorkspaces`). */
export interface DueReportDeps extends ReportsDeps {
  readonly listWorkspaces: (store: Store) => readonly ScheduledWorkspace[];
}

/** When each workspace's scheduled refresh was last attempted, per store (ms since epoch). */
const LAST_ATTEMPT = new WeakMap<Store, Map<number, number>>();

function lastAttemptOf(store: Store): Map<number, number> {
  let map = LAST_ATTEMPT.get(store);
  if (map === undefined) {
    map = new Map();
    LAST_ATTEMPT.set(store, map);
  }
  return map;
}

/** The latest `started_at` of any of `workspaceId`'s runs (ms), or `undefined`. */
function lastRunAt(store: Store, workspaceId: number): number | undefined {
  const at = store.prepare<[number], string | null>("SELECT MAX(started_at) FROM loomwright_report_results WHERE workspace_id = ?").pluck().get(workspaceId);
  const ms = typeof at === "string" ? Date.parse(at) : Number.NaN;
  return Number.isFinite(ms) ? ms : undefined;
}

/** What one due-work tick did: per workspace refreshed, its answer. */
export interface DueRefreshTick {
  readonly refreshed: readonly { readonly workspace_id: number; readonly answer: RefreshAnswer }[];
}

/**
 * One due-work tick of the owner's schedules: nothing while the kill switch is engaged; otherwise each saved
 * workspace that reads `ready` and has a schedule (`readReportSchedule`; none = off, the default) is refreshed
 * (`refreshReports`, every resolved report) once its interval has passed since the later of its last run's start
 * and its last scheduled attempt in this process. Starts runs and returns; never awaits them.
 */
export function runDueReportRefreshes(deps: DueReportDeps): DueRefreshTick {
  const { store } = deps;
  if (isKillSwitchEngaged(store)) return { refreshed: [] };
  const now = deps.now().getTime();
  const attempts = lastAttemptOf(store);
  const refreshed: { workspace_id: number; answer: RefreshAnswer }[] = [];
  for (const workspace of deps.listWorkspaces(store)) {
    if (workspace.state !== "ready") continue;
    const schedule = readReportSchedule(store.dataDir, workspace);
    if (schedule === null) continue;
    const last = Math.max(attempts.get(workspace.id) ?? Number.NEGATIVE_INFINITY, lastRunAt(store, workspace.id) ?? Number.NEGATIVE_INFINITY);
    if (now - last < schedule.interval_minutes * 60_000) continue;
    attempts.set(workspace.id, now);
    refreshed.push({ workspace_id: workspace.id, answer: refreshReports(deps, { id: workspace.id, path: workspace.path }) });
  }
  return { refreshed };
}

// ---- D155: retrying a timed-out report ------------------------------------------------------------------------------

/**
 * The `machine-load` states that hold a retry. Any other (`ok`, `unknown`, a word a later Loomwright adds) lets it run:
 * `machine-load.sh`'s own header says every caller treats `unknown` as `ok`, so a broken reader never stalls work.
 */
const BUSY_LOAD_STATES: ReadonlySet<string> = new Set(["busy", "overloaded"]);

/** One timed-out report's retry state in this kernel: tries spent, and the `finished_at` of the last one it ran. */
interface RetryState {
  tries: number;
  lastFinishedAt: string | null;
  /** While the machine read busy: not before this (ms). */
  notBefore: number;
}

/** Per store: `<workspace_id>\0<report>` → its retry state. In memory: a kernel restart starts each ladder again. */
const RETRIES = new WeakMap<Store, Map<string, RetryState>>();
/** Per store: the workspaces whose retry pass is going on (one at a time per workspace). */
const RETRY_PASSES = new WeakMap<Store, Set<number>>();

function retriesOf(store: Store): Map<string, RetryState> {
  let map = RETRIES.get(store);
  if (map === undefined) {
    map = new Map();
    RETRIES.set(store, map);
  }
  return map;
}

function retryPassesOf(store: Store): Set<number> {
  let set = RETRY_PASSES.get(store);
  if (set === undefined) {
    set = new Set();
    RETRY_PASSES.set(store, set);
  }
  return set;
}

/**
 * The tries a `timeout` row has spent: its stored state, or none when the row's last run is not one a retry ran (a
 * refresh someone else started timed out afresh, so the ladder starts again).
 */
function triesSpent(store: Store, row: Pick<ReportResultRow, "workspace_id" | "report" | "finished_at">): RetryState {
  const key = flightKey(row.workspace_id, row.report);
  const map = retriesOf(store);
  const state = map.get(key);
  if (state !== undefined && state.lastFinishedAt === row.finished_at) return state;
  const fresh: RetryState = { tries: 0, lastFinishedAt: row.finished_at, notBefore: state?.notBefore ?? 0 };
  map.set(key, fresh);
  return fresh;
}

/** When `row`'s next retry is due (ms), or `undefined`: not a finished `timeout`, or no tries left. */
function retryDueAt(store: Store, row: ReportResultRow): number | undefined {
  if (row.status !== "timeout" || row.finished_at === null) return undefined;
  const finished = Date.parse(row.finished_at);
  if (!Number.isFinite(finished)) return undefined;
  const state = triesSpent(store, row);
  if (state.tries >= REPORT_RETRY_MAX) return undefined;
  return Math.max(finished + REPORT_RETRY_BASE_MS * 2 ** state.tries, state.notBefore);
}

function retryView(store: Store, row: ReportResultRow, now: Date): ReportRetryView | null {
  if (row.status !== "timeout" || row.finished_at === null) return null;
  const due = retryDueAt(store, row);
  const left = REPORT_RETRY_MAX - triesSpent(store, row).tries;
  return { next_in_seconds: due === undefined ? null : Math.max(0, Math.ceil((due - now.getTime()) / 1000)), tries_left: Math.max(0, left), max_tries: REPORT_RETRY_MAX };
}

/** Why a due retry did not run this tick. */
export type RetryHeld = "machine_busy";

/** What one retry pass did for one workspace. */
export interface RetryPass {
  readonly workspace_id: number;
  /** The timed-out reports due for a retry. */
  readonly due: readonly string[];
  /** Settles (never rejects) with the reports it ran again, or why it held them. */
  readonly done: Promise<{ readonly retried: readonly string[]; readonly held: RetryHeld | null; readonly load: string | null }>;
}

/**
 * D155, one due-work tick of the timed-out retries: nothing while the kill switch is engaged; otherwise each saved
 * workspace that reads `ready` and has a `timeout` row due (`REPORT_RETRY_BASE_MS × 2^tries` after it finished, at most
 * `REPORT_RETRY_MAX` tries, not running now) gets one pass, unless its last pass is still going. A pass first runs
 * Loomwright's own `machine-load` report (when the install declares it) and goes on unless its `state` reads `busy` or
 * `overloaded` (`unknown` reads as `ok`, as every Loomwright caller treats it); a busy machine holds every due retry `REPORT_RETRY_BUSY_WAIT_MS` without spending a try. An install without that
 * report, or one whose answer can't be read, has no load to wait for, and the retry runs (the tries cap it). A
 * `failed` or `unreadable` row is never retried: running the same script again would answer the same. Starts the
 * passes and returns; never awaits them. The owner's schedule is not needed: it is a repair, not a refresh interval.
 */
export function runDueReportRetries(deps: DueReportDeps): { readonly passes: readonly RetryPass[] } {
  const { store } = deps;
  if (isKillSwitchEngaged(store)) return { passes: [] };
  const now = deps.now().getTime();
  const passing = retryPassesOf(store);
  const passes: RetryPass[] = [];
  for (const workspace of deps.listWorkspaces(store)) {
    if (workspace.state !== "ready" || passing.has(workspace.id)) continue;
    const due = readReportResults(store, workspace.id)
      .filter((row) => !isReportRunning(store, workspace.id, row.report))
      .filter((row) => {
        const at = retryDueAt(store, row);
        return at !== undefined && at <= now;
      })
      .map((row) => row.report);
    if (due.length === 0) continue;
    passing.add(workspace.id);
    const ws: ReportWorkspace = { id: workspace.id, path: workspace.path };
    const done = retryPass(deps, ws, due).finally(() => passing.delete(workspace.id));
    passes.push({ workspace_id: workspace.id, due, done });
  }
  return { passes };
}

async function retryPass(deps: ReportsDeps, workspace: ReportWorkspace, due: readonly string[]): Promise<{ retried: readonly string[]; held: RetryHeld | null; load: string | null }> {
  const { store } = deps;
  try {
    const load = await machineLoadState(deps, workspace, due);
    if (load !== null && BUSY_LOAD_STATES.has(load)) {
      const until = deps.now().getTime() + REPORT_RETRY_BUSY_WAIT_MS;
      for (const name of due) {
        const row = readReportResults(store, workspace.id).find((r) => r.report === name);
        if (row !== undefined) triesSpent(store, row).notBefore = until;
      }
      return { retried: [], held: "machine_busy", load };
    }
    // Re-read: a refresh may have run one of them meanwhile (the machine-load run takes a seat and some time).
    const rows = new Map(readReportResults(store, workspace.id).map((r) => [r.report, r]));
    const now = deps.now().getTime();
    const still = due.filter((name) => {
      const row = rows.get(name);
      const at = row === undefined ? undefined : retryDueAt(store, row);
      return row !== undefined && at !== undefined && at <= now && !isReportRunning(store, workspace.id, name);
    });
    if (still.length === 0) return { retried: [], held: null, load };
    // One refresh per report, so a report the install no longer declares (refused `unknown_report`) holds up no other.
    const started: string[] = [];
    const waits: Promise<void>[] = [];
    // A due report that does not start (refused, skipped, joined) waits one backoff step before it is due again, so a
    // report a Loomwright update dropped or marked unsafe never brings a pass (and a machine-load run) every tick.
    const notStarted = (name: string): void => {
      const row = rows.get(name);
      if (row === undefined) return;
      const state = triesSpent(store, row);
      state.notBefore = now + REPORT_RETRY_BASE_MS * 2 ** state.tries;
    };
    for (const name of still) {
      const answer = refreshReports(deps, workspace, [name]);
      if (!answer.ok) {
        notStarted(name);
        continue;
      }
      if (!answer.started.includes(name)) notStarted(name);
      // A try is spent only by a run that started: one the refresh skipped (unsafe now) or joined keeps its tries.
      for (const ran of answer.started) {
        const row = rows.get(ran);
        if (row !== undefined) triesSpent(store, row).tries += 1;
        started.push(ran);
      }
      waits.push(answer.done);
    }
    await Promise.all(waits);
    const answer = { started };
    if (!store.isOpen) return { retried: answer.started, held: null, load };
    // Keep each retried report's ladder on the row its retry wrote, so the next tick knows the try was spent.
    const after = new Map(readReportResults(store, workspace.id).map((r) => [r.report, r]));
    for (const name of answer.started) {
      const key = flightKey(workspace.id, name);
      const row = after.get(name);
      const state = retriesOf(store).get(key);
      if (row === undefined || state === undefined) continue;
      if (row.status === "timeout") state.lastFinishedAt = row.finished_at;
      else retriesOf(store).delete(key);
    }
    return { retried: answer.started, held: null, load };
  } catch (err) {
    (deps.warn ?? defaultWarn)(`loomwright report retry for workspace ${workspace.id}: ${messageOf(err)}`);
    return { retried: [], held: null, load: null };
  }
}

/**
 * Loomwright's own `machine-load` verdict (`state`: `ok`, `busy`, `overloaded`), run fresh for this pass; `null` when
 * the install declares no such report, it is itself one of the due retries, or its answer can't be read.
 */
export async function machineLoadState(deps: ReportsDeps, workspace: ReportWorkspace, due: readonly string[]): Promise<string | null> {
  if (due.includes(MACHINE_LOAD_REPORT)) return null;
  const answer = refreshReports(deps, workspace, [MACHINE_LOAD_REPORT]);
  if (!answer.ok) return null;
  await answer.done;
  if (!deps.store.isOpen) return null;
  const row = readReportResults(deps.store, workspace.id).find((r) => r.report === MACHINE_LOAD_REPORT);
  if (row === undefined || row.status !== "ok") return null;
  const cached = readCachedReportBody(deps.store.dataDir, row);
  const state = cached === undefined ? undefined : readJsonPointer(cached.body, "/state");
  return typeof state === "string" ? clipReportReason(state) : null;
}
