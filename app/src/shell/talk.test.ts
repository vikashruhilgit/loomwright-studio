// @vitest-environment jsdom
// What a talk does with words: what is sent, what "stop" does, and what ends it. The microphone and the kernel are stand-ins.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ApiResult, AskBody, BrainMessage, StudioBridge, TalkEvent, TalkSpeak, TalkStart } from "../api/contract";
import { fakeBridge, ok } from "../store/fake-bridge";
import CASES from "../../listener/tests/stop-cases.json";
import { CHECKING, STILL_CHECKING, isNicety, plainlyAsks } from "./meant";
import { ASKS_YES } from "./spoken";
import { CHECKING_MS, NOT_FOR_WRIGHT, QUIET_MS, STILL_MS, Talk, afterStop, isStop } from "./talk";

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

function setup(answer: TalkStart = "started") {
  const fake = fakeBridge();
  let hear: (event: TalkEvent) => void = () => undefined;
  const mic = { starts: 0, stops: 0 };
  const rows = new Map<number, Partial<BrainMessage>>();
  const refusals: ApiResult<unknown>[] = [];
  const kept: string[] = [];
  const spoken: TalkSpeak[] = [];
  /** What Wright has written so far, as the live store holds it. */
  const written = new Map<number, { text: string; whole: boolean }>();
  const readers = new Set<() => void>();
  /** Sessions that have begun to look something up. */
  const looked = new Set<number>();
  const bridge: StudioBridge = {
    ...fake.bridge,
    talk: {
      start: async () => ((mic.starts += 1), answer),
      stop: async () => void (mic.stops += 1),
      speak: async (part) => void spoken.push(part),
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
  const talk = new Talk({
    api: bridge,
    reply: { text: (id) => written.get(id)?.text, whole: (id) => written.get(id)?.whole === true, subscribe: (l) => (readers.add(l), () => void readers.delete(l)) },
    looking: (session) => looked.has(session), place: () => ({ screen: "approvals" }), keep: (w) => void kept.push(w),
  });
  const settle = (ms = 0): Promise<unknown> => vi.advanceTimersByTimeAsync(ms);
  return {
    talk,
    mic,
    refusals,
    kept,
    settle,
    spoken,
    readers,
    looked,
    /** What the voice was given of each answer, in order. */
    said: () => spoken.flatMap((s) => (s.t === "say" ? [`${s.n}.${s.i} ${s.text}`] : [])),
    write: async (id: number, text: string, whole = false) => (written.set(id, { text, whole }), readers.forEach((l) => l()), settle()),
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
  // The listening helper decides by the same rule, and is tested with the same cases.
  it.each(CASES.stop)("%j is only stop", (text) => {
    expect(isStop(text)).toBe(true);
    expect(afterStop(text)).toBe("");
  });

  it.each([...CASES.not, ""])("%j is not", (text) => {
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
    expect(t.talk.snapshot().last).toEqual({ kind: "not-for-wright", text: "Do you want tea?", dropped: false });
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

describe("the voice", () => {
  it("is given each sentence as soon as it is whole, before the session has ended", async () => {
    const t = await talking();
    await t.say("What is running?");
    await t.write(1, "Two lanes are");
    expect(t.said()).toEqual([]);
    await t.write(1, "Two lanes are running. One");
    expect(t.said()).toEqual(["1.0 Two lanes are running."]);
    expect(t.talk.snapshot()).toMatchObject({ working: { id: 1 }, answer: { says: ["Two lanes are running."] } });
    await t.write(1, "Two lanes are running. One waits for you.", true);
    expect(t.said()).toEqual(["1.0 Two lanes are running.", "1.1 One waits for you."]);
    await t.reply(1, { status: "replied", reply_text: "Two lanes are running. One waits for you." });
    expect(t.said()).toHaveLength(2);
    expect(t.spoken.at(-1)).toEqual({ t: "end", n: 1 });
    expect(t.readers.size).toBe(0);
  });

  it("says a text written before a tool call, then the one after it", async () => {
    const t = await talking();
    await t.say("What is running?");
    await t.write(1, "Let me look.", true);
    await t.write(1, "Two lanes.", true);
    await t.reply(1, { status: "replied", reply_text: "Two lanes." });
    expect(t.said()).toEqual(["1.0 Let me look.", "1.1 Two lanes."]);
  });

  it("says all of an answer the feed didn't bring, and nothing of one that wasn't for it", async () => {
    const t = await talking();
    await t.say("What is running?");
    await t.reply(1, { status: "replied", reply_text: "Two lanes. No more." });
    expect(t.said()).toEqual(["1.0 Two lanes.", "1.1 No more."]);
    await t.hear({ t: "voice", s: "done", n: 1 });
    await t.say("Do you want tea?");
    await t.write(2, "[not for");
    await t.write(2, NOT_FOR_WRIGHT, true);
    await t.reply(2, { status: "replied", reply_text: NOT_FOR_WRIGHT });
    expect(t.said()).toHaveLength(2);
  });

  it("\"stop\" ends it before anything is asked of the kernel, and nothing more of that answer is said", async () => {
    const t = await talking();
    await t.say("What is running?");
    await t.write(1, "Two lanes. ");
    await t.hear({ t: "voice", s: "on", n: 1, i: 0 });
    await t.hear({ t: "live", text: "Stop" });
    expect(t.spoken.at(-1)).toEqual({ t: "hush", n: 1 });
    const given = t.spoken.length;
    await t.write(1, "Two lanes. One waits.", true);
    await t.hear({ t: "turn", text: "Stop" });
    await t.reply(1, { status: "replied", reply_text: "Two lanes. One waits." });
    expect(t.spoken).toHaveLength(given);
    expect([t.asks().length, t.talk.snapshot().answer]).toEqual([1, null]);
  });

  it("a word first heard as \"stop\" that settles as another is still not sent; a question after it is", async () => {
    const t = await talking();
    await t.hear({ t: "live", text: "Stop" });
    await t.hear({ t: "turn", text: "Top." });
    expect(t.asks()).toEqual([]);
    await t.hear({ t: "live", text: "Stop" });
    await t.hear({ t: "turn", text: "Stop. What is waiting?" });
    expect(t.asks().map((a) => a.text)).toEqual(["What is waiting?"]);
  });

  it("a new question ends what is still being said, and the next answer is its own", async () => {
    const t = await talking();
    await t.say("What is running?");
    await t.reply(1, { status: "replied", reply_text: "Two lanes." });
    await t.hear({ t: "voice", s: "on", n: 1, i: 0 });
    await t.say("And the budget?");
    expect(t.spoken.at(-1)).toEqual({ t: "hush", n: 1 });
    await t.hear({ t: "voice", s: "cut", n: 1 });
    expect(t.talk.snapshot().answer).toBeNull();
    await t.write(2, "Half is left.", true);
    expect(t.said().at(-1)).toBe("2.0 Half is left.");
  });

  it("the quiet minutes start when it has finished", async () => {
    const t = await talking();
    await t.say("What is running?");
    await t.reply(1, { status: "replied", reply_text: "Two lanes." });
    await t.hear({ t: "voice", s: "on", n: 1, i: 0 });
    await t.settle(QUIET_MS * 2);
    expect(t.talk.snapshot().phase).toBe("on");
    await t.hear({ t: "voice", s: "done", n: 1 });
    await t.settle(QUIET_MS);
    expect(t.talk.snapshot()).toMatchObject({ phase: "off", problem: "quiet" });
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

describe("a yes counts only for an answer heard to its end", () => {
  const READ_BACK = `This is what I understood: add a task called “Call Ana”. ${ASKS_YES}`;
  /** Wright has read a change back; the voice was told to say its two sentences. */
  async function readBack() {
    const t = await talking();
    await t.say("Add a task to call Ana");
    await t.reply(1, { status: "replied", reply_text: READ_BACK });
    return t;
  }

  it("said once all of it was heard, or during its last sentence", async () => {
    const t = await readBack();
    await t.hear({ t: "voice", s: "on", n: 1, i: 0 });
    await t.hear({ t: "voice", s: "on", n: 1, i: 1 });
    await t.hear({ t: "voice", s: "done", n: 1 });
    await t.say("Yes");
    expect(t.asks().at(-1)).toMatchObject({ text: "Yes", spoken: true, continues: 1, heard: true });

    const cut = await readBack();
    await cut.hear({ t: "voice", s: "on", n: 1, i: 1 });
    await cut.hear({ t: "voice", s: "cut", n: 1 });
    await cut.say("Yes please");
    expect(cut.asks().at(-1)).toMatchObject({ heard: true });
  });

  it("not before that, not when this Mac's voice failed, and not joined to other words", async () => {
    const early = await readBack();
    await early.say("Yes");
    expect(early.asks().at(-1)).toMatchObject({ text: "Yes", continues: 1 });
    expect(early.asks().at(-1)).not.toHaveProperty("heard");

    const cut = await readBack();
    await cut.hear({ t: "voice", s: "on", n: 1, i: 0 });
    await cut.hear({ t: "voice", s: "cut", n: 1 });
    await cut.say("Yes");
    expect(cut.asks().at(-1)).not.toHaveProperty("heard");

    const mute = await readBack();
    await mute.hear({ t: "voice", s: "failed", n: 1 });
    await mute.say("Yes");
    expect(mute.asks().at(-1)).not.toHaveProperty("heard");

    // Said while Wright still wrote, over a sentence that turned out not to be the last.
    const more = await talking();
    await more.say("Add a task");
    await more.write(1, "Let me look. ");
    await more.hear({ t: "voice", s: "on", n: 1, i: 0 });
    await more.say("Yes");
    await more.reply(1, { status: "replied", reply_text: `Let me look. ${READ_BACK}` });
    expect(more.asks().at(-1)).toMatchObject({ text: "Yes", continues: 1 });
    expect(more.asks().at(-1)).not.toHaveProperty("heard");
  });

  it("the question is the kernel's own", () => {
    expect(readFileSync(join(import.meta.dirname, "../../../kernel/src/sessions/talk-hold.ts"), "utf8")).toContain(`ASKS_YES = ${JSON.stringify(ASKS_YES)}`);
  });
});

describe("\"Let me check.\"", () => {
  const lines = (t: Awaited<ReturnType<typeof talking>>): string[] => t.spoken.flatMap((p) => (p.t === "say" && [...CHECKING, ...STILL_CHECKING].some((l) => l === p.text) ? [p.text] : []));

  it("is said by Studio when a plain question has no answer after a moment, and is no part of the answer", async () => {
    const t = await talking();
    await t.say("Can you check my email?");
    await t.settle(CHECKING_MS - 300);
    expect(t.spoken.filter((p) => p.t === "say")).toEqual([]);
    await t.settle(600);
    expect(t.spoken.slice(-2)).toEqual([{ t: "say", n: 1, i: 0, text: CHECKING[0] }, { t: "end", n: 1 }]);
    expect(t.talk.snapshot()).toMatchObject({ working: { id: 1 }, answer: null });
    // The answer waits for its end, and has the next number.
    await t.hear({ t: "voice", s: "on", n: 1, i: 0 });
    await t.write(1, "Two new ones. ");
    expect(lines(t)).toEqual([CHECKING[0]]);
    expect(t.said()).toHaveLength(1);
    await t.hear({ t: "voice", s: "done", n: 1 });
    expect(t.said().at(-1)).toBe("2.0 Two new ones.");
    expect(t.talk.snapshot().answer).toEqual({ says: ["Two new ones."], at: null, over: null });
    expect(t.asks()).toHaveLength(1);
  });

  it("a quick answer comes without it", async () => {
    const t = await talking();
    await t.say("Can you check my email?");
    await t.settle(CHECKING_MS - 300);
    await t.write(1, "Two new ones. ");
    await t.settle(STILL_MS * 2);
    expect(lines(t)).toEqual([]);
  });

  it("other words wait until Wright has begun to look something up; a chat with somebody else never gets it", async () => {
    const t = await talking();
    await t.say("Did you put the milk back?");
    await t.settle(4_000);
    expect(lines(t)).toEqual([]);
    await t.reply(1, { status: "replied", reply_text: NOT_FOR_WRIGHT });
    await t.say("And the one from yesterday?");
    await t.settle(5_000);
    expect(lines(t)).toEqual([]);
    t.looked.add(102);
    await t.settle(300);
    expect(lines(t)).toHaveLength(1);
  });

  it("comes once more when it takes long, in other words, and no more than that", async () => {
    const t = await talking();
    await t.say("What is in my inbox?");
    await t.settle(CHECKING_MS + 300);
    await t.hear({ t: "voice", s: "done", n: 1 });
    await t.settle(STILL_MS - 1_000);
    expect(lines(t)).toHaveLength(1);
    await t.settle(1_300);
    expect(lines(t)).toEqual([CHECKING[0], STILL_CHECKING[0]]);
    await t.settle(60_000);
    expect(lines(t)).toHaveLength(2);
    await t.reply(1, { status: "replied", reply_text: "Nothing new." });
    expect(t.said().at(-1)).toBe("3.0 Nothing new.");
    await t.say("And my calendar?");
    await t.settle(CHECKING_MS + 300);
    expect(lines(t).at(-1)).toBe(CHECKING[1]);
  });

  it("nothing of it is said when the answer is there first", async () => {
    const t = await talking();
    await t.say("What is in my inbox?");
    await t.settle(CHECKING_MS + 300);
    await t.write(1, "Nothing new. ");
    expect(t.spoken.slice(-2)).toEqual([{ t: "hush", n: 1 }, { t: "say", n: 2, i: 0, text: "Nothing new." }]);
  });

  it("not while somebody is talking, and \"stop\" ends it with the answer", async () => {
    const t = await talking();
    await t.say("What is in my inbox?");
    await t.hear({ t: "live", text: "And also" });
    await t.settle(5_000);
    expect(lines(t)).toEqual([]);
    await t.hear({ t: "noise" });
    await t.settle(300);
    expect(lines(t)).toHaveLength(1);
    await t.hear({ t: "voice", s: "on", n: 1, i: 0 });
    await t.write(1, "Two. ");
    await t.hear({ t: "live", text: "stop" });
    await t.hear({ t: "voice", s: "cut", n: 1 });
    expect(t.spoken.at(-1)).toEqual({ t: "hush", n: 2 });
    expect(t.stops()).toEqual([101]);
  });

  it("noise over it ends only it: the answer is still said", async () => {
    const t = await talking();
    await t.say("What is in my inbox?");
    await t.settle(CHECKING_MS + 300);
    await t.hear({ t: "voice", s: "on", n: 1, i: 0 });
    await t.hear({ t: "voice", s: "cut", n: 1 });
    await t.hear({ t: "noise" });
    await t.write(1, "Two new ones. ");
    expect(t.said().at(-1)).toBe("2.0 Two new ones.");
  });

  it("an answer never waits long for it", async () => {
    const t = await talking();
    await t.say("What is in my inbox?");
    await t.settle(CHECKING_MS + 300);
    await t.hear({ t: "voice", s: "on", n: 1, i: 0 });
    await t.write(1, "Two. ");
    await t.settle(4_000);
    expect(t.said().at(-1)).toBe("2.0 Two.");
  });

  it("hearing it to its end is not hearing the answer, so a yes to it counts for nothing", async () => {
    const t = await talking();
    await t.say("Add a task to call Ana");
    await t.settle(CHECKING_MS + 300);
    await t.hear({ t: "voice", s: "on", n: 1, i: 0 });
    await t.hear({ t: "voice", s: "done", n: 1 });
    await t.reply(1, { status: "replied", reply_text: `This is what I understood: add a task. ${ASKS_YES}` });
    await t.say("Yes");
    expect(t.asks().at(-1)).toMatchObject({ text: "Yes" });
    expect(t.asks().at(-1)).not.toHaveProperty("heard");
  });

  it("never says that something was done or found", () => {
    for (const line of [...CHECKING, ...STILL_CHECKING]) expect(line).not.toMatch(/\b(done|found|sent|saved|have|here|yes)\b/i);
  });
});

describe("words that weren't for Wright leave no trace", () => {
  it("an answer they cut off goes on from its sentence", async () => {
    const t = await talking();
    await t.say("What is running?");
    await t.reply(1, { status: "replied", reply_text: "Two lanes. One waits. That is all." });
    await t.hear({ t: "voice", s: "on", n: 1, i: 0 });
    await t.hear({ t: "voice", s: "on", n: 1, i: 1 });
    await t.hear({ t: "voice", s: "cut", n: 1 });
    await t.say("Put your shoes on, sweetie.");
    await t.reply(2, { status: "replied", reply_text: NOT_FOR_WRIGHT });
    expect(t.said().slice(-2)).toEqual(["2.1 One waits.", "2.2 That is all."]);
    expect(t.spoken.at(-1)).toEqual({ t: "end", n: 2 });
    await t.hear({ t: "voice", s: "on", n: 2, i: 1 });
    expect(t.talk.snapshot()).toMatchObject({ working: null, last: { kind: "answer" }, answer: { at: 1, over: null } });
    await t.hear({ t: "voice", s: "done", n: 2 });
    await t.say("Which one waits?");
    expect(t.asks().map((a) => a.text)).toEqual(["What is running?", "Put your shoes on, sweetie.", "Which one waits?"]);
  });

  it("also one that hadn't begun, and after more such words", async () => {
    const t = await talking();
    await t.say("What is running?");
    await t.say("Not in your mouth!");
    await t.reply(1, { status: "replied", reply_text: "Two lanes." });
    await t.say("Give it to me.");
    await t.reply(2, { status: "replied", reply_text: NOT_FOR_WRIGHT });
    expect(t.asks()).toHaveLength(3);
    await t.reply(3, { status: "replied", reply_text: NOT_FOR_WRIGHT });
    expect(t.said().at(-1)).toBe("3.0 Two lanes.");
  });

  it("an answer that was over isn't said again, nor one that new words for Wright replaced", async () => {
    const t = await talking();
    await t.say("What is running?");
    await t.reply(1, { status: "replied", reply_text: "Two lanes." });
    await t.hear({ t: "voice", s: "on", n: 1, i: 0 });
    await t.hear({ t: "voice", s: "cut", n: 1 });
    await t.say("And the budget?");
    await t.reply(2, { status: "replied", reply_text: "Half is left." });
    await t.hear({ t: "voice", s: "on", n: 2, i: 0 });
    await t.hear({ t: "voice", s: "done", n: 2 });
    await t.say("Shoes on!");
    await t.reply(3, { status: "replied", reply_text: NOT_FOR_WRIGHT });
    expect(t.said()).toEqual(["1.0 Two lanes.", "2.0 Half is left."]);
    expect(t.talk.snapshot().last).toEqual({ kind: "not-for-wright", text: "Shoes on!", dropped: false });
  });

  it("a change that waited for a yes isn't read again, and the owner is told that it is gone", async () => {
    const t = await talking();
    await t.say("Add a task to call Ana");
    await t.reply(1, { status: "replied", reply_text: `This is what I understood: add a task. ${ASKS_YES}` });
    await t.hear({ t: "voice", s: "on", n: 1, i: 1 });
    await t.hear({ t: "voice", s: "cut", n: 1 });
    const given = t.said().length;
    await t.say("Shoes on!");
    await t.reply(2, { status: "replied", reply_text: NOT_FOR_WRIGHT });
    expect(t.said()).toHaveLength(given);
    expect(t.talk.snapshot().last).toEqual({ kind: "not-for-wright", text: "Shoes on!", dropped: true });
    await t.say("Yes");
    expect(t.asks().at(-1)).not.toHaveProperty("heard");
  });
});

describe("what the Mac noticed goes with the words", () => {
  it("nothing with the first one; then the time since, a question before it, and how it sounded", async () => {
    const t = await talking();
    await t.say("What is running?");
    expect(t.asks()[0]).not.toHaveProperty("around");
    await t.reply(1, { status: "replied", reply_text: "Two lanes. Which one?" });
    await t.hear({ t: "voice", s: "on", n: 1, i: 1 });
    await t.hear({ t: "voice", s: "done", n: 1 });
    await t.settle(7_000);
    await t.hear({ t: "about", faint: true, noise: true });
    await t.say("The garden one");
    expect(t.asks()[1]?.around).toEqual({ asked: true, after_s: 7, faint: true, noise: true });
    await t.reply(2, { status: "replied", reply_text: "It waits." });
    await t.hear({ t: "voice", s: "done", n: 2 });
    await t.say("Why?");
    expect(t.asks()[2]?.around).toEqual({ after_s: 0 });
  });
});

// Made-up lines. The third column is whether Studio may say "Let me check." at once, without waiting for Wright to look.
describe("what the words alone say", () => {
  it.each([
    "Can you check my email?", "What's running right now in the lanes?", "Wright, are you there?", "Okay, show me the approvals", "Is there a meeting tomorrow?",
    "Tell me about the pull request that failed", "How many tokens are left?", "Look in my inbox for the one from Ana",
  ])("for Wright, plainly: %s", (line) => expect([plainlyAsks(line), isNicety(line)]).toEqual([true, false]));

  it.each([
    "Do you want tea?", "Put your shoes on, sweetie", "Who's a good boy?", "Yes, I told her on Monday", "No no no, not in your mouth", "And now the weather for the rest of the week.",
    "Can you pass me the salt?", "I'll call you back in five minutes", "Did you put the milk back in the fridge?", "Peekaboo!",
  ])("not for Wright: %s", (line) => expect(plainlyAsks(line)).toBe(false));

  it.each(["And the other one?", "What about tomorrow?", "Which one is more important?", "Why did it fail?", "the second one", "Yes", "No", "Sure", "Wright?"])("unclear, so Wright decides: %s", (line) =>
    expect(isNicety(line)).toBe(false),
  );

  it.each(["Okay.", "Thank you!", "Okay, thanks Wright", "Oh wow, great", "Bye"])("asks and answers nothing: %s", (line) => expect(isNicety(line)).toBe(true));

  it("that isn't worth a session, unless Wright asked something", async () => {
    const t = await talking();
    await t.say("Okay, thank you.");
    expect(t.asks()).toEqual([]);
    await t.say("What is running?");
    await t.reply(1, { status: "replied", reply_text: "Two. Shall I list them?" });
    await t.say("Okay.");
    expect(t.asks().at(-1)?.text).toBe("Okay.");
  });
});
