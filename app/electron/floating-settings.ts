// Whether Wright floats above other apps, and begins small (D323): the owner's choices, kept in `floating.json` beside
// `talk.json`. A missing or invalid file means off.
import { mkdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { FLOATING_SETTINGS } from "../src/api/contract";
import type { FloatingSettings } from "../src/api/contract";
import { writeAtomically } from "./write-atomically";

export const FLOATING_FILENAME = "floating.json";
const KEYS = Object.keys(FLOATING_SETTINGS);

/** `value` when it holds nothing but these choices, at least one. */
function valid(value: unknown): Partial<FloatingSettings> | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
  const entries = Object.entries(value);
  return entries.length > 0 && entries.every(([key, on]) => KEYS.includes(key) && typeof on === "boolean") ? (value as Partial<FloatingSettings>) : undefined;
}

export interface FloatingStore {
  get(): Promise<FloatingSettings>;
  /** `patch` is untrusted. Rejects when it isn't one or can't be saved, and then nothing changed. */
  set(patch: unknown): Promise<FloatingSettings>;
}

export function createFloatingStore(dir: () => string): FloatingStore {
  let tail: Promise<unknown> = Promise.resolve();
  const get = async (): Promise<FloatingSettings> => {
    try {
      return { ...FLOATING_SETTINGS, ...valid(JSON.parse(await readFile(join(dir(), FLOATING_FILENAME), "utf8"))) };
    } catch {
      return FLOATING_SETTINGS;
    }
  };
  return {
    get,
    set(patch) {
      const run = tail.then(async () => {
        const change = valid(patch);
        if (change === undefined) throw new Error("invalid");
        const next = { ...(await get()), ...change };
        await mkdir(dir(), { recursive: true });
        await writeAtomically(join(dir(), FLOATING_FILENAME), `${JSON.stringify(next)}\n`);
        return next;
      });
      tail = run.catch(() => undefined);
      return run;
    },
  };
}
