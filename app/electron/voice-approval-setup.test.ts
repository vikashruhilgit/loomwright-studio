// Picking an approval phrase: it works only when three tries sound like it, nothing is kept before "Save", and the microphone
// is never left open. The microphone, the kernel and the store are made up.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { MicrophoneState, PhraseTry } from "../src/api/contract";
import type { PhraseStore } from "./approval-phrase";
import { READY_LIMIT_MS } from "./talk";
import type { Ears } from "./talk";
import { clashes } from "./talk-phrases";
import { LONGEST_MS, QUIET_MS, createPhraseTries } from "./phrase-tries";
import { createVoiceApprovalSetup } from "./voice-approval-setup";

const PHRASE = "purple kettle dancing";
beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

function setup(microphone: MicrophoneState = "allowed") {
  let ear: Parameters<Ears["open"]>[0] | undefined;
  const mic = { open: 0, opened: 0 };
  const world = { talking: false, on: false, refuses: false, phrase: null as readonly string[] | null, broken: false, saving: undefined as Promise<void> | undefined };
  const used: (readonly string[])[] = [];
  const store: PhraseStore = {
    since: async () => (world.phrase === null ? null : "2026-12-28T10:00:00.000Z"),
    broken: async () => world.broken,
    read: async () => world.phrase ?? "none",
    save: async (s) => {
      const before = world.phrase;
      world.phrase = s;
      await world.saving;
      return async () => void (world.phrase = before);
    },
  };
  const tries: PhraseTry[] = [];
  const talking = { phrases: [] as readonly string[] };
  const made = createVoiceApprovalSetup({
    store,
    tries: createPhraseTries({
      ears: { problem: () => null, open: (given) => ((ear = given), (mic.open += 1), (mic.opened += 1), { close: () => void (mic.open -= 1), tell: () => undefined }), speak: () => { throw new Error("a try never speaks"); } },
      microphone: async () => microphone,
      talking: () => world.talking,
      tell: (t) => void tries.push(t),
    }),
    clashes: async (spellings) => clashes(talking.phrases, spellings),
    kernel: async (method, body) => (world.refuses ? { ok: false, status: 500, body: { error: "x" } } : (method === "PUT" && (world.on = body?.on === true), { ok: true, status: 200, body: { on: world.on } })),
    use: (s) => void used.push(s),
  });
  const settle = (ms = 0): Promise<unknown> => vi.advanceTimersByTimeAsync(ms);
  const say = async (...texts: string[]): Promise<void> => {
    for (const text of texts) ear?.line(JSON.stringify({ t: "turn", text }));
    await settle();
  };
  const line = async (o: unknown): Promise<void> => (ear?.line(JSON.stringify(o)), void (await settle()));
  return { made, talking, mic, world, tries, used, settle, say, line, gone: () => ear?.gone() };
}

describe("trying a phrase", () => {
  it("keeps each way the Mac wrote it, turns the switch on, and closes the microphone", async () => {
    const t = setup();
    const ended = t.made.listen(PHRASE);
    await t.settle();
    await t.say("Purple kettle dancing.", "Purple cattle dancing.", "purple kettle dancing");
    expect([await ended, t.mic.open, t.tries.map((x) => x.same), t.world.phrase]).toEqual(["works", 0, [true, true, true], null]);
    expect(await t.made.save()).toEqual({ on: true, since: "2026-12-28T10:00:00.000Z", unreadable: false });
    expect(t.used).toEqual([t.world.phrase]);
    expect(t.world.phrase).toEqual(["purple kettle dancing", "purple cattle dancing"]);
    await expect(t.made.save()).rejects.toThrow("nothing_tried");
  });

  it("one too close to words that hold or end a talk is refused, also when those are newer (D277)", async () => {
    const t = setup();
    t.talking.phrases = ["hang on", "purple kettle"];
    expect([await t.made.weakness(PHRASE), await t.made.weakness("green kettle dancing")]).toEqual(["taken", null]);
    t.talking.phrases = [];
    const ended = t.made.listen(PHRASE);
    await t.settle();
    await t.say(PHRASE, PHRASE, PHRASE);
    await ended;
    t.talking.phrases = ["purple kettle"];
    await expect(t.made.save()).rejects.toThrow("taken");
    expect([t.world.phrase, t.world.on]).toEqual([null, false]);
  });

  it("one try that sounds different, and there is nothing to save", async () => {
    const t = setup();
    const ended = t.made.listen(PHRASE);
    await t.settle();
    await t.say(PHRASE, "what's for lunch", PHRASE);
    expect([await ended, t.tries.map((x) => x.same)]).toEqual(["differs", [true, false, true]]);
    await expect(t.made.save()).rejects.toThrow("nothing_tried");
  });

  it("can be picked by saying it: that alone keeps nothing", async () => {
    const t = setup();
    const ended = t.made.listen(null);
    await t.settle();
    await t.say("Purple kettle dancing");
    expect([await ended, t.tries, t.mic.open]).toEqual(["heard", [{ n: 1, words: PHRASE, same: true }], 0]);
    await expect(t.made.save()).rejects.toThrow("nothing_tried");
  });

  it("the microphone closes after a silence, when it breaks, and when the owner leaves", async () => {
    const t = setup();
    const never = t.made.listen(PHRASE);
    await t.settle(READY_LIMIT_MS);
    expect(await never).toBe("sound");
    const quiet = t.made.listen(PHRASE);
    await t.settle();
    await t.say(PHRASE);
    await t.settle(QUIET_MS);
    expect(await quiet).toBe("quiet");
    const broken = t.made.listen(PHRASE);
    await t.settle();
    t.gone();
    expect(await broken).toBe("broken");
    const left = t.made.listen(PHRASE);
    await t.settle();
    t.made.cancel();
    expect(await left).toBe("stopped");
    const early = t.made.listen(PHRASE);
    t.made.cancel();
    expect(await early).toBe("stopped");
    expect(t.mic).toEqual({ open: 0, opened: 4 });
  });

  it("opens nothing during a talk, without macOS's yes, for a weak phrase or a second time", async () => {
    const t = setup();
    t.world.talking = true;
    expect(await t.made.listen(PHRASE)).toBe("talking");
    t.world.talking = false;
    for (const bad of ["yes", 7, undefined]) expect(await t.made.listen(bad)).toBe("differs");
    expect(await setup("refused").made.listen(PHRASE)).toBe("refused");
    expect(t.mic.opened).toBe(0);
    void t.made.listen(PHRASE);
    await t.settle();
    expect([await t.made.listen(PHRASE), t.mic.open]).toEqual(["stopped", 1]);
    t.made.cancel();
  });
});

describe("as the Mac really hears it", () => {
  it("three times in one turn are three tries", async () => {
    const t = setup();
    const ended = t.made.listen(PHRASE);
    await t.settle();
    await t.say("Purple kettle dancing. Purple cattle dancing, purple kettle dancing.");
    expect([await ended, t.tries.map((x) => x.words)]).toEqual(["works", [PHRASE, "purple cattle dancing", PHRASE]]);
  });

  it("each try counts while the Mac still waits for more words, and only once", async () => {
    const t = setup();
    const ended = t.made.listen(PHRASE);
    await t.settle();
    await t.line({ t: "live", text: PHRASE });
    await t.settle(1_500);
    expect(t.tries).toHaveLength(1);
    await t.line({ t: "live", text: `${PHRASE} ${PHRASE}` });
    await t.settle(1_500);
    await t.say(`${PHRASE} ${PHRASE}`);
    expect(t.tries).toHaveLength(2);
    await t.say(PHRASE);
    expect([await ended, t.tries.map((x) => x.n)]).toEqual(["works", [1, 2, 3]]);
  });

  it("a try that can't be a phrase isn't said to match", async () => {
    const t = setup();
    void t.made.listen("orange send teapots");
    void t.made.listen("purple kettle dancing");
    await t.settle();
    await t.say("purple kettledancing");
    expect(t.tries.map((x) => x.same)).toEqual([false]);
    t.made.cancel();
  });

  it("a radio doesn't keep the microphone open", async () => {
    const t = setup();
    const ended = t.made.listen(PHRASE);
    for (let ms = 0; ms < LONGEST_MS; ms += 5_000) {
      await t.line({ t: "live", text: `news ${ms}` });
      await t.settle(5_000);
    }
    expect([await ended, t.mic.open]).toEqual(["quiet", 0]);
  });
});

describe("saving", () => {
  const tried = async () => {
    const t = setup();
    t.world.phrase = ["silver otters juggling"];
    const ended = t.made.listen(PHRASE);
    await t.settle();
    await t.say(PHRASE, PHRASE, PHRASE);
    await ended;
    return t;
  };

  it("that the kernel doesn't take puts the old phrase back, and can be tried again", async () => {
    const t = await tried();
    t.world.refuses = true;
    await expect(t.made.save()).rejects.toThrow("not_changed");
    expect([t.world.phrase, t.used]).toEqual([["silver otters juggling"], []]);
    t.world.refuses = false;
    await t.made.save();
    expect(t.world.phrase).toEqual([PHRASE]);
  });

  it("that the owner cancels keeps nothing", async () => {
    const t = await tried();
    let done = (): void => undefined;
    t.world.saving = new Promise((r) => (done = r));
    const saving = t.made.save();
    t.made.cancel();
    done();
    await expect(saving).rejects.toThrow("stopped");
    expect([t.world.phrase, t.world.on]).toEqual([["silver otters juggling"], false]);
  });
});

describe("the switch", () => {
  it("says when the phrase can't be read, also when it is on and its file is gone", async () => {
    const t = setup();
    t.world.broken = true;
    expect(await t.made.get()).toMatchObject({ unreadable: true });
    t.world.broken = false;
    t.world.on = true;
    expect(await t.made.get()).toEqual({ on: true, since: null, unreadable: true });
  });

  it("goes on only with a phrase, and says when the kernel didn't take it", async () => {
    const t = setup();
    expect(await t.made.get()).toEqual({ on: false, since: null, unreadable: false });
    await expect(t.made.set(true)).rejects.toThrow("no_phrase");
    await expect(t.made.set("on")).rejects.toThrow("invalid");
    t.world.phrase = [PHRASE];
    expect(await t.made.set(true)).toMatchObject({ on: true });
    expect(await t.made.set(false)).toMatchObject({ on: false });
    t.world.refuses = true;
    await expect(t.made.set(true)).rejects.toThrow("not_changed");
    expect(await t.made.get()).toMatchObject({ on: null });
  });
});
