// "How Loomwright is doing" (D286): one read-only view over the stored bodies of Loomwright's reports
// (`DOING_REPORTS`) across every saved project. The page draws it as it is.
//
// Studio scores nothing. A verdict, a reason, a name and an on/off state are Loomwright's own words, passed on; a
// figure is a report's own count, or a sum of them. A verdict is never merged across projects: each one keeps the
// projects it is from. A value the report left out stays `null`, never 0.
//
// Adding across projects. Two checkouts of one repo hold the same runs, so a sum needs the scorecard's run ids
// (`run_sets`, Loomwright's `build-feature-scorecard.sh --json`):
//   - one checkout's ids all in another's, same repo: the smaller is a copy, and only the larger counts;
//   - two of one repo where neither holds the other's: shown apart, never added, as the scorecard's contract says;
//   - two repos: their ids are not compared (an id is only a run's place in its own repo), and the counts add;
//   - ids missing or cut: shown apart. So is a project of an unknown repo that shares an id with another.
// `loop-evidence` prints no run ids, so its figures are never added.
//
// The other five reports' parts (`./doing-parts.ts`) are each one project's own, never added, so ids don't matter there.
//
// Everything read here is untrusted report data: text is one line, cleaned and clipped, and never followed.
import { readRunText } from "../fence/read-plain.js";
import { lstatSync } from "node:fs";
import { join } from "node:path";
import { MISSES_REPORT, REVIEWERS_REPORT, ROUNDS_REPORT, STEPS_REPORT, TRIAL_REPORT, count, isRecord, monthOf, readMisses, readReviewers, readRounds, readSteps, readTrial, text } from "./doing-parts.js";
import type { DoingMisses, DoingReviewers, DoingRounds, DoingSteps, DoingTrial, Raw } from "./doing-parts.js";

export const SCORECARD_REPORT = "feature-scorecard";
export const LOOP_REPORT = "loop-evidence";
/** The reports this view reads, and the ones its Refresh runs: in this order, the slow ones last. */
export const DOING_REPORTS = [SCORECARD_REPORT, TRIAL_REPORT, REVIEWERS_REPORT, ROUNDS_REPORT, LOOP_REPORT, STEPS_REPORT, MISSES_REPORT] as const;

/** Reports Studio shows elsewhere. A declared report outside these lists is named on the page, so a new one is never missed. */
const SHOWN_ELSEWHERE: ReadonlySet<string> = new Set(["backlog", "janitor", "curation-status", "machine-load", "machine-health", "setup-status", "automation-profile.get", "routing-status", "fill-plan"]);

const FEATURES_MAX = 200;
const MONTHS_MAX = 240;
const NOTES_MAX = 20;

/** Whether `path` holds Loomwright's own source: its plugin folder names itself so. Reads one small file. */
export function isLoomwrightSource(path: string): boolean {
  try {
    const manifest = join(path, "loomwright", ".claude-plugin", "plugin.json");
    const at = lstatSync(manifest);
    if (!at.isFile() || at.size > 64 * 1024) return false;
    return (JSON.parse(readRunText(manifest)) as { name?: unknown } | null)?.name === "loomwright";
  } catch {
    return false;
  }
}

// ---- What the view is made from ---------------------------------------------------------------------------------

/** One report of one project, as stored: its last run and its last good body (raw). */
export interface DoingReportInput {
  readonly report: string;
  readonly declared: boolean;
  readonly running: boolean;
  readonly status: string | null;
  readonly reason: string | null;
  readonly finished_at: string | null;
  /** The Loomwright version of the last run. */
  readonly plugin_version: string | null;
  /** The body is an earlier good one: the last run failed. */
  readonly stale: boolean;
  readonly body: unknown;
}

export interface DoingProjectInput {
  readonly workspace_id: number;
  readonly path: string;
  readonly repo: string | null;
  /** The installed Loomwright's version, or null when none resolves. */
  readonly plugin_version: string | null;
  readonly problem: "workspace_unavailable" | "loomwright_unavailable" | null;
  /** The project is Loomwright's own source (`isLoomwrightSource`). */
  readonly is_loomwright: boolean;
  readonly reports: readonly DoingReportInput[];
}

// ---- The view -----------------------------------------------------------------------------------------------------

export interface DoingReport {
  readonly report: string;
  readonly declared: boolean;
  readonly running: boolean;
  /** When the last run ended, good or not; null when it never has. */
  readonly read_at: string | null;
  /** `none`: never run here. `unknown_shape`: it ran and Studio can't read what it printed. */
  readonly result: "ok" | "failed" | "unknown_shape" | "none";
  readonly reason: string | null;
  /** The figures shown are from an earlier good run. */
  readonly stale: boolean;
  readonly plugin_version: string | null;
}

export interface DoingProject {
  readonly workspace_id: number;
  readonly path: string;
  readonly repo: string | null;
  readonly plugin_version: string | null;
  readonly problem: "workspace_unavailable" | "loomwright_unavailable" | null;
  /** Loomwright's own source: where a finding about Loomwright becomes a requirement (D287). */
  readonly is_loomwright: boolean;
  readonly reports: readonly DoingReport[];
  /** Whether its scorecard carries Loomwright's plain verdicts; null when it has no scorecard. */
  readonly plain_verdicts: boolean | null;
  /** Declared reports Studio has no place for yet. */
  readonly new_reports: readonly string[];
}

/** How many said yes, out of how many the report knows. */
export interface DoingShare {
  readonly yes: number;
  readonly known: number;
}

/** One project's results, counted from the `run` lines of its `loop-evidence`. */
export interface DoingTotals {
  readonly workspace_id: number;
  readonly runs: number;
  readonly merged: DoingShare;
  readonly clean: DoingShare;
  /** No revert or follow-up fix to the same files within 14 days. */
  readonly lasting: DoingShare;
  /** Merged less than 14 days ago, so not known yet. */
  readonly lasting_too_soon: number;
  /** Runs with at most one review round, of those whose rounds are recorded. */
  readonly one_round: DoingShare;
  /** Runs whose real token use is recorded. */
  readonly cost_known: number;
  /** What the report says it could not see. */
  readonly notes: readonly string[];
}

export type DoingActivity = "ran" | "never_ran" | "no_data" | "not_recorded" | "unreadable" | "unknown";

/** Loomwright's own plain verdict. `value` null: it judges this feature not at all, and `reason` says why. */
export interface DoingVerdict {
  readonly value: string | null;
  readonly runs: number | null;
  readonly caught: number | null;
  readonly reason: string | null;
}

export interface DoingMonth {
  /** `YYYY-MM`; null for runs with no readable date. */
  readonly month: string | null;
  readonly ran: number | null;
  readonly caught: number | null;
}

/** One feature in one project. */
export interface DoingFeaturePart {
  readonly workspace_id: number;
  /** `null`: this Loomwright doesn't say. */
  readonly state: "on" | "off" | "unknown" | null;
  readonly state_reason: string | null;
  readonly runs_when: string | null;
  readonly activity: DoingActivity;
  /** Why its records could not be read. */
  readonly problem: string | null;
  readonly runs_on_record: number | null;
  readonly ran: number | null;
  /** null: what it catches is not recorded. */
  readonly caught: number | null;
  /** Loomwright's own text (`real:…`, `proxy:…`); null when not reported. */
  readonly cost: string | null;
  readonly last_used: string | null;
  /** null: this Loomwright gives no plain verdict. */
  readonly verdict: DoingVerdict | null;
  readonly months: readonly DoingMonth[] | null;
  /** This checkout holds only runs that another one of the same repo holds too: they are counted there. */
  readonly counted_in: number | null;
}

export interface DoingFeature {
  readonly id: string;
  /** null: this Loomwright gives no plain name. */
  readonly name: string | null;
  readonly about: string | null;
  readonly parts: readonly DoingFeaturePart[];
  /** The figures over every project with runs, each run once; null when they must stay apart (`apart`). */
  readonly together: { readonly activity: DoingActivity; readonly ran: number | null; readonly caught: number | null; readonly last_used: string | null } | null;
  readonly apart: "no_run_ids" | "copies" | null;
}

export interface DoingView {
  /** Every saved project, whatever `workspace` asks for. */
  readonly projects: readonly DoingProject[];
  /** The project the figures are for; null is all of them. */
  readonly workspace: number | null;
  readonly totals: readonly DoingTotals[];
  readonly features: readonly DoingFeature[];
  /** Loomwright's verdict rule in its own words; one per wording. */
  readonly rules: readonly string[];
  /** Each project's own, for the ones whose report was read. Never added. */
  readonly steps: readonly DoingSteps[];
  readonly reviewers: readonly DoingReviewers[];
  readonly misses: readonly DoingMisses[];
  readonly rounds: readonly DoingRounds[];
  readonly trials: readonly DoingTrial[];
}

// ---- Reading values -------------------------------------------------------------------------------------------------

const own = (raw: Raw, key: string): unknown => (Object.hasOwn(raw, key) ? raw[key] : undefined);

/** `loop-evidence` prints every number as text; `-` is not recorded. */
const countText = (value: unknown): number | null => (typeof value === "string" && /^[0-9]{1,9}$/.test(value) ? Number(value) : count(value));

// ---- loop-evidence ---------------------------------------------------------------------------------------------------

/** `yes`, or `no` with its reason after it; anything else (`insufficient_data`, `pending(<14d)`, `-`) is not known. */
function answer(value: unknown): boolean | null {
  if (typeof value !== "string") return null;
  if (/^yes\b/.test(value)) return true;
  return /^no\b/.test(value) ? false : null;
}

const share = (answers: readonly (boolean | null)[]): DoingShare => ({ yes: answers.filter((a) => a === true).length, known: answers.filter((a) => a !== null).length });

/** null: not this report. */
export function readTotals(workspaceId: number, body: unknown): DoingTotals | null {
  if (!Array.isArray(body)) return null;
  const lines = body.filter(isRecord);
  if (!lines.some((l) => l.type === "run" || l.type === "meta" || l.type === "data_quality" || l.type === "era_bucket")) return null;
  const runs = lines.filter((l) => l.type === "run");
  const quality = lines.find((l) => l.type === "data_quality");
  const notes = quality !== undefined && Array.isArray(quality.notes) ? quality.notes.slice(0, NOTES_MAX).flatMap((n) => text(n) ?? []) : [];
  const rounds = runs.map((r) => countText(r.review_rounds));
  return {
    workspace_id: workspaceId,
    runs: runs.length,
    merged: share(runs.map((r) => answer(r.landed))),
    clean: share(runs.map((r) => answer(r.clean))),
    lasting: share(runs.map((r) => answer(r.durable))),
    lasting_too_soon: runs.filter((r) => typeof r.durable === "string" && r.durable.startsWith("pending")).length,
    one_round: share(rounds.map((n) => (n === null ? null : n <= 1))),
    cost_known: runs.filter((r) => typeof r.cheap === "string" && /^real:[0-9]/.test(r.cheap)).length,
    notes: notes.filter((n) => !n.toLowerCase().startsWith("none")),
  };
}

// ---- feature-scorecard ------------------------------------------------------------------------------------------------

interface Scorecard {
  readonly features: readonly { readonly id: string; readonly name: string | null; readonly about: string | null; readonly part: DoingFeaturePart; readonly ids: ReadonlySet<string> | null }[];
  readonly rule: string | null;
  readonly plain: boolean;
}

const ACTIVITIES: ReadonlySet<string> = new Set(["ran", "never_ran", "no_data", "not_recorded", "unreadable"]);

/** Loomwright's `activity`; an older scorecard has none, so its counts and old verdict say which it is. */
function activityOf(raw: Raw, ran: number | null, onRecord: number | null): DoingActivity {
  const said = own(raw, "activity");
  if (typeof said === "string") return ACTIVITIES.has(said) ? (said as DoingActivity) : "unknown";
  if (typeof raw.verdict === "string" && raw.verdict.startsWith("unreadable")) return "unreadable";
  if (raw.verdict === "no record") return "not_recorded";
  if (onRecord === null || ran === null) return "unknown";
  return onRecord === 0 ? "no_data" : ran === 0 ? "never_ran" : "ran";
}

function monthsOf(value: unknown): DoingMonth[] | null {
  if (!Array.isArray(value)) return null;
  return value.filter(isRecord).slice(-MONTHS_MAX).map((m) => ({ month: monthOf(m.month), ran: count(m.ran), caught: count(m.caught) }));
}

function partOf(workspaceId: number, raw: Raw): DoingFeaturePart {
  const ran = count(raw.ran);
  const onRecord = count(raw.runs_available);
  const state = isRecord(raw.state) ? raw.state : undefined;
  const verdict = isRecord(raw.plain_verdict) ? raw.plain_verdict : undefined;
  const cost = typeof raw.cost_total === "number" ? String(raw.cost_total) : text(raw.cost_total);
  const activity = activityOf(raw, ran, onRecord);
  const old = text(raw.verdict);
  return {
    workspace_id: workspaceId,
    state: state === undefined ? null : state.value === "on" || state.value === "off" ? state.value : "unknown",
    state_reason: text(state?.reason),
    runs_when: text(state?.runs_when),
    activity,
    problem: activity === "unreadable" ? (old?.replace(/^unreadable:\s*/, "") ?? null) : null,
    runs_on_record: onRecord,
    ran,
    caught: count(raw.caught),
    cost: cost === "unknown" || cost === "none" ? null : cost,
    last_used: text(raw.last_fired),
    verdict: verdict === undefined ? null : { value: text(verdict.value), runs: count(verdict.runs), caught: count(verdict.caught), reason: text(verdict.reason) },
    months: monthsOf(own(raw, "by_month")),
    counted_in: null,
  };
}

/** Each run set's ids, by its `records`; null when Loomwright printed none, or not one for each run. */
function runIdsOf(body: Raw): ReadonlyMap<string, ReadonlySet<string> | null> {
  const sets = new Map<string, ReadonlySet<string> | null>();
  for (const set of Array.isArray(body.run_sets) ? body.run_sets.filter(isRecord) : []) {
    if (typeof set.records !== "string") continue;
    const ids = Array.isArray(set.ids) ? new Set(set.ids.filter((id): id is string => typeof id === "string" && id !== "")) : null;
    sets.set(set.records, ids !== null && ids.size === count(set.count) ? ids : null);
  }
  return sets;
}

/** null: not this report. */
function readScorecard(workspaceId: number, body: unknown): Scorecard | null {
  if (!isRecord(body) || !Array.isArray(body.features)) return null;
  const sets = runIdsOf(body);
  const seen = new Set<string>();
  const features = body.features.slice(0, FEATURES_MAX).flatMap((raw) => {
    const id = isRecord(raw) ? text(raw.id) : null;
    if (id === null || seen.has(id)) return [];
    seen.add(id);
    const feature = raw as Raw;
    return [{ id, name: text(feature.name), about: text(feature.about), part: partOf(workspaceId, feature), ids: (typeof feature.run_set === "string" ? sets.get(feature.run_set) : null) ?? null }];
  });
  if (features.length === 0 && body.features.length > 0) return null;
  return { features, rule: isRecord(body.verdict_rule) ? text(body.verdict_rule.text) : null, plain: features.some((f) => f.part.verdict !== null) };
}

// ---- One feature over the projects ---------------------------------------------------------------------------------------

interface Held {
  readonly part: DoingFeaturePart;
  readonly ids: ReadonlySet<string> | null;
  readonly repo: string | null;
}

/** How many of `a` are in `b`. */
function inCommon(a: ReadonlySet<string>, b: ReadonlySet<string>): number {
  let n = 0;
  for (const id of a) if (b.has(id)) n += 1;
  return n;
}

/** Two projects that may hold the same runs, once every whole copy is set aside. */
const maybeCopies = (a: Held, b: Held): boolean => (a.repo !== null && b.repo !== null ? a.repo === b.repo : a.ids !== null && b.ids !== null && inCommon(a.ids, b.ids) > 0);

/** The project whose runs hold all of `held`'s, same repo: the larger set, or with equal sets the first listed. */
function copyOf(held: Held, index: number, all: readonly Held[]): Held | undefined {
  const { ids, repo } = held;
  if (ids === null || repo === null) return undefined;
  return all.find((other, i) => i !== index && other.repo === repo && other.ids !== null && inCommon(ids, other.ids) === ids.size && (other.ids.size > ids.size || i < index));
}

const sum = (values: readonly (number | null)[]): number | null => (values.some((v) => v === null) ? null : values.reduce<number>((a, v) => a + (v ?? 0), 0));
const latest = (values: readonly (string | null)[]): string | null => values.reduce((a, v) => (v !== null && (a === null || v > a) ? v : a), null);

const ORDER: readonly DoingActivity[] = ["ran", "never_ran", "unreadable", "unknown", "no_data", "not_recorded"];

function overProjects(held: readonly Held[]): Pick<DoingFeature, "parts" | "together" | "apart"> {
  // Only a project with runs on record can be counted, or be a copy.
  const holds = held.filter((h) => h.part.activity === "ran" || h.part.activity === "never_ran");
  const copies = new Map<DoingFeaturePart, number>();
  holds.forEach((h, i) => {
    // A copy of a copy is counted where the largest one is.
    let at = copyOf(h, i, holds);
    for (let next = at; next !== undefined; next = copyOf(next, holds.indexOf(next), holds)) at = next;
    if (at !== undefined) copies.set(h.part, at.part.workspace_id);
  });
  const parts = held.map(({ part }) => ({ ...part, counted_in: copies.get(part) ?? null }));
  // A project it never ran in adds nothing, so only the ones it ran in need ids.
  const ran = holds.filter((h) => !copies.has(h.part) && h.part.activity === "ran");
  if (ran.length > 1) {
    if (ran.some((h) => h.ids === null)) return { parts, together: null, apart: "no_run_ids" };
    if (ran.some((h, i) => ran.slice(i + 1).some((o) => maybeCopies(h, o)))) return { parts, together: null, apart: "copies" };
  }
  const activity = ORDER.find((a) => parts.some((p) => p.activity === a)) ?? "unknown";
  return {
    parts,
    together: { activity, ran: holds.length === 0 ? null : sum(ran.map((h) => h.part.ran)), caught: ran.length === 0 ? null : sum(ran.map((h) => h.part.caught)), last_used: latest(ran.map((h) => h.part.last_used)) },
    apart: null,
  };
}

// ---- The whole view --------------------------------------------------------------------------------------------------------

function reportOf(input: DoingReportInput, readable: boolean): DoingReport {
  const has = input.body !== undefined;
  const failed = input.status !== null && input.status !== "ok";
  return {
    report: input.report,
    declared: input.declared,
    running: input.running,
    read_at: input.finished_at,
    result: failed ? "failed" : !has ? "none" : readable ? "ok" : "unknown_shape",
    reason: failed ? (text(input.reason) ?? input.status) : null,
    stale: input.stale && has && readable,
    plugin_version: text(input.plugin_version),
  };
}

/** The view over `inputs`; with `workspace`, the figures are that one project's. Pure. */
export function doingView(inputs: readonly DoingProjectInput[], workspace: number | null): DoingView {
  const projects: DoingProject[] = [];
  const totals: DoingTotals[] = [];
  const rules: string[] = [];
  const steps: DoingSteps[] = [];
  const reviewers: DoingReviewers[] = [];
  const misses: DoingMisses[] = [];
  const rounds: DoingRounds[] = [];
  const trials: DoingTrial[] = [];
  const features = new Map<string, { name: string | null; about: string | null; held: Held[] }>();
  for (const input of inputs) {
    const chosen = workspace === null || workspace === input.workspace_id;
    const find = (name: string): DoingReportInput => input.reports.find((r) => r.report === name) ?? { report: name, declared: false, running: false, status: null, reason: null, finished_at: null, plugin_version: null, stale: false, body: undefined };
    const scorecardIn = find(SCORECARD_REPORT);
    const loopIn = find(LOOP_REPORT);
    const scorecard = readScorecard(input.workspace_id, scorecardIn.body);
    const loop = readTotals(input.workspace_id, loopIn.body);
    /** Reads one report into its part, for a project on show. */
    const partFrom = <T>(name: string, read: (id: number, body: unknown) => T | null, into: T[]): DoingReport => {
      const at = find(name);
      const got = read(input.workspace_id, at.body);
      if (chosen && got !== null) into.push(got);
      return reportOf(at, got !== null);
    };
    projects.push({
      workspace_id: input.workspace_id,
      path: input.path,
      repo: input.repo,
      plugin_version: input.plugin_version,
      problem: input.problem,
      is_loomwright: input.is_loomwright,
      reports: [
        reportOf(scorecardIn, scorecard !== null),
        partFrom(TRIAL_REPORT, readTrial, trials),
        partFrom(REVIEWERS_REPORT, readReviewers, reviewers),
        partFrom(ROUNDS_REPORT, readRounds, rounds),
        reportOf(loopIn, loop !== null),
        partFrom(STEPS_REPORT, readSteps, steps),
        partFrom(MISSES_REPORT, readMisses, misses),
      ],
      plain_verdicts: scorecard === null ? null : scorecard.plain,
      new_reports: input.reports.filter((r) => r.declared && !SHOWN_ELSEWHERE.has(r.report) && !(DOING_REPORTS as readonly string[]).includes(r.report)).map((r) => r.report),
    });
    if (!chosen) continue;
    if (loop !== null) totals.push(loop);
    if (scorecard === null) continue;
    if (scorecard.rule !== null && !rules.includes(scorecard.rule)) rules.push(scorecard.rule);
    for (const f of scorecard.features) {
      const kept = features.get(f.id) ?? { name: null, about: null, held: [] };
      features.set(f.id, { name: kept.name ?? f.name, about: kept.about ?? f.about, held: [...kept.held, { part: f.part, ids: f.ids, repo: input.repo }] });
    }
  }
  return { projects, workspace, totals, rules, features: [...features].map(([id, f]) => ({ id, name: f.name, about: f.about, ...overProjects(f.held) })), steps, reviewers, misses, rounds, trials };
}
