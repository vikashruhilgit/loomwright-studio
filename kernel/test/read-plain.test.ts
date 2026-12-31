// D321: what the kernel reads where a session or a run writes. A named pipe there would stop the whole kernel.
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, expect, it } from "vitest";
import { openRunFile, readPlain, readRunText } from "../src/fence/read-plain.js";

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "read-plain-"));
  writeFileSync(join(dir, "file"), "text");
  symlinkSync(join(dir, "file"), join(dir, "link"));
  execFileSync("mkfifo", [join(dir, "pipe")]);
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

it("reads a plain file, and never waits for a pipe", () => {
  for (const read of [readPlain, readRunText]) {
    expect(read(join(dir, "file"))).toBe("text");
    expect(() => read(join(dir, "pipe"))).toThrow(/plain file/);
    expect(() => read(join(dir, "none"))).toThrow(/ENOENT/);
  }
  expect(() => openRunFile(join(dir, "pipe"))).toThrow(/plain file/);
});

it("follows a link only for a run's file", () => {
  expect(readRunText(join(dir, "link"))).toBe("text");
  expect(() => readPlain(join(dir, "link"))).toThrow(/ELOOP/);
  expect(() => readPlain(join(dir, "file"), 3)).toThrow(/too large/);
});

it("is how everything about runs is read", () => {
  // Neither is a file that a run writes: an installed plugin's, and a crew member's settings.
  const others = ["loomwright/pin-adoption.ts", "automate/machine-watch.ts"];
  const src = fileURLToPath(new URL("../src/", import.meta.url));
  const plain = ["loomwright", "automate"]
    .flatMap((d) => readdirSync(join(src, d), { recursive: true, encoding: "utf8" }).map((f) => join(d, f)))
    .concat(["sessions/run-steps.ts", "sessions/relay-carded.ts", "sessions/lane-answer-relay.ts", "gui/paused-runs.ts"])
    .filter((f) => f.endsWith(".ts") && /(?<![\w.])(readFileSync|openSync)\([^)]*(, "(utf8|r)"|\)\))/.test(readFileSync(join(src, f), "utf8")));
  expect(plain.filter((f) => !others.includes(f))).toEqual([]);
});
