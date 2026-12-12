// Thread rollover (the owner, 2026-12-12; `../src/brain/rollover.ts`): past the owner's `thread_rollover_tokens`, a
// chat thread's summary is queued once after the reply that crossed it, and the owner's next message in that thread
// starts a fresh thread from the written summary (Start fresh's records). The size is the session's real context size
// (`session_context`), never the cumulative `model_usage_json`. Handler-level: the event loop with a stub
// `EventSessions` (never the real SDK or a model). Also the reading itself (`../src/sessions/context-size.ts`).
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { threadRolloverTokens } from "../src/agents/settings.js";
import type { LoomwrightSummary } from "../src/brain/context.js";
import { brainMessageHandler } from "../src/brain/handler.js";
import { writeThreadSummary } from "../src/brain/memory.js";
import { getBrainMessage } from "../src/brain/messages.js";
import type { BrainMessageRow } from "../src/brain/messages.js";
import { ROLLED_OVER_EVENT, ROLLOVER_SKIPPED_EVENT, ROLLOVER_SUMMARY_QUEUED_EVENT } from "../src/brain/rollover.js";
import { brainRoutes } from "../src/brain/routes.js";
import { defaultWrightSettingsJson, wrightSettingsPath } from "../src/brain/settings.js";
import { getMessageThread, latestStartedRow, MAX_THREAD_SUMMARY_CHARS, summarizeText, summaryRequestOf, threadIdOf, threadLinks } from "../src/brain/threads.js";
import type { ContributedRouteResponse } from "../src/features/contribution.js";
import { EventLoop } from "../src/loop/loop.js";
import { enqueueEvent } from "../src/loop/queue.js";
import type { EventSessions } from "../src/loop/types.js";
import { SESSION_CONTEXT_EVENT, contextTokensOf, contextWindowOf, latestSessionContext } from "../src/sessions/context-size.js";
import type { SessionHandle, StartSessionParams } from "../src/sessions/index.js";
import { Store } from "../src/store/index.js";
import { flush } from "./session-fakes.js";

const MODEL = "claude-haiku-4-5";
const NOW = new Date("2026-12-12T10:00:00.000Z");
const UNAVAILABLE: LoomwrightSummary = { ok: false, reason: "not_installed (test)" };

let tmp: string;
let dataDir: string;
const stores: Store[] = [];

beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), "studio-thread-rollover-"));
  dataDir = join(tmp, "data");
});

afterEach(() => {
  for (const s of stores.splice(0)) if (s.isOpen) s.close();
  rmSync(tmp, { recursive: true, force: true });
});

function writeWrightSettings(extra: Record<string, unknown>): void {
  const file = wrightSettingsPath(dataDir);
  mkdirSync(join(file, ".."), { recursive: true });
  const settings = JSON.parse(defaultWrightSettingsJson()) as Record<string, unknown>;
  writeFileSync(file, `${JSON.stringify({ ...settings, model: MODEL, ...extra }, null, 2)}\n`);
}

function openStore(): Store {
  const store = new Store({ dataDir });
  stores.push(store);
  return store;
}

async function ask(store: Store, body: unknown): Promise<number> {
  const r = brainRoutes.find((x) => x.method === "POST" && x.path === "/ask");
  if (r === undefined) throw new Error("no POST /ask");
  const res: ContributedRouteResponse = await r.handler({ params: {}, query: {}, body, store, now: () => NOW });
  expect(res.status).toBe(202);
  return (res.body as { message_id: number }).message_id;
}

/**
 * A stub `EventSessions`: each start records its params and a completed session that replies `replies[n]` (default
 * `reply <n>`), and records the session manager's context reading `contexts[n]` (default 1,000 tokens).
 */
function stubSessions(store: Store, opts: { replies?: Record<number, string>; contexts?: Record<number, number> } = {}) {
  const starts: StartSessionParams[] = [];
  const sessions: EventSessions = {
    startSession: async (params) => {
      starts.push(params);
      const n = starts.length;
      const id = Number(store.prepare("INSERT INTO sessions (agent, status, model, sdk_session_id) VALUES (?, 'completed', ?, ?)").run(params.agent, params.model, `sdk-${n}`).lastInsertRowid);
      store
        .prepare("INSERT INTO events (kind, actor, session_id, payload_json) VALUES (?, 'kernel', ?, ?)")
        .run(SESSION_CONTEXT_EVENT, id, JSON.stringify({ tokens: opts.contexts?.[n] ?? 1000, window: 200000, model: params.model }));
      const handle: SessionHandle = { id, sdkSessionId: `sdk-${id}`, pgid: undefined, done: Promise.resolve("completed"), result: Promise.resolve(opts.replies?.[n] ?? `reply ${n}`) };
      return handle;
    },
    resumeSession: async () => {
      throw new Error("unexpected resumeSession");
    },
    getSession: () => undefined,
  };
  return { sessions, starts };
}

async function tick(store: Store, sessions: EventSessions): Promise<void> {
  const handler = brainMessageHandler({ now: () => NOW, timeZone: () => "UTC", loomwright: () => UNAVAILABLE });
  const loop = new EventLoop({ store, handlers: { message: handler }, sessions }, { now: () => NOW });
  await loop.tick();
  await flush();
}

const row = (store: Store, id: number): BrainMessageRow => getBrainMessage(store, id) as BrainMessageRow;
const eventsOf = (store: Store, kind: string): Record<string, unknown>[] =>
  store
    .prepare<[string], string>("SELECT payload_json FROM events WHERE kind = ? ORDER BY id")
    .pluck()
    .all(kind)
    .map((p) => JSON.parse(p) as Record<string, unknown>);
const summaryRequests = (store: Store): number[] =>
  store
    .prepare<[], number>("SELECT id FROM brain_messages ORDER BY id")
    .pluck()
    .all()
    .filter((id) => summaryRequestOf(store, id) !== undefined);

describe("the context reading (session-context)", () => {
  it("is the newest call's input + cache-read + cache-write + output, and the window is the model's own", () => {
    expect(contextTokensOf({ input_tokens: 10, cache_read_input_tokens: 1000, cache_creation_input_tokens: 50, output_tokens: 7 })).toBe(1067);
    expect(contextTokensOf({ input_tokens: 3 })).toBe(3);
    expect(contextTokensOf({ input_tokens: -1, output_tokens: "9", cache_read_input_tokens: Number.NaN })).toBe(0);
    expect(contextTokensOf({})).toBeUndefined();
    expect(contextTokensOf(null)).toBeUndefined();
    expect(contextWindowOf({ "claude-x": { contextWindow: 200000 } }, "claude-x")).toBe(200000);
    expect(contextWindowOf({ "claude-x": { contextWindow: 200000 } }, "claude-y")).toBeNull();
    expect(contextWindowOf(undefined, "claude-x")).toBeNull();
    expect(contextWindowOf(Object.defineProperty({}, "claude-x", { get() { throw new Error("boom"); } }), "claude-x")).toBeNull();
  });

  it("reads a session's newest reading, and none for a session that has none", () => {
    const store = openStore();
    const id = Number(store.prepare("INSERT INTO sessions (agent, status) VALUES ('wright', 'completed')").run().lastInsertRowid);
    expect(latestSessionContext(store, id)).toBeUndefined();
    const add = (payload: string): void => {
      store.prepare("INSERT INTO events (kind, actor, session_id, payload_json) VALUES (?, 'kernel', ?, ?)").run(SESSION_CONTEXT_EVENT, id, payload);
    };
    add(JSON.stringify({ tokens: 10, window: 200000 }));
    add(JSON.stringify({ tokens: 25, window: null }));
    expect(latestSessionContext(store, id)).toMatchObject({ tokens: 25, window: null });
    add("not json");
    expect(latestSessionContext(store, id)).toBeUndefined();
  });
});

describe("thread rollover at the owner's thread_rollover_tokens", () => {
  it("is read from the agent's settings file, unset by default", () => {
    writeWrightSettings({});
    expect(threadRolloverTokens(dataDir, "wright")).toBeNull();
    writeWrightSettings({ thread_rollover_tokens: 120000 });
    expect(threadRolloverTokens(dataDir, "wright")).toBe(120000);
  });

  it("unset: a thread past any size never queues a summary and keeps continuing (invariant 1)", async () => {
    writeWrightSettings({});
    const store = openStore();
    const { sessions, starts } = stubSessions(store, { contexts: { 1: 190000, 2: 195000 } });
    const first = await ask(store, { text: "plan the release" });
    await tick(store, sessions);
    await ask(store, { text: "and the date?", continues: first });
    await tick(store, sessions);
    expect(summaryRequests(store)).toEqual([]);
    expect(eventsOf(store, ROLLOVER_SUMMARY_QUEUED_EVENT)).toEqual([]);
    expect(starts[1]?.continueFrom).toBe(row(store, first).session_id);
  });

  it("below the size: nothing is queued", async () => {
    writeWrightSettings({ thread_rollover_tokens: 50000 });
    const store = openStore();
    const { sessions } = stubSessions(store, { contexts: { 1: 49999 } });
    await ask(store, { text: "plan the release" });
    await tick(store, sessions);
    expect(summaryRequests(store)).toEqual([]);
  });

  it("past the size: queues the thread's summary request once, continuing its newest started row, and writes the reply to the thread's summary file", async () => {
    writeWrightSettings({ thread_rollover_tokens: 50000 });
    const store = openStore();
    const { sessions, starts } = stubSessions(store, { contexts: { 1: 60000, 2: 61000 }, replies: { 2: "## What\nthe release\n## Exact values\nFriday" } });
    const first = await ask(store, { text: "plan the release" });
    await tick(store, sessions);
    const [request] = summaryRequests(store);
    expect(request).toBeDefined();
    const req = row(store, request as number);
    expect(req.text).toBe(summarizeText("wright", first));
    expect(req.source).toBe("ask");
    expect(getMessageThread(store, req.id)).toMatchObject({ thread_id: first, continues: first });
    expect(eventsOf(store, ROLLOVER_SUMMARY_QUEUED_EVENT)).toEqual([{ thread: first, agent: "wright", message_id: req.id, tokens: 60000, limit: 50000 }]);
    // The summary request runs as a continuation of the thread, and its reply is the thread's summary file.
    await tick(store, sessions);
    expect(starts[1]?.continueFrom).toBe(row(store, first).session_id);
    expect(row(store, req.id).status).toBe("replied");
    // Its own reply (past the size too) queues nothing more: once per thread.
    expect(summaryRequests(store)).toEqual([req.id]);
    expect(eventsOf(store, ROLLOVER_SUMMARY_QUEUED_EVENT)).toHaveLength(1);
  });

  it("the owner's next message in the thread starts a fresh thread from the summary, with Start fresh's records", async () => {
    writeWrightSettings({ thread_rollover_tokens: 50000 });
    const store = openStore();
    const { sessions, starts } = stubSessions(store, { contexts: { 1: 60000 }, replies: { 2: "the summary: ship on Friday" } });
    const first = await ask(store, { text: "plan the release" });
    await tick(store, sessions); // the reply, and the summary request queued
    await tick(store, sessions); // the summary written
    const next = await ask(store, { text: "what's left?", continues: first });
    await tick(store, sessions);
    const moved = getMessageThread(store, next);
    expect(moved).toMatchObject({ thread_id: next, continues: null });
    expect(JSON.parse(moved?.references_json ?? "null")).toEqual([{ thread: first, use: "summary" }]);
    expect(threadIdOf(store, next)).toBe(next);
    expect(threadLinks(store, first)?.summarized_into).toBe(next);
    expect(threadLinks(store, next)?.continued_from).toBe(first);
    expect(eventsOf(store, ROLLED_OVER_EVENT)).toEqual([{ thread: first, to: next, agent: "wright", tokens: 60000, limit: 50000 }]);
    // A fresh session, no resume, whose prompt quotes the summary as data.
    const fresh = starts[2];
    expect(fresh?.continueFrom).toBeUndefined();
    expect(fresh?.prompt).toContain("the summary: ship on Friday");
    expect(fresh?.prompt).toContain(`thread:${first}`);
    expect(row(store, next).status).toBe("replied");
  });

  it("a message while the summary file is not there continues the old thread as before (no wait)", async () => {
    writeWrightSettings({ thread_rollover_tokens: 50000 });
    const store = openStore();
    const { sessions, starts } = stubSessions(store, { contexts: { 1: 60000 } });
    const first = await ask(store, { text: "plan the release" });
    await tick(store, sessions); // the reply, then the queued summary request runs and writes the file
    expect(summaryRequests(store)).toHaveLength(1);
    // As if the summary were still being written (or the owner deleted it): no file.
    rmSync(join(dataDir, "memory", "wright", "threads", `${first}.md`), { force: true });
    const next = await ask(store, { text: "and the date?", continues: first });
    await tick(store, sessions);
    expect(getMessageThread(store, next)).toMatchObject({ thread_id: first, continues: first });
    expect(starts.at(-1)?.continueFrom).toBe(row(store, first).session_id);
    expect(eventsOf(store, ROLLED_OVER_EVENT)).toEqual([]);
    // And no second summary request: once per thread.
    expect(summaryRequests(store)).toHaveLength(1);
  });

  it("a summary too large to send is never used: the thread continues and the reason is recorded once", async () => {
    writeWrightSettings({ thread_rollover_tokens: 50000 });
    const store = openStore();
    const { sessions, starts } = stubSessions(store, { contexts: { 1: 60000, 3: 60000 } });
    const first = await ask(store, { text: "plan the release" });
    await tick(store, sessions);
    // The owner wrote a summary file themself, too large to send as one history.
    writeThreadSummary(dataDir, "wright", first, "x".repeat(MAX_THREAD_SUMMARY_CHARS + 50), true);
    const request = summaryRequests(store)[0] as number;
    store.prepare("UPDATE event_queue SET status = 'done' WHERE id = ?").run(row(store, request).queue_id);
    const next = await ask(store, { text: "and the date?", continues: first });
    await tick(store, sessions);
    expect(getMessageThread(store, next)).toMatchObject({ thread_id: first, continues: first });
    expect(starts.at(-1)?.continueFrom).toBe(row(store, first).session_id);
    const skipped = eventsOf(store, ROLLOVER_SKIPPED_EVENT);
    expect(skipped).toHaveLength(1);
    expect(String(skipped[0]?.reason)).toMatch(/^summary_too_large: /);
    expect(threadLinks(store, first)?.summarized_into ?? null).toBeNull();
  });

  it("only the owner's chat messages roll over: a kernel message (a Manager wake's shape) past the size queues nothing", async () => {
    writeWrightSettings({ thread_rollover_tokens: 50000 });
    const store = openStore();
    const { sessions } = stubSessions(store, { contexts: { 1: 90000 } });
    enqueueEvent(store, { kind: "message", payload: { text: "a run event", agent: "wright" } }, NOW);
    await tick(store, sessions);
    expect(summaryRequests(store)).toEqual([]);
  });
});
