// @vitest-environment jsdom
// What a talk does with words: what is sent, what "stop" does, and what ends it. The microphone and the kernel are stand-ins.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ApiResult, AskBody, BrainMessage, StudioBridge, TalkEvent, TalkStart } from "../api/contract";
import { fakeBridge, ok } from "../store/fake-bridge";
import { NOT_FOR_WRIGHT, QUIET_MS, Talk, afterStop, isStop } from "./talk";

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

function setup(answer: TalkStart = "started") {
  const fake = fakeBridge();
  let hear: (event: TalkEvent) => void = () => undefined;
  const mic = { starts: 0, stops: 0 };
  const rows = new Map<number, Partial<BrainMessage>>();
  const refusals: ApiResult<unknown>[] = [];
  const kept: string[] = [];
  const bridge: StudioBridge = {
    ...fake.bridge,
    talk: {
      start: async () => ((mic.starts += 1), answer),
      stop: async () => void (mic.stops += 1),
      onEvent: (listener) => ((hear = listener), () => undefined),
    },
  };
  fake.route("POST /ask", () => {
    const refused = refusals.shift();
    if (refused !== undefined) return refused;
    const id = rows.size + 1;
    rows.set(id, { id, status: "running", session_id: 100 + id, reply_text: null });
    return ok({ message_id: id, queue_id: id });
  });
  fake.route("GET /messages/:id", (req) => ok(rows.get(Number(req.params?.id))));
  fake.route("POST /sessions/:id/stop", () => ok({ id: 1, status: "stopped", reason: "owner_stop" }));
  const talk = new Talk({ api: bridge, place: () => ({ screen: "approvals" }), keep: (w) => void kept.push(w) });
  const settle = (ms = 0): Promise<unknown> => vi.advanceTimersByTimeAsync(ms);
  return {
    talk,
    mic,
    refusals,
    kept,
    settle,
    hear: async (event: TalkEvent) => (hear(event), settle()),
    /** Words as the Mac hears them: live first, then the finished turn. */
    say: async (text: string) => (hear({ t: "live", text }), hear({ t: "turn", text }), settle()),
    reply: async (id: number, part: Partial<BrainMessage>) => (rows.set(id, { ...rows.get(id), ...part }), settle(800)),
    rows,
    asks: () => fake.requestsTo("POST /ask").map((r) => r.req.body as AskBody),
    stops: () => fake.requestsTo("POST /sessions/:id/stop").map((r) => r.req.params?.id),
  };
}
async function talking() {
  const t = setup();
  await t.talk.start();
  await t.hear({ t: "ready" });
  return t;
}

describe("stop", () => {
  it.each(["Stop.", "stop", "Stop stop stop", "Okay, stop.", "Please stop", "No, wait, stop.", "Stop talking", "Wright, stop", "Can you stop, please?"])("%j is only stop", (text) => {
    expect(isStop(text)).toBe(true);
    expect(afterStop(text)).toBe("");
  });

  it.each(["Stop lane 34", "Did the Supervisor stop, or is it still working?", "Don't stop", "Do not stop", "What happens when I stop a run?", "wait", ""])("%j is not", (text) => {
    expect(isStop(text)).toBe(false);
    expect(afterStop(text)).toBe(text);
  });

  it("only what follows it goes on", () => {
    expect(afterStop("Tell me about lane three. Stop. What is waiting on me?")).toBe("What is waiting on me?");
    expect(afterStop("Stop, show me the approvals")).toBe("show me the approvals");
    expect(afterStop("What is running? Stop. Thank you.")).toBe("");
  });

  it("said while Wright works, it stops the answer as it is heard, and is never sent", async () => {
    const t = await talking();
    await t.say("What is running?");
    await t.hear({ t: "live", text: "stop" });
    expect(t.stops()).toEqual([101]);
    expect(t.talk.snapshot()).toMatchObject({ phase: "on", live: "", working: null, last: { kind: "stopped" } });
    await t.hear({ t: "live", text: "Stop. Stop." });
    await t.hear({ t: "turn", text: "Stop. Stop." });
    await t.settle(10_000);
    expect(t.stops()).toEqual([101]);
    expect(t.asks()).toHaveLength(1);
    expect(t.talk.snapshot()).toMatchObject({ phase: "on", working: null, waiting: "", last: { kind: "stopped" } });
    await t.say("What is waiting on me?");
    expect(t.asks().at(-1)?.text).toBe("What is waiting on me?");
  });

  it("drops what waited, and reaches an answer whose session hadn't begun", async () => {
    const t = await talking();
    await t.say("What is running?");
    t.rows.set(1, { id: 1, status: "queued", session_id: null });
    await t.say("And the budget?");
    expect(t.talk.snapshot().waiting).toBe("And the budget?");
    await t.say("Stop.");
    expect([t.talk.snapshot().waiting, t.stops()]).toEqual(["", []]);
    await t.reply(1, { status: "running", session_id: 7 });
    expect(t.stops()).toEqual([7]);
    expect(t.asks()).toHaveLength(1);
  });

  it("with nothing to stop, it still sends nothing", async () => {
    const t = await talking();
    await t.say("Stop.");
    await t.settle(5_000);
    expect([t.asks(), t.stops()]).toEqual([[], []]);
  });
});

describe("what is sent", () => {
  it("a turn is a spoken message with what is open; the next one continues it", async () => {
    const t = await talking();
    await t.say("Explain this card.");
    expect(t.asks()).toEqual([{ text: "Explain this card.", agent: "wright", place: { screen: "approvals" }, spoken: true }]);
    await t.reply(1, { status: "replied", reply_text: "It asks you to allow a merge." });
    expect(t.talk.snapshot()).toMatchObject({ working: null, last: { kind: "answer", text: "It asks you to allow a merge." } });
    await t.say("Which one is oldest?");
    expect(t.asks()[1]).toMatchObject({ text: "Which one is oldest?", continues: 1 });
  });

  it("live words, noise and an unfinished sentence send nothing", async () => {
    const t = await talking();
    await t.hear({ t: "live", text: "Compare it with" });
    await t.hear({ t: "thinking" });
    expect(t.talk.snapshot()).toMatchObject({ live: "Compare it with", thinking: true });
    await t.hear({ t: "noise" });
    expect(t.talk.snapshot()).toMatchObject({ live: "", thinking: false });
    expect(t.asks()).toEqual([]);
  });

  it("what is said while Wright works goes as one message when the answer is in", async () => {
    const t = await talking();
    await t.say("What is running?");
    await t.say("In the garden project.");
    await t.say("Only lanes.");
    expect(t.asks()).toHaveLength(1);
    await t.reply(1, { status: "replied", reply_text: "Two." });
    expect(t.asks().map((a) => a.text)).toEqual(["What is running?", "In the garden project. Only lanes."]);
  });

  it("words that weren't for Wright get a line, not an answer", async () => {
    const t = await talking();
    await t.say("Do you want tea?");
    await t.reply(1, { status: "replied", reply_text: ` ${NOT_FOR_WRIGHT}\n` });
    expect(t.talk.snapshot().last).toEqual({ kind: "not-for-wright", text: "Do you want tea?" });
    expect(readFileSync(join(import.meta.dirname, "../../../kernel/src/brain/spoken.ts"), "utf8")).toContain(`NOT_FOR_WRIGHT = ${JSON.stringify(NOT_FOR_WRIGHT)}`);
  });

  it("an answer that belongs to an ended talk changes nothing in the next", async () => {
    const t = await talking();
    await t.say("What is running?");
    t.talk.stop();
    await t.talk.start();
    await t.hear({ t: "ready" });
    await t.reply(1, { status: "replied", reply_text: "Two." });
    expect(t.talk.snapshot()).toMatchObject({ last: null, working: null });
    await t.say("Hello?");
    expect(t.asks()[1]).not.toHaveProperty("continues");
  });
});

describe("when it doesn't arrive", () => {
  const down: ApiResult<unknown> = { ok: false, status: 0, connection: { state: "unreachable", reason: "connection_failed" } };

  it("tries again, then goes on", async () => {
    const t = await talking();
    t.refusals.push(down);
    await t.say("What is running?");
    expect(t.talk.snapshot()).toMatchObject({ retrying: true, working: { text: "What is running?", id: null } });
    await t.settle(2_000);
    expect(t.talk.snapshot()).toMatchObject({ retrying: false, working: { id: 1 } });
    expect(t.kept).toEqual([]);
  });

  it("still failing, the talk ends and every word waits in the message box", async () => {
    const t = await talking();
    t.refusals.push(down, down, down);
    await t.say("What is running?");
    await t.say("And the budget?");
    await t.settle(8_000);
    expect(t.talk.snapshot()).toMatchObject({ phase: "off", problem: "unsent" });
    expect(t.mic.stops).toBe(1);
    expect(t.kept).toEqual(["What is running? And the budget?"]);
  });

  it("the kill switch ends it at once", async () => {
    const t = await talking();
    t.refusals.push({ ok: false, status: 409, body: { error: "kill_switch_engaged" } });
    await t.say("What is running?");
    expect(t.talk.snapshot()).toMatchObject({ phase: "off", problem: "killed" });
    expect([t.mic.stops, t.kept]).toEqual([1, ["What is running?"]]);
  });

  it("a conversation that can't be continued starts a fresh one", async () => {
    const t = await talking();
    await t.say("One.");
    await t.reply(1, { status: "replied", reply_text: "Yes." });
    t.refusals.push({ ok: false, status: 409, body: { error: "history_too_large" } });
    await t.say("Two.");
    expect(t.asks().slice(1).map((a) => a.continues)).toEqual([1, undefined]);
  });

  it("a limit ends the talk; an answer that failed doesn't", async () => {
    const t = await talking();
    await t.say("One.");
    await t.reply(1, { status: "failed" });
    expect(t.talk.snapshot()).toMatchObject({ phase: "on", last: { kind: "failed" } });
    await t.say("Two.");
    await t.reply(2, { status: "parked" });
    expect(t.talk.snapshot()).toMatchObject({ phase: "off", problem: "waits" });
    expect(t.mic.stops).toBe(1);
  });
});

describe("starting and ending", () => {
  it("End talk closes the microphone and ignores what still arrives", async () => {
    const t = await talking();
    await t.hear({ t: "live", text: "What is" });
    t.talk.stop();
    await t.hear({ t: "turn", text: "What is running?" });
    expect(t.talk.snapshot()).toMatchObject({ phase: "off", problem: null, live: "" });
    expect([t.mic.stops, t.asks(), t.kept]).toEqual([1, [], []]);
  });

  it.each(["older", "missing", "refused", "blocked", "none", "restart", "unknown"] as const)("%s is said, and there is no talk", async (why) => {
    const t = setup(why);
    await t.talk.start();
    expect(t.talk.snapshot()).toMatchObject({ phase: "off", problem: why });
    t.talk.dismiss();
    expect(t.talk.snapshot().problem).toBeNull();
  });

  it("macOS's question comes first, and is no problem", async () => {
    const t = setup("ask");
    await t.talk.start();
    expect(t.talk.snapshot()).toMatchObject({ phase: "off", problem: null, asking: true });
    t.talk.dismiss();
    expect(t.talk.snapshot().asking).toBe(false);
  });

  it.each(["locked", "asleep", "longest", "files", "permission", "sound", "broken"] as const)("%s from the main process ends it with its reason", async (why) => {
    const t = await talking();
    await t.hear({ t: "ended", why });
    expect(t.talk.snapshot()).toMatchObject({ phase: "off", problem: why });
  });

  it("two quiet minutes end it; the time Wright works doesn't count, and noise doesn't help", async () => {
    const t = await talking();
    await t.say("What is running?");
    await t.settle(QUIET_MS * 2);
    expect(t.talk.snapshot().phase).toBe("on");
    await t.reply(1, { status: "replied", reply_text: "Two." });
    await t.settle(QUIET_MS / 2);
    await t.hear({ t: "level", n: 4 });
    await t.hear({ t: "noise" });
    await t.settle(QUIET_MS / 2);
    expect(t.talk.snapshot()).toMatchObject({ phase: "off", problem: "quiet" });
    expect(t.mic.stops).toBe(1);
  });
});
