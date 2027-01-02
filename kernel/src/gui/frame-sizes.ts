// How much room a folder of Frame's takes (D342). Only names and sizes are read, never what is in a file, and no link is
// followed. A count is bounded in time and in files, runs beside the kernel's other work, and is kept until its thing
// changes, so a page that asks every few seconds doesn't walk the disk each time.
//
// The size is the files' own, as the computer's file manager adds it up. A count that stopped at a limit, or met a folder
// it can't read, says `more`. A folder that changed while it was counted gives no number: it is counted again.
import { lstat, opendir } from "node:fs/promises";
import { join } from "node:path";

export interface FrameSize {
  readonly bytes: number;
  /** There is more than this: not everything could be counted. With 0 bytes, nothing could. */
  readonly more: boolean;
}

/** What can't be counted at all. */
export const NO_COUNT: FrameSize = Object.freeze({ bytes: 0, more: true });

export interface Counted extends FrameSize {
  /** When a file in it last changed, in ms. 0: there is none. */
  readonly newest: number;
  /** Nothing came or went while it was counted. */
  readonly steady: boolean;
}

export interface CountLimits {
  readonly files: number;
  readonly ms: number;
}
export const COUNT_LIMITS: CountLimits = Object.freeze({ files: 20_000, ms: 3_000 });

/** Counts one folder, named from `home` step by step. Null: it isn't there, or a step of the way is a link. */
export async function countFolder(home: string, steps: readonly string[], limits: CountLimits = COUNT_LIMITS): Promise<Counted | null> {
  const until = performance.now() + limits.ms;
  let top = home;
  let disk = 0;
  try {
    for (const step of steps) {
      top = join(top, step);
      const at = await lstat(top);
      if (!at.isDirectory()) return null;
      disk = at.dev;
    }
  } catch {
    return null;
  }
  let bytes = 0;
  let files = 0;
  let newest = 0;
  let more = false;
  let steady = true;
  const open = [top];
  const seen: { readonly path: string; readonly ino: number; readonly mtimeMs: number }[] = [];
  /** Two names for one file take its room once. */
  const twice = new Set<number>();
  walk: for (let path = open.pop(); path !== undefined; path = open.pop()) {
    try {
      const at = await lstat(path);
      if (!at.isDirectory()) {
        steady = false;
        continue;
      }
      if (at.dev !== disk) {
        more = true;
        continue;
      }
      seen.push({ path, ino: at.ino, mtimeMs: at.mtimeMs });
      for await (const entry of await opendir(path)) {
        if (++files > limits.files || performance.now() > until) {
          more = true;
          break walk;
        }
        const inside = join(path, entry.name);
        const one = await lstat(inside);
        if (one.isDirectory()) open.push(inside);
        if (!one.isFile()) continue;
        newest = Math.max(newest, one.mtimeMs);
        if (one.nlink > 1 && twice.has(one.ino)) continue;
        if (one.nlink > 1) twice.add(one.ino);
        bytes += one.size;
      }
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") steady = false;
      else more = true;
    }
  }
  for (const was of seen) {
    const now = await lstat(was.path).catch(() => null);
    if (now === null || now.ino !== was.ino || now.mtimeMs !== was.mtimeMs) steady = false;
  }
  return { bytes, more, newest, steady };
}

export interface SizeWanted {
  readonly steps: readonly string[];
  /** What Frame said of it. Another mark is another count. */
  readonly mark: string;
}

const AT_ONCE = 2;
/** An answer waits this long for its counts. What isn't counted by then comes with a later one. */
const WAIT_MS = 500;
/** Frame doesn't say when a working file changes, so a count is done again after this. */
const KEEP_MS = 5 * 60_000;
const MOST_KEPT = 5_000;

/** The counts kept for one home. */
export class FrameSizes {
  readonly #kept = new Map<string, { readonly mark: string; readonly at: number; readonly size: FrameSize }>();
  readonly #going = new Map<string, Promise<void>>();
  readonly #turns: (() => void)[] = [];
  #busy = 0;

  constructor(
    readonly home: string,
    readonly count: (home: string, steps: readonly string[]) => Promise<Counted | null> = countFolder,
  ) {}

  /** The sizes, in order. Null: not counted yet. */
  async of(wanted: readonly SizeWanted[]): Promise<readonly (FrameSize | null)[]> {
    const now = performance.now();
    const going = wanted.flatMap((w) => {
      const key = w.steps.join("/");
      const kept = this.#kept.get(key);
      if (kept?.mark === w.mark && now - kept.at < KEEP_MS) return [];
      const run = this.#going.get(key) ?? this.#run(key, w);
      // A size that is only old is still shown while it is counted again.
      return kept?.mark === w.mark ? [] : [run];
    });
    if (going.length > 0) {
      let timer: NodeJS.Timeout | undefined;
      await Promise.race([Promise.all(going), new Promise<void>((done) => (timer = setTimeout(done, WAIT_MS)))]);
      clearTimeout(timer);
    }
    return wanted.map((w) => {
      const kept = this.#kept.get(w.steps.join("/"));
      return kept?.mark === w.mark ? kept.size : null;
    });
  }

  #run(key: string, { steps, mark }: SizeWanted): Promise<void> {
    const run = (async () => {
      if (this.#busy >= AT_ONCE) await new Promise<void>((go) => this.#turns.push(go));
      else this.#busy += 1;
      try {
        const got = await this.count(this.home, steps).catch(() => null);
        this.#kept.delete(key);
        if (got?.steady === false) return;
        this.#kept.set(key, { mark, at: performance.now(), size: got === null ? NO_COUNT : { bytes: got.bytes, more: got.more } });
        const oldest = this.#kept.keys().next().value;
        if (this.#kept.size > MOST_KEPT && oldest !== undefined) this.#kept.delete(oldest);
      } finally {
        this.#going.delete(key);
        const next = this.#turns.shift();
        if (next === undefined) this.#busy -= 1;
        else next();
      }
    })();
    this.#going.set(key, run);
    return run;
  }
}
