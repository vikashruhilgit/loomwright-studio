// How much humour Wright has in a talk: the owner's choice, kept in `talk-tone.json` beside `talk.json`. A missing or invalid
// file means what Studio begins with. The window sends the choice with each thing the owner says.
import { mkdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { TALK_TONE, TALK_TONES } from "../src/api/contract";
import type { TalkTone } from "../src/api/contract";
import { writeAtomically } from "./write-atomically";

export const TALK_TONE_FILENAME = "talk-tone.json";
const isTone = (value: unknown): value is TalkTone => TALK_TONES.some((tone) => tone === value);

export interface TalkToneStore {
  get(): Promise<TalkTone>;
  /** `tone` is untrusted. Rejects when it isn't one or can't be saved, and then nothing changed. */
  set(tone: unknown): Promise<TalkTone>;
}

export function createTalkTone(dir: () => string): TalkToneStore {
  let tail: Promise<unknown> = Promise.resolve();
  return {
    async get() {
      try {
        const { tone } = JSON.parse(await readFile(join(dir(), TALK_TONE_FILENAME), "utf8")) as { tone?: unknown };
        return isTone(tone) ? tone : TALK_TONE;
      } catch {
        return TALK_TONE;
      }
    },
    set(tone) {
      const run = tail.then(async () => {
        if (!isTone(tone)) throw new Error("invalid");
        await mkdir(dir(), { recursive: true });
        await writeAtomically(join(dir(), TALK_TONE_FILENAME), `${JSON.stringify({ tone })}\n`);
        return tone;
      });
      tail = run.catch(() => undefined);
      return run;
    },
  };
}
