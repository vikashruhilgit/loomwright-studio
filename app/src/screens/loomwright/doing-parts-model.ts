// The parts of "How Loomwright is doing" (D286) that Loomwright's newer reports fill, in words: the steps of a run, what
// self-review missed, review rounds, the two reviewers, and the trial. Every answer and number is the report's own; this
// file only says them. A number it left out has its own words, never 0.
import type {
  LoomwrightDoingCount,
  LoomwrightDoingLater,
  LoomwrightDoingMeasure,
  LoomwrightDoingProject,
  LoomwrightDoingReviewer,
  LoomwrightDoingReviewers,
  LoomwrightDoingRoundCount,
  LoomwrightDoingStep,
  LoomwrightDoingStepRun,
  LoomwrightDoingSum,
  LoomwrightDoingTrial,
} from "../../api/contract";
import type { BadgeTone } from "../../components/Badge/Badge";
import { countText } from "../../components/format";
import { safe } from "../settings/model";
import { countOf, dayOf, versionsText } from "./doing-model";
import { readableName } from "./model";

/** Why a project has no figures from `report`, or null when it has them. */
export function noFiguresText(p: LoomwrightDoingProject, report: string): string | null {
  if (p.problem === "workspace_unavailable") return "Its folder can't be read.";
  if (p.problem === "loomwright_unavailable") return "No Loomwright was found for it.";
  const r = p.reports.find((x) => x.report === report);
  if (r === undefined) return "Not read yet. Refresh reads it.";
  if (r.result === "ok" || r.stale) return null;
  if (r.running) return "Reading now.";
  if (r.result === "failed") return `The report failed: ${safe(r.reason ?? "no reason given").replace(/\.$/, "")}.`;
  if (r.result === "unknown_shape") return "The report is in a form Studio can't read.";
  return r.declared ? "Not read yet. Refresh reads it." : `${versionsText([p.plugin_version])} has no report for this. Update Loomwright to get it.`;
}

/** What to say beside figures that may be old; null when they are from the last reading. */
export function oldFiguresText(p: LoomwrightDoingProject, report: string): string | null {
  const r = p.reports.find((x) => x.report === report);
  if (r === undefined || !r.stale) return r?.running === true ? "Reading again." : null;
  return `From an earlier reading. The last one failed: ${safe(r.reason ?? "no reason given").replace(/\.$/, "")}.`;
}

/** A report that ran and says it has nothing, or could not look; null when it has figures. */
export function emptyText(status: string, nothing: string, error: string | null = null): string | null {
  if (status === "ok") return null;
  if (status === "no_data") return nothing;
  return `Loomwright could not read its own records${error === null ? "" : ` (${safe(error).replace(/_/g, " ")})`}.`;
}

export const numberText = (n: number | null, none = "Not recorded"): string => (n === null ? none : countText(n));

/** Seconds as "45 s", "21 min", "3 h 5 min". */
export function secondsText(seconds: number): string {
  if (seconds < 60) return `${Math.round(seconds)} s`;
  const minutes = Math.round(seconds / 60);
  return minutes < 60 ? `${minutes} min` : `${Math.floor(minutes / 60)} h${minutes % 60 === 0 ? "" : ` ${minutes % 60} min`}`;
}

// ---- The steps of a run ----------------------------------------------------------------------------------------------------

const SHORT: Readonly<Record<string, string>> = { requirement: "Requirement", planning: "Plan", plan_review: "Plan review", build: "Build", checks: "Checks", self_review: "Self-review", pr_review: "PR review", merge: "Merge" };
const own = <T>(map: Readonly<Record<string, T>>, key: string): T | undefined => (Object.hasOwn(map, key) ? map[key] : undefined);

export const stepName = (s: Pick<LoomwrightDoingStep, "id" | "name">): string => own(SHORT, s.id) ?? (s.name === null ? readableName(safe(s.id)) : safe(s.name));

const ANSWERS: Readonly<Record<string, { readonly text: string; readonly tone: BadgeTone }>> = {
  as_expected: { text: "As expected", tone: "ok" },
  not_as_expected: { text: "Not as expected", tone: "attention" },
  not_enough_runs: { text: "Not enough runs", tone: "neutral" },
  no_rule: { text: "No rule for it", tone: "neutral" },
  no_data: { text: "No data yet", tone: "neutral" },
};
export const stepAnswer = (answer: string): { readonly text: string; readonly tone: BadgeTone } => own(ANSWERS, answer) ?? { text: readableName(safe(answer)), tone: "neutral" };

const OUTCOMES: Readonly<Record<string, string>> = { finished: "finished", failed: "failed", skipped: "skipped", switched_off: "switched off", waiting: "waiting for you", in_progress: "in progress", not_run: "ended before it", no_data: "with no record" };
export const outcomeText = (id: string): string => own(OUTCOMES, id) ?? safe(id).replace(/_/g, " ");

/** The one line under a step: what stands out in it. */
export function stepLine(s: LoomwrightDoingStep): string {
  const of = (id: string): number => s.outcomes.find((o) => o.id === id)?.count ?? 0;
  if (s.recorded === null || s.recorded === 0) return "Not recorded";
  const said = ["failed", "skipped", "switched_off", "waiting"].filter((id) => of(id) > 0).map((id) => `${countText(of(id))} ${outcomeText(id)}`);
  if (s.asked !== null && s.asked.runs > 0) said.push(`${countText(s.asked.runs)} asked you`);
  if (said.length === 0 && s.repeated !== null && s.repeated.runs > 0) said.push(`${countText(s.repeated.runs)} repeated`);
  return said.length === 0 ? `${countText(of("finished"))} of ${countText(s.recorded)} finished` : said.slice(0, 2).join(", ");
}

/** Every outcome with a run in it, "167 finished, 1 failed". */
export const outcomesText = (each: readonly LoomwrightDoingCount[]): string => each.filter((o) => o.count > 0).map((o) => `${countText(o.count)} ${outcomeText(o.id)}`).join(", ") || "Not recorded";

const INCLUDES: Readonly<Record<string, string>> = { owner_waits: "waits for you", requirement: "reading the requirement", plan_review: "plan review" };

export function timeOfStep(s: LoomwrightDoingStep): string {
  if (s.seconds === null || s.seconds.median === null) return "Not recorded";
  const holds = s.seconds_include.map((i) => own(INCLUDES, i) ?? safe(i).replace(/_/g, " "));
  return `${secondsText(s.seconds.median)} in the middle run of ${s.seconds.runs}${holds.length === 0 ? "" : `, with ${holds.length === 1 ? holds[0] : `${holds.slice(0, -1).join(", ")} and ${holds[holds.length - 1]}`}`}`;
}

export const tokensOfStep = (context: LoomwrightDoingMeasure | null, output: LoomwrightDoingMeasure | null): string => {
  const each = ([["read", context], ["written", output]] as const).flatMap(([word, m]) => (m === null || m.median === null ? [] : [`${countText(Math.round(m.median))} ${word}`]));
  return each.length === 0 ? "Not reported" : `${each.join(", ")} in the middle run of ${(context ?? output)?.runs ?? 0}`;
};

export const runTokensText = (r: Pick<LoomwrightDoingStepRun, "tokens_context" | "tokens_output">): string =>
  ([["read", r.tokens_context], ["written", r.tokens_output]] as const).flatMap(([word, n]) => (n === null ? [] : [`${countText(n)} ${word}`])).join(", ") || "Not reported";

export function ruleText(s: LoomwrightDoingStep): string {
  if (s.rule === null || s.rule.expected === null) return "Loomwright has no rule for this step.";
  const least = s.rule.at_least === null ? "" : `, in ${s.rule.at_least >= 1 ? "every run" : `at least ${Math.round(s.rule.at_least * 100)}% of runs`}`;
  return `${safe(s.rule.expected).replace(/^./, (c) => c.toUpperCase())}${least}. ${s.judged === null || s.judged === 0 ? "No run could be judged yet." : `True in ${numberText(s.met, "an unknown number")} of ${countOf(s.judged, "run", "runs")} it could judge.`}`;
}

export const happenedText = (h: LoomwrightDoingStep["repeated"]): string => (h === null ? "Not recorded" : `${countText(h.runs)}${h.of === null ? "" : ` of ${countText(h.of)}`} runs${h.total === null || h.runs === 0 ? "" : `, ${countText(h.total)} times in all`}`);

// ---- What self-review missed ---------------------------------------------------------------------------------------------------

/** Why there is no number for a count's `state`. */
const STATES: Readonly<Record<string, string>> = { no_data: "No data yet", not_run: "Did not run", switched_off: "Switched off", not_enough_runs: "Not enough runs", pending: "Too new to say" };
export const stateText = (state: string): string => own(STATES, state) ?? "Not known";

/** "38 of 119 runs (32%)". */
export function laterText(l: LoomwrightDoingLater, minRuns: number | null): string {
  if (l.runs === null || l.runs === 0 || l.with_problem === null) return stateText(l.state === "ok" ? "no_data" : l.state);
  return `${countText(l.with_problem)} of ${countOf(l.runs, "run", "runs")}${l.share_percent !== null ? ` (${l.share_percent}%)` : l.state === "not_enough_runs" && minRuns !== null ? ` (a share needs ${minRuns})` : ""}`;
}

export const problemsText = (l: LoomwrightDoingLater): string => (l.confirmed === null || l.runs === null || l.runs === 0 ? stateText(l.state === "ok" ? "no_data" : l.state) : `${countText(l.confirmed)}, ${numberText(l.fixed, "an unknown number")} fixed`);

// ---- Review rounds ---------------------------------------------------------------------------------------------------------------

const CAUSES: Readonly<Record<string, string>> = { convention_mismatch: "Not in the project's style", quality_gap: "Quality not good enough", execution_bug: "A bug in the change", missing_context: "Something it didn't know", plan_gap: "A gap in the plan", scope_too_large: "Too much in one change" };
export const causeText = (id: string): string => own(CAUSES, id) ?? readableName(safe(id));

export const averageText = (r: LoomwrightDoingRoundCount, minRuns: number | null): string => (r.average !== null ? String(r.average) : r.state === "not_enough_runs" && minRuns !== null ? `Needs ${minRuns} PRs` : stateText(r.state));

/** From when the named causes are: old ones may not describe today. */
export function causesFrom(oldest: string | null, newest: string | null, now: Date): string {
  if (oldest === null || newest === null) return "";
  return oldest === newest ? `From ${dayOf(oldest, now)}.` : `From ${dayOf(oldest, now)} to ${dayOf(newest, now)}.`;
}

// ---- The two reviewers -----------------------------------------------------------------------------------------------------------

export const reviewerName = (r: LoomwrightDoingReviewer): string => (r.provider === null ? "Not known" : safe(r.provider).replace(/^./, (c) => c.toUpperCase()));
export const roleText = (role: string): string => (role === "first" ? "First" : role === "second" ? "Second" : safe(role));

export function sumText(s: LoomwrightDoingSum, words: (n: number) => string): string {
  if (s.total === null) return "Not reported";
  return `${words(s.total)}${s.known !== null && s.rounds !== null && s.known < s.rounds ? ` (${s.known} of ${s.rounds} rounds)` : ""}`;
}

/** Why there is nothing to compare. */
export function noReviewersText(r: LoomwrightDoingReviewers): string | null {
  const failed = emptyText(r.status, "", r.error);
  if (failed !== null && failed !== "") return failed;
  if (r.reviewers.length > 0) return null;
  return r.setting === "off" ? "The second reviewer is switched off, and no run has a record of one." : r.setting === "on" ? "The second reviewer is on. No run has a record of one yet." : "No run has a record of a second reviewer yet.";
}

// ---- The trial ---------------------------------------------------------------------------------------------------------------------

export function trialBadge(t: LoomwrightDoingTrial): { readonly text: string; readonly tone: BadgeTone } {
  if (t.status !== "ok") return { text: "Can't be read", tone: "neutral" };
  if (t.answer !== null) return t.answer === "passed" ? { text: "Passed", tone: "ok" } : t.answer === "did not pass" ? { text: "Did not pass", tone: "attention" } : { text: t.answer === "not enough evidence" ? "Not enough evidence" : "Finished", tone: "neutral" };
  return t.trial === "on" ? { text: "Running", tone: "accent" } : t.trial === "off" ? { text: "Switched off", tone: "neutral" } : { text: "On or off: not known", tone: "neutral" };
}

/** Why it has no counts to show; null when it has some. */
export function noTrialText(t: LoomwrightDoingTrial): string | null {
  if (t.status === "unavailable") return "Loomwright can't run this trial here.";
  if (t.status !== "ok") return "Loomwright could not read the trial's records.";
  const any = [t.judged, t.marked, t.waiting, t.not_checked, t.invalid, t.unreadable, t.misses].some((n) => n !== null && n > 0);
  if (any) return null;
  return t.trial === "on" ? "It is on. No requirement has been checked yet." : t.trial === "off" ? "It is off and has no records." : "Loomwright can't tell whether it is on, and it has no records.";
}

/** The trial's counts. What only the owner's marks can say has no number before the first mark. */
export function trialCounts(t: LoomwrightDoingTrial): readonly (readonly [string, string])[] {
  const marks = (n: number | null): string => (t.marked === null || t.marked === 0 ? "No data yet" : numberText(n));
  return [
    ["Checked", numberText(t.judged)],
    ["Marked by you", numberText(t.marked)],
    ["Waiting for your mark", numberText(t.waiting)],
    ["Stops right", marks(t.stops_right)],
    ["Stops wrong", marks(t.stops_wrong)],
    ["Holes missed", marks(t.misses)],
    ...([["Could not be checked", t.not_checked], ["Answers not usable", t.invalid], ["Records not readable", t.unreadable]] as const).flatMap(([label, n]) => (n === null || n === 0 ? [] : [[label, countText(n)] as const])),
  ];
}

export function trialNeeds(t: LoomwrightDoingTrial): string | null {
  if (t.answer !== null) return null;
  const parts = [t.needed_items === null || t.needed_items === 0 ? null : `${countOf(t.needed_items, "more mark", "more marks")}`, t.needed_stops === null || t.needed_stops === 0 ? null : `${countOf(t.needed_stops, "more marked stop", "more marked stops")}`].filter((x) => x !== null);
  return parts.length === 0 ? null : `An answer needs ${parts.join(" and ")}.`;
}
