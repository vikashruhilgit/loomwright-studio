// The GitHub token a live, write-granted session holds (phase 8 item 04, D39).
// Mechanism only (invariant 1): which sessions qualify is decided by the manager
// from the playbook's `mode`, the agent's `github: write` grant and the owner's
// settings; this module mints, stores, renews and removes the token.
//
// Why a file, not `GH_TOKEN`: a running process's environment cannot change, so
// a `GH_TOKEN` set at spawn would go stale at the token's one-hour expiry. The
// token instead lives in a 0600 file in a 0700 per-session directory
// (`<dataDir>/session-github/session-<id>/`), which the session reaches two ways:
//
//   - `gh` reads `GH_CONFIG_DIR/hosts.yml` (`<dir>/gh/hosts.yml`, an `oauth_token`);
//   - `git` asks an env-scoped credential helper (`GIT_CONFIG_COUNT` and its
//     `GIT_CONFIG_KEY_n`/`GIT_CONFIG_VALUE_n`) that prints `<dir>/token` for
//     `github.com`.
//
// A re-mint, a little before the token's expiry, rewrites both files in place
// (a temp file and a rename, so a reader sees the old token or the new one,
// never half of one). No `GH_TOKEN` is ever set.
//
// When the session ends (D88): a stopped or abandoned session's directory is
// removed at once (`release`). Any other end `retire`s it: a process the
// session started may legitimately outlive it (Loomwright's merge watcher waits
// for a parked PR), and it inherited this directory's path in its environment.
// So the directory, and its renewal, stay while some process still carries
// `GH_CONFIG_DIR=<dir>/gh` (the `holders` probe), or one of the processes the
// manager found in the session's recorded tool groups when it ended is still
// alive with the same start time (`retire`'s `tracked`: macOS hides the
// environment of an Apple platform binary such as `/bin/bash` from `ps -E`,
// captured on macOS 26.6.2 in `docs/evidence/d88-ps-env-platform-binary-2026-12-13.md`,
// so the environment alone would miss a helper run by it).
// Both are read again every `GITHUB_TOKEN_HOLDER_RECHECK_MS`; the directory
// goes once neither finds anything or both probes fail.
//
// No new process is ever handed the path: only one that already had it keeps
// it, with the same down-scoped token for the same repos. The kill switch
// (`releaseRetired`) removes every retired directory at once. `sweep`, at a
// kernel start, removes what a dead kernel left, except a directory a live
// process still carries, which it adopts as retired and re-mints from the
// repos the directory records (`repos.json`).
//
// The token is never in an event, a log, a row or an error message: it exists
// in memory here and in those two files. An error's text carries only the
// minter's `error`/`message` (cut), which describe a failure and hold no token.
//
// Dependency-light on purpose: `./types.js` (the error), node's fs and the
// store's `prepare` for the playbook's repos. It never imports `manager.ts`.
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Store } from "../store/store.js";
import { SessionError } from "./types.js";
import type { CancelTimer, ProcessTable } from "./types.js";

/** How long before a token's `expires_at` the kernel mints a fresh one. */
export const GITHUB_TOKEN_REMINT_MARGIN_MS = 5 * 60_000;

/** A failed re-mint (or one that left less than this) is tried again after this long, so a failure never spins. */
export const GITHUB_TOKEN_REMINT_RETRY_MS = 30_000;

/** How often a retired session's directory checks whether a process still carries it (D88). */
export const GITHUB_TOKEN_HOLDER_RECHECK_MS = 60_000;

/** The longest delay `setTimeout` accepts (a signed 32-bit count of ms); longer fires after 1 ms. */
const MAX_TIMER_MS = 2 ** 31 - 1;

/** The directory under the Studio data dir that holds one `session-<id>` directory per live, write-granted session. */
export const GITHUB_SESSION_DIR = "session-github";

/** The longest `detail` a refusal carries. */
const MAX_DETAIL_CHARS = 200;

/**
 * What the port answers: a token and the ISO instant it expires, or a failure
 * (`error` a stable code, `message` its text). The shape of item 03's
 * `mintSessionToken(repos)` result.
 */
export type SessionTokenMintResult =
  | { readonly ok: true; readonly token: string; readonly expires_at: string }
  | { readonly ok: false; readonly error: string; readonly message: string };

/**
 * The port that mints a session's down-scoped GitHub token for `repos`
 * (`owner/name` names). Item 03 provides the function; this item defines the
 * port and wires none, so with no minter every live, write-granted session is
 * refused `github_token_unavailable` (fail closed). A throw is a failed mint.
 */
export type SessionTokenMint = (repos: readonly string[]) => SessionTokenMintResult | Promise<SessionTokenMintResult>;

/**
 * A session start or resume refused `github_token_unavailable`: no token could
 * be had for a live, write-granted session. `detail` is the short reason the
 * refusal event carries (`no_minter`, `no_repos`, `mint_failed: …`); it never
 * holds a token.
 */
export class GithubTokenUnavailableError extends SessionError {
  readonly detail: string;

  constructor(detail: string) {
    super("github_token_unavailable", `no GitHub token for this live session: ${detail}`);
    this.name = "GithubTokenUnavailableError";
    this.detail = detail;
  }
}

/** A minted token held in memory until it is installed (never logged, never in an error). */
export interface MintedGithubToken {
  readonly token: string;
  readonly expiresAtMs: number;
  readonly repos: readonly string[];
}

/** An installation token: `ghs_…`, a fine-grained or classic token. Anything else is refused before it reaches a YAML file or a shell. */
const TOKEN_SHAPE = /^[A-Za-z0-9_.-]{8,512}$/;

/** An `owner/name` repo, as a poll spec stores it. */
const REPO_SHAPE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;

function cut(text: string): string {
  return text.length > MAX_DETAIL_CHARS ? `${text.slice(0, MAX_DETAIL_CHARS)}…` : text;
}

function problemOf(err: unknown): string {
  return cut(err instanceof Error ? err.message : String(err));
}

/**
 * The repos the playbook `playbook` works on: the repos its linked poll
 * trigger's spec names (`triggers.playbook` = its slug, owned by its agent, the
 * first by id, as `linkedTriggerOf` reads it; a `jira.issues` or `clickup.tasks`
 * poll names none), then its own `target_repo` (migration 25) when it is not
 * already among them, compared case-insensitively. `[]` when it has neither (or
 * the spec cannot be read): the caller refuses `no_repos`.
 */
export function playbookRepos(store: Store, playbook: number): readonly string[] {
  const row = store
    .prepare<[number], { kind: string | null; spec_json: string | null; target_repo: string | null }>(
      `SELECT t.kind AS kind, t.spec_json AS spec_json, p.target_repo AS target_repo
         FROM playbooks p LEFT JOIN triggers t ON t.playbook = p.slug AND t.owning_agent = p.owning_agent
        WHERE p.id = ? ORDER BY t.id LIMIT 1`,
    )
    .get(playbook);
  if (row === undefined) return [];
  const repos = polledRepoNames(row.kind, row.spec_json);
  if (row.target_repo !== null && REPO_SHAPE.test(row.target_repo) && !repos.some((r) => r.toLowerCase() === row.target_repo?.toLowerCase())) repos.push(row.target_repo);
  return repos;
}

/** The `owner/name` repos a poll trigger's stored spec names, deduplicated; none for another kind of trigger or a spec that cannot be read. */
function polledRepoNames(kind: string | null, specJson: string | null): string[] {
  if (kind !== "poll" || specJson === null) return [];
  try {
    const repos = (JSON.parse(specJson) as { repos?: unknown }).repos;
    if (!Array.isArray(repos)) return [];
    return [...new Set(repos.filter((r): r is string => typeof r === "string" && REPO_SHAPE.test(r)))];
  } catch {
    return [];
  }
}

/** `text` in single quotes, for a POSIX shell. */
function shellQuote(text: string): string {
  return `'${text.replace(/'/g, `'\\''`)}'`;
}

/**
 * The env additions of a session whose token directory is `dir`: `gh`'s config
 * dir, no terminal prompt, and an env-scoped git credential helper (the
 * `credential.helper` list reset to empty, then one helper that prints the
 * token file for `github.com` only). Never `GH_TOKEN`. Probed with gh 2.102.0
 * and git 2.55.0 (docs/OPEN_QUESTIONS.md).
 */
export function githubSessionEnv(dir: string): Record<string, string> {
  const helper =
    `!f() { test "$1" = get || exit 0; ok=; while IFS= read -r l; do test "$l" = host=github.com && ok=1; done; ` +
    `test -n "$ok" || exit 0; echo username=x-access-token; printf 'password=%s\\n' "$(cat ${shellQuote(join(dir, "token"))})"; }; f`;
  return {
    GH_CONFIG_DIR: join(dir, "gh"),
    GIT_TERMINAL_PROMPT: "0",
    GIT_CONFIG_COUNT: "2",
    GIT_CONFIG_KEY_0: "credential.helper",
    GIT_CONFIG_VALUE_0: "",
    GIT_CONFIG_KEY_1: "credential.helper",
    GIT_CONFIG_VALUE_1: helper,
  };
}

/** Write `content` to `path` through a temp file and a rename (mode 0600). */
function writeAtomic(path: string, content: string, nonce: string): void {
  const temp = `${path}.${nonce}.tmp`;
  try {
    writeFileSync(temp, content, { mode: 0o600 });
    chmodSync(temp, 0o600);
    renameSync(temp, path);
  } catch (err) {
    removeTree(temp);
    throw err;
  }
}

/** Remove a file or directory tree; a path that is not there is fine. */
function removeTree(path: string): void {
  rmSync(path, { recursive: true, force: true });
}

/** Both files a token lives in: `<dir>/token` and `<dir>/gh/hosts.yml`. */
function writeTokenFiles(dir: string, token: string, nonce: string): void {
  writeAtomic(join(dir, "token"), token, nonce);
  writeAtomic(join(dir, "gh", "hosts.yml"), `github.com:\n    oauth_token: ${token}\n    user: x-access-token\n    git_protocol: https\n`, nonce);
}

/** The non-secret record of the repos a directory's token is minted for, so a restarted kernel can renew a directory it adopts. */
const REPOS_FILE = "repos.json";

/** The repos `dir` records, or `undefined` when the file is missing or unreadable. */
function readRepos(dir: string): readonly string[] | undefined {
  try {
    const repos = JSON.parse(readFileSync(join(dir, REPOS_FILE), "utf8")) as unknown;
    if (!Array.isArray(repos) || repos.length === 0 || !repos.every((r) => typeof r === "string" && REPO_SHAPE.test(r))) return undefined;
    return repos as string[];
  } catch {
    return undefined;
  }
}

/** One installed directory: its session, path, repos, renewal timer, whether it ended, and (once retired) its holder recheck. */
interface Entry {
  readonly id: number;
  readonly dir: string;
  readonly repos: readonly string[];
  expiresAtMs: number;
  cancel: CancelTimer | undefined;
  closed: boolean;
  /** The session ended but a process still carries the directory (D88). */
  retired: boolean;
  recheck: CancelTimer | undefined;
  /** The processes `retire` was given, pruned to the ones still alive at each check. */
  tracked: readonly TrackedProcess[];
}

/** The pids that still carry `GH_CONFIG_DIR=<ghDir>`. Rejects when it cannot tell. */
export type GithubTokenHolders = (ghDir: string) => Promise<readonly number[]>;

/** A process an ended session left running, known by pid and start time (so a reused pid never counts). */
export interface TrackedProcess {
  readonly pid: number;
  readonly startedAtMs: number;
}

export interface GithubSessionAuthDeps {
  readonly dataDir: string;
  /** Absent: no token can be minted, so every `mint` is refused `no_minter`. */
  readonly mint: SessionTokenMint | undefined;
  readonly now: () => Date;
  readonly schedule: (fn: () => void, ms: number) => CancelTimer;
  /** Absent (with `snapshot`): nothing outlives its session, so `retire` is `release`. */
  readonly holders?: GithubTokenHolders;
  /** Every process on the host, to see whether a tracked one still runs. Rejects when it cannot tell. */
  readonly snapshot?: () => Promise<ProcessTable>;
  /**
   * Whether the kill switch is engaged (D88): while it is, nothing is kept for
   * an ended session. A retire releases at once, a retired directory goes at
   * its next check or renewal, and a sweep adopts nothing. Absent: never engaged.
   */
  readonly killSwitchEngaged?: () => boolean;
  /**
   * Whether session `id` would still be given a token now (its playbook live,
   * its agent's GitHub write grant held): a retired directory whose session
   * lost it goes at its next check or renewal, and a sweep adopts none. Absent:
   * always.
   */
  readonly stillGranted?: (id: number) => boolean;
}

/** A `session-<id>` directory, or `session-<id>-<n>` for a later install of the same session while an earlier one is retired. */
const SESSION_DIR_NAME = /^session-(\d+)(?:-(\d+))?$/;

/**
 * The token lifecycle of the live, write-granted sessions of one manager.
 * Every path a directory takes (D88):
 *
 * - `install`: a start or resume writes a fresh directory and arms its renewal.
 *   It is `session-<id>`, or `session-<id>-<n>` when an earlier install of the
 *   same session is still retired or still on disk, so a resume never touches
 *   a directory a helper still holds, whatever repos the resume is minted for.
 *   A second install while the first is live replaces it (released first).
 * - Renewal (`#remint`): rewrites the token in place while live or retired;
 *   a retired one found with the kill switch engaged, or whose session is no
 *   longer granted (`stillGranted`: the playbook left `live` or the agent's
 *   write grant was revoked), is released instead.
 * - The session ends `stopped`: `release` (removed now). It is abandoned:
 *   `releaseSession` removes every directory it has, retired ones included.
 * - Any other end: `retire`. With no probe wired, the kill switch engaged or
 *   the grant gone, that is `release`. Otherwise the directory is checked now
 *   and every `GITHUB_TOKEN_HOLDER_RECHECK_MS`, and released at the first
 *   check that finds no holder, both probes failed, the kill switch engaged,
 *   or the grant gone.
 * - The kill switch (`releaseRetired`): every retired directory goes now. A
 *   session that retires later, during or after the same stop, is released by
 *   `retire`'s own kill-switch check.
 * - `sweep` (kernel start): a directory no entry owns is removed, unless a
 *   live process carries it, it records its repos, a minter is wired, the
 *   kill switch is not engaged and its session is still granted. Then it is
 *   adopted as retired and renewed now.
 * - A failed install removes its partial directory; a failed removal is left
 *   for the next sweep (the token expires within the hour).
 */
export class GithubSessionAuth {
  readonly #deps: GithubSessionAuthDeps;
  /** The installed, not yet ended directory of each session. */
  readonly #live = new Map<number, Entry>();
  /** The directories of ended sessions that a process still holds. */
  readonly #retired = new Set<Entry>();
  #nonce = 0;

  constructor(deps: GithubSessionAuthDeps) {
    this.#deps = deps;
  }

  /** The directory session `id`'s current install uses, or `undefined` when it has none. */
  dirOf(id: number): string | undefined {
    return this.#live.get(id)?.dir;
  }

  /**
   * Mint a token for playbook `playbook`'s repos. Throws
   * `GithubTokenUnavailableError` for anything that leaves no usable token: no
   * minter wired, no repos, a failed or throwing mint, a token or expiry of an
   * unreadable shape. Nothing is written.
   */
  async mint(store: Store, playbook: number): Promise<MintedGithubToken> {
    const repos = this.#deps.mint === undefined ? [] : playbookRepos(store, playbook);
    const outcome = await this.#mintChecked(repos);
    if (typeof outcome === "string") throw new GithubTokenUnavailableError(outcome);
    return outcome;
  }

  /** The minted token for `repos`, or the short reason there is none. */
  async #mintChecked(repos: readonly string[]): Promise<MintedGithubToken | string> {
    const mint = this.#deps.mint;
    if (mint === undefined) return "no_minter";
    if (repos.length === 0) return "no_repos";
    let result: SessionTokenMintResult;
    try {
      result = await mint(repos);
    } catch (err) {
      return `mint_failed: ${problemOf(err)}`;
    }
    if (typeof result !== "object" || result === null) return "mint_failed: unreadable answer";
    if (!result.ok) return `mint_failed: ${cut(`${String(result.error)}: ${String(result.message)}`)}`;
    if (typeof result.token !== "string" || !TOKEN_SHAPE.test(result.token)) return "malformed_token";
    const expiresAtMs = typeof result.expires_at === "string" ? Date.parse(result.expires_at) : Number.NaN;
    if (!Number.isFinite(expiresAtMs)) return "bad_expiry";
    return { token: result.token, expiresAtMs, repos };
  }

  /** Every directory an entry owns, live or retired. */
  #ownedDirs(): Set<string> {
    return new Set([...this.#live.values(), ...this.#retired].map((e) => e.dir));
  }

  /** The first of `session-<id>`, `session-<id>-2`, … that no entry owns and that is not on disk. */
  #freshDir(id: number): string {
    const owned = this.#ownedDirs();
    for (let n = 1; ; n++) {
      const dir = join(this.#deps.dataDir, GITHUB_SESSION_DIR, n === 1 ? `session-${id}` : `session-${id}-${n}`);
      if (!owned.has(dir) && !existsSync(dir)) return dir;
    }
  }

  /**
   * Write a fresh directory (0700) for session `id` with the token's two files
   * (0600) and its repos record, arm the renewal timer, and return the env
   * additions. A live install of the same session is released first; a retired
   * one is left to its holder. A failure removes the partial directory and throws.
   */
  install(id: number, minted: MintedGithubToken): Record<string, string> {
    const prior = this.#live.get(id);
    if (prior !== undefined) this.#releaseEntry(prior);
    const dir = this.#freshDir(id);
    try {
      mkdirSync(join(dir, "gh"), { recursive: true, mode: 0o700 });
      for (const path of [join(this.#deps.dataDir, GITHUB_SESSION_DIR), dir, join(dir, "gh")]) chmodSync(path, 0o700);
      writeTokenFiles(dir, minted.token, this.#nextNonce());
      writeAtomic(join(dir, REPOS_FILE), JSON.stringify(minted.repos), this.#nextNonce());
    } catch (err) {
      removeTree(dir);
      throw err;
    }
    const entry: Entry = { id, dir, repos: minted.repos, expiresAtMs: minted.expiresAtMs, cancel: undefined, closed: false, retired: false, recheck: undefined, tracked: [] };
    this.#live.set(id, entry);
    this.#arm(entry);
    return githubSessionEnv(dir);
  }

  /** Stop session `id`'s current install renewing and remove its directory now. Never throws; a session with no live install is a no-op. */
  release(id: number): void {
    const entry = this.#live.get(id);
    if (entry !== undefined) this.#releaseEntry(entry);
  }

  /** Every directory of session `id`, live or retired, removed now (an abandoned session keeps none). Never throws. */
  releaseSession(id: number): void {
    for (const entry of [...this.#live.values(), ...this.#retired]) if (entry.id === id) this.#releaseEntry(entry);
  }

  /** Stop `entry` renewing, forget it, and remove its directory. Never throws. */
  #releaseEntry(entry: Entry): void {
    entry.closed = true;
    entry.cancel?.();
    entry.cancel = undefined;
    entry.recheck?.();
    entry.recheck = undefined;
    if (this.#live.get(entry.id) === entry) this.#live.delete(entry.id);
    this.#retired.delete(entry);
    try {
      removeTree(entry.dir);
    } catch {
      // Left for the next `sweep`; the token expires within the hour anyway.
    }
  }

  /** Whether a retired `entry` may still be kept: the kill switch is off and its session is still granted. Fails closed. */
  #mayKeep(id: number): boolean {
    if (this.#killSwitchEngaged()) return false;
    try {
      return this.#deps.stillGranted?.(id) ?? true;
    } catch {
      return false;
    }
  }

  #killSwitchEngaged(): boolean {
    try {
      return this.#deps.killSwitchEngaged?.() === true;
    } catch {
      // Unknown: nothing is kept (fail closed).
      return true;
    }
  }

  /**
   * Session `id` ended in a way that leaves its processes running (D88): keep
   * its directory, and renew its token, while a process still carries it or a
   * `tracked` process still runs; then remove it. With no probe, the kill
   * switch engaged, nothing found, or probes that fail, it is `release` (fail
   * closed). `tracked` is called only when the session holds a directory and a
   * probe is wired (so a session with no token never pays for a process
   * snapshot); a throw or a rejection tracks nothing. Never throws, and never
   * leaves a rejection unhandled.
   */
  retire(id: number, tracked: () => readonly TrackedProcess[] | Promise<readonly TrackedProcess[]> = () => []): void {
    const entry = this.#live.get(id);
    if (entry === undefined) return;
    if ((this.#deps.holders === undefined && this.#deps.snapshot === undefined) || !this.#mayKeep(id)) {
      this.#releaseEntry(entry);
      return;
    }
    this.#live.delete(id);
    entry.retired = true;
    this.#retired.add(entry);
    void (async () => {
      try {
        entry.tracked = await tracked();
      } catch {
        entry.tracked = [];
      }
      await this.#checkHolders(entry);
    })().catch(() => {
      // `#checkHolders` catches its own probes; anything else leaves the directory to the next sweep.
    });
  }

  /** The kill switch: remove every retired directory now, whatever still carries it. Never throws. */
  releaseRetired(): void {
    for (const entry of [...this.#retired]) this.#releaseEntry(entry);
  }

  /**
   * Whether a process carries `dir`'s `gh` directory, or one of `entry`'s
   * tracked processes still runs (pruning the ones that do not). A probe that
   * is absent or fails finds nothing.
   */
  async #held(dir: string, entry?: Entry): Promise<boolean> {
    const holders = this.#deps.holders;
    if (holders !== undefined) {
      try {
        if ((await holders(join(dir, "gh"))).length > 0) return true;
      } catch {
        // Unknown: the tracked processes may still answer.
      }
    }
    const snapshot = this.#deps.snapshot;
    if (entry === undefined || entry.tracked.length === 0 || snapshot === undefined) return false;
    let table: ProcessTable;
    try {
      table = await snapshot();
    } catch {
      return false;
    }
    const running = new Set(table.map((p) => `${p.pid}@${p.startedAtMs}`));
    entry.tracked = entry.tracked.filter((p) => running.has(`${p.pid}@${p.startedAtMs}`));
    return entry.tracked.length > 0;
  }

  /** A retired entry: kept and checked again later while held, released once not (or once the kill switch is engaged). */
  async #checkHolders(entry: Entry): Promise<void> {
    entry.recheck = undefined;
    if (entry.closed) return;
    const held = this.#mayKeep(entry.id) && (await this.#held(entry.dir, entry));
    if (entry.closed) return;
    if (!held || !this.#mayKeep(entry.id)) {
      this.#releaseEntry(entry);
      return;
    }
    entry.recheck = this.#deps.schedule(() => void this.#checkHolders(entry), GITHUB_TOKEN_HOLDER_RECHECK_MS);
  }

  /**
   * Remove every `session-<id>` (or `session-<id>-<n>`) directory no entry
   * owns: what a killed or restarted kernel left. A directory a live process
   * still carries, whose `repos.json` reads and for which a minter is wired, is
   * adopted instead (D88), unless the kill switch is engaged: retired, renewed
   * at once, and checked like any retired one. Never throws.
   */
  async sweep(): Promise<void> {
    const root = join(this.#deps.dataDir, GITHUB_SESSION_DIR);
    let names: string[];
    try {
      names = readdirSync(root);
    } catch {
      return;
    }
    for (const name of names) {
      const dir = join(root, name);
      if (this.#ownedDirs().has(dir)) continue;
      const id = SESSION_DIR_NAME.exec(name)?.[1];
      const repos = id === undefined || this.#deps.mint === undefined || !this.#mayKeep(Number(id)) ? undefined : readRepos(dir);
      if (id !== undefined && repos !== undefined && (await this.#held(dir))) {
        // An install picks a name that is not on disk, so nothing took this one while the probe ran.
        if (!this.#ownedDirs().has(dir) && this.#mayKeep(Number(id))) this.#adopt(Number(id), dir, repos);
        continue;
      }
      try {
        removeTree(dir);
      } catch {
        // Retried by the next sweep.
      }
    }
  }

  /** Keep a directory a dead kernel left and a live process carries: renew it now (its token may be stale) and check its holders from then on. */
  #adopt(id: number, dir: string, repos: readonly string[]): void {
    const entry: Entry = { id, dir, repos, expiresAtMs: 0, cancel: undefined, closed: false, retired: true, recheck: undefined, tracked: [] };
    this.#retired.add(entry);
    void this.#remint(entry);
    entry.recheck = this.#deps.schedule(() => void this.#checkHolders(entry), GITHUB_TOKEN_HOLDER_RECHECK_MS);
  }

  #nextNonce(): string {
    return `${process.pid}-${++this.#nonce}`;
  }

  /**
   * Renew `margin` before expiry, never sooner than the retry interval after
   * now, and never later than the longest delay a timer takes: the expiry is
   * the minter's data, and a delay over 2^31-1 ms makes Node fire at once (a
   * re-mint loop). A clamped timer renews early, then re-arms from the new expiry.
   */
  #arm(entry: Entry): void {
    const wait = entry.expiresAtMs - GITHUB_TOKEN_REMINT_MARGIN_MS - this.#deps.now().getTime();
    this.#after(entry, Math.min(Math.max(GITHUB_TOKEN_REMINT_RETRY_MS, wait), MAX_TIMER_MS));
  }

  #after(entry: Entry, ms: number): void {
    if (entry.closed) return;
    entry.cancel = this.#deps.schedule(() => void this.#remint(entry), ms);
  }

  /** Mint again and rewrite both files; a failure keeps the old token and tries again after the retry interval. */
  async #remint(entry: Entry): Promise<void> {
    entry.cancel = undefined;
    if (entry.closed) return;
    // A retired directory is never renewed with the kill switch engaged or its session's grant gone.
    if (entry.retired && !this.#mayKeep(entry.id)) {
      this.#releaseEntry(entry);
      return;
    }
    let outcome: MintedGithubToken | string;
    try {
      outcome = await this.#mintChecked(entry.repos);
    } catch (err) {
      outcome = problemOf(err);
    }
    // The session ended while the mint was in flight: the new token is dropped, never written.
    if (entry.closed) return;
    if (typeof outcome !== "string") {
      try {
        writeTokenFiles(entry.dir, outcome.token, this.#nextNonce());
        entry.expiresAtMs = outcome.expiresAtMs;
        this.#arm(entry);
        return;
      } catch {
        // The files keep the old token (each write is atomic); try again below.
      }
    }
    this.#after(entry, GITHUB_TOKEN_REMINT_RETRY_MS);
  }
}
