// A card approved by voice, from its first word to its last: what is said, what counts as the owner's phrase, and that anything
// else leaves the card waiting. The kernel, the voice, the microphone and the phrase are made up.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ApiResult, TalkCard, TalkEvent } from "../src/api/contract";
import { createTalk } from "./talk";
import type { Ears } from "./talk";
import { HUSH_MS, SENT_MS, createVoiceApproval, linesOf } from "./voice-approval";

const PHRASE = "purple kettle dancing";
const LISTEN_MS = 10_000;
const STOP_MS = 5_000;
beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

type Card = { voice: boolean; reason?: string; message?: string; read?: string[]; email?: boolean };

/** The real talk and the real voice approval over a stand-in helper and kernel. The kernel keeps its own two tries. */
async function setup(cards: Record<number, Card> = { 7: { voice: true, email: true } }, phrase: string[] | null = [PHRASE]) {
  const told: TalkEvent[] = [];
  const voice: { t: string; n: number; i?: number; text?: string }[] = [];
  const calls: string[] = [];
  const answers = new Map<string, () => ApiResult<unknown>>();
  let wrong = 0;
  let result: { outcome: string | null; next: number | null } = { outcome: "sent", next: null };
  let on: Parameters<Ears["open"]>[0] | undefined;
  const ears: Ears = {
    problem: () => null,
    open: (given) => ((on = given), { close: () => void (on = undefined), tell: (line) => (JSON.parse(line).t === "voice" ? undefined : void voice.push(JSON.parse(line))) }),
  };
  const ok = (body: unknown): ApiResult<unknown> => ({ ok: true, status: 200, body });
  const kernel = async (method: string, path: string, body?: Readonly<Record<string, string>>): Promise<ApiResult<unknown>> => {
    const [, , id, step] = path.split("/");
    calls.push(step === "heard" ? `heard ${body?.heard}` : (step ?? `${method} ${path.replace("/voice-approval/", "")}`));
    const given = answers.get(step ?? "cards");
    if (given !== undefined) return given();
    if (step === undefined) return ok({ cards: Object.entries(cards).map(([n, c]) => ({ id: Number(n), voice: c.voice, reason: c.reason, message: c.message })) });
    if (step === "read") return ok({ pass: "pass-pass", read: cards[Number(id)]?.read ?? ["An email to ana at example dot org.", "It says:", "Saturday works. We bring the cake."], ask: "To send it, say your approval phrase." });
    if (step === "listen") return ok({ listen_ms: LISTEN_MS });
    if (step === "heard") return ok(body?.heard === "matched" ? { next: "stopping", stop_ms: STOP_MS } : { next: body?.heard === "none" || (wrong += 1) > 1 ? "waiting" : "again" });
    if (step === "result") return ok({ email: cards[Number(id)]?.email === true, ...result });
    return ok({});
  };
  const approval = createVoiceApproval({ kernel, phrase: async () => phrase, say: (l) => talk.say(l), hush: (n) => talk.hush(n), tell: (e) => void told.push(e) });
  const talk = createTalk({ ears, gate: approval, microphone: async () => "allowed", voice: async () => ({ name: "Tessa", wordsPerMinute: 200 }), longest: async () => null, tell: (e) => void told.push(e) });
  const settle = (ms = 0): Promise<unknown> => vi.advanceTimersByTimeAsync(ms);
  const line = async (o: unknown): Promise<unknown> => (on?.line(JSON.stringify(o)), settle());
  await talk.start();
  await line({ t: "ready" });
  told.length = 0;
  const last = () => voice.filter((v) => v.t === "say").at(-1)?.n ?? -1;
  return {
    talk,
    approval,
    told,
    calls,
    voice,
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
    expect(t.lines()).toEqual(["An email to ana at example dot org.", "It says:", "Saturday works.", "We bring the cake.", "To send it, say your approval phrase."]);
    expect(t.calls).toEqual(["GET cards?message=3", "read", "listen"]);
    await t.say("Purple kettle dancing.");
    expect(t.calls.slice(3)).toEqual(["heard matched"]);
    await t.settle(STOP_MS - 1);
    expect(t.calls).not.toContain("finish");
    await t.settle(200);
    expect(t.calls.slice(4)).toEqual(["finish", "result"]);
    expect(t.states()).toEqual(["reading", "listening", "stopping", "sending", "over sent"]);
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
    await t.settle(STOP_MS + 200);
    expect(t.lines().slice(-2)).toEqual(["Before it goes out, Gmail asks: Send this?", "To send it, say your approval phrase."]);
    t.set({ outcome: "sent", next: null });
    await t.said();
    await t.settle(HUSH_MS);
    expect(t.calls.filter((c) => c === "finish")).toHaveLength(1);
    await t.say(PHRASE);
    await t.settle(STOP_MS + 200);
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
    expect(late.calls.at(-1)).toBe("heard matched");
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
    expect(t.calls.at(-1)).toBe("heard matched");
  });

  it("the phrase while it is read: the reading goes on from its sentence, and nothing is approved", async () => {
    const t = await setup();
    void t.approval.cards({ message: 3 });
    await t.settle();
    await t.cut(2);
    await t.say(PHRASE);
    expect(t.lines().slice(5)).toEqual(["Saturday works.", "We bring the cake.", "To send it, say your approval phrase."]);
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
    expect(t.lines()).toEqual(["Your phrase is in its text, so it needs your press."]);
  });
});

describe("stopping it", () => {
  it.each([
    ["stop", (t: Awaited<ReturnType<typeof setup>>) => t.line({ t: "live", text: "Stop" }), "over kept"],
    ["no", (t) => t.say("No!"), "over kept"],
    ["Esc", (t) => (t.approval.cancel(), t.settle()), "over kept"],
    ["hold on", (t) => t.say("Hold on."), "over hold"],
    ["End talk", (t) => (t.talk.stop("stopped"), t.settle()), "over ended"],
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
    await t.settle(STOP_MS + 200);
    expect(t.states().at(-1)).toBe(end);
  });
});

describe("which cards", () => {
  it("none while it is off, without a phrase, or when the owner spoke meanwhile", async () => {
    const off = await setup({ 7: { voice: false, reason: "off" } });
    expect(await off.approval.cards({ all: true })).toBe(false);
    const none = await setup(undefined, null);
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

  it("goes on to the next after a no, and stops after a stop", async () => {
    const t = await setup({ 7: { voice: true }, 8: { voice: true }, 9: { voice: false, reason: "needs_press" } });
    const all = t.approval.cards({ all: true });
    await t.settle();
    await t.said();
    await t.settle(HUSH_MS);
    await t.say("No.");
    expect(t.lines().slice(5, 7)).toEqual(["OK. The card stays in Approvals.", "An email to ana at example dot org."]);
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
    await t.settle(STOP_MS + SENT_MS + 1_000);
    expect([t.states().at(-1), t.approval.busy()]).toEqual(["over approved", false]);
  });
});

it("a text keeps every word when it is cut into sentences", () => {
  const text = 'Hi Ana,\nSaturday works. "Really?" Yes, at 10.30 a.m. See you\n\nVik';
  expect(linesOf(text).join(" ")).toBe(text.replace(/\s+/g, " "));
});
