// Words the owner adds while Wright is on their request (D280). The real kernel, its real gate, `POST /ask` and
// `POST /messages/:id/add` over its own API; the model is a stand-in.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { HookCallback, HookInput, SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { agentSettingsPath } from "../src/agents/index.js";
import { listApprovals } from "../src/approvals/index.js";
import { defaultWrightSettingsJson } from "../src/brain/index.js";
import { TAKEN_BACK, ensureBrainMessage, getBrainMessage } from "../src/brain/messages.js";
import { threadMessages } from "../src/brain/threads.js";
import * as studioViewModule from "../src/brain/studio-view.js";
import { enqueueEvent } from "../src/loop/queue.js";
import { startKernel } from "../src/kernel.js";
import type { Kernel } from "../src/kernel.js";
import { API_TOKEN_KEYCHAIN_SERVICE } from "../src/api/index.js";
import { liveReplies } from "../src/api/live-replies.js";
import { JOINED_LINES, MAX_JOINS } from "../src/brain/join.js";
import { MAX_MESSAGE_CHARS } from "../src/brain/context.js";
import { ASKS_YES } from "../src/sessions/talk-hold.js";
import { turnActed } from "../src/sessions/turn-acted.js";
import { stubNotifierContributions } from "./notifier-stub.js";
import { fakeMsg, fakeSessions, flush, makePluginDir, stubProvider, promptText } from "./session-fakes.js";
import type { FakeCall } from "./session-fakes.js";

const K = "mcp__kernel__";
const SEARCH = `${K}kernel_email_search`;
const JIRA_READ = `${K}kernel_mcp_r_jira_getissue`;
const JIRA_WRITE = `${K}kernel_mcp_w_jira_addcomment`;
const TASK = `${K}kernel_task_create`;
const success = (text: string): SDKMessage => ({ type: "result", subtype: "success", is_error: false, result: text, modelUsage: {} }) as unknown as SDKMessage;
const stored = (name: string, proxy: string, read_only: boolean) => ({ name, proxy, read_only, description: "", schema: "{}" });

let tmp: string;
let kernel: Kernel;
let fakes: ReturnType<typeof fakeSessions>;
let token: string;
/** The session, by its number, that finds its conversation gone (probe p17's shape). */
let goneAt: number | undefined;

const settings = (over: object = {}): string => {
  const base = JSON.parse(defaultWrightSettingsJson()) as { tool_policy: { allowedTools: string[] } };
  return JSON.stringify({
    ...base,
    model: "claude-haiku-4-5",
    // An owner who lets Wright run a command, write files and browse when typing.
    tool_policy: { ...base.tool_policy, allowedTools: [...base.tool_policy.allowedTools, "Write", "WebFetch"], allowedBashPrefixes: ["git status"] },
    connectors: { gmail: ["email_search", "email_read", "email_draft", "email_send"], jira: ["getIssue", "addComment"] },
    ...over,
  });
};

async function boot(): Promise<void> {
  fakes = fakeSessions({
    script: (call, n) => {
      const id = call.options.sessionId ?? call.options.resume ?? "unknown";
      if (n !== goneAt) return call.stream.push(fakeMsg.init(id));
      call.stream.push({ type: "result", subtype: "error_during_execution", is_error: true, session_id: id, errors: [`No conversation found with session ID: ${id}`], result: "", num_turns: 0, modelUsage: {} } as unknown as SDKMessage);
      call.stream.end();
    },
  });
  const items = new Map<string, string>();
  kernel = await startKernel(
    { dataDir: join(tmp, "data"), env: { PATH: "/usr/bin" }, sessions: { loomwrightPath: makePluginDir(tmp), stopGraceMs: 10 }, contributions: stubNotifierContributions() },
    {
      keychain: { read: (service) => items.get(service) },
      keychainWriter: { add: (service, _account, secret) => void items.set(service, secret) },
      sessionDeps: { ...fakes.deps, homeDir: join(tmp, "home") },
      selectAuthProvider: async () => stubProvider(),
      availableProviderIds: async () => ["api-key"],
      loopDeps: { tickMs: 3_600_000 },
    },
  );
  token = items.get(API_TOKEN_KEYCHAIN_SERVICE) as string;
}

beforeEach(async () => {
  goneAt = undefined;
  for (const method of ["log", "info", "warn", "error"] as const) vi.spyOn(console, method).mockImplementation(() => undefined);
  // One clock for the route, the handler and the gate.
  vi.useFakeTimers({ toFake: ["Date"], now: Date.parse("2026-12-28T10:00:00.000Z") });
  tmp = mkdtempSync(join(tmpdir(), "studio-talk-"));
  mkdirSync(join(tmp, "home"));
  const file = agentSettingsPath(join(tmp, "data"), "wright");
  mkdirSync(join(file, ".."), { recursive: true });
  writeFileSync(file, settings());
  await boot();
  const connect = kernel.store.prepare("INSERT INTO mcp_connections (kind, server_url, status, granted_tools, account_address) VALUES (?, 'https://mcp.example.test/mcp', 'connected', ?, 'owner@example.test')");
  connect.run("gmail", JSON.stringify([stored("email_search", "kernel_email_search", true), stored("email_read", "kernel_email_read", true), stored("email_draft", "kernel_email_draft", false), { ...stored("email_send", "kernel_email_send", false), permission: "https://www.googleapis.com/auth/gmail.compose" }]));
  connect.run("jira", JSON.stringify([stored("getIssue", "kernel_mcp_r_jira_getissue", true), stored("addComment", "kernel_mcp_w_jira_addcomment", false)]));
});
afterEach(async () => {
  await kernel.stop();
  vi.useRealTimers();
  vi.restoreAllMocks();
  rmSync(tmp, { recursive: true, force: true });
});

const post = async (path: string, body: unknown, headers: Record<string, string> = {}): Promise<{ status: number; body: Record<string, unknown> }> => {
  const res = await fetch(`http://127.0.0.1:${kernel.api.port}${path}`, { method: "POST", headers: { Authorization: `Bearer ${token}`, "content-type": "application/json", ...headers }, body: JSON.stringify(body) });
  return { status: res.status, body: (await res.json()) as Record<string, unknown> };
};
const row = (id: number) => getBrainMessage(kernel.store, id);
const promptOf = (call: FakeCall): string => {
  return promptText(call.prompts[0]);
};
/** The next session, once it has started. */
async function next(n: number): Promise<FakeCall> {
  await vi.waitFor(() => expect(fakes.calls.length).toBe(n));
  await flush();
  return fakes.calls.at(-1) as FakeCall;
}
async function ask(body: Record<string, unknown>): Promise<{ readonly id: number; readonly call: FakeCall }> {
  const before = fakes.calls.length;
  const asked = await post("/ask", body);
  expect(asked.status, JSON.stringify(asked.body)).toBe(202);
  const call = await next(before + 1);
  const id = asked.body.message_id as number;
  await vi.waitFor(() => expect(row(id)?.status).toBe("running"));
  return { id, call };
}
const say = (text: string, more: object = {}) => ask({ text, spoken: true, ...more });
const add = (id: number, text: string) => post(`/messages/${id}/add`, { text });
async function use(call: FakeCall, tool: string, input: unknown = {}): Promise<string> {
  const hook = call.options.hooks?.PreToolUse?.[0]?.hooks[0] as HookCallback;
  const event = { hook_event_name: "PreToolUse", tool_name: tool, tool_input: input, tool_use_id: "toolu_1", session_id: "s", transcript_path: "/dev/null", cwd: tmp } as unknown as HookInput;
  const out = (await hook(event, "toolu_1", { signal: new AbortController().signal })) as { hookSpecificOutput: { permissionDecision: string; permissionDecisionReason: string } };
  return `${out.hookSpecificOutput.permissionDecision} ${out.hookSpecificOutput.permissionDecisionReason}`;
}
async function reply(id: number, call: FakeCall, text: string): Promise<void> {
  call.stream.push(success(text));
  call.stream.end();
  await vi.waitFor(() => expect(row(id)).toMatchObject({ status: "replied", reply_text: text }));
}
const session = (id: number) => kernel.store.prepare<[number], { status: string; sdk_session_id: string }>("SELECT status, sdk_session_id FROM sessions WHERE id = ?").get(id);
const reasonOf = (id: number): unknown => JSON.parse(kernel.store.prepare<[number], string>("SELECT payload_json FROM events WHERE session_id = ? AND kind = 'session_status' ORDER BY id DESC LIMIT 1").pluck().get(id) ?? "{}").reason;
const running = async (id: number): Promise<number> => (await vi.waitFor(() => expect(session(row(id)?.session_id as number)?.status).toBe("running")), row(id)?.session_id as number);
const CALL = { title: "Call Ana", state: "todo" };

describe("words added while Wright works", () => {
  it("one message, one answer: the first session ends, and the next one gets both parts in the same conversation", async () => {
    const { id, call } = await say("What is on Thursday?");
    const first = await running(id);
    expect(await use(call, SEARCH)).toBe("allow tool_allowed");
    expect(await add(id, "No, I meant Friday.")).toEqual({ status: 200, body: { message_id: id, text: "What is on Thursday?\nNo, I meant Friday.", restarts: 1 } });
    const second = await next(2);
    await vi.waitFor(() => expect(row(id)).toMatchObject({ status: "running", text: "What is on Thursday?\nNo, I meant Friday." }));
    expect([session(first)?.status, reasonOf(first)]).toEqual(["stopped", "turn_replaced"]);
    expect(second.options.resume).toBe(session(first)?.sdk_session_id);
    expect(promptOf(second)).toContain("What is on Thursday?\nNo, I meant Friday.");
    expect(promptOf(second)).toContain(JOINED_LINES);
    await reply(id, second, "Friday is free.");
    expect(kernel.store.prepare("SELECT count(*) FROM brain_messages").pluck().get()).toBe(1);
    // The next message of the talk goes on from it as from any other.
    const after = await say("And Monday?", { continues: id });
    expect(promptOf(after.call)).not.toContain(JOINED_LINES);
  });

  it("nothing of the stopped answer is left on the screen, and its late end doesn't touch the new one", async () => {
    const { id, call } = await say("What is on Thursday?");
    await running(id);
    call.stream.push({ type: "stream_event", parent_tool_use_id: null, event: { type: "content_block_start" } } as unknown as SDKMessage);
    call.stream.push({ type: "stream_event", parent_tool_use_id: null, event: { type: "content_block_delta", delta: { type: "text_delta", text: "Thursday has" } } } as unknown as SDKMessage);
    await vi.waitFor(() => expect(liveReplies(kernel.store)[0]?.text).toBe("Thursday has"));
    const block = liveReplies(kernel.store)[0]?.block as number;
    await add(id, "I meant Friday.");
    expect(liveReplies(kernel.store)[0]).toMatchObject({ text: "", block: block + 1 });
    const second = await next(2);
    await flush();
    expect(row(id)?.status).toBe("running");
    expect(liveReplies(kernel.store)).toHaveLength(1);
    await reply(id, second, "Friday is free.");
    expect(liveReplies(kernel.store)).toEqual([]);
  });

  it("once the turn did something, it goes on and the words stay the window's", async () => {
    const { id, call } = await say("Write that on Jira.");
    const first = await running(id);
    expect(await use(call, JIRA_WRITE, { body: "Done" })).toMatch(/^deny approval_required/);
    expect(listApprovals(kernel.store, { all: true })).toHaveLength(1);
    expect(await add(id, "And tell Ana.")).toEqual({ status: 409, body: { error: "acted" } });
    expect([session(first)?.status, row(id)?.text]).toEqual(["running", "Write that on Jira."]);
    await reply(id, call, "It waits on a card.");
    expect(fakes.calls).toHaveLength(1);
  });

  it("after it was replaced, the old session can run nothing, however late the call comes", async () => {
    const { id, call } = await say("Check my mail.");
    const first = await running(id);
    // The call and the added words at the same moment, the words first.
    const added = kernel.contributions.routes.find((r) => r.path === "/messages/:id/add");
    const sessions = kernel.sessions;
    const both = added?.handler({ store: kernel.store, params: { id: String(id) }, query: {}, body: { text: "Only from Ana." }, now: () => new Date(), sessions, serialized: (fn: () => Promise<unknown>) => fn() } as never);
    const late = use(call, JIRA_WRITE, { body: "x" });
    expect((await both)?.status).toBe(200);
    expect(await late).toBe("deny turn_replaced");
    expect(await use(call, SEARCH)).toBe("deny turn_replaced");
    expect(listApprovals(kernel.store, { all: true })).toEqual([]);
    expect(turnActed(kernel.store, first)).toBe(true);
  });

  it("and a call that came first wins", async () => {
    const { id, call } = await say("Write that on Jira.");
    await running(id);
    const first = use(call, JIRA_WRITE, { body: "x" });
    const added = add(id, "And tell Ana.");
    expect(await first).toMatch(/^deny approval_required/);
    expect((await added).body).toEqual({ error: "acted" });
  });
});

describe("nothing is lost", () => {
  it("when the conversation turns out to be gone, all of the request is asked in a fresh one, still as one message", async () => {
    goneAt = 2;
    const { id } = await say("What is on Thursday?");
    await running(id);
    await add(id, "I meant Friday.");
    await vi.waitFor(() => expect(row(id)?.status).toBe("queued"));
    await kernel.loop.tick();
    const third = await next(3);
    expect(third.options.resume).toBeUndefined();
    expect(promptOf(third)).toContain("What is on Thursday?\nI meant Friday.");
    await vi.waitFor(() => expect(row(id)?.status).toBe("running"));
    await reply(id, third, "Friday is free.");
    expect(kernel.store.prepare("SELECT count(*) FROM brain_messages").pluck().get()).toBe(1);
  });

  it("when Studio stops right after the words were added, they are answered after it starts again", async () => {
    const { id } = await say("What is on Thursday?");
    await running(id);
    await add(id, "I meant Friday.");
    await kernel.stop();
    const before = fakes.calls.length;
    await boot();
    await kernel.loop.tick();
    // Either the next session had begun and is carried on, or it begins now.
    expect(before).toBeLessThanOrEqual(2);
    if (before === 1) expect(promptOf(await next(1))).toContain("What is on Thursday?\nI meant Friday.");
    expect(row(id)?.text).toBe("What is on Thursday?\nI meant Friday.");
  });
});

describe("added words are never a yes", () => {
  it("a change that waits is forgotten, whatever is added", async () => {
    const asked = await say("Add a task to call Ana");
    await running(asked.id);
    const line = /: «([\s\S]*?)» /.exec(await use(asked.call, TASK, CALL))?.[1] as string;
    expect(line).toContain(ASKS_YES);
    // Held, not done: the request may still change.
    expect((await add(asked.id, "yes")).status).toBe(200);
    const second = await next(2);
    expect(await use(second, TASK, CALL)).toMatch(/^deny talk_read_back/);
  });

  it("a yes with more words before the change ran runs nothing", async () => {
    const asked = await say("Add a task to call Ana");
    await running(asked.id);
    const line = /: «([\s\S]*?)» /.exec(await use(asked.call, TASK, CALL))?.[1] as string;
    await reply(asked.id, asked.call, line);
    const yes = await say("yes", { continues: asked.id, heard: true });
    await running(yes.id);
    expect((await add(yes.id, "please")).status).toBe(200);
    const second = await next(3);
    expect(promptOf(second)).not.toContain('"title":"Call Ana"');
    expect(await use(second, TASK, CALL)).toMatch(/^deny talk_read_back/);
  });

  it("once the yes ran its change, it isn't started again", async () => {
    const asked = await say("Add a task to call Ana");
    await running(asked.id);
    const line = /: «([\s\S]*?)» /.exec(await use(asked.call, TASK, CALL))?.[1] as string;
    await reply(asked.id, asked.call, line);
    const yes = await say("yes", { continues: asked.id, heard: true });
    await running(yes.id);
    expect(await use(yes.call, TASK, CALL)).toBe("allow talk_yes");
    expect((await add(yes.id, "and Bob")).body).toEqual({ error: "acted" });
  });
});

describe("what is refused", () => {
  it(`a request starts again ${MAX_JOINS} times at most`, async () => {
    const { id } = await say("One.");
    for (let n = 1; n <= MAX_JOINS; n += 1) {
      await running(id);
      expect((await add(id, `Part ${n}.`)).body.restarts).toBe(n);
      await next(n + 1);
      await vi.waitFor(() => expect(row(id)?.status).toBe("running"));
    }
    expect((await add(id, "More.")).body).toEqual({ error: "limit" });
    expect(row(id)?.text).toBe("One.\nPart 1.\nPart 2.\nPart 3.");
  });

  it("an answered message, a typed one, a session's call, too many words, and nothing", async () => {
    const typed = await ask({ text: "Typed" });
    expect((await add(typed.id, "x")).body).toEqual({ error: "not_joinable" });
    await reply(typed.id, typed.call, "ok");
    const { id, call } = await say("One.");
    expect((await add(id, "x".repeat(MAX_MESSAGE_CHARS))).body).toEqual({ error: "too_long" });
    expect((await add(id, " ")).status).toBe(400);
    expect((await add(999, "x")).status).toBe(404);
    await reply(id, call, "ok");
    expect((await add(id, "x")).body).toEqual({ error: "answered" });
    const route = kernel.contributions.routes.find((r) => r.path === "/messages/:id/add");
    expect((await route?.handler({ store: kernel.store, params: { id: String(id) }, query: {}, body: { text: "x" }, now: () => new Date(), caller: { client: "session" } } as never))?.status).toBe(403);
  });

  it("an event that only says it joins a message answers none", async () => {
    const { id, call } = await say("One.");
    await reply(id, call, "ok");
    enqueueEvent(kernel.store, { kind: "message", payload: { agent: "wright", text: "Two.", joins: id } }, new Date());
    await kernel.loop.tick();
    await next(2);
    expect(row(id)).toMatchObject({ status: "replied", text: "One." });
  });
});

describe("a message taken back before its answer begins (D322)", () => {
  const take = (id: number, headers: Record<string, string> = {}) => post(`/messages/${id}/take-back`, {}, headers);
  const queueOf = (id: number) => kernel.store.prepare<[number], { status: string }>("SELECT status FROM event_queue WHERE id = ?").get(row(id)?.queue_id as number)?.status;

  it("gives its words and what it answered back, and no session ever starts for it", async () => {
    const first = await ask({ text: "What is due today?" });
    await reply(first.id, first.call, "Two calls.");
    await post("/pause", {});
    const sent = await post("/ask", { text: "Move the first one", continues: first.id });
    const id = sent.body.message_id as number;
    await vi.waitFor(() => expect(row(id)?.status).toBe("parked"));
    expect(await take(id)).toEqual({ status: 200, body: { message_id: id, text: "Move the first one", continues: first.id, references: [] } });
    expect(row(id)).toMatchObject({ status: "failed", detail: TAKEN_BACK });
    expect(queueOf(id)).toBe("done");
    await post("/unpause", {});
    kernel.store.prepare("UPDATE event_queue SET not_before = NULL").run();
    await kernel.loop.tick();
    expect(fakes.calls).toHaveLength(1);
    // What the agent is told of the thread later doesn't hold it either.
    expect(threadMessages(kernel.store, first.id).map((r) => r.id)).toEqual([first.id]);
    expect(kernel.store.prepare("SELECT payload_json FROM events WHERE kind = 'message_taken_back'").pluck().all()).toEqual([JSON.stringify({ message: id, agent: "wright" })]);
    expect((await take(id)).status).toBe(409);
  });

  it("is refused once its answer has begun, and for another's message or a session's call", async () => {
    const { id, call } = await ask({ text: "What is due today?" });
    expect(await take(id)).toMatchObject({ status: 409, body: { error: "already_begun" } });
    expect(row(id)?.status).toBe("running");
    const other = enqueueEvent(kernel.store, { kind: "message", payload: { agent: "wright", text: "x" } });
    const made = ensureBrainMessage(kernel.store, { queueId: other.id, agent: "wright", source: "trigger:1", text: "x" }, new Date());
    expect(await take(made.id)).toMatchObject({ status: 409, body: { error: "not_yours" } });
    // Studio's own words, sent by a button of the thread: nothing to give back.
    await reply(id, call, "Two calls.");
    await post("/pause", {});
    const summary = await post(`/threads/wright/${id}/summarize`, {});
    expect(await take(summary.body.message_id as number)).toMatchObject({ status: 409, body: { error: "not_yours" } });
    // Start fresh with words of the owner's: the old thread already points to it, and can't be started fresh twice.
    const fresh = await post(`/threads/wright/${id}/start-fresh`, { summary: "Two calls are due.", text: "Go on with the second." });
    expect(fresh.status).toBe(202);
    expect(await take(fresh.body.message_id as number)).toMatchObject({ status: 409, body: { error: "not_yours" } });
    expect((await take(9_999)).status).toBe(404);
    expect((await take(0)).status).toBe(400);
  });

  it("a handler that already read it starts nothing", async () => {
    // Taken back in the one gap there is: while the handler reads what the prompt needs, before its start step.
    const view = vi.spyOn(studioViewModule, "studioView").mockImplementationOnce(async (...args) => {
      const waiting = kernel.store.prepare<[], number>("SELECT id FROM brain_messages ORDER BY id DESC LIMIT 1").pluck().get() as number;
      expect((await take(waiting)).status).toBe(200);
      return studioViewModule.studioView(...args);
    });
    const sent = await post("/ask", { text: "Never mind" });
    const id = sent.body.message_id as number;
    await vi.waitFor(() => expect(view).toHaveBeenCalledTimes(2));
    await kernel.loop.tick();
    await flush();
    expect(fakes.calls).toHaveLength(0);
    expect(row(id)).toMatchObject({ status: "failed", detail: TAKEN_BACK, session_id: null });
  });
});
