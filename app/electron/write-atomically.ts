// Apart from everything that needs Electron: the e2e tests read the kernel's place in plain Node, where it isn't there.
import { rename, rm, writeFile } from "node:fs/promises";

/** Writes `text` to `path` atomically: a temp file in the same directory, then a rename. */
export async function writeAtomically(path: string, text: string): Promise<void> {
  const temp = `${path}.${process.pid}.tmp`;
  try {
    await writeFile(temp, text, { mode: 0o600 });
    await rename(temp, path);
  } catch (err) {
    await rm(temp, { force: true }).catch(() => undefined);
    throw err;
  }
}
