// The disk page's file-system reads and its one write (a rename into the Trash), behind one seam so every test runs on
// stubs and no test touches a real folder (D133). Sizes come from `du -sk`, one folder per call, each with a time limit.
import { lstatSync, readdirSync, realpathSync, renameSync, statSync } from "node:fs";
import type { ExecFn } from "../sample.js";

export interface Entry {
  readonly isDir: boolean;
  readonly isSymlink: boolean;
  readonly size: number;
  readonly mtimeMs: number;
}

export interface DiskFs {
  /** A folder (following links), false when missing or unreadable. */
  isDir(path: string): boolean;
  /** The entry itself (not following a link), or null when missing. */
  lstat(path: string): Entry | null;
  /** The folder's entries, or null when it can't be read (missing, or refused by macOS privacy). */
  listDir(path: string): readonly string[] | null;
  /** The real path (links resolved), or null when missing. */
  realpath(path: string): string | null;
  /** Moves `from` to `to` (one rename; throws on failure, EXDEV across volumes included). */
  rename(from: string, to: string): void;
}

export const REAL_FS: DiskFs = {
  isDir: (p) => {
    try {
      return statSync(p).isDirectory();
    } catch {
      return false;
    }
  },
  lstat: (p) => {
    try {
      const s = lstatSync(p);
      return { isDir: s.isDirectory(), isSymlink: s.isSymbolicLink(), size: s.size, mtimeMs: s.mtimeMs };
    } catch {
      return null;
    }
  },
  listDir: (p) => {
    try {
      return readdirSync(p);
    } catch {
      return null;
    }
  },
  realpath: (p) => {
    try {
      return realpathSync(p);
    } catch {
      return null;
    }
  },
  rename: (from, to) => renameSync(from, to),
};

/** One folder's `du -sk` time limit. A folder slower than this reads "not measured", never a guess. */
export const DU_TIMEOUT_MS = 20_000;

/** `du -sk <path>` in MB, or null when it could not be read in time. */
export async function duMb(exec: ExecFn, path: string, timeoutMs = DU_TIMEOUT_MS): Promise<number | null> {
  const du = await exec("/usr/bin/du", ["-sk", path], { timeoutMs });
  const kb = /^\s*(\d+)\s/.exec(du.stdout)?.[1];
  // du exits non-zero when one file inside can't be read, yet prints the total it could: a total is kept. A timeout
  // prints nothing, so it reads null.
  return kb === undefined ? null : Math.round(Number(kb) / 1024);
}

/**
 * Runs `work` over `items` at most `limit` at a time, and stops starting new ones once `deadlineMs` (an epoch ms) has
 * passed: an item not started reads `undefined`. Parallel `du`s on one disk only thrash it, so the limit is small.
 */
export async function bounded<T, R>(items: readonly T[], limit: number, deadlineMs: number, now: () => number, work: (item: T) => Promise<R>): Promise<(R | undefined)[]> {
  const out: (R | undefined)[] = new Array<R | undefined>(items.length).fill(undefined);
  let next = 0;
  const lane = async (): Promise<void> => {
    while (next < items.length && now() < deadlineMs) {
      const i = next++;
      out[i] = await work(items[i] as T);
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, lane));
  return out;
}

/** A tool's path: the first executable `name` in `dirs`, or null. */
export function findTool(name: string, dirs: readonly string[], fs: Pick<DiskFs, "lstat" | "realpath">): string | null {
  for (const dir of dirs) {
    const path = `${dir}/${name}`;
    const real = fs.realpath(path);
    if (real === null) continue;
    const entry = fs.lstat(real);
    if (entry !== null && !entry.isDir) return path;
  }
  return null;
}

/** Where tools are looked for: the service's PATH, then the usual install folders (a launchd service's PATH is short). */
export function toolDirs(home: string, envPath: string | undefined): string[] {
  const fromEnv = (envPath ?? "").split(":").filter((d) => d.startsWith("/"));
  const usual = ["/opt/homebrew/bin", "/usr/local/bin", `${home}/.docker/bin`, "/Applications/Docker.app/Contents/Resources/bin", `${home}/.volta/bin`, `${home}/Library/pnpm`, ...(process.platform === "linux" ? [`${home}/.local/share/pnpm`, `${home}/.local/bin`] : []), "/usr/bin", "/bin"];
  return [...new Set([...fromEnv, ...usual])];
}
