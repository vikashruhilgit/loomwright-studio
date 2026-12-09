// D66 (S8): the owner's unattended Loomwright update. With the owner's switch on, the kernel's due work runs the same
// sanctioned update as the Update button (`startPluginUpdate`: the same two commands, version checks and refusals) at
// the next safe point, with no click and no window. Every test stubs the runner: the real `claude plugin` commands
// never run here. The stub plays Claude Code's part by rewriting the fixture `marketplace.json` and
// `installed_plugins.json`.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { RunStateRead } from "../src/automate/run-state.js";
import { loomwrightPart, registerLoomwrightCockpit } from "../src/console/loomwright.js";
import type { ContributedRouteRequest, ContributedRouteResponse } from "../src/features/contribution.js";
import {
  MARKETPLACE_UPDATE_ARGS,
  PLUGIN_UPDATE_ARGS,
  UNATTENDED_REFRESH_MS,
  UNATTENDED_RETRY_MS,
  UNATTENDED_UPDATE_FILE,
  UPDATE_NOTIFICATION_SOURCE,
  isNewerRelease,
  isPluginUpdateStart,
  pluginUpdateView,
  readUnattendedUpdate,
  resetPluginUpdateForTests,
  setUnattendedUpdate,
  startPluginUpdate,
  unattendedUpdateDue,
} from "../src/loomwright/plugin-update.js";
import type { PluginUpdateDeps, StepRun, UnattendedDeps, UpdateRunner } from "../src/loomwright/plugin-update.js";
import { Store } from "../src/store/store.js";
import { fakeEventSessions } from "./session-fakes.js";

const T0 = new Date("2026-12-09T15:00:00.000Z");
const IDLE: RunStateRead = { ok: true, runs: [], lock: { held: false, pid: null } };
const OK: StepRun = { exit: 0, signal: null, timed_out: false, spawn_error: null, output: "ok" };
const BIN = "/fake/bin/claude";
const RUN_ID = "automate-2026-12-09-005520";

let tmp: string;
let store: Store;
let installedFile: string;
let marketFile: string;
let ws: string;
let clock: Date;
let calls: { args: readonly string[] }[];

function writeInstalled(version: string): void {
  writeFileSync(installedFile, JSON.stringify({ version: 2, plugins: { "loomwright@atelier": [{ scope: "user", installPath: `/x/${version}`, version }] } }));
}
function writeMarket(version: string): void {
  writeFileSync(marketFile, JSON.stringify({ name: "atelier", plugins: [{ name: "loomwright", source: "./loomwright", version }] }));
}

/** A runner that plays Claude Code: the marketplace update publishes `offer`, the plugin update installs it. */
function stub(offer: string, over: { plugin?: Partial<StepRun> } = {}): UpdateRunner {
  return async (_file, args) => {
    calls.push({ args });
    if (args.join(" ") === MARKETPLACE_UPDATE_ARGS.join(" ")) {
      writeMarket(offer);
      return OK;
    }
    if (over.plugin?.exit === undefined || over.plugin.exit === 0) writeInstalled(offer);
    return { ...OK, ...over.plugin };
  };
}

const lanes = (...l: { lane: string; state: "running" | "awaiting_input" | "resuming" }[]): RunStateRead => ({
  ok: true,
  runs: [{ run_id: RUN_ID, title: "t", status: "running", current: null, pause_reason: null, lanes: l }],
  lock: { held: false, pid: null },
});

function deps(over: Partial<UnattendedDeps> = {}): UnattendedDeps {
  return {
    store,
    now: () => clock,
    workspaces: () => [{ id: 3, path: ws }],
    homeDir: () => tmp,
    env: { PATH: "/fake/bin", HOME: tmp },
    isExecutable: (p) => p === BIN,
    readRunState: () => IDLE,
    killSwitchEngaged: () => false,
    paused: () => false,
    installedPluginsPath: installedFile,
    marketplacePath: marketFile,
    runner: stub("18.11.11"),
    checkVersionNow: () => null,
    ...over,
  };
}

const events = (kind: string): Record<string, unknown>[] =>
  store
    .prepare<[string], string>("SELECT payload_json FROM events WHERE kind = ? ORDER BY id")
    .pluck()
    .all(kind)
    .map((p) => JSON.parse(p) as Record<string, unknown>);
const notifications = (): { title: string; body: string }[] =>
  store.prepare<[string], { title: string; body: string }>("SELECT title, body FROM notifications WHERE source = ? ORDER BY id").all(UPDATE_NOTIFICATION_SOURCE);

beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), "lw-unattended-"));
  installedFile = join(tmp, "installed_plugins.json");
  marketFile = join(tmp, "marketplace.json");
  ws = join(tmp, "ws");
  mkdirSync(ws);
  writeInstalled("18.11.9");
  writeMarket("18.11.10");
  store = new Store({ dataDir: join(tmp, "data") });
  clock = T0;
  calls = [];
});

afterEach(() => {
  resetPluginUpdateForTests(store);
  store.close();
  rmSync(tmp, { recursive: true, force: true });
});

describe("the owner's switch", () => {
  it("is off by default: with an update pending and nothing running, the due work runs nothing, records nothing", async () => {
    expect(readUnattendedUpdate(store.dataDir)).toEqual({ enabled: false, set_at: null });
    expect(unattendedUpdateDue(deps())).toEqual({ kind: "off" });
    clock = new Date(T0.getTime() + 24 * 3_600_000);
    expect(unattendedUpdateDue(deps())).toEqual({ kind: "off" });
    expect(calls).toEqual([]);
    expect(events("plugin_update_started")).toEqual([]);
    expect(notifications()).toEqual([]);
  });

  it("is an inspectable file under config/, set with an event; turned off, the file is gone", () => {
    setUnattendedUpdate(store, true, T0);
    const file = join(store.dataDir, UNATTENDED_UPDATE_FILE);
    expect(JSON.parse(readFileSync(file, "utf8"))).toEqual({ enabled: true, set_at: T0.toISOString() });
    expect(readUnattendedUpdate(store.dataDir)).toEqual({ enabled: true, set_at: T0.toISOString() });
    expect(pluginUpdateView(deps()).unattended).toEqual({ enabled: true, set_at: T0.toISOString() });
    setUnattendedUpdate(store, false, T0);
    expect(existsSync(file)).toBe(false);
    expect(events("plugin_update_unattended_set")).toEqual([{ enabled: true }, { enabled: false }]);
  });

  it("a hand-written file that is not exactly {enabled: true, set_at} reads off", () => {
    mkdirSync(join(store.dataDir, "config"), { recursive: true });
    writeFileSync(join(store.dataDir, UNATTENDED_UPDATE_FILE), JSON.stringify({ enabled: "yes" }));
    expect(readUnattendedUpdate(store.dataDir).enabled).toBe(false);
  });
});

describe("an unattended update at a safe point", () => {
  beforeEach(() => setUnattendedUpdate(store, true, T0));

  it("waits while a lane runs, then installs once only an awaiting-input lane is left, recording the owner's events and a notification", async () => {
    let read = lanes({ lane: "L1", state: "running" }, { lane: "L3", state: "awaiting_input" });
    const d = deps({ readRunState: () => read });
    expect(unattendedUpdateDue(d)).toMatchObject({ kind: "not_now", reason: expect.stringContaining("L1 running") });
    expect(calls).toEqual([]);

    read = lanes({ lane: "L3", state: "awaiting_input" });
    const due = unattendedUpdateDue(d);
    if (due.kind !== "started") throw new Error(JSON.stringify(due));
    const run = await due.done;
    expect(run).toMatchObject({ state: "updated", by: "unattended", before: "18.11.9", after: "18.11.11" });
    expect(calls.map((c) => c.args)).toEqual([MARKETPLACE_UPDATE_ARGS, PLUGIN_UPDATE_ARGS]);
    expect(events("plugin_update_started")).toEqual([{ by: "unattended", before: "18.11.9", pending: "18.11.10" }]);
    expect(events("plugin_update_ended")).toEqual([expect.objectContaining({ by: "unattended", state: "updated", before: "18.11.9", after: "18.11.11", marketplace: "18.11.11" })]);
    const [n] = notifications();
    expect(n?.title).toBe("Loomwright updated on its own: 18.11.9 → 18.11.11");
    expect(n?.body).toContain("unattended updates are on");
    expect(n?.body).toContain("nothing was running");
    expect(n?.body).toContain(`${RUN_ID} L3`);
  });

  it("the owner's click records the same two events, by owner", async () => {
    const started = startPluginUpdate(deps());
    if (!started.ok) throw new Error(started.message);
    await started.done;
    expect(events("plugin_update_started")).toEqual([{ by: "owner", before: "18.11.9", pending: null }]);
    expect(events("plugin_update_ended")).toEqual([expect.objectContaining({ by: "owner", state: "updated" })]);
  });

  it("does nothing while the kill switch is engaged, the kernel is paused, or an update runs", async () => {
    expect(unattendedUpdateDue(deps({ killSwitchEngaged: () => true }))).toMatchObject({ kind: "not_now" });
    expect(unattendedUpdateDue(deps({ paused: () => true }))).toMatchObject({ kind: "not_now" });
    const clicked = startPluginUpdate(deps());
    expect(unattendedUpdateDue(deps())).toMatchObject({ kind: "not_now", reason: expect.stringContaining("already running") });
    if (clicked.ok) await clicked.done;
    expect(calls.length).toBe(2);
  });

  it("never installs an older or unreadable version: a downgrade on offer is not pending, and one found by the refresh stops before the plugin update", async () => {
    writeMarket("18.11.8");
    expect(unattendedUpdateDue(deps())).toMatchObject({ kind: "not_now" });
    expect(calls).toEqual([]);
    // The hourly refresh fetches the marketplace; it offers an older version, so the plugin update never runs.
    clock = new Date(T0.getTime() + 2 * 3_600_000);
    const due = unattendedUpdateDue(deps({ runner: stub("18.11.8") }));
    if (due.kind !== "started") throw new Error(JSON.stringify(due));
    const run = await due.done;
    expect(run.state).toBe("refused");
    expect(run.message).toContain("not newer than the installed 18.11.9");
    expect(calls.map((c) => c.args)).toEqual([MARKETPLACE_UPDATE_ARGS]);
    expect(isNewerRelease("18.11.9", "18.11.10")).toBe(true);
    expect(isNewerRelease("18.11.10", "18.11.9")).toBe(false);
    expect(isNewerRelease("18.11.9", "18.12.0-rc1")).toBe(false);
  });

  it("after a failed attempt at a version, waits the retry interval, and notifies the failure once", async () => {
    const failing = stub("18.11.11", { plugin: { exit: 1, output: "boom" } });
    const first = unattendedUpdateDue(deps({ runner: failing }));
    if (first.kind !== "started") throw new Error(JSON.stringify(first));
    expect((await first.done).state).toBe("failed");
    resetPluginUpdateForTests(store);
    clock = new Date(T0.getTime() + UNATTENDED_RETRY_MS - 1);
    expect(unattendedUpdateDue(deps({ runner: failing }))).toMatchObject({ kind: "not_now", reason: expect.stringContaining("retry") });
    clock = new Date(T0.getTime() + UNATTENDED_RETRY_MS);
    const second = unattendedUpdateDue(deps({ runner: failing }));
    if (second.kind !== "started") throw new Error(JSON.stringify(second));
    await second.done;
    expect(notifications().map((n) => n.title)).toEqual(["Loomwright did not update on its own (18.11.9 → 18.11.11)"]);
  });

  it("with nothing pending, refreshes the marketplace at most hourly (from the switch or the last update) and installs a newer version it finds", async () => {
    writeMarket("18.11.9");
    expect(unattendedUpdateDue(deps())).toMatchObject({ kind: "not_now" });
    clock = new Date(T0.getTime() + UNATTENDED_REFRESH_MS);
    const first = unattendedUpdateDue(deps());
    if (first.kind !== "started") throw new Error(JSON.stringify(first));
    expect((await first.done).state).toBe("updated");
    resetPluginUpdateForTests(store);
    calls = [];
    clock = new Date(T0.getTime() + UNATTENDED_REFRESH_MS + 30 * 60_000);
    expect(unattendedUpdateDue(deps())).toMatchObject({ kind: "not_now" });
    expect(calls).toEqual([]);
  });
});

describe("the routes", () => {
  const route = (method: string, path: string): ((r: ContributedRouteRequest) => Promise<ContributedRouteResponse>) => {
    const found = loomwrightPart.routes.find((r) => r.method === method && r.path === path);
    if (found === undefined) throw new Error(`no route ${method} ${path}`);
    return found.handler as (r: ContributedRouteRequest) => Promise<ContributedRouteResponse>;
  };
  const req = (body: unknown): ContributedRouteRequest => ({ params: {}, query: {}, body, store, now: () => T0 }) as ContributedRouteRequest;

  it("PUT /loomwright/plugin-update/unattended sets the switch ({enabled}) and answers the view; anything else is a 400", async () => {
    const unregister = registerLoomwrightCockpit(store, {
      now: () => T0,
      sessions: fakeEventSessions({ firstId: 700 }).sessions,
      wrightSettings: () => undefined,
      baseEnv: { PATH: "/fake/bin" },
      homeDir: () => tmp,
      loomwright: { installedPluginsPath: installedFile },
      marketplacePath: marketFile,
      updateRunner: stub("18.11.11"),
      isExecutable: (p) => p === BIN,
      readRunState: () => IDLE,
      killSwitchEngaged: () => false,
    });
    try {
      const put = route("PUT", "/loomwright/plugin-update/unattended");
      expect((await put(req({ enabled: "yes" }))).status).toBe(400);
      expect((await put(req({ enabled: true, extra: 1 }))).status).toBe(400);
      const on = await put(req({ enabled: true }));
      expect(on.status).toBe(200);
      expect(on.body).toMatchObject({ unattended: { enabled: true } });
      expect(readUnattendedUpdate(store.dataDir).enabled).toBe(true);
    } finally {
      unregister();
    }
  });

  it("the switch is the owner's: the API server refuses its write to a session, as it refuses the start", () => {
    expect(isPluginUpdateStart("PUT", "/loomwright/plugin-update/unattended")).toBe(true);
    expect(isPluginUpdateStart("GET", "/loomwright/plugin-update/unattended")).toBe(false);
  });
});

describe("the kernel's due work", () => {
  it("installs a pending update with no click once the switch is on (and never while it is off)", async () => {
    store.prepare("INSERT INTO saved_workspaces (path, repo, added_at, last_used_at) VALUES (?, ?, ?, ?)").run(ws, null, T0.toISOString(), T0.toISOString());
    const unregister = registerLoomwrightCockpit(store, {
      now: () => clock,
      sessions: fakeEventSessions({ firstId: 700 }).sessions,
      wrightSettings: () => undefined,
      baseEnv: { PATH: "/fake/bin" },
      homeDir: () => tmp,
      loomwright: { installedPluginsPath: installedFile },
      marketplacePath: marketFile,
      updateRunner: stub("18.11.11"),
      isExecutable: (p) => p === BIN,
      readRunState: () => IDLE,
      killSwitchEngaged: () => false,
    });
    try {
      const due = loomwrightPart.dueWork?.[0];
      if (due === undefined) throw new Error("no due work");
      await due({ store, now: () => clock });
      expect(calls).toEqual([]);
      setUnattendedUpdate(store, true, T0);
      await due({ store, now: () => clock });
      await expect.poll(() => pluginUpdateView(deps()).run?.state).toBe("updated");
      expect(pluginUpdateView(deps()).run?.by).toBe("unattended");
    } finally {
      unregister();
    }
  });
});

// Types only: an unattended start is a PluginUpdateDeps plus the pause read.
export type _Check = UnattendedDeps extends PluginUpdateDeps ? true : never;
