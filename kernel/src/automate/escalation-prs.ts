// D167: an escalation never asks the owner to merge or review a pull request that is already merged or closed.
//
// Live, 2026-12-21, run automate-2026-12-17-202218: the Manager's cards told the owner to "review merge state of PRs
// #1233, #1245, #1253" (card 270; all three merged on Dec 18 and 19, and the kernel's own `pr_tracks` said so) and "The
// owner reviews and merges PR #1262" (card 273, 12:49Z; #1262 merged at 11:10:58Z and the kernel did not track it). The
// Manager's charter says it never checks a merge, and its stopped coordinator's words said "Check each one's merge state
// in GitHub". So the kernel checks: each PR a recommendation or reason asks the owner to act on (a sentence naming `#N`
// with merge, review or approve as a verb, not "merged" or "reviewed") is read from the kernel's own `pr_tracks` and, for
// one it does not track as settled, from GitHub (the kernel's read-only client, the project's repo only). A merged or
// closed one refuses the escalation, naming the PR and its state, so the Manager drops it and the card never shows it.
//
// Honest limits: a PR named without a verb ("L8's PR #1262 is ready") is not judged; a PR of another repo, or one GitHub
// can't be read for (no connector, the repo not reachable, a failed read), is not judged either: the escalation stands.
import type { Store } from "../store/index.js";

/** A sentence that asks for action on a PR: merge, review or approve as a verb (not "merged", "reviewed", nor "merge gate" and the like). */
const PR_ASK = /\b(?:merges?(?!\s+(?:gate|state|mode|queue|conflict|commit|setting)s?\b)|merging|reviews?|reviewing|approves?|approving|check(?:s|ing)?\s+(?:its|their|each(?:\s+one's)?|the)?\s*merge)\b/i;
const PR_REF = /(?<![\w&])#([1-9][0-9]{0,9})\b/g;

/** The PR numbers `texts` ask the owner to act on, once each, in order. Pure. */
export function prsAskedOf(...texts: readonly (string | undefined)[]): number[] {
  const out: number[] = [];
  for (const t of texts) {
    if (typeof t !== "string") continue;
    for (const s of t.replace(/\r/g, "").split(/(?<=[.!?;])\s+|\n+/)) {
      if (!PR_ASK.test(s)) continue;
      for (const m of s.matchAll(PR_REF)) {
        const n = Number(m[1]);
        if (!out.includes(n)) out.push(n);
      }
    }
  }
  return out;
}

/** A PR's settled state as the kernel read it. */
export interface SettledPr {
  readonly number: number;
  readonly state: "merged" | "closed";
  /** Where the kernel read it: its own tracker, or GitHub now. */
  readonly source: "tracked" | "github";
}

/** The most PRs one escalation reads from GitHub (the tracker is read for every one): the stop wake's PR line names as many. */
export const MAX_PR_READS = 12;

/** Reads one PR of `repo` from GitHub: whether it is merged, closed or open, or `undefined` when it can't. */
export type PullStateRead = (repo: string, number: number) => Promise<"merged" | "closed" | "open" | undefined>;

/** The kernel's tracker's settled state of `repo`#`n`, or `undefined` (not tracked, or still open). */
function trackedSettled(store: Store, repo: string, n: number): SettledPr | undefined {
  const state = store.prepare<[string, number], string>("SELECT state FROM pr_tracks WHERE lower(repo) = lower(?) AND number = ?").pluck().get(repo, n);
  return state === "merged" || state === "closed" ? { number: n, state, source: "tracked" } : undefined;
}

/**
 * The PRs among `numbers` of `repo` that are merged or closed: from the tracker, else from `read` (GitHub) when given.
 * A failed read is not a settled PR, and past `MAX_PR_READS` reads the rest are not read (honest limit). In `numbers` order.
 */
export async function settledPrsOf(store: Store, repo: string | null, numbers: readonly number[], read?: PullStateRead): Promise<SettledPr[]> {
  if (repo === null || repo === "") return [];
  const out: SettledPr[] = [];
  let reads = 0;
  for (const n of numbers) {
    const tracked = trackedSettled(store, repo, n);
    if (tracked !== undefined) {
      out.push(tracked);
      continue;
    }
    if (read === undefined || reads >= MAX_PR_READS) continue;
    reads += 1;
    let state: Awaited<ReturnType<PullStateRead>>;
    try {
      state = await read(repo, n);
    } catch {
      state = undefined;
    }
    if (state === "merged" || state === "closed") out.push({ number: n, state, source: "github" });
  }
  return out;
}

/** The same, from the tracker alone (no GitHub read). Pure over the store. */
export function trackedSettledPrsOf(store: Store, repo: string | null, numbers: readonly number[]): SettledPr[] {
  if (repo === null || repo === "") return [];
  return numbers.flatMap((n) => trackedSettled(store, repo, n) ?? []);
}

/** The refusal's message for `settled` (at least one). Pure. */
export function settledPrsMessage(settled: readonly SettledPr[]): string {
  const each = settled.map((p) => `#${p.number} is ${p.state} (${p.source === "tracked" ? "the kernel's PR tracker" : "read from GitHub now"})`).join("; ");
  return `${each}. The owner's card never asks them to merge or review a pull request that is already ${settled.every((p) => p.state === "merged") ? "merged" : "settled"}: drop ${settled.length === 1 ? "it" : "them"} from the recommendation and the reason, and escalate again with only what still waits on the owner (or nothing, if nothing does).`;
}

/**
 * D167: the stop wake's line giving the Manager the kernel's tracked state of each PR the stop's words name (up to 12),
 * so it never relays a merged one as the owner's to-do; `undefined` when it names none the tracker holds. Pure over the
 * store.
 */
export function trackedPrsLine(store: Store, repo: string | null, text: string | null): string | undefined {
  if (repo === null || repo === "" || typeof text !== "string") return undefined;
  const numbers = [...new Set([...text.matchAll(PR_REF)].map((m) => Number(m[1])))].slice(0, MAX_PR_READS);
  const known = numbers.flatMap((n) => {
    const state = store.prepare<[string, number], string>("SELECT state FROM pr_tracks WHERE lower(repo) = lower(?) AND number = ?").pluck().get(repo, n);
    return state === undefined ? [] : [`#${n} ${state}`];
  });
  if (known.length === 0) return undefined;
  return `The kernel's PR tracker reads, for the pull requests these words name: ${known.join(", ")}. A merged or closed pull request is never the owner's to merge or review: leave it off your escalation (the kernel refuses one that asks it). For one the tracker doesn't hold, read it with kernel_github_pr_get before you name it to the owner.`;
}
