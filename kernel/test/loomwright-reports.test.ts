// The Loomwright cockpit's reports engine (lc-2, D53, `kernel/src/loomwright/reports.ts`): each resolved report run
// as a plain read-only subprocess by exact install path, one run per workspace and report (a second refresh joins),
// the host switch env, a clamped timeout, a bounded stdout written atomically; failures recorded with the last good
// body kept (stale, never nothing); host-mode-unsafe reports never run; signals judged against the last good body;
// and the owner's per-workspace schedule file (off by default) driving the due work.
//
// Injected runners and a hand-built contract over a temp install dir, a temp data dir and a real `Store`; the real
// runner (`runReportScript`) only runs tiny bash scripts written to the temp dir. Never the SDK, a model, the network
// or a real Loomwright install.
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { engageKillSwitch, releaseKillSwitch } from "../src/api/kill-switch.js";
import { PINNED_COCKPIT_CONTRACTS, resolveCockpitContract } from "../src/loomwright/cockpit-contract.js";
import type { CockpitReport, CockpitSignal, LoomwrightCockpitFields } from "../src/loomwright/cockpit-contract.js";
import type { LoomwrightContract } from "../src/loomwright/contract.js";
import {
  HOST_MODE_UNSAFE_REPORTS,
  LOOMWRIGHT_REPORTS_DIR,
  LOOMWRIGHT_REPORTS_STATE_DIR,
  LOOMWRIGHT_SCHEDULES_FILE,
  REPORT_MAX_OUTPUT_BYTES,
  REPORT_MAX_TIMEOUT_MS,
  REPORT_MIN_TIMEOUT_MS,
  cachedReportBodies,
  dropReportSchedule,
  evaluateSignals,
  signalFingerprint,
  isHostModeUnsafe,
  parseReportOutput,
  parseReportScheduleInput,
  readJsonPointer,
  readReportResults,
  readReportSchedule,
  refreshReports,
  reportEnv,
  reportTimeoutMs,
  runDueReportRefreshes,
  runReportScript,
  setReportSchedule,
  untrustedReportValue,
  workspaceReportsView,
} from "../src/loomwright/reports.js";
import type { DueReportDeps, ReportRunOptions, ReportRunner, ReportsDeps, ScheduledWorkspace, SignalBody } from "../src/loomwright/reports.js";
import { LOOMWRIGHT_REPORT_REASON_MAX } from "../src/store/migrations/027_loomwright_cockpit.js";
import { Store } from "../src/store/store.js";
import { writeLoomwrightInstall } from "./fixtures/loomwright/helpers.js";

const T0 = new Date("2026-12-03T10:00:00.000Z");
const HOST = { env: "LOOMWRIGHT_HOST_MODE", state_dir_env: "LOOMWRIGHT_STATE_DIR", effect: "host mode" };

let tmp: string;
let dataDir: string;
let installPath: string;
let wsPath: string;
let store: Store;
let clock: Date;

beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), "studio-lw-reports-"));
  dataDir = join(tmp, "data");
  installPath = join(tmp, "install");
  mkdirSync(join(installPath, "scripts"), { recursive: true });
  for (const r of PINNED_COCKPIT_CONTRACTS["18.3.0"]!.reports) writeFileSync(join(installPath, r.script), "#!/bin/bash\necho '{}'\n");
  wsPath = join(tmp, "ws");
  mkdirSync(wsPath);
  store = new Store({ dataDir });
  clock = T0;
});

afterEach(() => {
  if (store.isOpen) store.close();
  rmSync(tmp, { recursive: true, force: true });
});

/** Save a workspace row directly (the console route is subtask 3's) and return it. */
function saveWorkspace(path: string = wsPath): { id: number; path: string } {
  const id = store
    .prepare<[string, string, string], number>("INSERT INTO saved_workspaces (path, repo, added_at, last_used_at) VALUES (?, NULL, ?, ?) RETURNING id")
    .pluck()
    .get(path, T0.toISOString(), T0.toISOString()) as number;
  return { id, path };
}

/** A hand-built contract: 18.3.0 with no cockpit section (the pinned table resolves), or with `cockpit` declared. */
function contract(cockpit?: Partial<LoomwrightCockpitFields>, version = "18.3.0", hostSwitch: LoomwrightContract["host_switch"] = HOST): LoomwrightContract {
  return {
    plugin_name: "loomwright",
    plugin_version: version,
    contract_schema_version: 1,
    agents: [],
    commands: [],
    skills: [],
    result_schemas: [],
    hooks: [],
    host_switch: hostSwitch,
    ...(cockpit === undefined
      ? {}
      : { cockpit: { reports: null, actions: null, setup: null, signals: null, command_effects_declared: false, dropped: [], ...cockpit } }),
  };
}

function report(name: string, extra: Partial<CockpitReport> = {}): CockpitReport {
  const script = extra.script ?? `scripts/${name}.sh`;
  writeFileSync(join(installPath, script), "#!/bin/bash\necho '{}'\n");
  return { name, script, args: ["--json"], schema_version: null, typical_seconds: null, host_mode_safe: "unknown", scope: null, ...extra };
}

interface Call {
  readonly script: string;
  readonly args: readonly string[];
  readonly cwd: string;
  readonly options: ReportRunOptions;
}

/** A runner answering from `answer` (by the script's base name), recording every call. */
function fakeRunner(answer: (name: string, call: Call) => string | Error | Promise<string>): { run: ReportRunner; calls: Call[] } {
  const calls: Call[] = [];
  const run: ReportRunner = async (script, args, cwd, options) => {
    const call = { script, args, cwd, options };
    calls.push(call);
    const name = script.split("/").pop()!.replace(/\.sh$/, "");
    const out = await answer(name, call);
    if (out instanceof Error) throw out;
    return out;
  };
  return { run, calls };
}

/** A runner whose every call waits until `release()`: the joined-refresh case. */
function deferredRunner(out: string): { run: ReportRunner; calls: Call[]; release: () => void } {
  const calls: Call[] = [];
  const waiting: (() => void)[] = [];
  const run: ReportRunner = (script, args, cwd, options) => {
    calls.push({ script, args, cwd, options });
    return new Promise((done) => waiting.push(() => done(out)));
  };
  return { run, calls, release: () => waiting.splice(0).forEach((w) => w()) };
}

function deps(c: LoomwrightContract, run: ReportRunner, extra: Partial<ReportsDeps> = {}): ReportsDeps {
  return { store, now: () => clock, resolveInstall: () => ({ installPath, contract: c }), run, baseEnv: { PATH: "/usr/bin:/bin" }, warn: () => undefined, ...extra };
}

/** A failed `execFile` run's error shape. */
function exitError(code: number, stderr: string): Error {
  return Object.assign(new Error(`Command failed: bash x`), { code, stderr, killed: false, signal: null });
}

const ONE = (name: string): LoomwrightContract => contract({ reports: [report(name)] });

async function refreshed(d: ReportsDeps, ws: { id: number; path: string }, names?: readonly string[]) {
  const answer = refreshReports(d, ws, names);
  if (!answer.ok) throw new Error(`refused: ${answer.error}`);
  await answer.done;
  return answer;
}

// ---- Timeout ----------------------------------------------------------------------------------------------------------

describe("reportTimeoutMs: typical_seconds × 3, clamped to [60 s, 600 s]", () => {
  it("null (the source does not say) is 600 s; 5 s × 3 clamps up to 60 s; 100 s × 3 is 300 s; 1000 s × 3 clamps down to 600 s", () => {
    expect(reportTimeoutMs(null)).toBe(600_000);
    expect(reportTimeoutMs(5)).toBe(60_000);
    expect(reportTimeoutMs(0)).toBe(REPORT_MIN_TIMEOUT_MS);
    expect(reportTimeoutMs(20)).toBe(60_000);
    expect(reportTimeoutMs(21)).toBe(63_000);
    expect(reportTimeoutMs(100)).toBe(300_000);
    expect(reportTimeoutMs(200)).toBe(600_000);
    expect(reportTimeoutMs(1000)).toBe(REPORT_MAX_TIMEOUT_MS);
    expect(reportTimeoutMs(Number.NaN)).toBe(600_000);
  });

  it("each run is given its report's clamped timeout and the stdout bound", async () => {
    const ws = saveWorkspace();
    const { run, calls } = fakeRunner(() => "{}");
    const c = contract({ reports: [report("fast", { typical_seconds: 5 }), report("slow", { typical_seconds: 100 }), report("unsaid")] });
    await refreshed(deps(c, run), ws);
    const byName = Object.fromEntries(calls.map((call) => [call.script.split("/").pop(), call.options]));
    expect(byName["fast.sh"]).toMatchObject({ timeoutMs: 60_000, maxBytes: REPORT_MAX_OUTPUT_BYTES });
    expect(byName["slow.sh"]).toMatchObject({ timeoutMs: 300_000 });
    expect(byName["unsaid.sh"]).toMatchObject({ timeoutMs: 600_000 });
  });
});

// ---- Refresh ----------------------------------------------------------------------------------------------------------

describe("refreshReports runs each resolved report by exact install path, in the workspace, in host mode", () => {
  it("with no names it starts every report the install resolves (the 18.3.0 pinned table), by exact path, cwd the workspace", async () => {
    const ws = saveWorkspace();
    const { run, calls } = fakeRunner(() => '{"ok":true}');
    const answer = await refreshed(deps(contract(), run), ws);
    const pinned = PINNED_COCKPIT_CONTRACTS["18.3.0"]!.reports;
    expect(answer.started).toEqual(pinned.map((r) => r.name));
    expect(answer.joined).toEqual([]);
    expect(calls.map((c) => [c.script, c.args, c.cwd])).toEqual(pinned.map((r) => [join(installPath, r.script), r.args, wsPath]));
  });

  it("the env has the host switch on with a kernel state dir, no credential variable, and an inherited switch value replaced", async () => {
    const ws = saveWorkspace();
    const { run, calls } = fakeRunner(() => "{}");
    const baseEnv = { PATH: "/usr/bin", HOME: "/h", ANTHROPIC_API_KEY: "sk-secret", LOOMWRIGHT_HOST_MODE: "0", LOOMWRIGHT_STATE_DIR: "/elsewhere" };
    await refreshed(deps(ONE("janitor"), run, { baseEnv }), ws);
    const env = calls[0]!.options.env;
    expect(env).toEqual({ PATH: "/usr/bin", HOME: "/h", LOOMWRIGHT_HOST_MODE: "1", LOOMWRIGHT_STATE_DIR: join(dataDir, LOOMWRIGHT_REPORTS_STATE_DIR, String(ws.id)) });
    expect(statSync(env.LOOMWRIGHT_STATE_DIR!).isDirectory()).toBe(true);
    expect(reportEnv({ A: "1", ANTHROPIC_AUTH_TOKEN: "t" }, HOST, "/s")).toEqual({ A: "1", LOOMWRIGHT_HOST_MODE: "1", LOOMWRIGHT_STATE_DIR: "/s" });
  });

  it("a good run writes its JSON to <dataDir>/loomwright-reports/<id>/<report>.json (no temp file left) and an ok row", async () => {
    const ws = saveWorkspace();
    const { run } = fakeRunner(() => '{"summary":{"actionable":2}}\n');
    clock = T0;
    await refreshed(deps(ONE("janitor"), run), ws);
    const dir = join(dataDir, LOOMWRIGHT_REPORTS_DIR, String(ws.id));
    expect(readdirSync(dir)).toEqual(["janitor.json"]);
    expect(JSON.parse(readFileSync(join(dir, "janitor.json"), "utf8"))).toEqual({ summary: { actionable: 2 } });
    expect(readReportResults(store, ws.id)).toEqual([
      {
        workspace_id: ws.id,
        report: "janitor",
        source: "contract",
        plugin_version: "18.3.0",
        started_at: T0.toISOString(),
        finished_at: T0.toISOString(),
        status: "ok",
        reason: null,
        result_path: join(LOOMWRIGHT_REPORTS_DIR, String(ws.id), "janitor.json"),
      },
    ]);
  });

  it("JSONL output is stored as the array of its lines", async () => {
    const ws = saveWorkspace();
    const { run } = fakeRunner(() => '{"a":1}\n{"b":2}\n');
    await refreshed(deps(ONE("loop-evidence"), run), ws);
    expect(cachedReportBodies(store, ws)[0]!.body).toEqual([{ a: 1 }, { b: 2 }]);
  });

  it("names run only those reports; a name the install does not resolve refuses the whole refresh (unknown_report), starting nothing", async () => {
    const ws = saveWorkspace();
    const { run, calls } = fakeRunner(() => "{}");
    const answer = await refreshed(deps(contract(), run), ws, ["janitor"]);
    expect(answer.started).toEqual(["janitor"]);
    expect(calls).toHaveLength(1);
    const refused = refreshReports(deps(contract(), run), ws, ["janitor", "nope"]);
    expect(refused).toMatchObject({ ok: false, error: "unknown_report" });
    expect(calls).toHaveLength(1);
  });

  it("refuses before anything starts when no install resolves (loomwright_unavailable) or it has no host switch (no_host_switch)", () => {
    const ws = saveWorkspace();
    const { run, calls } = fakeRunner(() => "{}");
    const unresolved = refreshReports({ ...deps(contract(), run), resolveInstall: () => { throw new Error("not installed"); } }, ws);
    expect(unresolved).toMatchObject({ ok: false, error: "loomwright_unavailable" });
    expect(refreshReports(deps(contract(undefined, "18.3.0", null), run), ws)).toMatchObject({ ok: false, error: "no_host_switch" });
    expect(calls).toHaveLength(0);
  });

  it("a report whose script resolves outside the install (a symlink out) is failed, never run", async () => {
    const ws = saveWorkspace();
    const outside = join(tmp, "outside.sh");
    writeFileSync(outside, "echo '{}'\n");
    symlinkSync(outside, join(installPath, "scripts", "escape.sh"));
    const { run, calls } = fakeRunner(() => "{}");
    await refreshed(deps(contract({ reports: [{ name: "escape", script: "scripts/escape.sh", args: [], schema_version: null, typical_seconds: null, host_mode_safe: "unknown", scope: null }] }), run), ws);
    expect(calls).toHaveLength(0);
    expect(readReportResults(store, ws.id)[0]).toMatchObject({ status: "failed", reason: "script is outside the install", result_path: null });
  });

  it("a report name that can't be a file name is skipped (unsafe_name), never run", async () => {
    const ws = saveWorkspace();
    const { run, calls } = fakeRunner(() => "{}");
    const answer = await refreshed(deps(contract({ reports: [report("ok"), { ...report("x"), name: "../escape" }] }), run), ws);
    expect(answer.skipped).toEqual([{ report: "../escape", reason: "unsafe_name" }]);
    expect(calls.map((c) => c.script)).toEqual([join(installPath, "scripts/ok.sh")]);
  });

  it("with no resolveInstall it resolves the install from the kernel's settings (a configured path) and reads its contract", async () => {
    const ws = saveWorkspace();
    writeLoomwrightInstall(installPath, "cockpitPartial");
    const { run, calls } = fakeRunner(() => "{}");
    const answer = await refreshed({ store, now: () => clock, loomwright: { configured: installPath }, run, baseEnv: {}, warn: () => undefined }, ws);
    expect(answer.started).toEqual(["backlog"]);
    expect(calls[0]).toMatchObject({ script: join(installPath, "scripts/automate-helpers.sh"), args: ["backlog", "--json", "--offline"], cwd: wsPath });
    expect(calls[0]!.options.env).toMatchObject({ LOOMWRIGHT_HOST_MODE: "1", LOOMWRIGHT_HOST_STATE_DIR: expect.any(String) });
    const missing = refreshReports({ store, now: () => clock, loomwright: { configured: join(tmp, "no-install") }, run }, ws);
    expect(missing).toMatchObject({ ok: false, error: "loomwright_unavailable" });
  });

  it("a good body that can't be written is recorded failed (result not written), keeping no path", async () => {
    const ws = saveWorkspace();
    mkdirSync(dataDir, { recursive: true });
    writeFileSync(join(dataDir, LOOMWRIGHT_REPORTS_DIR), "a file where the dir should be");
    const { run } = fakeRunner(() => "{}");
    await refreshed(deps(ONE("janitor"), run), ws);
    expect(readReportResults(store, ws.id)[0]).toMatchObject({ status: "failed", result_path: null, reason: expect.stringMatching(/^result not written: /) });
  });

  it("a run that ends after the store closed records nothing and never throws", async () => {
    const ws = saveWorkspace();
    const { run, release } = deferredRunner("{}");
    const warned: string[] = [];
    const answer = refreshReports(deps(ONE("janitor"), run, { warn: (l) => warned.push(l) }), ws);
    store.close();
    release();
    if (answer.ok) await expect(answer.done).resolves.toBeUndefined();
    expect(warned).toEqual([]);
  });

  it("a row write that throws goes to warn, and the refresh still settles", async () => {
    const ws = saveWorkspace();
    const { run } = fakeRunner(() => "{}");
    const warned: string[] = [];
    store.prepare("CREATE TRIGGER refuse BEFORE INSERT ON loomwright_report_results BEGIN SELECT RAISE(ABORT, 'refused by test'); END").run();
    await refreshed(deps(ONE("janitor"), run, { warn: (l) => warned.push(l) }), ws);
    expect(warned).toEqual([`loomwright report janitor for workspace ${ws.id}: not recorded: refused by test`]);
  });

  it("a workspace removed while its run goes on gets no row and no file", async () => {
    const ws = saveWorkspace();
    const { run, release } = deferredRunner("{}");
    const answer = refreshReports(deps(ONE("janitor"), run), ws);
    store.prepare("DELETE FROM saved_workspaces WHERE id = ?").run(ws.id);
    release();
    if (answer.ok) await answer.done;
    expect(readReportResults(store, ws.id)).toEqual([]);
    expect(() => readdirSync(join(dataDir, LOOMWRIGHT_REPORTS_DIR, String(ws.id)))).toThrow();
  });
});

describe("one run per workspace and report: a second refresh joins it", () => {
  it("two refreshes while one runs start one process; the second lists it as joined and settles when it ends", async () => {
    const ws = saveWorkspace();
    const { run, calls, release } = deferredRunner('{"n":1}');
    const d = deps(ONE("janitor"), run);
    const first = refreshReports(d, ws);
    const second = refreshReports(d, ws);
    expect(first).toMatchObject({ ok: true, started: ["janitor"], joined: [] });
    expect(second).toMatchObject({ ok: true, started: [], joined: ["janitor"] });
    expect(calls).toHaveLength(1);
    expect(workspaceReportsView(store, ws, resolveCockpitContract(ONE("janitor")), clock).reports[0]!.running).toBe(true);
    release();
    if (second.ok) await second.done;
    expect(readReportResults(store, ws.id)[0]!.status).toBe("ok");
    // Ended: the next refresh starts a new run.
    const third = refreshReports(d, ws);
    expect(third).toMatchObject({ ok: true, started: ["janitor"] });
    expect(calls).toHaveLength(2);
    release();
    if (third.ok) await third.done;
  });

  it("while a re-run goes on its row reads finished_at null with the earlier status, reason and result_path kept", async () => {
    const ws = saveWorkspace();
    let release = (): void => undefined;
    let first = true;
    const run: ReportRunner = () => {
      if (first) {
        first = false;
        return Promise.resolve('{"v":1}');
      }
      return new Promise((done) => (release = () => done('{"v":2}')));
    };
    const d = deps(ONE("janitor"), run);
    await refreshed(d, ws);
    const before = readReportResults(store, ws.id)[0]!;
    clock = new Date(T0.getTime() + 120_000);
    const again = refreshReports(d, ws);
    expect(readReportResults(store, ws.id)[0]).toEqual({ ...before, started_at: clock.toISOString(), finished_at: null });
    expect(workspaceReportsView(store, ws, resolveCockpitContract(ONE("janitor")), clock).reports[0]).toMatchObject({ running: true, age_seconds: null, status: "ok", has_result: true });
    expect(cachedReportBodies(store, ws)[0]!.body).toEqual({ v: 1 });
    release();
    if (again.ok) await again.done;
    expect(readReportResults(store, ws.id)[0]).toMatchObject({ status: "ok", finished_at: clock.toISOString() });
    expect(cachedReportBodies(store, ws)[0]!.body).toEqual({ v: 2 });
  });

  it("another workspace's run of the same report is its own run", () => {
    const a = saveWorkspace();
    const otherPath = join(tmp, "ws2");
    mkdirSync(otherPath);
    const b = saveWorkspace(otherPath);
    const { run, calls, release } = deferredRunner("{}");
    refreshReports(deps(ONE("janitor"), run), a);
    expect(refreshReports(deps(ONE("janitor"), run), b)).toMatchObject({ ok: true, started: ["janitor"] });
    expect(calls).toHaveLength(2);
    release();
  });
});

// ---- Outcomes -------------------------------------------------------------------------------------------------------

describe("each report outcome is recorded with a one-line reason; the last good body is kept as stale", () => {
  const cases: [string, string | Error, string, string][] = [
    ["non-zero exit", exitError(3, "\nboom: jq missing\nmore"), "failed", "exit 3: boom: jq missing"],
    ["timeout", Object.assign(new Error("killed"), { killed: true, signal: "SIGTERM", code: null, stderr: "" }), "timeout", "timed out"],
    ["non-JSON", "hello there\n", "unreadable", "output is not JSON"],
    ["empty output", "  \n", "unreadable", "empty output"],
    ["a top-level error", '{"schema_version":1,"error":"jq not found"}', "unreadable", "report error: jq not found"],
    ["too much output", Object.assign(new Error("maxBuffer"), { code: "ERR_CHILD_PROCESS_STDIO_MAXBUFFER", killed: true, signal: "SIGTERM", stderr: "" }), "unreadable", `output larger than ${REPORT_MAX_OUTPUT_BYTES} bytes`],
  ];
  for (const [what, answer, status, reason] of cases) {
    it(`${what} is ${status} (${reason}), and the earlier good result_path and body are kept`, async () => {
      const ws = saveWorkspace();
      let next: string | Error = '{"good":true}';
      const { run } = fakeRunner(() => next);
      const d = deps(ONE("janitor"), run);
      await refreshed(d, ws);
      const good = readReportResults(store, ws.id)[0]!;
      expect(good.status).toBe("ok");
      next = answer;
      clock = new Date(T0.getTime() + 60_000);
      await refreshed(d, ws);
      const row = readReportResults(store, ws.id)[0]!;
      expect(row).toMatchObject({ status, reason, result_path: good.result_path, finished_at: clock.toISOString() });
      const bodies = cachedReportBodies(store, ws);
      expect(bodies).toEqual([{ report: "janitor", body: { good: true }, stale: true, fingerprint: expect.stringMatching(/^[0-9a-f]{64}$/) }]);
      const view = workspaceReportsView(store, ws, resolveCockpitContract(ONE("janitor")), clock).reports[0]!;
      expect(view).toMatchObject({ status, stale: true, has_result: true });
    });
  }

  it("a first run that fails has no result (result_path null), never a guessed body", async () => {
    const ws = saveWorkspace();
    const { run } = fakeRunner(() => exitError(1, "nope"));
    await refreshed(deps(ONE("janitor"), run), ws);
    expect(readReportResults(store, ws.id)[0]).toMatchObject({ status: "failed", reason: "exit 1: nope", result_path: null });
    expect(cachedReportBodies(store, ws)).toEqual([]);
  });

  it("a long or multi-line reason is one line clipped to LOOMWRIGHT_REPORT_REASON_MAX", async () => {
    const ws = saveWorkspace();
    const { run } = fakeRunner(() => exitError(2, `${"x".repeat(1000)}‮\nsecond`));
    await refreshed(deps(ONE("janitor"), run), ws);
    const reason = readReportResults(store, ws.id)[0]!.reason!;
    expect(reason.length).toBe(LOOMWRIGHT_REPORT_REASON_MAX);
    expect(reason).not.toMatch(/[\n‮]/);
    expect(reason.endsWith("…")).toBe(true);
  });

  it("output over the bound that the runner still returned is unreadable", async () => {
    const ws = saveWorkspace();
    const { run } = fakeRunner(() => `"${"a".repeat(REPORT_MAX_OUTPUT_BYTES)}"`);
    await refreshed(deps(ONE("janitor"), run), ws);
    expect(readReportResults(store, ws.id)[0]).toMatchObject({ status: "unreadable", result_path: null });
  });

  it("parseReportOutput: JSON, JSONL, not JSON, a top-level error (string or not)", () => {
    expect(parseReportOutput('{"a":1}')).toEqual({ ok: true, body: { a: 1 } });
    expect(parseReportOutput("[1,2]")).toEqual({ ok: true, body: [1, 2] });
    expect(parseReportOutput('{"a":1}\n\n{"a":2}')).toEqual({ ok: true, body: [{ a: 1 }, { a: 2 }] });
    expect(parseReportOutput('{"a":1}\nnope')).toEqual({ ok: false, reason: "output is not JSON" });
    expect(parseReportOutput('{"error":{"code":7}}')).toEqual({ ok: false, reason: 'report error: {"code":7}' });
    // lc-2 probe: 18.3.0's build-feature-scorecard.sh --json prints `"error": null` on a good run.
    expect(parseReportOutput('{"schema_version":1,"status":"ok","error":null,"features":[]}')).toEqual({ ok: true, body: { schema_version: 1, status: "ok", error: null, features: [] } });
  });
});

// ---- Host-mode unsafe (AC1, kernel side) ---------------------------------------------------------------------------

describe("a report the host-mode probe or its source marks unsafe is never run", () => {
  it("the probe-found set is keyed by exact version and frozen; 18.3.0 has an entry", () => {
    expect(Object.isFrozen(HOST_MODE_UNSAFE_REPORTS)).toBe(true);
    expect(Object.hasOwn(HOST_MODE_UNSAFE_REPORTS, "18.3.0")).toBe(true);
    expect(Object.isFrozen(HOST_MODE_UNSAFE_REPORTS["18.3.0"])).toBe(true);
  });

  it("a report named in the probe-found set for the install's version is skipped (host_mode_unsafe) and never run; other versions are not affected", async () => {
    const ws = saveWorkspace();
    const { run, calls } = fakeRunner(() => "{}");
    const unsafeReports = { "18.3.0": ["curation-status"] };
    const answer = await refreshed(deps(contract(), run, { unsafeReports }), ws);
    expect(answer.skipped).toEqual([{ report: "curation-status", reason: "host_mode_unsafe" }]);
    expect(calls.some((c) => c.script.endsWith("curation-status.sh"))).toBe(false);
    expect(calls).toHaveLength(PINNED_COCKPIT_CONTRACTS["18.3.0"]!.reports.length - 1);
    expect(isHostModeUnsafe({ name: "curation-status", host_mode_safe: "unknown" }, "18.4.0", unsafeReports)).toBe(false);
    expect(isHostModeUnsafe({ name: "__proto__", host_mode_safe: "unknown" }, "__proto__", unsafeReports)).toBe(false);
    const view = workspaceReportsView(store, ws, resolveCockpitContract(contract()), clock, unsafeReports);
    expect(view.reports.find((r) => r.report === "curation-status")).toMatchObject({ host_mode_unsafe: true, status: null });
  });

  it("a report whose source says host_mode_safe: false is skipped and never run, whatever the set says", async () => {
    const ws = saveWorkspace();
    const { run, calls } = fakeRunner(() => "{}");
    const answer = await refreshed(deps(contract({ reports: [report("writes", { host_mode_safe: false }), report("reads", { host_mode_safe: true })] }), run), ws);
    expect(answer.skipped).toEqual([{ report: "writes", reason: "host_mode_unsafe" }]);
    expect(answer.started).toEqual(["reads"]);
    expect(calls).toHaveLength(1);
  });

  it("named explicitly, an unsafe report is still skipped", async () => {
    const ws = saveWorkspace();
    const { run, calls } = fakeRunner(() => "{}");
    const answer = await refreshed(deps(contract(), run, { unsafeReports: { "18.3.0": ["janitor"] } }), ws, ["janitor"]);
    expect(answer).toMatchObject({ started: [], skipped: [{ report: "janitor", reason: "host_mode_unsafe" }] });
    expect(calls).toHaveLength(0);
  });
});

// ---- Signals --------------------------------------------------------------------------------------------------------

describe("evaluateSignals judges each signal's JSON pointer and op against its report's last good body", () => {
  const sig = (field: string, op: CockpitSignal["op"], value: CockpitSignal["value"], reportName = "r"): CockpitSignal => ({
    id: `${field}-${op}`,
    report: reportName,
    field,
    op,
    value,
    severity: "attention",
    resolve: { command: "janitor", args: [] },
    explain: null,
  });
  const body = (b: unknown, stale = false): ReadonlyMap<string, SignalBody> => new Map([["r", { body: b, stale }]]);
  const state = (s: CockpitSignal, b: unknown): string => evaluateSignals([s], body(b))[0]!.state;

  it("each op", () => {
    const doc = { n: 3, s: "x", t: true, list: [1], none: [], obj: {}, nul: null };
    expect(state(sig("/n", "gt", 2), doc)).toBe("hit");
    expect(state(sig("/n", "gt", 3), doc)).toBe("clear");
    expect(state(sig("/n", "gte", 3), doc)).toBe("hit");
    expect(state(sig("/n", "lt", 3), doc)).toBe("clear");
    expect(state(sig("/n", "lte", 3), doc)).toBe("hit");
    expect(state(sig("/s", "eq", "x"), doc)).toBe("hit");
    expect(state(sig("/s", "ne", "x"), doc)).toBe("clear");
    expect(state(sig("/t", "eq", true), doc)).toBe("hit");
    expect(state(sig("/n", "eq", "3"), doc)).toBe("clear");
    expect(state(sig("/list", "non_empty", null), doc)).toBe("hit");
    expect(state(sig("/none", "empty", null), doc)).toBe("hit");
    expect(state(sig("/obj", "empty", null), doc)).toBe("hit");
    expect(state(sig("/nul", "empty", null), doc)).toBe("hit");
    expect(state(sig("/s", "non_empty", null), doc)).toBe("hit");
  });

  it("a missing field or one the op can't compare is no_field; no body is no_result", () => {
    const doc = { s: "3", list: [1], n: 1 };
    expect(state(sig("/missing", "gt", 0), doc)).toBe("no_field");
    expect(state(sig("/s", "gt", 0), doc)).toBe("no_field");
    expect(state(sig("/list", "eq", 1), doc)).toBe("no_field");
    expect(state(sig("/n", "empty", null), doc)).toBe("no_field");
    expect(evaluateSignals([sig("/n", "gt", 0, "other")], body(doc))[0]).toMatchObject({ state: "no_result", fingerprint: null, stale: false });
  });

  it("the pointer follows RFC 6901 escapes and array indexes, and never reads the prototype", () => {
    const doc = { "a/b": { "c~d": [10, 20] } };
    expect(readJsonPointer(doc, "/a~1b/c~0d/1")).toBe(20);
    expect(readJsonPointer(doc, "/a~1b/c~0d/01")).toBeUndefined();
    expect(readJsonPointer(doc, "/a~1b/c~0d/2")).toBeUndefined();
    expect(readJsonPointer(doc, "")).toBe(doc);
    expect(readJsonPointer({}, "/constructor")).toBeUndefined();
    expect(readJsonPointer({}, "/__proto__")).toBeUndefined();
  });

  it("a hit carries its stale flag and its signal fingerprint (a signal start dedupes on id + fingerprint)", () => {
    const [hit] = evaluateSignals([sig("/n", "gt", 0)], body({ n: 1 }, true));
    expect(hit).toMatchObject({ state: "hit", stale: true, fingerprint: signalFingerprint(sig("/n", "gt", 0), 1, "hit"), resolve: { command: "janitor", args: [] } });
  });

  it("the fingerprint is sha256 of the key-sorted JSON of what the signal evaluates (canonicalJson): byte-identical to the text a hand sort gives", () => {
    // Pin: the fingerprint moved from a local copy to the approvals store's canonicalJson; a changed byte here would
    // re-start every recorded signal run's dedupe pair.
    const sha = (text: string): string => createHash("sha256").update(text).digest("hex");
    const s = { id: "s", field: "/n", op: "gt" as const, value: 0 };
    expect(signalFingerprint(s, { b: [2, { d: 4, c: 3 }], a: 1 }, "hit")).toBe(sha('{"actual":{"at":{"a":1,"b":[2,{"c":3,"d":4}]}},"field":"/n","id":"s","op":"gt","state":"hit","value":0}'));
    expect(signalFingerprint(s, undefined, "no_field")).toBe(sha('{"actual":{"absent":true},"field":"/n","id":"s","op":"gt","state":"no_field","value":0}'));
    expect(signalFingerprint({ ...s, op: "non_empty", value: null }, null, "clear")).toBe(sha('{"actual":{"at":null},"field":"/n","id":"s","op":"non_empty","state":"clear","value":null}'));
  });

  it("the fingerprint is the signal and its field's value, not the whole body: a generated_at change keeps it", () => {
    // Pin: fingerprinting the whole body gives the two janitor bodies below two fingerprints, so a signal start runs twice.
    const s = sig("/summary/actionable", "gt", 0);
    const fp = (b: unknown): string | null => evaluateSignals([s], body(b))[0]!.fingerprint;
    const first = fp({ generated_at: "2026-12-03T10:00:00Z", summary: { actionable: 2 }, groups: [] });
    expect(fp({ generated_at: "2026-12-03T11:00:00Z", summary: { actionable: 2 }, groups: [{ rows: [] }] })).toBe(first);
    expect(fp({ summary: { actionable: 3 } })).not.toBe(first);
    // Key order inside the field's value does not matter; another signal on the same body has its own fingerprint.
    const obj = sig("/o", "non_empty", null);
    expect(evaluateSignals([obj], body({ o: { a: 1, b: 2 } }))[0]!.fingerprint).toBe(evaluateSignals([obj], body({ o: { b: 2, a: 1 } }))[0]!.fingerprint);
    expect(evaluateSignals([sig("/summary/actionable", "gte", 1)], body({ summary: { actionable: 2 } }))[0]!.fingerprint).not.toBe(first);
    expect(first).toMatch(/^[0-9a-f]{64}$/);
  });

  it("the overview's signals: the pinned janitor-actionable signal hits on the last good janitor body", async () => {
    const ws = saveWorkspace();
    const { run } = fakeRunner((name) => (name === "janitor-report" ? '{"summary":{"actionable":2}}' : name === "automate-helpers" ? '{"stale_runs":[],"totals":{"unknown":0,"follow_up":3}}' : "{}"));
    await refreshed(deps(contract(), run), ws);
    const view = workspaceReportsView(store, ws, resolveCockpitContract(contract()), clock);
    const states = Object.fromEntries(view.signals.map((s) => [s.id, s.state]));
    expect(states).toEqual({ "janitor-actionable": "hit", "backlog-stale-runs": "clear", "backlog-unknown": "clear", "backlog-follow-up": "hit" });
    expect(view.signals.every((s) => /^[0-9a-f]{64}$/.test(s.fingerprint ?? ""))).toBe(true);
  });
});

// ---- Overview data and untrusted values ------------------------------------------------------------------------------

describe("the overview and workspace data treat every report value as untrusted", () => {
  it("each report's status and age; a never-run report reads null; a stored row the install dropped reads declared: false", async () => {
    const ws = saveWorkspace();
    const { run } = fakeRunner(() => "{}");
    await refreshed(deps(contract({ reports: [report("gone"), report("kept")] }), run), ws, ["gone"]);
    clock = new Date(T0.getTime() + 90_500);
    const view = workspaceReportsView(store, ws, resolveCockpitContract(contract({ reports: [report("kept")] })), clock);
    expect(view.workspace_id).toBe(ws.id);
    expect(view.schedule).toBeNull();
    expect(view.reports).toEqual([
      expect.objectContaining({ report: "kept", declared: true, status: null, age_seconds: null, has_result: false, running: false, source: "contract" }),
      expect.objectContaining({ report: "gone", declared: false, status: "ok", age_seconds: 90, has_result: true, stale: false, source: null }),
    ]);
  });

  it("with no install (cockpit null) it lists the stored rows and evaluates no signal", async () => {
    const ws = saveWorkspace();
    const { run } = fakeRunner(() => "{}");
    await refreshed(deps(ONE("janitor"), run), ws);
    const view = workspaceReportsView(store, ws, null, clock);
    expect(view.reports.map((r) => [r.report, r.declared])).toEqual([["janitor", false]]);
    expect(view.signals).toEqual([]);
  });

  it("cached bodies are clipped data: control and bidi characters gone, long strings cut, deep nesting null, __proto__ a plain key", async () => {
    const ws = saveWorkspace();
    let deep: unknown = "bottom";
    for (let i = 0; i < 40; i++) deep = [deep];
    const printed = `{"__proto__":{"polluted":true},"text":"a\\u202eb\\u0007c\\nline","long":"${"y".repeat(5000)}","deep":${JSON.stringify(deep)},"html":"<script>alert(1)</script>"}`;
    const { run } = fakeRunner(() => printed);
    await refreshed(deps(ONE("janitor"), run), ws);
    const [served] = cachedReportBodies(store, ws);
    const b = served!.body as Record<string, unknown>;
    expect(Object.getPrototypeOf(b)).toBe(Object.prototype);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    expect(Object.hasOwn(b, "__proto__")).toBe(true);
    expect(b.text).toBe("a b c\nline");
    expect((b.long as string).length).toBe(2000);
    expect(b.html).toBe("<script>alert(1)</script>");
    let at: unknown = b.deep;
    let depth = 1;
    while (Array.isArray(at)) {
      at = at[0];
      depth++;
    }
    expect(at).toBeNull();
    expect(depth).toBeLessThanOrEqual(33);
    expect(untrustedReportValue(Array.from({ length: 3000 }, (_, i) => i))).toHaveLength(2000);
  });

  it("a result_path that points outside the workspace's reports dir is never read", async () => {
    const ws = saveWorkspace();
    writeFileSync(join(tmp, "secret.json"), '{"secret":1}');
    store
      .prepare("INSERT INTO loomwright_report_results (workspace_id, report, source, plugin_version, started_at, finished_at, status, reason, result_path) VALUES (?, 'x', 'pinned', '18.3.0', ?, ?, 'ok', NULL, ?)")
      .run(ws.id, T0.toISOString(), T0.toISOString(), "../secret.json");
    expect(cachedReportBodies(store, ws)).toEqual([]);
  });
});

// ---- The schedule file ----------------------------------------------------------------------------------------------

describe("the owner's schedule file: whole minutes ≥ 5 or null, owner-only, keyed by id and checked by path", () => {
  it("parseReportScheduleInput accepts {interval_minutes: N ≥ 5 | null} only", () => {
    expect(parseReportScheduleInput({ interval_minutes: 5 })).toEqual({ ok: true, interval_minutes: 5 });
    expect(parseReportScheduleInput({ interval_minutes: null })).toEqual({ ok: true, interval_minutes: null });
    for (const bad of [{ interval_minutes: 4 }, { interval_minutes: 5.5 }, { interval_minutes: "10" }, { interval_minutes: -10 }, {}, { interval_minutes: 10, extra: 1 }, [], null, "10", { interval_minutes: 1e12 }]) {
      expect(parseReportScheduleInput(bad).ok).toBe(false);
    }
  });

  it("set, read, clear: written atomically to config/loomwright-schedules.json (mode 0600), every other entry kept as it is", () => {
    const ws = saveWorkspace();
    mkdirSync(join(dataDir, "config"), { recursive: true });
    writeFileSync(join(dataDir, LOOMWRIGHT_SCHEDULES_FILE), JSON.stringify({ "999": { hand: "edited" } }));
    expect(setReportSchedule(dataDir, ws, 15, T0)).toEqual({ ok: true, schedule: { path: wsPath, interval_minutes: 15, set_at: T0.toISOString() } });
    const file = join(dataDir, LOOMWRIGHT_SCHEDULES_FILE);
    expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(JSON.parse(readFileSync(file, "utf8"))).toEqual({ "999": { hand: "edited" }, [String(ws.id)]: { path: wsPath, interval_minutes: 15, set_at: T0.toISOString() } });
    expect(readdirSync(join(dataDir, "config"))).toEqual(["loomwright-schedules.json"]);
    expect(readReportSchedule(dataDir, ws)).toMatchObject({ interval_minutes: 15 });
    expect(setReportSchedule(dataDir, ws, null, T0)).toEqual({ ok: true, schedule: null });
    expect(readReportSchedule(dataDir, ws)).toBeNull();
    expect(JSON.parse(readFileSync(file, "utf8"))).toEqual({ "999": { hand: "edited" } });
  });

  it("an interval that is not whole minutes ≥ 5 is refused (invalid_input) and nothing is written", () => {
    const ws = saveWorkspace();
    expect(setReportSchedule(dataDir, ws, 4, T0)).toMatchObject({ ok: false, error: "invalid_input" });
    expect(setReportSchedule(dataDir, ws, 7.5, T0)).toMatchObject({ ok: false, error: "invalid_input" });
    expect(() => statSync(join(dataDir, LOOMWRIGHT_SCHEDULES_FILE))).toThrow();
  });

  it("a file that is not a JSON object is never overwritten (schedules_unreadable) and reads as every schedule off", () => {
    const ws = saveWorkspace();
    mkdirSync(join(dataDir, "config"), { recursive: true });
    for (const text of ["{ broken", `[{"${ws.id}":1}]`]) {
      writeFileSync(join(dataDir, LOOMWRIGHT_SCHEDULES_FILE), text);
      expect(setReportSchedule(dataDir, ws, 10, T0)).toMatchObject({ ok: false, error: "schedules_unreadable" });
      expect(readFileSync(join(dataDir, LOOMWRIGHT_SCHEDULES_FILE), "utf8")).toBe(text);
      expect(readReportSchedule(dataDir, ws)).toBeNull();
      expect(dropReportSchedule(dataDir, ws.id)).toBe(false);
    }
  });

  it("an entry whose path is not the workspace's path is ignored (a reused id never inherits a schedule)", () => {
    const ws = saveWorkspace();
    setReportSchedule(dataDir, { id: ws.id, path: join(tmp, "removed-folder") }, 5, T0);
    expect(readReportSchedule(dataDir, ws)).toBeNull();
    expect(readReportSchedule(dataDir, { id: ws.id, path: join(tmp, "removed-folder") })).toMatchObject({ interval_minutes: 5 });
  });

  it("a hand-edited entry that is not valid reads as off", () => {
    const ws = saveWorkspace();
    mkdirSync(join(dataDir, "config"), { recursive: true });
    writeFileSync(join(dataDir, LOOMWRIGHT_SCHEDULES_FILE), JSON.stringify({ [String(ws.id)]: { path: wsPath, interval_minutes: 2, set_at: "x" } }));
    expect(readReportSchedule(dataDir, ws)).toBeNull();
  });

  it("dropReportSchedule removes only that workspace's entry", () => {
    const ws = saveWorkspace();
    setReportSchedule(dataDir, ws, 5, T0);
    setReportSchedule(dataDir, { id: 77, path: "/other" }, 6, T0);
    expect(dropReportSchedule(dataDir, ws.id)).toBe(true);
    expect(dropReportSchedule(dataDir, ws.id)).toBe(false);
    expect(Object.keys(JSON.parse(readFileSync(join(dataDir, LOOMWRIGHT_SCHEDULES_FILE), "utf8")))).toEqual(["77"]);
  });
});

// ---- Due work -------------------------------------------------------------------------------------------------------

describe("runDueReportRefreshes: scheduled refresh is off by default and runs on the owner's interval", () => {
  function due(c: LoomwrightContract, run: ReportRunner, list: () => readonly ScheduledWorkspace[]): DueReportDeps {
    return { ...deps(c, run), listWorkspaces: list };
  }

  it("with no schedule stored, no tick runs any report (no kernel default)", async () => {
    const ws = saveWorkspace();
    const { run, calls } = fakeRunner(() => "{}");
    const d = due(ONE("janitor"), run, () => [{ ...ws, state: "ready" }]);
    for (let i = 0; i < 5; i++) {
      clock = new Date(T0.getTime() + i * 3_600_000);
      expect(runDueReportRefreshes(d).refreshed).toEqual([]);
    }
    expect(calls).toHaveLength(0);
  });

  it("a stored interval refreshes at once, then not again until the interval has passed since the last run started", async () => {
    const ws = saveWorkspace();
    setReportSchedule(dataDir, ws, 5, T0);
    const { run, calls } = fakeRunner(() => "{}");
    const d = due(ONE("janitor"), run, () => [{ ...ws, state: "ready" }]);
    const first = runDueReportRefreshes(d);
    expect(first.refreshed).toHaveLength(1);
    const answer = first.refreshed[0]!.answer;
    if (answer.ok) await answer.done;
    expect(calls).toHaveLength(1);
    clock = new Date(T0.getTime() + 4 * 60_000 + 59_000);
    expect(runDueReportRefreshes(d).refreshed).toEqual([]);
    clock = new Date(T0.getTime() + 5 * 60_000);
    const later = runDueReportRefreshes(d).refreshed[0]!.answer;
    if (later.ok) await later.done;
    expect(calls).toHaveLength(2);
  });

  it("a refresh the owner started counts: the schedule waits its interval from that run", async () => {
    const ws = saveWorkspace();
    const { run, calls } = fakeRunner(() => "{}");
    await refreshed(deps(ONE("janitor"), run), ws);
    setReportSchedule(dataDir, ws, 10, T0);
    clock = new Date(T0.getTime() + 9 * 60_000);
    expect(runDueReportRefreshes(due(ONE("janitor"), run, () => [{ ...ws, state: "ready" }])).refreshed).toEqual([]);
    expect(calls).toHaveLength(1);
  });

  it("an install that resolves nothing is retried at most once per interval, never every tick", () => {
    const ws = saveWorkspace();
    setReportSchedule(dataDir, ws, 5, T0);
    const { run } = fakeRunner(() => "{}");
    let tries = 0;
    const d: DueReportDeps = { ...due(ONE("janitor"), run, () => [{ ...ws, state: "ready" }]), resolveInstall: () => { tries++; throw new Error("none"); } };
    runDueReportRefreshes(d);
    clock = new Date(T0.getTime() + 1_000);
    runDueReportRefreshes(d);
    expect(tries).toBe(1);
  });

  it("skipped while the kill switch is engaged, and resumes once it is released", async () => {
    const ws = saveWorkspace();
    setReportSchedule(dataDir, ws, 5, T0);
    const { run, calls } = fakeRunner(() => "{}");
    const d = due(ONE("janitor"), run, () => [{ ...ws, state: "ready" }]);
    engageKillSwitch(store, T0.toISOString());
    expect(runDueReportRefreshes(d).refreshed).toEqual([]);
    expect(calls).toHaveLength(0);
    releaseKillSwitch(store, T0.toISOString());
    const answer = runDueReportRefreshes(d).refreshed[0]!.answer;
    if (answer.ok) await answer.done;
    expect(calls).toHaveLength(1);
  });

  it("a workspace that reads missing or unreadable is skipped", () => {
    const ws = saveWorkspace();
    setReportSchedule(dataDir, ws, 5, T0);
    const { run, calls } = fakeRunner(() => "{}");
    for (const state of ["missing", "unreadable"] as const) expect(runDueReportRefreshes(due(ONE("janitor"), run, () => [{ ...ws, state }])).refreshed).toEqual([]);
    expect(calls).toHaveLength(0);
  });

  it("a schedule entry stored for another path is ignored by the due work", () => {
    const ws = saveWorkspace();
    setReportSchedule(dataDir, { id: ws.id, path: join(tmp, "old-folder") }, 5, T0);
    const { run, calls } = fakeRunner(() => "{}");
    expect(runDueReportRefreshes(due(ONE("janitor"), run, () => [{ ...ws, state: "ready" }])).refreshed).toEqual([]);
    expect(calls).toHaveLength(0);
  });

  it("the overview carries the workspace's schedule", () => {
    const ws = saveWorkspace();
    setReportSchedule(dataDir, ws, 30, T0);
    expect(workspaceReportsView(store, ws, null, clock).schedule).toEqual({ path: wsPath, interval_minutes: 30, set_at: T0.toISOString() });
  });
});

// ---- The real runner ------------------------------------------------------------------------------------------------

describe("runReportScript: bash by path, in cwd, with the given env, timeout and bound", () => {
  function script(name: string, body: string): string {
    const path = join(tmp, name);
    writeFileSync(path, body);
    return path;
  }

  it("runs the script in cwd with exactly the given env", async () => {
    const s = script("env.sh", 'printf \'{"cwd":"%s","mode":"%s","key":"%s"}\' "$PWD" "$LOOMWRIGHT_HOST_MODE" "${ANTHROPIC_API_KEY:-none}"\n');
    const env = reportEnv({ PATH: process.env.PATH, ANTHROPIC_API_KEY: "sk" }, HOST, join(tmp, "state"));
    const out = await runReportScript(s, [], wsPath, { env, timeoutMs: 10_000, maxBytes: 1024 });
    const parsed = JSON.parse(out) as { cwd: string; mode: string; key: string };
    expect(parsed.mode).toBe("1");
    expect(parsed.key).toBe("none");
    expect(statSync(parsed.cwd).ino).toBe(statSync(wsPath).ino);
  });

  it("an end-to-end refresh with the real runner records each outcome", async () => {
    const ws = saveWorkspace();
    writeFileSync(join(installPath, "scripts", "good.sh"), 'echo "{\\"mode\\":\\"$LOOMWRIGHT_HOST_MODE\\"}"\n');
    writeFileSync(join(installPath, "scripts", "bad.sh"), "echo 'broken: reason' >&2\nexit 4\n");
    const c = contract({
      reports: [
        { name: "good", script: "scripts/good.sh", args: [], schema_version: null, typical_seconds: 1, host_mode_safe: "unknown", scope: null },
        { name: "bad", script: "scripts/bad.sh", args: [], schema_version: null, typical_seconds: 1, host_mode_safe: "unknown", scope: null },
      ],
    });
    await refreshed({ store, now: () => clock, resolveInstall: () => ({ installPath, contract: c }), baseEnv: { PATH: process.env.PATH }, warn: () => undefined }, ws);
    const rows = Object.fromEntries(readReportResults(store, ws.id).map((r) => [r.report, r]));
    expect(rows.good).toMatchObject({ status: "ok" });
    expect(rows.bad).toMatchObject({ status: "failed", reason: "exit 4: broken: reason" });
    expect(cachedReportBodies(store, ws).find((b) => b.report === "good")!.body).toEqual({ mode: "1" });
  });

  it("a run past its timeout rejects as a timeout; stdout past the bound rejects as too large", async () => {
    const ws = saveWorkspace();
    const slow = script("slow.sh", "sleep 5\n");
    const loud = script("loud.sh", "head -c 5000 /dev/zero | tr '\\0' a\n");
    const env = { PATH: process.env.PATH ?? "/usr/bin:/bin" };
    const timedOut = await runReportScript(slow, [], wsPath, { env, timeoutMs: 200, maxBytes: 1024 }).catch((e: unknown) => e);
    expect(timedOut).toMatchObject({ killed: true });
    const big = await runReportScript(loud, [], wsPath, { env, timeoutMs: 10_000, maxBytes: 1024 }).catch((e: unknown) => e);
    expect(big).toMatchObject({ code: "ERR_CHILD_PROCESS_STDIO_MAXBUFFER" });
    // Recorded through the engine's classification.
    const answers: Record<string, unknown> = { slow: timedOut, loud: big };
    const { run } = fakeRunner((name) => answers[name] as Error);
    writeFileSync(join(installPath, "scripts", "slow.sh"), "");
    writeFileSync(join(installPath, "scripts", "loud.sh"), "");
    await refreshed(deps(contract({ reports: [report("slow"), report("loud")] }), run), ws);
    const rows = Object.fromEntries(readReportResults(store, ws.id).map((r) => [r.report, r.status]));
    expect(rows).toEqual({ loud: "unreadable", slow: "timeout" });
  });
});
