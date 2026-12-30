// The owner's own words to hold and end a talk (D277): what can be one, what three tries come to, and what is kept. The
// microphone and the approval phrase are made up.
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { TALK_PHRASES } from "../src/api/contract";
import type { PhraseTry, TalkPhraseKind, TalkPhraseTried } from "../src/api/contract";
import { isEnd, isHold } from "../src/shell/said";
import type { PhraseRead } from "./approval-phrase";
import { createPhraseTries } from "./phrase-tries";
import type { Ears } from "./talk";
import { TALK_PHRASES_FILENAME, clashes, createTalkPhrases, saidOften, validTalkPhrases } from "./talk-phrases";

let dir = "";
beforeEach(() => void (dir = mkdtempSync(join(tmpdir(), "studio-talk-phrases-"))));
afterEach(() => rmSync(dir, { recursive: true, force: true }));
const file = (): string => join(dir, TALK_PHRASES_FILENAME);

function setup() {
  let ear: Parameters<Ears["open"]>[0] | undefined;
  const world = { approval: "none" as PhraseRead, reads: 0, open: 0, talking: false };
  const told: PhraseTry[] = [];
  const tries = createPhraseTries({
    ears: { problem: () => null, open: (on) => ((ear = on), (world.open += 1), { close: () => void (world.open -= 1), tell: () => undefined }), speak: () => { throw new Error("a try never speaks"); } },
    microphone: async () => "allowed",
    talking: () => world.talking,
    tell: (t) => void told.push(t),
  });
  const made = createTalkPhrases({ dir: () => dir, tries, approval: async () => ((world.reads += 1), world.approval) });
  const line = (o: unknown): void => ear?.line(JSON.stringify(o));
  /** Says each of `said` once the microphone is open. */
  const listen = async (kind: TalkPhraseKind, text: string | null, ...said: string[]): Promise<TalkPhraseTried> => {
    const ended = made.listen(kind, text);
    for (let i = 0; i < 200 && world.open === 0; i += 1) await new Promise((r) => setTimeout(r, 1));
    for (const words of said) ear?.line(JSON.stringify({ t: "turn", text: words }));
    return ended;
  };
  return { made, world, told, listen, line, texts: async (kind: TalkPhraseKind) => (await made.get())[kind].map((p) => p.text) };
}

describe("trying one", () => {
  it("written down three times it works well, is kept only by Save, and then holds a talk", async () => {
    const t = setup();
    expect(await t.listen("hold", "Hang on", "Hang on.", "hang on", "Hang on!")).toEqual({ how: "works", heard: 3, ways: [], often: false, problem: null });
    expect([existsSync(file()), t.world.open]).toEqual([false, 0]);
    const now = await t.made.save();
    expect(now.hold.map((p) => p.text)).toEqual(["hold on", "one moment", "hang on"]);
    expect([isHold("Okay, hang on.", now), isHold("Hang on, what is lane 35?", now), isEnd("Hang on.", now)]).toEqual([true, false, false]);
    await expect(t.made.save()).rejects.toThrow("nothing_tried");
  });

  it("all three can come as one turn", async () => {
    expect(await setup().listen("end", "close the talk", "Close the talk close the talk, close the talk.")).toMatchObject({ how: "works", heard: 3 });
  });

  it("heard once or twice it can be saved, and never heard it can't", async () => {
    const t = setup();
    expect(await t.listen("hold", "suno studio", "Suno studio", "What time is it", "Suno Studio")).toMatchObject({ how: "works", heard: 2, ways: [] });
    expect(await t.listen("end", "bas", "Bus.", "Bus.", "Baz.")).toMatchObject({ how: "differs", heard: 0 });
    await expect(t.made.save()).rejects.toThrow("nothing_tried");
    expect(existsSync(file())).toBe(false);
  });

  it("one that is always written down wrong the same way counts in that way too, with a word about accidents", async () => {
    const t = setup();
    expect(await t.listen("end", "hey wright", "Hey, right.", "Hey right", "Hey right.")).toEqual({ how: "works", heard: 3, ways: ["hey right"], often: true, problem: null });
    const now = await t.made.save();
    expect([isEnd("Hey, right.", now), isEnd("Hey, Wright!", now), isEnd("Hey, right, open lane 35", now)]).toEqual([true, true, false]);
    expect(await setup().listen("hold", "ferry land", "Fairy land", "Ferry land", "Fairy land")).toMatchObject({ how: "works", heard: 3, ways: ["fairy land"] });
  });

  it("something else said three times is no try, and tells nothing about the approval phrase", async () => {
    const t = setup();
    t.world.approval = ["purple kettle dancing"];
    for (const text of ["kettle", "purple", "garden"]) expect(await t.listen("hold", text, "Banana split", "Banana split", "Banana split")).toEqual({ how: "differs", heard: 0, ways: [], often: false, problem: null });
    expect(t.world.reads).toBe(0);
  });

  it("an accent the Mac puts in makes no difference, in the tries or in a talk", async () => {
    const t = setup();
    expect(await t.listen("hold", "cafe time", "Café time.", "Café time.", "Café time.")).toMatchObject({ how: "works", heard: 3 });
    expect(isHold("Café time.", await t.made.save())).toBe(true);
  });

  it("only a finished turn counts, as in a talk", async () => {
    const t = setup();
    const ended = t.listen("end", "close the talk");
    await new Promise((r) => setTimeout(r, 30));
    t.line({ t: "live", text: "Close the talk" });
    await new Promise((r) => setTimeout(r, 1_100));
    expect(t.told).toEqual([]);
    for (let i = 0; i < 3; i += 1) t.line({ t: "turn", text: "Open every window." });
    expect(await ended).toMatchObject({ how: "differs", heard: 0 });
  });

  it("a word that has a job never becomes a way to say it", async () => {
    expect(await setup().listen("end", "stock", "Stop.", "Stop.", "Stop.")).toMatchObject({ how: "differs", heard: 0, ways: [] });
  });

  it("can be picked by saying it, which keeps nothing", async () => {
    const t = setup();
    expect(await t.listen("hold", null, "Give me a minute.")).toMatchObject({ how: "heard" });
    expect(t.told).toEqual([{ n: 1, words: "give me a minute", same: true }]);
    await expect(t.made.save()).rejects.toThrow("nothing_tried");
  });

  it("cancel closes the microphone and forgets what was tried, and a talk keeps it closed", async () => {
    const t = setup();
    const ended = t.listen("hold", "hang on", "hang on");
    await new Promise((r) => setTimeout(r, 30));
    expect(t.world.open).toBe(1);
    t.made.cancel();
    expect([(await ended).how, t.world.open]).toEqual(["stopped", 0]);
    await t.listen("hold", "hang on", "hang on", "hang on", "hang on");
    t.made.cancel();
    await expect(t.made.save()).rejects.toThrow("nothing_tried");
    t.world.talking = true;
    expect([(await t.made.listen("hold", "hang on")).how, t.world.open]).toEqual(["talking", 0]);
  });
});

describe("what can't be one", () => {
  it.each([
    ["", "empty"], ["…", "empty"], ["one two three four five six seven", "long"], ["x".repeat(61), "long"],
    ["Yes", "taken"], ["yes please", "taken"], ["No.", "taken"], ["no thanks", "taken"], ["Stop", "taken"], ["please stop talking", "taken"], ["cancel", "taken"], ["okay", "taken"], ["wait", "taken"], ["go ahead", "taken"], ["do it", "taken"], ["sure", "taken"], ["that's right", "taken"], ["Never mind", "taken"], ["nevermind", "taken"], ["don't do it", "taken"], ["no way", "taken"], ["leave it", "taken"], ["read the card again", "taken"], ["say no", "taken"], ["after the tone", "taken"], ["Mute", "taken"], ["mutes", "taken"], ["okay mute", "taken"],
    ["Hold on!", "mine"], ["end the talk", "mine"], ["and the talk", "mine"], ["end the talks", "mine"],
  ] as const)("%j: %s", async (text, problem) => {
    const t = setup();
    expect(await t.made.check("hold", text)).toBe(problem);
    expect([await t.made.listen("hold", text), t.world.open]).toEqual([{ how: "differs", heard: 0, ways: [], often: false, problem }, 0]);
  });
  it.each(["hang on", "give me a minute", "close the talk", "goodbye studio", "no more talk for now"])("%j can", async (text) => expect(await setup().made.check("end", text)).toBeNull());

  it("a fourth", async () => {
    const t = setup();
    await t.listen("hold", "hang on", "hang on", "hang on", "hang on");
    await t.made.save();
    expect([await t.made.check("hold", "give me a minute"), await t.made.check("end", "give me a minute")]).toEqual(["full", null]);
  });

  it.each([[7, "hang on"], ["start", "hey studio"], ["hold", 7], ["__proto__", "hang on"]])("%j with %j opens nothing and keeps nothing", async (kind, text) => {
    const t = setup();
    expect(await t.made.check(kind, text)).toBe("empty");
    expect([(await t.made.listen(kind, text)).how === "works", t.world.open]).toEqual([false, 0]);
    await expect(t.made.remove(kind, text)).rejects.toThrow();
    expect(existsSync(file())).toBe(false);
  });
});

describe("the approval phrase", () => {
  it.each(["purple kettle dancing", "say purple kettle dancing now", "purple cattle dancing", "purple kettle"])("%j is refused after the tries, as any other that has a job", async (text) => {
    const t = setup();
    t.world.approval = ["purple kettle dancing"];
    // Before it was said three times, nothing tells whether it is close.
    expect(await t.made.check("hold", text)).toBeNull();
    expect(await t.listen("hold", text, text, text, text)).toEqual({ how: "differs", heard: 0, ways: [], often: false, problem: "taken" });
    await expect(t.made.save()).rejects.toThrow("nothing_tried");
  });

  it("isn't compared, and says nothing, when the tries came to nothing", async () => {
    const t = setup();
    t.world.approval = ["purple kettle dancing"];
    expect(await t.listen("hold", "purple kettle", "What", "is", "this")).toMatchObject({ how: "differs", problem: null });
    expect(t.world.reads).toBe(0);
  });

  it("that can't be read lets nothing be kept, and one picked since the tries counts", async () => {
    const t = setup();
    t.world.approval = "unreadable";
    expect(await t.listen("hold", "hang on", "hang on", "hang on", "hang on")).toMatchObject({ how: "differs", problem: "unread" });
    t.world.approval = "none";
    expect(await t.listen("hold", "purple kettle", "purple kettle", "purple kettle", "purple kettle")).toMatchObject({ how: "works" });
    t.world.approval = ["purple kettle dancing"];
    await expect(t.made.save()).rejects.toThrow("not_kept");
    expect(existsSync(file())).toBe(false);
  });

  it("can't be one that holds or ends a talk either", () => {
    expect([clashes(["hang on"], ["purple kettle dancing"]), clashes(["one moment"], ["one moment purple kettle"]), clashes(["hang on"], ["hang on purple kettle"]), clashes(["good day"], ["good day purple kettle"])]).toEqual([false, true, true, true]);
  });
});

describe("keeping them", () => {
  it("removes any but the last, and goes back to the first ones", async () => {
    const t = setup();
    await t.made.remove("hold", "hold on");
    expect(await t.texts("hold")).toEqual(["one moment"]);
    await expect(t.made.remove("hold", "one moment")).rejects.toThrow("not_removed");
    await expect(t.made.remove("end", "nothing like it")).rejects.toThrow("not_removed");
    expect((await t.made.reset("hold")).hold).toEqual(TALK_PHRASES.hold);
  });

  it("doesn't go back to one the owner now has for the other", async () => {
    const t = setup();
    await t.made.remove("hold", "one moment");
    await t.listen("end", "one moment", "one moment", "one moment", "one moment");
    await t.made.save();
    await expect(t.made.reset("hold")).rejects.toThrow("mine");
    expect(await t.texts("hold")).toEqual(["hold on"]);
  });

  it("doesn't go back to one that is now part of the approval phrase", async () => {
    const t = setup();
    await t.made.remove("hold", "one moment");
    t.world.approval = ["one moment purple kettle"];
    await expect(t.made.reset("hold")).rejects.toThrow("taken");
    expect(await t.texts("hold")).toEqual(["hold on"]);
  });

  it.each(["", "{", "[]", "null", '{"hold":[]}', '{"hold":[{"text":"yes","heard":[]}],"end":[{"text":"Stop"}]}', '{"hold":[{"text":"hang on","heard":["no"]}]}', '{"hold":[7,null]}'])("a file with %j is the same as none", async (text) => {
    writeFileSync(file(), text);
    expect(await setup().made.get()).toEqual(TALK_PHRASES);
  });

  it("holds only what was saved", async () => {
    const t = setup();
    await t.listen("hold", "hang on", "hang on", "hang on", "hang on");
    await t.made.save();
    expect(validTalkPhrases(JSON.parse(readFileSync(file(), "utf8")))).toEqual(await t.made.get());
  });
});

it.each([["goodbye", true], ["right then", true], ["thanks, that's all", true], ["hang on", false], ["give me a minute", false], ["goodbye studio", false]])("%j is said often: %s", (text, often) => expect(saidOften(text)).toBe(often));
