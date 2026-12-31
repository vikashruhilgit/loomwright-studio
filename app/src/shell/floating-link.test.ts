// @vitest-environment jsdom
// What the window above other apps is told of a talk, and what a press there does (D323).
import { describe, expect, it, vi } from "vitest";
import type { FloatingPress, FloatingShown, FloatingWants, StudioBridge } from "../api/contract";
import { fakeBridge } from "../store/fake-bridge";
import { floatingOf, linkFloating, pressOn } from "./floating-link";
import { Talk } from "./talk";
import type { TalkState } from "./talk";

const OFF = new Talk({ api: fakeBridge().bridge, reply: { text: () => undefined, whole: () => false, subscribe: () => () => undefined }, looking: () => false, place: () => undefined, keep: () => undefined, show: () => undefined }).snapshot();
const ON: TalkState = { ...OFF, phase: "on" };
const says = (over: "done" | null) => ({ says: ["One.", "Two runs finished."], at: 1, over });

function setup(start: FloatingWants = "seen") {
  let state: TalkState = OFF;
  let changed = () => undefined as void;
  const calls: string[] = [];
  const talk = { snapshot: () => state, subscribe: (l: () => void) => ((changed = l), () => undefined), mic: () => calls.push("mic"), mute: () => calls.push("mute"), stop: () => calls.push("stop"), carryOn: async () => void calls.push("carryOn") } as unknown as Talk;
  const told: (FloatingShown | null)[] = [];
  let want: (w: FloatingWants) => void = () => undefined;
  let press: (p: FloatingPress) => void = () => undefined;
  const floating = { get: vi.fn(), set: vi.fn(), wants: async () => start, onWants: (l: typeof want) => ((want = l), () => undefined), tell: async (s: FloatingShown | null) => void told.push(s), onPress: (l: typeof press) => ((press = l), () => undefined) };
  const link = linkFloating({ ...fakeBridge().bridge, floating } as StudioBridge, talk);
  return { link, told, calls, talk, want: (w: FloatingWants) => want(w), press: (p: FloatingPress) => press(p), be: (next: TalkState) => ((state = next), changed()), last: () => told.at(-1) };
}

describe("what it is told", () => {
  const of = (patch: Partial<TalkState>, waits = false) => floatingOf({ ...ON, ...patch }, { needs: 0, waits, went: true });

  it("each state of a talk", () => {
    expect(floatingOf(OFF, { needs: 0, waits: false, went: false })).toBeNull();
    expect(floatingOf({ ...ON, phase: "starting" }, { needs: 0, waits: false, went: false })).toMatchObject({ state: "starting", mic: "none" });
    expect(of({ phase: "starting" })).toMatchObject({ mic: "opening" });
    expect(of({ live: "What finished", level: 3 })).toMatchObject({ state: "listening", words: "What finished", level: 3, mic: "mute" });
    expect(of({ working: { text: "What finished?", id: 1 } })).toMatchObject({ state: "working", words: "What finished?" });
    expect(of({ answer: says(null) })).toMatchObject({ state: "speaking", words: "Two runs finished." });
    expect(of({ muted: true })).toMatchObject({ state: "muted", words: "Wright can't hear you", mic: "unmute" });
    expect(of({ muted: true, answer: says(null) })).toMatchObject({ state: "speaking", mic: "unmute" });
    expect(of({ phase: "hold", held: "asked" })).toMatchObject({ state: "hold", mic: "carry-on" });
  });

  it("nothing of a card: not what is read, not the owner's words to it, not how it ended", () => {
    const secret = "Send the report to Dana";
    const card = { s: "reading", now: secret, rest: secret } as unknown as TalkState["card"];
    for (const patch of [{ card, live: secret }, { last: { kind: "card", how: "unsent", text: secret } as TalkState["last"] }]) expect(JSON.stringify(of(patch))).not.toContain("Dana");
    expect(of({ card })).toMatchObject({ state: "needs", title: "Something needs you", words: "" });
  });

  it("names the product owner in its own talk", () => {
    expect(of({ muted: true, chat: { workspace: 1, thread: 2 } as unknown as TalkState["chat"] })?.words).toBe("The product owner can't hear you");
  });

  it("nothing at all while the setting is off, and each change once, without the level where nobody sees it", async () => {
    const t = setup("off");
    await Promise.resolve();
    t.be({ ...ON, live: "What" });
    expect(t.told).toEqual([]);
    t.want("away");
    t.be({ ...ON, live: "What", level: 4 });
    expect(t.told).toHaveLength(1);
    t.want("seen");
    expect(t.last()?.level).toBe(4);
    t.be(OFF);
    t.be({ ...OFF, level: 1 });
    expect(t.told.slice(-1)).toEqual([null]);
    expect(t.told).toHaveLength(3);
  });

  it("a card that comes while the owner is away needs them, until it is settled or they look at Studio", async () => {
    const t = setup();
    await Promise.resolve();
    t.link.cards([1]);
    t.be(ON);
    expect(t.last()).toMatchObject({ state: "listening", needs: 0 });
    t.link.cards([1, 2]);
    expect(t.last()).toMatchObject({ state: "needs", needs: 1 });
    t.link.cards([1]);
    expect(t.last()).toMatchObject({ state: "listening", needs: 1 });
    t.link.cards([1, 3]);
    expect(t.last()).toMatchObject({ state: "needs", needs: 2 });
    t.want("front");
    expect(t.last()?.state).toBe("listening");
    t.link.cards([1, 3, 4]);
    t.want("seen");
    expect(t.last()).toMatchObject({ state: "listening", needs: 2 });
  });
});

describe("a press", () => {
  it("does what was on the button, and nothing once that changed", () => {
    const t = setup();
    const after = (state: TalkState, press: FloatingPress) => {
      t.calls.length = 0;
      t.be(state);
      t.press(press);
      return [...t.calls];
    };
    expect(after(ON, "mute")).toEqual(["mute"]);
    expect(after({ ...ON, phase: "starting" }, "mute")).toEqual(["mute"]);
    expect(after({ ...ON, muted: true }, "mute")).toEqual([]);
    expect(after({ ...ON, muted: true }, "unmute")).toEqual(["mic"]);
    expect(after(ON, "unmute")).toEqual([]);
    expect(after({ ...ON, phase: "hold" }, "unmute")).toEqual([]);
    expect(after({ ...ON, phase: "hold" }, "carry-on")).toEqual(["carryOn"]);
    expect(after(ON, "carry-on")).toEqual([]);
    expect(after(ON, "end")).toEqual(["stop"]);
    pressOn(t.talk, "end");
    expect(t.calls).toEqual(["stop", "stop"]);
  });
});
