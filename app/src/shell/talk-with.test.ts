// A talk with the product owner in a requirement chat (D281): where the words go, what is said of an answer, and what a spoken
// word can never do there. The bridge and the clock are stand-ins.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TALK_LIMITS } from "../api/contract";
import type { ApiResult, RequirementTurn, RequirementTurnBody, StudioBridge, TalkEvent, TalkSpeak } from "../api/contract";
import { fakeBridge, ok } from "../store/fake-bridge";
import { CARD_PRESS, STILL_AT_IT, TAKING_IN, saysDone } from "./meant";
import { IS_THAT_ALL } from "./spoken";
import { SLOW_MS, Talk } from "./talk";
import { ON_SCREEN, aloudOf } from "./talk-with";

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

const CHAT = { workspace: 5, thread: 3 };
const refuse = (error: string): ApiResult<unknown> => ({ ok: false, status: 409, body: { error } });

async function talking() {
  const fake = fakeBridge();
  let hear: (event: TalkEvent) => void = () => undefined;
  const spoken: TalkSpeak[] = [];
  const cards = vi.fn(async () => true);
  const turns: RequirementTurn[] = [{ id: 7, thread_id: 3, text: "typed", session_id: 40, status: "done", outcome: null, reply: "Who is it for?", started_at: "", ended_at: "" }];
  const kernel: { refuse?: string; lost?: boolean; down?: boolean; join?: string; approvals: object[] } = { approvals: [] };
  const last = (): RequirementTurn => turns.at(-1) as RequirementTurn;
  const change = (part: Partial<RequirementTurn>): void => void turns.splice(-1, 1, { ...last(), ...part });
  fake.route("GET /loomwright/requirement-threads/:id", () => (kernel.down === true ? ({ ok: false, status: 0, body: undefined } as never) : ok({ thread: { turns_list: [...turns] } })));
  fake.route("POST /loomwright/requirement-threads/:id/turns", (req) => {
    if (kernel.down === true) return { ok: false, status: 0, body: undefined } as never;
    if (kernel.refuse !== undefined) return refuse(kernel.refuse);
    if (last().status === "running") return refuse("turn_running");
    turns.push({ ...last(), id: last().id + 1, text: (req.body as RequirementTurnBody).text, session_id: last().id + 34, status: "running", reply: null });
    if (kernel.lost === true) {
      kernel.lost = false;
      if (kernel.down === false) kernel.down = true;
      return { ok: false, status: 0, body: undefined } as never;
    }
    return ok({ thread: {}, turn: last() });
  });
  fake.route("POST /loomwright/requirement-threads/:id/add", (req) => {
    if (kernel.join !== undefined) return refuse(kernel.join);
    change({ text: `${last().text}\n${(req.body as { text: string }).text}` });
    return ok({ thread: 3, turn: last().id, text: last().text, restarts: 1 });
  });
  fake.route("POST /sessions/:id/stop", () => ok({}));
  fake.route("GET /approvals", () => ok({ approvals: kernel.approvals }));
  const api: StudioBridge = {
    ...fake.bridge,
    talk: { start: async () => "started", stop: async () => undefined, tone: async () => "off", setTone: async (t) => t, hold: async () => undefined, mute: async () => true, limits: async () => TALK_LIMITS, setLimits: async () => TALK_LIMITS, speak: async (part) => void spoken.push(part), cards, stopCard: async () => undefined, onEvent: (l) => ((hear = l), () => undefined) },
  };
  const kept: string[] = [];
  const talk = new Talk({
    api,
    reply: { text: () => undefined, whole: () => false, subscribe: () => () => undefined },
    looking: () => false, place: () => ({ screen: "approvals" }), show: () => undefined,
    keep: (w) => void kept.push(`wright: ${w}`),
    keepIn: (chat, w) => void kept.push(`${chat.thread}: ${w}`),
  });
  await talk.start(CHAT);
  hear({ t: "ready" });
  const settle = (ms = 0): Promise<unknown> => vi.advanceTimersByTimeAsync(ms);
  return {
    talk, kernel, kept, cards, turns, settle,
    say: async (text: string) => (hear({ t: "live", text }), hear({ t: "turn", text }), settle(50)),
    answer: async (reply: string) => (change({ status: "done", reply }), settle(1_100)),
    said: () => spoken.flatMap((s) => (s.t === "say" ? [s.text] : [])),
    /** The answer was said to its end. */
    heardAll: async () => {
      const says = spoken.filter((s) => s.t === "say");
      const n = says.at(-1)?.n ?? 0;
      for (const s of says) if (s.t === "say" && s.n === n) hear({ t: "voice", s: "on", n, i: s.i });
      hear({ t: "voice", s: "done", n });
      await settle();
    },
    writes: () => fake.requests.filter((r) => r.req.method !== "GET").map((r) => `${r.req.path} ${JSON.stringify(r.req.body ?? r.req.params)}`),
  };
}
const TURN = "/loomwright/requirement-threads/:id/turns";
const ADD = "/loomwright/requirement-threads/:id/add";
const turnOf = (text: string): string => `${TURN} ${JSON.stringify({ text, spoken: true })}`;

describe("a talk with the product owner", () => {
  it("tells a requirement in pieces: each is sent as said, and the short answer is read out", async () => {
    const t = await talking();
    expect(t.talk.snapshot()).toMatchObject({ phase: "on", chat: CHAT, boxed: false });
    await t.say("Staff want to swap shifts.");
    expect(t.writes()).toEqual([turnOf("Staff want to swap shifts.")]);
    await t.answer("Got it. Who approves a swap?");
    expect(t.said()).toEqual(["Got it.", "Who approves a swap?"]);
    await t.say("The manager does.");
    expect(t.writes().at(-1)).toBe(turnOf("The manager does."));
  });

  it.each(["That's all.", "Thanks, that's all.", "Yes.", "Yes, write it.", "No, one more thing.", "No."])("%j is the product owner's to read, never Studio's", async (text) => {
    const t = await talking();
    await t.say("Staff swap shifts.");
    await t.answer(`I'll write that staff swap shifts. ${IS_THAT_ALL}`);
    await t.heardAll();
    expect(t.talk.snapshot().answer?.over).toBe("done");
    await t.say(text);
    expect(t.writes().at(-1)).toBe(turnOf(text));
    expect(t.talk.snapshot().working?.text).toBe(text);
  });

  it.each(["Thanks, that's all.", "Yes.", "No.", "What's waiting for me?", "What's running?", "Go through my cards."])("%j also goes to it after an answer that asked nothing", async (text) => {
    const t = await talking();
    await t.say("Staff swap shifts.");
    await t.answer("Got it.");
    await t.heardAll();
    await t.say(text);
    expect(t.writes().at(-1)).toBe(turnOf(text));
    expect(t.cards).not.toHaveBeenCalled();
  });

  it("with a card waiting, no word reaches a card: not a yes, not a request to approve", async () => {
    const t = await talking();
    await t.say("That's all, write it.");
    t.kernel.approvals = [{ id: 12, status: "pending", payload: {}, requesting_session: 41 }];
    await t.answer("It's written. Publishing it waits for you.");
    expect(t.said().at(-1)).toBe(CARD_PRESS);
    await t.heardAll();
    for (const text of ["Yes.", "Approve it.", "Read me all the cards.", "Read the card again."]) {
      await t.say(text);
      await t.answer("I can't do that by voice.");
      await t.heardAll();
    }
    expect(t.writes().filter((w) => !w.startsWith(TURN))).toEqual([]);
    expect(t.cards).not.toHaveBeenCalled();
  });

  it("words added while it works join that turn, and are never sent twice", async () => {
    const t = await talking();
    await t.say("Staff swap shifts.");
    await t.say("Also on Sundays.");
    await t.settle(300);
    expect(t.writes().slice(1)).toEqual([`${ADD} ${JSON.stringify({ turn: 8, text: "Also on Sundays." })}`]);
    expect(t.talk.snapshot()).toMatchObject({ working: { text: "Staff swap shifts.\nAlso on Sundays." }, waiting: "" });
    await t.answer("Got it.");
    expect(t.writes()).toHaveLength(2);
  });

  it("once it did something, they wait and are the next message", async () => {
    const t = await talking();
    t.kernel.join = "acted";
    await t.say("That's all.");
    await t.say("Also on Sundays.");
    await t.settle(300);
    expect(t.talk.snapshot().waiting).toBe("Also on Sundays.");
    await t.answer("It's written.");
    await t.settle(100);
    expect(t.writes().at(-1)).toBe(turnOf("Also on Sundays."));
  });

  it.each(["That's all.", "And that's everything.", "Yes."])("%j never restarts a turn: it is a message of its own", async (text) => {
    const t = await talking();
    await t.say("Staff swap shifts.");
    await t.say(text);
    await t.settle(300);
    expect(t.writes().filter((w) => w.startsWith(ADD))).toEqual([]);
    await t.answer("Got it.");
    await t.settle(100);
    expect(t.writes().at(-1)).toBe(turnOf(text));
  });

  it("a long wait is told now and then, and a card at once", async () => {
    const t = await talking();
    await t.say("Staff swap shifts.");
    await t.settle(5_000);
    expect(t.said()).toEqual([TAKING_IN[0]]);
    await t.settle(SLOW_MS[0]);
    await t.settle(SLOW_MS[1]);
    expect(t.said()).toEqual([TAKING_IN[0], ...STILL_AT_IT]);
    t.kernel.approvals = [{ id: 12, status: "pending", payload: {}, requesting_session: 41 }];
    await t.settle(3_000);
    expect(t.said().slice(3)).toEqual([CARD_PRESS]);
  });

  it("a lost answer to a sent message is looked up, not sent again", async () => {
    const t = await talking();
    t.kernel.lost = true;
    await t.say("Staff swap shifts.");
    await t.settle(5_000);
    expect(t.writes()).toHaveLength(1);
    expect(t.turns).toHaveLength(2);
    await t.answer("Got it.");
    expect(t.said().at(-1)).toBe("Got it.");
  });

  it("nor is it when the kernel stays away for a while after it", async () => {
    const t = await talking();
    t.kernel.lost = true;
    t.kernel.down = false;
    await t.say("Yes.");
    await t.settle(3_000);
    t.kernel.down = false;
    t.turns.splice(-1, 1, { ...(t.turns.at(-1) as RequirementTurn), status: "done", reply: "It's written." });
    await t.settle(8_000);
    expect(t.turns.map((x) => x.text)).toEqual(["typed", "Yes."]);
    expect(t.said()).toContain("It's written.");
  });

  it("waits for a turn it didn't begin, and stop or the end of the talk sends nothing after it", async () => {
    for (const end of ["send", "stop", "end"] as const) {
      const t = await talking();
      t.turns.push({ ...(t.turns[0] as RequirementTurn), id: 8, text: "card 12 was allowed", status: "running", reply: null });
      await t.say("Staff swap shifts.");
      expect(t.writes()).toEqual([]);
      if (end === "stop") await t.say("Stop.");
      if (end === "end") t.talk.stop();
      await t.answer("Published.");
      await t.settle(3_000);
      expect(t.writes().filter((w) => w.startsWith(TURN))).toEqual(end === "send" ? [turnOf("Staff swap shifts.")] : []);
      expect(t.kept).toEqual(end === "end" ? ["3: Staff swap shifts."] : []);
    }
  });

  it("a closed chat ends the talk, and the words wait in that chat's box", async () => {
    const t = await talking();
    t.kernel.refuse = "thread_closed";
    await t.say("Staff swap shifts.");
    expect(t.talk.snapshot()).toMatchObject({ phase: "off", problem: "unsent", chat: CHAT });
    expect(t.kept).toEqual(["3: Staff swap shifts."]);
  });

  it("the box shows it only while its own chat is on the screen, and the next talk is Wright's again", async () => {
    const t = await talking();
    t.talk.box(4);
    expect(t.talk.snapshot().boxed).toBe(false);
    t.talk.box(3);
    expect(t.talk.snapshot().boxed).toBe(true);
    t.talk.box(null);
    expect(t.talk.snapshot().boxed).toBe(false);
    t.talk.stop();
    await t.talk.start();
    expect(t.talk.snapshot().chat).toBeNull();
  });
});

describe("what is said of its answer", () => {
  it.each([
    ["Got it. Who approves a swap?", ["Got it.", "Who approves a swap?"]],
    ["The story is written.\n\nYour decision: none\n\n## Details\n- file `a/b.md`", ["The story is written.", ON_SCREEN]],
    [`One. Two. Three. Four. Five. ${IS_THAT_ALL}`, ["One.", "Two.", ON_SCREEN, IS_THAT_ALL]],
    [`I'll write that. ${IS_THAT_ALL}\n\n## Details\nmore`, ["I'll write that.", ON_SCREEN, IS_THAT_ALL]],
    ["It's ready.\n\nYour decision: which first?\n- **Swaps** (recommended): small\n- **Holidays**: big\n\n## Details\nx", ["It's ready.", ON_SCREEN, "Your decision: which first?", "Swaps, or Holidays?"]],
    ["It's ready.\n\n## Your decision\n\nWhich first?\n\n- **Swaps**\n- **Holidays**", ["It's ready.", "Your decision", "Which first?", "Swaps, or Holidays?"]],
    ["The story is written.\n\n## Your decision\n\nnone", ["The story is written."]],
  ])("%j", (reply, said) => expect(aloudOf(reply)).toEqual(said));

  it("knows a go-ahead", () => {
    for (const text of ["That's all.", "OK, that is it, write it.", "Not on Sundays. That's all.", "No, don't add that, write it.", "I'm done", "thats everything"]) expect(saysDone(text), text).toBe(true);
    for (const text of ["All of them.", "Also on Sundays.", "Yes.", "Don't write it yet, there's one more thing.", "Do not write it.", "I don't think that's all.", "I'm not sure that's everything."]) expect(saysDone(text), text).toBe(false);
  });

  it("asks with the kernel's own question", () => {
    expect(readFileSync(join(import.meta.dirname, "../../../kernel/src/loomwright/requirement-talk.ts"), "utf8")).toContain(`IS_THAT_ALL = "${IS_THAT_ALL}"`);
  });
});
