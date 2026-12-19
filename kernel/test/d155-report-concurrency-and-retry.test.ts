// D155: a refresh's reports run a few at a time (`REPORT_RUN_CONCURRENCY`), and a report whose last run timed out runs
// again on its own (`runDueReportRetries`: backoff, capped, only while Loomwright's `machine-load` reads `ok`).
//
// The live case (Studio DB, workspace 3, vikashruhilgit/loomwright, read with `sqlite3 -readonly`): all nine reports
// started at 2026-12-18T03:20:54Z, ~10 min after a kernel restart under load ~144. `backlog` ran its full 600 s and
// `setup-status` ~96 s, both recorded `timeout`; nothing ran them again, and a day later the page still read "Backlog
// timed out … (stale: the last refresh failed 1 d ago; an earlier good result is kept)".
//
// Injected runners and a hand-built contract over a temp install and a real `Store`; never a real Loomwright install.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { engageKillSwitch } from "../src/api/kill-switch.js";
import { resolveCockpitContract } from "../src/loomwright/cockpit-contract.js";
import type { CockpitReport } from "../src/loomwright/cockpit-contract.js";
import type { LoomwrightContract } from "../src/loomwright/contract.js";
import {
  REPORT_RETRY_BASE_MS,
  REPORT_RETRY_BUSY_WAIT_MS,
  REPORT_RETRY_MAX,
  REPORT_RUN_CONCURRENCY,
  cachedReportBodies,
  readReportResults,
  refreshReports,
  reportRunLoad,
  runDueReportRetries,
  workspaceReportsView,
} from "../src/loomwright/reports.js";
import type { DueReportDeps, ReportRunner } from "../src/loomwright/reports.js";
import { Store } from "../src/store/store.js";

const T0 = new Date("2026-12-18T03:20:54.000Z");
const HOST = { env: "LOOMWRIGHT_HOST_MODE", state_dir_env: "LOOMWRIGHT_STATE_DIR", effect: "host mode" };
/** The nine reports of the live case, as workspace 3's rows name them. */
const LIVE = ["automation-profile.get", "backlog", "curation-status", "feature-scorecard", "janitor", "loop-evidence", "machine-health", "machine-load", "routing-status", "setup-status"].filter((n) => n !== "automation-profile.get");
const TIMED_OUT = ["backlog", "setup-status"];

let tmp: string;
let installPath: string;
let wsPath: string;
let store: Store;
let clock: Date;

beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), "studio-d155-"));
  installPath = join(tmp, "install");
  mkdirSync(join(installPath, "scripts"), { recursive: true });
  wsPath = join(tmp, "ws");
  mkdirSync(wsPath);
  store = new Store({ dataDir: join(tmp, "data") });
  clock = T0;
});

afterEach(() => {
  if (store.isOpen) store.close();
  rmSync(tmp, { recursive: true, force: true });
});

function saveWorkspace(): { id: number; path: string } {
  const id = store
    .prepare<[string, string, string], number>("INSERT INTO saved_workspaces (path, repo, added_at, last_used_at) VALUES (?, NULL, ?, ?) RETURNING id")
    .pluck()
    .get(wsPath, T0.toISOString(), T0.toISOString()) as number;
  return { id, path: wsPath };
}

function report(name: string): CockpitReport {
  const script = `scripts/${name}.sh`;
  writeFileSync(join(installPath, script), "#!/bin/bash\necho '{}'\n");
  return { name, script, args: ["--json"], schema_version: null, typical_seconds: null, host_mode_safe: "unknown", scope: null };
}

function contract(names: readonly string[]): LoomwrightContract {
  return {
    plugin_name: "loomwright",
    plugin_version: "18.3.0",
    contract_schema_version: 1,
    agents: [],
    commands: [],
    skills: [],
    result_schemas: [],
    hooks: [],
    host_switch: HOST,
    cockpit: { reports: names.map(report), actions: null, setup: null, signals: null, command_effects_declared: false, dropped: [] },
  };
}

/** `execFile`'s shape for a run killed at its timeout. */
const timedOut = (): Error => Object.assign(new Error("Command failed: bash x"), { killed: true, signal: "SIGTERM", code: null, stderr: "" });

/**
 * A runner whose every call waits until the test settles it, recording how many run at once. `answer` decides what a
 * call settles with when released (a string body or an error).
 */
function heldRunner(answer: (name: string) => string | Error) {
  let now = 0;
  let peak = 0;
  const started: string[] = [];
  const pending: { name: string; settle: () => void }[] = [];
  const run: ReportRunner = (script) => {
    const name = script.split("/").pop()!.replace(/\.sh$/, "");
    started.push(name);
    now += 1;
    peak = Math.max(peak, now);
    return new Promise((done, fail) => {
      pending.push({
        name,
        settle: () => {
          now -= 1;
          const out = answer(name);
          if (out instanceof Error) fail(out);
          else done(out);
        },
      });
    });
  };
  /** Settle every call running now, then let the freed seats start the next ones. */
  const releaseAll = async (): Promise<void> => {
    for (const p of pending.splice(0)) p.settle();
    await new Promise((r) => setTimeout(r, 0));
  };
  return { run, started, pending, releaseAll, peak: () => peak };
}

function due(c: LoomwrightContract, run: ReportRunner, ws: { id: number; path: string }, extra: Partial<DueReportDeps> = {}): DueReportDeps {
  return { store, now: () => clock, resolveInstall: () => ({ installPath, contract: c }), run, baseEnv: { PATH: "/usr/bin:/bin" }, warn: () => undefined, listWorkspaces: () => [{ ...ws, state: "ready" }], ...extra };
}

const at = (ms: number): Date => new Date(T0.getTime() + ms);

async function settle(d: DueReportDeps, ws: { id: number; path: string }, names?: readonly string[]): Promise<void> {
  const answer = refreshReports(d, ws, names);
  if (!answer.ok) throw new Error(answer.error);
  await answer.done;
}

/** The live case: one good refresh earlier, then the 03:20:54Z refresh where backlog and setup-status time out. */
async function liveCase(d: DueReportDeps, ws: { id: number; path: string }, flaky: { on: boolean }): Promise<void> {
  flaky.on = false;
  clock = at(-3_600_000);
  await settle(d, ws);
  flaky.on = true;
  clock = T0;
  await settle(d, ws);
}

function answerer(flaky: { on: boolean }, load: { state: string }) {
  return (name: string): string | Error => {
    if (name === "machine-load") return JSON.stringify({ state: load.state, load1: 7, cpus: 12 });
    if (flaky.on && TIMED_OUT.includes(name)) return timedOut();
    return JSON.stringify({ report: name, at: clock.toISOString() });
  };
}

describe("D155: a refresh runs its reports a few at a time", () => {
  it("the live case's nine reports never run more than REPORT_RUN_CONCURRENCY at once; each still runs once and is recorded", async () => {
    const ws = saveWorkspace();
    const r = heldRunner(() => "{}");
    const d = due(contract(LIVE), r.run, ws);
    const answer = refreshReports(d, ws);
    if (!answer.ok) throw new Error(answer.error);
    // Every report is listed as started (and reads running), but only the bound have a process.
    expect(answer.started).toEqual(LIVE);
    expect(r.started).toHaveLength(REPORT_RUN_CONCURRENCY);
    expect(reportRunLoad(store)).toEqual({ running: REPORT_RUN_CONCURRENCY, waiting: LIVE.length - REPORT_RUN_CONCURRENCY });
    expect(workspaceReportsView(store, ws, resolveCockpitContract(contract(LIVE)), clock).reports.every((v) => v.running)).toBe(true);
    // A second refresh while they wait joins them: no second process for any.
    const again = refreshReports(d, ws);
    expect(again).toMatchObject({ ok: true, started: [], joined: LIVE });
    while (r.pending.length > 0) await r.releaseAll();
    await answer.done;
    expect(r.peak()).toBe(REPORT_RUN_CONCURRENCY);
    expect(r.started.sort()).toEqual([...LIVE].sort());
    expect(readReportResults(store, ws.id).map((row) => row.status)).toEqual(LIVE.map(() => "ok"));
    expect(reportRunLoad(store)).toEqual({ running: 0, waiting: 0 });
  });

  it("the bound is per kernel, across workspaces", async () => {
    const a = saveWorkspace();
    const otherPath = join(tmp, "ws2");
    mkdirSync(otherPath);
    const bId = store.prepare<[string, string, string], number>("INSERT INTO saved_workspaces (path, repo, added_at, last_used_at) VALUES (?, NULL, ?, ?) RETURNING id").pluck().get(otherPath, T0.toISOString(), T0.toISOString()) as number;
    const b = { id: bId, path: otherPath };
    const r = heldRunner(() => "{}");
    const d = due(contract(LIVE), r.run, a);
    const first = refreshReports(d, a);
    const second = refreshReports(d, b);
    expect(second).toMatchObject({ ok: true, started: LIVE });
    expect(r.started).toHaveLength(REPORT_RUN_CONCURRENCY);
    while (r.pending.length > 0) await r.releaseAll();
    for (const x of [first, second]) if (x.ok) await x.done;
    expect(r.peak()).toBe(REPORT_RUN_CONCURRENCY);
    expect(r.started).toHaveLength(2 * LIVE.length);
  });

  it("a refresh that names its reports goes ahead of a whole-workspace one already waiting", async () => {
    const a = saveWorkspace();
    const otherPath = join(tmp, "ws2");
    mkdirSync(otherPath);
    const bId = store.prepare<[string, string, string], number>("INSERT INTO saved_workspaces (path, repo, added_at, last_used_at) VALUES (?, NULL, ?, ?) RETURNING id").pluck().get(otherPath, T0.toISOString(), T0.toISOString()) as number;
    const b = { id: bId, path: otherPath };
    const order: string[] = [];
    const r = heldRunner(() => "{}");
    const run: ReportRunner = (script, args, cwd, options) => {
      order.push(`${cwd === otherPath ? "b" : "a"}:${script.split("/").pop()!.replace(/\.sh$/, "")}`);
      return r.run(script, args, cwd, options);
    };
    const d = due(contract(LIVE), run, a);
    const whole = refreshReports(d, a);
    // Seats full, six of a's waiting; then a setting's report is re-read by name in b (and in a: it joins its wait).
    const named = refreshReports(d, b, ["routing-status", "janitor"]);
    expect(named).toMatchObject({ ok: true, started: ["janitor", "routing-status"] });
    await r.releaseAll();
    // The three freed seats go to b's two named runs first, then a's next waiter.
    expect(order.slice(REPORT_RUN_CONCURRENCY, 2 * REPORT_RUN_CONCURRENCY)).toEqual(["b:janitor", "b:routing-status", `a:${LIVE[REPORT_RUN_CONCURRENCY]}`]);
    while (r.pending.length > 0) await r.releaseAll();
    for (const x of [whole, named]) if (x.ok) await x.done;
    expect(r.peak()).toBe(REPORT_RUN_CONCURRENCY);
  });
});

describe("D155: a timed-out report is retried on its own, with backoff and a cap, only while the machine reads ok", () => {
  it("the live case: backlog and setup-status time out; the earlier good body stays served; the retry runs them again and clears them", async () => {
    const ws = saveWorkspace();
    const flaky = { on: false };
    const load = { state: "ok" };
    const r = heldRunner(answerer(flaky, load));
    const d = due(contract(LIVE), r.run, ws);
    const live = liveCase(d, ws, flaky);
    while (r.pending.length > 0 || r.started.length < 2 * LIVE.length) await r.releaseAll();
    await live;
    expect(r.peak()).toBe(REPORT_RUN_CONCURRENCY);
    const rows = new Map(readReportResults(store, ws.id).map((row) => [row.report, row]));
    for (const name of TIMED_OUT) expect(rows.get(name)).toMatchObject({ status: "timeout", reason: "timed out" });
    // The earlier good body is kept, served as stale.
    const bodies = new Map(cachedReportBodies(store, ws).map((b) => [b.report, b]));
    for (const name of TIMED_OUT) expect(bodies.get(name)).toMatchObject({ stale: true, body: { report: name, at: at(-3_600_000).toISOString() } });
    const view = workspaceReportsView(store, ws, resolveCockpitContract(contract(LIVE)), clock).reports.find((v) => v.report === "backlog")!;
    expect(view.retry).toEqual({ next_in_seconds: REPORT_RETRY_BASE_MS / 1000, tries_left: REPORT_RETRY_MAX, max_tries: REPORT_RETRY_MAX });

    // Not due before the first backoff has passed.
    clock = at(REPORT_RETRY_BASE_MS - 1_000);
    expect(runDueReportRetries(d).passes).toEqual([]);

    // Due: the machine reads ok, the two run again (and nothing else does), and they come back good.
    flaky.on = false;
    clock = at(REPORT_RETRY_BASE_MS);
    const before = r.started.length;
    const tick = runDueReportRetries(d);
    expect(tick.passes).toHaveLength(1);
    expect(tick.passes[0]!.due).toEqual(TIMED_OUT);
    // A second tick while the pass goes on starts nothing more.
    expect(runDueReportRetries(d).passes).toEqual([]);
    while (r.pending.length > 0 || r.started.length < before + 3) await r.releaseAll();
    await expect(tick.passes[0]!.done).resolves.toEqual({ retried: TIMED_OUT, held: null, load: "ok" });
    expect(r.started.slice(before)).toEqual(["machine-load", ...TIMED_OUT]);
    const after = new Map(readReportResults(store, ws.id).map((row) => [row.report, row]));
    for (const name of TIMED_OUT) expect(after.get(name)).toMatchObject({ status: "ok", reason: null });
    const served = new Map(cachedReportBodies(store, ws).map((b) => [b.report, b]));
    for (const name of TIMED_OUT) expect(served.get(name)).toMatchObject({ stale: false, body: { report: name, at: clock.toISOString() } });
    expect(workspaceReportsView(store, ws, resolveCockpitContract(contract(LIVE)), clock).reports.every((v) => v.retry === null)).toBe(true);
    // Cleared: no more retries.
    clock = at(10 * REPORT_RETRY_BASE_MS);
    expect(runDueReportRetries(d).passes).toEqual([]);
  });

  it("a day-old timeout (the live page) is due at the first tick after it is read", async () => {
    const ws = saveWorkspace();
    const flaky = { on: false };
    const r = heldRunner(answerer(flaky, { state: "ok" }));
    const d = due(contract(LIVE), r.run, ws);
    const live = liveCase(d, ws, flaky);
    while (r.pending.length > 0 || r.started.length < 2 * LIVE.length) await r.releaseAll();
    await live;
    clock = at(24 * 3_600_000 + 6 * 60_000);
    expect(runDueReportRetries(d).passes.map((p) => p.due)).toEqual([TIMED_OUT]);
    flaky.on = false;
    while (r.pending.length > 0 || r.started.length < 2 * LIVE.length + 3) await r.releaseAll();
  });

  it("while machine-load reads busy no try is spent and the retry waits; it runs once the machine reads ok", async () => {
    const ws = saveWorkspace();
    const flaky = { on: false };
    const load = { state: "busy" };
    const r = heldRunner(answerer(flaky, load));
    const d = due(contract(LIVE), r.run, ws);
    const live = liveCase(d, ws, flaky);
    while (r.pending.length > 0 || r.started.length < 2 * LIVE.length) await r.releaseAll();
    await live;
    clock = at(REPORT_RETRY_BASE_MS);
    const busy = runDueReportRetries(d).passes[0]!;
    while (r.pending.length > 0) await r.releaseAll();
    await expect(busy.done).resolves.toEqual({ retried: [], held: "machine_busy", load: "busy" });
    expect(readReportResults(store, ws.id).filter((row) => TIMED_OUT.includes(row.report)).map((row) => row.status)).toEqual(["timeout", "timeout"]);
    const view = workspaceReportsView(store, ws, resolveCockpitContract(contract(LIVE)), clock).reports.find((v) => v.report === "backlog")!;
    expect(view.retry).toEqual({ next_in_seconds: REPORT_RETRY_BUSY_WAIT_MS / 1000, tries_left: REPORT_RETRY_MAX, max_tries: REPORT_RETRY_MAX });
    // Held: not again until the busy wait has passed.
    clock = at(REPORT_RETRY_BASE_MS + REPORT_RETRY_BUSY_WAIT_MS - 1_000);
    expect(runDueReportRetries(d).passes).toEqual([]);
    load.state = "ok";
    flaky.on = false;
    clock = at(REPORT_RETRY_BASE_MS + REPORT_RETRY_BUSY_WAIT_MS);
    const ok = runDueReportRetries(d).passes[0]!;
    while (!(await Promise.race([ok.done.then(() => true), new Promise<boolean>((res) => setTimeout(() => res(false), 0))]))) await r.releaseAll();
    await expect(ok.done).resolves.toMatchObject({ retried: TIMED_OUT, held: null });
    expect(readReportResults(store, ws.id).filter((row) => TIMED_OUT.includes(row.report)).map((row) => row.status)).toEqual(["ok", "ok"]);
  });

  it("a report that keeps timing out is retried at 10, 20 and 40 minutes after each run, then no more (the cap)", async () => {
    const ws = saveWorkspace();
    const flaky = { on: false };
    const r = heldRunner(answerer(flaky, { state: "ok" }));
    const d = due(contract(["backlog", "machine-load"]), r.run, ws);
    const live = liveCase(d, ws, flaky);
    while (r.pending.length > 0 || r.started.length < 4) await r.releaseAll();
    await live;
    let finished = T0.getTime();
    for (let n = 0; n < REPORT_RETRY_MAX; n++) {
      const wait = REPORT_RETRY_BASE_MS * 2 ** n;
      clock = new Date(finished + wait - 1_000);
      expect(runDueReportRetries(d).passes).toEqual([]);
      clock = new Date(finished + wait);
      const pass = runDueReportRetries(d).passes[0]!;
      expect(pass.due).toEqual(["backlog"]);
      while (!(await Promise.race([pass.done.then(() => true), new Promise<boolean>((res) => setTimeout(() => res(false), 0))]))) await r.releaseAll();
      await expect(pass.done).resolves.toMatchObject({ retried: ["backlog"] });
      expect(readReportResults(store, ws.id).find((row) => row.report === "backlog")).toMatchObject({ status: "timeout" });
      finished = clock.getTime();
    }
    const view = workspaceReportsView(store, ws, resolveCockpitContract(contract(["backlog", "machine-load"])), clock).reports.find((v) => v.report === "backlog")!;
    expect(view.retry).toEqual({ next_in_seconds: null, tries_left: 0, max_tries: REPORT_RETRY_MAX });
    clock = new Date(finished + 100 * REPORT_RETRY_BASE_MS);
    expect(runDueReportRetries(d).passes).toEqual([]);
    // A refresh someone starts that times out again starts a new ladder.
    const again = refreshReports(d, ws, ["backlog"]);
    while (r.pending.length > 0) await r.releaseAll();
    if (again.ok) await again.done;
    clock = new Date(clock.getTime() + REPORT_RETRY_BASE_MS);
    expect(runDueReportRetries(d).passes.map((p) => p.due)).toEqual([["backlog"]]);
    while (r.pending.length > 0) await r.releaseAll();
  });

  it("a failed or unreadable run is never retried", async () => {
    const ws = saveWorkspace();
    const run: ReportRunner = async (script) => {
      const name = script.split("/").pop()!.replace(/\.sh$/, "");
      if (name === "backlog") throw Object.assign(new Error("Command failed"), { code: 1, stderr: "no jq", killed: false, signal: null });
      if (name === "setup-status") return "not json";
      return '{"state":"ok"}';
    };
    const d = due(contract(LIVE), run, ws);
    await settle(d, ws);
    expect(readReportResults(store, ws.id).filter((row) => TIMED_OUT.includes(row.report)).map((row) => row.status)).toEqual(["failed", "unreadable"]);
    for (const n of [1, 2, 10, 100]) {
      clock = at(n * REPORT_RETRY_BASE_MS);
      expect(runDueReportRetries(d).passes).toEqual([]);
    }
  });

  it("machine-load's unknown reads as ok (Loomwright's own rule): the retry runs", async () => {
    const ws = saveWorkspace();
    const flaky = { on: false };
    const r = heldRunner(answerer(flaky, { state: "unknown" }));
    const d = due(contract(["backlog", "machine-load"]), r.run, ws);
    const live = liveCase(d, ws, flaky);
    while (r.pending.length > 0 || r.started.length < 4) await r.releaseAll();
    await live;
    flaky.on = false;
    clock = at(REPORT_RETRY_BASE_MS);
    const pass = runDueReportRetries(d).passes[0]!;
    while (!(await Promise.race([pass.done.then(() => true), new Promise<boolean>((res) => setTimeout(() => res(false), 0))]))) await r.releaseAll();
    await expect(pass.done).resolves.toEqual({ retried: ["backlog"], held: null, load: "unknown" });
    expect(readReportResults(store, ws.id).find((row) => row.report === "backlog")).toMatchObject({ status: "ok" });
  });

  it("a report the install no longer declares spends no try and holds up no other; a skipped one spends none either", async () => {
    const ws = saveWorkspace();
    const flaky = { on: false };
    const r = heldRunner(answerer(flaky, { state: "ok" }));
    const d = due(contract(LIVE), r.run, ws);
    const live = liveCase(d, ws, flaky);
    while (r.pending.length > 0 || r.started.length < 2 * LIVE.length) await r.releaseAll();
    await live;
    // A Loomwright update drops setup-status: its timeout row stays, but it can't run.
    const dropped = due(contract(LIVE.filter((n) => n !== "setup-status")), r.run, ws);
    for (let n = 0; n < REPORT_RETRY_MAX + 2; n++) {
      clock = at(REPORT_RETRY_BASE_MS * 2 ** (n + 1));
      const pass = runDueReportRetries(dropped).passes[0];
      if (pass === undefined) break;
      while (!(await Promise.race([pass.done.then(() => true), new Promise<boolean>((res) => setTimeout(() => res(false), 0))]))) await r.releaseAll();
      if (n === 0) await expect(pass.done).resolves.toMatchObject({ retried: ["backlog"] });
    }
    const view = workspaceReportsView(store, ws, resolveCockpitContract(contract(LIVE)), clock).reports.find((v) => v.report === "setup-status")!;
    expect(view.retry).toMatchObject({ tries_left: REPORT_RETRY_MAX });
  });

  it("when machine-load itself timed out, its pass has no load to read: it retries with the others, without a gate", async () => {
    const ws = saveWorkspace();
    const flaky = { on: false };
    let loadTimesOut = false;
    const base = answerer(flaky, { state: "busy" });
    const r = heldRunner((name) => (name === "machine-load" && loadTimesOut ? timedOut() : base(name)));
    const d = due(contract(["backlog", "machine-load"]), r.run, ws);
    flaky.on = false;
    clock = at(-3_600_000);
    const first = refreshReports(d, ws);
    while (r.pending.length > 0) await r.releaseAll();
    if (first.ok) await first.done;
    flaky.on = true;
    loadTimesOut = true;
    clock = T0;
    const second = refreshReports(d, ws);
    while (r.pending.length > 0) await r.releaseAll();
    if (second.ok) await second.done;
    flaky.on = false;
    loadTimesOut = false;
    clock = at(REPORT_RETRY_BASE_MS);
    const before = r.started.length;
    const pass = runDueReportRetries(d).passes[0]!;
    expect(pass.due).toEqual(["backlog", "machine-load"]);
    while (!(await Promise.race([pass.done.then(() => true), new Promise<boolean>((res) => setTimeout(() => res(false), 0))]))) await r.releaseAll();
    // Its old body says busy, but a timed-out reader is no verdict: no gate run first, both retried once.
    await expect(pass.done).resolves.toEqual({ retried: ["backlog", "machine-load"], held: null, load: null });
    expect(r.started.slice(before)).toEqual(["backlog", "machine-load"]);
    expect(readReportResults(store, ws.id).map((row) => row.status)).toEqual(["ok", "ok"]);
  });

  it("a due retry that can't start (dropped report) waits a backoff step: back-to-back ticks start no pass and no machine-load run", async () => {
    const ws = saveWorkspace();
    const flaky = { on: false };
    const r = heldRunner(answerer(flaky, { state: "ok" }));
    const d = due(contract(["backlog", "machine-load"]), r.run, ws);
    const live = liveCase(d, ws, flaky);
    while (r.pending.length > 0 || r.started.length < 4) await r.releaseAll();
    await live;
    const dropped = due(contract(["machine-load"]), r.run, ws);
    clock = at(REPORT_RETRY_BASE_MS);
    const pass = runDueReportRetries(dropped).passes[0]!;
    while (!(await Promise.race([pass.done.then(() => true), new Promise<boolean>((res) => setTimeout(() => res(false), 0))]))) await r.releaseAll();
    await expect(pass.done).resolves.toMatchObject({ retried: [] });
    const runs = r.started.length;
    // The kernel's due tick comes every second: none of the next ticks within the backoff step starts anything.
    for (let t = 1; t < 60; t++) {
      clock = at(REPORT_RETRY_BASE_MS + t * 1_000);
      expect(runDueReportRetries(dropped).passes).toEqual([]);
    }
    expect(r.started.length).toBe(runs);
    const view = workspaceReportsView(store, ws, resolveCockpitContract(contract(["backlog", "machine-load"])), clock).reports.find((v) => v.report === "backlog")!;
    expect(view.retry).toMatchObject({ tries_left: REPORT_RETRY_MAX, next_in_seconds: REPORT_RETRY_BASE_MS / 1000 - 59 });
    // One step later it is due again (still capped by nothing it spent, and still one pass per step).
    clock = at(2 * REPORT_RETRY_BASE_MS);
    expect(runDueReportRetries(dropped).passes).toHaveLength(1);
    while (r.pending.length > 0) await r.releaseAll();
  });

  it("an install without a machine-load report retries without a load check (the tries cap it)", async () => {
    const ws = saveWorkspace();
    const flaky = { on: false };
    const r = heldRunner(answerer(flaky, { state: "ok" }));
    const d = due(contract(["backlog"]), r.run, ws);
    const live = liveCase(d, ws, flaky);
    while (r.pending.length > 0 || r.started.length < 2) await r.releaseAll();
    await live;
    flaky.on = false;
    clock = at(REPORT_RETRY_BASE_MS);
    const pass = runDueReportRetries(d).passes[0]!;
    while (r.pending.length > 0 || r.started.length < 3) await r.releaseAll();
    await expect(pass.done).resolves.toEqual({ retried: ["backlog"], held: null, load: null });
  });

  it("nothing is retried while the kill switch is engaged, or for a workspace that does not read ready", async () => {
    const ws = saveWorkspace();
    const flaky = { on: false };
    const r = heldRunner(answerer(flaky, { state: "ok" }));
    const d = due(contract(["backlog", "machine-load"]), r.run, ws);
    const live = liveCase(d, ws, flaky);
    while (r.pending.length > 0 || r.started.length < 4) await r.releaseAll();
    await live;
    clock = at(REPORT_RETRY_BASE_MS);
    expect(runDueReportRetries({ ...d, listWorkspaces: () => [{ ...ws, state: "missing" }] }).passes).toEqual([]);
    engageKillSwitch(store, clock.toISOString());
    expect(runDueReportRetries(d).passes).toEqual([]);
  });
});
