// 28r: the kernel's own mirror of each saved workspace's Loomwright meta branch, fetched when the owner refreshes.
//
// Before 28r the Automate runs tab read the meta branch only at `refs/remotes/origin/<branch>` in the checkout, "as the
// checkout last fetched it", and the kernel never fetched. A plan doc pushed to the meta branch from another session
// stayed missing until someone ran `git fetch` in the checkout (2026-12-06, workspace 3). The kernel can't fetch in the
// checkout: a run session can write it, and `git fetch` there runs that repository's config (`core.sshCommand`,
// credential helpers, the `reference-transaction` hook), so a kernel fetch would run what a session wrote.
//
// So the kernel fetches into a bare repository it owns, in the data dir (no session's file tools write there):
// `<data dir>/loomwright-meta/<workspace_id>.git`. Only `+refs/heads/<branch>:refs/heads/<branch>` is fetched,
// `--depth=1 --no-tags`, from `https://github.com/<repo>.git`, `<repo>` being the owner's saved repo
// (`saved_workspaces.repo`), never the checkout's `remote.origin.url`. The branch name is the one the checkout's
// `.gitignore` names (`metaBranchOf`, validated by `isMetaBranchName`), as the read has always taken it.
//
// The fetch is hardened: `git --git-dir <mirror>` (never `-C` the checkout), `protocol.allow=never` with only https
// allowed, `core.hooksPath=/dev/null`, every inherited `GIT_*` variable dropped, `GIT_TERMINAL_PROMPT=0`, async with a
// timeout. The owner's global and system git config still apply, so the owner's own credential helper authenticates a
// private repo; a run session can't write those files (`writeTargetInGitConfig`). One fetch per workspace at a time: a
// second call joins the first. Every attempt is recorded in `<data dir>/loomwright-meta/<workspace_id>.json`.
//
// The reads (`metaReadOf`) take the mirror when it holds the branch, else the checkout's refs as before, and say which
// and when, so the page can show how fresh the meta branch it lists is. A workspace with no repo or no meta branch
// reads exactly as before (invariant 5).
import { readRunText } from "../fence/read-plain.js";
import { execFile } from "node:child_process";
import { existsSync, mkdirSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { isMetaBranchName, metaBranchOf, readMetaBranch, readMirroredMetaBranch } from "./run-state-checkout.js";
import type { MetaBranchRead } from "./run-state-checkout.js";

/** How long one fetch may take before it is stopped. */
export const META_FETCH_TIMEOUT_MS = 60_000;
/** The most of git's error text kept as a fetch's reason. */
const MAX_REASON = 300;
/** A saved repo the mirror's URL is built from: `owner/name`, GitHub's characters only. */
const REPO = /^[A-Za-z0-9_.-]{1,100}\/[A-Za-z0-9_.-]{1,100}$/;
const COMMIT_ID = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;

/** The mirror's folder under the data dir. */
export function metaMirrorRoot(dataDir: string): string {
  return join(dataDir, "loomwright-meta");
}

/** Workspace `workspaceId`'s bare mirror. */
export function metaMirrorDir(dataDir: string, workspaceId: number): string {
  return join(metaMirrorRoot(dataDir), `${workspaceId}.git`);
}

function stateFile(dataDir: string, workspaceId: number): string {
  return join(metaMirrorRoot(dataDir), `${workspaceId}.json`);
}

/** The last fetch attempt and the last one that landed, as recorded. */
export interface MetaMirrorState {
  readonly branch: string;
  readonly last_attempt_at: string;
  readonly last_ok: boolean;
  /** The last failed attempt's reason, else null. */
  readonly last_reason: string | null;
  /** When a fetch last landed, and the commit it brought; null before the first. */
  readonly fetched_at: string | null;
  readonly commit: string | null;
}

/** The recorded state, or `undefined` (never fetched, or a file that doesn't read as one). */
export function readMetaMirrorState(dataDir: string, workspaceId: number): MetaMirrorState | undefined {
  let raw: unknown;
  try {
    raw = JSON.parse(readRunText(stateFile(dataDir, workspaceId)));
  } catch {
    return undefined;
  }
  if (typeof raw !== "object" || raw === null) return undefined;
  const r = raw as Record<string, unknown>;
  const str = (v: unknown): string | null => (typeof v === "string" && v.length <= 400 ? v : null);
  if (typeof r.branch !== "string" || !isMetaBranchName(r.branch) || str(r.last_attempt_at) === null || typeof r.last_ok !== "boolean") return undefined;
  const commit = str(r.commit);
  return {
    branch: r.branch,
    last_attempt_at: r.last_attempt_at as string,
    last_ok: r.last_ok,
    last_reason: str(r.last_reason),
    fetched_at: str(r.fetched_at),
    commit: commit !== null && COMMIT_ID.test(commit) ? commit : null,
  };
}

function writeState(dataDir: string, workspaceId: number, state: MetaMirrorState): void {
  const path = stateFile(dataDir, workspaceId);
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(state, null, 2)}\n`, { mode: 0o600 });
  renameSync(tmp, path);
}

/** What one fetch answered. */
export type MetaFetchAnswer = { readonly ok: true; readonly branch: string; readonly commit: string; readonly fetched_at: string } | { readonly ok: false; readonly branch: string | null; readonly reason: string };

export interface MetaFetchInput {
  readonly dataDir: string;
  readonly workspace: { readonly id: number; readonly path: string; readonly repo: string | null };
  readonly now: () => Date;
  /** Tests only: the URL to fetch instead of `https://github.com/<repo>.git`, and the extra protocol it needs. */
  readonly url?: string;
  readonly allowProtocol?: "file";
  readonly timeoutMs?: number;
}

/** The environment a mirror git call runs in: the kernel's own, with every `GIT_*` dropped, and never a prompt. */
function gitEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [k, v] of Object.entries(process.env)) if (!k.startsWith("GIT_") && v !== undefined) env[k] = v;
  env.GIT_TERMINAL_PROMPT = "0";
  env.GCM_INTERACTIVE = "never";
  return env;
}

function git(args: readonly string[], timeoutMs: number): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile("git", [...args], { env: gitEnv(), timeout: timeoutMs, maxBuffer: 4 * 1024 * 1024, encoding: "utf8" }, (err, stdout, stderr) => {
      if (err !== null) {
        const killed = (err as { killed?: boolean }).killed === true;
        const first = `${stderr ?? ""}`.split("\n").map((l) => l.trim()).find((l) => l !== "") ?? err.message;
        reject(new Error(killed ? `timed out after ${Math.round(timeoutMs / 1000)} s` : first));
      } else resolve(stdout);
    });
  });
}

function clip(text: string): string {
  const one = text.replace(/[\u0000-\u001f\u007f]+/g, " ").trim();
  return one.length > MAX_REASON ? `${one.slice(0, MAX_REASON - 1)}…` : one;
}

const inFlight = new Map<string, Promise<MetaFetchAnswer>>();

/**
 * Fetch workspace `workspace`'s meta branch into its mirror. `null` when there is nothing to fetch (no meta branch
 * named, or no saved repo): the page reads the checkout's refs as before. Never throws; a failure is recorded and
 * answered, and the earlier mirror is left as it was.
 */
export function fetchMetaMirror(input: MetaFetchInput): Promise<MetaFetchAnswer> | null {
  const { dataDir, workspace } = input;
  if (!workspace.path.startsWith("/")) return null;
  const branch = metaBranchOf(workspace.path);
  if (branch === undefined) return null;
  const repo = workspace.repo;
  if (input.url === undefined && (repo === null || !REPO.test(repo) || repo.includes(".."))) return null;
  const url = input.url ?? `https://github.com/${repo as string}.git`;
  const key = `${dataDir}\u0000${workspace.id}`;
  const running = inFlight.get(key);
  if (running !== undefined) return running;
  const done = runFetch(input, branch, url).finally(() => inFlight.delete(key));
  inFlight.set(key, done);
  return done;
}

async function runFetch(input: MetaFetchInput, branch: string, url: string): Promise<MetaFetchAnswer> {
  const { dataDir, workspace } = input;
  const timeoutMs = input.timeoutMs ?? META_FETCH_TIMEOUT_MS;
  const dir = metaMirrorDir(dataDir, workspace.id);
  const before = readMetaMirrorState(dataDir, workspace.id);
  const attemptAt = input.now().toISOString();
  const fail = (reason: string): MetaFetchAnswer => {
    try {
      mkdirSync(metaMirrorRoot(dataDir), { recursive: true, mode: 0o700 });
      writeState(dataDir, workspace.id, {
        branch,
        last_attempt_at: attemptAt,
        last_ok: false,
        last_reason: reason,
        fetched_at: before?.branch === branch ? before.fetched_at : null,
        commit: before?.branch === branch ? before.commit : null,
      });
    } catch {
      // The answer still says why; only the record is lost.
    }
    return { ok: false, branch, reason };
  };
  if (!/^https:\/\//.test(url) && !(input.allowProtocol === "file" && url.startsWith("file://"))) return fail("url_refused");
  const hardened = [
    "--git-dir",
    dir,
    "-c",
    "safe.bareRepository=explicit",
    "-c",
    "protocol.allow=never",
    "-c",
    "protocol.https.allow=always",
    ...(input.allowProtocol === "file" ? ["-c", "protocol.file.allow=always"] : []),
    "-c",
    "core.hooksPath=/dev/null",
  ];
  try {
    mkdirSync(metaMirrorRoot(dataDir), { recursive: true, mode: 0o700 });
    if (!existsSync(join(dir, "HEAD"))) await git(["init", "--bare", "--quiet", "--", dir], timeoutMs);
  } catch (err) {
    return fail(`mirror_unwritable: ${clip(err instanceof Error ? err.message : String(err))}`);
  }
  try {
    await git([...hardened, "fetch", "--quiet", "--no-tags", "--no-write-fetch-head", "--depth=1", "--", url, `+refs/heads/${branch}:refs/heads/${branch}`], timeoutMs);
  } catch (err) {
    return fail(`fetch_failed: ${clip(err instanceof Error ? err.message : String(err))}`);
  }
  let commit: string;
  try {
    commit = (await git([...hardened, "rev-parse", "--verify", "--quiet", "--end-of-options", `refs/heads/${branch}^{commit}`], timeoutMs)).trim();
  } catch {
    return fail("fetch_failed: the fetched branch names no commit");
  }
  if (!COMMIT_ID.test(commit)) return fail("fetch_failed: the fetched branch names no commit");
  try {
    writeState(dataDir, workspace.id, { branch, last_attempt_at: attemptAt, last_ok: true, last_reason: null, fetched_at: attemptAt, commit });
  } catch {
    // The mirror holds the branch; the next read still finds it.
  }
  return { ok: true, branch, commit, fetched_at: attemptAt };
}

/** Where the page's meta branch was read, and how fresh it is. */
export interface MetaFreshness {
  /** `mirror`: the kernel's own fetch; `checkout`: the checkout's refs, as it last fetched them. */
  readonly source: "mirror" | "checkout";
  /** When the mirror's copy was fetched (`mirror` only), else null. */
  readonly fetched_at: string | null;
  /** The last fetch attempt, when one failed after the copy read (its time and reason), else null. */
  readonly last_failure: { readonly at: string; readonly reason: string } | null;
}

/**
 * The meta branch the automate-runs and run-detail routes read for `workspace`: the mirror when it holds the branch
 * the checkout names, else the checkout's refs. `read` is `undefined` (and `freshness` null) when the checkout names
 * no meta branch.
 */
export function metaReadOf(dataDir: string, workspace: { readonly id: number; readonly path: string }): { readonly read: MetaBranchRead | undefined; readonly freshness: MetaFreshness | null } {
  if (!workspace.path.startsWith("/")) return { read: undefined, freshness: null };
  const branch = metaBranchOf(workspace.path);
  if (branch === undefined) return { read: undefined, freshness: null };
  const state = readMetaMirrorState(dataDir, workspace.id);
  const forBranch = state !== undefined && state.branch === branch ? state : undefined;
  const lastFailure = forBranch !== undefined && !forBranch.last_ok ? { at: forBranch.last_attempt_at, reason: forBranch.last_reason ?? "fetch_failed" } : null;
  const dir = metaMirrorDir(dataDir, workspace.id);
  if (existsSync(join(dir, "HEAD"))) {
    const mirrored = readMirroredMetaBranch(dir, branch);
    if (mirrored.ok) return { read: mirrored, freshness: { source: "mirror", fetched_at: forBranch?.fetched_at ?? null, last_failure: lastFailure } };
  }
  return { read: readMetaBranch(workspace.path), freshness: { source: "checkout", fetched_at: null, last_failure: lastFailure } };
}
