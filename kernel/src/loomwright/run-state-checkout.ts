// The git lookup behind a Loomwright run session's checkout (phase 8 item 22g, review iteration 4).
//
// A run session may run `git checkout <ref>` / `git switch <ref>` (its run policy grants both), and git
// overwrites an ignored file when the checkout target tracks its path. So the session gate asks git, before it
// admits such a checkout, whether the target would change or add a file under `.supervisor/automate/`, where
// Loomwright's driver keeps the run state it trusts (`checkoutTargets`, `sessions/policy.ts`). This is the one
// place the kernel runs git for that, and it runs nothing but `git` with fixed argument shapes; it lives outside
// `src/sessions/`, whose only process spawner is `spawner.ts`. It also answers whether git ignores a path in a
// checkout (`gitIgnores`, 23t: the kernel writes Loomwright's config there only when no worker could commit it).
// And it is the I/O half of a run session's checkout confinement (phase 8 item 25c, `checkoutConfinement`): the
// session's worktree roots, each confined operand resolved on disk, and whether a merge names a local branch. The
// shape half is pure (`sessions/run-confinement.ts`). And it reads a run's declared checks from the base branch's
// committed files (phase 8 item 25d, `committedReads`): the parsing half is `automate/declared-checks.ts`.

import { readRunText } from "../fence/read-plain.js";
import { execFileSync } from "node:child_process";
import { lstatSync, readlinkSync } from "node:fs";
import { dirname, join } from "node:path";
import { isInsideResolved, resolvedPath } from "../protected-paths.js";
import type { RunGateView } from "../sessions/policy.js";
import { confinementVerdict } from "../sessions/run-confinement.js";
import type { ConfinementRefusal, ResolvedOperand } from "../sessions/run-confinement.js";
import { execWorkSync, seenAt } from "../sessions/work-user.js";

/**
 * Where a git call runs: a checkout directory (`git -C <dir>`), or (28r) a bare repository the kernel owns, named
 * explicitly (`git --git-dir <dir>`, which `safe.bareRepository=explicit` admits): the meta mirror
 * (`./meta-mirror.ts`).
 */
export type GitPlace = string | { readonly gitDir: string };

function placeArgs(place: GitPlace): readonly string[] {
  return typeof place === "string" ? ["-C", place] : ["--git-dir", place.gitDir];
}

function placePath(place: GitPlace): string {
  return typeof place === "string" ? place : place.gitDir;
}

/**
 * `git -C <cwd> <args>` (or `git --git-dir <dir> <args>`): the module's one process call, every use a fixed argument
 * shape. `input` is written to its stdin (lc-7: `cat-file --batch` names, one per line); `raw` answers the bytes, for
 * output whose sizes count bytes.
 */
function gitCall(cwd: GitPlace, args: readonly string[], input: string | undefined, raw: boolean): string | Buffer {
  // A checkout is the sessions' own; the bare repositories are the kernel's.
  const run = typeof cwd === "string" ? execWorkSync : execFileSync;
  return run("git", [...placeArgs(cwd), ...args], {
    encoding: raw ? "buffer" : "utf8",
    timeout: 10_000,
    maxBuffer: 64 * 1024 * 1024,
    stdio: [input === undefined ? "ignore" : "pipe", "pipe", "pipe"],
    ...(input === undefined ? {} : { input: Buffer.from(input, "utf8") }),
  }) as string | Buffer;
}

/** `git -C <cwd> <args>`, its output as text. */
function runGit(cwd: GitPlace, args: readonly string[]): string {
  return gitCall(cwd, args, undefined, false) as string;
}

/**
 * `git -C <cwd> -c safe.bareRepository=explicit <args>`: every lookup the run-session gate makes (25c review
 * iteration 3). A directory the session can write (`evil/HEAD`, `evil/config`, `evil/objects/`, `evil/refs/`) is an
 * implicit bare repository to git, whose config git would read and act on (`core.sshCommand`, `core.fsmonitor`); with
 * `explicit`, git refuses to treat a directory it discovered as a bare repository, so a lookup run in a
 * session-chosen directory fails (closed) there.
 */
function lookupGit(cwd: GitPlace, args: readonly string[]): string {
  return runGit(cwd, ["-c", "safe.bareRepository=explicit", ...args]);
}

/**
 * Whether git ignores `relPath` in the checkout at absolute `cwd` (`git check-ignore -q --`): `true`, `false`, or
 * `undefined` when git can't say (not a checkout, another error, a timeout, a relative `cwd`).
 */
export function gitIgnores(cwd: string, relPath: string): boolean | undefined {
  if (!cwd.startsWith("/")) return undefined;
  try {
    runGit(cwd, ["check-ignore", "-q", "--", relPath]);
    return true;
  } catch (err) {
    return (err as { status?: unknown }).status === 1 ? false : undefined;
  }
}

/** Whether `path` is a regular file (`lstat`: a symlink is not). */
function isRegularFile(path: string): boolean {
  try {
    return lstatSync(path).isFile();
  } catch {
    return false;
  }
}

/** A path under a `.supervisor/automate/` directory, case-folded (APFS compares case-insensitively by default). */
const RUN_STATE_PATH = /(^|\/)\.supervisor\/automate\//i;

/**
 * Whether checking out `target` in `cwd` could change a run-state file
 * (review iteration 4). Git overwrites an ignored file when the checkout
 * target tracks its path (reproduced with git 2.55.0), so a branch carrying a
 * forged run file or sidecar would replace the run's own. `target` is read as
 * git reads it (`git rev-parse --verify <target>^{tree}`); a word git does not
 * read as a tree-ish (a new branch name or a pathspec, exit 1) is not a target.
 * For a tree, every entry under a `.supervisor/automate/` directory must be a
 * regular-file blob whose id equals the local file's (`git hash-object`): a
 * checkout then writes the same bytes. Any entry that would create a file the
 * work tree lacks, change one, or is not a plain blob reads as `true`. So a
 * repo whose default branch tracks Loomwright's finished run files (branch
 * mode off, trail PRs) still checks it out while those files are in sync.
 * Fails closed: no absolute `cwd`, any other git error, or a timeout.
 */
export function refTracksRunState(cwd: unknown, target: string): boolean {
  if (typeof cwd !== "string" || !cwd.startsWith("/")) return true;
  const git = (args: readonly string[]): string => lookupGit(cwd, args);
  let tree: string;
  try {
    tree = git(["rev-parse", "--verify", "--quiet", "--end-of-options", `${target}^{tree}`]).trim();
  } catch (err) {
    return (err as { status?: unknown }).status !== 1;
  }
  try {
    const root = git(["rev-parse", "--show-toplevel"]).trim();
    const seen = seenAt(root);
    for (const entry of git(["ls-tree", "-r", "-z", tree]).split("\0")) {
      const tab = entry.indexOf("\t");
      if (tab === -1) continue;
      const path = entry.slice(tab + 1);
      if (!RUN_STATE_PATH.test(path)) continue;
      const [mode, type, blob] = entry.slice(0, tab).split(" ");
      if (type !== "blob" || (mode !== "100644" && mode !== "100755")) return true;
      const local = join(root, path);
      if (!isRegularFile(join(seen, path))) return true;
      if (git(["hash-object", "--no-filters", "--", local]).trim() !== blob) return true;
    }
    return false;
  } catch {
    return true;
  }
}

// ---- 25c: a run session's file operations, `git -C` and `git merge` stay inside its checkout ----

/** Whether two paths name the same place once resolved (`isInsideResolved` both ways: case-folded, firmlink-free). */
function sameResolved(a: string, b: string): boolean {
  return isInsideResolved(a, b) && isInsideResolved(b, a);
}

/** The text of a regular file (`lstat`: never through a symlink), else `undefined`. */
function regularFileText(path: string): string | undefined {
  try {
    return lstatSync(path).isFile() ? readRunText(path) : undefined;
  } catch {
    return undefined;
  }
}

/** A path git wrote in a link file (`<root>/.git`'s `gitdir:` line, `.git/worktrees/<id>/gitdir`): one line, absolute or relative to `dir`. */
function linkTarget(dir: string, text: string): string | undefined {
  const line = text.replace(/\r?\n$/, "");
  if (line === "" || line.includes("\n")) return undefined;
  return resolvedPath(line.startsWith("/") ? line : join(dir, line));
}

/**
 * Whether a worktree git listed is one git itself made for this repository, judged on files the session cannot write
 * (review iteration 2), with `common` the repository's resolved common `.git` directory:
 * - the main worktree: `<path>/.git` is a directory (`lstat`: not a symlink) that resolves to `common`;
 * - a linked worktree: `<path>/.git` is a regular file whose `gitdir:` line resolves to a directory directly under
 *   `<common>/worktrees/`, and that entry's own `gitdir` file resolves back to `<path>/.git`.
 * A forged `.git/worktrees/<id>` entry naming an existing directory elsewhere fails the second rule unless that
 * directory already holds a `.git` file pointing back at the entry, and a run session writes neither (the policy and
 * the gate refuse a Write, Edit or NotebookEdit under a `.git` segment, resolved on disk: `writeTargetInGitDir`).
 */
function trustedWorktree(path: string, common: string): boolean {
  const dotGit = join(path, ".git");
  let stat;
  try {
    stat = lstatSync(join(seenAt(path), ".git"));
  } catch {
    return false;
  }
  if (stat.isDirectory()) return sameResolved(dotGit, common);
  const text = stat.isFile() ? regularFileText(join(seenAt(path), ".git")) : undefined;
  const m = text === undefined ? null : /^gitdir: (.+)$/.exec(text.replace(/\r?\n$/, ""));
  if (m === null) return false;
  const admin = linkTarget(path, m[1] as string);
  if (admin === undefined || !sameResolved(dirname(admin), join(common, "worktrees"))) return false;
  try {
    if (!lstatSync(admin).isDirectory()) return false;
  } catch {
    return false;
  }
  const back = regularFileText(join(admin, "gitdir"));
  const backTarget = back === undefined ? undefined : linkTarget(admin, back);
  return backTarget !== undefined && sameResolved(backTarget, dotGit);
}

/**
 * The roots a run session's confined commands stay inside (25c): its checkout (`checkout`, the session row's
 * recorded cwd) and every worktree `git worktree list --porcelain -z` names for it (the main one included), each
 * `resolvedPath`'d. git builds that list from `.git/worktrees/*` and their `gitdir` files, so a listed path is kept
 * only when the files git made for it agree (`trustedWorktree`): not flagged `prunable`, not `bare`, and its `.git`
 * links back to the entry that listed it (review iterations 1 and 2). A forged entry naming a path outside the
 * checkout is how that path would otherwise become a root. `undefined`, so the gate refuses, when the checkout is not
 * an absolute path, git fails or times out, git lists a worktree path that is not absolute, or any root resolves to
 * `/` (fail closed).
 */
export function confinementRoots(checkout: unknown): readonly string[] | undefined {
  return confinementRepo(checkout)?.roots;
}

/** `confinementRoots` and the repository's resolved common `.git` directory (`common`), which `sameRepository` matches. */
function confinementRepo(checkout: unknown): { readonly roots: readonly string[]; readonly common: string } | undefined {
  if (typeof checkout !== "string" || !checkout.startsWith("/")) return undefined;
  let listed: string;
  let common: string;
  try {
    listed = lookupGit(checkout, ["worktree", "list", "--porcelain", "-z"]);
    const dir = lookupGit(checkout, ["rev-parse", "--path-format=absolute", "--git-common-dir"]).trim();
    if (!dir.startsWith("/")) return undefined;
    common = resolvedPath(dir);
  } catch {
    return undefined;
  }
  // One record per worktree: a `worktree <path>` field, then its attribute fields (`HEAD`, `branch`, `bare`, `locked`,
  // `prunable <reason>`, …), each NUL-terminated, records separated by an empty field.
  const records: { path: string; dropped: boolean }[] = [];
  for (const field of listed.split("\0")) {
    if (field.startsWith("worktree ")) {
      const path = field.slice("worktree ".length);
      if (!path.startsWith("/")) return undefined;
      records.push({ path, dropped: false });
    } else if ((field === "prunable" || field.startsWith("prunable ") || field === "bare") && records.length > 0) {
      (records[records.length - 1] as { dropped: boolean }).dropped = true;
    }
  }
  const kept = records.filter((r) => !r.dropped && trustedWorktree(r.path, common));
  const roots = [resolvedPath(checkout), ...kept.map((r) => resolvedPath(r.path))];
  return roots.some((r) => r === "/") ? undefined : { roots: [...new Set(roots)], common };
}

/**
 * Whether git, run in `dir`, works on this checkout's own repository (25c review iteration 3): its common `.git`
 * directory resolves to `common` and its work-tree top level to one of `roots`, asked with
 * `safe.bareRepository=explicit` (`lookupGit`). A directory the session wrote as a bare repository (`HEAD`, `config`,
 * `objects/`, `refs/`) is refused by git there, and a nested repository, a submodule or a `.git` file redirecting the
 * work tree answers another common dir or top level. So `git -C <dir> <rest>` never runs a repository config the
 * session could author. `false` on any git error, a timeout, or output that is not two absolute lines (fail closed).
 */
function sameRepository(dir: string, roots: readonly string[], common: string): boolean {
  let out: string;
  try {
    out = lookupGit(dir, ["rev-parse", "--path-format=absolute", "--git-common-dir", "--show-toplevel"]);
  } catch {
    return false;
  }
  const lines = out.replace(/\n$/, "").split("\n");
  const [gitCommon, top] = lines;
  if (lines.length !== 2 || gitCommon === undefined || top === undefined || !gitCommon.startsWith("/") || !top.startsWith("/")) return false;
  return sameResolved(gitCommon, common) && roots.some((r) => sameResolved(top, r));
}

/**
 * `word` resolved against the absolute `base` as the kernel resolves a path: segment by segment, each prefix through
 * `resolvedPath` (symlinks as far as they exist), so a `..` after a symlink leaves the symlink's target, not its
 * written parent (`resolve()` would fold `link/..` away lexically).
 */
export function physicalPath(base: string, word: string): string {
  let current = resolvedPath(word.startsWith("/") ? "/" : base);
  for (const seg of word.split("/")) {
    if (seg === "" || seg === ".") continue;
    current = seg === ".." ? dirname(current) : resolvedPath(join(current, seg));
    // Only in the project's box: the links there are followed by hand. No answer is no place inside anything.
    if (seenAt(current) !== current) return writtenPath(base, word) ?? "/";
  }
  return current;
}

/**
 * `word` resolved against the absolute `base` as a file tool writes it: segment by segment, every symlink followed
 * through `readlink` (a dangling one too, since a write through it creates its target), then `resolvedPath`. A word
 * that does not exist yet is kept as written past its longest existing prefix. `undefined` past 40 links, or on any
 * error but "not there" (fail closed).
 */
function writtenPath(base: string, word: string): string | undefined {
  const pending = (word.startsWith("/") ? word : `${base}/${word}`).split("/");
  let current = "/";
  let links = 0;
  while (pending.length > 0) {
    const seg = pending.shift() as string;
    if (seg === "" || seg === ".") continue;
    if (seg === "..") {
      current = dirname(current);
      continue;
    }
    const next = join(current, seg);
    let link: string | undefined;
    try {
      const seen = seenAt(next);
      if (lstatSync(seen).isSymbolicLink()) link = readlinkSync(seen);
    } catch (err) {
      const code = (err as { code?: unknown }).code;
      if (code !== "ENOENT" && code !== "ENOTDIR") return undefined;
    }
    if (link === undefined) {
      current = next;
      continue;
    }
    links += 1;
    if (links > 40) return undefined;
    pending.unshift(...link.split("/"));
    if (link.startsWith("/")) current = "/";
  }
  return resolvedPath(current);
}

/**
 * Whether a run session's Write, Edit or NotebookEdit of `path` lands under a `.git` segment (or on one: a worktree's
 * `.git` file) once resolved on disk (review iteration 2): `path` against the hook's absolute `hookCwd`, every
 * symlink followed (`writtenPath`), so a committed `docs -> .git` or a final-component link into `.git` is caught,
 * which the policy's text check (`writesGitDir`, `sessions/policy.ts`) cannot see. `true` (refuse) when a relative
 * path has no absolute `hookCwd`, or the path cannot be resolved.
 */
export function writeTargetInGitDir(path: string, hookCwd: unknown): boolean {
  if (!path.startsWith("/") && (typeof hookCwd !== "string" || !hookCwd.startsWith("/"))) return true;
  const written = writtenPath(typeof hookCwd === "string" ? hookCwd : "/", path);
  return written === undefined || written.toLowerCase().split("/").includes(".git");
}

/**
 * Whether a run session's Write, Edit or NotebookEdit of `path` lands in a git config file git reads for every
 * repository of the user (25d review iteration 3), resolved as `writeTargetInGitDir` resolves it: `<home>/.gitconfig`,
 * anything under `<home>/.config/git/` or `$XDG_CONFIG_HOME/git/`, or `$GIT_CONFIG_GLOBAL` (read from `env`, the
 * kernel's environment, which a session inherits). A Write of `~/.gitconfig` naming `url.<checkout>.insteadOf` for the
 * origin URL, then the admitted `git branch -f main <run>` and `git fetch origin`, moved `refs/remotes/origin/main` to
 * the run's commit (reproduced with git 2.55.0 and a scratch `HOME`). `true` (refuse) when a relative path has no
 * absolute `hookCwd` or the path cannot be resolved. Honest limit: a file the user's config includes
 * (`include.path`, `includeIf`) elsewhere is not known here.
 */
export function writeTargetInGitConfig(path: string, hookCwd: unknown, homeDir: string, env: Readonly<Record<string, string | undefined>> = process.env): boolean {
  if (!path.startsWith("/") && (typeof hookCwd !== "string" || !hookCwd.startsWith("/"))) return true;
  const written = writtenPath(typeof hookCwd === "string" ? hookCwd : "/", path);
  if (written === undefined) return true;
  const xdg = env.XDG_CONFIG_HOME;
  const global = env.GIT_CONFIG_GLOBAL;
  const targets = [join(homeDir, ".gitconfig"), join(homeDir, ".config", "git")];
  if (xdg !== undefined && xdg.startsWith("/")) targets.push(join(xdg, "git"));
  if (global !== undefined && global.startsWith("/")) targets.push(global);
  return targets.some((t) => isInsideResolved(written, t));
}

/**
 * Whether `name` is a local branch in the checkout at absolute `cwd`: git's own reading of it
 * (`rev-parse --symbolic-full-name --verify --end-of-options <name>`, the reading `git merge` uses) must be exactly
 * `refs/heads/<name>`. A remote ref, a tag (which also wins an ambiguous name), a SHA, `HEAD`, `@{-1}`, an
 * expression, an unknown name, any git error or a timeout is `false`.
 */
export function isLocalBranch(cwd: string, name: string): boolean {
  try {
    return lookupGit(cwd, ["rev-parse", "--symbolic-full-name", "--verify", "--end-of-options", name]).trim() === `refs/heads/${name}`;
  } catch {
    return false;
  }
}

/** `checkoutConfinement`'s answer: refused and why, or admitted with the directory git runs in (the `git -C` one, else the hook's cwd). */
export type CheckoutConfinement =
  | { readonly kind: "deny"; readonly reason: "checkout_confinement" | "loomwright_run_state" }
  | { readonly kind: "ok"; readonly gitCwd: unknown };

/** A refusal's reason: run state (or the run lock) is `loomwright_run_state`, as the policy's own guard says it; the rest `checkout_confinement`. */
function refusalReason(why: ConfinementRefusal): "checkout_confinement" | "loomwright_run_state" {
  return why === "run_state" ? "loomwright_run_state" : "checkout_confinement";
}

/**
 * The session gate's check of a run session's allowed shell command (25c), after `decideToolUse` admitted its
 * shape (`view`, `runGateView`). A command with no `git -C` directory and no confined shape needs nothing (and runs
 * no git). Otherwise, failing closed on no absolute hook `cwd` and on unreadable roots (`confinementRoots` of
 * `checkout()`, the session row's cwd):
 * - the `git -C` directory, resolved against the hook's `cwd` (`physicalPath`), must be inside a root, pass
 *   `confinementVerdict`, and have no `.supervisor` segment (`loomwright_run_state`: git reads the rest's relative
 *   words against it, the policy's run-state guard reads them as text; review iteration 2), and git there must work
 *   on the checkout's own repository (`sameRepository`, review iteration 3); the command's operands are then
 *   resolved against it;
 * - every operand of `rm`, `mv`, `chmod`, `git rm`, `git mv` must pass `confinementVerdict` (inside a root, not
 *   under `<homeDir>/.claude`, a `.git` directory, `.supervisor/automate/` or `.supervisor/run.lock`, not a
 *   `.supervisor` directory in any position, and for a recursive form or a move's source neither a root nor an
 *   ancestor of one);
 * - a `git merge`'s branch must be a local branch (`isLocalBranch`) whose tree tracks no run state
 *   (`refTracksRunState`: a merge brings in a tracked run file as a checkout does);
 * - a `git worktree add|move|repair` destination may lie outside the roots, but never inside the repository's git
 *   dir or common dir (`destinationInGitDir`, 25d review iteration 3; `git -C <dir>` resolves it against `<dir>`).
 */
export function checkoutConfinement(view: RunGateView, hookCwd: unknown, checkout: () => unknown, homeDir: string): CheckoutConfinement {
  if (view.dir === undefined && view.shape.kind === "none") return { kind: "ok", gitCwd: hookCwd };
  const deny = (reason: "checkout_confinement" | "loomwright_run_state"): CheckoutConfinement => ({ kind: "deny", reason });
  if (view.shape.kind === "refuse") return deny("checkout_confinement");
  if (typeof hookCwd !== "string" || !hookCwd.startsWith("/")) return deny("checkout_confinement");
  const repo = confinementRepo(checkout());
  if (repo === undefined) return deny("checkout_confinement");
  const { roots, common } = repo;
  const claude = join(homeDir, ".claude");
  const operandOf = (path: string): ResolvedOperand => ({ path, inside: roots.some((r) => isInsideResolved(path, r)), underClaude: isInsideResolved(path, claude) });
  let base = hookCwd;
  if (view.dir !== undefined) {
    base = physicalPath(hookCwd, view.dir);
    const why = confinementVerdict([operandOf(base)], roots, false);
    if (why !== undefined) return deny(refusalReason(why));
    // git reads `<rest>`'s relative words against `<dir>`, while the policy's run-state guard reads them as text
    // (`git -C .supervisor add -f automate/r1.md`): a `<dir>` at or under a `.supervisor` directory is refused
    // outright (review iteration 2). Outside one, a word reaching run state must name `supervisor` itself, which
    // the guard reads.
    if (base.toLowerCase().split("/").includes(".supervisor")) return deny("loomwright_run_state");
    // Inside a root is not enough: a directory the session wrote as a bare repository would have git run its config
    // (`core.sshCommand` on a fetch). git in `<dir>` must work on the checkout's own repository (review iteration 3).
    if (!sameRepository(base, roots, common)) return deny("checkout_confinement");
  }
  if (view.shape.kind === "paths") {
    const why = confinementVerdict(view.shape.operands.map((w) => operandOf(physicalPath(base, w))), roots, view.shape.recursive, view.shape.moved);
    if (why !== undefined) return deny(refusalReason(why));
  }
  if (view.shape.kind === "merge") {
    if (!isLocalBranch(base, view.shape.branch)) return deny("checkout_confinement");
    if (refTracksRunState(base, view.shape.branch)) return deny("loomwright_run_state");
  }
  if (view.shape.kind === "destinations") {
    const dirs = gitDirsOf(base);
    if (dirs === undefined) return deny("checkout_confinement");
    for (const word of view.shape.operands) {
      if (destinationInGitDir(base, word, [common, ...dirs])) return deny("checkout_confinement");
    }
  }
  return { kind: "ok", gitCwd: base };
}

/**
 * The git dir and common dir git uses in `dir` (`rev-parse --path-format=absolute --git-dir --git-common-dir`, through
 * `lookupGit`), each `resolvedPath`'d; `undefined` on any git error, a timeout or output that is not two absolute
 * lines. In a linked worktree the git dir is `<common>/worktrees/<id>` and the common dir the main repository's `.git`.
 */
function gitDirsOf(dir: string): readonly string[] | undefined {
  let out: string;
  try {
    out = lookupGit(dir, ["rev-parse", "--path-format=absolute", "--git-dir", "--git-common-dir"]);
  } catch {
    return undefined;
  }
  const lines = out.replace(/\n$/, "").split("\n");
  if (lines.length !== 2 || lines.some((l) => !l.startsWith("/"))) return undefined;
  return lines.map((l) => resolvedPath(l));
}

/**
 * Whether a path git will create or write (`destinations`: `git worktree add`'s path, `move`'s new path, `repair`'s
 * paths), resolved against `base` as a file tool's write is (`writtenPath`: every symlink followed, a dangling one
 * too, `..` applied after the link it follows), lands under a `.git` segment (case-folded) or inside one of
 * `gitDirs` (the checkout's common dir and `base`'s git and common dirs, `isInsideResolved`: case-folded,
 * firmlink-free) (25d review iteration 3). `true` (refuse) when the path cannot be resolved. A worktree checked out
 * inside `.git/` writes its files as git's own: `git worktree add .git/refs/remotes/origin <branch>` made a committed
 * file `main` the loose ref `refs/remotes/origin/main`, and the same route reaches any empty or missing directory
 * there (`.git/remotes/`, `.git/refs/replace/`).
 */
function destinationInGitDir(base: string, word: string, gitDirs: readonly string[]): boolean {
  const written = writtenPath(base, word);
  if (written === undefined) return true;
  if (written.toLowerCase().split("/").includes(".git")) return true;
  return gitDirs.some((d) => isInsideResolved(written, d));
}

// ---- 25d: a run's declared checks, read from the base branch's committed files ----

/** A commit id as git prints it (SHA-1 or SHA-256). */
const COMMIT_ID = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;

/** The largest committed file the declared-check reader takes (a bigger one reads `too_large`). */
export const MAX_COMMITTED_FILE_BYTES = 1024 * 1024;

/** One committed file at a commit: its text, or that the commit has none there, or why it can't be read. */
export type CommittedFile =
  | { readonly kind: "file"; readonly text: string }
  | { readonly kind: "absent" }
  | { readonly kind: "unreadable"; readonly why: "not_a_regular_file" | "too_large" | "git_failed" };

/** The base commit's reads the declared-check reader takes (`automate/declared-checks.ts`): git, never the working tree. */
export interface CommittedReads {
  /** The commit the exact ref `ref` (`refs/…`, never expanded by git's ref matching) points at, else `undefined`. */
  readonly commitOf: (ref: string) => string | undefined;
  /** The ref `refs/remotes/origin/HEAD` points at (`refs/remotes/origin/<branch>`), else `undefined`. */
  readonly originHead: () => string | undefined;
  /** The names of the regular files directly under `dir` at commit `sha`; `[]` when it has no such directory, `undefined` when git can't say. */
  readonly listFiles: (sha: string, dir: string) => readonly string[] | undefined;
  /** The file at `path` in commit `sha`. */
  readonly readFile: (sha: string, path: string) => CommittedFile;
}

/** One `git ls-tree -z -l` entry: mode, type, object id, size and path. */
interface TreeEntry {
  readonly mode: string;
  readonly type: string;
  readonly id: string;
  readonly size: number | undefined;
  readonly path: string;
}

/**
 * `lookupGit` with `--no-replace-objects`: a replace ref (`refs/replace/<sha>`) makes git show another commit's tree
 * and blobs for `<sha>` (reproduced git 2.55.0, 2026-11-23), so the declared-check reads never honour one.
 */
function committedGit(cwd: GitPlace, args: readonly string[]): string {
  return lookupGit(cwd, ["--no-replace-objects", ...args]);
}

/** `git ls-tree -z -l --full-tree --end-of-options <sha> -- <path>` in `cwd`, parsed; `undefined` on any git error. */
function lsTree(cwd: GitPlace, sha: string, path: string, recursive = false): readonly TreeEntry[] | undefined {
  let out: string;
  try {
    out = committedGit(cwd, ["ls-tree", "-z", "-l", ...(recursive ? ["-r"] : []), "--full-tree", "--end-of-options", sha, "--", path]);
  } catch {
    return undefined;
  }
  const entries: TreeEntry[] = [];
  for (const field of out.split("\0")) {
    const tab = field.indexOf("\t");
    if (tab === -1) continue;
    const [mode, type, id, size] = field.slice(0, tab).split(/ +/);
    if (mode === undefined || type === undefined || id === undefined) return undefined;
    entries.push({ mode, type, id, size: size !== undefined && /^\d+$/.test(size) ? Number(size) : undefined, path: field.slice(tab + 1) });
  }
  return entries;
}

/** Whether a tree entry is a regular file (a blob of mode 100644 or 100755: never a symlink or a submodule). */
function isRegularBlob(entry: TreeEntry): boolean {
  return entry.type === "blob" && (entry.mode === "100644" || entry.mode === "100755");
}

/**
 * The committed reads a run's declared checks are taken from (25d), in the checkout at absolute `cwd`: each a fixed
 * argument shape through `lookupGit`, failing closed (`undefined`, `unreadable`) on any git error or timeout. Only
 * committed objects are read (`show-ref --verify`, `rev-parse`, `symbolic-ref`, `ls-tree`, `cat-file` of a commit id,
 * each with `--no-replace-objects`), never the working tree or the index. The kernel never fetches: the refs are what
 * the checkout last fetched, in a checkout the run session itself can write. The routes found by which a session's
 * own commands could write them are refused (`ref_destination`, `option`, `file_output`, `remote_branch`, a
 * `git worktree` destination inside the git dir, a file tool's write under `.git/` or into the user's global git
 * config: `sessions/run-confinement.ts`, `checkoutConfinement`, `writeTargetInGitDir`, `writeTargetInGitConfig`).
 * That closes known routes; it cannot prove none remain, so the base read here is only as trusted as the checkout
 * (open point "What can still move the base", `docs/architecture/automate.md`; pinning the base or a kernel-only ref
 * namespace is the owner's decision).
 */
export function committedReads(cwd: GitPlace): CommittedReads {
  const absolute = placePath(cwd).startsWith("/");
  return {
    commitOf(ref) {
      if (!absolute || !ref.startsWith("refs/")) return undefined;
      try {
        // `show-ref --verify` reads exactly `ref`: `rev-parse` would also take `refs/heads/<ref>` when `ref` is
        // missing, a branch a run session can create (`git branch refs/remotes/origin/main`, git 2.55.0, 2026-11-23).
        const id = committedGit(cwd, ["show-ref", "--verify", "--hash", ref]).trim();
        if (!COMMIT_ID.test(id)) return undefined;
        const sha = committedGit(cwd, ["rev-parse", "--verify", "--quiet", "--end-of-options", `${id}^{commit}`]).trim();
        return COMMIT_ID.test(sha) ? sha : undefined;
      } catch {
        return undefined;
      }
    },
    originHead() {
      if (!absolute) return undefined;
      try {
        const ref = committedGit(cwd, ["symbolic-ref", "--quiet", "refs/remotes/origin/HEAD"]).trim();
        return ref.startsWith("refs/remotes/origin/") && !ref.includes("\n") ? ref : undefined;
      } catch {
        return undefined;
      }
    },
    listFiles(sha, dir) {
      if (!absolute || !COMMIT_ID.test(sha)) return undefined;
      const entries = lsTree(cwd, sha, `${dir.replace(/\/+$/, "")}/`);
      if (entries === undefined) return undefined;
      const prefix = `${dir.replace(/\/+$/, "")}/`;
      return entries.filter((e) => isRegularBlob(e) && e.path.startsWith(prefix) && !e.path.slice(prefix.length).includes("/")).map((e) => e.path.slice(prefix.length));
    },
    readFile(sha, path) {
      if (!absolute || !COMMIT_ID.test(sha)) return { kind: "unreadable", why: "git_failed" };
      const entries = lsTree(cwd, sha, path);
      if (entries === undefined) return { kind: "unreadable", why: "git_failed" };
      const entry = entries.find((e) => e.path === path);
      if (entry === undefined) return { kind: "absent" };
      if (!isRegularBlob(entry) || !COMMIT_ID.test(entry.id)) return { kind: "unreadable", why: "not_a_regular_file" };
      if (entry.size === undefined || entry.size > MAX_COMMITTED_FILE_BYTES) return { kind: "unreadable", why: "too_large" };
      try {
        return { kind: "file", text: committedGit(cwd, ["cat-file", "blob", "--end-of-options", entry.id]) };
      } catch {
        return { kind: "unreadable", why: "git_failed" };
      }
    },
  };
}

// ---- D61: the Ready check's reads of the checkout -------------------------------------------------------------------
//
// Committed objects and refs only, each `committedGit`'s shape (`safe.bareRepository=explicit`,
// `--no-replace-objects`), never the working tree, the index or a fetch: `git status` would run `core.fsmonitor` and
// clean filters, which a run session can set in the checkout's config.

/** The branch the checkout at absolute `cwd` has checked out; `null` when HEAD is detached; `undefined` when git can't say. */
export function checkoutHeadBranch(cwd: string): string | null | undefined {
  if (!cwd.startsWith("/")) return undefined;
  try {
    const ref = committedGit(cwd, ["symbolic-ref", "--quiet", "HEAD"]).trim();
    return ref.startsWith("refs/heads/") && !ref.includes("\n") ? ref.slice("refs/heads/".length) : undefined;
  } catch {
    // `symbolic-ref --quiet` exits 1 on a detached HEAD; any other failure is "can't say".
    try {
      return COMMIT_ID.test(committedGit(cwd, ["rev-parse", "--verify", "--quiet", "HEAD^{commit}"]).trim()) ? null : undefined;
    } catch {
      return undefined;
    }
  }
}

/** Whether the checkout at absolute `cwd` has commit `sha` in its object store. */
export function checkoutHasCommit(cwd: string, sha: string): boolean {
  if (!cwd.startsWith("/") || !COMMIT_ID.test(sha)) return false;
  try {
    committedGit(cwd, ["cat-file", "-e", "--end-of-options", `${sha}^{commit}`]);
    return true;
  } catch {
    return false;
  }
}

/** How many commits `to` has that `from` doesn't (`git rev-list --count from..to`); `undefined` when git can't say. */
export function commitsBetween(cwd: string, from: string, to: string): number | undefined {
  if (!cwd.startsWith("/") || !COMMIT_ID.test(from) || !COMMIT_ID.test(to)) return undefined;
  try {
    const out = committedGit(cwd, ["rev-list", "--count", "--end-of-options", `${from}..${to}`]).trim();
    return /^\d+$/.test(out) ? Number(out) : undefined;
  } catch {
    return undefined;
  }
}

// ---- lc-7: a checkout's Loomwright meta branch, read through git ----------------------------------------------------
//
// A checkout in Loomwright's branch mode keeps its run history on a metadata branch, named by a marked line in its
// `.gitignore` (`# loomwright-meta-branch: <name>`, written by Loomwright's `/setup memory`). Its run files and
// requirement files are read here from committed objects only, never the working tree, never a fetch: from
// `refs/remotes/origin/<name>`, else `refs/heads/<name>`, as the checkout last fetched it. Every call is `committedGit`'s
// shape, and the reads are batched: one `ls-tree` per listing and one `cat-file --batch` per set of objects.

/** The meta branch line Loomwright's `/setup memory` writes into `.gitignore`. */
const META_BRANCH_LINE = /^# loomwright-meta-branch:[ \t]*(\S+)[ \t]*$/m;
/** A `.gitignore` larger than this is not read for the line. */
const MAX_GITIGNORE_BYTES = 256 * 1024;

/** Whether `name` is a branch name the meta reads will put in a ref (git's rules, narrowed). */
export function isMetaBranchName(name: string): boolean {
  return (
    /^[A-Za-z0-9][A-Za-z0-9._/-]{0,99}$/.test(name) &&
    !name.includes("..") &&
    !name.includes("//") &&
    !name.endsWith("/") &&
    !name.endsWith(".lock") &&
    !name.split("/").some((part) => part === "" || part.startsWith("."))
  );
}

/** The meta branch `cwd`'s `.gitignore` names, or `undefined` (not in branch mode, `off`, or no usable name). */
export function metaBranchOf(cwd: string): string | undefined {
  const text = regularFileText(join(cwd, ".gitignore"));
  if (text === undefined || text.length > MAX_GITIGNORE_BYTES) return undefined;
  const name = META_BRANCH_LINE.exec(text)?.[1];
  return name === undefined || name === "off" || !isMetaBranchName(name) ? undefined : name;
}

/** One regular file on the meta branch: its repo path, blob id and size. */
export interface MetaEntry {
  readonly path: string;
  readonly id: string;
  readonly size: number;
}

/** A meta branch as read at one commit (`run-history.ts` takes it; it imports nothing that starts a process). */
export interface MetaBranch {
  readonly branch: string;
  /** The ref read (`refs/remotes/origin/<branch>` or `refs/heads/<branch>`) and its commit. */
  readonly ref: string;
  readonly commit: string;
  /** The regular `.md` files directly under `.supervisor/automate/`. */
  readonly automate: readonly MetaEntry[];
  /** The regular `_BACKLOG*.md` files anywhere under `.supervisor/requirements/`. */
  readonly planDocs: readonly MetaEntry[];
  /** lc-9: every regular `.md` file anywhere under `.supervisor/requirements/` (plan docs included). */
  readonly requirements: readonly MetaEntry[];
  /**
   * The text of each object named (a blob id, or `<commit>:<path>` for a file at this commit) that is a blob no larger
   * than `maxBytes`; a missing, other-typed or larger object is absent from the answer. Throws when git fails.
   */
  readonly read: (objects: readonly string[], maxBytes: number) => ReadonlyMap<string, string>;
}

/** The meta branch read, or why it can't be. */
export type MetaBranchRead = { readonly ok: true; readonly meta: MetaBranch } | { readonly ok: false; readonly branch: string; readonly reason: string };

/** `cat-file --batch` over `objects` (no name may hold a newline), parsed from its bytes. */
function batchRead(cwd: GitPlace, objects: readonly string[], maxBytes: number): Map<string, string> {
  const out = new Map<string, string>();
  const names = objects.filter((o) => o !== "" && !/[\n\r]/.test(o));
  if (names.length === 0) return out;
  const raw = gitCall(cwd, ["-c", "safe.bareRepository=explicit", "--no-replace-objects", "cat-file", "--batch"], `${names.join("\n")}\n`, true) as Buffer;
  let at = 0;
  for (const name of names) {
    const eol = raw.indexOf(0x0a, at);
    if (eol === -1) break;
    const header = raw.subarray(at, eol).toString("utf8");
    at = eol + 1;
    const m = /^[0-9a-f]{40,64} (blob|tree|commit|tag) (\d+)$/.exec(header);
    if (m === null) continue; // `<name> missing` / `ambiguous`: no body follows
    const size = Number(m[2]);
    const body = raw.subarray(at, at + size);
    at += size + 1;
    if (m[1] === "blob" && size <= maxBytes) out.set(name, body.toString("utf8"));
  }
  return out;
}

/**
 * `cwd`'s meta branch, when its `.gitignore` names one: `undefined` when the checkout is not in branch mode, else the
 * branch's listings at its commit or why it can't be read (no such ref, git failing). Never fetches.
 */
export function readMetaBranch(cwd: string): MetaBranchRead | undefined {
  if (!cwd.startsWith("/")) return undefined;
  const branch = metaBranchOf(cwd);
  if (branch === undefined) return undefined;
  return readMetaBranchAt(cwd, branch, [`refs/remotes/origin/${branch}`, `refs/heads/${branch}`]);
}

/**
 * 28r: the meta branch `branch` as the kernel's own bare mirror at absolute `gitDir` holds it (`refs/heads/<branch>`,
 * written only by `./meta-mirror.ts`'s fetch). Never fetches.
 */
export function readMirroredMetaBranch(gitDir: string, branch: string): MetaBranchRead {
  if (!gitDir.startsWith("/") || !isMetaBranchName(branch)) return { ok: false, branch, reason: "no_ref" };
  return readMetaBranchAt({ gitDir }, branch, [`refs/heads/${branch}`]);
}

/** `branch` read at the first of `refs` that names a commit in `cwd`. */
function readMetaBranchAt(cwd: GitPlace, branch: string, refs: readonly string[]): MetaBranchRead {
  const reads = committedReads(cwd);
  const ref = refs.find((r) => reads.commitOf(r) !== undefined);
  const commit = ref === undefined ? undefined : reads.commitOf(ref);
  if (ref === undefined || commit === undefined) return { ok: false, branch, reason: "no_ref" };
  const automate = lsTree(cwd, commit, ".supervisor/automate/");
  const requirements = lsTree(cwd, commit, ".supervisor/requirements/", true);
  if (automate === undefined || requirements === undefined) return { ok: false, branch, reason: "git_failed" };
  const entry = (e: TreeEntry): MetaEntry | undefined => (isRegularBlob(e) && COMMIT_ID.test(e.id) && e.size !== undefined ? { path: e.path, id: e.id, size: e.size } : undefined);
  const base = (path: string): string => path.slice(path.lastIndexOf("/") + 1);
  return {
    ok: true,
    meta: {
      branch,
      ref,
      commit,
      automate: automate
        .filter((e) => e.path.startsWith(".supervisor/automate/") && !e.path.slice(".supervisor/automate/".length).includes("/") && e.path.endsWith(".md"))
        .map(entry)
        .filter((e): e is MetaEntry => e !== undefined),
      planDocs: requirements
        .filter((e) => base(e.path).startsWith("_BACKLOG") && e.path.endsWith(".md"))
        .map(entry)
        .filter((e): e is MetaEntry => e !== undefined),
      requirements: requirements
        .filter((e) => e.path.startsWith(".supervisor/requirements/") && e.path.endsWith(".md"))
        .map(entry)
        .filter((e): e is MetaEntry => e !== undefined),
      read: (objects, maxBytes) => batchRead(cwd, objects, maxBytes),
    },
  };
}
