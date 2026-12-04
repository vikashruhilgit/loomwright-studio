// hk-1: archive and restore for crew members and playbooks, and the usage
// state. Each refusal and each filter here is a pin: removing the archived
// refusal on `on` / enable, or the archived filter on a list, fails a test.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { agentFilePaths, agentsContribution, createAgent, getAgent, isRoutable, listAgents } from "../src/agents/index.js";
import { API_TOKEN_KEYCHAIN_SERVICE, startApiServer } from "../src/api/index.js";
import type { ApiServer } from "../src/api/index.js";
import { runCli } from "../src/cli/index.js";
import { consoleContribution } from "../src/console/index.js";
import { DEFAULT_USAGE_WINDOW_DAYS, USAGE_WINDOW_FILE, readUsageWindow, usageOf, usageText } from "../src/console/usage-state.js";
import { PHASE1_RESERVED, mergeContributions } from "../src/features/index.js";
import { enableApproved } from "../src/playbooks/enable.js";
import { createPlaybook, getPlaybook, listPlaybookVersions, listPlaybooks, playbooksContribution, refuseIfOwnerTurnedOff } from "../src/playbooks/index.js";
import { enablePlaybook } from "../src/playbooks/store.js";
import { events, loopEnv } from "./loop-helpers.js";
import type { LoopEnv } from "./loop-helpers.js";
import { stubProvider, unexpectedAbandon } from "./session-fakes.js";

const T0 = "2026-12-04T10:00:00.000Z";
const TOKEN = "0123456789abcdef".repeat(4);
const DAY_MS = 86_400_000;

let env: LoopEnv;
let root: string;
let server: ApiServer;

beforeEach(async () => {
  env = loopEnv(T0);
  root = dirname(env.dataDir);
  server = await startApiServer(
    {
      store: env.store,
      sessions: { stopAll: async () => [], abandonSession: unexpectedAbandon },
      loop: { start: () => {}, stop: async () => {} },
      authProviders: [stubProvider()],
      token: TOKEN,
      routes: mergeContributions([agentsContribution, playbooksContribution, consoleContribution], PHASE1_RESERVED).routes,
    },
    { now: env.now },
  );
  writeFileSync(join(env.dataDir, "api.json"), JSON.stringify({ port: server.port, host: "127.0.0.1", pid: process.pid, started_at: T0 }));
});

afterEach(async () => {
  await server.close();
  env.cleanup();
});

async function studio(...argv: string[]): Promise<{ code: number; stdout: string; stderr: string }> {
  const out: string[] = [];
  const err: string[] = [];
  const code = await runCli(argv, {
    dataDir: env.dataDir,
    keychain: { read: (s) => (s === API_TOKEN_KEYCHAIN_SERVICE ? TOKEN : undefined) },
    isPidAlive: () => true,
    stdout: { write: (c: string) => out.push(c) },
    stderr: { write: (c: string) => err.push(c) },
  });
  return { code, stdout: out.join(""), stderr: err.join("") };
}

async function api(method: string, path: string, body?: unknown): Promise<{ status: number; body: Record<string, unknown> }> {
  const res = await fetch(`http://127.0.0.1:${server.port}${path}`, {
    method,
    headers: { Authorization: `Bearer ${TOKEN}`, ...(body === undefined ? {} : { "Content-Type": "application/json" }) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  return { status: res.status, body: (await res.json()) as Record<string, unknown> };
}

function member(id: string): void {
  const name = id.charAt(0).toUpperCase() + id.slice(1);
  const r = createAgent(
    env.store,
    env.dataDir,
    {
      id,
      display_name: name,
      avatar: { shape: "crab", hue: "crew-teal" },
      persona: `${name} helps.`,
      duties: ["Help."],
      boundaries: [],
      model: "claude-sonnet-5",
      permission_mode: "default",
      tool_policy: { allowedTools: ["Read"], allowedBashPrefixes: [], never: [] },
      workspaces: [join(root, "work")],
    },
    { by: "owner", homeDir: join(root, "home") },
    env.now(),
  );
  if (!r.ok) throw new Error(r.message);
}

function playbook(agent: string, name: string): number {
  return createPlaybook(env.store, { agent, name, intent: `Do ${name}.`, trigger: { kind: "cron", spec: "0 9 * * *", tz: "UTC" } }, env.now()).playbook.id;
}

/** Test setup only: put a playbook in `enabled` as an owner's approval would. */
function enable(id: number): void {
  env.store.prepare("UPDATE playbooks SET status = 'enabled' WHERE id = ?").run(id);
}

function session(agent: string, status: string, startedAt: string | null = T0): number {
  return Number(env.store.prepare("INSERT INTO sessions (agent, status, started_at) VALUES (?, ?, ?)").run(agent, status, startedAt).lastInsertRowid);
}

function ids(body: Record<string, unknown>, key: "agents" | "playbooks"): unknown[] {
  return (body[key] as { id: unknown }[]).map((e) => e.id);
}

describe("crew archive (hk-1)", () => {
  it("archives a member: off, out of GET /agents and the CLI list, in with ?archived=1, its row and files kept, one agent_archived event", async () => {
    member("ada");
    member("bob");
    const files = agentFilePaths(env.dataDir, "ada");
    const before = files.all.map((p) => (existsSync(p) ? readFileSync(p, "utf8") : null));

    const r = await api("POST", "/agents/ada/archive");
    expect(r.status).toBe(200);
    expect(r.body.changed).toBe(true);
    expect(getAgent(env.store, "ada")).toMatchObject({ status: "off", archived_at: T0 });
    expect(events(env.store, "agent_archived").map((e) => e.payload)).toEqual([{ id: "ada", old_status: "active", by: "owner" }]);
    // Archive is not delete: the row and every file are exactly as they were.
    expect(files.all.map((p) => (existsSync(p) ? readFileSync(p, "utf8") : null))).toEqual(before);

    expect(ids((await api("GET", "/agents")).body, "agents")).toEqual(["wright", "bob"]);
    expect(ids((await api("GET", "/agents?archived=1")).body, "agents")).toEqual(["wright", "ada", "bob"]);
    expect((await api("GET", "/agents/ada")).status).toBe(200);
    expect((await studio("agents", "list")).stdout).not.toContain("ada");
    const all = await studio("agents", "list", "--archived");
    expect(all.stdout).toContain('ada "Ada" crab crew-teal: off; archived, never used;');

    // Wright's own views leave it out too.
    expect(listAgents(env.store, { archived: "exclude" }).map((a) => a.id)).toEqual(["bob"]);
    expect(listAgents(env.store).map((a) => a.id)).toEqual(["ada", "bob"]);

    // A repeat changes nothing.
    expect((await api("POST", "/agents/ada/archive")).body.changed).toBe(false);
    expect(events(env.store, "agent_archived")).toHaveLength(1);
  });

  it("an archived member never runs: on is refused archived, it is not routable; restore brings it back off and on then works", async () => {
    member("ada");
    expect((await api("POST", "/agents/ada/archive")).status).toBe(200);
    const on = await api("POST", "/agents/ada/on");
    expect(on).toEqual({ status: 409, body: { error: "archived", message: "ada is archived: restore it first (studio agents restore ada); it comes back off" } });
    expect(getAgent(env.store, "ada")?.status).toBe("off");
    // A row edited by hand to active stays unroutable while archived.
    env.store.prepare("UPDATE agents SET status = 'active' WHERE id = 'ada'").run();
    expect(isRoutable(env.store, "ada")).toBe(false);
    env.store.prepare("UPDATE agents SET status = 'off' WHERE id = 'ada'").run();

    const restored = await studio("agents", "restore", "ada");
    expect(restored).toEqual({ code: 0, stdout: "studio: agent ada restored (still off: studio agents on turns it on)\n", stderr: "" });
    expect(getAgent(env.store, "ada")).toMatchObject({ status: "off", archived_at: null });
    expect(events(env.store, "agent_restored").map((e) => e.payload)).toEqual([{ id: "ada", archived_at: T0, by: "owner" }]);
    expect((await api("POST", "/agents/ada/on")).status).toBe(200);
    expect(isRoutable(env.store, "ada")).toBe(true);
  });

  it("refuses Wright, a member an enabled playbook uses (naming it) and one with a live session (naming it), writing nothing", async () => {
    expect((await api("POST", "/agents/wright/archive")).body.error).toBe("reserved");

    member("ada");
    const p = playbook("ada", "Triage tickets");
    enable(p);
    const used = await api("POST", "/agents/ada/archive");
    expect(used.status).toBe(409);
    expect(used.body).toMatchObject({ error: "in_use_by_playbook", playbooks: [p] });
    expect(used.body.message).toBe(`ada is used by enabled playbook #${p} triage-tickets: turn it off or archive it first`);
    expect(getAgent(env.store, "ada")).toMatchObject({ status: "active", archived_at: null });

    env.store.prepare("UPDATE playbooks SET status = 'disabled' WHERE id = ?").run(p);
    const s = session("ada", "running");
    const live = await studio("agents", "archive", "ada");
    expect(live.code).toBe(1);
    expect(live.stderr).toBe(`studio: agent ada not archived: live_session: ada has a live session (session ${s}): stop it or let it end first\n`);
    expect(getAgent(env.store, "ada")).toMatchObject({ status: "active", archived_at: null });
    expect(events(env.store, "agent_archived")).toEqual([]);

    env.store.prepare("UPDATE sessions SET status = 'completed' WHERE id = ?").run(s);
    expect(await studio("agents", "archive", "ada")).toEqual({ code: 0, stdout: "studio: agent ada archived (turned off; its history is kept)\n", stderr: "" });
  });
});

describe("playbook archive (hk-1)", () => {
  it("archives a playbook: the owner's off, out of every default list (all=1 too), in with archived=1; versions kept; one playbook_archived", async () => {
    const a = playbook("wright", "Daily summary");
    const b = playbook("wright", "Weekly digest");
    enable(a);
    const versions = listPlaybookVersions(env.store, a);

    const r = await api("POST", `/playbooks/${a}/archive`);
    expect(r.status).toBe(200);
    expect(getPlaybook(env.store, a)).toMatchObject({ status: "disabled", archived_at: T0 });
    expect(events(env.store, "playbook_disabled").map((e) => e.payload)).toEqual([{ playbook_id: a, by: "owner" }]);
    expect(events(env.store, "playbook_archived").map((e) => e.payload)).toEqual([{ playbook_id: a, old_status: "enabled", by: "owner" }]);
    expect(listPlaybookVersions(env.store, a)).toEqual(versions);

    expect(ids((await api("GET", "/playbooks")).body, "playbooks")).toEqual([b]);
    expect(ids((await api("GET", "/playbooks?all=1")).body, "playbooks")).toEqual([b]);
    expect(ids((await api("GET", "/playbooks?all=1&archived=1")).body, "playbooks")).toEqual([a, b]);
    expect(listPlaybooks(env.store, { all: true }).map((p) => p.id)).toEqual([b]);
    const shown = await api("GET", `/playbooks/${a}`);
    expect(shown.status).toBe(200);
    expect(shown.body.usage).toEqual({ state: "archived", last_used_at: null });
    expect((await studio("playbooks", "list", "--all")).stdout).not.toContain("daily-summary");
    expect((await studio("playbooks", "list", "--all", "--archived")).stdout).toContain(`#${a} daily-summary "Daily summary": disabled, version 1, agent wright; archived, never used;`);
  });

  it("an archived playbook is never enabled: the held enable and the store's enable refuse archived; agent paths refuse it; restore leaves it off", async () => {
    const a = playbook("wright", "Daily summary");
    expect((await api("POST", `/playbooks/${a}/archive`)).status).toBe(200);
    const version = getPlaybook(env.store, a)?.version as number;
    expect(() => enableApproved(env.store, { playbookId: a, agent: "wright", approval: { id: 1, requestedEventId: 1_000_000, subjectVersion: version }, sessionId: null, now: env.now() })).toThrow(
      expect.objectContaining({ reason: "archived" }),
    );
    expect(() => enablePlaybook(env.store, { id: a, version, sessionId: null, approvalId: 1 }, env.now())).toThrow(expect.objectContaining({ code: "archived" }));
    expect(() => refuseIfOwnerTurnedOff(env.store, a)).toThrow(expect.objectContaining({ code: "archived" }));
    expect(getPlaybook(env.store, a)?.status).toBe("disabled");
    expect((await api("POST", `/playbooks/${a}/run`)).body.error).toBe("not_enabled");

    const restored = await studio("playbooks", "restore", String(a));
    expect(restored.stdout).toBe(`studio: playbook ${a} restored (still off: only your enable approval turns it on)\n`);
    expect(getPlaybook(env.store, a)).toMatchObject({ status: "disabled", archived_at: null });
    expect(events(env.store, "playbook_restored").map((e) => e.payload)).toEqual([{ playbook_id: a, archived_at: T0, by: "owner" }]);
    // Restored, the store's enable works again (the owner's approval path).
    expect(enablePlaybook(env.store, { id: a, version, sessionId: null, approvalId: 1 }, env.now()).playbook.status).toBe("enabled");
  });

  it("refuses a playbook with a live run, naming it, and writes nothing", async () => {
    const a = playbook("wright", "Daily summary");
    enable(a);
    const run = Number(env.store.prepare("INSERT INTO playbook_runs (playbook, version, kind, status, started_at) VALUES (?, 1, 'fire', 'running', ?)").run(a, T0).lastInsertRowid);
    const r = await studio("playbooks", "archive", String(a));
    expect(r.code).toBe(1);
    expect(r.stderr).toBe(`studio: playbook ${a} not changed: playbook ${a} has a live run (run ${run}): stop it or let it end first\n`);
    expect(getPlaybook(env.store, a)).toMatchObject({ status: "enabled", archived_at: null });
    expect(events(env.store, "playbook_archived")).toEqual([]);
  });
});

describe("the usage state (hk-1)", () => {
  it("usageOf: archived, unused, then on/off against the window", () => {
    const now = new Date(T0);
    const recent = new Date(now.getTime() - 3 * DAY_MS).toISOString();
    const old = new Date(now.getTime() - 30 * DAY_MS).toISOString();
    const w = { days: 14 };
    expect(usageOf({ on: true, archived: true, lastUsedAt: recent }, w, now)).toEqual({ state: "archived", last_used_at: recent });
    expect(usageOf({ on: true, archived: false, lastUsedAt: null }, w, now)).toEqual({ state: "unused", last_used_at: null });
    expect(usageOf({ on: false, archived: false, lastUsedAt: null }, w, now).state).toBe("unused");
    expect(usageOf({ on: true, archived: false, lastUsedAt: recent }, w, now).state).toBe("in_use");
    expect(usageOf({ on: true, archived: false, lastUsedAt: old }, w, now).state).toBe("idle");
    expect(usageOf({ on: false, archived: false, lastUsedAt: recent }, w, now).state).toBe("off");
    expect(usageOf({ on: false, archived: false, lastUsedAt: old }, w, now).state).toBe("stale");
    // The window is the owner's: 60 days makes the old use recent.
    expect(usageOf({ on: true, archived: false, lastUsedAt: old }, { days: 60 }, now).state).toBe("in_use");
    expect(usageText({ state: "in_use", last_used_at: recent })).toBe(`in use, last used ${recent}`);
    expect(usageText({ state: "x\u001b[31m", last_used_at: "\u001b[2J" })).toBe("?, last used ?");
  });

  it("GET /agents and GET /playbooks carry each one's state and last use; a skipped fire is no use", async () => {
    member("ada");
    member("bob");
    const used = new Date(new Date(T0).getTime() - 2 * DAY_MS).toISOString();
    session("ada", "completed", used);
    const p = playbook("wright", "Daily summary");
    enable(p);
    env.store.prepare("INSERT INTO playbook_runs (playbook, version, kind, status, started_at, ended_at) VALUES (?, 1, 'fire', 'skipped_duplicate', ?, ?)").run(p, used, used);
    const agents = (await api("GET", "/agents")).body;
    expect(agents.usage_window).toEqual({ days: DEFAULT_USAGE_WINDOW_DAYS, set_by: "default" });
    const usage = Object.fromEntries((agents.agents as { id: string; usage: unknown }[]).map((a) => [a.id, a.usage]));
    expect(usage).toEqual({ wright: { state: "unused", last_used_at: null }, ada: { state: "in_use", last_used_at: used }, bob: { state: "unused", last_used_at: null } });
    const playbooks = (await api("GET", "/playbooks")).body.playbooks as { usage: unknown }[];
    expect(playbooks[0]?.usage).toEqual({ state: "unused", last_used_at: null });
    env.store.prepare("INSERT INTO playbook_runs (playbook, version, kind, status, started_at, ended_at) VALUES (?, 1, 'fire', 'done', ?, ?)").run(p, used, used);
    expect(((await api("GET", "/playbooks")).body.playbooks as { usage: unknown }[])[0]?.usage).toEqual({ state: "in_use", last_used_at: used });
  });

  it("the window is the owner's setting: PUT /usage-window writes config/usage.json, studio usage-window shows it; a bad file falls back to the labelled default", async () => {
    expect(await studio("usage-window")).toEqual({
      code: 0,
      stdout: "usage window: 14 days (the proposed default; studio usage-window set <days> sets yours). In use / idle / off / stale read against it; it changes only what is shown, never what runs\n",
      stderr: "",
    });
    expect((await studio("usage-window", "set", "30")).stdout).toContain("usage window: 30 days (set by you)");
    expect(JSON.parse(readFileSync(join(env.dataDir, USAGE_WINDOW_FILE), "utf8"))).toEqual({ days: 30 });
    expect(events(env.store, "usage_window_set").map((e) => e.payload)).toEqual([{ old: null, new: 30 }]);
    expect((await api("PUT", "/usage-window", { days: 0 })).status).toBe(400);
    expect((await api("PUT", "/usage-window", { days: 7, extra: 1 })).status).toBe(400);
    expect((await studio("usage-window", "set", "x")).code).toBe(2);
    writeFileSync(join(env.dataDir, USAGE_WINDOW_FILE), "{not json");
    expect(readUsageWindow(env.dataDir)).toEqual({ days: DEFAULT_USAGE_WINDOW_DAYS, set_by: "default", file_error: "not JSON" });
  });
});
