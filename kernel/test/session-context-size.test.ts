// A session's context size (the owner's thread rollover, 2026-12-12; `../src/sessions/context-size.ts`): at each
// result the session manager records the newest main-loop call's context size with the model's window, then the CLI's
// own count when it answers; a subagent's messages never count, and a compaction the CLI did on its own is recorded. Never the real SDK, a model or a process.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { SESSION_COMPACTED_EVENT, SESSION_CONTEXT_EVENT, latestSessionContext } from "../src/sessions/context-size.js";
import { SessionManager } from "../src/sessions/index.js";
import { Store } from "../src/store/index.js";
import { fakeMsg, fakeSessions, flush, makePluginDir, startParams, stubProvider } from "./session-fakes.js";

let tmp: string;
let store: Store;

beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), "studio-context-size-"));
  store = new Store({ dataDir: join(tmp, "data") });
});

afterEach(() => {
  if (store.isOpen) store.close();
  rmSync(tmp, { recursive: true, force: true });
});

const MODEL = "claude-haiku-4-5";
const assistant = (usage: Record<string, number>, parent: string | null = null): SDKMessage =>
  ({ type: "assistant", parent_tool_use_id: parent, message: { role: "assistant", content: [{ type: "text", text: "…" }], usage } }) as unknown as SDKMessage;
const result = (window: number): SDKMessage =>
  ({ type: "result", subtype: "success", is_error: false, result: "done", modelUsage: { [MODEL]: { inputTokens: 999999, contextWindow: window } } }) as unknown as SDKMessage;
const compacted = (pre: number, post: number): SDKMessage =>
  ({ type: "system", subtype: "compact_boundary", compact_metadata: { trigger: "auto", pre_tokens: pre, post_tokens: post } }) as unknown as SDKMessage;

function setup() {
  const fakes = fakeSessions({ exitOnInputEnd: true });
  const manager = new SessionManager({ store, authProvider: stubProvider(), loomwrightPath: makePluginDir(tmp), stopGraceMs: 10, baseEnv: { PATH: "/usr/bin" } }, fakes.deps);
  return { fakes, manager };
}

const eventsOf = (id: number, kind: string): Record<string, unknown>[] =>
  store
    .prepare<[number, string], string>("SELECT payload_json FROM events WHERE session_id = ? AND kind = ? ORDER BY id")
    .pluck()
    .all(id, kind)
    .map((p) => JSON.parse(p) as Record<string, unknown>);

describe("the session manager records a session's context size", () => {
  it("at the result: the newest main-loop call's usage (not the cumulative modelUsage), with the model's window; a subagent's call never counts", async () => {
    const { fakes, manager } = setup();
    const h = await manager.startSession(startParams(tmp, { model: MODEL }));
    const stream = fakes.calls[0]?.stream;
    if (stream === undefined) throw new Error("no stream");
    stream.push(fakeMsg.init(h.sdkSessionId));
    stream.push(assistant({ input_tokens: 5, cache_read_input_tokens: 1000, cache_creation_input_tokens: 200, output_tokens: 10 }));
    stream.push(assistant({ input_tokens: 2, cache_read_input_tokens: 1210, cache_creation_input_tokens: 40, output_tokens: 30 }));
    stream.push(assistant({ input_tokens: 1, cache_read_input_tokens: 90000, output_tokens: 5 }, "toolu_subagent"));
    stream.push(result(200000));
    expect(await h.done).toBe("completed");
    await flush();
    expect(eventsOf(h.id, SESSION_CONTEXT_EVENT)).toEqual([{ tokens: 1282, window: 200000, model: MODEL, source: "last_call" }]);
    expect(latestSessionContext(store, h.id)).toMatchObject({ tokens: 1282, window: 200000 });
  });

  it("records a compaction the CLI did on its own, and the next reading starts after it", async () => {
    const { fakes, manager } = setup();
    const h = await manager.startSession(startParams(tmp, { model: MODEL }));
    const stream = fakes.calls[0]?.stream;
    if (stream === undefined) throw new Error("no stream");
    stream.push(fakeMsg.init(h.sdkSessionId));
    stream.push(assistant({ input_tokens: 1, cache_read_input_tokens: 150000, output_tokens: 1 }));
    stream.push(compacted(150002, 12000));
    stream.push(assistant({ input_tokens: 1, cache_read_input_tokens: 12000, output_tokens: 99 }));
    stream.push(result(200000));
    expect(await h.done).toBe("completed");
    await flush();
    expect(eventsOf(h.id, SESSION_COMPACTED_EVENT)).toEqual([{ trigger: "auto", pre_tokens: 150002, post_tokens: 12000 }]);
    expect(eventsOf(h.id, SESSION_CONTEXT_EVENT)).toEqual([{ tokens: 12100, window: 200000, model: MODEL, source: "last_call" }]);
  });

  it("then records the CLI's own count (getContextUsage), which the newest reading takes: the per-call usage is short by the newest call's output (probe p19)", async () => {
    const { fakes, manager } = setup();
    const h = await manager.startSession(startParams(tmp, { model: MODEL }));
    const stream = fakes.calls[0]?.stream;
    if (stream === undefined) throw new Error("no stream");
    const asked: number[] = [];
    Object.assign(stream, { getContextUsage: async () => (asked.push(1), { totalTokens: 30275, rawMaxTokens: 200000 }) });
    stream.push(fakeMsg.init(h.sdkSessionId));
    // p19's live shape: a long reply whose own usage reports 3 output tokens.
    stream.push(assistant({ input_tokens: 10, cache_read_input_tokens: 28835, output_tokens: 3 }));
    stream.push(result(200000));
    expect(await h.done).toBe("completed");
    await flush();
    expect(asked).toHaveLength(1);
    expect(eventsOf(h.id, SESSION_CONTEXT_EVENT)).toEqual([
      { tokens: 28848, window: 200000, model: MODEL, source: "last_call" },
      { tokens: 30275, window: 200000, model: MODEL, source: "cli" },
    ]);
    expect(latestSessionContext(store, h.id)?.tokens).toBe(30275);
  });

  it("a CLI count answered after the next turn's result is dropped: it never replaces that newer reading", async () => {
    const { fakes, manager } = setup();
    const h = await manager.startSession(startParams(tmp, { model: MODEL, closeInputOnResult: false }));
    const stream = fakes.calls[0]?.stream;
    if (stream === undefined) throw new Error("no stream");
    const answers: ((v: { totalTokens: number; rawMaxTokens: number }) => void)[] = [];
    Object.assign(stream, { getContextUsage: () => new Promise((resolve) => answers.push(resolve)) });
    stream.push(fakeMsg.init(h.sdkSessionId));
    stream.push(assistant({ input_tokens: 10, output_tokens: 5 }));
    stream.push(result(200000));
    await flush();
    stream.push(assistant({ input_tokens: 50, output_tokens: 5 }));
    stream.push(result(200000));
    await flush();
    // Turn 1's answer arrives after turn 2's result: stale, dropped. Turn 2's answer is kept.
    answers[0]?.({ totalTokens: 20, rawMaxTokens: 200000 });
    await flush();
    answers[1]?.({ totalTokens: 60, rawMaxTokens: 200000 });
    await flush();
    expect(eventsOf(h.id, SESSION_CONTEXT_EVENT).map((e) => [e.source, e.tokens])).toEqual([
      ["last_call", 15],
      ["last_call", 55],
      ["cli", 60],
    ]);
    expect(latestSessionContext(store, h.id)?.tokens).toBe(60);
    stream.end();
    await h.done;
  });

  it("a CLI that refuses the count, or answers nonsense, leaves the per-call reading standing", async () => {
    for (const answer of [() => Promise.reject(new Error("exited")), async () => ({ totalTokens: Number.NaN, rawMaxTokens: 1 })]) {
      const { fakes, manager } = setup();
      const h = await manager.startSession(startParams(tmp, { model: MODEL }));
      const stream = fakes.calls[0]?.stream;
      if (stream === undefined) throw new Error("no stream");
      Object.assign(stream, { getContextUsage: answer });
      stream.push(fakeMsg.init(h.sdkSessionId));
      stream.push(assistant({ input_tokens: 5, output_tokens: 5 }));
      stream.push(result(200000));
      expect(await h.done).toBe("completed");
      await flush();
      expect(eventsOf(h.id, SESSION_CONTEXT_EVENT)).toEqual([{ tokens: 10, window: 200000, model: MODEL, source: "last_call" }]);
    }
  });

  it("a result with no call usage records nothing (never a guessed size)", async () => {
    const { fakes, manager } = setup();
    const h = await manager.startSession(startParams(tmp, { model: MODEL }));
    const stream = fakes.calls[0]?.stream;
    if (stream === undefined) throw new Error("no stream");
    stream.push(fakeMsg.init(h.sdkSessionId));
    stream.push({ type: "assistant", parent_tool_use_id: null, message: { role: "assistant", content: [] } } as unknown as SDKMessage);
    stream.push(result(200000));
    expect(await h.done).toBe("completed");
    await flush();
    expect(eventsOf(h.id, SESSION_CONTEXT_EVENT)).toEqual([]);
  });
});
