// "How Loomwright is doing" (D286) in words. The figures and verdicts are the kernel's view over Loomwright's own
// reports (`kernel/src/loomwright/doing.ts`); this file only says them. Nothing here scores, and a value that isn't
// known has its own words, never 0.
import type {
  LoomwrightDoingActivity,
  LoomwrightDoingFeature,
  LoomwrightDoingFeaturePart,
  LoomwrightDoingProject,
  LoomwrightDoingReport,
  LoomwrightDoingResponse,
  LoomwrightDoingTotals,
} from "../../api/contract";
import type { BadgeTone } from "../../components/Badge/Badge";
import { countText, dateText } from "../../components/format";
import { lastPart } from "../../platform/paths";
import { safe } from "../settings/model";
import { readableName, timeText } from "./model";

/** The reports the page's Refresh asks the kernel to run. A test compares them with the kernel's own list. */
export const DOING_REPORTS = ["feature-scorecard", "requirement-check", "reviewer-scores", "review-rounds", "loop-evidence", "run-steps", "self-review-misses"] as const;

const REPORT_NAMES: Readonly<Record<string, string>> = { "feature-scorecard": "Feature scorecard", "loop-evidence": "Results of runs", "requirement-check": "Planning check", "reviewer-scores": "Reviewer scores", "review-rounds": "Review rounds", "run-steps": "Steps of a run", "self-review-misses": "Self-review misses" };

export const reportName = (report: string): string => REPORT_NAMES[report] ?? readableName(safe(report));

/** A project's short name; its full one when another has the same. */
export function projectNames(projects: readonly LoomwrightDoingProject[]): ReadonlyMap<number, string> {
  const short = (p: LoomwrightDoingProject): string => safe((p.repo === null ? undefined : p.repo.split("/").pop()) ?? lastPart(p.path) ?? p.path);
  const shorts = projects.map(short);
  return new Map(
    projects.map((p, i) => {
      const name = shorts[i] as string;
      return [p.workspace_id, shorts.filter((s) => s === name).length === 1 ? name : safe(p.path)];
    }),
  );
}

export const countOf = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;

/** "17 Dec", with the year when it isn't `now`'s. */
export function dayOf(iso: string, now: Date): string {
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return safe(iso);
  return dateText(at, { day: "numeric", month: "short", ...(at.getFullYear() === now.getFullYear() ? {} : { year: "numeric" }) }, "en-GB");
}

/** "2026-12" as "December 2026". */
export function monthText(month: string | null): string {
  if (month === null) return "No date";
  const at = new Date(`${month}-15T12:00:00`);
  return Number.isNaN(at.getTime()) ? safe(month) : dateText(at, { month: "long", year: "numeric" }, "en-GB");
}

// ---- One feature -----------------------------------------------------------------------------------------------------

export const featureName = (f: Pick<LoomwrightDoingFeature, "id" | "name">): string => (f.name === null ? readableName(safe(f.id)) : safe(f.name));

const NO_RUNS: Readonly<Record<Exclude<LoomwrightDoingActivity, "ran">, string>> = {
  never_ran: "Never ran",
  no_data: "No data yet",
  not_recorded: "Not recorded",
  unreadable: "Can't be read",
  unknown: "Not known",
};

/** What stands where a figure would: why there is none. */
export function noRunsText(activity: LoomwrightDoingActivity, off: boolean): string {
  if (off && (activity === "never_ran" || activity === "no_data")) return "Off";
  return activity === "ran" ? "Not known" : NO_RUNS[activity];
}

/** Switched off in every one of `parts`. */
export const isOff = (parts: readonly LoomwrightDoingFeaturePart[]): boolean => parts.length > 0 && parts.every((p) => p.state === "off");

export type Catches = { readonly kind: "count"; readonly caught: number; readonly ran: number } | { readonly kind: "words"; readonly text: string };

/** What a feature caught in the runs of `parts`, when it ran. */
export function catchesOf(caught: number | null, ran: number | null, parts: readonly LoomwrightDoingFeaturePart[]): Catches {
  const all = parts.filter((p) => p.activity === "ran").flatMap((p) => p.verdict ?? []);
  // Loomwright doesn't judge it: what it counts is not a catch.
  if (all.length > 0 && all.every((v) => v.value === null)) return { kind: "words", text: caught === null ? "Not recorded" : `${caught} marked, not catches` };
  if (caught === null || ran === null) return { kind: "words", text: "Not recorded" };
  // None of its runs could have caught anything, so 0 would say too much.
  if (all.length > 0 && caught === 0 && all.every((v) => v.runs === 0)) return { kind: "words", text: "Can't be judged yet" };
  return { kind: "count", caught, ran };
}

const VERDICTS: Readonly<Record<string, { readonly text: string; readonly tone: BadgeTone }>> = {
  helping: { text: "Helping", tone: "ok" },
  not_helping: { text: "Not helping", tone: "attention" },
  not_enough_data: { text: "Not enough data", tone: "neutral" },
};

export interface VerdictSaid {
  readonly key: string;
  readonly text: string;
  readonly tone: BadgeTone;
  /** The projects that say it. */
  readonly projects: readonly number[];
}

/** One project's verdict; null when its Loomwright gives none. */
export function verdictOf(part: LoomwrightDoingFeaturePart): Omit<VerdictSaid, "projects"> | null {
  if (part.state === "off" && part.activity !== "ran") return { key: "off", text: "Switched off", tone: "neutral" };
  if (part.verdict === null) return null;
  const { value } = part.verdict;
  if (value === null) return { key: "none", text: "No verdict", tone: "neutral" };
  return { key: value, ...(Object.hasOwn(VERDICTS, value) ? (VERDICTS[value] as { text: string; tone: BadgeTone }) : { text: readableName(safe(value)), tone: "neutral" as const }) };
}

/**
 * Every verdict on `f`, each with the projects that give it: never one made from several. A project the feature has
 * nothing recorded in is left out while another has runs.
 */
export function verdictsOf(f: LoomwrightDoingFeature): readonly VerdictSaid[] {
  const own = f.parts.filter((p) => p.counted_in === null);
  const ran = own.filter((p) => p.activity === "ran");
  const said = new Map<string, VerdictSaid>();
  for (const part of ran.length > 0 ? ran : own) {
    const v = verdictOf(part);
    if (v !== null) said.set(v.key, { ...v, projects: [...(said.get(v.key)?.projects ?? []), part.workspace_id] });
  }
  return [...said.values()];
}

const RANK = ["helping", "not_helping", "not_enough_data", "none", "off"];

/** Features in the order of their verdict, then as Loomwright lists them. */
export function inOrder(features: readonly LoomwrightDoingFeature[]): readonly LoomwrightDoingFeature[] {
  const rank = (f: LoomwrightDoingFeature): number => {
    const at = verdictsOf(f).map((v) => RANK.indexOf(v.key));
    return at.length === 0 ? RANK.length : Math.min(...at.map((n) => (n === -1 ? 2 : n)));
  };
  return features.map((f) => ({ f, at: rank(f) })).sort((a, b) => a.at - b.at).map(({ f }) => f);
}

/** Why Loomwright gives a feature no verdict, one per wording; empty when it judges it. */
export function noVerdictReasons(f: LoomwrightDoingFeature): readonly string[] {
  return [...new Set(f.parts.flatMap((p) => (p.counted_in === null && p.verdict !== null && p.verdict.value === null && p.verdict.reason !== null && verdictOf(p)?.key === "none" ? [safe(p.verdict.reason)] : [])))];
}

/** "2 helping, 1 not helping, 1 off": how many features have each verdict. */
export function summaryOf(features: readonly LoomwrightDoingFeature[]): string {
  const each = features.map(verdictsOf);
  const only = (key: string): number => each.filter((v) => v.length === 1 && v[0]?.key === key).length;
  const other = each.filter((v) => v.length === 1 && !RANK.includes(v[0]?.key as string)).length;
  const parts: readonly (readonly [number, string])[] = [
    [only("helping"), "helping"],
    [only("not_helping"), "not helping"],
    [only("not_enough_data"), "not enough data"],
    [each.filter((v) => v.length > 1).length, "different by project"],
    [other, "with another verdict"],
    [only("none"), "with no verdict"],
    [only("off"), "off"],
  ];
  const said = parts.filter(([n]) => n > 0).map(([n, words]) => `${n} ${words}`);
  return said.length === 0 ? countOf(features.length, "feature", "features") : said.join(", ");
}

/** Loomwright's own cost text in words. */
export function costText(cost: string | null): string {
  if (cost === null) return "Not reported";
  const real = /^real:([0-9]+)t?$/.exec(cost);
  if (real !== null) return `${countText(Number(real[1]))} tokens`;
  return cost.startsWith("proxy:") ? "Not reported (Loomwright only has an estimate)" : safe(cost);
}

// ---- The whole page -------------------------------------------------------------------------------------------------------

/** The projects whose figures are on show. */
export const shownProjects = (view: LoomwrightDoingResponse): readonly LoomwrightDoingProject[] => view.projects.filter((p) => view.workspace === null || p.workspace_id === view.workspace);

/** Loomwright versions, in words: "Loomwright 19.3.0", "Loomwright 19.3.0 and 19.4.0". */
export function versionsText(versions: readonly (string | null)[]): string {
  const each = [...new Set(versions.filter((v): v is string => v !== null))].sort().map(safe);
  return each.length === 0 ? "This Loomwright" : `Loomwright ${each.length === 1 ? each[0] : `${each.slice(0, -1).join(", ")} and ${each[each.length - 1]}`}`;
}

const scorecardOf = (p: LoomwrightDoingProject): LoomwrightDoingReport | undefined => p.reports.find((r) => r.report === "feature-scorecard");

/** The one line for scorecards with counts and no plain verdicts; null when every one has them. */
export function countsOnlyText(shown: readonly LoomwrightDoingProject[]): string | null {
  const old = shown.filter((p) => p.plain_verdicts === false);
  if (old.length === 0) return null;
  return `${versionsText(old.map((p) => scorecardOf(p)?.plugin_version ?? p.plugin_version))} gives counts but no verdicts here, and doesn't say which features are on.`;
}

/** Why some features' projects stand apart; null when none do. */
export function apartText(features: readonly LoomwrightDoingFeature[]): string | null {
  const said: string[] = [];
  if (features.some((f) => f.apart === "no_run_ids")) said.push("Loomwright didn't say which runs these are, so projects are shown apart: adding them could count a run twice.");
  if (features.some((f) => f.apart === "copies")) said.push("Some projects are copies of one repository with different runs, so they are shown apart.");
  return said.length === 0 ? null : said.join(" ");
}

/** The two reports the top figures and the scorecard stand on. The others' parts say themselves what went wrong. */
const MAIN_REPORTS: ReadonlySet<string> = new Set(["feature-scorecard", "loop-evidence"]);

/** What went wrong with one project's main reports, each as a sentence; empty when nothing did. */
export function problemsOf(p: LoomwrightDoingProject): readonly string[] {
  if (p.problem === "workspace_unavailable") return ["Its folder can't be read."];
  if (p.problem === "loomwright_unavailable") return ["No Loomwright was found for it."];
  return p.reports.filter((r) => MAIN_REPORTS.has(r.report)).flatMap((r) => {
    const name = reportName(r.report);
    if (r.result === "failed") return [`${name} failed: ${safe(r.reason ?? "no reason given").replace(/\.$/, "")}.${r.stale ? " The figures are from an earlier reading." : ""}`];
    if (r.result === "unknown_shape") return [`${name} is in a form Studio can't read.`];
    if (!r.declared && r.result === "none") return [`${versionsText([p.plugin_version])} has no ${name.toLowerCase()} report.`];
    return [];
  });
}

/** When a project's reports were last read. */
export function readText(p: LoomwrightDoingProject): string {
  if (p.reports.some((r) => r.running)) return "Reading now";
  const at = p.reports.flatMap((r) => r.read_at ?? []).sort();
  return at.length === 0 ? "Not read yet" : `Read ${timeText(at[0] as string)}`;
}

export const anyReading = (view: LoomwrightDoingResponse): boolean => view.projects.some((p) => p.reports.some((r) => r.running));

/** The projects whose results of runs hold at least one run. */
export const withRuns = (totals: readonly LoomwrightDoingTotals[]): readonly LoomwrightDoingTotals[] => totals.filter((t) => t.runs > 0);

/** Why the top has no figures. */
export function noTotalsText(shown: readonly LoomwrightDoingProject[], totals: readonly LoomwrightDoingTotals[]): string {
  if (totals.length > 0) return `Loomwright's report found no finished runs in ${totals.length === 1 ? "this project's copy" : "these projects' copies"}.`;
  return shown.some((p) => p.reports.some((r) => r.report === "loop-evidence" && r.result === "none" && r.declared)) ? "Not read yet. Refresh reads it." : "Loomwright's report on finished runs can't be read.";
}

export const costKnownText = (t: LoomwrightDoingTotals): string => (t.cost_known === 0 ? "Cost: not reported" : `Cost: reported for ${t.cost_known} of ${countOf(t.runs, "run", "runs")}`);
