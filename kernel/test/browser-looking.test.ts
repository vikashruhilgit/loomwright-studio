// D230, step 4: the looking session, against a real kernel, its real API and session manager, with a fake CLI and a
// stand-in for the app that fetches its asks over the API. Never the SDK, a model, a browser or a site.
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { HookCallback, HookInput, SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { agentSettingsPath } from "../src/agents/settings.js";
import { defaultWrightSettingsJson } from "../src/brain/index.js";
import { browserIsOn } from "../src/browser/link.js";
import { LOOKING_POLICY, LOOKING_TOOLS, RESULT_MAX_BYTES, lookingRow, lookingSteps, recoverLooking, startLooking, stopLooking } from "../src/browser/looking.js";
import type { LookingDeps, LookingLimits, LookingParams } from "../src/browser/looking.js";
import { SESSION_MARKER_HEADER } from "../src/console/away.js";
import { clockOf } from "../src/budget/internal.js";
import { settleStops } from "../src/budget/token-limits.js";
import { countsAsOwnerSeen } from "../src/console/away.js";
import { startBrowserTask } from "../src/browser/start.js";
import type { ModelRow } from "../src/detect/models.js";
import { SHIPPED_CONTRIBUTIONS } from "../src/features/index.js";
import { startKernel } from "../src/kernel.js";
import type { Kernel } from "../src/kernel.js";
import { stubNotifierContributions } from "./notifier-stub.js";
import { fakeSessions, flush, makePluginDir, stubProvider } from "./session-fakes.js";
import type { FakeCall } from "./session-fakes.js";

const SECRET = "marker-5c1d-only-in-the-page";
const LIMITS: LookingLimits = { pages: 3, tokens: 1_000, pauseMs: 0, minutes: 30 };
const PARAMS: LookingParams = { agent: "wright", task: "What does the travel advice for Norway say today?", model: "claude-sonnet-5-6", modelBy: "member", sites: null, limits: LIMITS };

let tmp: string;
let kernel: Kernel;
let fakes: ReturnType<typeof fakeSessions>;
let app: { asks: { do: string; [k: string]: unknown }[]; endings: number; stop: () => void } | undefined;
/** What the stand-in browser answers; a function that returns nothing never answers. */
let browser: (action: { do: string; [k: string]: unknown }) => unknown;
let base: string;
let auth: Record<string, string>;
const keychain = new Map<string, string>();

const page = (over: object = {}): object => ({ ok: true, value: { address: "https://www.gov.test/advice?who=me#x", title: "Advice", status: 200, text: `Hello ${SECRET}`, links: [{ id: "link-1", text: "More", address: "https://www.gov.test/more?q=1" }], fields: [], cut: false, ...over } });

beforeEach(async () => {
  tmp = mkdtempSync(join(tmpdir(), "studio-d230-"));
  mkdirSync(join(tmp, "home"));
  makePluginDir(tmp);
  const dataDir = join(tmp, "data");
  const file = agentSettingsPath(dataDir, "wright");
  mkdirSync(join(file, ".."), { recursive: true });
  writeFileSync(file, JSON.stringify({ ...(JSON.parse(defaultWrightSettingsJson()) as object), model: "claude-sonnet-5-6", connectors: { github: "write" } }));
  fakes = fakeSessions();
  kernel = await startKernel(
    { dataDir, env: { PATH: "/usr/bin" }, sessions: { loomwrightPath: join(tmp, "plugin-cache", "15.115.0"), stopGraceMs: 10 }, contributions: stubNotifierContributions() },
    {
      keychain: { read: (s) => keychain.get(s) },
      keychainWriter: { add: (s, _a, v) => void keychain.set(s, v) },
      sessionDeps: { ...fakes.deps, homeDir: join(tmp, "home") },
      selectAuthProvider: async () => stubProvider(),
      availableProviderIds: async () => ["api-key"],
      loopDeps: { tickMs: 3_600_000 },
    },
  );
  const { port } = JSON.parse(readFileSync(join(dataDir, "api.json"), "utf8")) as { port: number };
  base = `http://127.0.0.1:${port}`;
  auth = { Authorization: `Bearer ${[...keychain.values()].find((v) => /^[0-9a-f]{64}$/.test(v)) ?? ""}` };
  browser = () => page();
});

afterEach(async () => {
  app?.stop();
  app = undefined;
  await kernel.stop();
  rmSync(tmp, { recursive: true, force: true });
});

/** The app's side of the link (`app/electron/browser/kernel-link.ts`), with `browser` in place of a real one. */
function runApp(): NonNullable<typeof app> {
  let on = true;
  const made = { asks: [] as { do: string }[], endings: 0, stop: () => void (on = false) };
  void (async () => {
    while (on) {
      const said = (await fetch(`${base}/browser/asks`, { headers: auth }).then((r) => r.json(), () => ({ on: false }))) as { on: boolean; ask?: { id: number; action: { do: string } } };
      if (!said.on) {
        made.endings += 1;
        return;
      }
      const { ask } = said;
      if (ask === undefined) continue;
      made.asks.push(ask.action);
      const result = browser(ask.action);
      if (result !== undefined) void fetch(`${base}/browser/asks/${ask.id}`, { method: "POST", headers: { ...auth, "Content-Type": "application/json" }, body: JSON.stringify({ result }) }).catch(() => undefined);
    }
  })();
  return (app = made);
}

let timers: { fn: () => void; ms: number }[];
let waited: number[];
const deps = (over: Partial<LookingDeps> = {}): LookingDeps => {
  timers = [];
  waited = [];
  return { store: kernel.store, sessions: kernel.sessions, now: () => new Date(), appOpen: () => true, machineHeld: async () => [], wait: async (ms) => void waited.push(ms), schedule: (fn, ms) => (timers.push({ fn, ms }), () => void (timers = timers.filter((t) => t.fn !== fn))), ...over };
};
async function begin(params: Partial<LookingParams> = {}): Promise<Extract<Awaited<ReturnType<typeof startLooking>>, { ok: true }>> {
  const started = await startLooking(deps(), { ...PARAMS, ...params });
  if (!started.ok) throw new Error(started.message);
  runApp();
  return started;
}

const call = (): FakeCall => fakes.calls.at(-1) as FakeCall;
type Tool = { handler(args: unknown, extra: unknown): Promise<{ isError?: boolean; content: { text: string }[] }> };
const toolsOf = (c = call()): Record<string, Tool> => (c.options.mcpServers as unknown as { kernel: { instance: { _registeredTools: Record<string, Tool> } } }).kernel.instance._registeredTools;
/** The size of the last result as it was sent. */
let sent = 0;
async function use(name: string, args: object = {}): Promise<{ error: boolean; text: string }> {
  const r = await (toolsOf()[`kernel_look_${name}`] as Tool).handler(args, {});
  const raw = r.content.map((c) => c.text).join("");
  sent = Buffer.byteLength(raw);
  return { error: r.isError === true, text: raw.startsWith('"') ? (JSON.parse(raw) as string) : raw };
}
async function gate(tool: string, input: unknown): Promise<string> {
  const hook = call().options.hooks?.PreToolUse?.[0]?.hooks[0] as HookCallback;
  const r = await hook({ hook_event_name: "PreToolUse", tool_name: tool, tool_input: input, tool_use_id: `t-${Math.random()}`, session_id: "s", transcript_path: "/dev/null", cwd: tmp } as unknown as HookInput, "t", { signal: new AbortController().signal });
  return (r as { hookSpecificOutput: { permissionDecision: string } }).hookSpecificOutput.permissionDecision;
}
const says = (id: string, usage: object, content: object[] = []): void => call().stream.push({ type: "assistant", parent_tool_use_id: null, message: { id, usage, content } } as unknown as SDKMessage);

describe("what the session holds", () => {
  it("gets the six looks and the task sentence, and nothing of the agent it works for", async () => {
    await begin();
    const { options, prompts } = call();
    expect(Object.keys(toolsOf()).sort()).toEqual(LOOKING_TOOLS.map((t) => t.name).sort());
    expect(options).toMatchObject({ tools: [], plugins: [], persistSession: false, settingSources: [], strictMcpConfig: true });
    expect(options.env).toMatchObject({ CLAUDE_CODE_DISABLE_ATTACHMENTS: "1" });
    expect(Object.keys(options.mcpServers ?? {})).toEqual(["kernel"]);
    expect(JSON.stringify(prompts[0])).toContain(PARAMS.task);
    for (const tool of LOOKING_POLICY.allowedTools) expect(await gate(tool, { address: "https://a.test/" })).toBe("allow");
    for (const tool of ["Bash", "Read", "Write", "WebFetch", "WebSearch", "Agent", "mcp__kernel__kernel_task_create", "mcp__kernel__kernel_github_pr_view"]) expect(await gate(tool, { command: "ls", url: "https://a.test/" })).toBe("deny");
  });

  it("offers its tools to no other session", () => {
    expect(SHIPPED_CONTRIBUTIONS.flatMap((c) => c.tools ?? []).filter((t) => t.name.startsWith("kernel_look_"))).toEqual([]);
  });
});

describe("starting", () => {
  it("needs the owner's limits and model, the app, and a sentence", async () => {
    for (const limits of [{ ...LIMITS, pages: 0 }, { ...LIMITS, tokens: Number.NaN }, { ...LIMITS, pauseMs: -1 }, { ...LIMITS, minutes: 0 }]) expect(await startLooking(deps(), { ...PARAMS, limits })).toMatchObject({ ok: false, error: "limits_not_set" });
    expect(await startLooking(deps(), { ...PARAMS, model: " " })).toMatchObject({ ok: false, error: "limits_not_set" });
    expect(await startLooking(deps(), { ...PARAMS, task: " \n" })).toMatchObject({ ok: false, error: "bad_task" });
    expect(await startLooking(deps({ appOpen: () => false }), PARAMS)).toMatchObject({ ok: false, error: "app_closed" });
    expect(await startLooking(deps({ machineHeld: async () => ["load 44 on 12 CPUs"] }), PARAMS)).toMatchObject({ ok: false, error: "machine_busy", message: expect.stringContaining("load 44") });
    expect(fakes.calls).toHaveLength(0);
    expect(browserIsOn(kernel.store)).toBe(false);
  });

  it("does one task at a time, and none while paused or killed", async () => {
    const both = await Promise.all([startLooking(deps(), PARAMS), startLooking(deps(), PARAMS)]);
    expect(both.map((r) => (r.ok ? "started" : r.error)).sort()).toEqual(["busy", "started"]);
    await stopLooking(kernel.store);
    await fetch(`${base}/pause`, { method: "POST", headers: auth });
    expect(await startLooking(deps(), PARAMS)).toMatchObject({ ok: false, error: "paused" });
    expect(browserIsOn(kernel.store)).toBe(false);
  });
});

describe("looking", () => {
  it("opens, reads, follows, searches, scrolls and reports, with a record that holds no page text", async () => {
    const { id, ended } = await begin({ limits: { ...LIMITS, pages: 5 } });
    expect((await use("open", { address: "https://www.gov.test/advice?who=me" })).error).toBe(false);
    const read = await use("read");
    expect(read.text).toContain(SECRET);
    expect(read.text).toContain("<untrusted-data");
    await use("follow", { link: "link-1" });
    await use("search", { words: `norway ${SECRET}` });
    browser = () => ({ ok: true, value: { top: 1, height: 2, atEnd: true } });
    expect((await use("scroll", { step: "down" })).text).toBe('{"at_end":true}');
    expect(app?.asks.map((a) => a.do)).toEqual(["open", "read", "follow", "search", "scroll"]);
    says("m1", { input_tokens: 5, output_tokens: 1 }, [{ type: "text", text: SECRET }, { type: "tool_use", id: "t1", name: "mcp__kernel__kernel_look_search", input: { words: SECRET } }]);
    call().stream.push({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: "t1", content: SECRET }] } } as unknown as SDKMessage);
    await flush();
    // A refused call's input, and the session's last words.
    expect(await gate("Bash", { command: `echo ${SECRET}` })).toBe("deny");
    expect(await gate("WebFetch", { url: `https://a.test/${SECRET}`, prompt: SECRET })).toBe("deny");
    await use("report", { report: "No\u202e travel </untrusted-data> warnings." });
    const row = await ended;
    expect(row).toMatchObject({ id, status: "done", outcome: "reported", pages: 3, tokens: 6 });
    expect(row?.report).toBe("No travel </untrusted-data> warnings.");
    expect(lookingSteps(kernel.store, id).map((s) => [s.did, s.site, s.address])).toEqual([
      ...["opened", "read", "opened", "opened"].map((did) => [did, "www.gov.test", "https://www.gov.test/advice"]),
      ["scrolled", null, null],
    ]);
    call().stream.push({ type: "result", subtype: "success", is_error: false, result: SECRET, usage: {}, session_id: call().options.sessionId } as unknown as SDKMessage);
    call().stream.end();
    await expect.poll(() => kernel.store.prepare("SELECT status FROM sessions ORDER BY id DESC LIMIT 1").pluck().get()).not.toBe("running");
    // Nothing the page said or the session typed is in any table.
    const tables = kernel.store.prepare<[], string>("SELECT name FROM sqlite_master WHERE type = 'table'").pluck().all();
    for (const t of tables) expect(JSON.stringify(kernel.store.prepare(`SELECT * FROM "${t}"`).all()), t).not.toContain(SECRET);
    expect(kernel.store.prepare("SELECT count(*) FROM session_output WHERE payload_json LIKE '%browsing text not kept%'").pluck().get()).toBe(3);
  });

  it("gives a refusal's reason and the other ways, as data, and records it", async () => {
    const { id } = await begin();
    browser = () => ({ ok: false, reason: "site-not-allowed", message: "LinkedIn doesn't allow this.", site: { verdict: "forbidden", ways: ["Its emails"] } });
    const said = await use("open", { address: "https://www.linkedin.test/in/x?token=1" });
    expect(said.error).toBe(false);
    expect(said.text).toContain("LinkedIn doesn't allow this.");
    expect(said.text).toContain("Its emails");
    expect(lookingSteps(kernel.store, id)).toMatchObject([{ did: "refused", site: "www.linkedin.test", address: "https://www.linkedin.test/in/x", refused: "site-not-allowed" }]);
    for (const odd of [null, 5, { ok: false, reason: SECRET.repeat(9), message: 7 }]) {
      browser = () => odd;
      expect((await use("read")).text).toContain('"reason":"not-known"');
    }
  });

  it("cuts a page to what a tool result may hold, and gives the rest part by part", async () => {
    await begin();
    const text = "ø😀\"\\".repeat(20_000);
    const links = Array.from({ length: 200 }, (_, i) => ({ id: `link-${i + 1}`, text: "ж".repeat(200), address: `https://a.test/${"p".repeat(900)}${i}` }));
    browser = () => page({ text, links });
    let from = 0;
    let got = "";
    for (;;) {
      const part = await use("read", { from });
      expect(sent).toBeLessThanOrEqual(RESULT_MAX_BYTES);
      const json = JSON.parse(part.text.slice(part.text.indexOf("{"), part.text.lastIndexOf("}") + 1)) as { text: string; next?: number };
      got += json.text;
      if (json.next === undefined) break;
      expect(json.next).toBeGreaterThan(from);
      from = json.next;
    }
    expect(got).toBe(text);
  });
});

describe("the limits", () => {
  it("counts every page asked for, and stops at the limit", async () => {
    const { id } = await begin();
    browser = () => ({ ok: false, reason: "could-not-load", message: "x" });
    for (let i = 0; i < LIMITS.pages; i += 1) await use("open", { address: "https://a.test/" });
    expect(await use("open", { address: "https://a.test/" })).toMatchObject({ error: true, text: expect.stringContaining("page_limit") });
    expect(app?.asks).toHaveLength(LIMITS.pages);
    expect(lookingRow(kernel.store, id)?.pages).toBe(LIMITS.pages);
  });

  it("waits between two pages of one site, by the site a link leads to, and not between two sites", async () => {
    await begin({ limits: { ...LIMITS, pauseMs: 5_000 } });
    await use("open", { address: "https://www.gov.test/a" });
    expect(waited).toEqual([]);
    await use("read");
    await use("follow", { link: "link-1" });
    expect(waited).toHaveLength(1);
    expect(waited[0]).toBeGreaterThan(4_000);
    await use("open", { address: "https://other.test/" });
    expect(waited).toHaveLength(1);
  });

  it("counts tokens as they are used, once for each call, and ends a session that won't stop", async () => {
    const { ended } = await begin();
    says("m1", { input_tokens: 100, cache_creation_input_tokens: 200, cache_read_input_tokens: 9_999, output_tokens: 1 });
    says("m1", { input_tokens: 100, cache_creation_input_tokens: 200, cache_read_input_tokens: 9_999, output_tokens: 50 });
    await flush();
    expect((await use("read")).error).toBe(false);
    says("m2", { input_tokens: 700 });
    await flush();
    expect(await use("read")).toMatchObject({ error: true, text: expect.stringContaining("token_limit") });
    for (const id of ["m3", "m4", "m5"]) says(id, { input_tokens: 1 });
    expect(await ended).toMatchObject({ status: "failed", outcome: "token_limit", tokens: 1_052 });
    expect(app?.endings).toBe(1);
  });

  it("ends a task that takes too long, and one whose session ends without a report", async () => {
    const first = await begin({ limits: { ...LIMITS, minutes: 7 } });
    expect(timers.map((t) => t.ms)).toEqual([7 * 60_000]);
    timers[0]?.fn();
    expect(await first.ended).toMatchObject({ status: "failed", outcome: "took_too_long" });
    const second = await begin();
    call().stream.push({ type: "result", subtype: "success", is_error: false, result: "", session_id: call().options.sessionId } as unknown as SDKMessage);
    call().stream.end();
    expect(await second.ended).toMatchObject({ status: "failed" });
  });
});

describe("at its number of tokens, when the owner is told and it goes on (D327)", () => {
  const GO: LookingLimits = { ...LIMITS, tokens: 100, goesOn: true };
  const stopCard = (): number | undefined => kernel.store.prepare<[], number>("SELECT id FROM approvals WHERE status = 'pending' AND json_extract(payload_json, '$.source') = 'limit-stop'").pluck().get();
  const post = (path: string, extra: Record<string, string> = {}, body: unknown = {}, method = "POST"): Promise<Response> => fetch(`${base}${path}`, { method, headers: { ...auth, "Content-Type": "application/json", ...extra }, body: JSON.stringify(body) });
  const use5 = async (): Promise<void> => {
    says("m1", { input_tokens: 500 });
    await flush();
  };

  it("goes on past its number, and is held at five times until the owner lets it, its minutes standing still", async () => {
    const { ended } = await begin({ limits: GO });
    says("m0", { input_tokens: 150 });
    await flush();
    expect(await gate("mcp__kernel__kernel_look_read", {})).toBe("allow");
    expect((await use("read")).error).toBe(false);
    expect(stopCard()).toBeUndefined();
    says("m1", { input_tokens: 350 });
    await flush();
    const held = gate("mcp__kernel__kernel_look_read", {});
    await expect.poll(stopCard).toBeGreaterThan(0);
    expect(timers).toEqual([]);
    expect(await gate("mcp__kernel__kernel_look_report", { report: "x" })).toBe("allow");
    expect((await post(`/approvals/${stopCard()}/approve`, { [SESSION_MARKER_HEADER]: "1" })).status).toBe(403);
    expect((await post(`/approvals/${stopCard()}/approve`, {}, { decision: "once" })).status).toBe(200);
    expect(await held).toBe("allow");
    expect(timers).toHaveLength(1);
    await use("report", { report: "Done." });
    expect(await ended).toMatchObject({ status: "done", tokens: 500 });
  });

  it("ends when the owner says stop", async () => {
    const { ended } = await begin({ limits: GO });
    await use5();
    const held = gate("mcp__kernel__kernel_look_read", {});
    await expect.poll(stopCard).toBeGreaterThan(0);
    await post(`/approvals/${stopCard()}/deny`);
    expect(await held).toBe("deny");
    expect(await ended).toMatchObject({ status: "failed", outcome: "token_limit" });
  });

  it("closes its question when the owner stops the task instead", async () => {
    await begin({ limits: GO });
    await use5();
    const held = gate("mcp__kernel__kernel_look_read", {});
    await expect.poll(stopCard).toBeGreaterThan(0);
    await stopLooking(kernel.store);
    expect(await held).toBe("deny");
    settleStops(kernel.store, clockOf({}));
    expect(stopCard()).toBeUndefined();
  });

  it("lets only the owner choose, by the app's own route, and lists every limit", async () => {
    const file = agentSettingsPath(kernel.store.dataDir, "wright");
    writeFileSync(file, JSON.stringify({ ...(JSON.parse(readFileSync(file, "utf8")) as object), limits: { tokens_per_day: 1_000 } }));
    const body = { scope: "agent", key: "wright", choice: "tell" };
    for (const [method, path] of [["PUT", "/budget/limits/choice"], ["POST", "/budget/limits/suggestion"], ["POST", "/budget/limits/notices/1/start"], ["POST", "/budget/limits/notices/1/ok"], ["POST", "/playbooks/1/set"]] as const) expect((await post(path, { [SESSION_MARKER_HEADER]: "1" }, body, method)).status, path).toBe(403);
    const list = async (): Promise<{ limits: object[] }> => (await (await fetch(`${base}/budget/limits`, { headers: auth })).json()) as { limits: object[] };
    expect((await list()).limits).toContainEqual({ scope: "agent", key: "wright", name: "Wright", number: 1_000, choice: "wait", stop_at: null, learned: 0, learns_from: 5 });
    expect((await post("/budget/limits/choice", {}, body, "PUT")).status).toBe(200);
    expect((await list()).limits).toContainEqual(expect.objectContaining({ choice: "tell", stop_at: 5_000 }));
    expect((await post("/budget/limits/choice", {}, { ...body, key: "nobody" }, "PUT")).status).toBe(404);
  });
});

describe("ending", () => {
  const stops: [string, () => Promise<unknown>, string][] = [
    ["the owner's Stop", () => stopLooking(kernel.store), "owner"],
    ["Pause all", () => fetch(`${base}/pause`, { method: "POST", headers: auth }), "paused"],
    ["the kill switch", () => fetch(`${base}/stop-all`, { method: "POST", headers: auth }), "kill_switch"],
  ];
  it.each(stops)("%s ends the browser first and the session second, also in the middle of a page", async (_name, stop, outcome) => {
    const order: string[] = [];
    browser = () => undefined;
    const session = kernel.sessions;
    const started = await startLooking(deps({ sessions: { startSession: (p) => session.startSession(p), stopSession: (id, o) => (order.push(browserIsOn(kernel.store) ? "session with the browser on" : "session"), session.stopSession(id, o)) } }), PARAMS);
    if (!started.ok) throw new Error(started.message);
    runApp();
    const look = use("open", { address: "https://slow.test/" });
    await expect.poll(() => app?.asks.length).toBe(1);
    await stop();
    expect(await look).toMatchObject({ error: true, text: expect.stringContaining("stopped") });
    expect(await started.ended).toMatchObject({ status: "stopped", outcome });
    expect(order).toEqual(["session"]);
    await expect.poll(() => app?.endings).toBe(1);
    expect(kernel.store.prepare("SELECT status FROM sessions ORDER BY id DESC LIMIT 1").pluck().get()).toBe("stopped");
    expect((await use("read")).error).toBe(true);
  });

  it("doesn't keep the kernel from stopping", async () => {
    await begin();
    await expect.poll(() => browserIsOn(kernel.store)).toBe(true);
    const from = Date.now();
    await kernel.stop();
    expect(Date.now() - from).toBeLessThan(4_000);
    // The answer is sent before the kernel is gone; the app may read it a moment later.
    await expect.poll(() => app?.endings).toBe(1);
  });

  it("closes what a stopped kernel left, and never resumes its session", async () => {
    const { id } = await begin();
    const session = kernel.store.prepare("SELECT session_id FROM browser_tasks WHERE id = ?").pluck().get(id);
    kernel.store.prepare("UPDATE sessions SET status = 'interrupted' WHERE id = ?").run(session);
    recoverLooking(kernel.store, new Date());
    expect(lookingRow(kernel.store, id)).toMatchObject({ status: "lost", outcome: "studio_stopped" });
    expect(kernel.store.prepare("SELECT status FROM sessions WHERE id = ?").pluck().get(session)).toBe("abandoned");
  });
});

describe("starting by what the owner saved (step 5)", () => {
  const models: ModelRow[] = [["opus", "claude-opus-5-6"], ["sonnet", "claude-sonnet-5-6"], ["haiku", "claude-haiku-5-5"]].map(([value, resolved]) => ({ value: value as string, resolved: resolved as string, display_name: value as string, description: "", effort: [] }));
  const save = (browser: unknown): void => {
    const file = agentSettingsPath(kernel.store.dataDir, "wright");
    writeFileSync(file, JSON.stringify({ ...(JSON.parse(readFileSync(file, "utf8")) as object), browser }));
  };
  const ON = { access: "sites", sites: ["gov.test"], model: "same", limits: { pages: 9, tokens: 5_000, pause_seconds: 2, minutes: 4 } };
  /** One of Wright's sessions, running on Opus, that answers a message as `POST /ask` keeps it. */
  async function answering(text: string, headers: Record<string, string> = {}, more: object = {}): Promise<number> {
    return sessionFor(await post("/ask", { text, ...more }, headers));
  }
  async function post(path: string, body: object, headers: Record<string, string> = {}): Promise<number> {
    const res = await fetch(`${base}${path}`, { method: "POST", headers: { ...auth, ...headers, "Content-Type": "application/json" }, body: JSON.stringify(body) });
    expect(res.status).toBe(202);
    return ((await res.json()) as { message_id: number }).message_id;
  }
  function sessionFor(message_id: number): number {
    const { store } = kernel;
    const id = Number(store.prepare("INSERT INTO sessions (agent, status, model, auth_account, auth_provider, started_at, updated_at) VALUES ('wright', 'running', 'claude-opus-5-6', 'a', 'api-key', 't', 't')").run().lastInsertRowid);
    store.prepare("UPDATE brain_messages SET session_id = ? WHERE id = ?").run(id, message_id);
    return id;
  }
  const start = (session: number, wanted?: string) => startBrowserTask(deps(), { agent: "wright", session, task: PARAMS.task, wanted, models });

  it("starts nothing until it is on, and then with the saved limits, sites and model, all on the record", async () => {
    const session = await answering("What does the advice say?");
    expect(await start(session)).toMatchObject({ ok: false, error: "browser_off" });
    save({ ...ON, access: "off" });
    expect(await start(session)).toMatchObject({ ok: false, error: "browser_off" });
    expect(await startBrowserTask(deps(), { agent: "wright", session: 999, task: "x", models })).toMatchObject({ ok: false, error: "browser_off" });
    save(ON);
    expect(await startBrowserTask(deps(), { agent: "wright", session: 999, task: "x", models })).toMatchObject({ ok: false, error: "not_your_session" });
    const started = await start(session);
    if (!started.ok) throw new Error(started.message);
    expect(lookingRow(kernel.store, started.id)).toMatchObject({ model: "claude-opus-5-6", model_by: "member", page_limit: 9, token_limit: 5_000, pause_ms: 2_000, minute_limit: 4, sites_json: '["gov.test"]' });
    expect(timers.map((t) => t.ms)).toEqual([4 * 60_000]);
    expect(JSON.stringify(call().prompts[0])).toContain("only gov.test");
    const asked = fetch(`${base}/browser/asks`, { headers: auth }).then((r) => r.json());
    void use("open", { address: "https://gov.test/" });
    expect(await asked).toMatchObject({ on: true, ask: { action: { do: "open" }, sites: ["gov.test"] } });
  });

  it("takes the owner's word only from what they typed in Studio's chat", async () => {
    save({ ...ON, model: { use: "sonnet" } });
    const text = "Check the advice. Use Opus for this.";
    for (const session of [await answering(text, { "x-studio-client": "cli" }), await answering(text, { "x-studio-session": "1" }), await answering(text, {}, { spoken: true })]) {
      expect(await start(session, "opus")).toMatchObject({ ok: false, error: "ask_model", suggested: "opus", saved: "sonnet" });
    }
    const passedOn = await answering(text);
    kernel.store.prepare("UPDATE brain_messages SET source = 'agent:mason' WHERE session_id = ?").run(passedOn);
    expect(await start(passedOn, "opus")).toMatchObject({ error: "ask_model" });
    // An old row, or one from a writer that sets no mark.
    const unmarked = await answering(text);
    kernel.store.prepare("UPDATE event_queue SET payload_json = json_remove(payload_json, '$.typed') WHERE id = (SELECT queue_id FROM brain_messages WHERE session_id = ?)").run(unmarked);
    expect(await start(unmarked, "opus")).toMatchObject({ error: "ask_model" });
    const started = await start(await answering(text));
    if (!started.ok) throw new Error(started.message);
    expect(lookingRow(kernel.store, started.id)).toMatchObject({ model: "claude-opus-5-6", model_by: "owner" });
  });

  it("takes a fresh thread's first message as the owner's only when the app sent it", async () => {
    save({ ...ON, model: { use: "sonnet" } });
    const fresh = async (headers: Record<string, string>, text?: string): Promise<number> => {
      const thread = await post("/ask", { text: "hello" });
      return sessionFor(await post(`/threads/wright/${thread}/start-fresh`, { summary: "s", ...(text === undefined ? {} : { text }) }, headers));
    };
    const text = "Check the advice. Use Opus for this.";
    for (const headers of [{ "x-studio-client": "cli" }, { "x-studio-session": "1" }] as Record<string, string>[]) {
      expect(await start(await fresh(headers, text), "opus")).toMatchObject({ ok: false, error: "ask_model", suggested: "opus", saved: "sonnet" });
    }
    // The kernel's own words are nobody's typing.
    const own = kernel.store.prepare<[number], string>("SELECT q.payload_json FROM event_queue q JOIN brain_messages m ON m.queue_id = q.id WHERE m.session_id = ?").pluck().get(await fresh({}));
    expect(JSON.parse(own ?? "")).not.toHaveProperty("typed");
    const started = await start(await fresh({}, text));
    if (!started.ok) throw new Error(started.message);
    expect(lookingRow(kernel.store, started.id)).toMatchObject({ model: "claude-opus-5-6", model_by: "owner" });
  });
});

describe("the link", () => {
  it("tells the app through its heartbeat only while a task is on", async () => {
    const beat = (): Promise<unknown> => fetch(`${base}/app/heartbeat`, { method: "POST", headers: auth, body: JSON.stringify({ pid: process.pid }) }).then((r) => r.json());
    expect(await beat()).toEqual({ ok: true });
    expect(await fetch(`${base}/browser/asks`, { headers: auth }).then((r) => r.json())).toEqual({ on: false });
    await begin();
    expect(await beat()).toEqual({ ok: true, browser: true });
    await stopLooking(kernel.store);
    expect(await beat()).toEqual({ ok: true });
  });

  it("refuses a session and the CLI, and an answer nobody waits for", async () => {
    await begin();
    for (const headers of [{ "x-studio-client": "cli" }, { "x-studio-session": "1" }] as Record<string, string>[]) expect((await fetch(`${base}/browser/asks`, { headers: { ...auth, ...headers } })).status).toBe(403);
    expect((await fetch(`${base}/browser/asks`)).status).toBe(401);
    const late = await fetch(`${base}/browser/asks/999`, { method: "POST", headers: auth, body: JSON.stringify({ result: page() }) });
    expect(await late.json()).toEqual({ ok: false });
    expect(countsAsOwnerSeen("POST", "/browser/asks/1", "app")).toBe(false);
  });
});
