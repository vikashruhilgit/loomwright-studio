import { closeSync, constants, fstatSync, openSync, readFileSync } from "node:fs";

function open(path: string, flags: number): number {
  const fd = openSync(path, constants.O_RDONLY | constants.O_NONBLOCK | flags);
  const st = fstatSync(fd);
  if (st.isFile()) return fd;
  closeSync(fd);
  // For a folder, what reading one says.
  throw Object.assign(new Error(`${path} isn't a plain file`), st.isDirectory() ? { code: "EISDIR" } : {});
}

function textOf(path: string, fd: number, max: number): string {
  try {
    if (fstatSync(fd).size > max) throw new Error(`${path} is too large`);
    return readFileSync(fd, "utf8");
  } finally {
    closeSync(fd);
  }
}

/**
 * A small text file that decides what a box holds, in a place that a session writes in. A link isn't followed and a pipe
 * isn't waited for: the kernel would stand still in that one. Throws for anything that isn't a plain file of at most `max`
 * bytes.
 */
export const readPlain = (path: string, max = 1024 * 1024): string => textOf(path, open(path, constants.O_NOFOLLOW), max);

/** Opens a file that a run can put anything in place of, to read. A link is followed, a pipe isn't waited for: only a plain file is opened. */
export const openRunFile = (path: string): number => open(path, 0);

/** The text of such a file. */
export const readRunText = (path: string): string => textOf(path, openRunFile(path), 64 * 1024 * 1024);
