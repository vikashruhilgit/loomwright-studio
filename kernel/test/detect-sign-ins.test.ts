// D201: the sign-in check of Grok and Cursor (`src/detect/sign-ins.ts`) and its routes. No real tool, shell or network:
// the parsers and the cache run on recorded answers, and the runner on throwaway scripts in a temp folder.
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { startApiServer } from "../src/api/index.js";
import type { ApiServer } from "../src/api/index.js";
import { SESSION_MARKER_HEADER } from "../src/console/away.js";
import { Detector } from "../src/detect/detector.js";
import type { DetectorView } from "../src/detect/detector.js";
import type { MachineReading } from "../src/detect/machine.js";
import { SIGN_IN_TTL_MS, SignIns, cursorModels, cursorSignIn, grokModels, grokSignIn, readSignIns, runBounded } from "../src/detect/sign-ins.js";
import type { BoundedRunner, SignInsReading } from "../src/detect/sign-ins.js";
import { PHASE1_RESERVED, SHIPPED_CONTRIBUTIONS, mergeContributions } from "../src/features/index.js";
import { loopEnv } from "./loop-helpers.js";
import type { LoopEnv } from "./loop-helpers.js";
import { stubProvider, unexpectedAbandon } from "./session-fakes.js";

// As the real tools answered on 2026-12-24 (Grok 1.0.97, Cursor 2026.11.22), the person's details replaced.
const GROK_IN = "You are logged in with grok.com.\n\nDefault model: grok-4.7\n\nAvailable models:\n  * grok-4.7 (default)\n  - grok-4.7-build-fast\n  - grok-4.6\n";
const GROK_OUT = "You are not authenticated.\n\nDefault model: grok-4.6\n\nAvailable models:\n  * grok-4.6 (default)\n  - grok-4.5\n";
const CURSOR_IN = JSON.stringify({ status: "authenticated", isAuthenticated: true, hasAccessToken: true, userInfo: { email: "ada@example.com", firstName: "Ada", lastName: "Byron", userId: 7 } });
const CURSOR_OUT = JSON.stringify({ status: "unauthenticated", isAuthenticated: false, message: "Not logged in" });
const CURSOR_MODELS = "Available models\n\nauto - Auto (default)\ngpt-5.2 - GPT-5.2\nclaude-opus-5-thinking-high - Claude Opus 5 1M Thinking\n";

function machine(over: { found?: readonly string[]; shell_ok?: boolean; keys?: Record<string, boolean | null> } = {}): MachineReading {
  const found = over.found ?? ["grok", "cursor-agent"];
  return {
    checked_at: "2026-12-24T10:00:00.000Z",
    shell_ok: over.shell_ok ?? true,
    clis: [["grok", "Grok"], ["cursor-agent", "Cursor agent"], ["codex", "Codex"]].map(([id, name]) => ({
      id: id as string, name: name as string, kind: "routed" as const, found: found.includes(id as string), dir: found.includes(id as string) ? "/b" : null, version: "1.0", login: null,
    })),
    env: Object.entries({ XAI_API_KEY: false, CURSOR_API_KEY: false, ...over.keys }).map(([name, set]) => ({ name, set })),
    files: [],
    mcp_servers: [],
    apps: [],
  };
}

interface Call { readonly line: string; readonly env: NodeJS.ProcessEnv; readonly timeoutMs: number }
function runner(answers: Record<string, string | { code: number | null; stdout?: string; timedOut?: boolean }>, calls: Call[] = []): BoundedRunner {
  return async (file, args, o) => {
    const line = `${file} ${args.join(" ")}`;
    calls.push({ line, env: o.env, timeoutMs: o.timeoutMs });
    const a = answers[line] ?? { code: 127 };
    return typeof a === "string" ? { code: 0, stdout: a, timedOut: false } : { code: a.code, stdout: a.stdout ?? "", timedOut: a.timedOut ?? false };
  };
}
const ALL_IN = { "/b/grok models": GROK_IN, "/b/cursor-agent status --format json": CURSOR_IN, "/b/cursor-agent models": CURSOR_MODELS };
const byId = (r: SignInsReading, id: string) => r.tools.find((t) => t.id === id);

describe("what each tool says", () => {
  it("reads Grok's whole sentences only, and says account only when Grok does", () => {
    expect(grokSignIn(GROK_IN)).toEqual({ login: "logged_in", via: "account" });
    expect(grokSignIn(GROK_OUT)).toEqual({ login: "not_logged_in", via: null });
    for (const other of ["", "You are logged in", "error: You are not authenticated. Retrying", "Default model: grok-4.7", `${GROK_IN}${GROK_OUT}`]) expect(grokSignIn(other), other).toEqual({ login: "unknown", via: null });
  });

  it("reads Grok's API-key sentences as unknown: Grok says a key is set, not that xAI accepts it", () => {
    for (const key of ["You are using XAI_API_KEY.", "You are authenticated via XAI_API_KEY (environment variable).", "You are authenticated via deployment key."]) {
      expect(grokSignIn(`${key}\n\nAvailable models:\n  * grok-4.7 (default)\n`), key).toEqual({ login: "unknown", via: null });
    }
  });

  it("reads Cursor's isAuthenticated only when it is true or false", () => {
    expect(cursorSignIn(CURSOR_IN).login).toBe("logged_in");
    expect(cursorSignIn(CURSOR_OUT).login).toBe("not_logged_in");
    for (const other of ["", "null", "Logged in as ada@example.com", '{"isAuthenticated":"true"}', "{}"]) expect(cursorSignIn(other).login, other).toBe("unknown");
  });

  it("reads each model list, drops what isn't a model row, and never lets an address through", () => {
    expect(grokModels(GROK_IN)?.map((m) => [m.id, m.default])).toEqual([["grok-4.7", true], ["grok-4.7-build-fast", false], ["grok-4.6", false]]);
    expect(cursorModels(CURSOR_MODELS)).toEqual([
      { id: "auto", label: "Auto", default: true },
      { id: "gpt-5.2", label: "GPT-5.2", default: false },
      { id: "claude-opus-5-thinking-high", label: "Claude Opus 5 1M Thinking", default: false },
    ]);
    expect(cursorModels("grok-4.7-low-fast - Grok 4.7 Low Fast\u200b\u200b\n")).toEqual([{ id: "grok-4.7-low-fast", label: "Grok 4.7 Low Fast", default: false }]);
    expect(cursorModels("account - ada@example.com\nada@example.com - Ada\n")).toBeNull();
    expect(grokModels("nothing here")).toBeNull();
  });
});

describe("readSignIns", () => {
  it("returns sign-in, kind and models, and nothing of the person Cursor names", async () => {
    const reading = await readSignIns(machine(), { run: runner(ALL_IN) });
    expect(byId(reading, "grok")).toMatchObject({ found: true, login: "logged_in", via: "account" });
    expect(byId(reading, "cursor-agent")).toMatchObject({ found: true, login: "logged_in", via: null });
    expect(byId(reading, "cursor-agent")?.models).toHaveLength(3);
    expect(JSON.stringify(reading)).not.toMatch(/ada|byron|@|userInfo/i);
  });

  it("asks only the tools found, passes no credential, and asks no models of a signed-out one (Grok lists some anyway)", async () => {
    const calls: Call[] = [];
    const baseEnv = { HOME: "/h", PATH: "/usr/bin", XAI_API_KEY: "secret", CURSOR_API_KEY: "secret", ANTHROPIC_API_KEY: "secret" };
    const reading = await readSignIns(machine(), { baseEnv, run: runner({ "/b/grok models": GROK_OUT, "/b/cursor-agent status --format json": CURSOR_OUT }, calls) });
    expect(reading.tools.map((t) => [t.login, t.models])).toEqual([["not_logged_in", null], ["not_logged_in", null]]);
    expect(calls.map((c) => c.line).sort()).toEqual(["/b/cursor-agent status --format json", "/b/grok models"]);
    for (const c of calls) expect(c.env).toEqual({ HOME: "/h", PATH: "/usr/bin" });
    const none: Call[] = [];
    const absent = await readSignIns(machine({ found: [] }), { run: runner(ALL_IN, none) });
    expect(absent.tools.map((t) => [t.found, t.login])).toEqual([[false, null], [false, null]]);
    expect(none).toEqual([]);
  });

  it("can't tell what is installed when the shell wasn't read: null, never not installed", async () => {
    const reading = await readSignIns(machine({ found: [], shell_ok: false }), { run: runner({}) });
    expect(reading.tools.map((t) => [t.found, t.login])).toEqual([[null, null], [null, null]]);
  });

  it("a failed, slow or unreadable answer is unknown, never signed out; a failed model list keeps the sign-in", async () => {
    for (const bad of [{ code: 1, stdout: GROK_OUT }, { code: null, timedOut: true }, "Something new"]) {
      expect(byId(await readSignIns(machine(), { run: runner({ ...ALL_IN, "/b/grok models": bad }) }), "grok")).toMatchObject({ found: true, login: "unknown", models: null });
    }
    const noList = await readSignIns(machine(), { run: runner({ ...ALL_IN, "/b/cursor-agent models": { code: 1 } }) });
    expect(byId(noList, "cursor-agent")).toMatchObject({ login: "logged_in", models: null });
    const throws = await readSignIns(machine(), { run: async () => { throw new Error("boom"); } });
    expect(throws.tools.map((t) => t.login)).toEqual(["unknown", "unknown"]);
  });

  it("signed out with a key set in the owner's shell is unknown: the probe never passes the key", async () => {
    const run = runner({ "/b/grok models": GROK_OUT, "/b/cursor-agent status --format json": CURSOR_OUT });
    const reading = await readSignIns(machine({ keys: { XAI_API_KEY: true } }), { run });
    expect(reading.tools.map((t) => t.login)).toEqual(["unknown", "not_logged_in"]);
  });

  it("gives a tool one limit for all it is asked", async () => {
    const calls: Call[] = [];
    const inner = runner(ALL_IN, calls);
    await readSignIns(machine({ found: ["cursor-agent"] }), { timeoutMs: 5_000, run: async (f, a, o) => { await new Promise((r) => setTimeout(r, 30)); return inner(f, a, o); } });
    expect(calls).toHaveLength(2);
    expect(calls[1]?.timeoutMs).toBeLessThan((calls[0]?.timeoutMs ?? 0) - 20);
  });
});

describe("runBounded", () => {
  let dir: string;
  beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "sign-ins-")); });
  afterEach(() => { rmSync(dir, { recursive: true, force: true }); });
  const script = (body: string): string => {
    const file = join(dir, "tool");
    writeFileSync(file, `#!/bin/sh\n${body}\n`);
    chmodSync(file, 0o755);
    return file;
  };
  const env = { PATH: "/usr/bin:/bin" };
  const alive = (pid: number): boolean => { try { process.kill(pid, 0); return true; } catch { return false; } };

  it("returns the output and exit code, and drops stderr", async () => {
    expect(await runBounded(script('echo "$1"; echo no >&2; exit 3'), ["yes"], { timeoutMs: 10_000, env })).toEqual({ code: 3, stdout: "yes\n", timedOut: false });
  });

  it("kills a hung tool that ignores a polite stop, and the child it started, at the limit", async () => {
    const pids = join(dir, "pids");
    const file = script(`trap '' TERM\n(trap '' TERM; sleep 60) &\necho "$$ $!" > "${pids}"\nwait`);
    const from = performance.now();
    // Long enough for the script to have written its pids on a busy machine.
    const answer = await runBounded(file, [], { timeoutMs: 1_500, env });
    expect(answer).toEqual({ code: null, stdout: "", timedOut: true });
    expect(performance.now() - from).toBeLessThan(10_000);
    expect(existsSync(pids)).toBe(true);
    for (const pid of readFileSync(pids, "utf8").trim().split(" ").map(Number)) await expect.poll(() => alive(pid), { timeout: 5_000 }).toBe(false);
  });

  it("stops a tool that floods its output, and answers a missing one", async () => {
    expect(await runBounded(script("yes flood"), [], { timeoutMs: 30_000, env })).toEqual({ code: null, stdout: "", timedOut: false });
    expect(await runBounded(join(dir, "absent"), [], { timeoutMs: 10_000, env })).toEqual({ code: null, stdout: "", timedOut: false });
  });
});

describe("the cache", () => {
  function setup() {
    let at = Date.parse("2026-12-24T10:00:00.000Z");
    let has = machine();
    const forced: boolean[] = [];
    const calls: Call[] = [];
    const signIns = new SignIns(async (o) => { forced.push(o?.force === true); return { machine: has, models: {} }; }, { run: runner(ALL_IN, calls), now: () => new Date(at) });
    return { signIns, forced, asked: () => calls.filter((c) => c.line === "/b/grok models").length, pass: (ms: number) => { at += ms; }, install: (m: MachineReading) => { has = m; } };
  }

  it("asks once for ten minutes, again after them, and on Check again (which also looks for the tools again)", async () => {
    const t = setup();
    const [a, b] = await Promise.all([t.signIns.read(), t.signIns.read()]);
    expect(a).toBe(b);
    t.pass(SIGN_IN_TTL_MS - 1);
    expect(await t.signIns.read()).toBe(a);
    expect(t.asked()).toBe(1);
    t.pass(1);
    await t.signIns.read();
    expect(t.asked()).toBe(2);
    await t.signIns.read({ force: true });
    expect(t.asked()).toBe(3);
    expect(t.forced.at(-1)).toBe(true);
  });

  it("answers a Check again pressed during a read with one started after it, shared by further presses", async () => {
    const t = setup();
    const first = t.signIns.read();
    const [again, same] = await Promise.all([t.signIns.read({ force: true }), t.signIns.read({ force: true })]);
    expect(again).toBe(same);
    expect(again).not.toBe(await first);
    expect(t.asked()).toBe(2);
  });

  it("drops the cached answer when a tool was installed or removed since", async () => {
    const t = setup();
    t.install(machine({ found: ["cursor-agent"] }));
    expect(byId(await t.signIns.read(), "grok")?.found).toBe(false);
    t.install(machine());
    expect(byId(await t.signIns.read(), "grok")?.login).toBe("logged_in");
  });

  it("the ordinary machine reading asks neither tool who is signed in", async () => {
    const calls: Call[] = [];
    const detector = new Detector(() => [], { machine: async () => machine(), signIns: { run: runner(ALL_IN, calls) } });
    await detector.read();
    await detector.read({ force: true });
    expect(calls).toEqual([]);
    await detector.signIns();
    expect(calls).toHaveLength(3);
  });
});

describe("GET /detect/sign-ins", () => {
  const TOKEN = "0123456789abcdef".repeat(4);
  let env: LoopEnv;
  let server: ApiServer;
  let forced: boolean[];
  beforeEach(() => { env = loopEnv("2026-12-24T10:00:00.000Z"); forced = []; });
  afterEach(async () => { await server.close(); env.cleanup(); });

  async function start(signIns: DetectorView["signIns"] | undefined): Promise<void> {
    const detector: DetectorView = { read: async () => ({ machine: machine(), models: {} }), ...(signIns === undefined ? {} : { signIns }) };
    server = await startApiServer(
      {
        store: env.store,
        sessions: { stopAll: async () => [], abandonSession: unexpectedAbandon },
        loop: { start: () => {}, stop: async () => {} },
        authProviders: [stubProvider()],
        token: TOKEN,
        routes: mergeContributions(SHIPPED_CONTRIBUTIONS, PHASE1_RESERVED).routes,
        detector,
      },
      { now: () => env.now() },
    );
  }
  const call = (method: string, path: string, headers: Record<string, string> = {}) => fetch(`http://127.0.0.1:${server.port}${path}`, { method, headers: { authorization: `Bearer ${TOKEN}`, ...headers } });

  it("sends the contract's fields only, and Check again forces a read", async () => {
    const extra = { email: "ada@example.com" };
    await start(async (o) => {
      forced.push(o?.force === true);
      return { checked_at: "2026-12-24T10:00:00.000Z", tools: [{ id: "grok", name: "Grok", found: true, login: "logged_in", via: "account", models: [{ id: "grok-4.7", label: "grok-4.7", default: true, ...extra }], ...extra }], ...extra };
    });
    const res = await call("GET", "/detect/sign-ins");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ checked_at: "2026-12-24T10:00:00.000Z", tools: [{ id: "grok", name: "Grok", found: true, login: "logged_in", via: "account", models: [{ id: "grok-4.7", label: "grok-4.7", default: true }] }] });
    expect((await call("POST", "/detect/sign-ins/refresh")).status).toBe(200);
    expect(forced).toEqual([false, true]);
  });

  it("refuses a session both: only the owner's page asks other vendors", async () => {
    await start(async () => { forced.push(false); return { checked_at: "", tools: [] }; });
    for (const [method, path] of [["GET", "/detect/sign-ins"], ["POST", "/detect/sign-ins/refresh"]] as const) {
      const res = await call(method, path, { [SESSION_MARKER_HEADER]: "1" });
      expect(res.status).toBe(403);
      expect(await res.json()).toMatchObject({ error: "session_refused" });
    }
    expect(forced).toEqual([]);
  });

  it("refuses detect_unavailable without the check, and detect_failed when it throws", async () => {
    await start(undefined);
    expect(await (await call("GET", "/detect/sign-ins")).json()).toEqual({ error: "detect_unavailable" });
    await server.close();
    await start(async () => { throw new Error("boom"); });
    expect(await (await call("GET", "/detect/sign-ins")).json()).toEqual({ error: "detect_failed" });
  });
});
