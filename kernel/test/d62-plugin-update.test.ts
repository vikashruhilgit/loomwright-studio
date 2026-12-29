// D62: the owner's Update Loomwright. Every test stubs the runner: the real `claude plugin` commands never run here.
// The stub plays Claude Code's part by rewriting the fixture `marketplace.json` and `installed_plugins.json`.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { RunStateRead } from "../src/automate/run-state.js";
import { loomwrightPart, registerLoomwrightCockpit } from "../src/console/loomwright.js";
import type { ContributedRouteRequest, ContributedRouteResponse } from "../src/features/contribution.js";
import {
  MARKETPLACE_UPDATE_ARGS,
  PLUGIN_UPDATE_ARGS,
  UPDATE_COMMANDS,
  isPluginUpdateStart,
  pluginUpdateView,
  readInstalledVersion,
  readMarketplaceVersion,
  resetPluginUpdateForTests,
  resolveClaudeBinary,
  startPluginUpdate,
  updateEnv,
} from "../src/loomwright/plugin-update.js";
import type { PluginUpdateDeps, StepRun, UpdateRunner } from "../src/loomwright/plugin-update.js";
import { recordNotification } from "../src/notifications/record.js";
import { Store } from "../src/store/store.js";
import { fakeEventSessions } from "./session-fakes.js";

const T0 = new Date("2026-12-08T10:00:00.000Z");
const IDLE: RunStateRead = { ok: true, runs: [], lock: { held: false, pid: null } };
const OK: StepRun = { exit: 0, signal: null, timed_out: false, spawn_error: null, output: "ok" };
const BIN = "/fake/bin/claude";

let tmp: string;
let store: Store;
let installedFile: string;
let marketFile: string;
let ws: string;
let calls: { file: string; args: readonly string[]; env: NodeJS.ProcessEnv }[];

function writeInstalled(version: string, scope = "user"): void {
  writeFileSync(installedFile, JSON.stringify({ version: 2, plugins: { "loomwright@atelier": [{ scope, installPath: `/x/${version}`, version }], "loomwright-lanes@atelier": [{ scope: "user", version: "0.4.0" }] } }));
}
function writeMarket(version: string): void {
  writeFileSync(marketFile, JSON.stringify({ name: "atelier", plugins: [{ name: "stackpack", version: "2.0.0" }, { name: "loomwright", source: "./loomwright", version }] }));
}

/** A runner that plays Claude Code: the marketplace update publishes `offer`, the plugin update installs it. */
function stub(offer: string, over: { market?: Partial<StepRun>; plugin?: Partial<StepRun>; installs?: boolean; during?: () => void } = {}): UpdateRunner {
  return async (file, args, options) => {
    calls.push({ file, args, env: options.env });
    if (args.join(" ") === MARKETPLACE_UPDATE_ARGS.join(" ")) {
      writeMarket(offer);
      over.during?.();
      return { ...OK, ...over.market };
    }
    if (over.installs !== false) writeInstalled(offer);
    return { ...OK, ...over.plugin };
  };
}

function deps(over: Partial<PluginUpdateDeps> = {}): PluginUpdateDeps {
  return {
    store,
    now: () => T0,
    workspaces: () => [{ id: 3, path: ws }],
    homeDir: () => tmp,
    env: { PATH: "/fake/bin", ANTHROPIC_API_KEY: "sk-test", HOME: tmp },
    isExecutable: (p) => p === BIN,
    readRunState: () => IDLE,
    killSwitchEngaged: () => false,
    installedPluginsPath: installedFile,
    marketplacePath: marketFile,
    runner: stub("18.12.0"),
    checkVersionNow: () => ({ note_path: join(tmp, "data", "memory", "shared", "loomwright-updates", "18.11.0-to-18.12.0.md"), notification_id: 41 }),
    ...over,
  };
}

beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), "lw-plugin-update-"));
  installedFile = join(tmp, "installed_plugins.json");
  marketFile = join(tmp, "marketplace.json");
  ws = join(tmp, "ws");
  mkdirSync(ws);
  writeInstalled("18.11.0");
  writeMarket("18.11.0");
  store = new Store({ dataDir: join(tmp, "data") });
  calls = [];
});

afterEach(() => {
  resetPluginUpdateForTests(store);
  store.close();
  rmSync(tmp, { recursive: true, force: true });
});

describe("the versions it shows", () => {
  it("reads the user-scope loomwright@atelier entry and the marketplace's loomwright entry", () => {
    expect(readInstalledVersion(installedFile)).toEqual({ version: "18.11.0", reason: null });
    expect(readMarketplaceVersion(marketFile)).toEqual({ version: "18.11.0", reason: null });
  });

  it("fails closed, with a reason, on a missing file, a project-only install or a shape it does not know", () => {
    expect(readInstalledVersion(join(tmp, "nope.json")).version).toBeNull();
    writeInstalled("18.11.0", "project");
    expect(readInstalledVersion(installedFile)).toEqual({ version: null, reason: "loomwright@atelier has no user-scope install" });
    writeFileSync(installedFile, JSON.stringify({ plugins: { "loomwright@atelier": { version: "1" } } }));
    expect(readInstalledVersion(installedFile).reason).toContain("is not a list");
    writeFileSync(marketFile, JSON.stringify({ plugins: [{ name: "loomwright", version: "18.12.0; rm -rf /" }] }));
    expect(readMarketplaceVersion(marketFile).version).toBeNull();
    writeFileSync(marketFile, "not json");
    expect(readMarketplaceVersion(marketFile).reason).toContain("is not JSON");
  });

  it("the view names the two commands, the binary, the pin of the installed version and nothing blocking", () => {
    const view = pluginUpdateView(deps());
    expect(view.commands).toEqual(["claude plugin marketplace update atelier", "claude plugin update loomwright@atelier"]);
    expect(UPDATE_COMMANDS).toEqual(view.commands);
    expect(view.installed.version).toBe("18.11.0");
    expect(view.installed_pinned).toBe(true);
    expect(view.binary).toBe(BIN);
    expect(view.blockers).toEqual([]);
    expect(view.configured_dir).toBeNull();
    expect(view.run).toBeNull();
    expect(pluginUpdateView(deps({ configuredDir: "/dev/loomwright" })).configured_dir).toBe("/dev/loomwright");
  });
});

describe("the claude binary", () => {
  it("is the first executable claude in PATH's absolute entries, then the fallback folders; never a relative entry", () => {
    const exec = new Set(["/a/claude", "/b/claude", `${tmp}/.local/bin/claude`, "rel/claude"]);
    const is = (p: string): boolean => exec.has(p);
    expect(resolveClaudeBinary({ PATH: "rel:/nope:/a:/b" }, tmp, is)).toBe("/a/claude");
    expect(resolveClaudeBinary({ PATH: "rel" }, tmp, is)).toBe(`${tmp}/.local/bin/claude`);
    expect(resolveClaudeBinary({}, "/nohome", () => false)).toBeNull();
  });

  it("refuses, running nothing, when there is none", () => {
    const started = startPluginUpdate(deps({ isExecutable: () => false }));
    expect(started.ok).toBe(false);
    if (!started.ok) expect(started.error).toBe("claude_not_found");
    expect(calls).toEqual([]);
  });
});

describe("an update", () => {
  it("runs the marketplace update, then the plugin update by the resolved binary, and reports the new version, its note and that it has no pin", async () => {
    const started = startPluginUpdate(deps());
    expect(started.ok).toBe(true);
    if (!started.ok) return;
    expect(started.run.state).toBe("running");
    expect(pluginUpdateView(deps()).run?.state).toBe("running");
    const run = await started.done;
    expect(calls.map((c) => [c.file, c.args.join(" ")])).toEqual([
      [BIN, "plugin marketplace update atelier"],
      [BIN, "plugin update loomwright@atelier"],
    ]);
    expect(run.state).toBe("updated");
    expect(run).toMatchObject({ before: "18.11.0", marketplace: "18.12.0", after: "18.12.0", pinned: false, message: "Loomwright 18.11.0 → 18.12.0" });
    expect(run.note).toEqual({ path: expect.stringContaining("18.11.0-to-18.12.0.md"), notification_id: 41 });
    expect(run.steps.map((s) => [s.command, s.exit])).toEqual([
      ["claude plugin marketplace update atelier", 0],
      ["claude plugin update loomwright@atelier", 0],
    ]);
    expect(pluginUpdateView(deps()).run).toEqual(run);
  });

  it("runs only the marketplace update when the marketplace offers the installed version", async () => {
    const started = startPluginUpdate(deps({ runner: stub("18.11.0") }));
    if (!started.ok) throw new Error(started.message);
    const run = await started.done;
    expect(calls.map((c) => c.args.join(" "))).toEqual(["plugin marketplace update atelier"]);
    expect(run).toMatchObject({ state: "up_to_date", before: "18.11.0", marketplace: "18.11.0", after: "18.11.0", note: null, pinned: null });
  });

  it("stops after a failed marketplace update, and reports a failed or timed-out plugin update with its output", async () => {
    let started = startPluginUpdate(deps({ runner: stub("18.12.0", { market: { exit: 1, output: "fatal: could not read from remote" } }) }));
    if (!started.ok) throw new Error(started.message);
    let run = await started.done;
    expect(calls).toHaveLength(1);
    expect(run).toMatchObject({ state: "failed", message: "claude plugin marketplace update atelier exited 1" });
    expect(run.steps[0]?.output).toBe("fatal: could not read from remote");

    calls = [];
    started = startPluginUpdate(deps({ runner: stub("18.12.0", { installs: false, plugin: { exit: null, signal: "SIGTERM", timed_out: true, output: "" } }) }));
    if (!started.ok) throw new Error(started.message);
    run = await started.done;
    expect(calls).toHaveLength(2);
    expect(run).toMatchObject({ state: "failed", after: "18.11.0", message: "claude plugin update loomwright@atelier timed out after 180s" });
  });

  it("says so when the plugin update exits 0 and the installed version did not change", async () => {
    const started = startPluginUpdate(deps({ runner: stub("18.12.0", { installs: false }) }));
    if (!started.ok) throw new Error(started.message);
    expect(await started.done).toMatchObject({ state: "unchanged", after: "18.11.0" });
  });

  it("never passes a credential to the commands", async () => {
    const started = startPluginUpdate(deps());
    if (!started.ok) throw new Error(started.message);
    await started.done;
    for (const c of calls) {
      expect(c.env.ANTHROPIC_API_KEY).toBeUndefined();
      expect(c.env.PATH).toBe("/fake/bin");
    }
    expect(updateEnv({ GH_TOKEN: "x", CLAUDE_CODE_OAUTH_TOKEN: "y", A: "1", B: undefined })).toEqual({ A: "1" });
    // The kernel's canonical strip: every ANTHROPIC_* name and the Claude Code credential and login-selection switches.
    const stripped = updateEnv({ ANTHROPIC_BASE_URL: "https://x", ANTHROPIC_CUSTOM_HEADERS: "h", CLAUDE_CODE_OAUTH_REFRESH_TOKEN: "r", CLAUDE_CONFIG_DIR: "/c", CLAUDE_CODE_USE_BEDROCK: "1", STUDIO_API_TOKEN: "s", GITHUB_TOKEN: "g", PATH: "/p", HOME: "/h" });
    expect(stripped).toEqual({ PATH: "/p", HOME: "/h" });
  });

  it("refuses a second click while one runs", async () => {
    const first = startPluginUpdate(deps());
    const second = startPluginUpdate(deps());
    expect(second).toMatchObject({ ok: false, error: "update_running" });
    if (first.ok) await first.done;
    expect(calls).toHaveLength(2);
  });

  it("looks the watcher's note up itself when its check wrote nothing (a tick got there first)", async () => {
    const notes = join(store.dataDir, "memory", "shared", "loomwright-updates");
    mkdirSync(notes, { recursive: true });
    writeFileSync(join(notes, "18.11.0-to-18.12.0.md"), "# note\n");
    recordNotification(store, { source: "kernel:loomwright_version", title: "Loomwright 18.11.0 → 18.12.0", body: "b" }, T0);
    const started = startPluginUpdate(deps({ checkVersionNow: () => null }));
    if (!started.ok) throw new Error(started.message);
    const run = await started.done;
    expect(run.note?.path).toBe(join(notes, "18.11.0-to-18.12.0.md"));
    expect(run.note?.notification_id).toEqual(expect.any(Number));
  });
});

describe("what refuses it (single drain)", () => {
  it("refuses while a run is running (the run lock held by a live process) or the run state can't be read; nothing runs", () => {
    const live: RunStateRead = { ok: true, runs: [{ run_id: "r-1", title: "t", status: "running", current: null, pause_reason: null }], lock: { held: true, pid: 9 } };
    for (const read of [live, { ...IDLE, lock: { held: true, pid: 9 } }, { ok: false, reason: "unreadable" } as RunStateRead]) {
      const started = startPluginUpdate(deps({ readRunState: () => read }));
      expect(started).toMatchObject({ ok: false, error: "busy" });
      if (!started.ok) expect(started.blockers?.[0]?.workspace_id).toBe(3);
    }
    expect(pluginUpdateView(deps({ readRunState: () => live })).blockers[0]?.text).toContain("a Loomwright run is running (r-1) (the run lock is held by pid 9)");
    expect(pluginUpdateView(deps({ readRunState: () => live })).waiting).toEqual([]);
    expect(calls).toEqual([]);
  });

  it("does not refuse for a stranded run (file running, no live lock holder) or a paused one: it names them as waiting", async () => {
    const run = (run_id: string, status: "running" | "paused" | "done") => ({ run_id, title: "t", status, current: null, pause_reason: null });
    const read: RunStateRead = { ok: true, runs: [run("s-1", "running"), run("p-1", "paused"), run("d-1", "done")], lock: { held: false, pid: null } };
    const view = pluginUpdateView(deps({ readRunState: () => read }));
    expect(view.blockers).toEqual([]);
    expect(view.waiting).toEqual([{ workspace_id: 3, path: ws, stranded: ["s-1"], paused: ["p-1"], lanes_awaiting_input: [], lanes_parked: [] }]);
    const started = startPluginUpdate(deps({ readRunState: () => read }));
    if (!started.ok) throw new Error(started.message);
    expect((await started.done).state).toBe("updated");
  });

  it("S6: a lane only awaiting the owner's input runs nothing, so it doesn't block; a running or resuming lane does", async () => {
    const parallel = (lanes: { lane: string; state: "running" | "awaiting_input" | "resuming" }[]): RunStateRead => ({
      ok: true,
      runs: [{ run_id: "automate-2026-12-09-005520", title: "t", status: "running", current: null, pause_reason: null, lanes }],
      lock: { held: false, pid: null },
    });
    // Run automate-2026-12-09-005520: L3 waited on PUSH-GUARD for hours and the update stayed refused.
    const waitingOnly = parallel([{ lane: "L3", state: "awaiting_input" }]);
    const view = pluginUpdateView(deps({ readRunState: () => waitingOnly }));
    expect(view.blockers).toEqual([]);
    expect(view.waiting).toEqual([{ workspace_id: 3, path: ws, stranded: [], paused: [], lanes_awaiting_input: ["automate-2026-12-09-005520 L3"], lanes_parked: [] }]);
    const started = startPluginUpdate(deps({ readRunState: () => waitingOnly }));
    if (!started.ok) throw new Error(started.message);
    expect((await started.done).state).toBe("updated");

    resetPluginUpdateForTests(store);
    for (const state of ["running", "resuming"] as const) {
      const read = parallel([{ lane: "L1", state }, { lane: "L3", state: "awaiting_input" }]);
      const refused = startPluginUpdate(deps({ readRunState: () => read }));
      expect(refused).toMatchObject({ ok: false, error: "busy" });
      if (!refused.ok) expect(refused.message).toContain(`has lanes running (L1 ${state})`);
      if (!refused.ok) expect(refused.message).not.toMatch(/\bL3\b/);
    }
  });

  it("refuses while a kernel session works in a saved workspace or a cockpit action runs", () => {
    store.prepare("INSERT INTO sessions (agent, status, cwd) VALUES (?, ?, ?)").run("wright", "running", join(ws, "sub"));
    const started = startPluginUpdate(deps());
    expect(started).toMatchObject({ ok: false, error: "busy" });
    if (!started.ok) expect(started.message).toContain("1 kernel session running (#1 wright)");
    store.prepare("UPDATE sessions SET status = 'ended'").run();
    expect(startPluginUpdate(deps({ runner: async () => OK })).ok).toBe(true);
  });

  it("refuses while the kill switch is engaged", () => {
    expect(startPluginUpdate(deps({ killSwitchEngaged: () => true }))).toMatchObject({ ok: false, error: "kill_switch_engaged" });
    expect(calls).toEqual([]);
  });

  it("checks again before the plugin update: a run that started meanwhile stops it after the marketplace update", async () => {
    let live = false;
    const runState = (): RunStateRead => (live ? { ...IDLE, lock: { held: true, pid: 9 } } : IDLE);
    const started = startPluginUpdate(deps({ readRunState: runState, runner: stub("18.12.0", { during: () => (live = true) }) }));
    if (!started.ok) throw new Error(started.message);
    const run = await started.done;
    expect(calls.map((c) => c.args.join(" "))).toEqual(["plugin marketplace update atelier"]);
    expect(run.state).toBe("refused");
    expect(run.message).toContain("the plugin update did not run");
  });
});

describe("the routes", () => {
  const route = (method: string): ((r: ContributedRouteRequest) => Promise<ContributedRouteResponse>) => {
    const found = loomwrightPart.routes.find((r) => r.method === method && r.path === "/loomwright/plugin-update");
    if (found === undefined) throw new Error(`no route ${method}`);
    return found.handler as (r: ContributedRouteRequest) => Promise<ContributedRouteResponse>;
  };
  const req = (): ContributedRouteRequest => ({ params: {}, query: {}, body: undefined, store, now: () => T0 }) as ContributedRouteRequest;

  it("GET answers the view; POST starts the update through the injected runner and answers it running; a busy POST is a 409 naming what blocks", async () => {
    const runner = stub("18.12.0");
    let busy = false;
    const unregister = registerLoomwrightCockpit(store, {
      now: () => T0,
      sessions: fakeEventSessions({ firstId: 700 }).sessions,
      wrightSettings: () => undefined,
      baseEnv: { PATH: "/fake/bin" },
      homeDir: () => tmp,
      loomwright: { installedPluginsPath: installedFile },
      marketplacePath: marketFile,
      updateRunner: runner,
      isExecutable: (p) => p === BIN,
      readRunState: () => (busy ? { ...IDLE, lock: { held: true, pid: 1 } } : IDLE),
      killSwitchEngaged: () => false,
    });
    try {
      store.prepare("INSERT INTO saved_workspaces (path, repo, added_at, last_used_at) VALUES (?, ?, ?, ?)").run(ws, null, T0.toISOString(), T0.toISOString());
      const got = await route("GET")(req());
      expect(got.status).toBe(200);
      expect(got.body).toMatchObject({ plugin: "loomwright@atelier", installed: { version: "18.11.0" }, binary: BIN, blockers: [], run: null });
      busy = true;
      const refused = await route("POST")(req());
      expect(refused.status).toBe(409);
      expect(refused.body).toMatchObject({ error: "busy", blockers: [{ text: expect.stringContaining("the run lock is held") }] });
      expect(calls).toEqual([]);
      busy = false;
      const posted = await route("POST")(req());
      expect(posted.status).toBe(200);
      expect((posted.body as { run: { state: string } }).run.state).toBe("running");
      await expect.poll(async () => ((await route("GET")(req())).body as { run: { state: string } }).run.state).toBe("updated");
      expect(calls.map((c) => c.args)).toEqual([MARKETPLACE_UPDATE_ARGS, PLUGIN_UPDATE_ARGS]);
    } finally {
      unregister();
    }
  });

  it("the start is the owner's: the API server refuses a non-GET of the path to a session", () => {
    expect(isPluginUpdateStart("POST", "/loomwright/plugin-update")).toBe(true);
    expect(isPluginUpdateStart("GET", "/loomwright/plugin-update")).toBe(false);
    expect(isPluginUpdateStart("POST", "/loomwright/plugin-update/x")).toBe(false);
  });
});
