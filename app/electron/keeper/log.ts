// The kernel's log on Windows, where "Kernel log" looks for it. Past `MAX_LOG_BYTES` the file is kept as `….1`, in place
// of the one before, and a new one begins, as the kernel does for itself on the Mac (`kernel/src/service/log-bound.ts`).
import { appendFileSync, mkdirSync, renameSync, statSync } from "node:fs";
import { dirname } from "node:path";

export const MAX_LOG_BYTES = 5 * 1024 * 1024;

/** Answers a writer. Never throws: a full disk must not end the kernel. */
export function openLog(path: string, maxBytes = MAX_LOG_BYTES): (text: string | Buffer) => void {
  let size: number | undefined;
  return (text) => {
    try {
      if (size === undefined) {
        mkdirSync(dirname(path), { recursive: true });
        size = statSync(path, { throwIfNoEntry: false })?.size ?? 0;
      }
      if (size > maxBytes) {
        // Read again after a failure: another program may hold the file open.
        size = undefined;
        renameSync(path, `${path}.1`);
        size = 0;
      }
      appendFileSync(path, text, { mode: 0o600 });
      size += Buffer.byteLength(text);
    } catch {
      // Nowhere is left to say so.
    }
  };
}
