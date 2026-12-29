// The rules of the Linux box, as text: what each line does on a real Linux is tried in CI (`windows/linux/box.mjs`).
import { execFileSync } from "node:child_process";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { linuxBox } from "../src/fence/linux.js";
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
    for (const f of ["hooks", "modules", "config", "config.worktree", "info/attributes", "objects/info/alternates", "objects/info/http-alternates", "commondir", "worktrees"]) {
      expect([f, last(args, git(f))?.how]).toEqual([f, "read"]);
      expect(last(args, git(f))?.at).toBeGreaterThan(from);
    }
    for (const f of ["", "info", "objects", "objects/info"]) expect([f, last(args, git(f))?.how]).toEqual([f, "write"]);
    // The files made for it change nothing for git.
    expect(execFileSync("git", ["-C", p("home/work"), "fsck"], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] })).toBe("");
    expect(execFileSync("git", ["-C", p("home/wt"), "status", "--porcelain"], { encoding: "utf8" })).toBe("");
    // In the worktree, its pointer too.
    const there = linuxBox({ ...scope, cwd: p("home/wt") });
    expect(last(there, p("home/wt/.git"))?.how).toBe("read");
    expect(last(there, git("worktrees/wt"))?.how).toBe("write");
    expect(last(there, git("worktrees/wt"))?.at).toBeGreaterThan(last(there, git("worktrees"))?.at ?? 0);
    for (const f of ["config.worktree", "commondir", "gitdir"]) expect(last(there, git(`worktrees/wt/${f}`))?.how).toBe("read");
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

  it("closes the other worktrees whole, and says in each place where the shared part is", () => {
    const g = (dir: string, ...a: string[]): string => execFileSync("git", ["-C", p(dir), "-c", "user.name=a", "-c", "user.email=a@b", ...a], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
    g("home/work", "commit", "-q", "--allow-empty", "-m", "one");
    g("home/work", "worktree", "add", "-q", p("home/wt"));
    const own = (f: string): string => p("home/work/.git/worktrees/wt", f);
    writeFileSync(own("commondir"), `${p("elsewhere")}\n`);
    writeFileSync(p("home/work/.git/commondir"), `${p("elsewhere")}\n`);
    linuxBox({ ...scope, cwd: p("home/wt") });
    expect([own("commondir"), p("home/work/.git/commondir")].map((f) => readFileSync(f, "utf8"))).toEqual(["../..\n", ".\n"]);
    // Git takes both as it did before.
    for (const dir of ["home/work", "home/wt"]) {
      g(dir, "commit", "-q", "--allow-empty", "-m", "two");
      g(dir, "branch", "-q", `b-${dir.slice(5)}`);
      expect(g(dir, "status", "--porcelain")).toBe("");
    }
    g("home/work", "worktree", "add", "-q", p("home/more"));
    expect(g("home/more", "fsck") + g("home/work", "gc", "-q")).toBe("");
    expect(g("home/work", "worktree", "list").trim().split("\n")).toHaveLength(3);
  });
});
