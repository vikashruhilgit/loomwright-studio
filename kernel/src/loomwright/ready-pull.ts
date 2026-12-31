// D72: the Ready check's "Pull" on its GitHub row. The owner's click fast-forwards the checkout's local base branch to
// GitHub's, the same `git pull --ff-only` a run does when it picks an item, so the page's lists match GitHub again
// without the owner opening a terminal. It runs only on the owner's click (an owner-only route the API server refuses to
// a kernel-started session, `isReadyPull`), and it refuses:
// - while the kill switch is engaged;
// - while anything runs in this checkout (`updateCheck`'s blockers, D62: a run holding the run lock, a run state that
//   can't be read, a lane whose process runs, a kernel session working in it, a cockpit action run). Checked again
//   right before the checkout is changed, since the GitHub fetch takes a while;
// - when the two have split (local base has commits GitHub's doesn't): never a merge, never a reset, nothing is lost;
// - when the base branch is checked out in another worktree of the checkout, or the checkout has local changes git
//   would overwrite (git refuses those itself and nothing changes).
//
// The kernel still never fetches from GitHub in the checkout (D61, `meta-mirror.ts`): a run session can write the
// checkout's `.git/config`, and a fetch there runs what it says (credential helpers, `core.sshCommand`, hooks). So:
// 1. GitHub is fetched into a bare repository the kernel owns, `<data dir>/loomwright-pull/<workspace_id>.git`, from
//    `https://github.com/<saved repo>.git` (never the checkout's remote), outside any repository, https only, hooks
//    off, every inherited `GIT_*` dropped, no prompt, with a timeout. Its `objects/info/alternates` names the
//    checkout's object store, so only the commits the checkout lacks are downloaded. The owner's global git config
//    still applies, so their own credential helper reads a private repo.
// 2. The checkout takes the new objects from that local repository (`protocol.file` only, so no credential helper,
//    proxy or ssh command can run), with hooks, fsmonitor, submodules, maintenance and FETCH_HEAD off.
// 3. The branch moves: when the checkout is not on it, by `update-ref <new> <old>` (no working tree is touched, and it
//    fails if the branch moved meanwhile); when it is, by `merge --ff-only`, with an explicit `--git-dir`/`--work-tree`
//    (a session-written `core.worktree` can't redirect it) and the same hardening. A working-tree update can run git
//    filters, so it refuses when the checkout's own (session-writable) config defines any `filter.*` key: then only the
//    owner's global filters (Git LFS, for one) can run, as they would for the owner's own pull.
import { readRunText } from "../fence/read-plain.js";
import { execFile, spawn } from "node:child_process";
import type { ChildProcessByStdio } from "node:child_process";
import { existsSync, mkdirSync, realpathSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Readable, Writable } from "node:stream";
import { readActiveRunState } from "../automate/retired-runs.js";
import { summarizeRuns } from "../automate/run-state.js";
import type { RunStateRead } from "../automate/run-state.js";
import { NO_REF, appendEvent } from "../loop/internal.js";
import { execWork, spawnWork, workStarter } from "../sessions/work-user.js";
import type { Store } from "../store/store.js";
import { updateCheck } from "./plugin-update.js";
import type { UpdateBlocker } from "./plugin-update.js";
import { PULL_HELD, PULL_OFFER, baseBranchOf } from "./ready-check.js";
import type { ReadyCheck, ReadyWorkspace } from "./ready-check.js";
import { checkoutHeadBranch, committedReads } from "./run-state-checkout.js";

/** How long the GitHub fetch may take. */
export const PULL_FETCH_TIMEOUT_MS = 120_000;
/** How long each local git step may take. */
const LOCAL_TIMEOUT_MS = 60_000;
const MAX_REASON = 300;
const REPO = /^[A-Za-z0-9_.-]{1,100}\/[A-Za-z0-9_.-]{1,100}$/;
const COMMIT_ID = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
/** Appended when a pull ends, whether it moved the branch or refused (payload `{workspace_id, branch, state, from, to, message}`). */
export const READY_PULL_EVENT = "ready_pull";

/** Whether `method path` is the owner's Pull (`POST …/ready-check/pull`): refused to a marked session by the API server. */
export function isReadyPull(method: string | undefined, path: string): boolean {
  return method !== undefined && method !== "GET" && method !== "HEAD" && /^\/loomwright\/workspaces\/[^/]+\/ready-check\/pull$/.test(path);
}

export interface PullDeps {
  /** Tests: the sessions have their own user, so the commits go through a pipe. Default: whether they do. */
  readonly separateUser?: boolean;
  readonly store: Store;
  readonly now: () => Date;
  readonly killSwitchEngaged: () => boolean;
  /** Tests: the run-state read `updateCheck` takes. */
  readonly readRunState?: (checkout: string) => RunStateRead;
  /** Tests: the URL instead of `https://github.com/<repo>.git`, and the extra protocol it needs. */
  readonly url?: string;
  readonly allowProtocol?: "file";
}

export type PullRefusal =
  | "kill_switch_engaged"
  | "busy"
  | "pull_running"
  | "no_repo"
  | "no_local_branch"
  | "not_a_checkout"
  | "fetch_failed"
  | "not_fast_forward"
  | "checked_out_elsewhere"
  | "local_filter"
  | "git_refused";

export type PullResult =
  | {
      readonly ok: true;
      readonly branch: string;
      readonly from: string;
      readonly to: string;
      /** `none`: already level with GitHub; `ref`: the branch moved without touching files; `files`: the checkout's files moved too. */
      readonly moved: "none" | "ref" | "files";
      readonly message: string;
    }
  | { readonly ok: false; readonly error: PullRefusal; readonly message: string; readonly blockers?: readonly UpdateBlocker[] };

const running = new Set<string>();

function clip(text: string): string {
  const one = text.replace(/[\u0000-\u001f\u007f]+/g, " ").trim();
  return one.length > MAX_REASON ? `${one.slice(0, MAX_REASON - 1)}…` : one;
}

function gitEnv(ceiling: string): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [k, v] of Object.entries(process.env)) if (!k.startsWith("GIT_") && v !== undefined) env[k] = v;
  env.GIT_TERMINAL_PROMPT = "0";
  env.GCM_INTERACTIVE = "never";
  env.GIT_CEILING_DIRECTORIES = ceiling;
  return env;
}

/** The `-c` settings every step takes: no hook, fsmonitor, submodule, maintenance, prompt; only the protocols named. */
function hardening(protocols: readonly ("https" | "file")[]): string[] {
  return [
    ["safe.bareRepository", "explicit"],
    ["protocol.allow", "never"],
    ...protocols.map((p) => [`protocol.${p}.allow`, "always"]),
    ["core.hooksPath", "/dev/null"],
    ["core.fsmonitor", "false"],
    ["core.askPass", ""],
    ["gc.auto", "0"],
    ["maintenance.auto", "false"],
    ["fetch.recurseSubmodules", "false"],
    ["submodule.recurse", "false"],
    ["merge.verifySignatures", "false"],
  ].flatMap(([k, v]) => ["-c", `${k}=${v}`]);
}

interface GitOut {
  readonly ok: boolean;
  readonly code: number | null;
  readonly stdout: string;
  readonly reason: string;
}

/** git in the checkout, as the sessions' user where there is one. */
const runInCheckout = (args: readonly string[], cwd: string): Promise<GitOut> => run(args, cwd, LOCAL_TIMEOUT_MS, execWork);

function run(args: readonly string[], cwd: string, timeoutMs = LOCAL_TIMEOUT_MS, exec: typeof execWork = execFile as typeof execWork): Promise<GitOut> {
  return new Promise((resolve) => {
    exec("git", [...args], { cwd, env: gitEnv(dirname(cwd)), timeout: timeoutMs, maxBuffer: 4 * 1024 * 1024, encoding: "utf8" }, (err, stdout, stderr) => {
      if (err === null) {
        resolve({ ok: true, code: 0, stdout, reason: "" });
        return;
      }
      const e = err as { killed?: boolean; code?: unknown };
      const first = `${stderr ?? ""}`.split("\n").map((l) => l.trim()).find((l) => l !== "") ?? err.message;
      resolve({ ok: false, code: typeof e.code === "number" ? e.code : null, stdout: `${stdout ?? ""}`, reason: clip(e.killed === true ? `timed out after ${Math.round(timeoutMs / 1000)} s` : first) });
    });
  });
}

/**
 * Step 2 where the sessions have their own user (D238): that user can't open the kernel's repository, so the kernel's
 * git writes the commits `want` has and `have` lacks to a pipe, and the checkout's git reads them there.
 */
export function carryCommits(packArgs: readonly string[], packCwd: string, indexArgs: readonly string[], indexCwd: string, want: string, have: string): Promise<GitOut> {
  return new Promise((resolve) => {
    const pack = spawn("git", [...packArgs], { cwd: packCwd, env: gitEnv(dirname(packCwd)), stdio: ["pipe", "pipe", "pipe"] });
    const index = spawnWork<ChildProcessByStdio<Writable, null, Readable>>("git", indexArgs, { cwd: indexCwd, env: gitEnv(dirname(indexCwd)), stdio: ["pipe", "ignore", "pipe"] });
    const said = ["", ""];
    const codes: (number | null | undefined)[] = [undefined, undefined];
    let why: string | undefined;
    const stop = (reason: string): void => {
      why ??= reason;
      pack.kill("SIGKILL");
      index.kill("SIGKILL");
    };
    const timer = setTimeout(() => stop(`timed out after ${Math.round(LOCAL_TIMEOUT_MS / 1000)} s`), LOCAL_TIMEOUT_MS);
    [pack, index].forEach((child, i) => {
      child.stderr.on("data", (d: Buffer) => {
        if ((said[i] as string).length < 4096) said[i] += d.toString("utf8");
      });
      child.on("error", (err) => stop(err.message));
      child.on("close", (code) => {
        if (codes[i] !== undefined) return;
        codes[i] = code;
        const line = (said[i] as string).split("\n").map((l) => l.trim()).find((l) => l !== "");
        // The other side would wait for this one: end it too. What failed first is the reason.
        if (code !== 0) stop(line ?? "git ended without a reason");
        if (codes.includes(undefined)) return;
        clearTimeout(timer);
        resolve({ ok: why === undefined, code: why === undefined ? 0 : null, stdout: "", reason: clip(why ?? "") });
      });
    });
    // A side that ended first: its own exit says why, not the broken pipe.
    pack.stdin.on("error", () => undefined);
    index.stdin.on("error", () => undefined);
    pack.stdout.pipe(index.stdin);
    pack.stdin.end(`${want}\n^${have}\n`);
  });
}

/** The kernel's own pull repository for `workspaceId`, under the data dir. */
export function pullMirrorOf(dataDir: string, workspaceId: number): string {
  return join(dataDir, "loomwright-pull", `${workspaceId}.git`);
}

/**
 * The checkout's own blockers: `updateCheck` for this workspace, plus the kill switch. Null when nothing blocks. The
 * Pull's first step, and again after the GitHub fetch; exported so it can be read on its own without pulling.
 */
export function pullRefusedNow(ws: ReadyWorkspace, deps: PullDeps): PullResult | null {
  if (deps.killSwitchEngaged()) return { ok: false, error: "kill_switch_engaged", message: "the kill switch is engaged: nothing starts until it is released" };
  // One run-state read per check, for D62's blockers and the live read below alike.
  const read = (deps.readRunState ?? ((checkout: string) => readActiveRunState(deps.store, checkout)))(ws.path);
  const blockers = updateCheck(deps.store, [{ id: ws.id, path: ws.path }], () => read).blockers.filter((b) => b.workspace_id === ws.id);
  if (blockers.length > 0) {
    return { ok: false, error: "busy", message: `Something is running in this checkout, so it isn't pulled now: ${blockers.map((b) => b.text).join("; ")}.`, blockers };
  }
  // Start's own single-drain read (live: a run file reads running, the lock's holder is alive, or lanes are in flight).
  // A run file that reads running with a dead lock holder is not always stranded: a run driven outside Studio, or a
  // step its coordinator left running (a wave-build) still works in this checkout, and Studio can't tell which. So the
  // Pull waits for it to end, or for the owner to Retire it.
  if (!read.ok) return { ok: false, error: "busy", message: `The run files in this checkout can't be read, so it isn't pulled now: ${read.reason}.` };
  const live = summarizeRuns(read);
  if (live.state === "live") {
    const text = `${ws.path}: Loomwright run ${live.run_id ?? "(the run lock is held)"} is live (its run file reads running, or its lanes are out)`;
    return { ok: false, error: "busy", message: `A Loomwright run is live in this checkout, so it isn't pulled now: ${text}. It pulls the base itself before its next item; Retire it first if it is stranded.`, blockers: [{ workspace_id: ws.id, text }] };
  }
  return null;
}

/**
 * The Ready check as the page shows it: a GitHub row that offers Pull while the Pull would refuse (a run is live, a
 * session works in the checkout, the kill switch is engaged) offers none, and says why in place of the offer, so the
 * owner never gets a button that can only be refused. Reads only; the Pull itself checks again on the click.
 */
export function withPullGuard(check: ReadyCheck, ws: ReadyWorkspace, deps: PullDeps): ReadyCheck {
  const row = check.rows.find((r) => r.action !== null); // The only row action is the Pull.
  if (row === undefined) return check;
  const refused = pullRefusedNow(ws, deps);
  if (refused === null || refused.ok) return check;
  const text = `${row.text.replace(PULL_OFFER, "")}${PULL_HELD} ${refused.blockers?.map((b) => b.text).join("; ") ?? refused.message}.`;
  return { ...check, rows: check.rows.map((r) => (r === row ? { ...r, action: null, text } : r)) };
}

/**
 * The owner's Pull: fast-forward `ws`'s local base branch to GitHub's (see the head of this file). Never throws; one
 * pull per workspace at a time. Every ending is recorded as a `ready_pull` event.
 */
export async function guardedPull(ws: ReadyWorkspace, deps: PullDeps): Promise<PullResult> {
  const key = `${deps.store.dataDir}\u0000${ws.id}`;
  if (running.has(key)) return { ok: false, error: "pull_running", message: "a pull of this checkout is already running" };
  running.add(key);
  const base = baseBranchOf(ws.path).branch;
  let result: PullResult;
  try {
    result = await pull(ws, base, deps);
  } catch (err) {
    result = { ok: false, error: "git_refused", message: clip(err instanceof Error ? err.message : String(err)) };
  } finally {
    running.delete(key);
  }
  appendEvent(deps.store, READY_PULL_EVENT, NO_REF, {
    workspace_id: ws.id,
    branch: base,
    state: result.ok ? (result.moved === "none" ? "level" : "pulled") : result.error,
    from: result.ok ? result.from : null,
    to: result.ok ? result.to : null,
    message: result.message,
  }, deps.now().toISOString());
  // No cache to clear: the Ready check caches only GitHub's commit, which a pull doesn't change, and reads the local
  // branch afresh on every read, so the next read (the route's own) already says what is true now.
  return result;
}

async function pull(ws: ReadyWorkspace, base: string, deps: PullDeps): Promise<PullResult> {
  const refused = pullRefusedNow(ws, deps);
  if (refused !== null) return refused;
  if (deps.url === undefined && (ws.repo === null || !REPO.test(ws.repo) || ws.repo.includes(".."))) {
    return { ok: false, error: "no_repo", message: "This folder has no saved GitHub repo, so there is nothing to pull from." };
  }
  const url = deps.url ?? `https://github.com/${ws.repo as string}.git`;
  if (!/^https:\/\//.test(url) && !(deps.allowProtocol === "file" && url.startsWith("file://"))) return { ok: false, error: "fetch_failed", message: "url_refused" };

  // The checkout must be a plain one: `.git` a folder (a linked worktree's `.git` file points elsewhere).
  const gitDir = join(ws.path, ".git");
  let objects: string;
  try {
    if (!statSync(gitDir).isDirectory()) throw new Error("not a folder");
    objects = realpathSync(join(gitDir, "objects"));
  } catch {
    return { ok: false, error: "not_a_checkout", message: `${ws.path} is not a plain git checkout (its .git is not a folder), so Studio doesn't pull it.` };
  }
  const local = committedReads(ws.path).commitOf(`refs/heads/${base}`);
  if (local === undefined) return { ok: false, error: "no_local_branch", message: `This checkout has no local ${base} branch. Loomwright checks it out when a run picks an item.` };

  // 1. GitHub into the kernel's own repository, borrowing the checkout's objects.
  const mirror = pullMirrorOf(deps.store.dataDir, ws.id);
  const root = dirname(mirror);
  mkdirSync(root, { recursive: true, mode: 0o700 });
  const protocols: ("https" | "file")[] = deps.allowProtocol === "file" ? ["https", "file"] : ["https"];
  if (!existsSync(join(mirror, "HEAD"))) {
    const init = await run(["init", "-q", "--bare", mirror], root);
    if (!init.ok) return { ok: false, error: "fetch_failed", message: `Studio couldn't set up its pull folder: ${init.reason}` };
  }
  const alternates = join(mirror, "objects", "info", "alternates");
  const wanted = `${objects}\n`;
  let current = "";
  try {
    current = readRunText(alternates);
  } catch {
    // none yet
  }
  if (current !== wanted) writeFileSync(alternates, wanted);
  const inMirror = (...args: string[]) => ["--git-dir", mirror, ...hardening(protocols), ...args];
  // What the checkout already has, so GitHub sends only the rest.
  await run(inMirror("update-ref", "refs/studio/have", local), root);
  const tracking = `refs/remotes/github/${base}`;
  const fetched = await run(inMirror("fetch", "-q", "--no-tags", "--no-recurse-submodules", "--end-of-options", url, `+refs/heads/${base}:${tracking}`), root, PULL_FETCH_TIMEOUT_MS);
  if (!fetched.ok) return { ok: false, error: "fetch_failed", message: `GitHub's ${base} could not be fetched: ${fetched.reason}.` };
  const remoteOut = await run(inMirror("rev-parse", "--verify", "--quiet", "--end-of-options", `${tracking}^{commit}`), root);
  const remote = remoteOut.stdout.trim();
  if (!remoteOut.ok || !COMMIT_ID.test(remote)) return { ok: false, error: "fetch_failed", message: `GitHub has no branch ${base}.` };
  if (remote === local) return { ok: true, branch: base, from: local, to: remote, moved: "none", message: `Local ${base} already matches GitHub's.` };
  const ancestor = await run(inMirror("merge-base", "--is-ancestor", local, remote), root);
  if (!ancestor.ok) {
    if (ancestor.code === 1) {
      return { ok: false, error: "not_fast_forward", message: `Local ${base} has commits GitHub's doesn't, so a fast-forward pull would refuse. Nothing was changed: those commits are this checkout's own, and only you can say whether to push or drop them.` };
    }
    return { ok: false, error: "git_refused", message: `git couldn't compare local ${base} with GitHub's: ${ancestor.reason}` };
  }

  // 2. Anything may have started while GitHub answered.
  const again = pullRefusedNow(ws, deps);
  if (again !== null) return again;

  // 3. The new commits into the checkout, from the kernel's repository only.
  const inCheckout = (...args: string[]) => ["--git-dir", gitDir, "--work-tree", ws.path, ...hardening(["file"]), "-c", "credential.helper=", ...args];
  const brought = (deps.separateUser ?? workStarter() !== undefined) ? await carryCommits(inMirror("pack-objects", "--revs", "--stdout", "-q"), root, inCheckout("index-pack", "--stdin"), ws.path, remote, local) : await runInCheckout(inCheckout("fetch", "-q", "--no-tags", "--no-recurse-submodules", "--no-write-fetch-head", "--end-of-options", mirror, tracking), ws.path);
  if (!brought.ok) return { ok: false, error: "git_refused", message: `git couldn't bring GitHub's commits into this checkout: ${brought.reason}` };

  // 4. Move the branch.
  const head = checkoutHeadBranch(ws.path);
  if (head !== base) {
    const list = await runInCheckout(inCheckout("worktree", "list", "--porcelain"), ws.path);
    if (!list.ok) return { ok: false, error: "git_refused", message: `git can't list this checkout's worktrees: ${list.reason}` };
    if (list.stdout.split("\n").some((l) => l.trim() === `branch refs/heads/${base}`)) {
      return { ok: false, error: "checked_out_elsewhere", message: `${base} is checked out in another worktree of this checkout, so Studio doesn't move it under that worktree's files.` };
    }
    const moved = await runInCheckout(inCheckout("update-ref", "-m", "studio: fast-forward to GitHub's", `refs/heads/${base}`, remote, local), ws.path);
    if (!moved.ok) return { ok: false, error: "git_refused", message: `git refused to move ${base}: ${moved.reason}` };
    return { ok: true, branch: base, from: local, to: remote, moved: "ref", message: `Local ${base} now matches GitHub's. The checkout is on ${head ?? "a detached HEAD"}, so no file changed.` };
  }
  const filters = await runInCheckout(["--git-dir", gitDir, "config", "--local", "--name-only", "--get-regexp", "^filter\\."], ws.path);
  if (filters.ok && filters.stdout.trim() !== "") {
    const names = [...new Set(filters.stdout.trim().split("\n").map((l) => l.trim()))].slice(0, 3);
    return { ok: false, error: "local_filter", message: `This checkout's own git config sets ${names.join(", ")}, a filter git would run while updating files, and a run session can write that config, so Studio doesn't pull here. A run pulls it itself when it picks an item.` };
  }
  if (!filters.ok && filters.code !== 1) return { ok: false, error: "git_refused", message: `git can't read this checkout's config: ${filters.reason}` };
  const merged = await runInCheckout(inCheckout("merge", "-q", "--ff-only", "--no-stat", "--end-of-options", remote), ws.path);
  if (!merged.ok) return { ok: false, error: "git_refused", message: `git refused the fast-forward, and nothing was changed: ${merged.reason}` };
  return { ok: true, branch: base, from: local, to: remote, moved: "files", message: `Pulled: local ${base} now matches GitHub's.` };
}

/** Tests: forget the running pulls. */
export function clearPullState(): void {
  running.clear();
}
