// The rules of the Linux box, as text: what each line does on a real Linux is tried in CI (`windows/linux/box.mjs`).
import { execFileSync } from "node:child_process";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { linuxBox, linuxFence } from "../src/fence/linux.js";
import type { FenceScope } from "../src/fence/types.js";

let root: string;
let scope: FenceScope;
const p = (...s: string[]): string => join(root, ...s);

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "fence-linux-")));
  for (const d of ["home/work", "data/state/7", "data/tmp/7", "data/gh/7", "data/memory/ada"]) mkdirSync(p(d), { recursive: true });
  execFileSync("git", ["init", "-q", p("home/work")]);
  scope = { tag: "t", conversation: "c-1", cwd: p("home/work"), homeDir: p("home"), dataDir: p("data"), tmpDir: p("data/tmp/7"), apiPort: 1, readOnly: [p("data/gh/7")], readWrite: [p("data/state/7")] };
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

/** What the last line about `path` itself says, and where it stands. */
function last(args: readonly string[], path: string): { readonly how: string; readonly at: number } | undefined {
  for (let i = args.length - 1; i > 1; i--) {
    if (args[i] !== path) continue;
    if (args[i - 1] === "--tmpfs") return { how: "empty", at: i };
    if (args[i - 2] === "--bind" || args[i - 2] === "--ro-bind") return { how: args[i - 2] === "--bind" ? "write" : "read", at: i };
  }
  return undefined;
}

describe("linuxBox", () => {
  it("empties the home and Studio's folder first, then gives back only this session's own", () => {
    const args = linuxBox(scope);
    const how = (d: string): string | undefined => last(args, p(d))?.how;
    expect([how("home"), how("data")]).toEqual(["empty", "empty"]);
    expect([how("home/work"), how("data/state/7"), how("data/tmp/7"), how("data/gh/7")]).toEqual(["write", "write", "write", "read"]);
    const emptied = Math.max(last(args, p("home"))?.at ?? 0, last(args, p("data"))?.at ?? 0);
    for (const d of ["home/work", "data/state/7", "data/tmp/7", "data/gh/7"]) expect(last(args, p(d))?.at).toBeGreaterThan(emptied);
    expect(args.slice(-2)).toEqual(["--chdir", p("home/work")]);
  });

  it("closes what git would run or obey later, after the folder it is in", () => {
    execFileSync("git", ["-C", p("home/work"), "-c", "user.name=a", "-c", "user.email=a@b", "commit", "-q", "--allow-empty", "-m", "one"]);
    execFileSync("git", ["-C", p("home/work"), "worktree", "add", "-q", p("home/wt")]);
    const args = linuxBox(scope);
    const git = (f: string): string => p("home/work/.git", f);
    const from = last(args, p("home/work"))?.at ?? 0;
    for (const f of ["hooks", "modules", "config", "config.worktree", "info/attributes", "objects/info/alternates", "objects/info/http-alternates", "worktrees/wt/config.worktree", "worktrees/wt/commondir", "worktrees/wt/gitdir"]) {
      expect([f, last(args, git(f))?.how]).toEqual([f, "read"]);
      expect(last(args, git(f))?.at).toBeGreaterThan(from);
    }
    for (const f of ["", "info", "objects", "objects/info", "worktrees", "worktrees/wt"]) expect([f, last(args, git(f))?.how]).toEqual([f, "write"]);
    // The files made for it change nothing for git.
    expect(execFileSync("git", ["-C", p("home/work"), "fsck"], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] })).toBe("");
    expect(execFileSync("git", ["-C", p("home/wt"), "status", "--porcelain"], { encoding: "utf8" })).toBe("");
    // In the worktree, its pointer too.
    expect(last(linuxBox({ ...scope, cwd: p("home/wt") }), p("home/wt/.git"))?.how).toBe("read");
  });

  it("refuses a link where it would close a file, and never makes one's target", () => {
    rmSync(p("home/work/.git/hooks"), { recursive: true });
    symlinkSync(p("elsewhere"), p("home/work/.git/hooks"));
    expect(() => linuxBox(scope)).toThrow(/hooks isn't an ordinary folder/);
    expect(existsSync(p("elsewhere"))).toBe(false);
  });

  it("gives a folder that holds a home, or Studio's own, never for writing", () => {
    for (const cwd of [root, p("home"), p("data")]) expect(last(linuxBox({ ...scope, cwd }), cwd)?.how).not.toBe("write");
    // A crew member's memory is inside Studio's folder and is its place to work.
    expect(last(linuxBox({ ...scope, cwd: p("data/memory/ada") }), p("data/memory/ada"))?.how).toBe("write");
  });

  it("keeps each conversation's records apart, whatever its name", () => {
    const args = linuxBox({ ...scope, conversation: "../../x" });
    const at = args.indexOf(p("home/.claude/projects"));
    expect(args[at - 1]).toBe(p("home/.claude/boxed/x"));
    expect(lstatSync(p("home/.claude/boxed/x")).mode & 0o777).toBe(0o700);
  });

  it("puts right what a worktree that the session added says, and leaves the others alone", () => {
    const g = (...a: string[]): string => execFileSync("git", ["-C", p("home/work"), "-c", "user.name=a", "-c", "user.email=a@b", ...a], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
    g("commit", "-q", "--allow-empty", "-m", "one");
    g("worktree", "add", "-q", p("home/old"));
    const own = (n: string, f: string): string => p("home/work/.git/worktrees", n, f);
    writeFileSync(own("old", "config.worktree"), "[a]\n\tb = c\n");
    const fence = linuxFence();
    fence.wrap({ command: "x", args: [] }, scope);
    g("worktree", "add", "-q", p("home/good"));
    g("worktree", "add", "-q", p("home/bad"));
    writeFileSync(own("good", "config.worktree"), "[a]\n\tb = c\n");
    writeFileSync(own("bad", "commondir"), `${p("elsewhere")}\n`);
    fence.after?.(scope);
    expect(["old", "good"].map((n) => existsSync(own(n, "config.worktree")))).toEqual([true, false]);
    expect(["old", "good", "bad"].map((n) => existsSync(own(n, "commondir")))).toEqual([true, true, false]);
    expect(execFileSync("git", ["-C", p("home/good"), "status", "--porcelain"], { encoding: "utf8" })).toBe("");
  });

  it("removes what would send a later git to other settings", () => {
    writeFileSync(p("home/work/.git/commondir"), "/elsewhere\n");
    linuxFence().after?.(scope);
    expect(existsSync(p("home/work/.git/commondir"))).toBe(false);
  });
});
