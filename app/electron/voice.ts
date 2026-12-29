// Wright's voice (D221): which of this Mac's voices it speaks with, how fast, and a sample of both. It only
// plays sound. In a talk the listening helper speaks (`talk.ts`), with the voice and speed chosen here. Nothing here opens the microphone, and nothing is recorded or written to a sound file.
//
// - The voices are the ones macOS's own `say` lists, English only, without its joke voices. `say` speaks in some
//   other voice, and reports success, when it is given a name it doesn't have, so a name is used only if it is
//   in that list right now. The renderer never sends the words: the sample is a fixed sentence.
// - Stored: `voice.json` beside `prefs.json`. A missing or invalid file means the defaults. Its own file, because
//   `prefs.json` is written whole and an older Studio would drop a key it doesn't know.
// - One sample at a time. Stop, a changed voice or speed, a second Play and the window closing all end it.
//
// Test seam, the same as `settings.ts`: under `STUDIO_APP_FAKE_OS=1`, in an unpackaged run only, no sound is made. A
// fixed list of voices is used and each sample is recorded in `voice-calls.json`.
import { execFile, spawn } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { VOICE_SAMPLE, VOICE_SPEED } from "../src/api/contract";
import type { VoiceOption, VoicePatch, VoicePlayed, VoiceSettings } from "../src/api/contract";
import { writeAtomically } from "./write-atomically";

export const VOICE_FILENAME = "voice.json";
export const VOICE_CALLS_FILENAME = "voice-calls.json";
/** Indian English, and open to apps through Apple's own speech interface, so it is what Studio starts with. */
export const DEFAULT_VOICE = "Rishi";
const SAY = "/usr/bin/say";
const LIST_LIMIT_MS = 10_000;
const PLAY_LIMIT_MS = 60_000;

/** macOS's joke and sound-effect voices. */
const JOKES: ReadonlySet<string> = new Set([
  "Albert", "Bad News", "Bahh", "Bells", "Boing", "Bubbles", "Cellos", "Good News", "Jester", "Organ", "Superstar", "Trinoids", "Whisper", "Wobble", "Zarvox",
]);

/** `say -v ?`'s lines ("Rishi    en_IN    # Hello! …") as the English voices, once each, in its order. */
export function parseVoices(text: string): VoiceOption[] {
  const found = new Map<string, VoiceOption>();
  for (const line of text.split("\n")) {
    const match = /^(\S.*?)\s+(en)[_-]([A-Z]{2})\s+#/.exec(line);
    const [, name, , region] = match ?? [];
    if (name === undefined || region === undefined || name.startsWith("-") || JOKES.has(name) || found.has(name)) continue;
    found.set(name, { name, region });
  }
  return [...found.values()];
}

/** The voice used when the owner has picked none, or the one they picked has gone. */
export function defaultVoice(voices: readonly VoiceOption[]): string | null {
  return (voices.find((v) => v.name === DEFAULT_VOICE) ?? voices.find((v) => v.region === "IN") ?? voices[0])?.name ?? null;
}

interface Stored {
  /** `null` until the owner picks one. */
  readonly voice: string | null;
  readonly wordsPerMinute: number;
}
const DEFAULTS: Stored = Object.freeze({ voice: null, wordsPerMinute: VOICE_SPEED.normal });

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
/** The system's own code for a failure (`ENOSPC`), never its words, which can name a path. */
const codeOf = (err: unknown): string => {
  const code = isRecord(err) ? err.code : undefined;
  return typeof code === "string" && /^[A-Z][A-Z0-9_]{0,39}$/.test(code) ? code : "unknown";
};
const isSpeed = (value: unknown): value is number =>
  typeof value === "number" && Number.isInteger(value) && value >= VOICE_SPEED.min && value <= VOICE_SPEED.max && value % VOICE_SPEED.step === 0;

export function parseStoredVoice(text: string | undefined): Stored {
  try {
    const parsed: unknown = JSON.parse(text ?? "");
    if (!isRecord(parsed) || !isSpeed(parsed.wordsPerMinute) || !(parsed.voice === null || typeof parsed.voice === "string")) return DEFAULTS;
    return { voice: parsed.voice, wordsPerMinute: parsed.wordsPerMinute };
  } catch {
    return DEFAULTS;
  }
}

/** The part that touches macOS: the list, and one spoken sentence. */
export interface Speaker {
  list(): Promise<string>;
  /** `done` answers whether it was spoken to the end; it never rejects. */
  say(voice: string, wordsPerMinute: number, text: string): { readonly done: Promise<boolean>; readonly stop: () => void };
}

export const macSpeaker: Speaker = {
  list: () =>
    new Promise((resolve, reject) => {
      execFile(SAY, ["-v", "?"], { timeout: LIST_LIMIT_MS }, (err, stdout) => (err === null ? resolve(stdout) : reject(err)));
    }),
  say(voice, wordsPerMinute, text) {
    const child = spawn(SAY, ["-v", voice, "-r", String(wordsPerMinute), "--", text], { stdio: "ignore", timeout: PLAY_LIMIT_MS });
    const done = new Promise<boolean>((resolve) => {
      child.once("error", () => resolve(false));
      child.once("exit", (code) => resolve(code === 0));
    });
    return { done, stop: () => void child.kill() };
  },
};

const FAKE_LIST = ["Aman (English (India))", "Rishi", "Tara (English (India))"].map((n) => `${n} en_IN    # Hello!`).concat("Daniel              en_GB    # Hello!", "Samantha            en_US    # Hello!").join("\n");

/** Makes no sound. A sample "plays" until it is stopped, so a test can see and stop it. */
export function fakeSpeaker(dir: () => string): Speaker {
  const calls: unknown[] = [];
  return {
    list: async () => FAKE_LIST,
    say(voice, wordsPerMinute, text) {
      let end = (_spoken: boolean): void => undefined;
      const done = new Promise<boolean>((resolve) => (end = resolve));
      calls.push({ voice, wordsPerMinute, text });
      void mkdir(dir(), { recursive: true }).then(() => writeFile(join(dir(), VOICE_CALLS_FILENAME), JSON.stringify(calls)), () => undefined);
      return { done, stop: () => end(false) };
    },
  };
}

export interface Voice {
  get(): Promise<VoiceSettings>;
  /** `patch` is untrusted: anything but a listed voice and a speed on the scale changes nothing. */
  set(patch: unknown): Promise<VoiceSettings>;
  /** Speaks the sample; answers once it has ended. */
  play(): Promise<VoicePlayed>;
  stop(): void;
  /** The voice and speed Wright speaks with now, for a talk. `null` when this Mac has no English voice. */
  chosen(): Promise<{ readonly name: string; readonly wordsPerMinute: number } | null>;
}

export function createVoice(options: { readonly dir: () => string; readonly speaker: Speaker }): Voice {
  const { dir, speaker } = options;
  let stored: Promise<Stored> | undefined;
  let playing: { readonly stop: () => void } | undefined;
  // Bumped by every play and stop, so a sample still being prepared when Stop comes never starts.
  let turn = 0;
  let tail: Promise<unknown> = Promise.resolve();
  // What macOS listed last. The slider sends a change per step, and asking `say` for each would lag behind it.
  let known: readonly VoiceOption[] = [];
  let unread: string | undefined;

  const read = (): Promise<Stored> => {
    stored ??= (async () => parseStoredVoice(await readFile(join(dir(), VOICE_FILENAME), "utf8")))().catch(() => DEFAULTS);
    return stored;
  };
  const voices = async (): Promise<readonly VoiceOption[]> => {
    try {
      known = parseVoices(await speaker.list());
      unread = undefined;
    } catch (err) {
      known = [];
      unread = codeOf(err);
      console.warn("loomwright-studio: could not list this Mac's voices");
    }
    return known;
  };
  const settings = ({ voice, wordsPerMinute }: Stored, list: readonly VoiceOption[]): VoiceSettings => {
    const gone = voice !== null && !list.some((v) => v.name === voice);
    return { voices: list, voice: gone || voice === null ? defaultVoice(list) : voice, wordsPerMinute, gone: gone ? voice : null, ...(unread === undefined ? {} : { unread }) };
  };
  const stop = (): void => {
    turn += 1;
    playing?.stop();
    playing = undefined;
  };

  return {
    get: async () => settings(await read(), await voices()),
    set(patch) {
      const run = tail.then(async () => {
        const now = await read();
        const list = known.length > 0 ? known : await voices();
        const change = validVoicePatch(patch, list);
        if (change === undefined) return settings(now, list);
        // What is being heard is no longer what is chosen. A sample still getting ready takes the change instead.
        if (playing !== undefined) stop();
        const next: Stored = { ...now, ...change };
        try {
          await mkdir(dir(), { recursive: true });
          await writeAtomically(join(dir(), VOICE_FILENAME), `${JSON.stringify(next)}\n`);
        } catch (err) {
          // What was kept stays in use, so what Settings shows and what a restart finds are the same.
          console.warn("loomwright-studio: could not save the voice");
          return { ...settings(now, list), unsaved: codeOf(err) };
        }
        stored = Promise.resolve(next);
        return settings(next, list);
      });
      tail = run.catch(() => undefined);
      return run;
    },
    async play() {
      stop();
      const mine = turn;
      const list = await voices();
      // A change is shown at once and saved after that: the sample is of what is shown, so it waits for every change to be saved.
      for (let last; last !== tail; ) await (last = tail);
      const { voice, wordsPerMinute } = settings(await read(), list);
      if (mine !== turn) return "stopped";
      if (voice === null) return "failed";
      const sample = speaker.say(voice, wordsPerMinute, VOICE_SAMPLE);
      playing = sample;
      const spoken = await sample.done;
      if (mine !== turn) return "stopped";
      playing = undefined;
      return spoken ? "played" : "failed";
    },
    stop,
    async chosen() {
      const { voice, wordsPerMinute } = settings(await read(), known.length > 0 ? known : await voices());
      return voice === null ? null : { name: voice, wordsPerMinute };
    },
  };
}

/** A patch the renderer sent, or `undefined` when it is anything but known keys with valid values. */
export function validVoicePatch(patch: unknown, voices: readonly VoiceOption[]): VoicePatch | undefined {
  if (!isRecord(patch)) return undefined;
  const keys = Object.keys(patch);
  if (keys.length === 0 || keys.some((key) => key !== "voice" && key !== "wordsPerMinute")) return undefined;
  if ("voice" in patch && !voices.some((v) => v.name === patch.voice)) return undefined;
  if ("wordsPerMinute" in patch && !isSpeed(patch.wordsPerMinute)) return undefined;
  return patch as VoicePatch;
}
