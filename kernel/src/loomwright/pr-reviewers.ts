// What Loomwright's two self-review reviewers did on each PR of a run (D294), from its `reviewer-scores-by-pr` report
// (its form: Loomwright's `docs/result-schemas/reviewer-scores-by-pr-json.md`). One call answers for all the PRs asked
// for. The status, the words of the folded line, the sentence and every figure are the report's own: nothing is counted
// or judged here. A figure it gives as a word is null, never 0.
import { count, countsOf, isRecord, known, part, records, sumOf, text, texts, word } from "./doing-parts.js";
import type { DoingCount, DoingSum } from "./doing-parts.js";

export const PR_REVIEWERS_REPORT = "reviewer-scores-by-pr";
/** The placeholder the report's `needs_input` names. */
export const PR_REVIEWERS_INPUT = "prs";
/** The most PRs the report takes in one call. */
export const MAX_REVIEWER_PRS = 100;

export interface PrReviewer {
  readonly role: string;
  readonly providers: readonly { readonly provider: string | null; readonly model: string | null }[];
  readonly rounds_ran: number | null;
  readonly rounds_did_not_run: number | null;
  readonly did_not_run: readonly DoingCount[];
  readonly raised: number | null;
  readonly survived: number | null;
  readonly refuted: number | null;
  readonly not_checked: number | null;
  readonly fixed: number | null;
  readonly only_this: number | null;
  readonly only_survived_and_fixed: number | null;
  readonly tokens: DoingSum;
  readonly seconds: DoingSum;
}

export interface PrReviewers {
  readonly pr: number;
  readonly status: string;
  /** The folded line's words. */
  readonly line: string | null;
  /** The same as a sentence. */
  readonly text: string | null;
  readonly runs: number | null;
  readonly rounds: number | null;
  readonly rounds_both_ran: number | null;
  readonly reviewers: readonly PrReviewer[];
}

export interface PrReviewersRead {
  readonly prs: readonly PrReviewers[];
  readonly notes: readonly string[];
}

/** `"12,15"` as PR numbers, each once; undefined for anything else, or for more than one call takes. */
export function parsePrList(value: string | undefined): readonly number[] | undefined {
  if (value === undefined || !/^[1-9][0-9]{0,8}(,[1-9][0-9]{0,8})*$/.test(value)) return undefined;
  const prs = [...new Set(value.split(",").map(Number))];
  return prs.length > MAX_REVIEWER_PRS ? undefined : prs;
}

/** The report's answer, or why it gave none. */
export function readPrReviewers(body: unknown): PrReviewersRead | { readonly reason: string } {
  if (!isRecord(body) || !Array.isArray(body.prs)) return { reason: "the report is in a form Studio can't read" };
  if (body.status !== "ok") return { reason: text(body.reason) ?? "the report gave no reason" };
  const same = part(body, "same_problem");
  return {
    prs: records(body.prs, MAX_REVIEWER_PRS).flatMap((r) => {
      const pr = count(r.pr);
      if (pr === null) return [];
      return [{ pr, status: word(r.status), line: text(r.line), text: text(r.text), runs: count(r.runs), rounds: count(r.rounds), rounds_both_ran: count(r.rounds_both_ran), reviewers: records(r.reviewers).map(reviewerOf) }];
    }),
    notes: [...texts(body.notes), ...texts([same.rule, same.limit])],
  };
}

const reviewerOf = (r: Record<string, unknown>): PrReviewer => ({
  role: word(r.role),
  providers: records(r.providers).map((p) => ({ provider: known(p.provider), model: known(p.model) })),
  rounds_ran: count(r.rounds_ran),
  rounds_did_not_run: count(r.rounds_did_not_run),
  did_not_run: countsOf(r.did_not_run_reasons),
  raised: count(r.raised),
  survived: count(r.survived),
  refuted: count(r.refuted),
  not_checked: count(r.not_checked),
  fixed: count(r.fixed),
  only_this: count(r.only_this_reviewer),
  only_survived_and_fixed: count(r.only_survived_and_fixed),
  tokens: sumOf(part(r, "tokens")),
  seconds: sumOf(part(r, "seconds")),
});
