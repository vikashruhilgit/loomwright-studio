import { ANY_TIME, isClosing } from "./own-answers";
// @vitest-environment jsdom
// What a talk does with words: what is sent, what "stop" does, and what ends it. The microphone and the kernel are stand-ins.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TALK_LIMITS, TALK_PHRASES } from "../api/contract";
import type { ApiResult, AskBody, BrainMessage, StudioBridge, TalkCards, TalkEvent, TalkLimits, TalkPhrases, TalkSpeak, TalkStart, TalkTone } from "../api/contract";
import { installFailureLog } from "../components/Failure/failure-log";
import { fakeBridge, ok } from "../store/fake-bridge";
import CASES from "../../listener/tests/stop-cases.json";
import { CHECKING, STILL_CHECKING, isFiller, isHalf, isNicety, plainlyAsks } from "./meant";
import { ASKS_YES } from "./spoken";
import { ANSWER_MS, CHECKING_MS, CUT_SHORT_MS, GAP_MS, HALF_MS, NEEDS_YOU, NOT_FOR_WRIGHT, SOON_MS, STILL_MS, Talk, afterStop, isEnd, isHold, isStop } from "./talk";

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

const QUIET_MS = 60_000;
const HELD_MS = 30 * 60_000;

function setup(answer: TalkStart = "started", limits: Partial<TalkLimits> = {}) {
  const fake = fakeBridge();
  let hear: (event: TalkEvent) => void = () => undefined;
  const mic = { starts: 0, stops: 0, holds: 0, mutes: 0, takesMute: true, answer };
  const rows = new Map<number, Partial<BrainMessage>>();
  const refusals: ApiResult<unknown>[] = [];
  const kept: string[] = [];
  const spoken: TalkSpeak[] = [];
  /** The cards the main process was asked to read, whether it does, and the ones that were opened. */
  const cards: TalkCards[] = [];
  const takesCards = { now: false };
  const shown: number[] = [];
  const tone: { now: TalkTone } = { now: "off" };
  /** What Wright has written so far, as the live store holds it. */
  const written = new Map<number, { text: string; whole: boolean }>();
  const readers = new Set<() => void>();
  /** Sessions that have begun to look something up. */
  const looked = new Set<number>();
  const bridge: StudioBridge = {
    ...fake.bridge,
    talk: {
      start: async () => ((mic.starts += 1), mic.answer),
      stop: async () => void (mic.stops += 1),
      hold: async () => void (mic.holds += 1),
      mute: async () => ((mic.mutes += 1), mic.takesMute),
      limits: async () => ({ ...TALK_LIMITS, ...limits }),
      setLimits: async () => TALK_LIMITS,
      tone: async () => tone.now,
      setTone: async (next) => (tone.now = next),
      speak: async (part) => void spoken.push(part),
      cards: async (which) => (cards.push(which), takesCards.now),
      stopCard: async () => undefined,
      onEvent: (listener) => ((hear = listener), () => undefined),
    },
  };
  fake.route("POST /ask", (req) => {
    const refused = refusals.shift();
    if (refused !== undefined) return refused;
    const id = rows.size + 1;
    asked.set(id, (req.body as AskBody).text);
    rows.set(id, { id, status: "running", session_id: 100 + id, reply_text: null });
    return ok({ message_id: id, queue_id: id });
  });
  /** What the kernel says to words that would join a request; unset: it takes them. */
  const joins: { refuse?: string; lost?: boolean; before?: () => Promise<void> } = {};
  fake.route("POST /messages/:id/add", async (req) => {
    await joins.before?.();
    if (joins.refuse !== undefined) return { ok: false, status: 409, body: { error: joins.refuse } };
    const id = Number(req.params?.id);
    const before = rows.get(id);
    const text = `${before?.text ?? asked.get(id) ?? ""}\n${(req.body as { text: string }).text}`;
    rows.set(id, { ...before, text, status: "running", session_id: (before?.session_id ?? 100) + 100 });
    if (joins.lost === true) return { ok: false, status: 0, body: undefined } as never;
    return ok({ message_id: id, text, restarts: 1 });
  });
  const asked = new Map<number, string>();
  fake.route("GET /messages/:id", (req) => ok(rows.get(Number(req.params?.id))));
  fake.route("POST /sessions/:id/stop", () => ok({ id: 1, status: "stopped", reason: "owner_stop" }));
  /** Studio's own records. Unset: they can't be read, so Wright answers. */
  const records: { names?: object; approvals?: object[]; sessions?: object[]; projects?: object[] } = {};
  const from = (body: object | undefined): ApiResult<unknown> => (body === undefined ? { ok: false, status: 500, body: { error: "unreadable" } } : ok(body));
  fake.route("GET /voice-approval/names", () => from(records.names));
  fake.route("GET /approvals", () => from(records.approvals && { approvals: records.approvals }));
  fake.route("GET /sessions", (req) => from(records.sessions && { sessions: (req.query as { status: string }).status === "running" ? records.sessions : [] }));
  fake.route("GET /loomwright/overview", () => from(records.projects && { workspaces: records.projects.map((loomwright) => ({ running: { loomwright } })) }));
  const talk = new Talk({
    api: bridge,
    reply: { text: (id) => written.get(id)?.text, whole: (id) => written.get(id)?.whole === true, subscribe: (l) => (readers.add(l), () => void readers.delete(l)) },
    looking: (session) => looked.has(session), place: () => ({ screen: "approvals" }), keep: (w) => void kept.push(w), show: (card) => void shown.push(card),
  });
  const settle = (ms = 0): Promise<unknown> => vi.advanceTimersByTimeAsync(ms);
  return {
    talk,
    bridge,
    records,
    tone,
    writes: () => fake.requests.filter((r) => r.req.method !== "GET").map((r) => `${r.req.method} ${r.req.path}`),
    mic,
    refusals,
    kept,
    settle,
    spoken,
    cards,
    takesCards,
    shown,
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
    joins,
    added: () => fake.requestsTo("POST /messages/:id/add").map((r) => `${r.req.params?.id} ${(r.req.body as { text: string }).text}`),
    asks: () => fake.requestsTo("POST /ask").map((r) => r.req.body as AskBody),
    stops: () => fake.requestsTo("POST /sessions/:id/stop").map((r) => r.req.params?.id),
  };
}
async function talking(limits: Partial<TalkLimits> = {}) {
  const t = setup("started", limits);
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
    t.joins.refuse = "acted";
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

  it("what can't join goes as one message when the answer is in", async () => {
    const t = await talking();
    t.joins.refuse = "acted";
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

  it("the quiet minute starts when it has finished", async () => {
    const t = await talking();
    await t.say("What is running?");
    await t.reply(1, { status: "replied", reply_text: "Two lanes." });
    await t.hear({ t: "voice", s: "on", n: 1, i: 0 });
    await t.settle(QUIET_MS * 2);
    expect(t.talk.snapshot().phase).toBe("on");
    await t.hear({ t: "voice", s: "done", n: 1 });
    await t.settle(QUIET_MS);
    expect(t.talk.snapshot()).toMatchObject({ phase: "hold", held: "quiet" });
  });
});

describe("when it doesn't arrive", () => {
  const down: ApiResult<unknown> = { ok: false, status: 0, connection: { state: "unreachable", reason: "connection_failed" } };

  const NOT_RUNNING: ApiResult<unknown> = { ok: false, status: 0, connection: { state: "unreachable", reason: "daemon_not_running" } };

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

  it("a refusal ends it after one try, and says that the kernel refused", async () => {
    const t = await talking();
    t.refusals.push({ ok: false, status: 409, body: { error: "settings_invalid" } });
    await t.say("What is running?");
    const { problem, failure } = t.talk.snapshot();
    expect([problem, failure?.report.happened, failure?.report.code]).toEqual(["unsent", "no", "settings_invalid"]);
    expect(t.kept).toEqual(["What is running?"]);
  });

  it("a kernel that took too long may have it, whatever the later tries met", async () => {
    const t = await talking();
    t.refusals.push({ ok: false, status: 0, connection: { state: "unreachable", reason: "timeout" } }, NOT_RUNNING, NOT_RUNNING);
    await t.say("What is running?");
    await t.settle(8_000);
    expect(t.talk.snapshot().failure?.report).toMatchObject({ happened: "unknown", code: "timeout" });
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
    await t.reply(2, { status: "parked", detail: "admission_refused: cap_parked; retry at 2026-12-28T12:00:00.000Z" });
    expect(t.talk.snapshot()).toMatchObject({ phase: "off", problem: "waits" });
    expect(t.mic.stops).toBe(1);
  });

  it.each(["admission_refused: settings_invalid; retry time unknown", null])("waiting for another reason (%s) isn't called a limit", async (detail) => {
    const t = await talking();
    await t.say("One.");
    await t.reply(1, { status: "parked", detail });
    expect(t.talk.snapshot()).toMatchObject({ phase: "off", problem: "queued" });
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

  it.each(["longest", "files", "permission", "sound", "broken"] as const)("%s from the main process ends it with its reason", async (why) => {
    const t = await talking();
    await t.hear({ t: "ended", why });
    expect(t.talk.snapshot()).toMatchObject({ phase: "off", problem: why });
  });

  it("a quiet minute puts it on hold, with a word 10 seconds before; the time Wright works doesn't count, and noise doesn't help", async () => {
    const t = await talking();
    await t.say("What is running?");
    await t.settle(QUIET_MS * 2);
    expect(t.talk.snapshot().phase).toBe("on");
    await t.reply(1, { status: "replied", reply_text: "Two." });
    await t.settle(QUIET_MS / 2);
    await t.hear({ t: "level", n: 4 });
    await t.hear({ t: "noise" });
    expect(t.talk.snapshot().holdsAt).toBeNull();
    await t.settle(QUIET_MS / 2 - SOON_MS);
    expect(Math.abs((t.talk.snapshot().holdsAt ?? 0) - Date.now() - SOON_MS)).toBeLessThan(1_000);
    await t.hear({ t: "live", text: "Hm" });
    expect(t.talk.snapshot().holdsAt).toBeNull();
    await t.settle(QUIET_MS);
    expect(t.talk.snapshot()).toMatchObject({ phase: "hold", held: "quiet", holdsAt: null, problem: null });
    expect([t.mic.holds, t.mic.stops]).toEqual([1, 0]);
  });

  it("Never, and a longer quiet, are kept to", async () => {
    const never = await talking({ quiet: null });
    await never.settle(HELD_MS * 10);
    expect(never.talk.snapshot().phase).toBe("on");
    const longer = await talking({ quiet: 300 });
    await longer.settle(299_000);
    expect(longer.talk.snapshot().phase).toBe("on");
    await longer.settle(1_000);
    expect(longer.talk.snapshot().phase).toBe("hold");
  });

  it('"end the talk" ends it, however the Mac wrote it, and is never sent', async () => {
    for (const text of ["End the talk.", "And the talk.", "Okay, finish the talk, please."]) {
      const t = await talking();
      await t.say(text);
      expect([t.talk.snapshot().phase, t.talk.snapshot().problem, t.mic.stops, t.asks()]).toEqual(["off", null, 1, []]);
    }
  });
});

describe("hold", () => {
  it.each(["Hold on.", "hold on", "Hold on, hold on.", "Okay, hold on please.", "Wait, hold on.", "One moment."])("%j holds", (text) => expect([isHold(text, TALK_PHRASES), isEnd(text, TALK_PHRASES)]).toEqual([true, false]));
  it.each(["Hold on to that idea.", "Hold the merge", "What is on hold?", "One moment ago it ran", "Hold on. What is running?", "When does the talk end?", "End the talk at five.", "wait", "please", ""])("%j is neither", (text) => expect([isHold(text, TALK_PHRASES), isEnd(text, TALK_PHRASES)]).toEqual([false, false]));

  it("the owner's own phrases do it, are never sent, and a change counts when the talk carries on (D277)", async () => {
    const t = setup();
    const own = { now: { hold: [{ text: "goodnight studio", heard: ["good night studio"] }], end: [{ text: "hang up now", heard: [] }] } as TalkPhrases };
    t.bridge.talkPhrases = { get: async () => own.now } as NonNullable<StudioBridge["talkPhrases"]>;
    await t.talk.start();
    await t.hear({ t: "ready" });
    expect(t.talk.holdPhrase).toBe("goodnight studio");
    // A comma the Mac puts inside a phrase changes nothing.
    await t.say("Good night, studio.");
    expect([t.talk.snapshot().phase, t.mic.holds, t.asks()]).toEqual(["hold", 1, []]);
    own.now = { ...own.now, hold: TALK_PHRASES.hold };
    await t.talk.carryOn();
    await t.hear({ t: "ready" });
    await t.say("Hold on.");
    expect([t.talk.snapshot().phase, t.mic.holds]).toEqual(["hold", 2]);
    await t.talk.carryOn();
    await t.hear({ t: "ready" });
    await t.say("Okay, hang up now.");
    expect([t.talk.snapshot().phase, t.mic.stops, t.asks()]).toEqual(["off", 1, []]);
  });

  it("without a hold phrase the owner took away, those words are like any other", async () => {
    const t = setup();
    t.bridge.talkPhrases = { get: async () => ({ ...TALK_PHRASES, hold: [{ text: "hang on", heard: [] }] }) } as unknown as NonNullable<StudioBridge["talkPhrases"]>;
    await t.talk.start();
    await t.hear({ t: "ready" });
    await t.say("One moment.");
    expect(t.talk.snapshot().phase).toBe("on");
  });

  it('"hold on" closes the microphone, and nothing is heard, said or sent until the owner carries on', async () => {
    const t = await talking();
    await t.say("Hold on.");
    expect(t.talk.snapshot()).toMatchObject({ phase: "hold", held: "asked", live: "", waiting: "" });
    expect([t.mic.holds, t.mic.stops]).toEqual([1, 0]);
    // Lines that were on their way.
    await t.hear({ t: "live", text: "Dinner is" });
    await t.hear({ t: "turn", text: "Dinner is ready." });
    await t.settle(HELD_MS / 2);
    expect([t.asks(), t.spoken, t.talk.snapshot().phase]).toEqual([[], [], "hold"]);
    t.talk.toggle();
    await t.settle();
    expect([t.mic.starts, t.talk.snapshot().phase]).toEqual([2, "starting"]);
    await t.hear({ t: "ready" });
    expect(t.talk.snapshot()).toMatchObject({ phase: "on", held: null });
    await t.say("What is running?");
    expect(t.asks()).toHaveLength(1);
  });

  it("after stop, it still holds", async () => {
    const t = await talking();
    await t.say("Stop. Hold on.");
    expect(t.talk.snapshot().phase).toBe("hold");
  });

  it('"stop, hold on" in one breath ends the answer too', async () => {
    const t = await talking();
    await t.say("What is running?");
    await t.reply(1, { status: "replied", reply_text: "Two lanes. One waits." });
    await t.hear({ t: "voice", s: "on", n: 1, i: 0 });
    await t.hear({ t: "voice", s: "cut", n: 1 });
    await t.hear({ t: "turn", text: "Stop. Hold on." });
    t.spoken.length = 0;
    await t.talk.carryOn();
    await t.hear({ t: "ready" });
    expect([t.said(), t.talk.snapshot().answer]).toEqual([[], null]);
  });

  it("a change that came during the hold is read out afterwards, and a yes to it counts", async () => {
    const t = await talking();
    await t.say("Add a task to call Ana");
    await t.say("Hold on.");
    await t.reply(1, { status: "replied", reply_text: `This is what I understood: add a task called “Call Ana”. ${ASKS_YES}` });
    await t.talk.carryOn();
    await t.hear({ t: "ready" });
    expect(t.said()).toHaveLength(2);
    await t.hear({ t: "voice", s: "on", n: 2, i: 0 });
    await t.hear({ t: "voice", s: "on", n: 2, i: 1 });
    await t.hear({ t: "voice", s: "done", n: 2 });
    await t.say("Yes");
    expect(t.asks().at(-1)).toMatchObject({ text: "Yes", heard: true });
  });

  it("carrying on starts the interrupted sentence again, in the same conversation", async () => {
    const t = await talking();
    await t.say("What is running?");
    await t.reply(1, { status: "replied", reply_text: "Two lanes. One waits. The other builds." });
    await t.hear({ t: "voice", s: "on", n: 1, i: 0 });
    await t.hear({ t: "voice", s: "on", n: 1, i: 1 });
    await t.hear({ t: "voice", s: "cut", n: 1 });
    await t.say("Hold on.");
    t.spoken.length = 0;
    await t.talk.carryOn();
    expect(t.spoken).toEqual([]);
    await t.hear({ t: "ready" });
    expect(t.spoken).toEqual([{ t: "say", n: 2, i: 1, text: "One waits." }, { t: "say", n: 2, i: 2, text: "The other builds." }, { t: "end", n: 2 }]);
    await t.hear({ t: "voice", s: "on", n: 2, i: 1 });
    expect(t.talk.snapshot().answer).toMatchObject({ at: 1, over: null });
    await t.hear({ t: "voice", s: "done", n: 2 });
    await t.say("Which one waits?");
    expect(t.asks().at(-1)).toMatchObject({ continues: 1 });
  });

  it("an answer that comes while it is on hold is said afterwards, and what the owner had said next is sent then", async () => {
    const t = await talking();
    await t.say("What is running?");
    await t.say("Hold on.");
    await t.reply(1, { status: "replied", reply_text: "Two lanes." });
    await t.settle(20_000);
    expect(t.said()).toEqual([]);
    await t.talk.carryOn();
    await t.hear({ t: "ready" });
    expect(t.said()).toEqual(["2.0 Two lanes."]);

    const next = await talking();
    next.joins.refuse = "acted";
    await next.say("What is running?");
    await next.say("And the budget?");
    await next.say("Hold on.");
    await next.reply(1, { status: "replied", reply_text: "Two lanes." });
    expect(next.asks()).toHaveLength(1);
    await next.talk.carryOn();
    await next.hear({ t: "ready" });
    expect([next.asks().at(-1)?.text, next.said()]).toEqual(["And the budget?", []]);
  });

  it("carried on while Wright still writes, the rest follows", async () => {
    const t = await talking();
    await t.say("What is running?");
    await t.write(1, "Two lanes. ");
    await t.say("Hold on.");
    await t.write(1, "Two lanes. One waits. ");
    t.spoken.length = 0;
    await t.talk.carryOn();
    await t.hear({ t: "ready" });
    await t.reply(1, { status: "replied", reply_text: "Two lanes. One waits. The other builds." });
    expect(t.said()).toEqual(["2.0 Two lanes.", "2.1 One waits.", "2.2 The other builds."]);
    expect(t.spoken.at(-1)).toEqual({ t: "end", n: 2 });
  });

  it("an answer that was over before is not said again", async () => {
    for (const s of ["done", "failed", "cut"] as const) {
      const t = await talking();
      await t.say("What is running?");
      await t.reply(1, { status: "replied", reply_text: "Two lanes." });
      await t.hear({ t: "voice", s: "on", n: 1, i: 0 });
      await t.hear({ t: "voice", s, n: 1 });
      await t.settle(QUIET_MS);
      t.spoken.length = 0;
      await t.talk.carryOn();
      await t.hear({ t: "ready" });
      expect(t.said()).toEqual([]);
    }
  });

  it("no yes counts for a change read out before it", async () => {
    const t = await talking();
    await t.say("Add a task to call Ana");
    await t.reply(1, { status: "replied", reply_text: `This is what I understood: add a task called “Call Ana”. ${ASKS_YES}` });
    await t.hear({ t: "voice", s: "on", n: 1, i: 1 });
    await t.hear({ t: "voice", s: "done", n: 1 });
    await t.say("Hold on.");
    await t.talk.carryOn();
    await t.hear({ t: "ready" });
    expect(t.talk.snapshot()).toMatchObject({ answer: null, last: { kind: "dropped" } });
    await t.say("Yes");
    expect(t.asks().at(-1)).toMatchObject({ text: "Yes", continues: 1 });
    expect(t.asks().at(-1)).not.toHaveProperty("heard");
  });

  it.each(["locked", "asleep", "dark"] as const)("%s holds it, and nothing carries it on by itself", async (why) => {
    const t = await talking();
    await t.hear({ t: "ended", why });
    await t.settle(HELD_MS / 2);
    expect(t.talk.snapshot()).toMatchObject({ phase: "hold", held: why, problem: null });
    expect(t.mic.starts).toBe(1);
  });

  it("it ends after 30 minutes on hold, and the words that waited go to the message box", async () => {
    const t = await talking();
    t.joins.refuse = "acted";
    await t.say("What is running?");
    await t.say("And the budget?");
    t.talk.hold();
    await t.settle(HELD_MS - 30_000);
    expect(t.talk.snapshot().phase).toBe("hold");
    await t.settle(30_000);
    expect(t.talk.snapshot()).toMatchObject({ phase: "off", problem: "held" });
    expect([t.mic.stops, t.kept]).toEqual([1, ["And the budget?"]]);
  });

  it("a Mac that slept through that time: the next press starts a new talk", async () => {
    const t = await talking();
    await t.say("What is running?");
    await t.reply(1, { status: "replied", reply_text: "Two lanes." });
    t.talk.hold();
    // Timers stand still in sleep; the clock doesn't.
    vi.setSystemTime(Date.now() + HELD_MS);
    t.talk.toggle();
    await t.settle();
    await t.hear({ t: "ready" });
    expect(t.talk.snapshot()).toMatchObject({ phase: "on", problem: null, answer: null });
    await t.say("And now?");
    expect(t.asks().at(-1)).not.toHaveProperty("continues");
  });

  it("Never keeps it on hold", async () => {
    const t = await talking({ held: null });
    t.talk.hold();
    await t.settle(HELD_MS * 20);
    expect(t.talk.snapshot().phase).toBe("hold");
  });

  it("a microphone that can't be opened again: held once more if nobody knows why, ended with its reason if so", async () => {
    const t = await talking();
    t.talk.hold();
    t.mic.answer = "unknown";
    await t.talk.carryOn();
    expect(t.talk.snapshot()).toMatchObject({ phase: "hold", held: "again" });
    t.mic.answer = "none";
    await t.talk.carryOn();
    expect(t.talk.snapshot()).toMatchObject({ phase: "off", problem: "none" });
  });

  it("End talk and the kill switch end it on hold, and it stays ended", async () => {
    const t = await talking();
    t.talk.hold();
    t.talk.stop();
    await t.settle(HELD_MS * 2);
    expect(t.talk.snapshot()).toMatchObject({ phase: "off", problem: null });
    const killed = await talking();
    killed.talk.hold();
    killed.talk.end("killed");
    expect(killed.talk.snapshot()).toMatchObject({ phase: "off", problem: "killed" });
  });

  it("says when the longest talk is a minute away", async () => {
    const t = await talking();
    await t.hear({ t: "last-minute" });
    expect(t.talk.snapshot().lastMinute).toBe(true);
    t.talk.hold();
    expect(t.talk.snapshot().lastMinute).toBe(false);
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
    t.joins.refuse = "acted";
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

describe("humour (D278)", () => {
  it.each(["Thanks, that's all.", "Okay, thank you, that's all for now.", "That's all, thanks Wright.", "Thank you very much, that's it.", "No, thanks, that is all."])("closes a talk: %s", (line) => expect(isClosing(line)).toBe(true));
  it.each(["That's all.", "Thanks.", "Is that all? Thanks.", "Thanks, that's all wrong.", "Thanks, that's all I need from Ana.", "No thanks."])("doesn't: %s", (line) => expect(isClosing(line)).toBe(false));

  const answered = async (tone: TalkTone) => {
    const t = await talking();
    t.tone.now = tone;
    await t.say("What is Ana's branch called?");
    await t.write(1, "It is called harbour.", true);
    await t.reply(1, { status: "replied", reply_text: "It is called harbour." });
    const n = t.spoken.find((s) => s.t === "say")?.n ?? 0;
    await t.hear({ t: "voice", s: "on", n, i: 0 });
    return { ...t, n };
  };
  const last = (t: { readonly spoken: readonly TalkSpeak[] }) => t.spoken.flatMap((s) => (s.t === "say" ? [s.text] : [])).slice(1).join(" ");

  it.each(["off", "light", "playful"] as const)("each message carries the choice, and Studio answers the last word itself: %s", async (tone) => {
    const t = await answered(tone);
    await t.hear({ t: "voice", s: "done", n: t.n });
    expect(t.asks()[0]?.humour).toBe(tone === "off" ? undefined : tone);
    await t.say("Thanks, that's all.");
    expect(last(t)).toBe(ANY_TIME[tone]);
    expect(t.asks()).toHaveLength(1);
    expect(t.talk.snapshot().phase).toBe("on");
  });

  it("a change counts from the next thing the owner says", async () => {
    const t = await answered("light");
    t.tone.now = "playful";
    await t.say("And the one before it?");
    expect(t.asks().map((a) => a.humour)).toEqual(["light", "playful"]);
  });

  it("the last word gets nothing when nobody was answered just now, or the answer was cut off, and never costs a session", async () => {
    const cut = await answered("light");
    await cut.hear({ t: "voice", s: "cut", n: cut.n });
    await cut.say("Thanks, that's all.");
    const late = await answered("light");
    await late.hear({ t: "voice", s: "done", n: late.n });
    await late.settle(61_000);
    await late.say("Thanks, that's all.");
    const first = await talking();
    await first.say("Thanks, that's all.");
    expect([last(cut), last(late), last(first)]).toEqual(["", "", ""]);
    expect([cut.asks().length, late.asks().length, first.asks().length]).toEqual([1, 1, 0]);
  });

  it("goes to Wright after a question, since it may be the answer", async () => {
    const t = await talking();
    await t.say("Remind me tomorrow.");
    await t.write(1, "I would add a reminder. Shall I go ahead?", true);
    await t.reply(1, { status: "replied", reply_text: "I would add a reminder. Shall I go ahead?" });
    await t.say("Thanks, that's all.");
    expect(t.asks()).toHaveLength(2);
  });

  it("words of a talk that ends before they were sent are kept once", async () => {
    const t = await talking();
    (t.bridge.talk as { tone: () => Promise<TalkTone> }).tone = async () => (t.talk.stop(), "light");
    await t.say("What is running in the harbour project?");
    await t.settle();
    expect([t.asks(), t.kept]).toEqual([[], ["What is running in the harbour project?"]]);
  });

  it("a question counts as one when a remark came after it", async () => {
    const t = await talking();
    const says = "Shall I open the harbour project? It misses you.";
    await t.say("Where is Ana's branch?");
    await t.write(1, says, true);
    await t.reply(1, { status: "replied", reply_text: says });
    await t.say("Okay, great.");
    expect(t.asks().at(-1)).toMatchObject({ text: "Okay, great.", around: { asked: true } });
  });

  it("cards of the answer come before the last word", async () => {
    const t = await answered("light");
    await t.hear({ t: "live", text: "Thanks" });
    await t.hear({ t: "voice", s: "done", n: t.n });
    await t.say("Thanks, that's all.");
    expect([t.cards, last(t)]).toEqual([[{ message: 1 }], ""]);
  });

  it("words stopped before they were sent stay unsent", async () => {
    const t = await talking();
    let go: (tone: TalkTone) => void = () => undefined;
    (t.bridge.talk as { tone: () => Promise<TalkTone> }).tone = () => new Promise((done) => (go = done));
    await t.say("What is running in the harbour project?");
    await t.say("Stop.");
    go("light");
    await t.settle();
    expect(t.asks()).toEqual([]);
  });
});

describe("a card in a talk (D243)", () => {
  const answered = async () => {
    const t = await talking();
    await t.say("Send Ana a mail that Saturday works.");
    await t.write(1, "It's on a card.", true);
    await t.reply(1, { status: "replied", reply_text: "It's on a card." });
    return t;
  };
  const reading = { t: "card", s: "reading", id: 7, now: "An email to ana.", rest: "It says:" } as const;

  it("the cards of an answer are read once it was said, once, and never while the owner waits for another", async () => {
    const t = await answered();
    expect(t.cards).toEqual([]);
    const n = t.spoken.find((s) => s.t === "say")?.n ?? 0;
    await t.hear({ t: "voice", s: "on", n, i: 0 });
    await t.hear({ t: "voice", s: "done", n });
    expect(t.cards).toEqual([{ message: 1 }]);
    await t.settle(5_000);
    expect(t.cards).toHaveLength(1);
    const other = await answered();
    await other.say("And what else is waiting?");
    expect(other.cards).toEqual([]);
  });

  it("an answer cut off by a thank you or by the phrase still has its cards read, and words for Wright go first", async () => {
    const cut = async () => {
      const t = await answered();
      const n = t.spoken.find((s) => s.t === "say")?.n ?? 0;
      await t.hear({ t: "voice", s: "on", n, i: 0 });
      await t.hear({ t: "voice", s: "cut", n });
      expect(t.cards).toEqual([]);
      return t;
    };
    const thanks = await cut();
    await thanks.say("Okay, thank you.");
    expect(thanks.cards).toEqual([{ message: 1 }]);
    const phrase = await cut();
    await phrase.hear({ t: "kept-back" });
    expect(phrase.cards).toEqual([{ message: 1 }]);
    const words = await cut();
    await words.say("And what else is waiting?");
    expect(words.cards).toEqual([]);
  });

  it("a phrase that is tried while a talk ends leaves the microphone said to be on", async () => {
    const t = await talking();
    t.talk.trying(true);
    t.talk.stop();
    expect(t.talk.snapshot()).toMatchObject({ phase: "off", trying: true });
  });

  it("opens the card, sends nothing and never rests while it is on, and goes on after it", async () => {
    const t = await answered();
    await t.hear(reading);
    expect([t.shown, t.talk.snapshot().card]).toEqual([[7], reading]);
    await t.settle(QUIET_MS * 2);
    expect(t.talk.snapshot().phase).toBe("on");
    await t.hear({ t: "card", s: "over", id: 7, how: "sent" });
    expect(t.talk.snapshot()).toMatchObject({ card: null, last: { kind: "card", how: "sent" } });
    await t.say("What's next?");
    expect(t.asks().at(-1)?.text).toBe("What's next?");
  });

  it("hold on and that's all said over a card do what they always do", async () => {
    const held = await answered();
    await held.hear(reading);
    await held.hear({ t: "card", s: "over", id: 7, how: "hold" });
    expect(held.talk.snapshot().phase).toBe("hold");
    const over = await answered();
    await over.hear(reading);
    await over.hear({ t: "card", s: "over", id: 7, how: "end-talk" });
    expect(over.talk.snapshot().phase).toBe("off");
  });

  it("go through my cards is for Studio when this is on, and for Wright when it is off", async () => {
    const on = await talking();
    on.takesCards.now = true;
    await on.say("Go through my cards.");
    expect([on.cards, on.asks()]).toEqual([[{ all: true }], []]);
    const off = await talking();
    await off.say("Go through my cards.");
    expect(off.asks().map((a) => a.text)).toEqual(["Go through my cards."]);
  });

  it("read the card again means the last one that was read", async () => {
    const t = await talking();
    t.takesCards.now = true;
    await t.say("Read the card again.");
    expect(t.asks()).toHaveLength(1);
    await t.reply(1, { status: "replied", reply_text: "Which one?" });
    await t.hear(reading);
    await t.hear({ t: "card", s: "over", id: 7, how: "quiet" });
    t.cards.length = 0;
    await t.say("Read the card again.");
    expect([t.cards, t.asks().length]).toEqual([[{ card: 7 }], 1]);
  });

  it("words that were kept back are said to be, and nothing is sent", async () => {
    const t = await talking();
    await t.hear({ t: "live", text: "Okay \u2022\u2022\u2022" });
    await t.hear({ t: "kept-back" });
    expect([t.asks(), t.talk.snapshot().live, t.talk.snapshot().last]).toEqual([[], "", { kind: "kept-back" }]);
  });
});

describe("what Studio answers itself (D262)", () => {
  const heard = async (t: Awaited<ReturnType<typeof talking>>) => {
    const n = t.spoken.filter((s) => s.t === "say").at(-1)?.n ?? 0;
    await t.hear({ t: "voice", s: "on", n, i: 0 });
    await t.hear({ t: "voice", s: "done", n });
  };
  const over = (how: "press" | "kept" | "approved" | "sent" | "quiet", id = 394) => ({ t: "card", s: "over", id, how }) as const;
  const lines = (t: Awaited<ReturnType<typeof talking>>) => t.spoken.flatMap((s) => (s.t === "say" ? [s.text] : []));

  it("what waits, by number and name; Wright isn't asked, and nothing is written", async () => {
    const t = await talking();
    t.records.names = { count: 5, names: ["Card 7, your email to ana at example dot org", "Card 8, a stuck lane", "Card 9, a question for you"] };
    await t.say("Okay, what's waiting for me?");
    expect(lines(t).join(" ")).toBe("5 cards wait for you in Approvals. The oldest are these. Card 7, your email to ana at example dot org. Card 8, a stuck lane. Card 9, a question for you.");
    expect([t.asks(), t.writes()]).toEqual([[], []]);
    expect(t.talk.snapshot()).toMatchObject({ working: null, last: { kind: "studio" } });
    t.records.names = { count: 0, names: [] };
    await t.say("What is waiting on me right now?");
    expect(lines(t).at(-1)).toBe("Nothing waits for you in Approvals.");
    // Wright learns what kind of answer that was, never its words, and only once.
    await heard(t);
    await t.say("Open the second one");
    expect(t.asks()[0]).toMatchObject({ text: "Open the second one", around: { told: "waiting" } });
    await t.reply(1, { status: "replied", reply_text: "Done." });
    await t.say("Tell me more about it");
    expect(t.asks()[1]?.around).not.toHaveProperty("told");
  });

  it("what is running: sessions, and Loomwright's runs", async () => {
    const t = await talking();
    Object.assign(t.records, { sessions: [{}, {}], projects: [{ state: "live", run_ids: ["a"] }, { state: "parked", run_ids: ["b"] }, { state: "idle", run_ids: ["c"] }] });
    await t.say("What's running?");
    expect(lines(t)).toEqual(["2 sessions are running.", "One Loomwright run is going.", "One run is paused."]);
    Object.assign(t.records, { sessions: [], projects: [] });
    await t.say("What is running right now?");
    expect(lines(t).at(-1)).toBe("Nothing is running now.");
    // A project it can't read may have a run.
    Object.assign(t.records, { projects: [{ error: "run_state_unreadable" }] });
    await t.say("What is running?");
    expect(t.asks()).toHaveLength(1);
  });

  it.each(["What is waiting for me in Gmail?", "Is Ana waiting for me?", "What's running late?", "What is running in lane three?", "What's waiting and why?", "Why is it running?", "No, the other one", "No, tell me about the lanes", "Yes, and the second one", "No?"])("%j goes to Wright", async (text) => {
    const t = await talking();
    Object.assign(t.records, { names: { count: 0, names: [] }, approvals: [], sessions: [], projects: [] });
    await t.say(text);
    expect(t.asks().map((a) => a.text)).toEqual([text]);
  });

  it("what comes while Studio looks isn't lost, and both go to Wright", async () => {
    const t = await talking();
    await t.hear({ t: "turn", text: "Hello Wright" });
    await t.reply(1, { status: "replied", reply_text: "Hello." });
    // Its records never answer.
    t.records.names = undefined;
    void t.hear({ t: "turn", text: "What is waiting for me?" });
    void t.hear({ t: "turn", text: "And who asked?" });
    await t.settle(5_000);
    expect(t.asks().slice(1).map((a) => a.text).join(" ")).toContain("What is waiting for me? And who asked?");
  });

  it.each(["press", "kept", "quiet"] as const)("a no within a minute of a card (%s) is answered; the card stays and nothing is written", async (how) => {
    const t = await talking();
    t.records.approvals = [{ id: 394, status: "pending", payload: {} }];
    await t.hear(over(how));
    await t.settle(44_000);
    await t.say("No.");
    expect([lines(t), t.asks(), t.writes()]).toEqual([["OK.", "The card stays in Approvals."], [], []]);
    await t.say("Yes.");
    expect([lines(t).length, t.writes()]).toEqual([3, []]);
  });

  it("a yes to such a card approves nothing, and Studio says so", async () => {
    const t = await talking();
    t.records.approvals = [{ id: 394, status: "pending", payload: {} }];
    await t.hear(over("press"));
    await t.say("Yes.");
    expect([lines(t).join(" "), t.asks(), t.writes()]).toEqual(["A yes doesn't approve a card. It stays in Approvals.", [], []]);
  });

  it("the no goes to Wright when the card has its answer, when it can't be read, or when it was approved", async () => {
    for (const [cards, how] of [[[{ id: 394, status: "approved", payload: {} }], "press"], [undefined, "press"], [undefined, "sent"]] as const) {
      const t = await talking();
      t.records.approvals = cards === undefined ? undefined : [...cards];
      await t.hear(over(how));
      await t.say("No.");
      expect(t.asks().map((a) => a.text)).toEqual(["No."]);
    }
  });

  it("the no is about the card of Wright's newest answer too, though it isn't read yet", async () => {
    const t = await talking();
    t.records.approvals = [{ id: 12, status: "pending", payload: { asked_session: 101 } }];
    await t.say("Mail Ana that Saturday works");
    await t.write(1, "It's on a card.", true);
    await t.reply(1, { status: "replied", session_id: 101, reply_text: "It's on a card." });
    const n = t.spoken.find((s) => s.t === "say")?.n ?? 0;
    await t.hear({ t: "voice", s: "on", n, i: 0 });
    await t.hear({ t: "voice", s: "cut", n });
    await t.say("No.");
    expect([lines(t).at(-1), t.asks().length, t.cards]).toEqual(["The card stays in Approvals.", 1, []]);
  });

  it("a yes or no when nothing was asked: said once, then only shown", async () => {
    const t = await talking();
    t.records.approvals = [];
    await t.say("No.");
    expect(lines(t)).toEqual(["Nothing is waiting for a yes or a no."]);
    await heard(t);
    await t.say("Yes.");
    expect(lines(t)).toHaveLength(1);
    expect([t.asks(), t.talk.snapshot().last]).toEqual([[], { kind: "left-out", text: "Yes." }]);
  });

  it.each(["Two lanes run. Which one?", "I can open it if you want.", "Say yes and I'll look.", "Let me know if I should go on."])("after %j a no is Wright's", async (reply) => {
    const t = await talking();
    t.records.approvals = [];
    await t.say("Tell me about the lanes");
    await t.reply(1, { status: "replied", reply_text: reply });
    await t.say("No.");
    await t.settle(1_000);
    expect(t.asks().map((a) => a.text)).toEqual(["Tell me about the lanes", "No."]);
  });
});

describe("words that ask nothing (D262)", () => {
  it.each(["Um.", "Uh, so", "Hmm, okay", "Um, you know"])("%j is left out, and the strip says so", async (text) => {
    expect(isFiller(text)).toBe(true);
    const t = await talking();
    await t.say(text);
    expect([t.asks(), t.talk.snapshot().last]).toEqual([[], { kind: "left-out", text }]);
  });

  it.each(["So?", "And", "Go on", "Hmm, why?", "Um, stop the lane", "Yes", "Uh, no", "Okay so what now", "Um, Ana"])("%j isn't a filler", (text) => expect(isFiller(text)).toBe(false));

  it.each(["And then the", "I was going to", "So I want to", "Because my"])("%j breaks off", (text) => expect(isHalf(text)).toBe(true));
  it.each([
    "Show me the", "The email from my", "I want you to", "Can you open the", "And the lanes of", "Send it to", "I don't know", "That's what I asked for", "Wright, and the", "And the other one", "And then the?", "So tell me about the",
    "And stop the", "What about the", "Read my", "No, because",
  ])("%j may be a request, so it isn't held back", (text) => expect(isHalf(text)).toBe(false));

  it("a half sentence waits for its end, and goes with it: a don't is never lost", async () => {
    const t = await talking();
    await t.say("I don't want to");
    expect([t.asks(), t.talk.snapshot()]).toMatchObject([[], { live: "I don't want to", thinking: true }]);
    await t.settle(HALF_MS - 1_000);
    await t.hear({ t: "live", text: "merge that" });
    await t.settle(5_000);
    await t.hear({ t: "turn", text: "merge that one" });
    expect(t.asks().map((a) => a.text)).toEqual(["I don't want to merge that one"]);
    await t.settle(HALF_MS * 2);
    expect(t.asks()).toHaveLength(1);
  });

  it("without an end it is left out, also after a noise; hold and stop forget it", async () => {
    const t = await talking();
    await t.say("And then the");
    await t.hear({ t: "live", text: "x" });
    await t.hear({ t: "noise" });
    await t.settle(HALF_MS + 1_000);
    expect([t.asks(), t.talk.snapshot()]).toMatchObject([[], { live: "", thinking: false, last: { kind: "left-out", text: "And then the" } }]);
    await t.say("I was going to");
    await t.say("Stop.");
    await t.say("Tell me about the lanes");
    expect(t.asks().map((a) => a.text)).toEqual(["Tell me about the lanes"]);
  });

  it("both go to Wright when it asked something, and a filler over its answer lets the answer go on", async () => {
    const t = await talking();
    await t.say("Tell me about the lanes");
    await t.reply(1, { status: "replied", reply_text: "One waits. One runs." });
    const n = t.spoken.find((s) => s.t === "say")?.n ?? 0;
    await t.hear({ t: "voice", s: "on", n, i: 1 });
    await t.hear({ t: "voice", s: "cut", n });
    await t.say("Um.");
    expect(t.said().at(-1)).toMatch(/\.1 One runs\.$/);
    await t.say("And the first?");
    await t.reply(2, { status: "replied", reply_text: "Shall I open it?" });
    await t.say("Um.");
    expect(t.asks().at(-1)?.text).toBe("Um.");
  });
});

describe("nothing said is lost (D262)", () => {
  const over = (how: "press" | "approved" | "unsent") => ({ t: "card", s: "over", id: 394, how }) as const;
  const lines = (t: Awaited<ReturnType<typeof talking>>) => t.spoken.flatMap((s) => (s.t === "say" ? [s.text] : []));

  it.each(["How do I stop lane 34?", "Don't stop.", "Stop lane 34"])("%j while Wright works stops nothing and goes after what waits", async (text) => {
    const t = await talking();
    t.joins.refuse = "acted";
    await t.say("Mail Ana that Saturday works");
    await t.write(1, "I look.", false);
    await t.say("And tell Bob too");
    await t.say(text);
    expect(t.talk.snapshot()).toMatchObject({ working: { id: 1 }, waiting: `And tell Bob too ${text}` });
    expect(t.writes().filter((w) => w.includes("stop"))).toEqual([]);
  });

  it.each(["Don't send it.", "Do not send it.", "Leave it.", "Not now."])("%j with no card that waits is Wright's, each time", async (text) => {
    const t = await talking();
    t.records.approvals = [];
    await t.say("Send the report to the team at five");
    await t.reply(1, { status: "replied", session_id: 101, reply_text: "Okay. The report goes out at five." });
    await t.say(text);
    expect(t.asks().map((a) => a.text)).toEqual(["Send the report to the team at five", text]);
    await t.reply(2, { status: "replied", session_id: 102, reply_text: "Okay." });
    await t.say(text);
    expect(t.asks()).toHaveLength(3);
    expect(lines(t)).not.toContain("Nothing is waiting for a yes or a no.");
  });

  it.each([["approved", "No."], ["approved", "Don't send it."], ["unsent", "No."], ["approved", "Yes."]] as const)("after a card that ended %s, %j is Wright's", async (how, text) => {
    const t = await talking();
    t.records.approvals = [];
    await t.hear(over(how));
    await t.say(text);
    expect([t.asks().map((a) => a.text), lines(t)]).toEqual([[text], []]);
  });

  it("and so is a no to a card from more than a minute ago", async () => {
    const t = await talking();
    t.records.approvals = [{ id: 394, status: "pending", payload: {} }];
    await t.hear(over("press"));
    await t.settle(30_000);
    await t.hear({ t: "level", n: 1 });
    await t.settle(15_000);
    await t.hear({ t: "live", text: "No" });
    await t.settle(20_000);
    await t.say("No.");
    expect(t.asks().map((a) => a.text)).toEqual(["No."]);
  });

  it("a stop after a half sentence is only a stop", async () => {
    const t = await talking();
    await t.say("I was going to");
    await t.say("Stop.");
    await t.settle(HALF_MS + 1_000);
    expect([t.asks(), t.talk.snapshot().last]).toEqual([[], { kind: "stopped" }]);
  });

  it("the cards of an answer are read after a half sentence that nobody finished", async () => {
    const t = await talking();
    await t.say("Mail Ana that Saturday works");
    await t.reply(1, { status: "replied", session_id: 101, reply_text: "It's on a card." });
    const n = t.spoken.find((s) => s.t === "say")?.n ?? 0;
    await t.hear({ t: "voice", s: "on", n, i: 0 });
    await t.hear({ t: "live", text: "And then the" });
    await t.hear({ t: "voice", s: "done", n });
    await t.hear({ t: "turn", text: "And then the" });
    expect(t.cards).toEqual([]);
    await t.settle(HALF_MS + 1_000);
    expect(t.cards).toEqual([{ message: 1 }]);
  });

  it("a question Studio looks up is kept when the talk ends, and asked when it was only on hold", async () => {
    const t = await talking();
    void t.hear({ t: "turn", text: "What is waiting for me?" });
    t.talk.stop();
    expect(t.kept).toEqual(["What is waiting for me?"]);
    const h = await talking();
    void h.hear({ t: "turn", text: "What is waiting for me?" });
    h.talk.hold();
    expect(h.talk.snapshot().waiting).toBe("What is waiting for me?");
    await h.talk.carryOn();
    await h.hear({ t: "ready" });
    expect(h.asks().map((a) => a.text)).toEqual(["What is waiting for me?"]);
  });
});

describe("words added to a request (D280)", () => {
  /** Wright's answer to the first question, begun and heard up to its first sentence. */
  const begun = async (text = "What is on Thursday?") => {
    const t = await talking();
    await t.say(text);
    await t.write(1, "Thursday has two meetings. The first");
    await t.hear({ t: "voice", s: "on", n: 1, i: 0 });
    return t;
  };

  it("before the answer begins, whatever is said joins: one message, one answer to all of it", async () => {
    const t = await talking();
    await t.say("What is on Thursday?");
    await t.say("And who comes?");
    expect(t.added()).toEqual(["1 And who comes?"]);
    expect(t.talk.snapshot()).toMatchObject({ working: { id: 1, text: "What is on Thursday?\nAnd who comes?" }, waiting: "", answer: null });
    await t.reply(1, { status: "replied", reply_text: "Two meetings, with Ana." });
    expect(t.asks()).toHaveLength(1);
    expect(t.said()).toEqual(["2.0 Two meetings, with Ana."]);
  });

  it("nobody counts down: they go at once", async () => {
    const t = await talking();
    await t.say("What is on Thursday?");
    await t.say("I meant Friday.");
    expect(t.added()).toHaveLength(1);
  });

  it.each(["No, I meant Friday.", "Sorry, I meant Friday, not Thursday.", "Also the ones from Ana.", "Actually only the morning", "Make that Friday"])("%j stops the voice, and all of it is answered again", async (text) => {
    const t = await begun();
    await t.hear({ t: "voice", s: "cut", n: 1 });
    await t.say(text);
    expect(t.added()).toEqual([`1 ${text}`]);
    expect(t.spoken.at(-1)).toEqual({ t: "hush", n: 1 });
    // The old text, still in the window, is never said as the new answer.
    await t.write(1, "Thursday has two meetings. The first");
    expect(t.said()).toEqual(["1.0 Thursday has two meetings."]);
    await t.write(1, "");
    await t.write(1, "Friday is free. ");
    expect(t.said().at(-1)).toBe("2.0 Friday is free.");
  });

  it.each(["What is running?", "And tomorrow?", "Also, what is running?", "Yes.", "No.", "No, thanks.", "Go ahead.", "Never mind, I meant nothing.", "Put your shoes on, sweetie."])("%j restarts nothing once the answer has begun", async (text) => {
    const t = await begun();
    await t.say(text);
    expect(t.added()).toEqual([]);
    expect(t.talk.snapshot().working).toEqual({ id: 1, text: "What is on Thursday?" });
  });

  it.each(["Yes.", "No.", "Okay, go ahead.", "Thank you."])("%j joins nothing before it either", async (text) => {
    const t = await talking();
    await t.say("What is on Thursday?");
    await t.say(text);
    expect(t.added()).toEqual([]);
  });

  it("nor do faint words, nor what follows a question of Wright's", async () => {
    const t = await talking();
    await t.say("What is on Thursday?");
    await t.hear({ t: "about", faint: true, noise: false });
    await t.say("I meant Friday.");
    expect(t.added()).toEqual([]);
    const asked = await talking();
    await asked.say("Mail Ana");
    await asked.write(1, "Which Ana do you mean? There are");
    await asked.say("I meant Ana from the garden.");
    expect(asked.added()).toEqual([]);
  });

  it("words begun before the answer count as before it", async () => {
    const t = await talking();
    await t.say("What is on Thursday?");
    await t.hear({ t: "live", text: "And who" });
    await t.write(1, "Thursday has two meetings. The first");
    await t.hear({ t: "turn", text: "And who comes?" });
    expect(t.added()).toEqual(["1 And who comes?"]);
  });

  it("the kernel's no leaves them a message of their own, with a hint that they add to the last one", async () => {
    const t = await begun();
    t.joins.refuse = "acted";
    await t.say("No, I meant Friday.");
    expect(t.talk.snapshot()).toMatchObject({ working: { id: 1 }, waiting: "No, I meant Friday." });
    await t.reply(1, { status: "replied", reply_text: "Thursday has two meetings. The first is at nine." });
    expect(t.asks()[1]).toMatchObject({ text: "No, I meant Friday.", around: { added: true } });
    expect(t.added()).toHaveLength(1);
  });

  it("an answer that is whole and only read out isn't opened again: they go as the next message", async () => {
    const t = await begun();
    await t.reply(1, { status: "replied", reply_text: "Thursday has two meetings. The first is at nine." });
    await t.say("No, I meant Friday.");
    expect(t.added()).toEqual([]);
    expect(t.asks()[1]).toMatchObject({ text: "No, I meant Friday.", around: { added: true } });
    await t.reply(2, { status: "replied", reply_text: "Friday is free." });
    await t.say("What is running?");
    expect(t.asks()[2]?.around).not.toHaveProperty("added");
  });

  it("a session that hasn't begun is asked again until it has, and none of it is a failure the owner reads about", async () => {
    const kept = vi.fn();
    installFailureLog({ keep: kept } as never);
    const t = await talking();
    t.joins.refuse = "not_started";
    await t.say("What is on Thursday?");
    await t.say("I meant Friday.");
    expect(t.talk.snapshot().waiting).toBe("I meant Friday.");
    delete t.joins.refuse;
    await t.settle(300);
    expect(t.talk.snapshot()).toMatchObject({ working: { text: "What is on Thursday?\nI meant Friday." }, waiting: "" });
    installFailureLog(undefined);
    expect(kept).not.toHaveBeenCalled();
  });

  it("a lost answer from the kernel says nothing twice", async () => {
    const t = await talking();
    await t.say("What is on Thursday?");
    t.joins.lost = true;
    await t.say("I meant Friday.");
    await t.reply(1, { status: "replied", reply_text: "Friday is free." });
    expect([t.added().length, t.asks().length, t.talk.snapshot().waiting]).toEqual([1, 1, ""]);
  });

  describe("while they are on their way", () => {
    const slow = async () => {
      const t = await talking();
      await t.say("What is on Thursday?");
      let arrive = (): void => undefined;
      t.joins.before = () => new Promise((done) => (arrive = done));
      await t.say("I meant Friday.");
      return { t, arrive: async () => (delete t.joins.before, arrive(), t.settle(300)) };
    };

    it("more words join after them, and a yes doesn't", async () => {
      const { t, arrive } = await slow();
      await t.say("Only the morning.");
      await arrive();
      expect(t.added()).toEqual(["1 I meant Friday.", "1 Only the morning."]);
      const other = await slow();
      await other.t.say("Yes.");
      await other.arrive();
      expect(other.t.added()).toEqual(["1 I meant Friday."]);
      expect(other.t.talk.snapshot().waiting).toBe("Yes.");
    });

    it("the end of the talk keeps them only when they didn't arrive", async () => {
      const { t, arrive } = await slow();
      t.talk.stop();
      await arrive();
      expect(t.kept).toEqual([]);
      const refused = await slow();
      refused.t.talk.stop();
      refused.t.joins.refuse = "acted";
      await refused.arrive();
      expect(refused.t.kept).toEqual(["I meant Friday."]);
    });

    it("\"stop\" stops the answer that starts again too", async () => {
      const { t, arrive } = await slow();
      await t.say("Stop.");
      await arrive();
      expect(t.stops().at(-1)).toBe(201);
      expect(t.talk.snapshot()).toMatchObject({ working: null, waiting: "", last: { kind: "stopped" } });
    });

    it("an answer that comes in first sends nothing twice", async () => {
      const { t, arrive } = await slow();
      await t.reply(1, { status: "replied", reply_text: "Two meetings." });
      expect(t.asks()).toHaveLength(1);
      t.joins.refuse = "answered";
      await arrive();
      expect(t.asks().map((a) => a.text)).toEqual(["What is on Thursday?", "I meant Friday."]);
    });
  });
});

describe("mute (D310)", () => {
  /** Wright's answer to message 1, with the voice at its second sentence. */
  async function answering() {
    const t = await talking();
    await t.say("What finished since lunch?");
    await t.reply(1, { status: "replied", session_id: 101, reply_text: "Two runs finished. One waits for you." });
    await t.hear({ t: "voice", s: "on", n: 1, i: 0 });
    await t.hear({ t: "voice", s: "on", n: 1, i: 1 });
    t.spoken.length = 0;
    return t;
  }

  it("closes the microphone at once, and nothing after the press is kept, sent, or stops anything", async () => {
    const t = await talking();
    await t.say("What finished since lunch?");
    t.talk.mute();
    // Synchronously: before the main process has even answered.
    expect([t.mic.mutes, t.talk.snapshot().muted, t.talk.snapshot().phase]).toEqual([1, true, "on"]);
    for (const text of ["stop", "Hold on.", "end the talk", "Tell Ana yes.", "yes"]) await t.say(text);
    await t.hear({ t: "level", n: 5 });
    await t.hear({ t: "thinking" });
    await t.hear({ t: "about", faint: false, noise: true });
    await t.hear({ t: "kept-back" });
    expect(t.talk.snapshot()).toMatchObject({ phase: "on", muted: true, live: "", waiting: "", level: 0, thinking: false, working: { text: "What finished since lunch?" } });
    expect([t.asks().length, t.stops(), t.mic.holds, t.mic.stops]).toEqual([1, [], 0, 0]);
  });

  it("Wright finishes, and its answer is spoken", async () => {
    const t = await talking();
    await t.say("What finished since lunch?");
    t.talk.mute();
    await t.reply(1, { status: "replied", session_id: 101, reply_text: "Two runs finished." });
    expect(t.said().at(-1)).toMatch(/Two runs finished\.$/);
    expect(t.talk.snapshot().last).toEqual({ kind: "answer", text: "Two runs finished." });
  });

  it("said, it is the whole sentence, and goes to nobody", async () => {
    const t = await talking();
    await t.say("Mute.");
    expect([t.mic.mutes, t.talk.snapshot().muted, t.talk.snapshot().cutShort, t.asks().length]).toEqual([1, true, "", 0]);
    const other = await talking();
    await other.say("Mute the build notifications.");
    expect([other.mic.mutes, other.asks().length]).toEqual([0, 1]);
  });

  it("while Wright speaks the rest is said, from the start of its sentence: another helper has the voice", async () => {
    const t = await answering();
    t.talk.mute();
    expect(t.said().map((s) => s.slice(s.indexOf(" ") + 1))).toEqual(["One waits for you."]);
    // Said over the voice, "mute" has cut it off first.
    const said = await answering();
    await said.hear({ t: "voice", s: "cut", n: 1 });
    await said.say("Mute.");
    expect(said.said().map((s) => s.slice(s.indexOf(" ") + 1))).toEqual(["One waits for you."]);
    // An answer the owner cut off before stays cut off.
    const before = await answering();
    await before.hear({ t: "voice", s: "cut", n: 1 });
    await before.hear({ t: "noise" });
    before.talk.mute();
    expect(before.said()).toEqual([]);
  });

  it("words half said are dropped, and shown as dropped; whole ones that wait still go", async () => {
    const t = await talking();
    await t.say("What finished since lunch?");
    await t.say("Which one is the oldest?");
    await t.hear({ t: "live", text: "And tell Ana that" });
    t.talk.mute();
    expect(t.talk.snapshot().cutShort).toBe("And tell Ana that");
    await t.hear({ t: "turn", text: "And tell Ana that I agree." });
    await t.reply(1, { status: "replied", session_id: 101, reply_text: "Two runs." });
    await t.settle(CUT_SHORT_MS);
    expect(t.talk.snapshot().cutShort).toBe("");
    t.talk.mic();
    await t.settle();
    await t.hear({ t: "ready" });
    await t.settle(HALF_MS);
    expect(JSON.stringify(t.asks())).not.toContain("Ana");
    expect([...t.asks().map((a) => a.text), ...t.added()].join(" ")).toContain("Which one is the oldest?");
    expect(t.kept).toEqual([]);
  });

  it("the start of a sentence that waited for its end is dropped with it", async () => {
    const t = await talking();
    await t.say("I was wondering if");
    t.talk.mute();
    expect(t.talk.snapshot().cutShort).toBe("I was wondering if");
    await t.settle(2 * HALF_MS);
    expect(t.asks()).toEqual([]);
  });

  it("is not a quiet talk: it doesn't go on hold after the quiet minute, also when that had begun to count", async () => {
    const t = await talking();
    await t.settle(QUIET_MS - SOON_MS + 1);
    expect(t.talk.snapshot().holdsAt).not.toBeNull();
    t.talk.mute();
    expect(t.talk.snapshot().holdsAt).toBeNull();
    await t.settle(10 * QUIET_MS);
    expect([t.talk.snapshot().phase, t.mic.holds]).toEqual(["on", 0]);
  });

  it("forgotten, it ends when a talk on hold would, counted from the last thing that happened", async () => {
    const t = await talking();
    await t.say("What finished since lunch?");
    t.talk.mute();
    // However long Wright works.
    await t.settle(2 * HELD_MS);
    expect(t.talk.snapshot().phase).toBe("on");
    await t.reply(1, { status: "replied", session_id: 101, reply_text: "Two runs." });
    await t.hear({ t: "voice", s: "done", n: t.spoken.at(-1)?.n ?? 0 });
    await t.settle(HELD_MS - 60_000);
    expect(t.talk.snapshot().phase).toBe("on");
    await t.settle(2 * 60_000);
    expect(t.talk.snapshot()).toMatchObject({ phase: "off", problem: "muted" });
    const never = await talking({ held: null });
    never.talk.mute();
    await never.settle(5 * HELD_MS);
    expect(never.talk.snapshot().phase).toBe("on");
  });

  it("unmuted, the owner is heard once the microphone is open, and quiet counts again", async () => {
    const t = await talking();
    t.talk.mute();
    t.talk.mic();
    await t.settle();
    expect([t.mic.starts, t.talk.snapshot().phase, t.talk.snapshot().muted]).toEqual([2, "starting", true]);
    await t.hear({ t: "live", text: "too early" });
    expect(t.talk.snapshot().live).toBe("");
    await t.hear({ t: "ready" });
    expect(t.talk.snapshot()).toMatchObject({ phase: "on", muted: false });
    await t.say("What is running?");
    expect(t.asks().length).toBe(1);
    await t.reply(1, { status: "failed" });
    await t.settle(QUIET_MS + 1_000);
    expect(t.talk.snapshot().held).toBe("quiet");
  });

  it("pressed again while the microphone opens, it stays muted; one that can't say why stays muted too", async () => {
    const t = await talking();
    t.talk.mute();
    t.talk.mic();
    t.talk.mic();
    await t.settle();
    await t.hear({ t: "ready" });
    expect(t.talk.snapshot()).toMatchObject({ phase: "on", muted: true });
    t.mic.answer = "unknown";
    t.talk.mic();
    await t.settle();
    expect(t.talk.snapshot()).toMatchObject({ phase: "on", muted: true, problem: null });
    t.mic.answer = "refused";
    t.talk.mic();
    await t.settle();
    expect(t.talk.snapshot()).toMatchObject({ phase: "off", problem: "refused" });
  });

  it("hold, a lock and sleep still hold it, and carrying on is muted again", async () => {
    const t = await answering();
    t.talk.mute();
    for (const hold of [() => t.talk.hold(), () => void t.hear({ t: "ended", why: "locked" }), () => void t.hear({ t: "ended", why: "asleep" }), () => void t.hear({ t: "ended", why: "dark" })]) {
      hold();
      await t.settle();
      expect(t.talk.snapshot()).toMatchObject({ phase: "hold", muted: true });
      await t.talk.carryOn();
      expect(t.talk.snapshot()).toMatchObject({ phase: "on", muted: true, held: null });
    }
    // The microphone was opened once, at the start.
    expect([t.mic.starts, t.mic.mutes]).toEqual([1, 5]);
    // On hold the microphone's place carries on, still muted. Then it is the way back to being heard.
    t.talk.hold();
    t.talk.mic();
    expect(t.talk.snapshot()).toMatchObject({ phase: "on", muted: true });
    t.talk.mic();
    await t.settle();
    await t.hear({ t: "ready" });
    expect([t.mic.starts, t.talk.snapshot().muted]).toEqual([2, false]);
  });

  it("a mute that didn't work ends the talk: nobody may think that they are muted when they aren't", async () => {
    const t = await talking();
    t.mic.takesMute = false;
    t.talk.mute();
    await t.settle();
    expect([t.talk.snapshot().phase, t.mic.stops]).toEqual(["off", 1]);
  });

  it("no card is read while muted, nor after; one that was being read waits", async () => {
    const t = await talking();
    await t.say("Write to Ana.");
    t.talk.mute();
    await t.reply(1, { status: "replied", session_id: 101, reply_text: "The email waits for you." });
    await t.hear({ t: "voice", s: "done", n: t.spoken.at(-1)?.n ?? 0 });
    await t.settle(5_000);
    expect(t.cards).toEqual([]);
    t.talk.mic();
    await t.settle();
    await t.hear({ t: "ready" });
    await t.hear({ t: "noise" });
    expect(t.cards).toEqual([]);
    const during = await talking();
    await during.hear({ t: "card", s: "listening", id: 7, ask: "Say your phrase.", until: Date.now() + 10_000 });
    during.talk.mute();
    expect(during.talk.snapshot().card).toBeNull();
    await during.hear({ t: "card", s: "over", id: 7, how: "ended" });
    expect(during.talk.snapshot().last).toMatchObject({ kind: "card", how: "ended" });
    const said = await talking();
    await said.hear({ t: "card", s: "listening", id: 7, ask: "Say your phrase.", until: Date.now() + 10_000 });
    await said.hear({ t: "card", s: "over", id: 7, how: "mute" });
    expect([said.mic.mutes, said.talk.snapshot().muted]).toEqual([1, true]);
  });

  it("an owner's own phrase that is the same word keeps what they picked it for", async () => {
    const t = setup();
    (t.bridge as { talkPhrases?: unknown }).talkPhrases = { get: async () => ({ ...TALK_PHRASES, hold: [{ text: "mute", heard: [] }] }) };
    await t.talk.start();
    await t.hear({ t: "ready" });
    await t.say("Mute.");
    expect([t.mic.holds, t.mic.mutes]).toEqual([1, 0]);
  });

  it("works in a requirement chat's talk", async () => {
    const t = setup();
    await t.talk.start({ workspace: 5, thread: 3 });
    await t.hear({ t: "ready" });
    await t.say("Mute.");
    await t.say("That's all.");
    expect([t.talk.snapshot().muted, t.writes()]).toEqual([true, []]);
  });
});

describe("Studio says that something waits (D310)", () => {
  const cards = (...ids: number[]) => ids.map((id) => ({ id, session: null, answer: null }));
  const needs = (t: Awaited<ReturnType<typeof talking>>) => t.said().filter((s) => s.endsWith(NEEDS_YOU)).length;
  const gap = 3 * GAP_MS;

  it("once for each new card, several in one sentence, and nothing for what waited before the talk", async () => {
    const t = setup();
    t.talk.waits(cards(1, 2));
    await t.talk.start();
    await t.hear({ t: "ready" });
    t.talk.waits(cards(1, 2));
    await t.settle(gap);
    expect(needs(t)).toBe(0);
    t.talk.waits(cards(1, 2, 3, 4));
    await t.settle(gap);
    expect(needs(t)).toBe(1);
    expect(t.talk.snapshot().notice).toBe(NEEDS_YOU);
    const n = t.spoken.at(-1)?.n ?? 0;
    await t.hear({ t: "voice", s: "on", n, i: 0 });
    await t.hear({ t: "voice", s: "done", n });
    expect(t.talk.snapshot().notice).toBeNull();
    t.talk.waits(cards(2, 3, 4));
    t.talk.waits(cards(1, 2, 3, 4));
    await t.settle(10 * gap);
    expect(needs(t)).toBe(1);
    expect([t.asks().length, t.cards.length]).toEqual([0, 0]);
  });

  it("muted too, and not on hold: then it comes after", async () => {
    const t = await talking();
    t.talk.waits([]);
    t.talk.mute();
    t.talk.waits(cards(1));
    await t.settle(gap);
    expect(needs(t)).toBe(1);
    const held = await talking();
    held.talk.waits([]);
    held.talk.hold();
    held.talk.waits(cards(1, 2));
    await held.settle(10 * gap);
    expect(needs(held)).toBe(0);
    // One of them was settled meanwhile, and the other still waits.
    held.talk.waits(cards(2));
    await held.talk.carryOn();
    await held.hear({ t: "ready" });
    await held.settle(gap);
    expect(needs(held)).toBe(1);
  });

  it("never over the owner or Wright: it waits for a gap, and after a question for its answer", async () => {
    const t = await talking();
    t.talk.waits([]);
    await t.hear({ t: "live", text: "What is" });
    t.talk.waits(cards(1));
    await t.settle(gap);
    expect(needs(t)).toBe(0);
    await t.hear({ t: "turn", text: "What is the oldest one?" });
    await t.settle(gap);
    await t.reply(1, { status: "replied", session_id: 101, reply_text: "Lane 34. Shall I open it?" });
    const n = t.spoken.at(-1)?.n ?? 0;
    await t.hear({ t: "voice", s: "on", n, i: 1 });
    await t.settle(5_000);
    expect(needs(t)).toBe(0);
    await t.hear({ t: "voice", s: "done", n });
    await t.settle(ANSWER_MS - 2 * GAP_MS);
    expect(needs(t)).toBe(0);
    await t.settle(2 * gap);
    expect(needs(t)).toBe(1);
  });

  it("a yes after it is not counted as an answer to what Wright read out before", async () => {
    const t = await talking();
    t.talk.waits([]);
    await t.say("Pause lane 34.");
    await t.reply(1, { status: "replied", session_id: 101, reply_text: `I would pause lane 34. ${ASKS_YES}` });
    const n = t.spoken.at(-1)?.n ?? 0;
    await t.hear({ t: "voice", s: "on", n, i: 0 });
    await t.hear({ t: "voice", s: "on", n, i: 1 });
    await t.hear({ t: "voice", s: "done", n });
    t.talk.waits(cards(1));
    await t.settle(ANSWER_MS + gap);
    expect(needs(t)).toBe(1);
    await t.say("Yes.");
    expect(t.asks()[1]?.heard).toBeUndefined();
  });

  it("leaves out a card that was settled before the gap, and one that is read out", async () => {
    const t = await talking();
    t.talk.waits([]);
    await t.hear({ t: "live", text: "What is" });
    t.talk.waits(cards(1));
    t.talk.waits([]);
    await t.hear({ t: "noise" });
    await t.hear({ t: "card", s: "reading", id: 2, now: "An email.", rest: "" });
    t.talk.waits(cards(2));
    await t.hear({ t: "card", s: "over", id: 2, how: "kept" });
    await t.settle(10 * gap);
    expect(needs(t)).toBe(0);
  });

  it("muted before a word of it was heard, it is said again; cut off later, it isn't", async () => {
    const t = await talking();
    t.talk.waits([]);
    t.talk.waits(cards(1));
    await t.settle(gap);
    t.talk.mute();
    await t.settle(gap);
    expect(needs(t)).toBe(2);
    await t.hear({ t: "voice", s: "on", n: t.spoken.at(-1)?.n ?? 0, i: 0 });
    t.talk.mic();
    await t.settle();
    await t.hear({ t: "ready" });
    await t.settle(10 * gap);
    expect(needs(t)).toBe(2);
  });

  it("then \u201cread the card\u201d reads the one that came with Wright's answer, once the owner is heard again", async () => {
    const t = await talking();
    t.takesCards.now = true;
    t.talk.waits([]);
    await t.say("Write to Ana.");
    t.talk.mute();
    await t.reply(1, { status: "replied", session_id: 101, reply_text: "The email is ready." });
    await t.hear({ t: "voice", s: "done", n: t.spoken.at(-1)?.n ?? 0 });
    t.talk.waits([{ id: 7, session: 101, answer: 101 }]);
    await t.settle(gap);
    expect([needs(t), t.cards]).toEqual([1, []]);
    t.talk.mic();
    await t.settle();
    await t.hear({ t: "ready" });
    await t.say("Read the card again.");
    expect(t.cards).toEqual([{ card: 7 }]);
  });
});
