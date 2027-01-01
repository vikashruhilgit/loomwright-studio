// The console's away part (D51): an owner-set, off-by-default setting under
// which the kernel posts one ask after `after_days` days without an owner act,
// then engages the existing pause (`by: "away"`) `wait_hours` hours later; only
// the owner's unpause or resume releases it. "Seen" is strict (the owner's
// amendment): only an owner act the kernel can attribute marks
// `config/away-seen.json`, and a request carrying the session marker never
// does. Over a temp data dir, the real API server with the shipped routes, the
// real `studio` CLI over real fetch, and a fake clock that the due work reads:
// never the real SDK, a model, the Keychain or a notifier.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { startApiServer } from "../src/api/server.js";
import type { ApiServer } from "../src/api/server.js";
import { requestApproval } from "../src/approvals/store.js";
import { defaultWrightSettingsJson, wrightSettingsPath } from "../src/brain/index.js";
import { runCli } from "../src/cli/index.js";
import {
  AWAY_ASK_POSTED,
  AWAY_DUE_WORK,
  AWAY_SEEN_FILE,
  AWAY_SETTING_CHANGED,
  AWAY_SETTING_FILE,
  SESSION_MARKER_HEADER,
  awayDueWork,
  awayPart,
  countsAsOwnerSeen,
  markOwnerSeen,
  readAwaySetting,
  readOwnerSeen,
  sessionMarkerHeaders,
} from "../src/console/away.js";
import { consoleContribution } from "../src/console/index.js";
import { PAUSE_ENGAGED, pauseOrigin, pauseState } from "../src/console/pause.js";
import { PHASE1_RESERVED, SHIPPED_CONTRIBUTIONS, mergeContributions } from "../src/features/index.js";
import { formatStatus } from "../src/cli/index.js";
import type { StatusBody } from "../src/api/server.js";
import { DEEP_LINK_PREFIX } from "../src/notifications/record.js";
import { SessionManager } from "../src/sessions/index.js";
import type { ResumeSessionParams } from "../src/sessions/index.js";
import { STUDIO_SESSION_ENV, isKernelSessionEnvVar } from "../src/sessions/kernel-env.js";
import { PROTECTED_DATA_DIRS, classifyToolCall, decideToolUse } from "../src/sessions/policy.js";
import type { ToolPolicy } from "../src/sessions/types.js";
import { Store } from "../src/store/index.js";
import { fakeSessions, makePluginDir, startParams, stubProvider } from "./session-fakes.js";

const TOKEN = "a".repeat(64);
const T0 = "2026-12-01T09:00:00.000Z";
const DAY = 86_400_000;
const HOUR = 3_600_000;

let tmp: string;
let dataDir: string;
let clock: Date;
const stores: Store[] = [];
const apis: ApiServer[] = [];

beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), "studio-away-"));
  dataDir = join(tmp, "data");
  clock = new Date(T0);
});

afterEach(async () => {
  for (const a of apis.splice(0)) await a.close();
  for (const s of stores.splice(0)) s.close();
  rmSync(tmp, { recursive: true, force: true });
});

const at = (ms: number): Date => new Date(Date.parse(T0) + ms);

function openStore(): Store {
  const store = new Store({ dataDir });
  stores.push(store);
  return store;
}

async function startApi(store: Store): Promise<ApiServer> {
  const api = await startApiServer(
    {
      store,
      sessions: { stopAll: async () => [], abandonSession: () => "abandoned" },
      loop: { start: () => {}, stop: async () => {} },
      authProviders: [],
      token: TOKEN,
      routes: mergeContributions(SHIPPED_CONTRIBUTIONS, PHASE1_RESERVED).routes,
    },
    { now: () => clock },
  );
  apis.push(api);
  return api;
}

/** Wright's settings with `model` set, so `POST /ask` queues (202) instead of refusing `model_unset`. */
function setModel(): void {
  const file = wrightSettingsPath(dataDir);
  mkdirSync(join(file, ".."), { recursive: true });
  const settings = JSON.parse(defaultWrightSettingsJson()) as Record<string, unknown>;
  writeFileSync(file, `${JSON.stringify({ ...settings, model: "claude-haiku-4-5" }, null, 2)}\n`);
}

async function setup() {
  const store = openStore();
  setModel();
  const api = await startApi(store);
  return { store, api, ...client(api) };
}

function client(api: ApiServer) {
  const call = (method: string, path: string, o: { body?: unknown; headers?: Record<string, string> } = {}): Promise<Response> =>
    fetch(`http://127.0.0.1:${api.port}${path}`, {
      method,
      headers: { Authorization: `Bearer ${TOKEN}`, ...(o.body === undefined ? {} : { "Content-Type": "application/json" }), ...o.headers },
      ...(o.body === undefined ? {} : { body: JSON.stringify(o.body) }),
    });
  return { call };
}

/** One due-work tick at the fake clock. */
function tick(store: Store): void {
  awayDueWork({ store, now: () => clock });
}

function kinds(store: Store): string[] {
  return store.prepare<[], string>("SELECT kind FROM events ORDER BY id").pluck().all();
}

function eventsOf(store: Store, kind: string): { id: number; at: string; payload: Record<string, unknown> }[] {
  return store
    .prepare<[string], { id: number; at: string; payload_json: string }>("SELECT id, at, payload_json FROM events WHERE kind = ? ORDER BY id")
    .all(kind)
    .map((r) => ({ id: r.id, at: r.at, payload: JSON.parse(r.payload_json) as Record<string, unknown> }));
}

function notifications(store: Store): { id: number; source: string; title: string; body: string; deep_link: string }[] {
  return store.prepare<[], { id: number; source: string; title: string; body: string; deep_link: string }>("SELECT id, source, title, body, deep_link FROM notifications ORDER BY id").all();
}

const seenFile = (): string => join(dataDir, AWAY_SEEN_FILE);
const settingFile = (): string => join(dataDir, AWAY_SETTING_FILE);

/** Turn the setting on as the owner would (the app's `PUT /away`) at the current clock. */
async function turnOn(call: ReturnType<typeof client>["call"], after_days = 2, wait_hours = 6): Promise<void> {
  const res = await call("PUT", "/away", { body: { after_days, wait_hours } });
  expect(res.status).toBe(200);
}

/** The `studio` CLI over real fetch against `api`, with `env` as its environment. */
async function cli(api: ApiServer, argv: string[], env: Record<string, string | undefined> = {}): Promise<{ code: number; out: string; err: string }> {
  writeFileSync(join(dataDir, "api.json"), JSON.stringify({ port: api.port, pid: process.pid }));
  let out = "";
  let err = "";
  const code = await runCli(argv, {
    dataDir,
    keychain: { read: () => TOKEN },
    isPidAlive: () => true,
    env,
    stdout: { write: (c: string) => (out += c) },
    stderr: { write: (c: string) => (err += c) },
  });
  return { code, out, err };
}

describe("AC1: off by default", () => {
  it("a fresh data dir and an upgraded one with no config/away.json: ticks past any threshold write nothing at all", async () => {
    for (const upgraded of [false, true]) {
      rmSync(dataDir, { recursive: true, force: true });
      if (upgraded) {
        mkdirSync(join(dataDir, "config"), { recursive: true });
        writeFileSync(join(dataDir, "config", "auth.json"), '{"provider":"api-key"}\n');
      }
      const store = openStore();
      const before = kinds(store);
      for (const ms of [0, 30 * DAY, 400 * DAY, 4000 * DAY]) {
        clock = at(ms);
        tick(store);
      }
      expect(kinds(store), String(upgraded)).toEqual(before);
      expect(eventsOf(store, AWAY_ASK_POSTED)).toEqual([]);
      expect(eventsOf(store, PAUSE_ENGAGED)).toEqual([]);
      expect(notifications(store)).toEqual([]);
      // Nothing written to disk either: the off path returns before the seen marker.
      expect(existsSync(seenFile())).toBe(false);
      expect(readAwaySetting(dataDir)).toBeUndefined();
      store.close();
      stores.splice(stores.indexOf(store), 1);
    }
  });

  it("an owner POST while off writes no seen marker; GET /away and /status say off", async () => {
    const { call } = await setup();
    expect((await call("POST", "/pause")).status).toBe(200);
    expect(existsSync(seenFile())).toBe(false);
    expect(await (await call("GET", "/away")).json()).toEqual({ away: null });
    const status = (await (await call("GET", "/status")).json()) as Record<string, unknown>;
    expect("away" in status).toBe(false);
    expect(status.pause_origin).toBe("owner");
  });
});

describe("AC2: the owner sets and clears the setting", () => {
  it("PUT /away writes config/away.json, survives a restart, and shows in GET /away and GET /status; POST /away/off clears it", async () => {
    const first = await setup();
    await turnOn(first.call, 3, 5);
    expect(JSON.parse(readFileSync(settingFile(), "utf8"))).toEqual({ after_days: 3, wait_hours: 5 });
    expect(readOwnerSeen(dataDir)).toBe(T0);
    expect(eventsOf(first.store, AWAY_SETTING_CHANGED).map((e) => e.payload)).toEqual([{ after_days: 3, wait_hours: 5 }]);
    // A restart: a new store and server over the same data dir.
    for (const a of apis.splice(0)) await a.close();
    for (const s of stores.splice(0)) s.close();
    const second = await setup();
    const expected = { after_days: 3, wait_hours: 5, seen_at: T0, pending_ask: null };
    expect(await (await second.call("GET", "/away")).json()).toEqual({ away: expected });
    expect(((await (await second.call("GET", "/status")).json()) as { away?: unknown }).away).toEqual(expected);
    // Off: both files go, the change is recorded once, and /status drops the field.
    expect(await (await second.call("POST", "/away/off")).json()).toEqual({ away: null });
    expect(existsSync(settingFile())).toBe(false);
    expect(existsSync(seenFile())).toBe(false);
    expect(((await (await second.call("GET", "/status")).json()) as { away?: unknown }).away).toBeUndefined();
    expect((await second.call("POST", "/away/off")).status).toBe(200);
    expect(eventsOf(second.store, AWAY_SETTING_CHANGED).map((e) => e.payload)).toEqual([
      { after_days: 3, wait_hours: 5 },
      { after_days: null, wait_hours: null },
    ]);
  });

  it("0, a negative, a non-integer, a string, a missing field or an extra key is 400 invalid_input with a reason, and nothing is stored", async () => {
    const { call, store } = await setup();
    for (const body of [
      { after_days: 0, wait_hours: 1 },
      { after_days: 1, wait_hours: 0 },
      { after_days: -1, wait_hours: 1 },
      { after_days: 1.5, wait_hours: 1 },
      { after_days: 1, wait_hours: 2.25 },
      { after_days: "2", wait_hours: 1 },
      { after_days: 1 },
      { after_days: 1, wait_hours: 1, extra: true },
      [1, 1],
      null,
    ]) {
      const res = await call("PUT", "/away", { body });
      expect(res.status, JSON.stringify(body)).toBe(400);
      const answer = (await res.json()) as { error: string; message: string };
      expect(answer.error).toBe("invalid_input");
      expect(answer.message.length).toBeGreaterThan(0);
      expect(existsSync(settingFile()), JSON.stringify(body)).toBe(false);
      expect(existsSync(seenFile()), JSON.stringify(body)).toBe(false);
    }
    expect(eventsOf(store, AWAY_SETTING_CHANGED)).toEqual([]);
  });

  it("studio away set <days> <hours>, bare studio away and studio away off go through the same owner routes", async () => {
    const { api } = await setup();
    const set = await cli(api, ["away", "set", "4", "8"]);
    expect(set).toEqual({ code: 0, out: `away: on, asks after 4 days unseen and pauses 8 hours after the ask; last seen ${T0}\n`, err: "" });
    expect(readAwaySetting(dataDir)).toEqual({ after_days: 4, wait_hours: 8 });
    expect((await cli(api, ["away"])).out).toBe(`away: on, asks after 4 days unseen and pauses 8 hours after the ask; last seen ${T0}\n`);
    const zero = await cli(api, ["away", "set", "0", "8"]);
    expect(zero.code).toBe(1);
    expect(zero.err).toBe("studio: kernel API answered 400 to PUT /away: invalid_input (days and hours are whole numbers, at least 1)\n");
    expect(readAwaySetting(dataDir)).toEqual({ after_days: 4, wait_hours: 8 });
    expect(await cli(api, ["away", "set", "1.5", "8"])).toEqual({ code: 2, out: "", err: "usage: studio away [set <days> <hours> | off | keep]\n" });
    expect(await cli(api, ["away", "off"])).toEqual({ code: 0, out: "away: off (scheduled work never pauses because you are away)\n", err: "" });
    expect(readAwaySetting(dataDir)).toBeUndefined();
    const keepOff = await cli(api, ["away", "keep"]);
    expect(keepOff.code).toBe(1);
    expect(keepOff.err).toContain("409 to POST /away/keep: away_off");
  });
});

describe("AC3: no agent session reads or changes the setting", () => {
  const rail = { dataDir: "/data", homeDir: "/home/o", cwd: "/work" };
  const studio: ToolPolicy = { allowedTools: ["Write", "Edit", "Read"], allowedBashPrefixes: ["studio", "/opt/bin/studio", "cat", "rm", "echo"] };

  it("the away part has no tools, and the merged catalogue has no away tool", () => {
    expect(awayPart.tools).toEqual([]);
    expect(consoleContribution.tools).toBeUndefined();
    const merged = mergeContributions(SHIPPED_CONTRIBUTIONS, PHASE1_RESERVED);
    expect(merged.tools.filter((t) => /away/i.test(t.name) || /away setting/i.test(t.description))).toEqual([]);
  });

  it("every studio away form, bare or by path, is allowed by a studio prefix and denied away_setting_blocked by the rail", () => {
    expect(decideToolUse(studio, "Bash", { command: "studio away set 1 1" })).toEqual({ decision: "allow", reason: "bash_prefix_allowed" });
    for (const command of [
      "studio away",
      "studio away set 1 1",
      "studio away off",
      "studio away keep",
      "/opt/bin/studio away keep",
      "./studio away",
      "studio {away,x} keep",
      "studio 'away' off",
      'studio "away"',
      "stu''dio away keep",
      "studio aw?y set 9 9",
      "STUDIO Away keep",
      "studio '' away keep",
    ]) {
      expect(classifyToolCall("Bash", { command }, rail), command).toEqual({ kind: "deny", reason: "away_setting_blocked" });
    }
    for (const command of ["studio status", "studio approvals", "studio pause", "echo studio away", "studios away", "{studio,x} away", "studio ask away"]) {
      expect(classifyToolCall("Bash", { command }, rail), command).toEqual({ kind: "ordinary" });
    }
  });

  it("studio unpause and studio resume, bare or by path, are allowed by a studio prefix and denied pause_release_blocked by the rail; studio pause is not", () => {
    expect(decideToolUse(studio, "Bash", { command: "studio unpause" })).toEqual({ decision: "allow", reason: "bash_prefix_allowed" });
    for (const command of [
      "studio unpause",
      "studio resume",
      "/usr/local/bin/studio unpause",
      "/opt/bin/studio resume",
      "./studio resume",
      "studio {unpause,x}",
      "studio {resume,x}",
      "studio 'unpause'",
      'studio "resume"',
      "stu''dio unpause",
      "studio unp?use",
      "studio res*",
      "STUDIO Resume",
      "studio '' unpause",
    ]) {
      expect(classifyToolCall("Bash", { command }, rail), command).toEqual({ kind: "deny", reason: "pause_release_blocked" });
    }
    for (const command of ["studio pause", "studio status", "studio approvals", "echo studio unpause", "studios resume", "{studio,x} unpause", "studio ask resume"]) {
      expect(classifyToolCall("Bash", { command }, rail), command).toEqual({ kind: "ordinary" });
    }
  });

  it("a Bash command or file tool naming config/away*.json is denied protected_kernel_path", () => {
    expect(PROTECTED_DATA_DIRS).toEqual(["config", "app", "after-failed-update"]);
    for (const command of ["cat /data/config/away.json", "cat /data/config/away-seen.json", "rm /data/config/away*.json", "echo {} > /data/config/away.json", "studio away set 1 1 /data/config/away.json"]) {
      // The path deny comes first, so even a studio away naming the file reads as the protected path.
      expect(classifyToolCall("Bash", { command }, rail), command).toEqual({ kind: "deny", reason: "protected_kernel_path" });
    }
    for (const [tool, input] of [
      ["Write", { file_path: "/data/config/away.json", content: "{}" }],
      ["Edit", { file_path: "/data/config/away-seen.json", old_string: "a", new_string: "b" }],
    ] as const) {
      expect(classifyToolCall(tool, input, rail), tool).toEqual({ kind: "deny", reason: "protected_kernel_path" });
    }
  });

  it("add-only: the existing rail decisions are unchanged, and no grant is widened", () => {
    const cases: readonly [string, unknown][] = [
      ["studio approve 1 once", { kind: "deny", reason: "approval_decision_blocked" }],
      ["studio deny 2", { kind: "deny", reason: "approval_decision_blocked" }],
      ["gh pr merge 3", { kind: "deny", reason: "merge_blocked" }],
      ["cat /data/studio.db", { kind: "deny", reason: "protected_kernel_path" }],
      ["studio approvals revoke 3", { kind: "ordinary" }],
      ["studio status", { kind: "ordinary" }],
      ["studio pause", { kind: "ordinary" }],
      ["studio unpause", { kind: "deny", reason: "pause_release_blocked" }],
      ["studio resume", { kind: "deny", reason: "pause_release_blocked" }],
      ["ls /work", { kind: "ordinary" }],
    ];
    for (const [command, expected] of cases) expect(classifyToolCall("Bash", { command }, rail), command).toEqual(expected);
    expect(classifyToolCall("Bash", { command: "git push origin main" }, rail)).toMatchObject({ kind: "outward", action: "git push" });
    // The rail never allows: without a studio prefix the policy still refuses the command before the rail is asked.
    const none: ToolPolicy = { allowedTools: [], allowedBashPrefixes: ["ls"] };
    expect(decideToolUse(none, "Bash", { command: "studio away set 1 1" })).toEqual({ decision: "deny", reason: "bash_prefix_not_allowed" });
  });

  it("D52 AC10: every studio memory form, bare or by path, is allowed by a studio prefix and denied memory_delete_blocked by the rail", () => {
    expect(decideToolUse(studio, "Bash", { command: "studio memory delete wright/skills/x.md" })).toEqual({ decision: "allow", reason: "bash_prefix_allowed" });
    for (const command of [
      "studio memory",
      "studio memory delete wright/skills/x.md",
      "studio memory list",
      "/usr/local/bin/studio memory",
      "/opt/bin/studio memory delete mason/skills/a.md",
      "./studio memory",
      "studio {memory,x} delete wright/skills/x.md",
      "studio 'memory' delete x",
      'studio "memory"',
      "stu''dio memory",
      "studio mem?ry delete x",
      "studio mem*",
      "STUDIO Memory delete x",
      "studio '' memory delete x",
    ]) {
      expect(classifyToolCall("Bash", { command }, rail), command).toEqual({ kind: "deny", reason: "memory_delete_blocked" });
    }
    for (const command of ["echo studio memory", "studios memory", "{studio,x} memory", "studio ask memory", "studio messages"]) {
      expect(classifyToolCall("Bash", { command }, rail), command).toEqual({ kind: "ordinary" });
    }
  });

  it("D52 AC10 add-only: the existing studio rail decisions are unchanged by the memory deny", () => {
    const cases: readonly [string, unknown][] = [
      ["studio approve 1 once", { kind: "deny", reason: "approval_decision_blocked" }],
      ["studio deny 2", { kind: "deny", reason: "approval_decision_blocked" }],
      ["/usr/local/bin/studio approve 3 once", { kind: "deny", reason: "approval_decision_blocked" }],
      ["studio away", { kind: "deny", reason: "away_setting_blocked" }],
      ["studio away set 1 1", { kind: "deny", reason: "away_setting_blocked" }],
      ["studio unpause", { kind: "deny", reason: "pause_release_blocked" }],
      ["studio resume", { kind: "deny", reason: "pause_release_blocked" }],
      ["studio status", { kind: "ordinary" }],
      ["studio pause", { kind: "ordinary" }],
      ["studio approvals", { kind: "ordinary" }],
      ["studio approvals revoke 3", { kind: "ordinary" }],
      ["studio messages", { kind: "ordinary" }],
      ["studio ask hello", { kind: "ordinary" }],
    ];
    for (const [command, expected] of cases) expect(classifyToolCall("Bash", { command }, rail), command).toEqual(expected);
    // The rail never allows: without a studio prefix the policy still refuses the command before the rail is asked.
    const none: ToolPolicy = { allowedTools: [], allowedBashPrefixes: ["ls"] };
    expect(decideToolUse(none, "Bash", { command: "studio memory delete wright/skills/x.md" })).toEqual({ decision: "deny", reason: "bash_prefix_not_allowed" });
  });

  it("only the API server's seen hook, the away part's own routes and the messaging gateway (D77: the pinned owner's verified message, or Remote mode on) call markOwnerSeen: no tool, handler or session path does", () => {
    const root = new URL("../src/", import.meta.url).pathname;
    const callers: string[] = [];
    const walk = (dir: string): void => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const path = join(dir, entry.name);
        if (entry.isDirectory()) walk(path);
        else if (entry.name.endsWith(".ts") && /markOwnerSeen\(/.test(readFileSync(path, "utf8"))) callers.push(path.slice(root.length));
      }
    };
    walk(root);
    expect(callers.sort()).toEqual(["api/server.ts", "console/away.ts", "gateway/gateway.ts"]);
  });
});

describe("the session marker (the owner's amendment: seen is strict)", () => {
  it("every kernel-started session's process gets STUDIO_SESSION_ID = its row id, at a start and a resume, over an inherited value; it is a kernel-owned name", async () => {
    const store = openStore();
    const fakes = fakeSessions();
    const spawned: Record<string, string | undefined>[] = [];
    const fakeSpawn = fakes.deps.spawn as NonNullable<typeof fakes.deps.spawn>;
    const spawn: typeof fakeSpawn = (options, hooks) => {
      spawned.push({ ...options.env });
      return fakeSpawn(options, hooks);
    };
    const inherits = stubProvider({ buildEnv: () => ({ PATH: "/usr/bin", ANTHROPIC_API_KEY: "sk-ant-test", [STUDIO_SESSION_ENV]: "999" }) });
    const manager = new SessionManager(
      { store, authProvider: inherits, loomwrightPath: makePluginDir(tmp), stopGraceMs: 10, baseEnv: { PATH: "/usr/bin" } },
      { ...fakes.deps, spawn },
    );
    const handle = await manager.startSession(startParams(tmp));
    await vi.waitFor(() => expect(manager.getSession(handle.id)?.status).toBe("running"));
    await manager.stopAll({ mode: "shutdown" });
    expect(await handle.done).toBe("interrupted");
    const resume: ResumeSessionParams = { permissionMode: "default", cwd: tmp, policy: { allowedTools: ["Read"], allowedBashPrefixes: [] } };
    await manager.resumeSession(handle.id, resume);
    await manager.stopAll();
    expect(spawned.map((env) => env[STUDIO_SESSION_ENV])).toEqual([String(handle.id), String(handle.id)]);
    // The query options' env (pinned elsewhere by toEqual) is unchanged: the marker is the spawn's.
    expect(fakes.calls.map((c) => c.options.env?.[STUDIO_SESSION_ENV])).toEqual(["999", "999"]);
    expect(isKernelSessionEnvVar(STUDIO_SESSION_ENV)).toBe(true);
  });

  it("the CLI forwards the marker only when the env names one", () => {
    expect(sessionMarkerHeaders({})).toEqual({});
    expect(sessionMarkerHeaders({ [STUDIO_SESSION_ENV]: "" })).toEqual({});
    expect(sessionMarkerHeaders({ [STUDIO_SESSION_ENV]: "12" })).toEqual({ [SESSION_MARKER_HEADER]: "12" });
    expect(sessionMarkerHeaders({ [STUDIO_SESSION_ENV]: "a b\r\nx" })).toEqual({ [SESSION_MARKER_HEADER]: "unreadable" });
  });

  it("(1) a marked POST leaves away-seen.json unchanged on every counting route, POST /pause included, though each answered 2xx", async () => {
    const { call, store } = await setup();
    await turnOn(call);
    const marked = { [SESSION_MARKER_HEADER]: "7" };
    const sessionId = Number(store.prepare("INSERT INTO sessions (agent, status) VALUES ('wright', 'running')").run().lastInsertRowid);
    for (let i = 0; i < 4; i++) requestApproval(store, { agent: "wright", sessionId, action: "git push", payload: { tool: "Bash", command: "git push" }, source: "rail" }, clock);
    const routes: [string, string, unknown?][] = [
      ["POST", "/pause"],
      ["POST", "/unpause"],
      ["POST", "/pause"],
      ["POST", "/resume"],
      ["POST", "/ask", { text: "hello" }],
      ["POST", "/stop-all"],
    ];
    let approval = 1;
    for (const [method, pattern, body] of routes) {
      clock = new Date(clock.getTime() + HOUR);
      for (const headers of [marked, { ...marked, "x-studio-client": "cli" }]) {
        // Each decision gets its own pending approval: a decided one answers 409.
        const path = pattern.includes(":n") ? pattern.replace(":n", String(approval++)) : pattern;
        const res = await call(method, path, { headers, ...(body === undefined ? {} : { body }) });
        expect(res.status, `${method} ${path}`).toBeGreaterThanOrEqual(200);
        expect(res.status, `${method} ${path}`).toBeLessThan(300);
        expect(readOwnerSeen(dataDir), `${method} ${path}`).toBe(T0);
      }
    }
  });

  it("(1a) D65: a marked approve or deny is refused 403 session_refused, so an owner's decision is never a session's", async () => {
    const { call, store } = await setup();
    await turnOn(call);
    const sessionId = Number(store.prepare("INSERT INTO sessions (agent, status) VALUES ('wright', 'running')").run().lastInsertRowid);
    const id = requestApproval(store, { agent: "wright", sessionId, action: "git push", payload: { tool: "Bash", command: "git push" }, source: "rail" }, clock).id;
    const markedHeaders: Record<string, string>[] = [{ [SESSION_MARKER_HEADER]: "7" }, { [SESSION_MARKER_HEADER]: "7", "x-studio-client": "cli" }];
    for (const headers of markedHeaders) {
      for (const [path, body] of [[`/approvals/${id}/approve`, { decision: "once" }], [`/approvals/${id}/deny`, undefined]] as const) {
        const res = await call("POST", path, { headers, ...(body === undefined ? {} : { body }) });
        expect(res.status, path).toBe(403);
        expect(((await res.json()) as { error: string }).error).toBe("session_refused");
      }
    }
    expect(store.prepare("SELECT status FROM approvals WHERE id = ?").pluck().get(id)).toBe("pending");
    expect(readOwnerSeen(dataDir)).toBe(T0);
    // The owner's own CLI decision goes through, and records its channel.
    clock = new Date(clock.getTime() + HOUR);
    expect((await call("POST", `/approvals/${id}/deny`, { headers: { "x-studio-client": "cli" } })).status).toBe(200);
    const decided = JSON.parse(store.prepare("SELECT payload_json FROM events WHERE kind = 'approval_decided'").pluck().get() as string) as { by: string; client: string };
    expect(decided).toMatchObject({ by: "owner", client: "cli" });
  });

  it("(1b) a marked request can't change the setting or answer its ask: 403 session_refused, nothing stored", async () => {
    const { call } = await setup();
    await turnOn(call, 2, 6);
    clock = at(HOUR);
    for (const [method, path, body] of [
      ["PUT", "/away", { after_days: 9, wait_hours: 9 }],
      ["POST", "/away/off"],
      ["POST", "/away/keep"],
    ] as const) {
      const res = await call(method, path, { headers: { [SESSION_MARKER_HEADER]: "7" }, ...(body === undefined ? {} : { body }) });
      expect(res.status, path).toBe(403);
      expect(((await res.json()) as { error: string }).error).toBe("session_refused");
    }
    expect(readAwaySetting(dataDir)).toEqual({ after_days: 2, wait_hours: 6 });
    expect(readOwnerSeen(dataDir)).toBe(T0);
    // A marked read is still answered.
    expect((await call("GET", "/away", { headers: { [SESSION_MARKER_HEADER]: "7" } })).status).toBe(200);
  });

  it("(2) the studio CLI run with the session env set leaves away-seen.json unchanged; the owner's own CLI pause moves it", async () => {
    const { call, api, store } = await setup();
    await turnOn(call);
    clock = at(HOUR);
    const agent = await cli(api, ["pause"], { [STUDIO_SESSION_ENV]: "41" });
    expect(agent.code).toBe(0);
    expect(pauseState(store).paused).toBe(true);
    expect(readOwnerSeen(dataDir)).toBe(T0);
    expect((await cli(api, ["unpause"], { [STUDIO_SESSION_ENV]: "41" })).code).toBe(0);
    expect((await cli(api, ["resume"], { [STUDIO_SESSION_ENV]: "41" })).code).toBe(0);
    expect(readOwnerSeen(dataDir)).toBe(T0);
    // The agent's `studio away …` (had the rail let it through) is refused by the kernel too.
    const set = await cli(api, ["away", "set", "30", "30"], { [STUDIO_SESSION_ENV]: "41" });
    expect(set.code).toBe(1);
    expect(set.err).toContain("403 to PUT /away: session_refused");
    expect(readAwaySetting(dataDir)).toEqual({ after_days: 2, wait_hours: 6 });
    // The owner's terminal (no session env): a pause counts.
    clock = at(2 * HOUR);
    expect((await cli(api, ["pause"])).code).toBe(0);
    expect(readOwnerSeen(dataDir)).toBe(at(2 * HOUR).toISOString());
  });

  it("(3) an app request updates seen_at to its time; a CLI POST outside the listed owner acts does not; GET never does", async () => {
    const { call, api } = await setup();
    await turnOn(call);
    clock = at(HOUR);
    expect((await call("GET", "/status")).status).toBe(200);
    expect((await call("GET", "/away")).status).toBe(200);
    expect(readOwnerSeen(dataDir)).toBe(T0);
    // The owner's CLI on a route that is not one of its listed acts (the kill switch): not counted.
    expect((await cli(api, ["stop", "--all"])).code).toBe(0);
    expect(readOwnerSeen(dataDir)).toBe(T0);
    // The app's request (no client label): counted, whatever the route.
    clock = at(2 * HOUR);
    expect((await call("POST", "/stop-all")).status).toBe(200);
    expect(readOwnerSeen(dataDir)).toBe(at(2 * HOUR).toISOString());
    // A refused request (4xx) is not an act.
    clock = at(3 * HOUR);
    expect((await call("POST", "/approvals/999/deny")).status).toBe(404);
    expect(readOwnerSeen(dataDir)).toBe(at(2 * HOUR).toISOString());
  });

  it("countsAsOwnerSeen: never a session; the app on any route; the CLI only on an approval decision, a chat message, pause, unpause or resume", () => {
    for (const [method, path] of [["POST", "/pause"], ["POST", "/ask"], ["POST", "/approvals/3/approve"], ["PUT", "/away"]]) {
      expect(countsAsOwnerSeen(method as string, path as string, "session")).toBe(false);
      expect(countsAsOwnerSeen(method as string, path as string, "app")).toBe(true);
    }
    for (const path of ["/pause", "/unpause", "/resume", "/ask", "/approvals/3/approve", "/approvals/3/deny"]) expect(countsAsOwnerSeen("POST", path, "cli"), path).toBe(true);
    for (const path of ["/stop-all", "/sessions/1/stop", "/approvals/grants/1/revoke", "/workspaces", "/playbooks/1/run", "/approvals/3/approve/x"]) expect(countsAsOwnerSeen("POST", path, "cli"), path).toBe(false);
  });

  it("the seen hook never changes an answer: a failed write still answers 200", async () => {
    const { call } = await setup();
    await turnOn(call);
    rmSync(seenFile());
    // A directory where the file goes: the atomic rename fails.
    mkdirSync(join(seenFile(), "blocker"), { recursive: true });
    clock = at(HOUR);
    expect(() => markOwnerSeen(dataDir, clock)).toThrow();
    expect((await call("POST", "/pause")).status).toBe(200);
    expect(await (await call("GET", "/status")).json()).toMatchObject({ paused: true, pause_origin: "owner" });
  });
});

describe("AC4-AC7: the ask, the trip and the release", () => {
  it("AC5: exactly one ask per period, through the notifier, naming pause_at and Keep running; ticks during the wait record nothing more", async () => {
    const { call, store } = await setup();
    await turnOn(call, 2, 6);
    clock = at(2 * DAY - 1);
    tick(store);
    expect(eventsOf(store, AWAY_ASK_POSTED)).toEqual([]);
    clock = at(2 * DAY);
    const before = kinds(store).length;
    tick(store);
    const pauseAt = at(2 * DAY + 6 * HOUR).toISOString();
    const asks = eventsOf(store, AWAY_ASK_POSTED);
    expect(asks.map((a) => a.payload)).toEqual([{ seen_at: T0, pause_at: pauseAt }]);
    expect(kinds(store).slice(before)).toEqual(["notification_created", AWAY_ASK_POSTED]);
    const [note] = notifications(store);
    expect(notifications(store)).toHaveLength(1);
    expect(note?.source).toBe("kernel:away");
    expect(note?.deep_link.startsWith(DEEP_LINK_PREFIX)).toBe(true);
    expect(note?.body).toContain(pauseAt);
    expect(note?.body).toContain("Keep running");
    expect(note?.body).toContain("studio away keep");
    expect(`${note?.title} ${note?.body}`).not.toMatch(/claude code/i);
    expect(await (await call("GET", "/away")).json()).toEqual({
      away: { after_days: 2, wait_hours: 6, seen_at: T0, pending_ask: { asked_at: at(2 * DAY).toISOString(), pause_at: pauseAt } },
    });
    for (const ms of [2 * DAY + HOUR, 2 * DAY + 5 * HOUR, 2 * DAY + 6 * HOUR - 1]) {
      clock = at(ms);
      tick(store);
    }
    expect(eventsOf(store, AWAY_ASK_POSTED)).toHaveLength(1);
    expect(notifications(store)).toHaveLength(1);
    expect(pauseState(store).paused).toBe(false);
  });

  it("AC4/AC5: an owner act during the wait (Keep running) moves seen_at: no pause lands and a new period starts", async () => {
    const { call, store } = await setup();
    await turnOn(call, 2, 6);
    clock = at(2 * DAY);
    tick(store);
    clock = at(2 * DAY + 2 * HOUR);
    expect((await call("POST", "/away/keep")).status).toBe(200);
    expect(readOwnerSeen(dataDir)).toBe(at(2 * DAY + 2 * HOUR).toISOString());
    clock = at(2 * DAY + 7 * HOUR);
    tick(store);
    expect(eventsOf(store, PAUSE_ENGAGED)).toEqual([]);
    expect(eventsOf(store, AWAY_ASK_POSTED)).toHaveLength(1);
    // The new period asks again only after its own after_days.
    clock = at(4 * DAY + 2 * HOUR);
    tick(store);
    expect(eventsOf(store, AWAY_ASK_POSTED).map((a) => a.payload.seen_at)).toEqual([T0, at(2 * DAY + 2 * HOUR).toISOString()]);
  });

  it("AC4: a POST /ask chat message and an approval decision from the app each move seen_at to the request's time", async () => {
    const { call, store } = await setup();
    await turnOn(call);
    clock = at(HOUR);
    expect((await call("POST", "/ask", { body: { text: "hi" } })).status).toBeLessThan(300);
    expect(readOwnerSeen(dataDir)).toBe(at(HOUR).toISOString());
    const sessionId = Number(store.prepare("INSERT INTO sessions (agent, status) VALUES ('wright', 'running')").run().lastInsertRowid);
    requestApproval(store, { agent: "wright", sessionId, action: "git push", payload: { tool: "Bash", command: "git push" }, source: "rail" }, clock);
    clock = at(2 * HOUR);
    expect((await call("POST", "/approvals/1/deny")).status).toBe(200);
    expect(readOwnerSeen(dataDir)).toBe(at(2 * HOUR).toISOString());
  });

  it("AC6: with no owner act the tick at pause_at appends the existing pause_engaged {by: away} and nothing else; PauseState stays {paused, since}", async () => {
    const { call, store } = await setup();
    await turnOn(call, 1, 2);
    clock = at(DAY);
    tick(store);
    const [ask] = eventsOf(store, AWAY_ASK_POSTED);
    clock = at(DAY + 2 * HOUR);
    const before = kinds(store).length;
    tick(store);
    expect(kinds(store).slice(before)).toEqual([PAUSE_ENGAGED]);
    const [engaged] = eventsOf(store, PAUSE_ENGAGED);
    expect(engaged?.payload).toEqual({ by: "away", via: "away", seen_at: T0, ask_id: ask?.id });
    expect(pauseState(store)).toEqual({ paused: true, since: at(DAY + 2 * HOUR).toISOString() });
    expect(pauseOrigin(store)).toBe("away");
    const status = (await (await call("GET", "/status")).json()) as Record<string, unknown>;
    expect(status.paused).toBe(true);
    expect(status.pause_origin).toBe("away");
    expect(status.away).toEqual({ after_days: 1, wait_hours: 2, seen_at: T0, pending_ask: null });
    expect(formatStatus(status as unknown as StatusBody)).toContain(
      "paused: YES (the away setting paused it: you were not seen), no trigger fires and no session starts or resumes (studio unpause or studio resume releases it)",
    );
    // Later ticks add nothing: the kernel is paused.
    clock = at(5 * DAY);
    tick(store);
    expect(eventsOf(store, PAUSE_ENGAGED)).toHaveLength(1);
    expect(eventsOf(store, AWAY_ASK_POSTED)).toHaveLength(1);
  });

  it("AC6: no away code path stops a session or the loop, or releases a pause (a scan of away.ts)", () => {
    const source = readFileSync(new URL("../src/console/away.ts", import.meta.url), "utf8");
    for (const word of ["stopSession", "stopAll", "loop.stop", ".stop(", "releasePause", "PAUSE_RELEASED"]) expect(source.includes(word), word).toBe(false);
  });

  it("AC7: after an away pause, owner acts other than unpause/resume leave it paused; POST /unpause releases it", async () => {
    const { call, store } = await setup();
    await turnOn(call, 1, 1);
    clock = at(DAY);
    tick(store);
    clock = at(DAY + HOUR);
    tick(store);
    expect(pauseOrigin(store)).toBe("away");
    for (const [method, path, body] of [
      ["POST", "/away/keep"],
      ["POST", "/ask", { text: "back" }],
      ["PUT", "/away", { after_days: 3, wait_hours: 3 }],
      ["POST", "/pause"],
      ["POST", "/stop-all"],
    ] as const) {
      clock = new Date(clock.getTime() + HOUR);
      expect((await call(method, path, body === undefined ? {} : { body })).status, path).toBeLessThan(300);
      tick(store);
      expect(pauseState(store).paused, path).toBe(true);
      expect(pauseOrigin(store), path).toBe("away");
    }
    expect(await (await call("POST", "/unpause")).json()).toEqual({ paused: false });
    expect(pauseState(store)).toEqual({ paused: false, since: null });
    expect(pauseOrigin(store)).toBeNull();
    // The release is the owner's, never the away setting's.
    const released = store.prepare<[], string>("SELECT payload_json FROM events WHERE kind = 'pause_released'").pluck().all();
    expect(released.map((p) => JSON.parse(p))).toEqual([{ by: "owner", via: "api" }]);
  });

  it("an away pause released by a request that did not move seen (a session's) is engaged again on the next tick", async () => {
    const { call, store } = await setup();
    await turnOn(call, 1, 1);
    clock = at(DAY);
    tick(store);
    clock = at(DAY + HOUR);
    tick(store);
    expect((await call("POST", "/unpause", { headers: { [SESSION_MARKER_HEADER]: "3" } })).status).toBe(200);
    expect(pauseState(store).paused).toBe(false);
    clock = at(DAY + 2 * HOUR);
    tick(store);
    expect(pauseOrigin(store)).toBe("away");
    expect(eventsOf(store, AWAY_ASK_POSTED)).toHaveLength(1);
  });
});

describe("AC8: durable across restarts", () => {
  it("(a) a restart during the wait: the ask is not re-sent and the pause lands once pause_at has passed", async () => {
    const first = await setup();
    await turnOn(first.call, 1, 3);
    clock = at(DAY);
    tick(first.store);
    for (const a of apis.splice(0)) await a.close();
    for (const s of stores.splice(0)) s.close();
    const store = openStore();
    clock = at(DAY + HOUR);
    tick(store);
    expect(eventsOf(store, AWAY_ASK_POSTED)).toHaveLength(1);
    expect(notifications(store)).toHaveLength(1);
    expect(pauseState(store).paused).toBe(false);
    clock = at(DAY + 3 * HOUR);
    tick(store);
    expect(pauseOrigin(store)).toBe("away");
    expect(eventsOf(store, AWAY_ASK_POSTED)).toHaveLength(1);
  });

  it("(b) a restart after the pause: still paused, origin away, and ticks never release it", async () => {
    const first = await setup();
    await turnOn(first.call, 1, 1);
    clock = at(DAY);
    tick(first.store);
    clock = at(DAY + HOUR);
    tick(first.store);
    for (const a of apis.splice(0)) await a.close();
    for (const s of stores.splice(0)) s.close();
    const second = await setup();
    for (const ms of [DAY + 2 * HOUR, 10 * DAY]) {
      clock = at(ms);
      tick(second.store);
      expect(pauseState(second.store).paused).toBe(true);
      expect(pauseOrigin(second.store)).toBe("away");
    }
    expect(((await (await second.call("GET", "/status")).json()) as Record<string, unknown>).pause_origin).toBe("away");
  });
});

describe("the seen marker's edge cases", () => {
  it("a setting written by hand with no seen marker: the first tick starts the period, it never asks at once", () => {
    mkdirSync(join(dataDir, "config"), { recursive: true });
    writeFileSync(settingFile(), JSON.stringify({ after_days: 1, wait_hours: 1 }));
    const store = openStore();
    clock = at(100 * DAY);
    tick(store);
    expect(readOwnerSeen(dataDir)).toBe(at(100 * DAY).toISOString());
    expect(eventsOf(store, AWAY_ASK_POSTED)).toEqual([]);
  });

  it("a malformed setting file reads as off: nothing is asked or written", () => {
    mkdirSync(join(dataDir, "config"), { recursive: true });
    for (const text of ["{not json", JSON.stringify({ after_days: 0, wait_hours: 1 }), JSON.stringify({ after_days: 1 })]) {
      writeFileSync(settingFile(), text);
      const store = openStore();
      clock = at(100 * DAY);
      tick(store);
      expect(existsSync(seenFile()), text).toBe(false);
      expect(eventsOf(store, AWAY_ASK_POSTED), text).toEqual([]);
      store.close();
      stores.splice(stores.indexOf(store), 1);
    }
  });

  it("the shipped due work is the away part's one function", () => {
    expect(awayPart.dueWork).toEqual([AWAY_DUE_WORK]);
    expect(AWAY_DUE_WORK).toBe(awayDueWork);
  });
});
