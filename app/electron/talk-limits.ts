// When a talk goes on hold and when it ends (D221): the owner's choices, kept in `talk.json` beside `voice.json`, in a file of
// its own for the same reason. A missing or invalid file means what Studio begins with, so a talk always has its limits.
import { mkdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { TALK_LIMITS, TALK_LIMIT_CHOICES } from "../src/api/contract";
import type { TalkLimits } from "../src/api/contract";
import { writeAtomically } from "./write-atomically";

export const TALK_LIMITS_FILENAME = "talk.json";
const KEYS = Object.keys(TALK_LIMITS) as (keyof TalkLimits)[];

/** `value` when it holds nothing but choices Settings offers, at least one. */
export function validTalkLimits(value: unknown): Partial<TalkLimits> | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
  const entries = Object.entries(value);
  const offered = (key: string, chosen: unknown): boolean => KEYS.some((k) => k === key && (chosen === null || TALK_LIMIT_CHOICES[k].some((c) => c === chosen)));
  return entries.length > 0 && entries.every(([key, chosen]) => offered(key, chosen)) ? (value as Partial<TalkLimits>) : undefined;
}

export interface TalkLimitsStore {
  get(): Promise<TalkLimits>;
  /** `patch` is untrusted. Rejects when it can't be saved, and then nothing changed. */
  set(patch: unknown): Promise<TalkLimits>;
}

export function createTalkLimits(dir: () => string): TalkLimitsStore {
  let tail: Promise<unknown> = Promise.resolve();
  const get = async (): Promise<TalkLimits> => {
    try {
      return { ...TALK_LIMITS, ...validTalkLimits(JSON.parse(await readFile(join(dir(), TALK_LIMITS_FILENAME), "utf8"))) };
    } catch {
      return TALK_LIMITS;
    }
  };
  return {
    get,
    set(patch) {
      const run = tail.then(async () => {
        const change = validTalkLimits(patch);
        const now = await get();
        if (change === undefined) return now;
        const next = { ...now, ...change };
        await mkdir(dir(), { recursive: true });
        await writeAtomically(join(dir(), TALK_LIMITS_FILENAME), `${JSON.stringify(next)}\n`);
        return next;
      });
      tail = run.catch(() => undefined);
      return run;
    },
  };
}
