// The fence in Studio's Linux (D238): a closed box (bubblewrap) around the session's whole process tree. The sessions'
// own user, without the kernel's folder, is there with or without it (`sessions/work-user.ts`). The box keeps one
// session from another, closes what git would run or obey later, and ends everything in it when it is stopped.
//
// Everything is there to read except the homes, which hold only what is this session's. Writing is closed except there.
import { spawnSync } from "node:child_process";
import { closeSync, lstatSync, mkdirSync, mkdtempSync, openSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join } from "node:path";
import { isInsideResolved, resolvedPath } from "../protected-paths.js";
import { asWork, workHome } from "../sessions/work-user.js";
import { gitDirsOf } from "./git-dirs.js";
import type { GitDirs } from "./git-dirs.js";
import { mayWriteIn } from "./may-write.js";
import type { Fence, FenceCheck, FenceScope, FencedCommand } from "./types.js";

const BOX = "/usr/bin/bwrap";
const CHECK_TIMEOUT_MS = 10_000;

/** What is at `path` itself: a link is a link, whatever it leads to. */
function kindOf(path: string): "file" | "folder" | "link" | undefined {
  try {
    const st = lstatSync(path);
    return st.isSymbolicLink() ? "link" : st.isDirectory() ? "folder" : "file";
  } catch {
    return undefined;
  }
}

/** Makes `path` when it is missing: a box can only close what is there. A link in its place is refused, never followed. */
function ensure(path: string, want: "file" | "folder"): string {
  const is = kindOf(path);
  if (is === undefined) {
    if (want === "folder") mkdirSync(path);
    else closeSync(openSync(path, "wx", 0o644));
  } else if (is !== want) throw new Error(`${path} isn't an ordinary ${want}`);
  return path;
}

/** A file with exactly `says` in it. Git writes nothing else there, so anything else is put right. */
function saying(path: string, says: string): string {
  if (readFileSync(ensure(path, "file"), "utf8").trim() !== says) writeFileSync(path, `${says}\n`);
  return path;
}

/**
 * The lines for a project's git folder: what git would run or obey later, outside the box, is closed for writing, and
 * the folders that hold it can't be swapped for others. All worktrees' own folders are closed too, but this session's:
 * so it can't add or remove one.
 */
function gitLines(git: GitDirs): string[] {
  const at = (...p: string[]): string => join(git.common, ...p);
  const held = [ensure(at("info"), "folder"), ensure(at("objects"), "folder"), ensure(at("objects", "info"), "folder")];
  const closed = [
    ...["hooks", "modules", "worktrees"].map((d) => ensure(at(d), "folder")),
    // Empty, each of these says nothing.
    ...["config", "config.worktree", join("info", "attributes"), join("objects", "info", "alternates"), join("objects", "info", "http-alternates")].map((f) => ensure(at(f), "file")),
    // Where the shared part is: here. Git leaves it out of a main folder and takes this as the same.
    saying(at("commondir"), "."),
  ];
  const lines = [git.common, ...held].flatMap(write).concat(closed.flatMap(read));
  if (git.own !== undefined) {
    const mine = (f: string): string => join(git.own as string, f);
    lines.push(...write(git.own), ...[ensure(mine("config.worktree"), "file"), saying(mine("commondir"), "../.."), mine("gitdir"), join(git.top, ".git")].flatMap(read));
  }
  return lines;
}

const write = (p: string): string[] => ["--bind", p, p];
const read = (p: string): string[] => ["--ro-bind", p, p];

/** The folder where Claude keeps one conversation. Each has its own, so no session reads another's. */
const recordsOf = (home: string, conversation: string): string => join(home, ".claude", "boxed", basename(conversation));

/** The box for one session. A later line wins over an earlier one. */
export function linuxBox(scope: FenceScope): string[] {
  const [cwd, home, data, tmp] = [scope.cwd, scope.homeDir, scope.dataDir, scope.tmpDir].map(resolvedPath) as [string, string, string, string];
  const git = gitDirsOf(cwd);
  const work = [...new Set([cwd, ...(git === undefined ? [] : [git.top, git.common])])].filter((d) => mayWriteIn(d, home, data));
  const args = ["--unshare-user", "--disable-userns", "--unshare-pid", "--unshare-ipc", ...read("/"), "--dev", "/dev", "--proc", "/proc", "--tmpfs", "/tmp", "--tmpfs", home, "--tmpfs", data];
  for (const p of [".gitconfig", join(".config", "git"), join(".claude", "plugins")].map((n) => join(home, n))) args.push("--ro-bind-try", p, p);
  if (scope.conversation !== undefined) {
    const records = recordsOf(home, scope.conversation);
    mkdirSync(records, { recursive: true, mode: 0o700 });
    args.push("--bind", records, join(home, ".claude", "projects"));
  }
  // The outer folder first: a later one inside it would otherwise be covered.
  for (const d of work.sort((a, b) => a.length - b.length)) args.push(...write(d));
  // A folder it may see but not write in, such as one that holds a home: only what the lines above left of it.
  for (const d of scope.readOnly) args.push(...read(resolvedPath(d)));
  for (const d of [...scope.readWrite.map(resolvedPath), tmp]) args.push(...write(d));
  if (git !== undefined && work.some((d) => isInsideResolved(git.common, d))) args.push(...gitLines(git));
  return [...args, "--chdir", cwd];
}

function wrap(command: { readonly command: string; readonly args: readonly string[] }, scope: FenceScope): FencedCommand {
  return { command: BOX, args: [...linuxBox(scope), "--", command.command, ...command.args] };
}

/** Try it with made-up secrets: each must be readable without the box, or the try proves nothing, and closed inside it. */
function tryOut(): FenceCheck {
  let dir: string | undefined;
  let own: string | undefined;
  try {
    own = mkdtempSync(join(homedir(), ".studio-check-"));
    writeFileSync(join(own, "secret"), "made-up", { mode: 0o644 });
    dir = mkdtempSync(join(workHome(), ".studio-check-"));
    for (const d of ["home", "home/work", "home/other", "data", "tmp"]) mkdirSync(join(dir, d));
    for (const f of ["home/other/secret", "data/secret"]) writeFileSync(join(dir, f), "made-up");
    const scope: FenceScope = { tag: "studio-check", cwd: join(dir, "home/work"), homeDir: join(dir, "home"), dataDir: join(dir, "data"), tmpDir: join(dir, "tmp"), apiPort: undefined, readOnly: [], readWrite: [] };
    const run = (c: FencedCommand): string => {
      const w = asWork(c.command, c.args, false);
      const r = spawnSync(w.command, w.args, { cwd: scope.cwd, encoding: "utf8", timeout: CHECK_TIMEOUT_MS, stdio: ["ignore", "pipe", "ignore"], env: { PATH: "/usr/bin:/bin" } });
      return r.status === 0 ? r.stdout.trim() : "";
    };
    const sh = (script: string): FencedCommand => ({ command: "/bin/sh", args: ["-c", script] });
    const boxed = (script: string): string => run(wrap(sh(script), scope));
    if (run(sh("id -un")) !== "studio-work") return { ok: false, reason: "Linux did not start a command as the sessions' own user" };
    if (run(sh(`cat "${join(own, "secret")}"`)) !== "") return { ok: false, reason: "Studio's own folder could be read" };
    if (boxed("echo runs") !== "runs") return { ok: false, reason: "Linux did not start a command inside it" };
    for (const f of ["home/other/secret", "data/secret"]) {
      const read = `cat "${join(dir, f)}"`;
      if (run(sh(read)) !== "made-up") return { ok: false, reason: "a made-up secret could not be set up" };
      if (boxed(`${read}; true`) !== "") return { ok: false, reason: "it did not hold: a made-up secret could be read" };
    }
    const programs = "readlink /proc/self/ns/pid";
    const [outside, inside] = [run(sh(programs)), boxed(programs)];
    if (outside === "" || inside === "" || outside === inside) return { ok: false, reason: "it did not hold: other programs could be seen" };
    return { ok: true };
  } catch (err) {
    return { ok: false, reason: err instanceof Error ? err.message : String(err) };
  } finally {
    for (const d of [dir, own]) if (d !== undefined) rmSync(d, { recursive: true, force: true });
  }
}

export function linuxFence(): Fence {
  // Once per kernel start: it can't change while the kernel runs, and a failure is tried again.
  let good: FenceCheck | undefined;
  return {
    alone: true,
    check: () => {
      if (good !== undefined) return good;
      const result = tryOut();
      if (result.ok) good = result;
      return result;
    },
    wrap,
    // Linux tells nobody what it refused: a session is told "no such file", and that is all.
    listen: () => ({ stop: async () => [] }),
  };
}
