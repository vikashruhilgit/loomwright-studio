// Picking an approval phrase: it works only when three tries sound like it, nothing is kept before "Save", and the microphone
// is never left open. The microphone, the kernel and the store are made up.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { MicrophoneState, PhraseTry } from "../src/api/contract";
import type { PhraseStore } from "./approval-phrase";
import { READY_LIMIT_MS } from "./talk";
import type { Ears } from "./talk";
import { QUIET_MS, createVoiceApprovalSetup } from "./voice-approval-setup";

const PHRASE = "purple kettle dancing";
beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

function setup(microphone: MicrophoneState = "allowed") {
  let ear: Parameters<Ears["open"]>[0] | undefined;
  const mic = { open: 0, opened: 0 };
  const world = { talking: false, on: false, refuses: false, phrase: null as readonly string[] | null };
  const store: PhraseStore = {
    since: async () => (world.phrase === null ? null : "2026-12-28T10:00:00.000Z"),
    read: async () => world.phrase,
    save: async (s) => void (world.phrase = s),
    forget: async () => void (world.phrase = null),
  };
  const tries: PhraseTry[] = [];
  const made = createVoiceApprovalSetup({
    store,
    ears: { problem: () => null, open: (given) => ((ear = given), (mic.open += 1), (mic.opened += 1), { close: () => void (mic.open -= 1), tell: () => undefined }) },
    microphone: async () => microphone,
    talking: () => world.talking,
    kernel: async (method, body) => (world.refuses ? { ok: false, status: 500, body: { error: "x" } } : (method === "PUT" && (world.on = body?.on === true), { ok: true, status: 200, body: { on: world.on } })),
    tell: (t) => void tries.push(t),
  });
  const settle = (ms = 0): Promise<unknown> => vi.advanceTimersByTimeAsync(ms);
  const say = async (...texts: string[]): Promise<void> => {
    for (const text of texts) ear?.line(JSON.stringify({ t: "turn", text }));
    await settle();
  };
  return { made, mic, world, tries, settle, say, gone: () => ear?.gone() };
}

describe("trying a phrase", () => {
  it("keeps each way the Mac wrote it, turns the switch on, and closes the microphone", async () => {
    const t = setup();
    const ended = t.made.listen(PHRASE);
    await t.settle();
    await t.say("Purple kettle dancing.", "Purple cattle dancing.", "purple kettle dancing");
    expect([await ended, t.mic.open, t.tries.map((x) => x.same), t.world.phrase]).toEqual(["works", 0, [true, true, true], null]);
    expect(await t.made.save()).toEqual({ on: true, since: "2026-12-28T10:00:00.000Z" });
    expect(t.world.phrase).toEqual(["purple kettle dancing", "purple cattle dancing"]);
    await expect(t.made.save()).rejects.toThrow("nothing_tried");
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

describe("the switch", () => {
  it("goes on only with a phrase, and says when the kernel didn't take it", async () => {
    const t = setup();
    expect(await t.made.get()).toEqual({ on: false, since: null });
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
