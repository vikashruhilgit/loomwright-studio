// Keeps the kernel's own log bounded under launchd. launchd opens `kernel.err.log` once per start and appends to it, and
// nothing else ever cuts it (it reached 84 MB). Past `MAX_LOG_BYTES` the whole file is kept as `kernel.err.log.1`, in
// place of the one before, and the log starts again empty: the newest lines are always in one of the two.
//
// The file is emptied in place, never renamed: the running kernel holds it open, and launchd opened it for appending, so
// the next line lands at its new start. Only a file that is this process's own stderr is touched.
import { constants, copyFileSync, fstatSync, statSync, truncateSync } from "node:fs";
import { join } from "node:path";
import { STDERR_LOG_FILENAME } from "./launchd.js";

export const MAX_LOG_BYTES = 5 * 1024 * 1024;
/** How often a running kernel looks at its log's size. */
export const LOG_BOUND_EVERY_MS = 10 * 60_000;

/** Bound `path` when it is the file open as `fd` and over `maxBytes`. Answers whether it was cut. Never throws. */
export function boundLog(path: string, fd = 2, maxBytes = MAX_LOG_BYTES): boolean {
  try {
    const st = statSync(path);
    const open = fstatSync(fd);
    if (st.ino !== open.ino || st.dev !== open.dev || !st.isFile() || st.size <= maxBytes) return false;
    // A clone where the disk can make one, so keeping it costs no copy. Truncated only once it is kept.
    copyFileSync(path, `${path}.1`, constants.COPYFILE_FICLONE);
    truncateSync(path, 0);
    return true;
  } catch {
    return false;
  }
}

/** Bound the kernel's log now and every `LOG_BOUND_EVERY_MS`; never keeps the process alive. */
export function keepLogBounded(dataDir: string): void {
  const path = join(dataDir, "logs", STDERR_LOG_FILENAME);
  boundLog(path);
  setInterval(() => boundLog(path), LOG_BOUND_EVERY_MS).unref();
}
