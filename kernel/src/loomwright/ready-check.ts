// D61: a project page's Ready check. Before the owner starts `/automate` in a saved checkout, one read says what stands
// in the way or will surprise them: the base branch, the branch the checkout is on, how its base branch stands against
// GitHub's, the run files not marked done, and the parallel runs not yet settled. It reports and links, and nothing
// blocks Start (invariant 1: what counts as ready is the owner's). D72 adds one fix in place: a GitHub row that is only
// behind offers the owner's guarded Pull (`action: "pull"`, run by `ready-pull.ts`); this file still only reads.
//
// GitHub is read with `git ls-remote` only, never a fetch in the checkout (a run session can write the checkout's
// `.git/config`, and a fetch there runs what it says: `meta-mirror.ts`). The URL is built from the owner's saved repo,
// never the checkout's `remote.origin.url`; git runs outside any repository (cwd the kernel's mirror root, with
// `GIT_CEILING_DIRECTORIES` above it and `safe.bareRepository=explicit`), https only, with every inherited `GIT_*`
// dropped, no prompt and a timeout. The owner's global git config still applies, so their credential helper reads a
// private repo. Answers are cached per workspace in memory; a read reuses one younger than `REMOTE_MAX_AGE_MS`, and one
// ls-remote per workspace runs at a time (a second caller joins it).
//
// The checkout itself is read through `run-state-checkout.ts`'s committed-object reads: refs and commits, never the
// working tree, so uncommitted changes are not reported (D61 records why).
import { readRunText } from "../fence/read-plain.js";
import { execFile } from "node:child_process";
import { mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { readRunState as readRunStateDefault } from "../automate/run-state.js";
import type { RunStateRead } from "../automate/run-state.js";
import type { Store } from "../store/store.js";
import { laneRunsIn } from "./lane-view.js";
import { metaMirrorRoot } from "./meta-mirror.js";
import { LOOMWRIGHT_CONFIG } from "./required-checks.js";
import { checkoutHasCommit, checkoutHeadBranch, commitsBetween, committedReads } from "./run-state-checkout.js";

/** How long a GitHub answer is reused by a read before it is asked again. */
export const REMOTE_MAX_AGE_MS = 5 * 60_000;
/** How long one `git ls-remote` may take. */
export const LS_REMOTE_TIMEOUT_MS = 30_000;
/** The most run ids a row names. */
const MAX_NAMED_RUNS = 5;
const MAX_REASON = 300;
const REPO = /^[A-Za-z0-9_.-]{1,100}\/[A-Za-z0-9_.-]{1,100}$/;
const COMMIT_ID = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;

/** Whether `method path` is the owner's "Check again" (`POST …/ready-check`): refused to a marked session by the API server. */
export function isReadyRecheck(method: string | undefined, path: string): boolean {
  return method !== undefined && method !== "GET" && method !== "HEAD" && /^\/loomwright\/workspaces\/[^/]+\/ready-check$/.test(path);
}

/** The base branch `main` stands in for when `.supervisor/config.json` pins none. */
export const DEFAULT_BASE_BRANCH = "main";

export type ReadyState = "ok" | "warn" | "unknown";
/** The page tab a row's fix is on. */
export type ReadyFixTab = "queue" | "setup";

export interface ReadyRow {
  readonly id: "base_branch" | "checkout_branch" | "github" | "runs" | "lanes";
  readonly state: ReadyState;
  readonly text: string;
  /** The tab that has this row's fix, or null when there is none to link. */
  readonly fix_tab: ReadyFixTab | null;
  /** D72: the action the row offers in place, or null. `pull`: the owner's guarded fast-forward (`ready-pull.ts`). */
  readonly action: "pull" | null;
}

/** The GitHub row's sentence when it offers Pull; `ready-pull.ts` swaps it for the reason when the Pull would refuse. */
export const PULL_OFFER = " Pull brings it level now; a run also pulls it itself (git pull --ff-only) before it picks an item.";
/** The sentence in its place while the Pull would refuse (a run is live): what will bring it level instead. */
export const PULL_HELD = " A run pulls it itself (git pull --ff-only) before it picks an item. Studio offers no Pull while:";

/** The last GitHub read, as cached. */
export interface RemoteRead {
  readonly checked_at: string;
  /** GitHub's base branch commit; null when the read failed or the branch is not there. */
  readonly commit: string | null;
  /** Why there is no commit, else null. */
  readonly reason: string | null;
}

export interface ReadyCheck {
  readonly workspace_id: number;
  readonly base_branch: string;
  /** Where the base branch came from: the checkout's `.supervisor/config.json`, or the `main` default. */
  readonly base_source: "config" | "default";
  readonly rows: readonly ReadyRow[];
  /** The GitHub read the `github` row is built from; null when none ran (no saved repo, or it is running). */
  readonly remote: RemoteRead | null;
  /** A GitHub read is under way: read again for its answer. */
  readonly remote_running: boolean;
  /** How many rows read `warn` or `unknown`. */
  readonly attention: number;
}

export interface ReadyWorkspace {
  readonly id: number;
  readonly path: string;
  readonly repo: string | null;
}

export interface ReadyDeps {
  readonly store: Store;
  readonly now: () => Date;
  /** Tests: the run-state read. */
  readonly readRunState?: (checkout: string) => RunStateRead;
  /** Tests: the GitHub read (resolves to the commit, or null when the branch is not there; rejects with a reason). */
  readonly lsRemote?: (url: string, branch: string, dataDir: string) => Promise<string | null>;
  /** Tests: the URL instead of `https://github.com/<repo>.git`, and the extra protocol it needs. */
  readonly url?: string;
  readonly allowProtocol?: "file";
}

function clip(text: string): string {
  const one = text.replace(/[\u0000-\u001f\u007f]+/g, " ").trim();
  return one.length > MAX_REASON ? `${one.slice(0, MAX_REASON - 1)}…` : one;
}

/** A plain git branch name, short of git's full rules: no option, range, glob, `.lock`, empty or dotted segment. */
export function isBranchName(name: string): boolean {
  if (name.length === 0 || name.length > 200 || name.startsWith("-") || name.startsWith("/") || name.endsWith("/")) return false;
  if (!/^[A-Za-z0-9._/-]+$/.test(name) || name.includes("..") || name.includes("//") || name.endsWith(".lock") || name.endsWith(".")) return false;
  return name.split("/").every((seg) => seg !== "" && !seg.startsWith("."));
}

/** The base branch: `.supervisor/config.json`'s `base_branch` when it pins a usable one, else `main`. */
export function baseBranchOf(checkout: string): { readonly branch: string; readonly source: "config" | "default"; readonly note: string | null } {
  let text: string;
  try {
    text = readRunText(join(checkout, LOOMWRIGHT_CONFIG));
  } catch {
    return { branch: DEFAULT_BASE_BRANCH, source: "default", note: null };
  }
  let config: unknown;
  try {
    config = JSON.parse(text);
  } catch {
    return { branch: DEFAULT_BASE_BRANCH, source: "default", note: `${LOOMWRIGHT_CONFIG} is not JSON` };
  }
  const raw = typeof config === "object" && config !== null && !Array.isArray(config) ? (config as Record<string, unknown>).base_branch : undefined;
  if (raw === undefined) return { branch: DEFAULT_BASE_BRANCH, source: "default", note: null };
  if (typeof raw !== "string" || !isBranchName(raw.trim())) return { branch: DEFAULT_BASE_BRANCH, source: "default", note: `${LOOMWRIGHT_CONFIG}'s base_branch is not a branch name` };
  return { branch: raw.trim(), source: "config", note: null };
}

// ---- GitHub: `git ls-remote`, cached -----------------------------------------------------------------------------

interface Cached {
  readonly key: string;
  readonly read: RemoteRead;
}
const cache = new Map<string, Cached>();
const inFlight = new Map<string, Promise<RemoteRead>>();

function gitEnv(ceiling: string): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [k, v] of Object.entries(process.env)) if (!k.startsWith("GIT_") && v !== undefined) env[k] = v;
  env.GIT_TERMINAL_PROMPT = "0";
  env.GCM_INTERACTIVE = "never";
  env.GIT_CEILING_DIRECTORIES = ceiling;
  return env;
}

/** `git ls-remote --heads <url> refs/heads/<branch>`, hardened (see the head of this file). */
export function lsRemoteDefault(url: string, branch: string, dataDir: string, allowProtocol?: "file"): Promise<string | null> {
  if (!/^https:\/\//.test(url) && !(allowProtocol === "file" && url.startsWith("file://"))) return Promise.reject(new Error("url_refused"));
  const cwd = metaMirrorRoot(dataDir);
  mkdirSync(cwd, { recursive: true, mode: 0o700 });
  const args = [
    "-c",
    "safe.bareRepository=explicit",
    "-c",
    "protocol.allow=never",
    "-c",
    "protocol.https.allow=always",
    ...(allowProtocol === "file" ? ["-c", "protocol.file.allow=always"] : []),
    "-c",
    "core.hooksPath=/dev/null",
    "ls-remote",
    "--heads",
    "--",
    url,
    `refs/heads/${branch}`,
  ];
  return new Promise((resolve, reject) => {
    execFile("git", args, { cwd, env: gitEnv(dirname(cwd)), timeout: LS_REMOTE_TIMEOUT_MS, maxBuffer: 1024 * 1024, encoding: "utf8" }, (err, stdout, stderr) => {
      if (err !== null) {
        const killed = (err as { killed?: boolean }).killed === true;
        const first = `${stderr ?? ""}`.split("\n").map((l) => l.trim()).find((l) => l !== "") ?? err.message;
        reject(new Error(killed ? `timed out after ${Math.round(LS_REMOTE_TIMEOUT_MS / 1000)} s` : first));
        return;
      }
      for (const line of stdout.split("\n")) {
        const [sha, ref] = line.split("\t");
        if (ref === `refs/heads/${branch}` && sha !== undefined && COMMIT_ID.test(sha)) {
          resolve(sha);
          return;
        }
      }
      resolve(null);
    });
  });
}

function cacheKey(dataDir: string, id: number): string {
  return `${dataDir}\u0000${id}`;
}

/** Start (or join) a GitHub read of `branch` for `workspace`; null when there is no saved repo to read. */
function startRemote(workspace: ReadyWorkspace, branch: string, deps: ReadyDeps): Promise<RemoteRead> | null {
  const repo = workspace.repo;
  if (deps.url === undefined && (repo === null || !REPO.test(repo) || repo.includes(".."))) return null;
  const url = deps.url ?? `https://github.com/${repo as string}.git`;
  const id = cacheKey(deps.store.dataDir, workspace.id);
  const running = inFlight.get(id);
  if (running !== undefined) return running;
  const key = `${url}\u0000${branch}`;
  const ls = deps.lsRemote ?? ((u: string, b: string, d: string) => lsRemoteDefault(u, b, d, deps.allowProtocol));
  const done = ls(url, branch, deps.store.dataDir)
    .then((commit): RemoteRead => ({ checked_at: deps.now().toISOString(), commit, reason: commit === null ? `GitHub has no branch ${branch}` : null }))
    .catch((err: unknown): RemoteRead => ({ checked_at: deps.now().toISOString(), commit: null, reason: clip(err instanceof Error ? err.message : String(err)) }))
    .then((read) => {
      cache.set(id, { key, read });
      return read;
    })
    .finally(() => inFlight.delete(id));
  inFlight.set(id, done);
  return done;
}

/** Tests: forget every cached GitHub read. */
export function clearReadyCache(): void {
  cache.clear();
  inFlight.clear();
}

// ---- The rows ----------------------------------------------------------------------------------------------------

function githubRow(workspace: ReadyWorkspace, branch: string, remote: RemoteRead | null, running: boolean): ReadyRow {
  const row = (state: ReadyState, text: string, action: "pull" | null = null): ReadyRow => ({ id: "github", state, text, fix_tab: null, action });
  if (workspace.repo === null) return row("unknown", "This folder has no saved GitHub repo, so it can't be compared with GitHub.");
  if (remote === null) return row("unknown", running ? `Asking GitHub for ${branch}…` : `GitHub's ${branch} has not been read yet.`);
  if (remote.commit === null) return row("unknown", `GitHub's ${branch} could not be read: ${remote.reason ?? "no answer"}.`);
  const local = committedReads(workspace.path).commitOf(`refs/heads/${branch}`);
  if (local === undefined) return row("warn", `This checkout has no local ${branch} branch. Loomwright checks it out when a run picks an item.`);
  if (local === remote.commit) return row("ok", `Local ${branch} matches GitHub's.`);
  const pulled = PULL_OFFER;
  if (!checkoutHasCommit(workspace.path, remote.commit)) {
    return row("warn", `Local ${branch} is behind GitHub's: GitHub has commits this checkout hasn't fetched, so the lists on this page may be out of date.${pulled}`, "pull");
  }
  const behind = commitsBetween(workspace.path, local, remote.commit);
  const ahead = commitsBetween(workspace.path, remote.commit, local);
  if (behind === undefined || ahead === undefined) return row("unknown", `Local ${branch} differs from GitHub's, and git can't say by how much.`);
  if (behind > 0 && ahead > 0) return row("warn", `Local ${branch} and GitHub's have split: ${behind} commit${behind === 1 ? "" : "s"} behind and ${ahead} ahead. A fast-forward pull will refuse, so Studio offers none: the ${ahead} local commit${ahead === 1 ? " is" : "s are"} this checkout's own, and whether to push or drop ${ahead === 1 ? "it" : "them"} is yours.`);
  if (behind > 0) return row("warn", `Local ${branch} is ${behind} commit${behind === 1 ? "" : "s"} behind GitHub's.${pulled}`, "pull");
  return row("warn", `Local ${branch} is ${ahead} commit${ahead === 1 ? "" : "s"} ahead of GitHub's: they are not on GitHub. Studio never pushes a base branch, so pushing them is yours.`);
}

function runsRow(read: RunStateRead): ReadyRow {
  const row = (state: ReadyState, text: string): ReadyRow => ({ id: "runs", state, text, fix_tab: state === "ok" ? null : "queue", action: null });
  if (!read.ok) return row("unknown", `Loomwright's run files can't be read (${clip(read.reason)}).`);
  // D138: a lane's own run file is its parent's (`lane_of`, Loomwright's resume rule): never a run a new run resumes.
  const open = read.runs.filter((r) => r.status !== "done" && r.lane_of === undefined);
  if (open.length === 0 && !read.lock.held) return row("ok", "No run is open.");
  const named = open.slice(0, MAX_NAMED_RUNS).map((r) => `${r.run_id} (${r.status})`);
  const more = open.length > MAX_NAMED_RUNS ? ` and ${open.length - MAX_NAMED_RUNS} more` : "";
  const lock = read.lock.held ? `The run lock is held${read.lock.pid === null ? "" : ` by pid ${read.lock.pid}`}. ` : "";
  const runs = open.length === 0 ? "" : `${open.length} run${open.length === 1 ? " is" : "s are"} not marked done: ${named.join(", ")}${more}. A new run may resume ${open.length === 1 ? "it" : "one"} first.`;
  return row("warn", `${lock}${runs}`.trim());
}

function lanesRow(store: Store, checkout: string): ReadyRow {
  const open = laneRunsIn(store, checkout).filter((r) => r.settled_at === null);
  if (open.length === 0) return { id: "lanes", state: "ok", text: "No parallel run is still out.", fix_tab: null, action: null };
  return { id: "lanes", state: "warn", text: `${open.length} parallel run${open.length === 1 ? " is" : "s are"} not settled yet.`, fix_tab: "queue", action: null };
}

function branchRow(checkout: string, base: string): ReadyRow {
  const head = checkoutHeadBranch(checkout);
  const row = (state: ReadyState, text: string): ReadyRow => ({ id: "checkout_branch", state, text, fix_tab: null, action: null });
  if (head === undefined) return row("unknown", "git can't say which branch this checkout is on.");
  if (head === null) return row("warn", `This checkout's HEAD is detached, not on ${base}.`);
  if (head === base) return row("ok", `This checkout is on ${base}.`);
  return row("warn", `This checkout is on ${head}, not ${base}. Loomwright checks out ${base} when a run picks an item; uncommitted work here can stop it.`);
}

/**
 * The Ready check of `workspace`. `recheck` reads GitHub again now; otherwise a cached answer younger than
 * `REMOTE_MAX_AGE_MS` is reused and an older (or missing) one is read again in the background (`remote_running`).
 * Never throws.
 */
export function readyCheck(workspace: ReadyWorkspace, deps: ReadyDeps, recheck = false): ReadyCheck {
  const base = baseBranchOf(workspace.path);
  const id = cacheKey(deps.store.dataDir, workspace.id);
  const url = deps.url ?? (workspace.repo === null ? "" : `https://github.com/${workspace.repo}.git`);
  const held = cache.get(id);
  const cached = held !== undefined && held.key === `${url}\u0000${base.branch}` ? held.read : null;
  const fresh = cached !== null && deps.now().getTime() - Date.parse(cached.checked_at) < REMOTE_MAX_AGE_MS;
  let running = inFlight.has(id);
  if (!running && (recheck || !fresh)) {
    const started = startRemote(workspace, base.branch, deps);
    if (started !== null) {
      started.catch(() => undefined);
      running = true;
    }
  }
  const remote = running && recheck ? null : cached;
  const baseRow: ReadyRow = {
    id: "base_branch",
    state: base.note === null ? "ok" : "warn",
    text:
      base.source === "config"
        ? `Base branch ${base.branch}, from ${LOOMWRIGHT_CONFIG}.`
        : `Base branch ${base.branch}: ${base.note ?? `${LOOMWRIGHT_CONFIG} pins none`}, so ${DEFAULT_BASE_BRANCH} is used.`,
    fix_tab: base.note === null ? null : "setup",
    action: null,
  };
  let runs: RunStateRead;
  try {
    runs = (deps.readRunState ?? readRunStateDefault)(workspace.path);
  } catch (err) {
    runs = { ok: false, reason: err instanceof Error ? err.message : String(err) };
  }
  const rows: ReadyRow[] = [baseRow, branchRow(workspace.path, base.branch), githubRow(workspace, base.branch, remote, running), runsRow(runs), lanesRow(deps.store, workspace.path)];
  return {
    workspace_id: workspace.id,
    base_branch: base.branch,
    base_source: base.source,
    rows,
    remote,
    remote_running: running,
    attention: rows.filter((r) => r.state !== "ok").length,
  };
}
