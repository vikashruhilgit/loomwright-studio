// The kernel's read of Loomwright's setup review (D225): what changed in the setup and instruction files since the owner
// approved them, for this Mac, for each saved project and for a stopped lane's own folder. And, since D304, the one call
// that approves: `approve`, with the fingerprint of what the owner saw, for `./setup-card.ts`, `./setup-first.ts` and
// `./update-approval.ts` (D317) alone. And the one that turns the approval off again: `turnOff` (D334), for
// `./setup-first.ts` alone.
//
// When it reads: only when it is asked (`readAll`, `readLines`, `approve`, `turnOff`). Nothing here has a timer and no loop tick calls it. One
// read runs Loomwright's script for seconds (6 to 26 s measured), so it is a child process with a time limit, and one
// read runs at a time, whoever asks.
//
// What is kept: `SetupReview` (names, counts, reasons, the fingerprint), in memory only, since a stored one would be old
// the moment a file changed. The changed lines go to the caller of `readLines` and are not kept, stored, logged or put
// in an event. The child's stderr is dropped for the same reason.
//
// An approve takes its turn in the same queue, so two never run at once and none runs beside a read. Loomwright takes it
// only from the kernel that the Mac started as a service, straight from that process. Any other kernel is refused, and
// nothing here gets around that.
//
// The kernel calls the script itself: inside a Claude session Loomwright hides the lines and the fingerprint, and a
// session that asks Studio learns only whether a change waits (`setupChangeWaits`).
//
// Imports only `node:*` and CLI-safe leaves: the `studio` CLI loads the console part that uses it.
import type { ChildProcessByStdio } from "node:child_process";
import { existsSync, lstatSync, mkdirSync, statSync } from "node:fs";
import { join } from "node:path";
import type { Readable } from "node:stream";
import { stripCredentialEnv } from "../auth/credential-env.js";
import type { BaseEnv } from "../auth/types.js";
import { signalWork, spawnWork, workHome } from "../sessions/work-user.js";
import type { Store } from "../store/store.js";
import { noReview, parseSetupApproval, parseSetupReview, parseSetupRevoke } from "./setup-review-parse.js";
import type { SetupApproval, SetupReview, SetupReviewProblem, SetupReviewRead, SetupRevoke } from "./setup-review-parse.js";

/** Loomwright's script, install-relative. */
export const SETUP_REVIEW_SCRIPT = join("scripts", "config-integrity.sh");

/** The empty folder this Mac's own review runs in, under the data dir: a folder with no project files adds none. */
export const MACHINE_REVIEW_DIR = join("loomwright-state", "setup-review");

/** One read's time limit. The slowest read measured took 26 s (3,006 changes). */
export const SETUP_REVIEW_TIMEOUT_MS = 120_000;

/** One answer's size limit. The largest measured was 1.4 MB, without lines. */
export const SETUP_REVIEW_MAX_BYTES = 16 * 1024 * 1024;

/** How long a stopped read gets to remove its temporary copies before it is killed. */
const STOP_GRACE_MS = 2_000;

/** What is reviewed: a saved project (or, at another `path`, one of its lanes' folders), or this Mac (`workspace_id` null). */
export interface SetupTarget {
  readonly workspace_id: number | null;
  readonly path: string;
}

export type ReviewRunResult = { readonly code: number | null; readonly stdout: string } | { readonly problem: SetupReviewProblem };
export type ReviewRunner = (script: string, args: readonly string[], options: { readonly cwd: string; readonly env: NodeJS.ProcessEnv; readonly timeoutMs: number; readonly signal: AbortSignal }) => Promise<ReviewRunResult>;

/**
 * Runs `bash <script> <args>` in its own process group, stdin closed and stderr dropped. At the time limit, the size
 * limit or `signal`, the group gets SIGTERM (the script then removes its temporary copies) and SIGKILL after a grace.
 * Answers once the script has ended, so the next read never overlaps it. Never rejects.
 */
export const runReview: ReviewRunner = (script, args, options) =>
  new Promise((resolve) => {
    if (options.signal.aborted) return resolve({ problem: "failed" });
    const chunks: Buffer[] = [];
    let size = 0;
    let problem: SetupReviewProblem | undefined;
    let settled = false;
    const child = spawnWork<ChildProcessByStdio<null, Readable, null>>("/bin/bash", [script, ...args], { cwd: options.cwd, env: options.env, stdio: ["ignore", "pipe", "ignore"], detached: true });
    const kill = (signal: NodeJS.Signals): void => {
      try {
        if (child.pid !== undefined) signalWork(-child.pid, signal);
      } catch {
        // The group is already gone.
      }
    };
    let grace: NodeJS.Timeout | undefined;
    const stop = (why: SetupReviewProblem): void => {
      if (problem !== undefined || settled) return;
      problem = why;
      chunks.length = 0;
      kill("SIGTERM");
      grace = setTimeout(() => {
        kill("SIGKILL");
        // A process that left the group can still hold the pipe open: don't wait for it.
        child.stdout.destroy();
      }, STOP_GRACE_MS);
    };
    const onAbort = (): void => stop("failed");
    const timer = setTimeout(() => stop("timeout"), options.timeoutMs);
    const finish = (code: number | null): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      clearTimeout(grace);
      options.signal.removeEventListener("abort", onAbort);
      resolve(problem !== undefined ? { problem } : { code, stdout: Buffer.concat(chunks).toString("utf8") });
    };
    options.signal.addEventListener("abort", onAbort, { once: true });
    child.stdout.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > SETUP_REVIEW_MAX_BYTES) stop("too_large");
      else if (problem === undefined) chunks.push(chunk);
    });
    child.on("error", () => finish(null));
    child.on("close", finish);
  });

export interface SetupReviewDeps {
  readonly store: Store;
  readonly now: () => Date;
  /** The active Loomwright install for a folder; throws when none resolves. */
  readonly installOf: (path: string) => string;
  /** The saved projects, read at each `readAll`. */
  readonly projects: () => readonly SetupTarget[];
  readonly baseEnv?: BaseEnv;
  /** D317: the hash of the installed Loomwright `version` as published on GitHub, or undefined when that can't be told. */
  readonly publishedOf?: (version: string) => Promise<string | undefined>;
  /** D334: whether the Loomwright that is active for a folder has the command that turns the approval off. */
  readonly turnsOff?: (path: string) => boolean;
  /** Seams for tests. */
  readonly run?: ReviewRunner;
  readonly timeoutMs?: number;
  readonly platform?: NodeJS.Platform;
}

/** Loomwright's list of what the owner approved, in the home of the user that runs it. Studio looks whether it is there and never opens it. */
export const APPROVED_SETUP_FILE = join(".claude", "loomwright", "approved-config.json");

/** The words of the call that turns the approval off (D334). Studio runs it only when Loomwright lists exactly these. */
export const TURN_OFF_ARGS: readonly string[] = Object.freeze(["revoke", "--confirm", "--owner-host", "studio"]);

/** Whether Loomwright's list of actions has that call, for the owner's own press alone. */
export function listsTurnOff(actions: readonly { readonly name: string; readonly script: string; readonly args: readonly string[]; readonly owner_tap_only?: true }[]): boolean {
  const action = actions.find((a) => a.name === "config-revoke");
  return action?.owner_tap_only === true && action.script === SETUP_REVIEW_SCRIPT && JSON.stringify(action.args) === JSON.stringify(TURN_OFF_ARGS);
}

const keyOf = (t: SetupTarget): string => `${t.workspace_id ?? "machine"}\n${t.path}`;

const isFolder = (path: string): boolean => {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
};

/** The reads and what they found, one per store. */
export class SetupReviews {
  readonly #deps: SetupReviewDeps;
  readonly #kept = new Map<string, SetupReview>();
  readonly #asked = new Map<string, Promise<SetupReviewRead<SetupReview>>>();
  readonly #stop = new AbortController();
  /** Approvals that were asked for and have not ended. */
  #approving = 0;
  /** The end of the queue: a read starts when the one before it has ended. */
  #last: Promise<unknown> = Promise.resolve();
  #all: Promise<void> | undefined;

  constructor(deps: SetupReviewDeps) {
    this.#deps = deps;
  }

  /** This Mac, then every saved project. */
  targets(): readonly SetupTarget[] {
    return [this.#machine, ...this.#deps.projects()];
  }

  get #machine(): SetupTarget {
    return { workspace_id: null, path: join(this.#deps.store.dataDir, MACHINE_REVIEW_DIR) };
  }

  /** Whether Loomwright takes an approval from Studio here: only from a kernel that macOS started as a service. */
  get takesApprovals(): boolean {
    return (this.#deps.platform ?? process.platform) === "darwin";
  }

  /** Whether anything was ever approved, so that a changed setup stops a run (D317). A look at one file, so it starts nothing. */
  anythingApproved(): boolean {
    return this.approvedFile() !== "gone";
  }

  get approvedPath(): string {
    return join(this.#deps.baseEnv?.HOME ?? workHome(), APPROVED_SETUP_FILE);
  }

  /** Whether something stands in the approved file's place. A link counts, wherever it leads: Loomwright doesn't take that for nothing. */
  approvedFile(): "there" | "gone" | "unknown" {
    try {
      lstatSync(this.approvedPath);
      return "there";
    } catch (err) {
      const { code } = err as NodeJS.ErrnoException;
      return code === "ENOENT" || code === "ENOTDIR" ? "gone" : "unknown";
    }
  }

  /** Whether the installed Loomwright can turn the approval off for Studio (D334). */
  get canTurnOff(): boolean {
    try {
      return this.#deps.turnsOff?.(this.#machine.path) === true;
    } catch {
      return false;
    }
  }

  /** Whether an approval is being recorded, or waits for its turn. */
  get approving(): boolean {
    return this.#approving > 0;
  }

  publishedOf(version: string): Promise<string | undefined> {
    return this.#deps.publishedOf?.(version) ?? Promise.resolve(undefined);
  }

  /** Whether a read of everything is running. */
  get reading(): boolean {
    return this.#all !== undefined;
  }

  /** The last review of `target`, or undefined when it was never read since the kernel started. */
  kept(target: SetupTarget): SetupReview | undefined {
    return this.#kept.get(keyOf(target));
  }

  /** Read this Mac and every project, one after another. Joins a read of everything that is running. Never rejects. */
  readAll(): { readonly started: boolean; readonly done: Promise<void> } {
    if (this.#all !== undefined) return { started: false, done: this.#all };
    const done = Promise.all(this.targets().map((t) => this.#read(t)))
      .then(() => undefined)
      .finally(() => {
        this.#all = undefined;
      });
    this.#all = done;
    return { started: true, done };
  }

  /** Read `target` afresh and answer its lines too. Two callers at once share one read. Never rejects. */
  readLines(target: SetupTarget): Promise<SetupReviewRead<SetupReview>> {
    const key = keyOf(target);
    const asked = this.#asked.get(key);
    if (asked !== undefined) return asked;
    const read = this.#read(target).finally(() => this.#asked.delete(key));
    this.#asked.set(key, read);
    return read;
  }

  /**
   * Approve the setup `target` was last read with, by the fingerprint `reviewId` of that read. Loomwright reads it all
   * again first and approves nothing when anything moved. A stopped or unanswered call is `unknown`: it may have been
   * recorded. `first` is the one approval that turns the check on: any other is refused once the check is off, also when it
   * was turned off while this one waited for its turn (D334). Never rejects.
   */
  approve(target: SetupTarget, reviewId: string, first = false): Promise<SetupApproval> {
    this.#approving += 1;
    const done = this.#last
      .then((): Promise<SetupApproval> | SetupApproval => (first || this.anythingApproved() ? this.#approve(target, reviewId) : { outcome: "refused", why: "turned_off" }))
      .catch((): SetupApproval => ({ outcome: "unknown" }))
      .finally(() => {
        this.#approving -= 1;
      });
    this.#last = done;
    return done;
  }

  /** Have Loomwright turn the approval off, for every project at once. It takes its turn like a read. Never rejects. */
  turnOff(): Promise<SetupRevoke> {
    const done = this.#last.then(() => this.#turnOff()).catch((): SetupRevoke => ({ outcome: "unknown" }));
    this.#last = done;
    return done;
  }

  /** End the running read and start none of the waiting ones (the kernel stops). */
  close(): void {
    this.#stop.abort();
  }

  #read(target: SetupTarget): Promise<SetupReviewRead<SetupReview>> {
    const read = this.#last.then(() => this.#one(target));
    this.#last = read;
    return read;
  }

  async #one(target: SetupTarget): Promise<SetupReviewRead<SetupReview>> {
    const startMs = performance.now();
    const read = await this.#run(target).catch(() => noReview("unreadable", "failed"));
    const review: SetupReview = { ...read.review, read_at: this.#deps.now().toISOString(), took_ms: Math.round(performance.now() - startMs) };
    if (!this.#stop.signal.aborted) this.#kept.set(keyOf(target), review);
    return { ...read, review };
  }

  async #approve(target: SetupTarget, reviewId: string): Promise<SetupApproval> {
    if (this.#stop.signal.aborted || !/^[0-9a-f]{64}$/.test(reviewId) || !isFolder(target.path)) return { outcome: "refused", why: "failed" };
    const out = await this.#script(join(this.#deps.installOf(target.path), SETUP_REVIEW_SCRIPT), ["approve", "--confirm", "--owner-host", "studio", "--expect", reviewId, "--project", target.path], target);
    return "problem" in out ? { outcome: "unknown" } : parseSetupApproval(out.code, out.stdout, reviewId);
  }

  async #turnOff(): Promise<SetupRevoke> {
    if (this.#stop.signal.aborted) return { outcome: "refused", why: "failed" };
    // Asked again when its turn comes: an update may have put another Loomwright there.
    if (!this.canTurnOff) return { outcome: "refused", why: "not_offered" };
    const target = this.#machine;
    mkdirSync(target.path, { recursive: true, mode: 0o700 });
    const out = await this.#script(join(this.#deps.installOf(target.path), SETUP_REVIEW_SCRIPT), TURN_OFF_ARGS, target);
    return "problem" in out ? { outcome: "unknown" } : parseSetupRevoke(out.code, out.stdout);
  }

  #script(script: string, args: readonly string[], target: SetupTarget): Promise<ReviewRunResult> {
    return (this.#deps.run ?? runReview)(script, args, {
      cwd: target.path,
      env: stripCredentialEnv(this.#deps.baseEnv ?? process.env),
      timeoutMs: this.#deps.timeoutMs ?? SETUP_REVIEW_TIMEOUT_MS,
      signal: this.#stop.signal,
    });
  }

  async #run(target: SetupTarget): Promise<SetupReviewRead> {
    if (target.workspace_id === null) mkdirSync(target.path, { recursive: true, mode: 0o700 });
    if (!isFolder(target.path)) return noReview("unreadable", "no_folder");
    let script: string;
    try {
      script = join(this.#deps.installOf(target.path), SETUP_REVIEW_SCRIPT);
    } catch {
      return noReview("unreadable", "no_loomwright");
    }
    // A Loomwright from before the check has no such script at all.
    if (!existsSync(script)) return noReview("not_supported", null);
    const out = await this.#script(script, ["review", "--json", "--project", target.path], target);
    return "problem" in out ? noReview("unreadable", out.problem) : parseSetupReview(out.code, out.stdout);
  }
}

/**
 * All a session is told: whether a setup change waits for the owner. Null when Studio doesn't know (never read, or a
 * read failed). With no approved list the check is off, so nothing waits.
 */
export function setupChangeWaits(reviews: readonly (SetupReview | undefined)[]): boolean | null {
  if (reviews.some((r) => r?.state === "changes" && r.approved_file === "present")) return true;
  return reviews.length > 0 && reviews.every((r) => r?.state === "none" || r?.state === "changes") ? false : null;
}

const READERS = new WeakMap<Store, SetupReviews>();

/** Register the reads for `deps.store` (`registerLoomwrightCockpit` does); answers the unregister, which ends a running read. */
export function registerSetupReviews(deps: SetupReviewDeps): () => void {
  const reviews = new SetupReviews(deps);
  READERS.set(deps.store, reviews);
  return () => {
    reviews.close();
    if (READERS.get(deps.store) === reviews) READERS.delete(deps.store);
  };
}

/** The reads registered for `store`; undefined in the `studio` CLI. */
export const setupReviewsOf = (store: Store): SetupReviews | undefined => READERS.get(store);
