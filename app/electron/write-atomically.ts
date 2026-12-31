// Apart from everything that needs Electron: the e2e tests read the kernel's place in plain Node, where it isn't there.
import { open, rename, rm, writeFile } from "node:fs/promises";
import { setTimeout as sleep } from "node:timers/promises";

/** How Windows refuses to replace a file while another program has it open. */
const IN_USE = new Set(["EPERM", "EACCES", "EBUSY"]);
/** A program that reads such a small file is done in milliseconds. A virus scanner can take a second or two. */
export const IN_USE_MS = 10_000;

export interface ReplaceDeps {
  readonly windows: boolean;
  readonly move: (from: string, to: string) => Promise<void>;
  readonly wait: (ms: number) => Promise<unknown>;
}

const real: ReplaceDeps = { windows: process.platform === "win32", move: rename, wait: sleep };

/**
 * Puts `from` in the place of `to`. On the Mac that works while others read `to`. Windows can refuse it for that moment,
 * and `door.json` is read by the app just when a new keeper writes it, so there it is tried again for a while.
 */
export async function replaceFile(from: string, to: string, { windows, move, wait }: ReplaceDeps = real): Promise<void> {
  for (let waited = 0, ms = 10; ; waited += ms, ms = Math.min(ms * 2, 250)) {
    try {
      return await move(from, to);
    } catch (err) {
      if (!windows || !IN_USE.has((err as { code?: string }).code ?? "") || waited >= IN_USE_MS) throw err;
    }
    await wait(ms);
  }
}

/**
 * Writes `text` to `path` atomically: a temp file in the same directory, then a rename. With `flush` it is on the disk
 * when this ends, for what must outlast a power cut.
 */
export async function writeAtomically(path: string, text: string, { flush = false } = {}): Promise<void> {
  const temp = `${path}.${process.pid}.tmp`;
  try {
    await writeFile(temp, text, { mode: 0o600, flush });
    await replaceFile(temp, path);
  } catch (err) {
    await rm(temp, { force: true }).catch(() => undefined);
    throw err;
  }
  if (!flush) return;
  // The new name too. The file is there either way, so a refusal here is no failed write.
  const file = await open(path, "r+").catch(() => undefined);
  await file?.sync().catch(() => undefined);
  await file?.close().catch(() => undefined);
}
