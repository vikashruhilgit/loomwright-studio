// Apart from everything that needs Electron: the e2e tests read the kernel's place in plain Node, where it isn't there.
import { open, rename, rm, writeFile } from "node:fs/promises";

/**
 * Writes `text` to `path` atomically: a temp file in the same directory, then a rename. With `flush` it is on the disk
 * when this ends, for what must outlast a power cut.
 */
export async function writeAtomically(path: string, text: string, { flush = false } = {}): Promise<void> {
  const temp = `${path}.${process.pid}.tmp`;
  try {
    await writeFile(temp, text, { mode: 0o600, flush });
    await rename(temp, path);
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
