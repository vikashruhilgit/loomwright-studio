// The git half of the owner's "Discard attempt" (phase 8 item 23s): which of a failed run attempt's branches may
// go, and the deletes themselves. The routes are `../gui/discard-attempt.ts`; this module only runs git.
//
// What it may delete, and nothing else (the owner's conditions, 2026-11-28):
// - only a name git accepts as a branch name (`git check-ref-format --branch`, echoed back unchanged) that does
//   not start with `-`, so no name is ever read as an option;
// - never the resolved base branch (the stored repo policy's default branch, else `origin/HEAD`), `main`, or a
//   branch checked out in the checkout or in any of its worktrees (`git worktree list --porcelain`): those are
//   refused with their reason, never deleted. An unreadable worktree list refuses every name (fail closed);
// - never a branch a pull request's head points at: when the branch's local tip or `origin`'s tip of it is the sha of
//   any `refs/pull/<n>/head` on `origin` (`pullHeads`, one `git ls-remote`, no connector), it is refused
//   (`pr_at_tip`). GitHub keeps that ref for a closed PR too, so a closed PR's branch whose tip has not moved is
//   refused as well (Studio can't tell open from closed without a connector). An unreadable ls-remote refuses every
//   name (`pr_heads_unreadable`, fail closed); a checkout with no `origin` remote has no PR there to check;
// - the remote branch only through `deleteRemoteBranch`, which the route calls only after the owner's separate
//   confirm, for exactly the name the plan showed;
// - each branch only while it still points at the sha the plan showed (local `update-ref -d <ref> <sha>`, origin
//   `push --force-with-lease=<ref>:<sha> --delete`): a tip that moved after the plan is refused (`tip_moved`), never
//   deleted.
//
// Every call is `git -C <checkout> -c safe.bareRepository=explicit <fixed args>` with a timeout, and with
// `GIT_TERMINAL_PROMPT=0` so a remote that wants credentials fails instead of waiting on a prompt nobody sees.
// The calls are asynchronous (`execFile`), unlike `run-state-checkout.ts`'s lookups: a remote read or delete
// can take the whole timeout, and the kernel daemon must keep serving every other session meanwhile.
//
// It lives here, not under `src/automate/`, which starts no process (`automate-merge-check.test.ts` scans it).
import { oneLine } from "../automate/text-rules.js";
import { resolvedPath } from "../protected-paths.js";
import { execWork } from "../sessions/work-user.js";
import { isLocalBranch } from "./run-state-checkout.js";

/** A local git call's timeout. */
const GIT_TIMEOUT_MS = 10_000;

/** A call that talks to `origin` (`ls-remote`, `push --delete`): the network can be slow. */
const REMOTE_TIMEOUT_MS = 30_000;

/** A full object name as git prints it (sha-1 or sha-256). */
const SHA = /^[0-9a-f]{40,64}$/;

/** The longest reason text kept from a git failure. */
const MAX_REASON = 200;

/** One step's outcome, as the discard route reports it. */
export type StepOutcome = "done" | "skipped" | `failed: ${string}`;

/** Why a branch the attempt names is never deleted. */
export type BranchRefusal =
  | "base_branch"
  | "checked_out"
  | "checked_out_worktree"
  | "pr_named"
  | "pr_at_tip"
  | "pr_heads_unreadable"
  | "not_run_file_branch"
  | "not_a_branch_name"
  | "worktrees_unreadable";

/** `text` as one short line (`oneLine`: no control or bidi characters), at most `MAX_REASON` characters. */
export function oneReason(text: string): string {
  const line = oneLine(text);
  return line.length > MAX_REASON ? `${line.slice(0, MAX_REASON - 1)}…` : line;
}

/** A git failure's reason: its stderr's first non-empty line, else a timeout, else its message. */
export function gitFailure(err: unknown): string {
  const e = err as { stderr?: unknown; killed?: unknown; signal?: unknown; message?: unknown };
  if (e.killed === true || e.signal === "SIGTERM") return "timeout";
  const stderr = typeof e.stderr === "string" ? e.stderr.split("\n").find((l) => l.trim() !== "") : undefined;
  if (stderr !== undefined) return oneReason(stderr);
  return oneReason(typeof e.message === "string" ? e.message : String(err));
}

/** `git -C <cwd> -c safe.bareRepository=explicit <args>`, with `timeout`. Resolves stdout; rejects with stderr attached. */
function gitWith(cwd: string, args: readonly string[], timeout: number): Promise<string> {
  return new Promise((done, fail) => {
    execWork(
      "git",
      ["-C", cwd, "-c", "safe.bareRepository=explicit", ...args],
      { encoding: "utf8", timeout, maxBuffer: 16 * 1024 * 1024, env: { ...process.env, GIT_TERMINAL_PROMPT: "0" } },
      (err, stdout, stderr) => (err === null ? done(stdout) : fail(Object.assign(err, { stderr }))),
    );
  });
}

/** A local git call: the module's fixed argument shapes, each with `GIT_TIMEOUT_MS`. */
function runGit(cwd: string, args: readonly string[]): Promise<string> {
  return gitWith(cwd, args, GIT_TIMEOUT_MS);
}

/** Whether `name` is a branch name git takes as itself (`check-ref-format --branch` echoes it back) and is no option. */
export async function isBranchName(checkout: string, name: string): Promise<boolean> {
  if (name === "" || name.startsWith("-")) return false;
  try {
    return (await runGit(checkout, ["check-ref-format", "--branch", name])).trim() === name;
  } catch {
    return false;
  }
}

/** Whether `refs/heads/<name>` exists in the checkout: `run-state-checkout.ts`'s read-only lookup, reused. */
export function hasLocalBranch(checkout: string, name: string): boolean {
  return isLocalBranch(checkout, name);
}

/** The branch `refs/remotes/origin/HEAD` points at (`origin/<b>` → `<b>`), or `null` when it is unset or unreadable. */
export async function originHeadBranch(checkout: string): Promise<string | null> {
  try {
    const ref = (await runGit(checkout, ["symbolic-ref", "--quiet", "refs/remotes/origin/HEAD"])).trim();
    const prefix = "refs/remotes/origin/";
    return ref.startsWith(prefix) && !ref.includes("\n") && ref.length > prefix.length ? ref.slice(prefix.length) : null;
  } catch {
    return null;
  }
}

/** A worktree git lists with a branch checked out in it. */
export interface WorktreeBranch {
  readonly path: string;
  readonly branch: string;
}

/** Every worktree of the checkout's repository that has a branch checked out (`git worktree list --porcelain`), or `undefined` when git can't say. */
export async function worktreeBranches(checkout: string): Promise<WorktreeBranch[] | undefined> {
  let text: string;
  try {
    text = await runGit(checkout, ["worktree", "list", "--porcelain"]);
  } catch {
    return undefined;
  }
  const out: WorktreeBranch[] = [];
  let path: string | undefined;
  for (const line of text.split("\n")) {
    if (line.startsWith("worktree ")) path = line.slice("worktree ".length);
    else if (line.startsWith("branch refs/heads/") && path !== undefined) out.push({ path, branch: line.slice("branch refs/heads/".length) });
    else if (line === "") path = undefined;
  }
  return out;
}

/**
 * Why `name` may never be deleted from `checkout`, or `null` when it may: the resolved base branch (`base`), `main`,
 * the branch `origin/HEAD` names, or a branch checked out here (`checked_out`) or in another worktree
 * (`checked_out_worktree`). With no worktree list (`undefined`) every name is refused (fail closed).
 */
export function refusalOf(name: string, base: string | null, originHead: string | null, worktrees: readonly WorktreeBranch[] | undefined, checkout: string): BranchRefusal | null {
  if (name === base || name === "main") return "base_branch";
  if (originHead !== null && name === originHead) return "base_branch";
  if (worktrees === undefined) return "worktrees_unreadable";
  const at = worktrees.find((w) => w.branch === name);
  if (at === undefined) return null;
  return resolvedPath(at.path) === resolvedPath(checkout) ? "checked_out" : "checked_out_worktree";
}

/**
 * Whether `origin` has `refs/heads/<name>` (`git ls-remote --heads origin refs/heads/<name>`) and its tip there
 * (`sha`, `null` when absent), or why it can't be read.
 */
export async function remoteHasBranch(
  checkout: string,
  name: string,
): Promise<{ readonly ok: true; readonly present: boolean; readonly sha: string | null } | { readonly ok: false; readonly why: string }> {
  try {
    const out = await gitWith(checkout, ["ls-remote", "--heads", "origin", `refs/heads/${name}`], REMOTE_TIMEOUT_MS);
    const line = out.split("\n").find((l) => l.endsWith(`\trefs/heads/${name}`));
    return { ok: true, present: line !== undefined, sha: line === undefined ? null : (line.split("\t")[0] ?? null) };
  } catch (err) {
    return { ok: false, why: gitFailure(err) };
  }
}

/** The commit `refs/heads/<name>` points at in the checkout, or `null` when there is none (or git can't say). */
export async function localTip(checkout: string, name: string): Promise<string | null> {
  try {
    const sha = (await runGit(checkout, ["rev-parse", "--verify", "--quiet", `refs/heads/${name}^{commit}`])).trim();
    return SHA.test(sha) ? sha : null;
  } catch {
    return null;
  }
}

/**
 * The shas every pull request head on `origin` points at (`git ls-remote origin 'refs/pull/*\/head'`, kept only for
 * refs that are exactly `refs/pull/<n>/head`, since ls-remote matches a pattern against a ref's tail), or why they
 * can't be read. A checkout with no `origin` remote (`git remote` does not list it) has none.
 */
export async function pullHeads(checkout: string): Promise<{ readonly ok: true; readonly shas: ReadonlySet<string> } | { readonly ok: false; readonly why: string }> {
  try {
    const remotes = (await runGit(checkout, ["remote"])).split("\n").map((l) => l.trim());
    if (!remotes.includes("origin")) return { ok: true, shas: new Set() };
    const out = await gitWith(checkout, ["ls-remote", "origin", "refs/pull/*/head"], REMOTE_TIMEOUT_MS);
    const shas = new Set<string>();
    for (const line of out.split("\n")) {
      const [sha, ref] = line.split("\t");
      if (sha !== undefined && ref !== undefined && /^refs\/pull\/[0-9]+\/head$/.test(ref)) shas.add(sha);
    }
    return { ok: true, shas };
  } catch (err) {
    return { ok: false, why: gitFailure(err) };
  }
}

/** The refusal outcome for a branch whose tip is not the one the plan showed: names the branch and both shas. */
export function tipMoved(where: "local" | "origin", name: string, planned: string, current: string | null): StepOutcome {
  return `failed: tip_moved: ${where} ${oneReason(name)} is at ${current ?? "none"}, not the planned ${planned}; not deleted`;
}

/**
 * Deletes `refs/heads/<name>` only while it still points at `planned`, the sha the plan showed the owner
 * (`git update-ref -d refs/heads/<name> <planned>`, one atomic compare-and-delete), then drops its
 * `branch.<name>.*` config as `git branch -D` would (best effort). `done`; `failed: tip_moved: …` naming both shas when
 * the tip moved (nothing deleted); else `failed: <git's reason>`. Never throws.
 */
export async function deleteLocalBranch(checkout: string, name: string, planned: string): Promise<StepOutcome> {
  if (!SHA.test(planned)) return `failed: ${oneReason(`no planned sha for ${name}; not deleted`)}`;
  try {
    await runGit(checkout, ["update-ref", "-d", `refs/heads/${name}`, planned]);
  } catch (err) {
    const current = await localTip(checkout, name);
    return current !== planned ? tipMoved("local", name, planned, current) : `failed: ${gitFailure(err)}`;
  }
  try {
    await runGit(checkout, ["config", "--remove-section", `branch.${name}`]);
  } catch {
    // No such section (the usual case for a branch with no upstream): nothing to drop.
  }
  return "done";
}

/**
 * Deletes `refs/heads/<name>` on `origin` only while it still points at `planned`, the sha the plan showed the owner
 * (`git push --force-with-lease=refs/heads/<name>:<planned> origin --delete refs/heads/<name>`: a conditional delete,
 * no content is pushed). `done`; `failed: tip_moved: …` naming both shas when origin's tip moved (nothing deleted);
 * else `failed: <git's reason>` (no credentials, the network, a timeout). The route calls it only after the owner's
 * separate remote confirm. Never throws.
 */
export async function deleteRemoteBranch(checkout: string, name: string, planned: string): Promise<StepOutcome> {
  if (!SHA.test(planned)) return `failed: ${oneReason(`no planned sha for origin ${name}; not deleted`)}`;
  try {
    await gitWith(checkout, ["push", `--force-with-lease=refs/heads/${name}:${planned}`, "origin", "--delete", `refs/heads/${name}`], REMOTE_TIMEOUT_MS);
    return "done";
  } catch (err) {
    // A timed-out push may still have deleted it on origin, so its absence then is no proof the tip moved.
    const why = gitFailure(err);
    if (why === "timeout") return `failed: ${why}`;
    const there = await remoteHasBranch(checkout, name);
    if (there.ok && there.sha !== planned) return tipMoved("origin", name, planned, there.sha);
    return `failed: ${why}`;
  }
}

/**
 * The untracked paths outside `.supervisor/` (`git status --porcelain=v1 -z --untracked-files=all`), or why git can't
 * say. Shown by the plan, never removed: Studio deletes no file it did not create.
 */
export async function untrackedOutsideSupervisor(checkout: string): Promise<{ readonly ok: true; readonly paths: string[] } | { readonly ok: false; readonly why: string }> {
  let text: string;
  try {
    text = await runGit(checkout, ["status", "--porcelain=v1", "-z", "--untracked-files=all"]);
  } catch (err) {
    return { ok: false, why: gitFailure(err) };
  }
  const paths: string[] = [];
  const entries = text.split("\0");
  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i] as string;
    // A rename or copy is followed by its source path, its own entry in `-z` form.
    if (entry.startsWith("R") || entry.startsWith("C")) {
      i++;
      continue;
    }
    if (!entry.startsWith("?? ")) continue;
    const path = entry.slice(3);
    if (path !== "" && !path.startsWith(".supervisor/")) paths.push(path);
  }
  return { ok: true, paths };
}
