// Wright's voice (D221): which voices are offered, what is stored, and that a sample starts once, stops, and never
// speaks in a voice macOS doesn't have. The speaker is a fake throughout: no test makes a sound or runs `say`.
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { VOICE_SAMPLE } from "../src/api/contract";

vi.mock("electron", () => ({ app: {}, nativeTheme: {}, shell: {} }));

import { VOICE_FILENAME, createVoice, defaultVoice, parseStoredVoice, parseVoices, validVoicePatch } from "./voice";
import type { Speaker } from "./voice";

// Lines as macOS 26 prints them.
const LIST = [
  "Albert              en_US    # Hello! My name is Albert.",
  "Aman (English (India)) en_IN    # Hello! My name is Aman.",
  "Aman (English (India)) en_IN    # Hi, I’m Siri!",
  "Bad News            en_US    # Hello! My name is Bad News.",
  "Daniel              en_GB    # Hello! My name is Daniel.",
  "Lekha               hi_IN    # नमस्ते, मेरा नाम लेखा है।",
  "Rishi               en_IN    # Hello! My name is Rishi.",
].join("\n");
const AMAN = "Aman (English (India))";

const dirs: string[] = [];
const scratch = (): string => {
  const dir = mkdtempSync(join(tmpdir(), "studio-voice-test-"));
  dirs.push(dir);
  return dir;
};
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function setup(list: () => Promise<string> = async () => LIST, dir = scratch()) {
  const said: { voice: string; speed: number; text: string; end: (spoken: boolean) => void; stops: number }[] = [];
  const speaker: Speaker = {
    list: vi.fn(list),
    say(voice, speed, text) {
      let end = (_: boolean): void => undefined;
      const done = new Promise<boolean>((resolve) => (end = resolve));
      const one = { voice, speed, text, end, stops: 0 };
      said.push(one);
      return { done, stop: () => void ((one.stops += 1), end(false)) };
    },
  };
  return { voice: createVoice({ dir: () => dir, speaker }), said, speaker, dir };
}
const sayings = (said: readonly unknown[], n: number) => vi.waitFor(() => expect(said).toHaveLength(n));

describe("the voices offered", () => {
  it("are macOS's English ones, once each, without its joke voices", () => {
    expect(parseVoices(LIST)).toEqual([
      { name: AMAN, region: "IN" },
      { name: "Daniel", region: "GB" },
      { name: "Rishi", region: "IN" },
    ]);
    expect(parseVoices("")).toEqual([]);
    // A name `say` would read as an option is never offered.
    expect(parseVoices("-o /tmp/x en_IN    # hi")).toEqual([]);
  });

  it("start with Rishi, else an Indian English voice, else the first, else none", () => {
    expect(defaultVoice(parseVoices(LIST))).toBe("Rishi");
    expect(defaultVoice([{ name: "Daniel", region: "GB" }, { name: AMAN, region: "IN" }])).toBe(AMAN);
    expect(defaultVoice([{ name: "Daniel", region: "GB" }])).toBe("Daniel");
    expect(defaultVoice([])).toBeNull();
  });
});

describe("what is kept", () => {
  it("is the default until the owner chooses, and a choice lasts past a restart", async () => {
    const { voice, dir } = setup();
    expect(await voice.get()).toMatchObject({ voice: "Rishi", wordsPerMinute: 200, gone: null });
    expect(existsSync(join(dir, VOICE_FILENAME))).toBe(false);
    await voice.set({ voice: AMAN });
    await voice.set({ wordsPerMinute: 225 });
    expect(JSON.parse(readFileSync(join(dir, VOICE_FILENAME), "utf8"))).toEqual({ voice: AMAN, wordsPerMinute: 225 });
    expect(await setup(undefined, dir).voice.get()).toMatchObject({ voice: AMAN, wordsPerMinute: 225 });
  });

  it("names a chosen voice that has gone, uses the default, and picks it up again if it returns", async () => {
    const dir = scratch();
    writeFileSync(join(dir, VOICE_FILENAME), JSON.stringify({ voice: AMAN, wordsPerMinute: 200 }));
    const without = setup(async () => "Rishi               en_IN    # Hello!", dir).voice;
    expect(await without.get()).toMatchObject({ voice: "Rishi", gone: AMAN });
    await without.set({ wordsPerMinute: 250 });
    expect(await setup(undefined, dir).voice.get()).toMatchObject({ voice: AMAN, wordsPerMinute: 250, gone: null });
  });

  it("reads anything but a valid file as the defaults", () => {
    for (const text of [undefined, "", "[]", "{", '{"voice":1,"wordsPerMinute":200}', '{"voice":null,"wordsPerMinute":999}', '{"voice":null}'])
      expect(parseStoredVoice(text), String(text)).toEqual({ voice: null, wordsPerMinute: 200 });
  });

  it("refuses a voice that isn't listed, a speed off the scale, and any other key", async () => {
    const voices = parseVoices(LIST);
    for (const patch of [undefined, "Rishi", [], {}, { voice: "Albert" }, { voice: undefined }, { voice: "-o" }, { wordsPerMinute: 205 }, { wordsPerMinute: 125 }, { wordsPerMinute: 325 }, { wordsPerMinute: "200" }, { wordsPerMinute: 200, text: "x" }])
      expect(validVoicePatch(patch, voices), JSON.stringify(patch)).toBeUndefined();
    const { voice, dir } = setup();
    expect(await voice.set({ voice: "nobody" })).toMatchObject({ voice: "Rishi" });
    expect(existsSync(join(dir, VOICE_FILENAME))).toBe(false);
  });

  it("a choice that can't be saved isn't kept: the answer is what a restart would find, and says why", async () => {
    const quiet = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const dir = scratch();
    await setup(undefined, dir).voice.set({ voice: "Daniel", wordsPerMinute: 175 });
    let at = dir;
    const voice = createVoice({ dir: () => at, speaker: setup().speaker });
    await voice.get();
    // A file stands where the folder should be, so nothing can be written there.
    at = join(dir, VOICE_FILENAME);
    const refused = await voice.set({ voice: AMAN });
    expect(refused).toMatchObject({ voice: "Daniel", wordsPerMinute: 175 });
    expect(refused.unsaved).toMatch(/^(EEXIST|ENOTDIR)$/);
    expect(await voice.get()).toMatchObject({ voice: "Daniel" });
    expect(await voice.chosen()).toEqual({ name: "Daniel", wordsPerMinute: 175 });
    at = dir;
    expect(await setup(undefined, dir).voice.get()).toMatchObject({ voice: "Daniel" });
    const saved = await voice.set({ voice: AMAN });
    expect([saved.voice, saved.unsaved]).toEqual([AMAN, undefined]);
    quiet.mockRestore();
  });

  it("asks macOS for the voices once for a run of slider steps", async () => {
    const { voice, speaker } = setup();
    await voice.get();
    await Promise.all([250, 275, 225].map((wordsPerMinute) => voice.set({ wordsPerMinute })));
    expect(speaker.list).toHaveBeenCalledTimes(1);
    expect(await voice.get()).toMatchObject({ wordsPerMinute: 225 });
  });
});

describe("the sample", () => {
  it("speaks the fixed sentence in the chosen voice and speed, and says how it ended", async () => {
    const { voice, said } = setup();
    await voice.set({ voice: AMAN, wordsPerMinute: 175 });
    const first = voice.play();
    await sayings(said, 1);
    expect(said[0]).toMatchObject({ voice: AMAN, speed: 175, text: VOICE_SAMPLE });
    said[0]?.end(true);
    expect(await first).toBe("played");
    const second = voice.play();
    await sayings(said, 2);
    said[1]?.end(false);
    expect(await second).toBe("failed");
  });

  it("ends on Stop, on a second Play, and when the voice or speed changes; a refused change leaves it", async () => {
    const { voice, said } = setup();
    const one = voice.play();
    await sayings(said, 1);
    await voice.set({ wordsPerMinute: 1 });
    expect(said[0]?.stops).toBe(0);
    voice.stop();
    expect(await one).toBe("stopped");
    const two = voice.play();
    await sayings(said, 2);
    const three = voice.play();
    expect(await two).toBe("stopped");
    await sayings(said, 3);
    await voice.set({ wordsPerMinute: 250 });
    expect(await three).toBe("stopped");
    expect(said.map((s) => s.stops)).toEqual([1, 1, 1]);
  });

  it("waits for a change that is still being saved, so it is heard as Settings shows it, and Stop still ends it", async () => {
    const { voice, said } = setup();
    await voice.get();
    const steps = [225, 250].map((wordsPerMinute) => voice.set({ wordsPerMinute }));
    const play = voice.play();
    await Promise.all(steps);
    await sayings(said, 1);
    expect(said[0]).toMatchObject({ speed: 250, stops: 0 });
    said[0]?.end(true);
    expect(await play).toBe("played");

    // Changed right after Play, before there is a sound.
    const next = voice.play();
    await voice.set({ wordsPerMinute: 275 });
    await sayings(said, 2);
    expect(said[1]).toMatchObject({ speed: 275, stops: 0 });
    voice.stop();
    expect(await next).toBe("stopped");

    const last = voice.set({ wordsPerMinute: 175 });
    const never = voice.play();
    voice.stop();
    await last;
    expect(await never).toBe("stopped");
    expect(said).toHaveLength(2);
  });

  it("never starts when Stop comes while it is getting ready", async () => {
    const { voice, said } = setup();
    const play = voice.play();
    voice.stop();
    expect(await play).toBe("stopped");
    expect(said).toEqual([]);
  });

  it("tells a list it couldn't read from a Mac with no English voice", async () => {
    const quiet = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    expect((await setup(async () => "").voice.get()).unread).toBeUndefined();
    expect((await setup(async () => Promise.reject(Object.assign(new Error("no say"), { code: "ENOENT" }))).voice.get()).unread).toBe("ENOENT");
    quiet.mockRestore();
  });

  it("fails without a sound when macOS lists no voice or can't be asked", async () => {
    const quiet = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    for (const list of [async () => "", async () => Promise.reject(new Error("no say"))]) {
      const { voice, said } = setup(list);
      expect(await voice.get()).toMatchObject({ voices: [], voice: null, wordsPerMinute: 200, gone: null });
      expect(await voice.play()).toBe("failed");
      expect(said).toEqual([]);
    }
    quiet.mockRestore();
  });
});
