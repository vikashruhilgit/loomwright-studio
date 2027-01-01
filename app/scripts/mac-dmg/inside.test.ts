// @vitest-environment node
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
// @ts-expect-error a plain script
import { buildName, filesIn, privateIn, processorOf } from "./inside.mjs";

const HOME = "/Users/someone";
const find = (path: string, body: string): string[] => privateIn(path, Buffer.from(body), [HOME]);

describe("what of its maker is in a DMG", () => {
  it("finds the maker's folders, and says only which file", () => {
    expect(find("app/main.cjs", `x="${HOME}/work/studio"`)).toEqual(["app/main.cjs names a folder of the Mac it was built on"]);
  });

  it.each([
    ["a Claude key", `sk-ant-api03-${"a".repeat(90)}`],
    ["a GitHub token", `ghp_${"a".repeat(36)}`],
    ["a GitHub token", `github_pat_${"a".repeat(70)}`],
    ["a Slack token", `xoxb-1234567890-${"a".repeat(24)}`],
  ])("finds %s and never repeats it", (what, key) => {
    const found = find("dist/x.js", `const k = "${key}"`);
    expect(found).toEqual([`dist/x.js has what looks like ${what} in it`]);
    expect(found.join()).not.toContain(key);
  });

  // The names are written out in `inside.mjs`, which runs without the kernel. A file the kernel renames fails here.
  it.each([
    ["store/store.ts", "DB_FILENAME"],
    ["store/lock.ts", "LOCK_DB_FILENAME"],
    ["store/lock.ts", "LOCK_PID_FILENAME"],
    ["kernel.ts", "API_INFO_FILENAME"],
    ["service/build-config.ts", "BUILD_CONFIG_FILENAME"],
  ])("finds the kernel's own file by the name in %s, %s", (source, constant) => {
    const text = readFileSync(join(import.meta.dirname, "../../../kernel/src", source), "utf8");
    const name = new RegExp(`export const ${constant} = "([^"]+)"`).exec(text)?.[1] ?? "";
    expect(find(`somewhere/${name}`, "")).toEqual([`somewhere/${name} doesn't belong in a build`]);
  });

  it("finds a key wherever it is in a big file, also where two pieces meet", () => {
    const piece = 8 * 1024 * 1024;
    for (const at of [10, piece - 20, piece * 2 - 1, piece * 2 + 100]) {
      const bytes = Buffer.alloc(piece * 2 + 4096, " ");
      bytes.write(`ghp_${"a".repeat(36)}`, at);
      expect(privateIn("claude", bytes, [HOME])).toEqual(["claude has what looks like a GitHub token in it"]);
    }
  });

  it("code that only knows how a key begins is fine", () => {
    expect(find("dist/x.js", "/^sk-ant-/ ghp_ github_pat_ xoxb- sk-ant-api03-example")).toEqual([]);
  });

  it.each(["studio.db", "a/studio.db-wal", "dist/build-config.json", "kernel/.npmrc", "b/.env.local", "api.json"])("%s is never in one", (path) => {
    expect(find(path, "")).toHaveLength(1);
  });

  it.each(["dist/api.js", "node_modules/x/environment.json", "node_modules/x/.envelope"])("%s is fine", (path) => {
    expect(find(path, "")).toEqual([]);
  });
});

describe("a program's processor", () => {
  const head = (...words: number[]): Buffer => {
    const bytes = Buffer.alloc(words.length * 4);
    words.forEach((word, i) => bytes.writeUInt32LE(word, i * 4));
    return bytes;
  };
  it("tells Apple's chips from the others, and leaves other files alone", () => {
    expect(processorOf(head(0xfeedfacf, 0x0100000c))).toBe("arm64");
    expect(processorOf(head(0xfeedfacf, 0x01000007))).toBe("other");
    expect(processorOf(Buffer.from([0xca, 0xfe, 0xba, 0xbe, 0, 0, 0, 2]))).toBe("other");
    expect(processorOf(Buffer.from([0xca, 0xfe, 0xba, 0xbe, 0, 0, 0, 52]))).toBeUndefined();
    expect(processorOf(Buffer.from("#!/bin/sh\n"))).toBeUndefined();
    expect(processorOf(Buffer.alloc(0))).toBeUndefined();
  });
});

describe("a build's name", () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "dmg-"));
    mkdirSync(join(dir, "dist"));
    writeFileSync(join(dir, "dist", "daemon.js"), "one", { mode: 0o644 });
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it("is the same for the same files, and another one for any change", () => {
    const first = buildName(dir);
    expect(first).toMatch(/^[0-9a-f]{64}$/);
    writeFileSync(join(dir, "dist", "daemon.js"), "one");
    expect(buildName(dir)).toBe(first);
    writeFileSync(join(dir, "dist", "other.js"), "");
    expect(buildName(dir)).not.toBe(first);
    expect(filesIn(dir)).toEqual(["dist/daemon.js", "dist/other.js"]);
  });

  // The disk has a link to the Mac's own Applications folder, and nothing in there is the DMG's. A PC needs a right for links.
  it.skipIf(process.platform === "win32")("never goes into a link: it is one entry, and its target is part of the name", () => {
    const outside = mkdtempSync(join(tmpdir(), "outside-"));
    writeFileSync(join(outside, "someone's.txt"), "one");
    mkdirSync(join(dir, "Versions", "A"), { recursive: true });
    writeFileSync(join(dir, "Versions", "A", "lib"), "");
    symlinkSync(outside, join(dir, "Applications"));
    symlinkSync("A", join(dir, "Versions", "Current"));
    symlinkSync("nowhere", join(dir, "broken"));
    expect(filesIn(dir)).toEqual(["Applications", "Versions/A/lib", "Versions/Current", "broken", "dist/daemon.js"]);
    const name = buildName(dir);
    writeFileSync(join(outside, "someone's.txt"), "two");
    expect(buildName(dir)).toBe(name);
    unlinkSync(join(dir, "Versions", "Current"));
    symlinkSync("B", join(dir, "Versions", "Current"));
    expect(buildName(dir)).not.toBe(name);
    rmSync(outside, { recursive: true });
  });
});
