// lc-2 (AC4 route, AC5 routes, AC7 route, AC11, AC12, AC13 readiness): the Loomwright cockpit's readiness check
// (`src/loomwright/readiness.ts`) and the console part's wiring (`src/console/loomwright.ts`: the registry, the nine
// routes' built answers, the due work), with the `POST /workspaces` kick-off and the remove route's schedule drop
// (`src/console/workspaces.ts`).
//
// A real temp git checkout (so `git status --porcelain` is real), a real `Store`, a hand-built 18.3.0 contract over a
// temp install dir, and injected runners for `gh`, the setup status scripts and the reports: never the network, a
// real Loomwright install, the SDK or a model. Each pin names the mutation it must fail under (the brief's
// `## Pin mutations`).
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { engageKillSwitch } from "../src/api/kill-switch.js";
import { decideApproval } from "../src/approvals/store.js";
import { LOOMWRIGHT_COCKPIT_ROUTES, LOOMWRIGHT_DUE_WORK, loomwrightPart, registerLoomwrightCockpit } from "../src/console/loomwright.js";
import type { LoomwrightCockpitDeps } from "../src/console/loomwright.js";
import { workspacesPartWith } from "../src/console/workspaces.js";
import type { ContributedRouteRequest, ContributedRouteResponse } from "../src/features/contribution.js";
import { useHost } from "../src/host/current.js";
import { getCockpitRun } from "../src/loomwright/actions.js";
import type { JanitorRunner } from "../src/loomwright/attempt-leftovers.js";
import type { LoomwrightContract } from "../src/loomwright/contract.js";
import { PINNED_SETUP_STATUS, READINESS_CHECKS, READINESS_STATES, readinessOf, runReadiness, startReadiness } from "../src/loomwright/readiness.js";
import type { GhRunner, ReadinessCheck, ReadinessDeps, ReadinessResult } from "../src/loomwright/readiness.js";
import { LOOMWRIGHT_SCHEDULES_FILE, refreshReports } from "../src/loomwright/reports.js";
import type { RefreshAnswer, ReportInstall, ReportRunner, ReportsDeps, ReportWorkspace } from "../src/loomwright/reports.js";
import { Store } from "../src/store/store.js";
import { standInHost } from "./host-stand-in.js";
import { fakeEventSessions } from "./session-fakes.js";

const T0 = new Date("2026-12-03T10:00:00.000Z");
const HOST = { env: "LOOMWRIGHT_HOST_MODE", state_dir_env: "LOOMWRIGHT_HOST_STATE_DIR", effect: "host mode" };
const REPO = "acme/widgets";
const SETUP_SCRIPTS = ["setup-base-branch.sh", "setup-memory.sh", "setup-routing.sh", "setup-statusline.sh", "setup-providers.sh"];
const REPORT_SCRIPTS = ["automate-helpers.sh", "janitor-report.sh", "build-feature-scorecard.sh", "curation-status.sh", "machine-load.sh", "build-loop-evidence.sh"];

let tmp: string;
let home: string;
let installPath: string;
let wsPath: string;
let store: Store;
const unregister: (() => void)[] = [];

const git = (cwd: string, ...args: string[]): string => execFileSync("git", ["-c", "user.email=t@example.com", "-c", "user.name=t", "-C", cwd, ...args], { encoding: "utf8" });

/** A committed checkout with a GitHub remote, nothing pending. */
function checkout(path: string, remote: string | null = `https://github.com/${REPO}.git`): string {
  mkdirSync(path, { recursive: true });
  git(path, "init", "-q", "-b", "main");
  if (remote !== null) git(path, "remote", "add", "origin", remote);
  writeFileSync(join(path, "README.md"), "hi\n");
  git(path, "add", "README.md");
  git(path, "commit", "-q", "-m", "init");
  return path;
}

beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), "studio-lw-readiness-"));
  home = join(tmp, "home");
  mkdirSync(home);
  installPath = join(tmp, "install");
  mkdirSync(join(installPath, "scripts"), { recursive: true });
  for (const s of [...SETUP_SCRIPTS, ...REPORT_SCRIPTS]) writeFileSync(join(installPath, "scripts", s), "#!/bin/bash\n");
  wsPath = checkout(join(tmp, "widgets"));
  store = new Store({ dataDir: join(tmp, "data") });
});

afterEach(() => {
  for (const u of unregister.splice(0)) u();
  if (store.isOpen) store.close();
  rmSync(tmp, { recursive: true, force: true });
});

/** 18.3.0 with no cockpit fields (the pinned table resolves), listing `setup`, `backlog` and `janitor`. */
function contract(version = "18.3.0"): LoomwrightContract {
  return {
    plugin_name: "loomwright",
    plugin_version: version,
    contract_schema_version: 1,
    agents: [],
    commands: ["setup", "backlog", "janitor"].map((name) => ({ name, description: name })),
    skills: [],
    result_schemas: [],
    hooks: [],
    host_switch: HOST,
  } as unknown as LoomwrightContract;
}

const install = (): ReportInstall => ({ installPath, contract: contract() });

function saveRow(path: string = wsPath, repo: string | null = REPO): { id: number; path: string } {
  const id = store
    .prepare<[string, string | null, string, string], number>("INSERT INTO saved_workspaces (path, repo, added_at, last_used_at) VALUES (?, ?, ?, ?) RETURNING id")
    .pluck()
    .get(path, repo, T0.toISOString(), T0.toISOString()) as number;
  return { id, path };
}

function detect(detection: Record<string, unknown>): void {
  store.prepare("INSERT INTO repo_policies (repo, policy_kind, detected_json) VALUES (?, 'unset', ?)").run(REPO, JSON.stringify(detection));
}

/** Setup status stdout by script base name: everything configured. */
const SETUP_OK: Record<string, string> = {
  "setup-base-branch.sh": "== base-branch ==\nconfig .base_branch: main\nbase-branch: main (source: config)\n",
  "setup-memory.sh": "== memory ==\nMemory readiness: configured\n",
  "setup-routing.sh": "== providers routing ==\nconfig .routing: {\"seats\":{}}\n",
  "setup-statusline.sh": "== statusline ==\nStatusline readiness: configured\n",
};

function setupRunner(answers: Record<string, string | Error> = SETUP_OK): { run: ReportRunner; calls: string[] } {
  const calls: string[] = [];
  const run: ReportRunner = async (script, args) => {
    const name = script.split("/").pop() as string;
    calls.push(`${name} ${args.join(" ")}`);
    const a = answers[name];
    if (a === undefined) throw Object.assign(new Error(`no answer for ${name}`), { code: "ENOENT" });
    if (a instanceof Error) throw a;
    return a;
  };
  return { run, calls };
}

/** A report runner: every report prints `{}` (janitor a summary, backlog a follow-up count), or fails for `failing`. */
function reportRunner(failing: readonly string[] = []): { run: ReportRunner; calls: string[] } {
  const calls: string[] = [];
  const run: ReportRunner = async (script) => {
    const name = script.split("/").pop() as string;
    calls.push(name);
    if (failing.includes(name)) throw Object.assign(new Error("boom"), { code: 1, stderr: "it broke\n" });
    if (name === "janitor-report.sh") return JSON.stringify({ summary: { actionable: 2 }, groups: [] });
    if (name === "automate-helpers.sh") return JSON.stringify({ totals: { unknown: 0, follow_up: 3 }, stale_runs: [] });
    return "{}";
  };
  return { run, calls };
}

function ghOk(): { gh: GhRunner; calls: string[][] } {
  const calls: string[][] = [];
  return { gh: async (args) => (calls.push([...args]), '{"name":"widgets"}'), calls };
}

function deps(over: Partial<ReadinessDeps> = {}): ReadinessDeps {
  const reports: ReportsDeps = { store, now: () => T0, resolveInstall: install, run: reportRunner().run, baseEnv: {} };
  return {
    store,
    now: () => T0,
    homeDir: () => home,
    resolveInstall: install,
    gh: ghOk().gh,
    runScript: setupRunner().run,
    baseEnv: {},
    killSwitchEngaged: () => false,
    refresh: (ws, names) => refreshReports(reports, ws, names),
    ...over,
  };
}

const byId = (r: ReadinessResult): Record<string, ReadinessCheck> => Object.fromEntries(r.checks.map((c) => [c.id, c]));
const states = (r: ReadinessResult): Record<string, string> => Object.fromEntries(r.checks.map((c) => [c.id, c.state]));

function pinBaseBranch(path: string = wsPath, branch = "main"): void {
  mkdirSync(join(path, ".supervisor"), { recursive: true });
  writeFileSync(join(path, ".supervisor", "config.json"), `${JSON.stringify({ base_branch: branch })}\n`);
  git(path, "add", ".supervisor/config.json");
  git(path, "commit", "-q", "-m", "pin base");
}

// ---- The closed set ----------------------------------------------------------------------------------------------

describe("READINESS_STATES", () => {
  it("is exactly ok, missing, partial and unknown, frozen; the fixed checks are the AC11 list, in order", () => {
    expect(READINESS_STATES).toEqual(["ok", "missing", "partial", "unknown"]);
    expect(Object.isFrozen(READINESS_STATES)).toBe(true);
    expect(READINESS_CHECKS).toEqual(["install", "not_protected", "github_remote", "base_branch", "required_checks", "reports_first_run"]);
    // 18.3.0's setup modules: four read-only status scripts, and providers never run (its smoke can spend tokens).
    expect(PINNED_SETUP_STATUS["18.3.0"]?.map((s) => [s.module, s.script, s.args.join(" ")])).toEqual([
      ["base-branch", "scripts/setup-base-branch.sh", "status"],
      ["memory", "scripts/setup-memory.sh", "check"],
      ["providers-routing", "scripts/setup-routing.sh", "status"],
      ["statusline", "scripts/setup-statusline.sh", "check"],
      ["providers", null, ""],
    ]);
  });
});

// ---- Each state (AC11, AC12) -------------------------------------------------------------------------------------

describe("runReadiness: each check, each state", () => {
  it("every check ok when everything is set up; providers is unknown (never run); the reports' first run is started and awaited", async () => {
    pinBaseBranch();
    detect({ protection: "protected", required_checks: ["ci"] });
    const ws = saveRow();
    const reports = reportRunner();
    const r = await runReadiness(deps({ refresh: (w, names) => refreshReports({ store, now: () => T0, resolveInstall: install, run: reports.run, baseEnv: {} }, w, names) }), ws);
    expect(r.checks.map((c) => c.id)).toEqual([
      "install",
      "not_protected",
      "github_remote",
      "base_branch",
      "required_checks",
      "setup:base-branch",
      "setup:memory",
      "setup:providers-routing",
      "setup:statusline",
      "setup:providers",
      "reports_first_run",
    ]);
    expect(states(r)).toEqual({
      install: "ok",
      not_protected: "ok",
      github_remote: "ok",
      base_branch: "ok",
      required_checks: "ok",
      "setup:base-branch": "ok",
      "setup:memory": "ok",
      "setup:providers-routing": "ok",
      "setup:statusline": "ok",
      "setup:providers": "unknown",
      reports_first_run: "ok",
    });
    for (const c of r.checks) {
      expect(c.evidence, c.id).not.toBe("");
      expect(c.evidence.includes("\n"), c.id).toBe(false);
      if (c.state === "ok") expect(c.fix, c.id).toBeNull();
    }
    expect(byId(r)["required_checks"]?.evidence).toBe(`${REPO}'s default branch requires ci`);
    expect(byId(r)["setup:providers"]?.evidence).toMatch(/can spend tokens/);
    expect(reports.calls).toHaveLength(6);
  });

  it("missing: no install, a protected folder, no remote, no pinned base branch (fix: the setup action), an unprotected branch, no report run", async () => {
    const protectedWs = checkout(join(home, "Documents", "widgets"), null);
    detect({ protection: "unprotected" });
    const ws = saveRow(protectedWs, null);
    const missingInstall = await runReadiness(deps({ resolveInstall: () => { throw new Error("not_installed: no Loomwright install"); }, refresh: undefined }), ws);
    expect(states(missingInstall)).toMatchObject({ install: "missing", not_protected: "missing", github_remote: "missing", base_branch: "missing", required_checks: "unknown", setup: "unknown", reports_first_run: "unknown" });
    expect(byId(missingInstall)["install"]?.fix).toMatchObject({ kind: "manual" });
    expect(byId(missingInstall)["base_branch"]?.fix).toMatchObject({ kind: "manual" });

    const plain = saveRow(checkout(join(tmp, "plain")));
    const r = await runReadiness(deps({ refresh: undefined }), plain);
    expect(states(r)).toMatchObject({ install: "ok", github_remote: "ok", base_branch: "missing", required_checks: "missing", reports_first_run: "missing" });
    // The base branch's fix is Loomwright's own setup command, as a cockpit action the owner starts in its mode.
    expect(byId(r)["base_branch"]?.fix).toEqual({ kind: "action", action: "setup", args: ["base-branch"], step: "Run Loomwright's setup for base-branch in this project." });
    expect(byId(r)["required_checks"]?.evidence).toBe(`${REPO}'s default branch is not protected`);
    // Hints become actions: a step Studio has a place for is a `studio` fix the page shows as a button; one it can't
    // take says why in its own words.
    expect(byId(r)["reports_first_run"]?.fix).toEqual({ kind: "studio", place: "refresh_reports", step: "Refresh this workspace's reports; a report that fails says why on its row." });
    expect(byId(r)["required_checks"]?.fix).toMatchObject({ kind: "manual", step: expect.stringContaining("(a GitHub setting only you change)") });
    expect(byId(missingInstall)["required_checks"]?.fix).toEqual({ kind: "studio", place: "repo_policy", step: "Detect the repo's policy on Integrations, so Studio reads the default branch's protection." });
    expect(byId(missingInstall)["install"]?.fix).toMatchObject({ step: expect.stringContaining("Studio updates an installed Loomwright but never installs a plugin") });
    expect(byId(missingInstall)["not_protected"]?.fix).toMatchObject({ step: expect.stringContaining("Studio never moves your files.") });
    expect(byId(missingInstall)["base_branch"]?.fix).toMatchObject({ step: expect.stringContaining("this Loomwright lists no setup command Studio can start") });
  });

  it("partial: gh runs and refuses, a foreign status line, some reports fail", async () => {
    pinBaseBranch();
    const ws = saveRow();
    const refusing: GhRunner = async () => Promise.reject(Object.assign(new Error("exit 1"), { code: 1, stderr: "GraphQL: Could not resolve to a Repository\n" }));
    const setup = setupRunner({ ...SETUP_OK, "setup-statusline.sh": "Statusline readiness: foreign (a status line this plugin did not write is already configured)\n" });
    const r = await runReadiness(
      deps({ gh: refusing, runScript: setup.run, refresh: (w, names) => refreshReports({ store, now: () => T0, resolveInstall: install, run: reportRunner(["automate-helpers.sh"]).run, baseEnv: {} }, w, names) }),
      ws,
    );
    expect(states(r)).toMatchObject({ github_remote: "partial", "setup:statusline": "partial", reports_first_run: "partial" });
    expect(byId(r)["github_remote"]?.evidence).toMatch(/gh can't read it \(exit 1: GraphQL/);
    expect(byId(r)["reports_first_run"]?.evidence).toMatch(/^5 of 6 reports ran ok; backlog failed/);
  });

  it("the reports' first run waits for a report still running (it joins it, never judges it unrun) and starts only the ones that never ran", async () => {
    // Found by the lc-2 live walk: five reports had finished and janitor (about 50 s) was still on its first run when
    // readiness read the rows, so it read "janitor has not run".
    const ws = saveRow();
    let release!: () => void;
    let gate = new Promise<void>((r) => (release = r));
    let janitorFails = false;
    const calls: string[] = [];
    const run: ReportRunner = async (script) => {
      const name = script.split("/").pop() as string;
      calls.push(name);
      if (name === "janitor-report.sh") {
        await gate;
        if (janitorFails) throw Object.assign(new Error("boom"), { code: 2, stderr: "janitor broke\n" });
      }
      return "{}";
    };
    const reports: ReportsDeps = { store, now: () => T0, resolveInstall: install, run, baseEnv: {} };
    const finished = (): number => store.prepare<[], number>("SELECT count(*) FROM loomwright_report_results WHERE finished_at IS NOT NULL").pluck().get() as number;
    expect(refreshReports(reports, ws)).toMatchObject({ ok: true });
    await vi.waitFor(() => expect(finished()).toBe(5));
    // Janitor finishes only once readiness has read the rows and asked to wait (its refresh call), never before: the
    // walk's ordering, made deterministic. A check that never asks to wait reads janitor while it still runs.
    const refreshed: (readonly string[] | undefined)[] = [];
    const waiting = (w: ReportWorkspace, names?: readonly string[]): RefreshAnswer => {
      refreshed.push(names);
      const answer = refreshReports(reports, w, names);
      release();
      return answer;
    };
    const first = await runReadiness(deps({ refresh: waiting }), ws).finally(() => release());
    expect(refreshed).toEqual([["janitor"]]);
    expect(byId(first)["reports_first_run"]).toMatchObject({ state: "ok" });
    // Janitor was joined, never started a second time.
    expect(calls.filter((c) => c === "janitor-report.sh")).toHaveLength(1);

    // A re-run in flight: janitor's earlier row reads ok, but it is running again (and will fail): readiness waits.
    gate = new Promise<void>((r) => (release = r));
    janitorFails = true;
    expect(refreshReports(reports, ws, ["janitor"])).toMatchObject({ ok: true, started: ["janitor"] });
    const second = await runReadiness(deps({ refresh: waiting }), ws).finally(() => release());
    expect(refreshed).toEqual([["janitor"], ["janitor"]]);
    expect(byId(second)["reports_first_run"]).toMatchObject({ state: "partial" });
    expect(byId(second)["reports_first_run"]?.evidence).toMatch(/janitor failed \(exit 2: janitor broke\)/);
    expect(calls.filter((c) => c === "janitor-report.sh")).toHaveLength(2);
  });

  it("a check that cannot run reads unknown, never ok: gh can't start, a setup script can't start, no detection, a throwing reader", async () => {
    // Pin: returning `ok` from the remote check when gh throws fails here.
    const ws = saveRow();
    const cannotStart: GhRunner = async () => Promise.reject(Object.assign(new Error("spawn gh ENOENT"), { code: "ENOENT" }));
    const r = await runReadiness(deps({ gh: cannotStart, runScript: setupRunner({}).run, refresh: undefined }), ws);
    expect(byId(r)["github_remote"]).toMatchObject({ state: "unknown" });
    expect(byId(r)["github_remote"]?.evidence).toMatch(/gh could not run: spawn gh ENOENT/);
    expect(byId(r)["required_checks"]).toMatchObject({ state: "unknown", evidence: `Studio has not detected ${REPO}'s policy` });
    for (const m of ["base-branch", "memory", "providers-routing", "statusline"]) expect(byId(r)[`setup:${m}`]?.state, m).toBe("unknown");
    // A gh that times out (killed) is unknown too, not partial.
    const killed: GhRunner = async () => Promise.reject(Object.assign(new Error("killed"), { code: null, killed: true, signal: "SIGTERM" }));
    expect(byId(await runReadiness(deps({ gh: killed, refresh: undefined }), ws))["github_remote"]?.state).toBe("unknown");
    // A reader that throws: that check is unknown, the run goes on.
    const throwing = await runReadiness(deps({ readRepos: () => { throw new Error("EACCES"); }, refresh: undefined }), ws);
    expect(byId(throwing)["github_remote"]).toMatchObject({ state: "unknown", evidence: "the check could not run: EACCES" });
    expect(byId(throwing)["install"]?.state).toBe("ok");
    // An unreadable checkout config.
    writeFileSync(join(wsPath, ".supervisor-x"), "");
    mkdirSync(join(wsPath, ".supervisor"));
    writeFileSync(join(wsPath, ".supervisor", "config.json"), "{not json");
    expect(byId(await runReadiness(deps({ refresh: undefined }), ws))["base_branch"]?.state).toBe("unknown");
  });

  it("while the kill switch is engaged nothing starts: gh, the setup scripts and the first refresh are not run, and read unknown", async () => {
    const ws = saveRow();
    const gh = ghOk();
    const setup = setupRunner();
    const reports = reportRunner();
    const r = await runReadiness(deps({ gh: gh.gh, runScript: setup.run, killSwitchEngaged: () => true, refresh: (w, names) => refreshReports({ store, now: () => T0, resolveInstall: install, run: reports.run, baseEnv: {} }, w, names) }), ws);
    expect(gh.calls).toEqual([]);
    expect(setup.calls).toEqual([]);
    expect(reports.calls).toEqual([]);
    expect(states(r)).toMatchObject({ github_remote: "unknown", "setup:base-branch": "unknown", reports_first_run: "unknown" });
  });

  it("the setup scripts run by exact install path, with the host switch on, in the workspace; gh reads the remote's repo", async () => {
    const ws = saveRow();
    const seen: { script: string; cwd: string; env: Record<string, string | undefined> }[] = [];
    const run: ReportRunner = async (script, _args, cwd, options) => {
      seen.push({ script, cwd, env: options.env });
      return SETUP_OK[script.split("/").pop() as string] ?? "";
    };
    const gh = ghOk();
    await runReadiness(deps({ runScript: run, gh: gh.gh, baseEnv: { ANTHROPIC_API_KEY: "secret", PATH: "/usr/bin" }, refresh: undefined }), ws);
    expect(seen.map((s) => s.script)).toEqual(["setup-base-branch.sh", "setup-memory.sh", "setup-routing.sh", "setup-statusline.sh"].map((s) => join(installPath, "scripts", s)));
    for (const s of seen) {
      expect(s.cwd).toBe(wsPath);
      expect(s.env["LOOMWRIGHT_HOST_MODE"]).toBe("1");
      expect(s.env["ANTHROPIC_API_KEY"]).toBeUndefined();
    }
    expect(gh.calls).toEqual([["repo", "view", REPO, "--json", "name"]]);
  });

  it("a contract that declares setup is read from its status report's cached body, module by module", async () => {
    const declared = {
      ...contract(),
      cockpit: {
        reports: [{ name: "setup-status", script: "scripts/machine-load.sh", args: [], schema_version: null, typical_seconds: null, host_mode_safe: true, scope: null }],
        actions: null,
        setup: { report: "setup-status", modules: [{ name: "webhook", fix: "setup", needs_owner_input: true, input_is_secret: true }, { name: "beads", fix: "setup", needs_owner_input: false, input_is_secret: false }, { name: "odd", fix: null, needs_owner_input: false, input_is_secret: false }] },
        signals: null,
        command_effects_declared: false,
        dropped: [],
      },
    } as unknown as LoomwrightContract;
    const ws = saveRow();
    const run: ReportRunner = async () => JSON.stringify({ modules: [{ name: "webhook", state: "missing" }, { name: "beads", state: "ok" }, { name: "odd", state: "configured" }] });
    const resolveInstall = (): ReportInstall => ({ installPath, contract: declared });
    const r = await runReadiness(deps({ resolveInstall, refresh: (w, names) => refreshReports({ store, now: () => T0, resolveInstall, run, baseEnv: {} }, w, names) }), ws);
    // First run: the report had not run when setup was read; a second run reads it.
    const again = await runReadiness(deps({ resolveInstall, refresh: undefined }), ws);
    expect(byId(r)["setup:webhook"]?.state).toBe("unknown");
    expect(states(again)).toMatchObject({ "setup:webhook": "missing", "setup:beads": "ok", "setup:odd": "unknown", reports_first_run: "ok" });
    // A secret input is never an action the cockpit runs: the owner does it.
    expect(byId(again)["setup:webhook"]?.fix).toEqual({ kind: "manual", step: "Run Loomwright's setup yourself: it needs your input." });
  });
});

// ---- Nothing in the checkout changes (AC12) ----------------------------------------------------------------------

describe("the checkout is never changed", () => {
  it("git status --porcelain (and --ignored) of the workspace is the same before and after a run that finds everything missing", async () => {
    // Pin: having the base-branch check write .supervisor/config.json when it reads `missing` fails here.
    const ws = saveRow();
    const before = [git(wsPath, "status", "--porcelain"), git(wsPath, "status", "--porcelain", "--ignored")];
    const r = await runReadiness(deps(), ws);
    expect(byId(r)["base_branch"]?.state).toBe("missing");
    expect([git(wsPath, "status", "--porcelain"), git(wsPath, "status", "--porcelain", "--ignored")]).toEqual(before);
    expect(existsSync(join(wsPath, ".supervisor"))).toBe(false);
  });
});

// ---- The wiring: registry, kick-off, re-runs, routes, due work ---------------------------------------------------

function register(over: Partial<LoomwrightCockpitDeps> = {}): ReturnType<typeof fakeEventSessions> {
  const fake = fakeEventSessions({ firstId: 500 });
  unregister.push(
    registerLoomwrightCockpit(store, {
      now: () => T0,
      sessions: fake.sessions,
      wrightSettings: () => ({ model: "claude-test-model", permissionMode: "default" }),
      baseEnv: {},
      homeDir: () => home,
      resolveInstall: install,
      reportRunner: reportRunner().run,
      setupRunner: setupRunner().run,
      gh: ghOk().gh,
      readRunState: () => ({ ok: true, runs: [], lock: { held: false, pid: null } }),
      killSwitchEngaged: () => false,
      ...over,
    }),
  );
  return fake;
}

function req(params: Record<string, string>, body: unknown = undefined): ContributedRouteRequest {
  return { params, query: {}, body, store, now: () => T0 } as ContributedRouteRequest;
}

function route(method: string, path: string): (r: ContributedRouteRequest) => Promise<ContributedRouteResponse> {
  const found = loomwrightPart.routes.find((r) => r.method === method && r.path === path);
  if (found === undefined) throw new Error(`no route ${method} ${path}`);
  return found.handler as (r: ContributedRouteRequest) => Promise<ContributedRouteResponse>;
}

const workspacesRoute = (method: string, path: string) => {
  const found = workspacesPartWith({ homeDir: () => home }).routes.find((r) => r.method === method && r.path === path);
  return found?.handler as (r: ContributedRouteRequest) => Promise<ContributedRouteResponse>;
};

describe("POST /workspaces starts readiness without waiting for it (AC11)", () => {
  it("the save answers while readiness still runs; the result lands afterwards", async () => {
    // Pin: awaiting the readiness run inside the POST /workspaces handler fails here (gh never answers until released).
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const gh: GhRunner = async () => {
      await gate;
      return "{}";
    };
    register({ gh });
    const answered = await Promise.race([
      workspacesRoute("POST", "/workspaces")(req({}, { path: wsPath })),
      new Promise<"waited">((r) => setTimeout(() => r("waited"), 1_000)),
    ]);
    expect(answered).not.toBe("waited");
    const saved = (answered as ContributedRouteResponse).body as { workspace: { id: number; path: string } };
    expect((answered as ContributedRouteResponse).status).toBe(200);
    const ws = { id: saved.workspace.id, path: saved.workspace.path };
    expect(readinessOf(store, ws)).toEqual({ running: true, result: null });
    release();
    await vi.waitFor(() => expect(readinessOf(store, ws).result).not.toBeNull());
    expect(readinessOf(store, ws).running).toBe(false);
  });

  it("with nothing registered (the studio CLI) the save still answers and no readiness runs", async () => {
    const answer = await workspacesRoute("POST", "/workspaces")(req({}, { path: wsPath }));
    expect(answer.status).toBe(200);
    const id = (answer.body as { workspace: { id: number } }).workspace.id;
    expect(readinessOf(store, { id, path: wsPath })).toEqual({ running: false, result: null });
  });
});

describe("readiness re-runs (AC12)", () => {
  it("POST /loomwright/workspaces/:id/readiness re-runs it on demand; GET /loomwright/workspaces/:id and the overview serve the result", async () => {
    register();
    const ws = saveRow();
    const answer = await route("POST", "/loomwright/workspaces/:id/readiness")(req({ id: String(ws.id) }));
    expect(answer.status).toBe(200);
    expect(answer.body).toMatchObject({ workspace_id: ws.id, joined: false, readiness: { running: true } });
    await vi.waitFor(() => expect(readinessOf(store, ws).result).not.toBeNull());
    const one = await route("GET", "/loomwright/workspaces/:id")(req({ id: String(ws.id) }));
    expect((one.body as { readiness: { result: ReadinessResult } }).readiness.result.checks.map((c) => c.id)).toContain("base_branch");
    const overview = await route("GET", "/loomwright/overview")(req({}));
    const row = (overview.body as { workspaces: { workspace_id: number; readiness: { result: ReadinessResult | null } }[] }).workspaces[0];
    expect(row?.readiness.result?.checks.find((c) => c.id === "base_branch")?.state).toBe("missing");
    expect((await route("POST", "/loomwright/workspaces/:id/readiness")(req({ id: "999" }))).status).toBe(404);
  });

  it("when a fix action's run ends, readiness runs again: base branch missing, the setup fix runs, then ok", async () => {
    const fake = register();
    const ws = saveRow();
    const first = startReadiness(store, ws);
    expect((await first?.done)?.checks.find((c) => c.id === "base_branch")).toMatchObject({ state: "missing", fix: { kind: "action", action: "setup" } });
    // The owner runs the fix in Auto (an owner-set mode, never a kernel default).
    expect((await route("PUT", "/loomwright/workspaces/:id/modes")(req({ id: String(ws.id) }, { action: "setup", mode: "auto" }))).status).toBe(200);
    const started = await route("POST", "/loomwright/workspaces/:id/actions/:action/start")(req({ id: String(ws.id), action: "setup" }, { args: ["base-branch", "set", "main"] }));
    expect(started.body).toMatchObject({ mode: "auto", run: { status: "running", action: "setup" } });
    expect(fake.started[0]?.prompt).toBe("/loomwright:setup base-branch set main");
    // What the session does in the checkout: pin the base branch.
    pinBaseBranch();
    const runId = (started.body as { run: { id: number } }).run.id;
    fake.end(500, "completed");
    await vi.waitFor(() => expect(getCockpitRun(store, runId)?.status).toBe("done"));
    await vi.waitFor(() => expect(readinessOf(store, ws).result?.checks.find((c) => c.id === "base_branch")?.state).toBe("ok"));
  });
});

describe("a guarded action's run re-reads its report when it ends", () => {
  /** janitor's --json lists `listed`; act drops the ids it is given. */
  function janitor(ids: string[]): JanitorRunner {
    let listed = [...ids];
    return async (_script, args) => {
      if (args[0] === "--json") return JSON.stringify({ groups: [{ rows: listed.map((id) => ({ id, action: "prune", what: id, evidence: "", reason: "" })) }] });
      const acted = args.slice(4);
      listed = listed.filter((id) => !acted.includes(id));
      return acted.map((id) => `janitor: act ${id} — prune: ok`).join("\n");
    };
  }

  it("the owner's janitor-act run ends → the janitor report runs again, so the page drops the rows it cleared", async () => {
    const reports = reportRunner();
    register({ reportRunner: reports.run, janitorRunner: janitor(["r1", "r2"]) });
    const ws = saveRow();
    const started = await route("POST", "/loomwright/workspaces/:id/actions/:action/start")(req({ id: String(ws.id), action: "janitor-act" }, { input: { ids: "r1" } }));
    expect(started.body).toMatchObject({ mode: "auto", run: { action: "janitor-act" } });
    const runId = (started.body as { run: { id: number } }).run.id;
    await vi.waitFor(() => expect(getCockpitRun(store, runId)?.status).toBe("done"));
    await vi.waitFor(() => expect(reports.calls).toEqual(["janitor-report.sh"]));
  });

  it("with the kill switch engaged no report starts after the run", async () => {
    const reports = reportRunner();
    let engaged = false;
    register({ reportRunner: reports.run, janitorRunner: janitor(["r1"]), killSwitchEngaged: () => engaged });
    const ws = saveRow();
    const started = await route("POST", "/loomwright/workspaces/:id/actions/:action/start")(req({ id: String(ws.id), action: "janitor-act" }, { input: { ids: "r1" } }));
    engaged = true;
    const runId = (started.body as { run: { id: number } }).run.id;
    await vi.waitFor(() => expect(getCockpitRun(store, runId)?.status).not.toBe("running"));
    await new Promise((r) => setTimeout(r, 50));
    expect(reports.calls).toEqual([]);
  });
});

describe("the cockpit routes' built answers (AC4, AC5, AC7)", () => {
  it("with nothing registered every one of the nine routes answers 503 cockpit_unavailable", async () => {
    const ws = saveRow();
    for (const { method, path } of LOOMWRIGHT_COCKPIT_ROUTES) {
      const answer = await route(method, path)(req({ id: String(ws.id), action: "backlog" }, {}));
      expect(answer, `${method} ${path}`).toEqual({ status: 503, body: { error: "cockpit_unavailable", message: "the Loomwright cockpit runs only inside the kernel daemon" } });
    }
  });

  it("PUT …/schedule: whole minutes ≥ 5 or null, anything else 400 invalid_input; stored in config/loomwright-schedules.json, dropped on remove", async () => {
    register();
    const ws = saveRow();
    const put = route("PUT", "/loomwright/workspaces/:id/schedule");
    for (const bad of [{ interval_minutes: 4 }, { interval_minutes: 7.5 }, { interval_minutes: "10" }, { interval_minutes: 10, extra: 1 }, {}, [], null]) {
      const answer = await put(req({ id: String(ws.id) }, bad));
      expect(answer.status, JSON.stringify(bad)).toBe(400);
      expect((answer.body as { error: string }).error).toBe("invalid_input");
    }
    expect(existsSync(join(store.dataDir, LOOMWRIGHT_SCHEDULES_FILE))).toBe(false);
    const set = await put(req({ id: String(ws.id) }, { interval_minutes: 5 }));
    expect(set).toEqual({ status: 200, body: { workspace_id: ws.id, schedule: { path: wsPath, interval_minutes: 5, set_at: T0.toISOString() } } });
    expect(JSON.parse(readFileSync(join(store.dataDir, LOOMWRIGHT_SCHEDULES_FILE), "utf8"))).toEqual({ [String(ws.id)]: { path: wsPath, interval_minutes: 5, set_at: T0.toISOString() } });
    expect((await put(req({ id: String(ws.id) }, { interval_minutes: null }))).body).toEqual({ workspace_id: ws.id, schedule: null });
    await put(req({ id: String(ws.id) }, { interval_minutes: 30 }));
    expect((await put(req({ id: "999" }, { interval_minutes: 30 }))).status).toBe(404);
    // Removing the workspace drops its entry (and its readiness).
    expect((await workspacesRoute("POST", "/workspaces/:id/remove")(req({ id: String(ws.id) }))).status).toBe(200);
    expect(JSON.parse(readFileSync(join(store.dataDir, LOOMWRIGHT_SCHEDULES_FILE), "utf8"))).toEqual({});
  });

  it("GET /loomwright/overview: per saved workspace each report's status and age and the signal hits; GET …/:id adds the cached bodies as clipped data", async () => {
    register();
    const ws = saveRow();
    const refreshed = await route("POST", "/loomwright/workspaces/:id/refresh")(req({ id: String(ws.id) }, {}));
    expect(refreshed.status).toBe(200);
    expect(refreshed.body).toMatchObject({ workspace_id: ws.id, joined: [], skipped: [] });
    expect((refreshed.body as { started: string[] }).started).toHaveLength(6);
    await vi.waitFor(() => expect(store.prepare("SELECT count(*) FROM loomwright_report_results WHERE finished_at IS NOT NULL").pluck().get()).toBe(6));
    const overview = await route("GET", "/loomwright/overview")(req({}));
    const row = (overview.body as { workspaces: Record<string, unknown>[] }).workspaces[0] as {
      workspace_id: number;
      loomwright: unknown;
      reports: { report: string; status: string; age_seconds: number }[];
      signals: { id: string; state: string; source: string }[];
      schedule: unknown;
    };
    expect(row).toMatchObject({ workspace_id: ws.id, loomwright: { plugin_version: "18.3.0" }, schedule: null });
    expect(row.reports.find((r) => r.report === "janitor")).toMatchObject({ status: "ok", age_seconds: 0 });
    expect(row.signals.map((s) => [s.id, s.state, s.source])).toEqual([
      ["janitor-actionable", "hit", "pinned"],
      ["backlog-follow-up", "hit", "pinned"],
    ]);
    const one = await route("GET", "/loomwright/workspaces/:id")(req({ id: String(ws.id) }));
    expect((one.body as { bodies: Record<string, unknown> }).bodies["janitor"]).toEqual({ summary: { actionable: 2 }, groups: [] });
    expect((await route("GET", "/loomwright/workspaces/:id")(req({ id: "abc" }))).status).toBe(404);
    // Refusals: an unknown report, a bad body, the kill switch.
    expect((await route("POST", "/loomwright/workspaces/:id/refresh")(req({ id: String(ws.id) }, { reports: ["nope"] }))).body).toMatchObject({ error: "unknown_report" });
    expect((await route("POST", "/loomwright/workspaces/:id/refresh")(req({ id: String(ws.id) }, { reports: "janitor" }))).status).toBe(400);
  });

  it("the mode write is the owner route only: it sets set_by owner, and the part contributes no tool and no subcommand", async () => {
    register();
    const ws = saveRow();
    expect(loomwrightPart.tools).toEqual([]);
    expect(loomwrightPart.subcommands).toBeUndefined();
    const set = await route("PUT", "/loomwright/workspaces/:id/modes")(req({ id: String(ws.id) }, { action: "backlog", mode: "ask" }));
    expect(set.status).toBe(200);
    expect(store.prepare("SELECT action, mode, set_by FROM loomwright_action_modes").all()).toEqual([{ action: "backlog", mode: "ask", set_by: "owner" }]);
    expect((await route("PUT", "/loomwright/workspaces/:id/modes")(req({ id: String(ws.id) }, { action: "backlog", mode: "always" }))).status).toBe(400);
    expect((await route("PUT", "/loomwright/workspaces/:id/modes")(req({ id: String(ws.id) }, { action: "nope", mode: "ask" }))).status).toBe(404);
    const modes = await route("GET", "/loomwright/workspaces/:id/modes")(req({ id: String(ws.id) }));
    expect((modes.body as { modes: { action: string; mode: string }[] }).modes.find((m) => m.action === "backlog")).toMatchObject({ mode: "ask", stored: true });
  });

  it("the owner's start in manual starts it now (the press is the consent, never \"run it yourself\"); GET /loomwright/action-runs/:id answers a run or 404", async () => {
    const fake = register();
    const ws = saveRow();
    const manual = await route("POST", "/loomwright/workspaces/:id/actions/:action/start")(req({ id: String(ws.id), action: "backlog" }, {}));
    expect(manual.status).toBe(200);
    expect(manual.body).toMatchObject({ mode: "auto", run: { status: "running", started_by: "owner" } });
    await vi.waitFor(() => expect(fake.sessions.startSession).toHaveBeenCalledTimes(1));
    expect((await route("POST", "/loomwright/workspaces/:id/actions/:action/start")(req({ id: String(ws.id), action: "nope" }, {}))).status).toBe(404);
    await route("PUT", "/loomwright/workspaces/:id/modes")(req({ id: String(ws.id) }, { action: "backlog", mode: "ask" }));
    const ask = await route("POST", "/loomwright/workspaces/:id/actions/:action/start")(req({ id: String(ws.id), action: "backlog" }, { args: ["--unknown"] }));
    const run = (ask.body as { run: { id: number; status: string } }).run;
    expect(run.status).toBe("awaiting_approval");
    expect((await route("GET", "/loomwright/action-runs/:id")(req({ id: String(run.id) }))).body).toMatchObject({ run: { id: run.id, status: "awaiting_approval" } });
    expect((await route("GET", "/loomwright/action-runs/:id")(req({ id: "777" }))).status).toBe(404);
  });
});

describe("the loomwright part's due work", () => {
  it("does nothing with nothing registered; with no schedule no report runs; a signal hit in Auto starts once per report state", async () => {
    const ctx = { store, now: () => T0 };
    await LOOMWRIGHT_DUE_WORK(ctx);
    const reports = reportRunner();
    const fake = register({ reportRunner: reports.run });
    const ws = saveRow();
    await LOOMWRIGHT_DUE_WORK(ctx);
    expect(reports.calls).toEqual([]);
    // The owner's refresh fills the report bodies; the owner put backlog in Auto.
    await route("PUT", "/loomwright/workspaces/:id/modes")(req({ id: String(ws.id) }, { action: "backlog", mode: "auto" }));
    await route("POST", "/loomwright/workspaces/:id/refresh")(req({ id: String(ws.id) }, {}));
    await vi.waitFor(() => expect(store.prepare("SELECT count(*) FROM loomwright_report_results WHERE finished_at IS NOT NULL").pluck().get()).toBe(6));
    await LOOMWRIGHT_DUE_WORK(ctx);
    await LOOMWRIGHT_DUE_WORK(ctx);
    // backlog-follow-up (/totals/follow_up > 0) resolves to `backlog --state follow_up`: one signal run, deduped after.
    expect(fake.started.map((p) => p.prompt)).toEqual(["/loomwright:backlog --state follow_up"]);
    expect(store.prepare("SELECT action, started_by, status FROM loomwright_action_runs").all()).toEqual([{ action: "backlog", started_by: "signal", status: "running" }]);
  });

  it("a signal that goes hit -> clear -> hit at the same value starts a second run: a fresh clear body ends its episode", async () => {
    // Pin: dropping the due work's endSignalEpisode call dedupes the re-hit against the first run forever.
    let followUp = 3;
    let clock = T0.getTime();
    const now = (): Date => new Date(clock);
    const run: ReportRunner = async (script) => {
      const name = script.split("/").pop() as string;
      if (name === "automate-helpers.sh") return JSON.stringify({ totals: { unknown: 0, follow_up: followUp }, stale_runs: [] });
      return "{}";
    };
    const fake = register({ reportRunner: run, now });
    const ws = saveRow();
    const ctx = { store, now };
    await route("PUT", "/loomwright/workspaces/:id/modes")(req({ id: String(ws.id) }, { action: "backlog", mode: "auto" }));
    const refreshBacklog = async (): Promise<void> => {
      clock += 60_000;
      expect((await route("POST", "/loomwright/workspaces/:id/refresh")(req({ id: String(ws.id) }, { reports: ["backlog"] }))).status).toBe(200);
      await vi.waitFor(() => expect(store.prepare("SELECT finished_at FROM loomwright_report_results WHERE report = 'backlog'").pluck().get()).toBe(now().toISOString()));
      await LOOMWRIGHT_DUE_WORK(ctx);
    };
    await refreshBacklog();
    expect(fake.started).toHaveLength(1);
    fake.end(500, "completed");
    await vi.waitFor(() => expect(store.prepare("SELECT status FROM loomwright_action_runs").pluck().get()).toBe("done"));
    // A new body at the same value: one episode, deduped.
    await refreshBacklog();
    expect(fake.started).toHaveLength(1);
    followUp = 0;
    await refreshBacklog();
    expect(fake.started).toHaveLength(1);
    followUp = 3;
    await refreshBacklog();
    expect(fake.started.map((p) => p.prompt)).toEqual(["/loomwright:backlog --state follow_up", "/loomwright:backlog --state follow_up"]);
  });

  it("a PC that hasn't said yet how long it slept holds back a signal start, never the command the owner approved", async () => {
    // Pin: returning before the approvals are settled leaves the approved run waiting; not returning at all starts the signal's run.
    let clock = T0.getTime();
    const now = (): Date => new Date(clock);
    let awaited = false;
    const pc = standInHost();
    const before = useHost({ ...pc, power: { ...pc.power, awaited: () => awaited } });
    try {
      const fake = register({ now });
      const ws = saveRow();
      const ctx = { store, now };
      const modes = route("PUT", "/loomwright/workspaces/:id/modes");
      await modes(req({ id: String(ws.id) }, { action: "backlog", mode: "ask" }));
      await LOOMWRIGHT_DUE_WORK(ctx);
      const ask = await route("POST", "/loomwright/workspaces/:id/actions/:action/start")(req({ id: String(ws.id), action: "backlog" }, { args: ["--unknown"] }));
      const { id } = (ask.body as { run: { id: number } }).run;
      decideApproval(store, { id: getCockpitRun(store, id)?.approval_id as number, decision: "once", by: "owner" }, now());
      await modes(req({ id: String(ws.id) }, { action: "backlog", mode: "auto" }));
      await route("POST", "/loomwright/workspaces/:id/refresh")(req({ id: String(ws.id) }, {}));
      await vi.waitFor(() => expect(store.prepare("SELECT count(*) FROM loomwright_report_results WHERE finished_at IS NOT NULL").pluck().get()).toBe(6));
      awaited = true;
      clock += 3_600_000;
      await LOOMWRIGHT_DUE_WORK(ctx);
      await vi.waitFor(() => expect(fake.started.map((p) => p.prompt)).toEqual(["/loomwright:backlog --unknown"]));
      expect(store.prepare("SELECT started_by FROM loomwright_action_runs").pluck().all()).not.toContain("signal");
    } finally {
      useHost(before);
    }
  });

  it("while the kill switch is engaged it starts no signal action", async () => {
    const fake = register({ killSwitchEngaged: undefined });
    const ws = saveRow();
    await route("PUT", "/loomwright/workspaces/:id/modes")(req({ id: String(ws.id) }, { action: "backlog", mode: "auto" }));
    await route("POST", "/loomwright/workspaces/:id/refresh")(req({ id: String(ws.id) }, {}));
    await vi.waitFor(() => expect(store.prepare("SELECT count(*) FROM loomwright_report_results WHERE finished_at IS NOT NULL").pluck().get()).toBe(6));
    engageKillSwitch(store, T0.toISOString());
    await LOOMWRIGHT_DUE_WORK({ store, now: () => T0 });
    expect(fake.sessions.startSession).not.toHaveBeenCalled();
    expect(store.prepare("SELECT count(*) FROM loomwright_action_runs").pluck().get()).toBe(0);
  });
});
