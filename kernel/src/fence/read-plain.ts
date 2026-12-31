import { closeSync, constants, fstatSync, openSync, readFileSync } from "node:fs";

const MAX = 64 * 1024 * 1024;

/**
 * A small text file in a place that a session writes in. A link isn't followed and a pipe isn't waited for: the kernel
 * would stand still in that one. Throws for anything that isn't a plain file of at most `max` bytes.
 */
export function readPlain(path: string, max = MAX): string {
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const st = fstatSync(fd);
    if (!st.isFile() || st.size > max) throw new Error(`${path} isn't a small plain file`);
    return readFileSync(fd, "utf8");
  } finally {
    closeSync(fd);
  }
}
