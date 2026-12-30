// The parts of "How Loomwright is doing" (D286) that Loomwright 19.4.0's reports fill: `run-steps`, `reviewer-scores`,
// `self-review-misses`, `review-rounds` and `requirement-check` (their forms: Loomwright's `docs/result-schemas/`).
//
// Each reader takes one project's stored body and gives that project's part, or null when the body isn't that report's.
// Nothing is added, compared or judged here: an answer, a share, an average, a "most common" and a verdict are the
// report's own. No part is ever summed over projects. A number the report left out, or gave as a word, is `null`, never
// 0, and the words that say why (`state`, `status`) go with it. A trial gives its counts and its state, nothing else.
import { oneLine } from "../automate/text-rules.js";

export const STEPS_REPORT = "run-steps";
export const REVIEWERS_REPORT = "reviewer-scores";
export const MISSES_REPORT = "self-review-misses";
export const ROUNDS_REPORT = "review-rounds";
export const TRIAL_REPORT = "requirement-check";

const TEXT_MAX = 400;
const LIST_MAX = 60;
const MONTHS_MAX = 240;
const RUNS_MAX = 5000;

// ---- Reading values -------------------------------------------------------------------------------------------------

export type Raw = Record<string, unknown>;
export const isRecord = (v: unknown): v is Raw => typeof v === "object" && v !== null && !Array.isArray(v);

/** One clean line, clipped; null for anything but text. */
export function text(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const clean = oneLine(value);
  return clean === "" ? null : clean.length > TEXT_MAX ? `${clean.slice(0, TEXT_MAX - 1)}…` : clean;
}

export const count = (value: unknown): number | null => (typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : null);
/** A number that need not be whole (an average, a share); null for anything else. */
const amount = (value: unknown): number | null => (typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null);
const flag = (value: unknown): boolean | null => (typeof value === "boolean" ? value : null);
export const monthOf = (value: unknown): string | null => (typeof value === "string" && /^[0-9]{4}-[0-9]{2}$/.test(value) ? value : null);
export const part = (raw: Raw, key: string): Raw => (isRecord(raw[key]) ? (raw[key] as Raw) : {});
export const records = (value: unknown, max = LIST_MAX): readonly Raw[] => (Array.isArray(value) ? value.filter(isRecord).slice(0, max) : []);
export const texts = (value: unknown): readonly string[] => (Array.isArray(value) ? value.slice(0, LIST_MAX).flatMap((v) => text(v) ?? []) : []);
/** `{word: count}` as pairs, in the report's order. */
export const countsOf = (value: unknown): readonly DoingCount[] => (isRecord(value) ? Object.entries(value).slice(0, LIST_MAX).flatMap(([id, n]) => (text(id) === null || count(n) === null ? [] : [{ id: text(id) as string, count: count(n) as number }])) : []);
export const word = (value: unknown): string => text(value) ?? "unknown";

export interface DoingCount {
  readonly id: string;
  readonly count: number;
}

// ---- run-steps ---------------------------------------------------------------------------------------------------------

/** A time or a token count over the runs that recorded one. */
export interface DoingMeasure {
  readonly runs: number;
  readonly median: number | null;
  readonly total: number | null;
}

export interface DoingStep {
  readonly id: string;
  readonly name: string | null;
  readonly what_for: string | null;
  /** Loomwright's own answer: `as_expected`, `not_as_expected`, `not_enough_runs`, `no_rule`, `no_data`. */
  readonly answer: string;
  readonly rule: { readonly expected: string | null; readonly at_least: number | null } | null;
  readonly judged: number | null;
  readonly met: number | null;
  /** Runs that left a record of this step. */
  readonly recorded: number | null;
  /** Runs per outcome, the ones with a count. */
  readonly outcomes: readonly DoingCount[];
  /** null: not recorded. */
  readonly repeated: { readonly runs: number; readonly total: number | null; readonly of: number | null } | null;
  readonly asked: { readonly runs: number; readonly total: number | null; readonly of: number | null } | null;
  readonly seconds: DoingMeasure | null;
  /** What the time also holds: other steps, or `owner_waits`. */
  readonly seconds_include: readonly string[];
  readonly tokens_context: DoingMeasure | null;
  readonly tokens_output: DoingMeasure | null;
}

export interface DoingSteps {
  readonly workspace_id: number;
  readonly status: string;
  readonly error: string | null;
  readonly min_runs: number | null;
  /** Loomwright chose its limits, it did not measure them. */
  readonly limits_chosen: boolean;
  readonly runs: number | null;
  readonly first: string | null;
  readonly last: string | null;
  readonly steps: readonly DoingStep[];
}

function measure(raw: Raw): DoingMeasure | null {
  const runs = count(raw.runs);
  return raw.status !== "recorded" || runs === null ? null : { runs, median: amount(raw.median), total: count(raw.total) };
}

/** `repeats` and `asked_owner` have one form; `key` is the count of runs. */
function happened(raw: Raw, key: string): DoingStep["repeated"] {
  const runs = count(raw[key]);
  return raw.status !== "recorded" || runs === null ? null : { runs, total: count(raw.total), of: count(raw.runs_with_record) };
}

function stepOf(raw: Raw): DoingStep | null {
  const id = text(raw.id);
  if (id === null) return null;
  const rule = isRecord(raw.rule) ? raw.rule : null;
  return {
    id,
    name: text(raw.name),
    what_for: text(raw.what_for),
    answer: word(raw.answer),
    rule: rule === null ? null : { expected: text(rule.expected), at_least: amount(rule.at_least) },
    judged: count(raw.judged),
    met: count(raw.met),
    recorded: count(raw.recorded),
    outcomes: countsOf(raw.outcomes),
    repeated: happened(part(raw, "repeats"), "runs_repeated"),
    asked: happened(part(raw, "asked_owner"), "runs_that_asked"),
    seconds: measure(part(raw, "seconds")),
    seconds_include: texts(part(raw, "seconds").includes),
    tokens_context: measure(part(part(raw, "tokens"), "context")),
    tokens_output: measure(part(part(raw, "tokens"), "output")),
  };
}

export function readSteps(workspaceId: number, body: unknown): DoingSteps | null {
  if (!isRecord(body) || !Array.isArray(body.steps)) return null;
  const rules = part(body, "rules");
  const coverage = part(body, "coverage");
  return {
    workspace_id: workspaceId,
    status: word(body.status),
    error: text(body.error),
    min_runs: count(rules.min_runs),
    limits_chosen: rules.limits_are === "judgement",
    runs: count(coverage.runs),
    first: text(coverage.first_picked),
    last: text(coverage.last_picked),
    steps: records(body.steps).flatMap((s) => stepOf(s) ?? []),
  };
}

/** One run behind a step's figures. */
export interface DoingStepRun {
  readonly run_id: string | null;
  readonly item: string | null;
  readonly lane: string | null;
  /** An https address, or null. */
  readonly pr: string | null;
  readonly picked_at: string | null;
  readonly outcome: string;
  /** `met`, `not_met` or `not_judged`. */
  readonly rule: string;
  readonly repeats: number | null;
  readonly asked: number | null;
  readonly seconds: number | null;
  readonly tokens_context: number | null;
  readonly tokens_output: number | null;
}

/** The runs behind one step, newest first; null when the body or the step isn't there. */
export function readStepRuns(body: unknown, step: string): readonly DoingStepRun[] | null {
  if (!isRecord(body)) return null;
  const all = Array.isArray(body.runs) ? body.runs : [];
  const found = records(body.steps).find((s) => s.id === step);
  if (found === undefined) return null;
  return records(found.runs, RUNS_MAX)
    .flatMap((r) => {
      const at = count(r.run);
      const run: unknown = at === null ? undefined : all[at];
      if (!isRecord(run)) return [];
      const pr = text(run.pr);
      const tokens = part(r, "tokens");
      return [{ run_id: text(run.run_id), item: text(run.item), lane: text(run.lane), pr: pr !== null && /^https:\/\/[^\s]+$/.test(pr) ? pr : null, picked_at: text(run.picked_at), outcome: word(r.outcome), rule: word(r.rule), repeats: count(r.repeats), asked: count(r.asked_owner), seconds: amount(r.seconds), tokens_context: count(tokens.context), tokens_output: count(tokens.output) }];
    })
    .reverse();
}

// ---- reviewer-scores -----------------------------------------------------------------------------------------------------

/** A sum over the rounds that reported one; `total` null: none did. */
export interface DoingSum {
  readonly total: number | null;
  readonly known: number | null;
  readonly rounds: number | null;
}

export interface DoingReviewer {
  readonly role: string;
  readonly provider: string | null;
  readonly model: string | null;
  readonly runs: number | null;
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
  readonly verdict: string | null;
}

export interface DoingReviewers {
  readonly workspace_id: number;
  readonly status: string;
  readonly error: string | null;
  readonly setting: string;
  readonly runs_recorded: number | null;
  readonly runs_both: number | null;
  readonly runs_second_did_not_run: number | null;
  readonly verdict: { readonly status: string; readonly text: string | null };
  readonly reviewers: readonly DoingReviewer[];
  /** Loomwright's own sentences on what the figures do and don't show. */
  readonly notes: readonly string[];
}

export const known = (value: unknown): string | null => (value === "unknown" ? null : text(value));
export const sumOf = (raw: Raw): DoingSum => ({ total: count(raw.total), known: count(raw.rounds_known), rounds: count(raw.rounds) });

export function readReviewers(workspaceId: number, body: unknown): DoingReviewers | null {
  if (!isRecord(body) || !(Array.isArray(body.reviewers) || typeof body.error === "string")) return null;
  const runs = part(body, "runs");
  const verdict = part(body, "verdict");
  const same = part(body, "same_problem");
  return {
    workspace_id: workspaceId,
    status: typeof body.error === "string" ? "error" : word(body.status),
    error: text(body.error),
    setting: word(body.setting),
    runs_recorded: count(runs.recorded),
    runs_both: count(runs.both_ran),
    runs_second_did_not_run: count(runs.second_did_not_run),
    verdict: { status: word(verdict.status), text: text(verdict.text) },
    reviewers: records(body.reviewers).map((r) => ({
      role: word(r.role),
      provider: known(r.provider),
      model: known(r.model),
      runs: count(r.runs),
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
      verdict: text(part(r, "verdict").text),
    })),
    notes: [...texts(body.notes), ...texts([same.rule, same.limit])],
  };
}

// ---- self-review-misses ----------------------------------------------------------------------------------------------------

/** Runs of one self-review outcome, and what PR review then found in them. `state` says why a number is null. */
export interface DoingLater {
  readonly state: string;
  readonly runs: number | null;
  /** Runs left out: no PR review on record, or it did not run. */
  readonly no_data: number | null;
  readonly not_run: number | null;
  readonly with_problem: number | null;
  readonly share_percent: number | null;
  readonly confirmed: number | null;
  readonly fixed: number | null;
}

export interface DoingAfterMerge {
  readonly state: string;
  readonly settled: number | null;
  readonly reverted: number | null;
  readonly followed_by_fix: number | null;
  readonly pending: number | null;
  readonly limit: string | null;
}

export interface DoingMisses {
  readonly workspace_id: number;
  readonly status: string;
  readonly min_runs: number | null;
  readonly after_merge_days: number | null;
  /** Self-review said pass: what it missed. */
  readonly passed: DoingLater & { readonly after_merge: DoingAfterMerge };
  /** Self-review ended with problems it knew of: never a miss. */
  readonly escalated: DoingLater & { readonly after_merge: DoingAfterMerge };
  readonly not_run: number | null;
  readonly switched_off: number | null;
  readonly not_finished: number | null;
  readonly months: readonly { readonly month: string | null; readonly passed: DoingLater; readonly escalated: DoingLater }[];
}

const later = (raw: Raw): DoingLater => ({ state: word(raw.state), runs: count(raw.runs), no_data: count(raw.no_data), not_run: count(raw.not_run), with_problem: count(raw.runs_with_later_problem), share_percent: amount(raw.share_percent), confirmed: count(raw.problems_confirmed), fixed: count(raw.problems_fixed) });
const afterMerge = (raw: Raw): DoingAfterMerge => ({ state: word(raw.state), settled: count(raw.settled), reverted: count(raw.reverted), followed_by_fix: count(raw.followed_by_fix), pending: count(raw.pending), limit: text(raw.limit) });

/** A report that could not run prints its status and nothing else. */
const bare = (body: Raw): boolean => typeof body.status === "string" && Object.keys(body).every((k) => k === "status" || k === "schema_version");

export function readMisses(workspaceId: number, body: unknown): DoingMisses | null {
  if (!isRecord(body) || !(isRecord(body.passed) || bare(body))) return null;
  const rules = part(body, "rules");
  const each = part(body, "self_review");
  const outcome = (key: string): DoingMisses["passed"] => ({ ...later(part(body, key)), after_merge: afterMerge(part(part(body, key), "after_merge")) });
  return {
    workspace_id: workspaceId,
    status: word(body.status),
    min_runs: count(rules.min_runs),
    after_merge_days: count(rules.after_merge_days),
    passed: outcome("passed"),
    escalated: outcome("escalated"),
    not_run: count(each.not_run),
    switched_off: count(each.switched_off),
    not_finished: count(each.not_finished),
    months: (Array.isArray(body.by_month) ? body.by_month.filter(isRecord) : []).slice(-MONTHS_MAX).map((m) => ({ month: monthOf(m.month), passed: later(part(m, "passed")), escalated: later(part(m, "escalated")) })),
  };
}

// ---- review-rounds ---------------------------------------------------------------------------------------------------------

export interface DoingRoundCount {
  readonly state: string;
  readonly prs: number | null;
  readonly zero: number | null;
  readonly one: number | null;
  readonly two: number | null;
  readonly three_or_more: number | null;
  readonly total: number | null;
  readonly average: number | null;
}

export interface DoingRounds {
  readonly workspace_id: number;
  readonly status: string;
  readonly min_runs: number | null;
  readonly rounds: DoingRoundCount;
  /** Self-review's own rounds: shown apart, never added to `rounds`. */
  readonly self_rounds: DoingRoundCount;
  readonly escalated: { readonly state: string; readonly prs: number | null; readonly escalated: number | null };
  /** Merged PRs the checkout's history shows, and those with no review record. */
  readonly merged: { readonly state: string; readonly prs: number | null; readonly no_data: number | null };
  readonly causes: {
    readonly state: string;
    readonly with_cause: number | null;
    readonly unknown: number | null;
    readonly each: readonly DoingCount[];
    readonly most_common: readonly string[];
    readonly oldest: string | null;
    readonly newest: string | null;
  };
  readonly months: readonly { readonly month: string | null; readonly rounds: DoingRoundCount }[];
}

const roundCount = (raw: Raw): DoingRoundCount => ({ state: word(raw.state), prs: count(raw.prs), zero: count(raw.zero), one: count(raw.one), two: count(raw.two), three_or_more: count(raw.three_or_more), total: count(raw.total), average: amount(raw.average) });

export function readRounds(workspaceId: number, body: unknown): DoingRounds | null {
  if (!isRecord(body) || !((isRecord(body.rounds) && isRecord(body.causes)) || bare(body))) return null;
  const escalated = part(body, "escalated");
  const merged = part(body, "merged");
  const causes = part(body, "causes");
  return {
    workspace_id: workspaceId,
    status: word(body.status),
    min_runs: count(part(body, "rules").min_runs),
    rounds: roundCount(part(body, "rounds")),
    self_rounds: roundCount(part(body, "self_review_rounds")),
    escalated: { state: word(escalated.state), prs: count(escalated.prs), escalated: count(escalated.escalated) },
    merged: { state: word(merged.state), prs: count(merged.prs), no_data: count(merged.no_data) },
    causes: { state: word(causes.state), with_cause: count(causes.rounds_with_cause), unknown: count(causes.cause_unknown), each: countsOf(causes.by_cause), most_common: texts(causes.most_common), oldest: text(causes.oldest), newest: text(causes.newest) },
    months: (Array.isArray(body.by_month) ? body.by_month.filter(isRecord) : []).slice(-MONTHS_MAX).map((m) => ({ month: monthOf(m.month), rounds: roundCount(part(m, "rounds")) })),
  };
}

// ---- requirement-check -------------------------------------------------------------------------------------------------------

/** The trial of the check before planning: its state and counts. Never what it found. */
export interface DoingTrial {
  readonly workspace_id: number;
  readonly status: string;
  readonly trial: string;
  readonly finished: boolean | null;
  readonly answer: string | null;
  readonly judged: number | null;
  readonly marked: number | null;
  readonly waiting: number | null;
  readonly stops_right: number | null;
  readonly stops_wrong: number | null;
  readonly misses: number | null;
  readonly not_checked: number | null;
  readonly invalid: number | null;
  readonly unreadable: number | null;
  /** Marks still missing for an answer. */
  readonly needed_items: number | null;
  readonly needed_stops: number | null;
  readonly ends_at: number | null;
  readonly count_started_again: boolean | null;
}

const ANSWERS: ReadonlySet<string> = new Set(["passed", "did not pass", "not enough evidence"]);

export function readTrial(workspaceId: number, body: unknown): DoingTrial | null {
  if (!isRecord(body) || !(typeof body.trial === "string" || bare(body))) return null;
  // Fixed words only: the report holds no text of a hole, and none could pass through here.
  const answer = typeof body.answer === "string" ? (ANSWERS.has(body.answer) ? body.answer : "unknown") : null;
  const one = (value: unknown, words: readonly string[]): string => (typeof value === "string" && words.includes(value) ? value : "unknown");
  return {
    workspace_id: workspaceId,
    status: one(body.status, ["ok", "unavailable", "unreadable"]),
    trial: one(body.trial, ["on", "off", "unreadable"]),
    finished: flag(body.finished),
    answer,
    judged: count(body.judged),
    marked: count(body.marked),
    waiting: count(body.waiting),
    stops_right: count(body.stops_right),
    stops_wrong: count(body.stops_wrong),
    misses: count(body.misses),
    not_checked: count(body.not_checked),
    invalid: count(body.invalid),
    unreadable: count(body.unreadable),
    needed_items: count(body.needed_items),
    needed_stops: count(body.needed_stops),
    ends_at: count(body.ends_at),
    count_started_again: flag(body.count_started_again),
  };
}
