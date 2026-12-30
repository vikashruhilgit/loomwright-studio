// A card approved by voice, from its first word to its last: what is said, what counts as the owner's phrase, and that anything
// else leaves the card waiting. The kernel, the voice, the microphone and the phrase are made up.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TALK_PHRASES } from "../src/api/contract";
import type { ApiResult, TalkCard, TalkEvent, TalkPhrases } from "../src/api/contract";
import { createTalk } from "./talk";
import type { Ears } from "./talk";
import { HEARD } from "./approval-phrase";
import type { PhraseRead } from "./approval-phrase";
import { AFTER_MS, HEARD_MS, HUSH_MS, KEYCHAIN_MS, KEYCHAIN_SAY_MS, OWN_MS, SENT_MS, STILL_MS, TONE_MS, createVoiceApproval, linesOf } from "./voice-approval";

const PHRASE = "purple kettle dancing";
/** What the owner says to hold and end a talk: the first ones, and one more for each (D277). */
const OWN: TalkPhrases = { hold: [...TALK_PHRASES.hold, { text: "hang on", heard: [] }], end: [...TALK_PHRASES.end, { text: "goodbye studio", heard: [] }] };
const LISTEN_MS = 10_000;
const STOP_MS = 5_000;
beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

type Card = { voice: boolean; reason?: string; message?: string; read?: string[]; email?: boolean };

/** The real talk and the real voice approval over a stand-in helper and kernel. The kernel keeps its own two tries. */
async function setup(cards: Record<number, Card> = { 7: { voice: true, email: true } }, phrase: PhraseRead | (() => Promise<PhraseRead>) = [PHRASE], on_: boolean | null = true) {
  const told: TalkEvent[] = [];
  const voice: { t: string; n: number; i?: number; text?: string }[] = [];
  const calls: string[] = [];
  const answers = new Map<string, () => ApiResult<unknown>>();
  let wrong = 0;
  let result: { outcome: string | null; next: number | null } = { outcome: "sent", next: null };
  let on: Parameters<Ears["open"]>[0] | undefined;
  /** What the helper answers when it is asked whether it heard everything: at once, unless a test says otherwise. */
  const ears_ = { line: "done" as "done" | "failed" | "cut" | "on" | null, tone: "done", answer: (n: number): unknown => ({ t: "watched", n, ok: true }) };
  const heard = (o: { t: string; n: number }): void => {
    // `HEARD` is said to its end, unless a test says otherwise.
    const line = o.t === "end" && voice.at(-2)?.text === HEARD && ears_.line !== null ? { t: "voice", s: ears_.line, n: o.n, i: 0 } : undefined;
    const answer = line ?? (o.t === "ring" ? { t: "voice", s: ears_.tone, n: o.n } : o.t === "watched" ? ears_.answer(o.n) : undefined);
    if (answer !== undefined) void Promise.resolve().then(() => on?.line(JSON.stringify(answer)));
  };
  let speaker: Parameters<Ears["speak"]>[0] | undefined;
  const ears: Ears = {
    problem: () => null,
    speak: (given) => ((speaker = given), { close: () => void (speaker = undefined), tell: (line) => (JSON.parse(line).t === "voice" ? undefined : void voice.push(JSON.parse(line))) }),
    open: (given) => ((on = given), { close: () => void (on = undefined), tell: (line) => (JSON.parse(line).t === "voice" ? undefined : void voice.push(JSON.parse(line)), heard(JSON.parse(line))) }),
  };
  const ok = (body: unknown): ApiResult<unknown> => ({ ok: true, status: 200, body });
  const kernel = async (method: string, path: string, body?: Readonly<Record<string, string>>): Promise<ApiResult<unknown>> => {
    if (path === "/voice-approval") return on_ === null ? { ok: false, status: 500, body: { error: "x" } } : ok({ on: on_ });
    const [, , id, step] = path.split("/");
    calls.push(step === "heard" ? `heard ${body?.heard}` : (step ?? `${method} ${path.replace("/voice-approval/", "")}`));
    const given = answers.get(step ?? "cards");
    if (given !== undefined) return given();
    if (step === undefined) return ok({ cards: Object.entries(cards).map(([n, c]) => ({ id: Number(n), voice: c.voice, reason: c.reason, message: c.message })) });
    if (step === "read") return ok({ pass: "pass-pass", read: cards[Number(id)]?.read ?? ["An email to ana at example dot org.", "It says:", "Saturday works. We bring the cake."], ask: "To send it, say your approval phrase." });
    if (step === "listen") return ok({ listen_ms: LISTEN_MS });
    if (step === "heard") return ok(body?.heard === "matched" ? { next: "tone" } : { next: body?.heard === "none" || (wrong += 1) > 1 ? "waiting" : "again" });
    if (step === "toned") return ok({ stop_ms: STOP_MS });
    if (step === "result") return ok({ email: cards[Number(id)]?.email === true, ...result });
    return ok({});
  };
  const approval = createVoiceApproval({ kernel, phrase: async () => (typeof phrase === "function" ? phrase() : phrase), talkPhrases: async () => OWN, say: (l) => talk.say(l), hush: (n) => talk.hush(n), ring: () => talk.ring(), watch: (t, n) => talk.watch(t, n), tell: (e) => void told.push(e) });
  const talk = createTalk({ ears, gate: approval, microphone: async () => "allowed", voice: async () => ({ name: "Tessa", wordsPerMinute: 200 }), longest: async () => null, tell: (e) => void told.push(e) });
  const settle = (ms = 0): Promise<unknown> => vi.advanceTimersByTimeAsync(ms);
  const line = async (o: unknown): Promise<unknown> => (on?.line(JSON.stringify(o)), settle());
  const started = typeof phrase === "function" ? undefined : await talk.start();
  if (typeof phrase !== "function") {
    await line({ t: "ready" });
    told.length = 0;
  }
  const last = () => voice.filter((v) => v.t === "say").at(-1)?.n ?? -1;
  return {
    talk,
    started,
    mic: () => on !== undefined,
    /** A line from the helper that only speaks, while the owner is muted. */
    muted: async (o: unknown) => (speaker?.line(JSON.stringify(o)), settle()),
    approval,
    told,
    calls,
    voice,
    ears: ears_,
    /** Lines that come in one piece. */
    burst: (...all: unknown[]) => all.forEach((o) => on?.line(JSON.stringify(o))),
    settle,
    line,
    answers,
    /** The helper has said the newest lines to their end. */
    said: () => line({ t: "voice", s: "done", n: last() }),
    cut: (i: number) => line({ t: "voice", s: "on", n: last(), i }).then(() => line({ t: "voice", s: "cut", n: last() })),
    say: async (text: string) => (await line({ t: "live", text }), line({ t: "turn", text })),
    lines: () => voice.filter((v) => v.t === "say").map((v) => v.text),
    states: () => told.filter((e): e is TalkCard => e.t === "card").map((e) => (e.s === "over" ? `over ${e.how}` : e.s)),
    set: (r: typeof result) => void (result = r),
    /** Reads card 7 out, and waits for the phrase. */
    async listening() {
      void approval.cards({ message: 3 });
      await settle();
      await this.said();
      await settle(HUSH_MS);
    },
  };
}

describe("one card", () => {
  it("is read out whole, and sent 5 seconds after the phrase", async () => {
    const t = await setup();
    await t.listening();
    expect(t.lines()).toEqual(["An email to ana at example dot org.", "It says:", "Saturday works.", "We bring the cake.", "After the tone, any word within five seconds calls it off.", "To send it, say your approval phrase."]);
    expect(t.calls).toEqual(["GET cards?message=3", "read", "listen"]);
    await t.say("Purple kettle dancing.");
    expect(t.calls.slice(3)).toEqual(["heard matched", "toned"]);
    await t.settle(STOP_MS - 1);
    expect(t.calls).not.toContain("finish");
    await t.settle(AFTER_MS + 200);
    expect(t.calls.slice(5)).toEqual(["finish", "result"]);
    expect(t.states()).toEqual(["reading", "listening", "heard", "stopping", "sending", "over sent"]);
    // Nothing of it reached the window: not the phrase, and no turn.
    expect(JSON.stringify(t.told)).not.toMatch(/kettle/i);
    expect(t.told.filter((e) => e.t === "turn" || e.t === "live")).toEqual([]);
  });

  it("Gmail's own question follows, and takes the phrase again", async () => {
    const t = await setup({ 7: { voice: true, email: true }, 8: { voice: true, email: true, read: ["Before it goes out, Gmail asks: Send this?"] } });
    t.set({ outcome: "service_asks", next: 8 });
    void t.approval.cards({ card: 7 });
    await t.settle();
    await t.said();
    await t.settle(HUSH_MS);
    await t.say(PHRASE);
    await t.settle(STOP_MS + AFTER_MS + 200);
    expect(t.lines().slice(-2)).toEqual(["Before it goes out, Gmail asks: Send this?", "To send it, say your approval phrase."]);
    t.set({ outcome: "sent", next: null });
    await t.said();
    await t.settle(HUSH_MS);
    expect(t.calls.filter((c) => c === "finish")).toHaveLength(1);
    await t.say(PHRASE);
    await t.settle(STOP_MS + AFTER_MS + 200);
    expect(t.states().at(-1)).toBe("over sent");
  });

  it.each(["Yes.", "Yes, go ahead.", "Send it, please."])("%j never approves it, and says what does", async (yes) => {
    const t = await setup();
    await t.listening();
    await t.say(yes);
    expect([t.calls.at(-1), t.states().at(-1), t.lines().at(-1)]).toEqual(["heard not_matched", "again", "Yes isn't enough. Say your approval phrase. One more try."]);
    await t.said();
    await t.settle(HUSH_MS);
    await t.say(yes);
    expect([t.states().at(-1), t.calls.includes("finish")]).toEqual(["over wrong", false]);
  });

  it.each(["okay purple kettle dancing", "purple kettle dancing please", "purple kettle", "purple kettles dancing"])("%j isn't the phrase, alone", async (text) => {
    const t = await setup();
    await t.listening();
    await t.say(text);
    expect(t.calls.at(-1)).toBe("heard not_matched");
  });

  it.each(["No.", "No, don't send it.", "Wait.", "Don't.", "Stop.", "Never mind."])("%j leaves it waiting, and is no wrong try", async (no) => {
    const t = await setup();
    await t.listening();
    await t.say(no);
    expect(t.states().at(-1)).toMatch(/^over (no|kept)$/);
    expect(t.calls.filter((c) => c.startsWith("heard"))).toEqual([]);
    expect(t.calls.at(-1)).toBe("stop");
  });

  it("nobody answering leaves it waiting, and a phrase begun in time may end late", async () => {
    const t = await setup();
    await t.listening();
    await t.settle(LISTEN_MS + 300);
    expect([t.states().at(-1), t.calls.slice(3)]).toEqual(["over quiet", ["heard none", "stop"]]);
    const late = await setup();
    await late.listening();
    await late.settle(LISTEN_MS - 200);
    await late.line({ t: "live", text: "Purple" });
    await late.settle(1_000);
    await late.line({ t: "turn", text: PHRASE });
    expect(late.calls.at(-1)).toBe("toned");
  });
});

describe("what can't answer it", () => {
  it("words begun while Studio was still speaking", async () => {
    const t = await setup();
    void t.approval.cards({ message: 3 });
    await t.settle();
    await t.line({ t: "live", text: "Purple" });
    await t.said();
    await t.settle(HUSH_MS);
    await t.line({ t: "turn", text: PHRASE });
    expect(t.calls.filter((c) => c.startsWith("heard"))).toEqual([]);
    expect(t.told.at(-1)).toMatchObject({ s: "listening", again: "early" });
    await t.say(PHRASE);
    expect(t.calls.at(-1)).toBe("toned");
  });

  it("the phrase while it is read: the reading goes on from its sentence, and nothing is approved", async () => {
    const t = await setup();
    void t.approval.cards({ message: 3 });
    await t.settle();
    await t.cut(2);
    await t.say(PHRASE);
    expect(t.lines().slice(6)).toEqual(["Saturday works.", "We bring the cake.", "After the tone, any word within five seconds calls it off.", "To send it, say your approval phrase."]);
    expect(t.calls).toEqual(["GET cards?message=3", "read"]);
    for (let i = 0; i < 3; i += 1) {
      await t.cut(0);
      await t.say("ba ba");
    }
    expect(t.states().at(-1)).toBe("over noise");
  });

  it("Studio's own words, coming back late", async () => {
    const t = await setup();
    await t.listening();
    await t.say("say your approval");
    expect(t.calls.at(-1)).toBe("listen");
  });

  it("a card with the phrase in its text isn't read out at all", async () => {
    const t = await setup({ 7: { voice: true, read: ["It says:", "I saw a purple kettle, dancing."] } });
    void t.approval.cards({ message: 3 });
    await t.settle();
    expect([t.states(), t.calls.at(-1)]).toEqual([["over press"], "stop"]);
    expect(t.lines()).toEqual(["Card 7.", "Studio can't take a spoken answer for this one, so it needs your press."]);
  });
});

describe("stopping it", () => {
  it.each([
    ["stop", (t: Awaited<ReturnType<typeof setup>>) => t.line({ t: "live", text: "Stop" }), "over kept"],
    ["no", (t) => t.say("No!"), "over kept"],
    ["Esc", (t) => (t.approval.cancel(), t.settle()), "over kept"],
    ["hold on", (t) => t.say("Hold on."), "over hold"],
    ["the owner's own hold phrase", (t) => t.say("Hang on."), "over hold"],
    ["the owner's own end phrase", (t) => t.say("Goodbye, studio."), "over end-talk"],
    ["a word nobody listed, still being said", (t) => t.line({ t: "live", text: "Um" }), "over kept"],
    ["End talk", (t) => (t.talk.stop("stopped"), t.settle()), "over ended"],
    ["the talk said to end", (t) => t.line({ t: "turn", text: "End the talk." }), "over end-talk"],
    ["a locked screen", (t) => (t.talk.stop("locked"), t.settle()), "over ended"],
  ] as [string, (t: Awaited<ReturnType<typeof setup>>) => Promise<unknown>, string][])("%s in the 5 seconds", async (_, act, end) => {
    const t = await setup();
    await t.listening();
    await t.say(PHRASE);
    await t.settle(4_000);
    await act(t);
    await t.settle(10_000);
    expect([t.states().at(-1), t.calls.includes("finish"), t.calls.at(-1)]).toEqual([end, false, "stop"]);
  });

  it("stop while it is read, and the rest of that word goes nowhere", async () => {
    const t = await setup();
    void t.approval.cards({ message: 3 });
    await t.settle();
    await t.line({ t: "live", text: "Stop" });
    expect(t.states().at(-1)).toBe("over kept");
    await t.line({ t: "turn", text: "Stop" });
    expect(t.told.filter((e) => e.t === "turn")).toEqual([]);
    await t.say("What's next?");
    expect(t.told.at(-1)).toEqual({ t: "turn", text: "What's next?" });
  });

  it.each([["changed", "over changed"], ["not_waiting", "over pressed"], ["stopped", "over off"], ["too_late", "over failed"]])("the kernel's %s at the last step ends it", async (error, end) => {
    const t = await setup();
    t.answers.set("finish", () => ({ ok: false, status: 409, body: { error, message: "x" } }));
    await t.listening();
    await t.say(PHRASE);
    await t.settle(STOP_MS + AFTER_MS + 200);
    expect(t.states().at(-1)).toBe(end);
  });
});

describe("a card's name in Studio's own answer", () => {
  it("with the phrase in it, only its number is said", async () => {
    const t = await setup();
    expect(t.approval.aloud(`Card 7, your email to ${PHRASE} at example dot org.`)).toBe("Card 7.");
    for (const text of ["Card 7, your email to ana at example dot org.", "Two lanes run."]) expect(t.approval.aloud(text)).toBe(text);
  });
});

describe("a plain no outside the question (D262)", () => {
  it.each(["No.", "No, don't send it.", "Okay, no."])("%j while the card is read ends the reading; the card stays", async (no) => {
    const t = await setup();
    void t.approval.cards({ message: 3 });
    await t.settle();
    await t.cut(1);
    await t.say(no);
    expect([t.states().at(-1), t.lines().at(-1), t.calls.at(-1)]).toEqual(["over no", "OK. The card stays in Approvals.", "stop"]);
    expect(t.told.filter((e) => e.t === "turn")).toEqual([]);
    expect(t.calls).not.toContain("finish");
  });

  it("other words while it is read don't end it", async () => {
    const t = await setup();
    void t.approval.cards({ message: 3 });
    await t.settle();
    await t.cut(1);
    await t.say("No idea who that is");
    expect(t.states().at(-1)).toBe("reading");
  });

  const sending = async (outcome: { outcome: string | null; next: number | null }) => {
    const t = await setup({ 7: { voice: true, email: true }, 8: { voice: true, email: true } });
    t.set({ outcome: null, next: null });
    void t.approval.cards({ card: 7 });
    await t.settle();
    await t.said();
    await t.settle(HUSH_MS);
    await t.say(PHRASE);
    await t.settle(STOP_MS + AFTER_MS + 200);
    expect(t.states().at(-1)).toBe("sending");
    await t.say("No.");
    // It reaches nobody, and Studio goes on waiting for what became of the email.
    expect([t.told.some((e) => e.t === "turn"), t.states().at(-1)]).toEqual([false, "sending"]);
    t.set(outcome);
    await t.settle(1_000);
    return t;
  };

  it("while Gmail is asked: its question isn't read, and its card stays", async () => {
    const t = await sending({ outcome: "service_asks", next: 8 });
    expect(t.told.at(-1)).toEqual({ t: "card", s: "over", id: 8, how: "no" });
    expect([t.lines().at(-1), t.calls.filter((c) => c === "read").length, t.calls.filter((c) => c === "finish").length]).toEqual(["OK. The card stays in Approvals.", 1, 1]);
  });

  it("but it never says that an email stayed that was approved already", async () => {
    const sent = await sending({ outcome: "sent", next: null });
    expect([sent.states().at(-1), sent.lines().at(-1)]).toEqual(["over sent", "It was approved already, and it's sent."]);
    const slow = await sending({ outcome: null, next: null });
    await slow.settle(SENT_MS);
    expect([slow.states().at(-1), slow.lines().at(-1)]).toEqual(["over approved", "You had approved it already, so I can't stop it. Look at the card."]);
  });
});

describe("which cards", () => {
  it("none while it is off, without a phrase, or when the owner spoke meanwhile", async () => {
    const off = await setup({ 7: { voice: false, reason: "off" } });
    expect(await off.approval.cards({ all: true })).toBe(false);
    const none = await setup(undefined, "none", false);
    expect(await none.approval.cards({ all: true })).toBe(false);
    expect([off.told, none.told, none.calls]).toEqual([[], [], []]);
    const busy = await setup();
    const asked = busy.approval.cards({ message: 3 });
    await busy.line({ t: "turn", text: "And the lanes?" });
    await asked;
    expect(busy.calls).toEqual(["GET cards?message=3"]);
  });

  it("says why the owner's own card needs a press, and opens nothing for a list without one", async () => {
    const t = await setup({ 7: { voice: false, reason: "needs_press", message: "This is your first email to this address, so it needs your press." } });
    await t.approval.cards({ message: 3 });
    expect(t.told).toEqual([{ t: "card", s: "over", id: 7, how: "press", text: "This is your first email to this address, so it needs your press." }]);
    await t.settle();
    expect(t.lines()).toEqual(["This is your first email to this address, so it needs your press."]);
    await t.approval.cards({ all: true });
    expect(t.states().at(-1)).toBe("over none");
  });

  it("names the card and why, a sentence at a time, and never an address with the phrase in it", async () => {
    const t = await setup({ 7: { voice: false, reason: "needs_press", message: "Card 7, your email to ana at example dot org. Gmail's question can't be read out loud, so it needs your press." } });
    await t.approval.cards({ message: 3 });
    await t.settle();
    expect(t.lines()).toEqual(["Card 7, your email to ana at example dot org.", "Gmail's question can't be read out loud, so it needs your press."]);
    const own = await setup({ 7: { voice: false, reason: "needs_press", message: `Card 7, your email to ${PHRASE} at example dot org. It needs your press.` } });
    await own.approval.cards({ message: 3 });
    await own.settle();
    expect(own.lines()).toEqual(["Card 7.", "It needs your press."]);
    expect(JSON.stringify(own.told)).not.toContain("kettle");
  });

  it("goes on to the next after a no, and stops after a stop", async () => {
    const t = await setup({ 7: { voice: true }, 8: { voice: true }, 9: { voice: false, reason: "needs_press" } });
    const all = t.approval.cards({ all: true });
    await t.settle();
    await t.said();
    await t.settle(HUSH_MS);
    await t.say("No.");
    expect(t.lines().slice(6, 8)).toEqual(["OK. The card stays in Approvals.", "An email to ana at example dot org."]);
    await t.line({ t: "live", text: "stop" });
    await all;
    expect(t.states().filter((s) => s.startsWith("over"))).toEqual(["over no", "over kept"]);
  });
});

describe("between cards", () => {
  it("a turn with the phrase in it is dropped, and hidden while it is said", async () => {
    const t = await setup();
    await t.line({ t: "live", text: "Okay purple ket" });
    await t.line({ t: "turn", text: "Okay, purple cattle dancing." });
    await t.line({ t: "turn", text: "What waits for me?" });
    expect(t.told).toEqual([{ t: "live", text: "Okay •••" }, { t: "kept-back" }, { t: "turn", text: "What waits for me?" }]);
  });

  it("the window's voice waits during a card, and its numbers stay its own after it", async () => {
    const t = await setup();
    t.talk.speak({ t: "say", n: 1, i: 0, text: "It's on a card." });
    await t.settle();
    await t.line({ t: "voice", s: "done", n: 1 });
    await t.listening();
    t.talk.speak({ t: "say", n: 2, i: 0, text: "Too early" });
    await t.settle();
    expect(t.lines()).not.toContain("Too early");
    await t.say("No.");
    await t.settle();
    t.talk.speak({ t: "say", n: 2, i: 0, text: "Next." });
    await t.settle();
    const n = t.voice.at(-1)?.n ?? 0;
    expect(n).toBeGreaterThan(3);
    await t.line({ t: "voice", s: "on", n, i: 0 });
    expect(t.told.filter((e) => e.t === "voice")).toEqual([{ t: "voice", s: "done", n: 1 }, { t: "voice", s: "on", n: 2, i: 0 }]);
  });

  it("an email that takes long is left to its card", async () => {
    const t = await setup();
    t.set({ outcome: null, next: null });
    await t.listening();
    await t.say(PHRASE);
    await t.settle(STOP_MS + AFTER_MS + SENT_MS + 1_000);
    expect([t.states().at(-1), t.approval.busy()]).toEqual(["over approved", false]);
  });
});

// The Mac writes a word down while it is said, and settles the sentence seconds later.
describe("the 5 seconds, as the Mac really hears them", () => {
  const matched = async () => {
    const t = await setup();
    await t.listening();
    await t.say(PHRASE);
    return t;
  };

  it.each(["No", "Oh no, stop", "Actually no", "Please don't send it", "Hey, don't", "Um, no", "Hold on a second", "Hang on", "Nah", "Not that one", "Abort", "That's the wrong address", "Five seconds. Stop", "Five seconds. No, don't send it", "and now the weather, stop, it will rain"])("%j stops it, though the sentence is settled too late", async (text) => {
    const t = await matched();
    await t.settle(4_800);
    await t.line({ t: "live", text });
    await t.settle(4_700);
    await t.line({ t: "turn", text });
    await t.settle(5_000);
    expect([t.states().at(-1), t.calls.includes("finish")]).toEqual(["over kept", false]);
  });

  it("a no begun in the last moment is written down after it, and still counts", async () => {
    const t = await matched();
    await t.settle(STOP_MS + 1_000);
    await t.line({ t: "live", text: "No" });
    await t.settle(5_000);
    expect(t.calls).not.toContain("finish");
  });

  it.each([
    ["november rain falling", "No"], ["northern lights dancing", "No!"], ["nothing rhymes orange", "no"], ["waiter brings otters", "Wait"], ["cancelled purple trains", "Cancel!"],
    ["five north stars", "north"], [PHRASE, "Purple"], [PHRASE, "dancing"], [PHRASE, "Purple kettle dancing"], [PHRASE, "Five seconds"], [PHRASE, "hm"],
  ])("after %j, %j stops it, however much it is like the phrase", async (phrase, text) => {
    for (const settled of [true, false]) {
      const t = await setup(undefined, [phrase]);
      await t.listening();
      await t.say(phrase);
      await t.settle(2_800);
      await t.line({ t: settled ? "turn" : "live", text });
      await t.line({ t: "noise" });
      await t.settle(STOP_MS + 5_000);
      expect([t.states().at(-1), t.calls.includes("finish")]).toEqual(["over kept", false]);
    }
  });

  it("a word that is live once isn't forgotten when the settled words lack it", async () => {
    const t = await setup();
    await t.listening();
    await t.line({ t: "live", text: PHRASE });
    await t.settle(STILL_MS + 300);
    expect(t.states().at(-1)).toBe("heard");
    await t.line({ t: "live", text: `${PHRASE} hey` });
    await t.line({ t: "turn", text: PHRASE });
    await t.settle(STOP_MS + 5_000);
    expect(t.states().at(-1)).toBe("over kept");
  });

  it.each([[`to.. ${PHRASE}`, "over sent"], [`No, ${PHRASE}`, "over kept"], [`Nah ${PHRASE}`, "over kept"], [`Never ${PHRASE}`, "over kept"], [`${PHRASE} to`, "over kept"], [`oh dear ${PHRASE}`, "over kept"]])("the phrase counted while it was said, and is settled as %j: %s", async (text, how) => {
    const t = await setup();
    await t.listening();
    await t.line({ t: "live", text: PHRASE });
    await t.settle(STILL_MS + 300);
    await t.line({ t: "turn", text });
    await t.settle(STOP_MS + 5_000);
    expect(t.states().at(-1)).toBe(how);
  });

  it("Studio says nothing in the 5 seconds: a tone, and what it means is said before the question", async () => {
    const t = await matched();
    const before = t.lines();
    expect(before.slice(-3)).toEqual(["After the tone, any word within five seconds calls it off.", "To send it, say your approval phrase.", HEARD]);
    await t.settle(STOP_MS);
    expect(t.lines()).toEqual(before);
    expect(t.voice.filter((v) => v.t === "ring")).toHaveLength(1);
  });

  it("a no, or the end of the talk, in the same moment as the helper's yes still counts", async () => {
    for (const [then, how] of [[[{ t: "live", text: "No" }], "over kept"], [[{ t: "turn", text: "No" }], "over kept"], [[{ t: "failed", why: "sound" }], "over ended"]] as const) {
      const t = await matched();
      t.ears.answer = () => undefined;
      await t.settle(STOP_MS + AFTER_MS + 100);
      const n = t.voice.find((v) => v.t === "watched")?.n;
      t.burst({ t: "watched", n, ok: true }, ...then);
      await t.settle(1_000);
      expect([t.calls.includes("finish"), t.states().at(-1)]).toEqual([false, how]);
    }
  });

  it("a helper that doesn't say it heard everything keeps the card back", async () => {
    const silent = await matched();
    silent.ears.answer = () => undefined;
    await silent.settle(STOP_MS + 5_000);
    const missed = await matched();
    missed.ears.answer = (n) => ({ t: "watched", n, ok: false });
    await missed.settle(STOP_MS + 5_000);
    const other = await matched();
    other.ears.answer = (n) => ({ t: "watched", n: n + 1, ok: true });
    await other.settle(STOP_MS + 5_000);
    for (const t of [silent, missed, other]) {
      expect([t.calls.includes("finish"), t.calls.at(-1), t.states().at(-1)]).toEqual([false, "stop", "over deaf"]);
      expect(t.lines().at(-1)).toMatch(/^I couldn't hear well enough/);
    }
  });

  it("the helper is asked late, watches from the start, and an answer that came sooner doesn't count", async () => {
    const t = await matched();
    const n = t.voice.find((v) => v.t === "watch")?.n;
    expect(n).toBeDefined();
    t.ears.answer = () => undefined;
    await t.line({ t: "watched", n: (n ?? 0) - 1, ok: true });
    await t.settle(STOP_MS);
    expect(t.voice.some((v) => v.t === "watched")).toBe(false);
    await t.settle(AFTER_MS - 400);
    expect(t.voice.filter((v) => v.t === "watched")).toEqual([{ t: "watched", n }]);
    await t.settle(1_000);
    expect(t.calls).not.toContain("finish");
    await t.line({ t: "watched", n, ok: true });
    await t.settle(200);
    expect(t.calls).toContain("finish");
  });

  it.each(["failed", "cut", "on"])("a tone that never ended (%s) keeps the card back", async (tone) => {
    const t = await setup();
    t.ears.tone = tone;
    await t.listening();
    await t.say(PHRASE);
    await t.settle(STOP_MS + 5_000);
    expect([t.calls.includes("finish"), t.states().at(-1)]).toEqual([false, tone === "cut" ? "over kept" : "over voice"]);
  });

  it("somebody still speaking when the time is up keeps it back, while the kernel still waits", async () => {
    const t = await matched();
    await t.line({ t: "live", text: "…" });
    await t.settle(STOP_MS + 4_300);
    expect([t.calls.includes("finish"), t.calls.at(-1), t.states().at(-1)]).toEqual([false, "stop", "over deaf"]);
  });

  it("a noise that was no word stops nothing", async () => {
    const t = await matched();
    await t.line({ t: "noise" });
    await t.settle(STOP_MS + AFTER_MS + 200);
    expect(t.states().at(-1)).toBe("over sent");
  });
});

describe("what Studio says after the phrase, before the tone", () => {
  type Talk = Awaited<ReturnType<typeof setup>>;
  /** The phrase counted, and Studio is saying that it heard it. */
  const saying = async (): Promise<Talk> => {
    const t = await setup();
    t.ears.line = null;
    await t.listening();
    await t.say(PHRASE);
    return t;
  };
  const rings = (t: Talk): number => t.voice.filter((v) => v.t === "ring").length;

  it("is one sentence, then the tone, and only then do the 5 seconds begin", async () => {
    const t = await saying();
    expect([t.lines().at(-1), t.states().at(-1), rings(t), t.calls.at(-1)]).toEqual(["I heard your approval. After the tone, say no to stop it.", "heard", 0, "heard matched"]);
    expect(t.told.at(-1)).toEqual({ t: "card", s: "heard", id: 7, says: HEARD });
    // The helper notices everything from before the sentence on.
    expect(t.voice.findIndex((v) => v.t === "watch")).toBeLessThan(t.voice.findIndex((v) => v.text === HEARD));
    await t.settle(3_500);
    expect([rings(t), t.calls.includes("toned")]).toEqual([0, false]);
    await t.said();
    expect([rings(t), t.calls.at(-1)]).toEqual([1, "toned"]);
    expect(t.told.at(-1)).toMatchObject({ s: "stopping", until: Date.now() + STOP_MS });
    await t.settle(STOP_MS + AFTER_MS - 700);
    expect(t.voice.some((v) => v.t === "watched")).toBe(false);
    await t.settle(1_000);
    expect(t.states().at(-1)).toBe("over sent");
    expect(t.voice.filter((v) => v.t === "watch")).toHaveLength(1);
  });

  it.each([
    ["no", (t: Talk) => t.say("No."), "over kept"],
    ["a no still being said", (t) => t.line({ t: "live", text: "No" }), "over kept"],
    ["the sentence's own words, when the helper passes them on", (t) => t.say("Say no to stop it."), "over kept"],
    ["Esc", (t) => (t.approval.cancel(), t.settle()), "over kept"],
    ["hold on", (t) => t.say("Hold on."), "over hold"],
    ["hold on, which cuts the voice off first", async (t) => (await t.line({ t: "voice", s: "cut", n: t.voice.at(-1)?.n }), t.say("Hold on.")), "over hold"],
    ["a sound that cuts the voice off", async (t) => (await t.line({ t: "voice", s: "cut", n: t.voice.at(-1)?.n }), t.line({ t: "noise" })), "over kept"],
    ["the talk said to end", (t) => t.say("End the talk."), "over end-talk"],
    ["End talk", (t) => (t.talk.stop("stopped"), t.settle()), "over ended"],
    ["a locked screen", (t) => (t.talk.stop("locked"), t.settle()), "over ended"],
    ["the helper that lost sound", (t) => t.line({ t: "watched", n: t.voice.find((v) => v.t === "watch")?.n, ok: false }), "over deaf"],
  ] as [string, (t: Talk) => Promise<unknown>, string][])("%s during it leaves the card waiting, with no tone", async (_, act, end) => {
    const t = await saying();
    await t.settle(1_500);
    await act(t);
    await t.settle(30_000);
    expect([t.states().at(-1), t.calls.includes("finish"), t.calls.includes("toned"), rings(t), t.calls.at(-1)]).toEqual([end, false, false, 0, "stop"]);
  });

  it("a sound under it that was no word is told at the end, and leaves the card waiting", async () => {
    const t = await saying();
    t.ears.answer = (n) => ({ t: "watched", n, ok: false });
    await t.said();
    await t.settle(STOP_MS + 5_000);
    expect([t.states().at(-1), t.calls.includes("finish")]).toEqual(["over deaf", false]);
  });

  it("a no during the tone counts, before the 5 seconds have begun", async () => {
    const t = await saying();
    t.ears.tone = "on";
    await t.said();
    await t.line({ t: "live", text: "No" });
    await t.settle(30_000);
    expect([t.states().at(-1), t.calls.includes("toned"), t.calls.includes("finish")]).toEqual(["over kept", false, false]);
  });

  it.each([["No.", "over kept"], ["Hold on.", "over hold"]])("%s, which cuts the tone off before its words are here, is what it says", async (text, end) => {
    const t = await saying();
    t.ears.tone = "cut";
    await t.said();
    await t.say(text);
    await t.settle(30_000);
    expect([t.states().at(-1), t.calls.includes("toned"), t.calls.includes("finish")]).toEqual([end, false, false]);
  });

  it.each(["failed", null, "on"] as const)("a voice that doesn't work (%s): the words are on screen, the tone sounds, and a no still stops it", async (line) => {
    for (const no of [false, true]) {
      const t = await setup();
      t.ears.line = line;
      await t.listening();
      await t.say(PHRASE);
      expect(t.told.some((e) => e.t === "card" && e.s === "heard" && e.says === HEARD)).toBe(true);
      await t.settle(line === "failed" ? 0 : HEARD_MS);
      await t.settle();
      expect([rings(t), t.states().at(-1)]).toEqual([1, "stopping"]);
      if (no) await t.say("No.");
      await t.settle(STOP_MS + AFTER_MS + 200);
      expect([t.states().at(-1), t.calls.includes("finish")]).toEqual(no ? ["over kept", false] : ["over sent", true]);
    }
  });

  it("without the voice and the tone nothing is approved", async () => {
    const t = await setup();
    t.ears.line = null;
    t.ears.tone = "on";
    await t.listening();
    await t.say(PHRASE);
    await t.settle(HEARD_MS + TONE_MS + 100);
    expect([t.states().at(-1), t.calls.includes("toned"), t.calls.includes("finish")]).toEqual(["over voice", false, false]);
  });

  it("waits a moment for the Mac to be done with the phrase, so the sentence isn't written into it", async () => {
    const t = await setup();
    await t.listening();
    await t.line({ t: "live", text: PHRASE });
    await t.settle(STILL_MS + 300);
    expect([t.states().at(-1), t.lines().includes(HEARD)]).toEqual(["heard", false]);
    await t.line({ t: "turn", text: PHRASE });
    await t.settle(100);
    expect(t.lines().at(-1)).toBe(HEARD);
    const slow = await setup();
    await slow.listening();
    await slow.line({ t: "live", text: PHRASE });
    await slow.settle(STILL_MS + OWN_MS + 500);
    expect(slow.lines().at(-1)).toBe(HEARD);
  });

  it.each([["too_late", "over failed"], ["stopped", "over off"], ["changed", "over changed"]])("the kernel's %s when the tone has sounded ends it", async (error, end) => {
    const t = await setup();
    t.answers.set("toned", () => ({ ok: false, status: 409, body: { error, message: "x" } }));
    await t.listening();
    await t.say(PHRASE);
    await t.settle(STOP_MS + 5_000);
    expect([t.states().at(-1), t.calls.includes("finish")]).toEqual([end, false]);
  });
});

describe("the phrase while it is still being said", () => {
  it("counts once it hasn't changed for a second", async () => {
    const t = await setup();
    await t.listening();
    await t.settle(7_000);
    await t.line({ t: "live", text: "Purple kettle" });
    await t.settle(1_500);
    await t.line({ t: "live", text: "Purple kettle dancing" });
    await t.settle(STILL_MS - 200);
    expect(t.calls.at(-1)).toBe("listen");
    await t.settle(500);
    expect(t.calls.at(-1)).toBe("heard matched");
    await t.line({ t: "turn", text: "Purple kettle dancing." });
    await t.settle(STOP_MS + AFTER_MS + 200);
    expect(t.states().at(-1)).toBe("over sent");
  });

  it("doesn't when it goes on, or began before Studio listened", async () => {
    const t = await setup();
    await t.listening();
    await t.line({ t: "live", text: PHRASE });
    await t.settle(500);
    await t.say(`${PHRASE} is what I say`);
    expect(t.calls.at(-1)).toBe("heard not_matched");
    const early = await setup();
    void early.approval.cards({ message: 3 });
    await early.settle();
    await early.line({ t: "live", text: PHRASE });
    await early.said();
    await early.settle(HUSH_MS + STILL_MS + 1_000);
    expect(early.calls.filter((c) => c.startsWith("heard"))).toEqual([]);
  });
});

describe("after the yes is with the kernel", () => {
  const approved = async (cards?: Record<number, Card>) => {
    const t = await setup(cards);
    await t.listening();
    await t.say(PHRASE);
    return t;
  };
  const none: ApiResult<unknown> = { ok: false, status: 0, connection: { state: "unreachable" } as never };

  it("one lost answer about it changes nothing: it is asked again", async () => {
    const t = await approved();
    let asked = 0;
    const sent: ApiResult<unknown> = { ok: true, status: 200, body: { email: true, outcome: "sent", next: null } };
    t.answers.set("result", () => ((asked += 1) === 1 ? none : sent));
    await t.settle(STOP_MS + AFTER_MS + 1_000);
    expect([t.states().at(-1), t.lines().at(-1)]).toEqual(["over sent", "Sent."]);
  });

  it("without the kernel's word for it, Studio says that it can't tell, never that nothing was done", async () => {
    const t = await approved();
    t.answers.set("finish", () => none);
    t.answers.set("result", () => none);
    await t.settle(STOP_MS + AFTER_MS + SENT_MS + 1_000);
    expect([t.states().at(-1), t.lines().at(-1)]).toEqual(["over unclear", "I can't tell if it was approved. Look at the card."]);
  });

  it("a yes that never arrived is taken back, and then nothing was done", async () => {
    const t = await approved();
    t.answers.set("finish", () => none);
    t.answers.set("result", () => ({ ok: false, status: 404, body: { error: "no_such_card" } }));
    await t.settle(STOP_MS + AFTER_MS + 200);
    expect([t.states().at(-1), t.calls.at(-1)]).toEqual(["over failed", "stop"]);
  });

  it("a slow send and a run that is woken are said, too", async () => {
    const slow = await approved();
    slow.set({ outcome: null, next: null });
    await slow.settle(STOP_MS + AFTER_MS + SENT_MS + 1_000);
    expect(slow.lines().at(-1)).toBe("Approved, but it isn't sent yet. Look at the card.");
    const wake = await approved({ 7: { voice: true } });
    await wake.settle(STOP_MS + AFTER_MS + 200);
    expect([wake.states().at(-1), wake.lines().at(-1)]).toEqual(["over approved", "Approved."]);
  });

  it("what the owner says meanwhile goes to Wright, but not their phrase", async () => {
    const t = await approved();
    t.set({ outcome: null, next: null });
    await t.settle(STOP_MS + AFTER_MS + 1_000);
    await t.line({ t: "turn", text: "And what's next?" });
    expect(t.told.filter((e) => e.t === "turn")).toEqual([{ t: "turn", text: "And what's next?" }]);
    await t.settle(1_000);
    expect([t.states().at(-1), t.approval.busy()]).toEqual(["over approved", false]);
  });

  it("End talk while the kernel hangs: the next talk is its own", async () => {
    const t = await setup();
    let answer: ((a: ApiResult<unknown>) => void) | undefined;
    t.answers.set("listen", () => new Promise<ApiResult<unknown>>((done) => (answer = done)) as unknown as ApiResult<unknown>);
    await t.listening();
    t.talk.stop("stopped");
    expect([t.states().at(-1), t.approval.busy()]).toEqual(["over ended", false]);
    await t.talk.start();
    const [states, lines] = [t.states().length, t.lines().length];
    await t.line({ t: "turn", text: "Hello again" });
    answer?.({ ok: true, status: 200, body: { listen_ms: LISTEN_MS } });
    await t.settle(1_000);
    expect([t.told.at(-1), t.states().length, t.lines().length]).toEqual([{ t: "turn", text: "Hello again" }, states, lines]);
  });
});

describe("a phrase that can't be read", () => {
  it.each([
    ["unreadable", true, "phrase"],
    ["unreadable", null, "phrase"],
    ["none", true, "phrase"],
    ["none", null, "started"],
    ["none", false, "started"],
    ["unreadable", false, "started"],
    [[PHRASE], null, "started"],
  ] as [PhraseRead, boolean | null, string][])("%j, with the switch %j: %s", async (phrase, on, start) => {
    const t = await setup(undefined, phrase, on);
    expect([t.started, t.mic()]).toEqual([start, start === "started"]);
  });

  it("nor carries a talk on that was on hold", async () => {
    let phrase: PhraseRead = [PHRASE];
    const t = await setup(undefined, async () => phrase);
    expect(await t.talk.start()).toBe("started");
    t.talk.hold();
    phrase = "unreadable";
    expect([await t.talk.start(), t.mic()]).toEqual(["phrase", false]);
  });

  it("while macOS asks about the Keychain the window is told, nothing is heard, and a stop doesn't wait", async () => {
    let answer: ((p: PhraseRead) => void) | undefined;
    const t = await setup(undefined, () => new Promise((done) => (answer = done)));
    const first = t.talk.start();
    await t.settle(KEYCHAIN_SAY_MS - 100);
    expect(t.told).toEqual([]);
    await t.settle(200);
    expect([t.told, t.mic(), t.talk.on()]).toEqual([[{ t: "keychain" }], false, true]);
    t.talk.stop("stopped");
    expect([await first, t.mic(), t.talk.on()]).toEqual(["unknown", false, false]);
    // The next Start waits for the same question, and its answer opens the microphone once.
    const second = t.talk.start();
    await t.settle();
    answer?.([PHRASE]);
    expect([await second, t.mic()]).toEqual(["started", true]);
    await t.line({ t: "turn", text: PHRASE });
    expect(t.told.at(-1)).toEqual({ t: "kept-back" });
  });

  it("a question that nobody answers ends the wait", async () => {
    const t = await setup(undefined, () => new Promise(() => undefined));
    const start = t.talk.start();
    await t.settle(KEYCHAIN_MS);
    expect([await start, t.mic()]).toEqual(["phrase", false]);
  });
});

describe("a phrase cut in two", () => {
  it.each([[["Purple kettle.", "Dancing."]], [["Purple.", "Kettle dancing."]], [["Purple", "kettle", "dancing"]]])("%j goes nowhere", async (turns) => {
    const t = await setup();
    for (const text of turns) await t.line({ t: "turn", text });
    expect(t.told).toEqual(turns.map(() => ({ t: "kept-back" })));
  });

  it("nor the end of one that began in other words, and what follows is heard again", async () => {
    const t = await setup();
    for (const text of ["I said purple", "and kettle dancing", "What waits for me?"]) await t.line({ t: "turn", text });
    expect(t.told.map((e) => e.t)).toEqual(["turn", "kept-back", "turn"]);
  });

  it("a phrase picked during the talk counts from then on", async () => {
    const t = await setup();
    t.approval.use(["silver otters juggling"]);
    await t.line({ t: "turn", text: "Silver otters juggling" });
    expect(t.told).toEqual([{ t: "kept-back" }]);
  });
});

it("a window that opened again counts from one, and is told about its own answers", async () => {
  const t = await setup();
  await t.listening();
  await t.say("No.");
  t.talk.stop("stopped");
  await t.talk.start();
  await t.line({ t: "ready" });
  t.told.length = 0;
  t.talk.speak({ t: "say", n: 1, i: 0, text: "Hello." });
  await t.settle();
  expect(t.voice.at(-1)).toMatchObject({ n: 1 });
  await t.line({ t: "voice", s: "done", n: 1 });
  expect(t.told).toEqual([{ t: "voice", s: "done", n: 1 }]);
});

it("Studio's own second question, coming back, uses up no try", async () => {
  const t = await setup();
  await t.listening();
  await t.say("Orange curtains");
  await t.said();
  await t.settle(HUSH_MS);
  await t.say("That wasn't your phrase. One more try.");
  expect(t.calls.at(-1)).toBe("listen");
});

it("a cough while the cards are fetched doesn't lose them", async () => {
  const t = await setup();
  void t.approval.cards({ message: 3 });
  await t.line({ t: "live", text: "hm" });
  await t.line({ t: "noise" });
  await t.settle(200);
  expect(t.calls).toContain("read");
});

it("a text keeps every word when it is cut into sentences", () => {
  const text = 'Hi Ana,\nSaturday works. "Really?" Yes, at 10.30 a.m. See you\n\nVik';
  expect(linesOf(text).join(" ")).toBe(text.replace(/\s+/g, " "));
});

describe("muted (D310)", () => {
  it("while the card is read, the phrase is waited for or can be called off, a mute leaves the card waiting", async () => {
    for (const at of ["read", "listen", "stop"] as const) {
      const t = await setup();
      if (at === "read") void t.approval.cards({ message: 3 });
      else await t.listening();
      await t.settle();
      if (at === "stop") await t.say(PHRASE);
      t.talk.mute();
      expect(t.mic()).toBe(false);
      for (const text of [PHRASE, "yes"]) await t.muted({ t: "turn", text });
      await t.settle(LISTEN_MS + STOP_MS + AFTER_MS + 60_000);
      expect(t.calls).not.toContain("finish");
      expect(t.states().at(-1)).toBe("over ended");
      expect(t.calls.filter((c) => c === "stop").length).toBe(1);
    }
  });

  it("said, it is acted on, and neither a try nor a yes", async () => {
    for (const at of ["read", "listen", "stop"] as const) {
      const t = await setup();
      if (at === "read") void t.approval.cards({ message: 3 });
      else await t.listening();
      await t.settle();
      if (at === "stop") await t.say(PHRASE);
      await t.say("Mute.");
      await t.settle(STOP_MS + AFTER_MS + 1_000);
      expect(t.states().at(-1)).toBe("over mute");
      expect(t.calls).not.toContain("finish");
      expect(t.calls).not.toContain("heard not_matched");
    }
  });
});
