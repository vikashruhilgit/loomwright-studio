// A bounded UTF-8 file read for the adapter's two inputs (`capabilities.json`
// and `installed_plugins.json`): never more than `maxBytes + 1` bytes are read,
// so an oversized file is refused without loading it. Imports only `node:*`
// (the `studio` CLI loads this module, so never the Agent SDK).
import { openRunFile } from "../fence/read-plain.js";
import { closeSync, fstatSync, readSync } from "node:fs";

/** What a bounded read found. `missing`: the file (or a parent directory) does not exist. */
export type BoundedRead =
  | { readonly kind: "ok"; readonly text: string }
  | { readonly kind: "missing" }
  | { readonly kind: "too_large" }
  | { readonly kind: "error"; readonly detail: string };

function errorCode(err: unknown): string {
  const code = (err as { code?: unknown } | null)?.code;
  return typeof code === "string" ? code : err instanceof Error ? err.message : String(err);
}

/** Read `path` as UTF-8, refusing a file over `maxBytes`. Never throws. `sizeOf` is the tests' (a file that grows while it is read). */
export function readBounded(path: string, maxBytes: number, sizeOf: (fd: number) => number = (fd) => fstatSync(fd).size): BoundedRead {
  let fd: number;
  try {
    fd = openRunFile(path);
  } catch (err) {
    const code = errorCode(err);
    return code === "ENOENT" || code === "ENOTDIR" ? { kind: "missing" } : { kind: "error", detail: code };
  }
  try {
    // As big as the file, never as big as the limit: a buffer of the limit (2 MiB, for a file of a few KiB read every
    // second) made V8 mark the kernel's whole heap once a second. A file that grew since is read on into a bigger one.
    const size = sizeOf(fd);
    if (size > maxBytes) return { kind: "too_large" };
    let buffer = Buffer.alloc(size + 1);
    let total = 0;
    for (;;) {
      if (total === buffer.length) buffer = Buffer.concat([buffer], Math.min(Math.max(total * 2, 4096), maxBytes + 1));
      const n = readSync(fd, buffer, total, buffer.length - total, null);
      if (n === 0) break;
      total += n;
      if (total > maxBytes) return { kind: "too_large" };
    }
    return { kind: "ok", text: buffer.subarray(0, total).toString("utf8") };
  } catch (err) {
    return { kind: "error", detail: errorCode(err) };
  } finally {
    try {
      closeSync(fd);
    } catch {
      // Nothing to do: the read already has its answer.
    }
  }
}
