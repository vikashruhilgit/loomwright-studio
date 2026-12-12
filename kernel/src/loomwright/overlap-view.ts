// D80: what the Lanes page and the merge approval card show of Loomwright's merge-overlap check. Studio computes no
// overlap: every fact here is Loomwright's (`./merge-overlap.ts`), joined with the open PRs Studio's own GitHub read lists.
//
// - The Lanes page (`lanesOverlapView`): each live lane's files (`lane-status --json --scope`) and, for each open PR
//   into the repo (Studio's GitHub connector, optional: invariant 5), Loomwright's `merge-overlap` answer for it. With no
//   connected GitHub that reaches the repo, the page says the open PRs can't be read; the lanes' files still show.
//   Loomwright itself skips a wave's own lane and wave PRs (`own_wave`) and PRs into another base.
// - The merge approval card (`prOverlapView`): one PR's answer.
//
// Both are slow (a GitHub read per PR plus a `git merge-tree` per overlapping lane), and the app's reads have a short
// deadline, so neither is read per request: a `SlowReads` cache serves the last read at once, refreshes it on a slow
// timer (`OVERLAP_REFRESH_MS`, not every poll), and answers `reading` while the first read runs. One read per key at a time.
import type { GitHubClient, GitHubPullSummary } from "../integrations/types.js";
import { MERGE_OVERLAP_UNSUPPORTED, checkMergeOverlap, declaresMergeOverlap, readLaneScopes } from "./merge-overlap.js";
import type { LaneScope, MergeOverlapCheck, OverlapInstall } from "./merge-overlap.js";
import type { ScriptRun } from "./lanes.js";

/** A read serves every reader this long before the next is started: the slow timer. */
export const OVERLAP_REFRESH_MS = 5 * 60_000;

/** The shortest gap before the owner's Refresh starts another read. */
export const OVERLAP_MIN_REFRESH_MS = 10_000;

/** The most open PRs checked in one read (most recently updated first). */
export const OVERLAP_MAX_PRS = 12;

/** How many `merge-overlap` checks run at once. */
export const OVERLAP_CONCURRENCY = 3;

/** One open PR and Loomwright's answer for it. */
export interface OpenPrOverlap {
  readonly number: number;
  readonly title: string;
  readonly url: string;
  readonly draft: boolean;
  readonly check: MergeOverlapCheck;
}

/** The open PRs part of the Lanes page. */
export type OpenPrsRead =
  | { readonly state: "read"; readonly prs: readonly OpenPrOverlap[]; readonly open_count: number; readonly cut: boolean }
  | { readonly state: "no_github" | "failed" | "unsupported"; readonly why: string };

/** The Lanes page's overlap block for one run. */
export interface LanesOverlapView {
  /** Whether the active install declares `MERGE_OVERLAP_JSON` v1. False: nothing else was read. */
  readonly supported: boolean;
  readonly loomwright_version: string | null;
  readonly repo: string | null;
  readonly scope: { readonly state: "read"; readonly lanes: readonly LaneScope[] } | { readonly state: "failed" | "unsupported"; readonly why: string };
  readonly open_prs: OpenPrsRead;
  readonly read_at: string;
}

/** What the GitHub read can use: a client for the repo, or why there is none. */
export type GitHubFor = { readonly client: GitHubClient } | { readonly why: string };

export interface LanesOverlapInput {
  readonly run: ScriptRun;
  readonly install: OverlapInstall | undefined;
  readonly checkout: string;
  readonly parentRunId: string;
  readonly repo: string | null;
  readonly roots: readonly string[];
  readonly github: (repo: string) => GitHubFor;
  readonly now: () => Date;
}

/** Runs `each` over `items`, at most `limit` at a time, keeping their order. */
async function pool<T, R>(items: readonly T[], limit: number, each: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  const worker = async (): Promise<void> => {
    while (next < items.length) {
      const i = next++;
      out[i] = await each(items[i] as T);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return out;
}

/** The Lanes page's overlap block. Never throws. */
export async function lanesOverlapView(input: LanesOverlapInput): Promise<LanesOverlapView> {
  const at = input.now().toISOString();
  const version = input.install?.contract?.plugin_version ?? null;
  if (input.install === undefined) {
    const why = "No active Loomwright install resolves for this project.";
    return { supported: false, loomwright_version: null, repo: input.repo, scope: { state: "unsupported", why }, open_prs: { state: "unsupported", why }, read_at: at };
  }
  const install = input.install;
  if (!declaresMergeOverlap(install.contract)) {
    return { supported: false, loomwright_version: version, repo: input.repo, scope: { state: "unsupported", why: MERGE_OVERLAP_UNSUPPORTED }, open_prs: { state: "unsupported", why: MERGE_OVERLAP_UNSUPPORTED }, read_at: at };
  }
  const scopeRead = await readLaneScopes(input.run, install, input.checkout, input.parentRunId);
  const scope: LanesOverlapView["scope"] = scopeRead.ok ? { state: "read", lanes: scopeRead.lanes } : { state: "failed", why: scopeRead.why };
  let open_prs: OpenPrsRead;
  if (input.repo === null) open_prs = { state: "failed", why: "This project has no GitHub remote, so there are no open PRs to read." };
  else {
    const gh = input.github(input.repo);
    if (!("client" in gh)) open_prs = { state: "no_github", why: gh.why };
    else {
      let listed: Awaited<ReturnType<GitHubClient["listOpenPulls"]>>;
      try {
        listed = await gh.client.listOpenPulls(input.repo, { state: "open" });
      } catch {
        listed = { ok: false, error: "unreachable" } as Awaited<ReturnType<GitHubClient["listOpenPulls"]>>;
      }
      if (!listed.ok) open_prs = { state: "failed", why: `GitHub didn't list ${input.repo}'s open PRs (${listed.error}).` };
      else {
        const sorted = [...listed.data].sort((a: GitHubPullSummary, b: GitHubPullSummary) => (a.updated_at < b.updated_at ? 1 : a.updated_at > b.updated_at ? -1 : b.number - a.number));
        const picked = sorted.slice(0, OVERLAP_MAX_PRS);
        const repo = input.repo;
        const prs = await pool(picked, OVERLAP_CONCURRENCY, async (p) => ({
          number: p.number,
          title: p.title.replace(/[\u0000-\u001f\u007f]+/g, " ").slice(0, 200),
          url: p.url,
          draft: p.draft,
          check: await checkMergeOverlap(input.run, install, { repo, pr: p.number, cwd: input.checkout, roots: input.roots }),
        }));
        open_prs = { state: "read", prs, open_count: listed.data.length, cut: listed.data.length > picked.length };
      }
    }
  }
  return { supported: true, loomwright_version: version, repo: input.repo, scope, open_prs, read_at: at };
}

/** The merge card's row: one PR's answer, with when it was read. */
export interface PrOverlapView {
  readonly check: MergeOverlapCheck;
  readonly read_at: string;
}

/**
 * Slow reads shared by every reader, one per key: the last value at once, a new read started only when the last is
 * `refreshMs` old (or the owner asked and it is `minRefreshMs` old), at most one in flight per key. A read never throws
 * out of here: `read` must answer a value.
 */
export class SlowReads<T> {
  readonly #entries = new Map<string, { value?: T; doneMs: number; flight?: Promise<void> }>();
  readonly #refreshMs: number;
  readonly #minRefreshMs: number;
  readonly #clock: () => number;
  readonly #maxKeys: number;

  constructor(options: { readonly refreshMs?: number; readonly minRefreshMs?: number; readonly clock?: () => number; readonly maxKeys?: number } = {}) {
    this.#refreshMs = options.refreshMs ?? OVERLAP_REFRESH_MS;
    this.#minRefreshMs = options.minRefreshMs ?? OVERLAP_MIN_REFRESH_MS;
    this.#clock = options.clock ?? Date.now;
    this.#maxKeys = options.maxKeys ?? 64;
  }

  /** The last value for `key` (undefined before the first lands) and whether a read is running; starts one when due. */
  serve(key: string, read: () => Promise<T>, fresh = false): { readonly value: T | undefined; readonly reading: boolean } {
    const now = this.#clock();
    let e = this.#entries.get(key);
    if (e === undefined) {
      if (this.#entries.size >= this.#maxKeys) {
        const oldest = [...this.#entries.entries()].filter(([, v]) => v.flight === undefined).sort((a, b) => a[1].doneMs - b[1].doneMs)[0];
        if (oldest !== undefined) this.#entries.delete(oldest[0]);
      }
      e = { doneMs: 0 };
      this.#entries.set(key, e);
    }
    const entry = e;
    const age = now - entry.doneMs;
    const due = entry.value === undefined || age >= this.#refreshMs || (fresh && age >= this.#minRefreshMs);
    if (due && entry.flight === undefined) {
      entry.flight = (async () => {
        try {
          entry.value = await read();
        } catch {
          // `read` answers a value for every failure; a throw keeps the last value.
        } finally {
          entry.doneMs = this.#clock();
          entry.flight = undefined;
        }
      })();
    }
    return { value: entry.value, reading: entry.flight !== undefined };
  }

  /** The in-flight read for `key`, for tests and for a caller that may wait a little. */
  flight(key: string): Promise<void> | undefined {
    return this.#entries.get(key)?.flight;
  }
}
