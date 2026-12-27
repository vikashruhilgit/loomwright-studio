// The kernel's log is bounded in place while the kernel holds it open, and nothing newer than the last cut is lost.
import { closeSync, existsSync, mkdtempSync, openSync, readFileSync, rmSync, writeSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { boundLog } from "../src/service/log-bound.js";

let dir: string;
let path: string;
let fd: number;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "log-bound-"));
  path = join(dir, "kernel.err.log");
  fd = openSync(path, "a");
});
afterEach(() => {
  closeSync(fd);
  rmSync(dir, { recursive: true, force: true });
});

it("keeps a full log aside whole and goes on in the same open file, from its start", () => {
  writeSync(fd, "a real error\n");
  expect(boundLog(path, fd, 100)).toBe(false);
  writeSync(fd, `${"x".repeat(100)}\n`);
  expect(boundLog(path, fd, 100)).toBe(true);
  writeSync(fd, "the next line\n");
  expect(readFileSync(path, "utf8")).toBe("the next line\n");
  expect(readFileSync(`${path}.1`, "utf8")).toBe(`a real error\n${"x".repeat(100)}\n`);
});

it("never touches a file that is not the one this process writes to, or one it can't keep aside", () => {
  writeSync(fd, "y".repeat(200));
  const other = openSync(join(dir, "other"), "a");
  expect(boundLog(path, other, 100)).toBe(false);
  closeSync(other);
  expect(boundLog(join(dir, "missing"), fd, 100)).toBe(false);
  expect(readFileSync(path, "utf8")).toHaveLength(200);
  expect(existsSync(`${path}.1`)).toBe(false);
});
