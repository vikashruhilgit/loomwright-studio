// Replies as they are written (D216): the session manager passes on each piece of the session's own text and nothing
// else, and only when asked; the feed sends the pieces to the windows. Never the real SDK, a model or a process.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { LIVE_REPLY_MAX_CHARS, endLiveReply, liveReplies, writeLiveReply } from "../src/api/live-replies.js";
import { SessionManager } from "../src/sessions/index.js";
import type { StartSessionParams } from "../src/sessions/index.js";
import { Store } from "../src/store/index.js";
import { fakeMsg, fakeSessions, flush, makePluginDir, startParams, stubProvider } from "./session-fakes.js";

let tmp: string;
let store: Store;
beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), "studio-live-replies-"));
  store = new Store({ dataDir: join(tmp, "data") });
});
afterEach(() => {
  if (store.isOpen) store.close();
  rmSync(tmp, { recursive: true, force: true });
});

// The shapes probe p26 recorded from the real CLI.
const stream = (event: unknown, parent: string | null = null): SDKMessage => ({ type: "stream_event", event, parent_tool_use_id: parent }) as unknown as SDKMessage;
const block = (type = "text", parent: string | null = null): SDKMessage => stream({ type: "content_block_start", index: 0, content_block: { type } }, parent);
const piece = (text: string, parent: string | null = null): SDKMessage => stream({ type: "content_block_delta", index: 0, delta: { type: "text_delta", text } }, parent);
const stop = (parent: string | null = null): SDKMessage => stream({ type: "content_block_stop", index: 0 }, parent);
const success = (text: string): SDKMessage => ({ type: "result", subtype: "success", is_error: false, result: text, modelUsage: {} }) as unknown as SDKMessage;

async function run(messages: readonly SDKMessage[], onText: StartSessionParams["onText"]) {
  const fakes = fakeSessions({ exitOnInputEnd: true });
  const seen: string[] = [];
  const observe = (_id: number, m: SDKMessage): void => void seen.push(m.type);
  const manager = new SessionManager({ store, authProvider: stubProvider(), loomwrightPath: makePluginDir(tmp), stopGraceMs: 10, baseEnv: { PATH: "/usr/bin" }, onMessage: observe, onOutput: observe }, fakes.deps);
  const h = await manager.startSession(startParams(tmp, onText === undefined ? {} : { onText }));
  const call = fakes.calls[0];
  if (call === undefined) throw new Error("no session");
  for (const m of [fakeMsg.init(h.sdkSessionId), ...messages, success("done")]) call.stream.push(m);
  const status = await h.done;
  await flush();
  return { options: call.options, seen, status, result: await h.result };
}

describe("the session manager's onText", () => {
  it("gets the session's own text, a new block marked fresh; never a subagent's text, the thinking or a tool's input", async () => {
    const got: [string, boolean][] = [];
    let ended = 0;
    const { options, seen, status, result } = await run(
      [
        block("thinking"),
        stream({ type: "content_block_delta", index: 0, delta: { type: "thinking_delta", thinking: "secret" } }),
        block(),
        piece("Let me "),
        block("text", "toolu_1"),
        piece("subagent", "toolu_1"),
        piece("look."),
        block("tool_use"),
        stream({ type: "content_block_delta", index: 1, delta: { type: "input_json_delta", partial_json: "{}" } }),
        block(),
        piece("Three lanes."),
        stop("toolu_1"),
        stop(),
        block("tool_use"),
        stop(),
      ],
      (text, fresh, whole) => void (whole === true ? (ended += 1) : got.push([text, fresh])),
    );
    expect(options.includePartialMessages).toBe(true);
    expect(got).toEqual([["Let me ", true], ["look.", false], ["Three lanes.", true]]);
    expect(ended, "only the end of its own text is told").toBe(1);
    expect(seen, "no observer, the budget among them, sees a piece").not.toContain("stream_event");
    expect([status, result]).toEqual(["completed", "done"]);
  });

  it("is asked for only when given: any other session launches as before", async () => {
    const { options, status } = await run([], undefined);
    expect("includePartialMessages" in options).toBe(false);
    expect(status).toBe("completed");
  });

  it("one that throws is dropped, and the session goes on", async () => {
    let calls = 0;
    const { status, result } = await run([block(), piece("a"), piece("b")], () => {
      calls += 1;
      throw new Error("no");
    });
    expect([calls, status, result]).toEqual([1, "completed", "done"]);
  });
});

describe("the text kept for the windows", () => {
  it("grows, starts again on a fresh piece, stops at its limit, and goes when the reply ends", () => {
    writeLiveReply(store, 5, "wright", "Let me ", true);
    writeLiveReply(store, 5, "wright", "look.", false);
    expect(liveReplies(store)).toEqual([{ messageId: 5, agent: "wright", block: 1, text: "Let me look.", whole: false }]);
    writeLiveReply(store, 5, "wright", "", false, true);
    expect(liveReplies(store)).toEqual([{ messageId: 5, agent: "wright", block: 1, text: "Let me look.", whole: true }]);
    writeLiveReply(store, 5, "wright", "x".repeat(LIVE_REPLY_MAX_CHARS + 9), true);
    writeLiveReply(store, 5, "wright", "more", false);
    expect(liveReplies(store)[0]).toMatchObject({ block: 2, text: "x".repeat(LIVE_REPLY_MAX_CHARS), whole: false });
    endLiveReply(store, 5);
    expect(liveReplies(store)).toEqual([]);
  });
});
