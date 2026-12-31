// The Loomwright screen's pure logic (lc-3): the overview's sort and counts, ages, effect words, the change text a
// card shows, the backlog's grouping and the defensive reads of report bodies. Nothing here renders or fetches, so
// every case is a plain test (`model.test.ts`).
//
// Every report body, reason, evidence line, explain line and outcome is Loomwright or report text: untrusted data.
// Each string read here passes through `safe` (inert, single line) and the components render it as a React text
// child only. A body is unversioned in shape, so each field is read on its own (`isRecord`); a body this build can't
// read is "not understood", never a crash or an empty table.
import type {
  LoomwrightItemStatus,
  LoomwrightBacklogPlan,
  LoomwrightActionMode,
  LoomwrightCatalogueEntry,
  LoomwrightEffect,
  LoomwrightForcedManual,
  LoomwrightModuleChoice,
  LoomwrightCatchUp,
  LoomwrightCatchUpResponse,
  LoomwrightReadiness,
  LoomwrightReadinessCheck,
  LoomwrightReportState,
  LoomwrightSignalHit,
  LoomwrightSignalSeverity,
  LoomwrightWorkspaceOverview,
  LoomwrightWorkspaceRunning,
} from "../../api/contract";
import { dateText } from "../../components/format";
import { printable } from "../approvals/printable";
import { isRecord, safe } from "../settings/model";
import { WORDS } from "../../platform/words";

// ---- Effects, modes and why an action is unavailable ------------------------------------------------------------

/** The three effect words, and nothing else: `null` (not declared) reads as the strongest, `outward`. */
export const EFFECT_WORDS: Readonly<Record<LoomwrightEffect, string>> = Object.freeze({
  read: "Reads only",
  "local-write": "Changes this checkout",
  outward: "Pushes or opens PRs",
});

/** The effect an entry runs with: as declared, `outward` when nothing says. */
export function effectOf(effect: LoomwrightEffect | null): LoomwrightEffect {
  return effect ?? "outward";
}

export function effectWords(effect: LoomwrightEffect | null): string {
  return EFFECT_WORDS[effectOf(effect)];
}

export const MODE_WORDS: Readonly<Record<LoomwrightActionMode, string>> = Object.freeze({ manual: "Manual", ask: "Ask", auto: "Auto" });

export const MODES: readonly LoomwrightActionMode[] = Object.freeze(["manual", "ask", "auto"]);

/** The mode a start runs in: `manual` whenever the kernel forces it, else the stored mode. */
export function effectiveMode(entry: Pick<LoomwrightCatalogueEntry, "mode" | "forced_manual">): LoomwrightActionMode {
  return entry.forced_manual === null ? entry.mode : "manual";
}

/** Why an action is always Manual, in words. */
export function forcedManualWords(reason: LoomwrightForcedManual, action = ""): string {
  switch (reason) {
    case "manual_only":
      return "Only you start it: Run starts it now. Wright and signals never do, and it has no Ask or Auto.";
    case "never_from_host":
      // D304: Studio has its own way to this one.
      if (action === "config-approve") return "Nothing to start here: when a run stops for a changed setup, its card in Approvals has the button.";
      return "Always Manual: Loomwright says it must never run from Studio.";
    case "secret_input":
      return "Always Manual: it needs a secret only you can enter.";
    case "policy_blocked":
      return "Always Manual: it needs a Loomwright script Studio's safety kernel never admits (one that runs eval, breaks the run lock or starts its own claude process).";
  }
}

/** The project tab that shows a report's rows, where the page has one (the janitor report is Cleanup, in Settings, the backlog report the Requirements tab). */
export function reportTab(report: string): "cleanup" | "requirements" | null {
  return report === "janitor" ? "cleanup" : report === "backlog" ? "requirements" : null;
}

/**
 * For a command Studio cannot run whose work a guarded action does from the kernel (`handled_by`), what the card says
 * instead of a step for the owner; null when there is no such action.
 */
export function handledByWords(entry: Pick<LoomwrightCatalogueEntry, "name" | "handled_by">): string | null {
  if (typeof entry.handled_by !== "string" || entry.handled_by === "") return null;
  const tab = reportTab(entry.name);
  const where = tab === "cleanup" ? " under Cleanup in Settings" : tab === "requirements" ? " on the Requirements tab" : "";
  return `Studio runs ${entry.name}'s report itself and clears the rows you pick${where}, through Loomwright's ${entry.handled_by} action. Its own session would need scripts the safety kernel never admits.`;
}

/** Where a secret input is set: never in Studio. */
export const SECRET_INPUT_WORDS =
  "It needs a secret only you can enter. Set it yourself in a terminal in this project, with Loomwright's own setup. Studio never asks for it and offers no field for it.";

/** Why a start would be refused now (single drain), in words; null when it would not. */
export function unavailableWords(entry: Pick<LoomwrightCatalogueEntry, "unavailable">): string | null {
  if (entry.unavailable === null) return null;
  const message = safe(entry.unavailable.message);
  return entry.unavailable.error === "run_live" ? `Unavailable while a Loomwright run is live: ${message}` : `Unavailable: the run state can't be read (${message}).`;
}

// ---- What a card will change --------------------------------------------------------------------------------------

/** A janitor row a card or Cleanup acts on: the parts its change text names. */
export interface ChangeRow {
  readonly id: string;
  readonly what: string;
  readonly action: string;
}

/**
 * What running `entry` changes, for the current args: the kernel's own sentence (`changes`, from `changesOf`, the
 * same text its Ask approval card shows), then the args and, for a janitor row, the row's `what` and `action`. It is
 * built from what the card holds; nothing is run to find it (no dry run).
 */
export function changeText(entry: Pick<LoomwrightCatalogueEntry, "changes">, args: readonly string[], row?: ChangeRow): string {
  const parts = [safe(entry.changes)];
  if (args.length > 0) parts.push(`With args: ${args.map(safe).join(" ")}.`);
  if (row !== undefined) parts.push(`On row ${safe(row.id)}: ${safe(row.what)} (${safe(row.action)}).`);
  return parts.join(" ");
}

// ---- A module-taking command's start form (setup) -----------------------------------------------------------------

/**
 * A start form's module and remaining words from a deep link's `words`: the first word when it names one of
 * `modules` (or an alias of one), else no module and every word as given. Pure.
 */
export function moduleSeed(words: readonly string[], modules: readonly LoomwrightModuleChoice[]): { readonly module: string; readonly rest: readonly string[] } {
  const first = words[0];
  if (first === undefined || modules.length === 0) return { module: "", rest: words };
  // The kernel sends each module's aliases (`SETUP_MODULE_ALIASES`), so no alias table is kept here to drift.
  const match = modules.find((m) => m.name === first || (m.aliases ?? []).includes(first));
  return match === undefined ? { module: "", rest: words } : { module: match.name, rest: words.slice(1) };
}

/** The args a module-taking command starts with: the picked module word first (none: the whole dashboard), then the value words. Pure. */
export function moduleStartWords(module: string, valueText: string): string[] {
  return [...(module === "" ? [] : [module]), ...wordsOf(valueText)];
}

/** A field's words: split on whitespace, empties dropped. */
export function wordsOf(text: string): string[] {
  return text.split(/\s+/).filter((w) => w !== "");
}

/**
 * A deep link's query (`actionLink`'s args) as a card's starting values. A signal's or a fix's `args` is a word list,
 * carried as one space-joined `args` field (`linkArgs`); every other field is a guarded action's input by name.
 */
export function routeArgs(args: Readonly<Record<string, string>>): { readonly words: string[]; readonly input: Readonly<Record<string, string>> } {
  const input: [string, string][] = [];
  let words: string[] = [];
  for (const [key, value] of Object.entries(args)) {
    if (key === "args") words = wordsOf(value);
    else input.push([key, value]);
  }
  return { words, input: Object.fromEntries(input) };
}

/** A word list as `actionLink`'s args: one space-joined `args` field, or none. */
export function linkArgs(words: readonly string[]): Record<string, string> {
  return words.length === 0 ? {} : { args: words.join(" ") };
}

// ---- Ages and times ---------------------------------------------------------------------------------------------

/** Whole seconds as a short age: "just now", "4 min", "3 h", "2 d". */
export function ageText(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 60) return "just now";
  if (seconds < 3600) return `${Math.floor(seconds / 60)} min`;
  if (seconds < 86_400) return `${Math.floor(seconds / 3600)} h`;
  return `${Math.floor(seconds / 86_400)} d`;
}

/**
 * An age as words that read after a verb: "just now", "4 min ago". Every caller that says how long ago something
 * happened goes through this, never `${ageText(s)} ago`, which reads "just now ago" under a minute.
 */
export function agoText(seconds: number): string {
  const age = ageText(seconds);
  return age === "just now" ? age : `${age} ago`;
}

/** An ISO time as local "HH:MM, D Mon"; the text as it came when it does not parse. */
export function timeText(iso: string): string {
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return safe(iso);
  const hh = String(at.getHours()).padStart(2, "0");
  const mm = String(at.getMinutes()).padStart(2, "0");
  return `${hh}:${mm}, ${at.getDate()} ${dateText(at, { month: "short" }, "en-GB")}`;
}

/** A day in words, "11 December", for "since …"; an unreadable time as it came. */
export function dayText(iso: string): string {
  const at = new Date(iso);
  return Number.isNaN(at.getTime()) ? safe(iso) : dateText(at, { day: "numeric", month: "long" }, "en-GB");
}

/** The workspace's last refresh: the newest finished report run, and its age; null when none has finished. */
export function lastRefresh(reports: readonly LoomwrightReportState[]): { readonly at: string; readonly ageSeconds: number | null } | null {
  let best: LoomwrightReportState | null = null;
  for (const r of reports) {
    if (r.finished_at === null) continue;
    if (best === null || (best.finished_at as string) < r.finished_at) best = r;
  }
  return best === null ? null : { at: best.finished_at as string, ageSeconds: best.age_seconds };
}

// ---- The overview -----------------------------------------------------------------------------------------------

/** Whether a row's Loomwright install resolved; its reason when it did not. */
export function loomwrightProblem(row: Pick<LoomwrightWorkspaceOverview, "loomwright">): string | null {
  return "error" in row.loomwright ? safe(row.loomwright.message) : null;
}

/** The plugin version a row's reports come from; null when the install did not resolve. */
export function pluginVersion(row: Pick<LoomwrightWorkspaceOverview, "loomwright">): string | null {
  return "plugin_version" in row.loomwright ? safe(row.loomwright.plugin_version) : null;
}

/** Signal hits by severity. */
export interface AttentionCounts {
  readonly blocked: number;
  readonly attention: number;
  readonly info: number;
}

export function attentionCounts(signals: readonly Pick<LoomwrightSignalHit, "severity">[]): AttentionCounts {
  const counts: Record<LoomwrightSignalSeverity, number> = { blocked: 0, attention: 0, info: 0 };
  for (const s of signals) if (s.severity in counts) counts[s.severity] += 1;
  return counts;
}

/** A row's place in the sort: `blocked` first, then `attention`, then the rest. */
export function overviewRank(row: Pick<LoomwrightWorkspaceOverview, "signals">): number {
  const counts = attentionCounts(row.signals);
  if (counts.blocked > 0) return 0;
  if (counts.attention > 0) return 1;
  return 2;
}

/**
 * 2026-12-23 (owner): whether a Loomwright run is running in the workspace now: the kernel's `state` is `live` (a run
 * file reading `running`, a held run lock, or lanes in flight). A non-empty `run_ids` always comes with `live`.
 */
export function runsNow(row: { readonly running?: LoomwrightWorkspaceOverview["running"] | undefined }): boolean {
  const lw = row.running?.loomwright;
  if (lw === undefined || "error" in lw) return false;
  return lw.state === "live";
}

/**
 * The overview's rows: a workspace with a running run first (2026-12-23, owner), then by signals (`blocked`, then
 * `attention`, then the rest), each band in the kernel's order.
 */
export function sortOverview<T extends Pick<LoomwrightWorkspaceOverview, "signals"> & { readonly running?: LoomwrightWorkspaceOverview["running"] | undefined }>(rows: readonly T[]): T[] {
  return rows
    .map((row, index) => ({ row, index, live: runsNow(row) ? 0 : 1, rank: overviewRank(row) }))
    .sort((a, b) => a.live - b.live || a.rank - b.rank || a.index - b.index)
    .map((r) => r.row);
}

/** A failed report run: its outcome is one of these, and it shows its reason, never a count. */
export function reportFailed(report: Pick<LoomwrightReportState, "status">): boolean {
  return report.status === "failed" || report.status === "timeout" || report.status === "unreadable";
}

/** A report's failure in words: "backlog failed: <reason>". */
export function reportFailure(report: Pick<LoomwrightReportState, "report" | "status" | "reason">, name: string = safe(report.report)): string {
  const word = report.status === "timeout" ? "timed out" : report.status === "unreadable" ? "answered something unreadable" : "failed";
  return `${name} ${word}: ${report.reason === null ? "no reason recorded" : safe(report.reason)}`;
}

/**
 * The signal hits a report's last good body carries now, or null when there is no count to show: the report failed
 * (its reason shows instead), never ran, or runs now. A failed report never reads 0.
 */
export function reportCount(report: LoomwrightReportState, signals: readonly Pick<LoomwrightSignalHit, "report">[]): number | null {
  if (reportFailed(report)) return null;
  if (report.status === null || !report.has_result) return null;
  return signals.filter((s) => s.report === report.report).length;
}

/** One report on an overview row, in words. */
export type ReportView =
  | { readonly kind: "failed"; readonly text: string }
  | { readonly kind: "running"; readonly text: string }
  | { readonly kind: "never"; readonly text: string }
  | { readonly kind: "ok"; readonly text: string; readonly stale: boolean };

/**
 * Why a report's body is stale, with the age it really has: "the last refresh failed 3 h ago". The kernel keeps the
 * last good body when a run fails but overwrites `finished_at` with the failed run's end, so `age_seconds` is how long
 * ago the failed refresh finished, never how old the kept body is; the words say so rather than call it the body's age.
 */
export function staleWords(report: Pick<LoomwrightReportState, "age_seconds"> | undefined): string {
  return report?.age_seconds == null ? "the last refresh failed" : `the last refresh failed ${agoText(report.age_seconds)}`;
}

/**
 * D186: how old the backlog board behind a plan list is, and what the list adds to it, as one line; null when no board
 * has been read. A failed refresh keeps the earlier body, whose own time is not known, so the line says that instead.
 */
export function boardAgeWords(report: Pick<LoomwrightReportState, "finished_at" | "age_seconds" | "stale"> | undefined): string | null {
  if (report === undefined || report.finished_at === null) return null;
  const board = report.stale
    ? `an earlier backlog board (${staleWords(report)})`
    : `the backlog board read at ${timeText(report.finished_at)}${report.age_seconds === null ? "" : ` (${agoText(report.age_seconds)})`}`;
  return `Item states: ${board}, plus what runs and the items' own files have finished since. Refresh reads the board again.`;
}

/**
 * D155: what Studio does next about a timed-out report, as one sentence after its line: when it tries again on its
 * own, or that it has no tries left. Empty for any other report, or a kernel that does not say.
 */
export function retryWords(report: Pick<LoomwrightReportState, "status" | "retry">): string {
  const retry = report.retry;
  if (report.status !== "timeout" || retry === undefined || retry === null) return "";
  if (retry.next_in_seconds === null) return `. Studio tried it again ${retry.max_tries} times on its own; refresh to run it again`;
  const when = retry.next_in_seconds < 60 ? "shortly" : `in ${ageText(retry.next_in_seconds)}`;
  return `. Studio tries it again on its own ${when}, when the machine is not busy (${retry.tries_left} of ${retry.max_tries} tries left)`;
}

/** `name` is the words the line opens with: the report's own name unless a caller passes its plain name (`plainReportName`). */
export function reportView(report: LoomwrightReportState, signals: readonly Pick<LoomwrightSignalHit, "report">[], name: string = safe(report.report)): ReportView {
  if (report.running) return { kind: "running", text: `${name}: running` };
  // The count decides first: a failed report has none (`reportCount` is null), so it can only ever show its reason.
  const count = reportCount(report, signals);
  if (count !== null) {
    // A stale body's `age_seconds` is the failed refresh's, so it is worded as that, never as the body's age.
    const age = report.stale || report.age_seconds === null ? "" : `, ${agoText(report.age_seconds)}`;
    const stale = report.stale ? ` (stale: ${staleWords(report)})` : "";
    return { kind: "ok", text: `${name}: ${count} ${count === 1 ? "signal" : "signals"}${age}${stale}`, stale: report.stale };
  }
  if (reportFailed(report)) {
    const stale = report.stale && report.has_result ? ` (stale: ${staleWords(report)}; an earlier good result is kept)` : "";
    return { kind: "failed", text: `${reportFailure(report, name)}${stale}${retryWords(report)}` };
  }
  if (report.host_mode_unsafe) return { kind: "never", text: `${name}: not run (unsafe with the host switch on)` };
  return { kind: "never", text: `${name}: no result yet` };
}

/** "5 of 8 ready", from the latest readiness result's checks; null when there is no result yet. */
export function readinessCount(readiness: LoomwrightReadiness): { readonly ready: number; readonly total: number } | null {
  if (readiness.result === null) return null;
  const checks = readiness.result.checks;
  return { ready: checks.filter((c) => c.state === "ok").length, total: checks.length };
}

/** What Setup has left: checks something can be done about, and the ones nobody ran (Studio never runs one that spends tokens). */
export interface SetupCount {
  readonly ready: number;
  readonly toFix: number;
  readonly notChecked: number;
}

/**
 * D202: Setup's count, or null when no check has finished. `ok` is ready; `missing` and `partial` are to fix, and so is
 * an `unknown` one Studio has a step for. Any other `unknown` is one nobody ran: counted apart, so the number to fix
 * can reach zero and the check is still never called ready.
 */
export function setupCount(readiness: LoomwrightReadiness): SetupCount | null {
  if (readiness.result === null) return null;
  const { checks } = readiness.result;
  const ready = checks.filter((c) => c.state === "ok").length;
  const notChecked = checks.filter((c) => c.state === "unknown" && c.fix?.kind !== "studio").length;
  return { ready, notChecked, toFix: checks.length - ready - notChecked };
}

export function readinessText(readiness: LoomwrightReadiness): string | null {
  const count = readinessCount(readiness);
  return count === null ? null : `${count.ready} of ${count.total} ready`;
}

/** Scripts Catch up left out, as `name (script)`. Signals have no script of their own. */
function withheldScripts(catchUp: LoomwrightCatchUp): string[] {
  return catchUp.withheld.flatMap((item) => (item.script === null ? [] : [`${item.name} (${item.script})`]));
}

/**
 * The note under a workspace whose Loomwright is past the pin: the scripts left out, and that unread command
 * effects stay outward. Null when there is nothing to say (no install, an exact pin, or a full catch-up with known effects).
 */
export function catchUpNote(catchUp: LoomwrightCatchUp | undefined): string | null {
  if (catchUp === undefined || catchUp.plugin_version === null || catchUp.from_version === null) return null;
  const scripts = withheldScripts(catchUp);
  const parts: string[] = [];
  if (scripts.length > 0) parts.push(`Left unread because the script changed: ${scripts.join(", ")}.`);
  if (catchUp.effects === "unread") parts.push(`Command effects for Loomwright ${catchUp.plugin_version} are still unread, so each command stays outward until a pin is written.`);
  return parts.length === 0 ? null : parts.join(" ");
}

/** The notice after Catch up answers. */
export function catchUpDoneText(body: LoomwrightCatchUpResponse): string {
  const adopted = body.adopted.map((item) => item.name);
  const scripts = body.withheld.flatMap((item) => (item.script === null ? [] : [`${item.name} (${item.script})`]));
  const parts: string[] = [];
  parts.push(adopted.length === 0 ? "Nothing new to catch up." : `Caught up ${adopted.join(", ")}.`);
  if (scripts.length > 0) parts.push(`Left out: ${scripts.join(", ")}.`);
  if (body.effects === "unread") parts.push(`Command effects for Loomwright ${body.plugin_version} are still unread, so each command stays outward until a pin is written.`);
  const error = body.projects.find((project) => project.refresh_error !== null)?.refresh_error;
  if (error !== undefined && error !== null) parts.push(error);
  return parts.join(" ");
}

/** What runs in a workspace now, in words: its live Loomwright runs and lanes, and the kernel sessions in it. */
export interface RunningView {
  readonly problem: string | null;
  readonly state: "live" | "parked" | "idle" | null;
  readonly runs: readonly string[];
  readonly lanes: readonly string[];
  readonly sessions: readonly string[];
}

const LANE = /-L[0-9]+$/;
const LANE_PARTS = /^(.+)-(L[0-9]+)$/;

/**
 * 2026-12-19: a lane run id split into its parent run id and its lane name, as Loomwright names lane runs
 * (`automate-2026-12-09-005520-L1` is lane `L1` of `automate-2026-12-09-005520`); null for an id that is not one.
 */
export function laneOfRunId(id: string): { readonly runId: string; readonly lane: string } | null {
  const match = LANE_PARTS.exec(id);
  return match === null ? null : { runId: match[1] as string, lane: match[2] as string };
}

export function runningView(running: LoomwrightWorkspaceRunning | undefined): RunningView {
  if (running === undefined) return { problem: null, state: null, runs: [], lanes: [], sessions: [] };
  const sessions = running.sessions.map((s) => `session ${s.id} (${safe(s.agent)}, ${safe(s.status)})`);
  if ("error" in running.loomwright) return { problem: safe(running.loomwright.message), state: null, runs: [], lanes: [], sessions };
  const ids = running.loomwright.run_ids.map(safe);
  return { problem: null, state: running.loomwright.state, runs: ids.filter((id) => !LANE.test(id)), lanes: ids.filter((id) => LANE.test(id)), sessions };
}

/** One line for "running now". */
export function runningText(view: RunningView): string {
  if (view.problem !== null) {
    const sessions = view.sessions.length === 0 ? "" : `; ${view.sessions.join(", ")}`;
    return `Run state can't be read: ${view.problem}${sessions}`;
  }
  const parts: string[] = [];
  if (view.runs.length > 0) parts.push(`${view.runs.length === 1 ? "run" : "runs"} ${view.runs.join(", ")}`);
  if (view.lanes.length > 0) parts.push(`${view.lanes.length === 1 ? "lane" : "lanes"} ${view.lanes.join(", ")}`);
  parts.push(...view.sessions);
  if (parts.length === 0) return view.state === "parked" ? "Nothing running (a run is parked)" : "Nothing running";
  return parts.join("; ");
}

// ---- The overview's workspace card (D131) --------------------------------------------------------------------

/**
 * A report's name in plain words for the overview card: "automation-profile.get" reads "Automation profile",
 * "feature-scorecard" reads "Feature scorecard". The kernel name stays the card's `data-report` and tooltip. Pure.
 */
export function plainReportName(name: string): string {
  const words = safe(name)
    .replace(/\.(get|read|status|list)$/i, "")
    .split(/[-_.\s]+/)
    .filter((w) => w !== "");
  if (words.length === 0) return safe(name);
  const text = words.join(" ");
  return text.charAt(0).toUpperCase() + text.slice(1);
}

const RUN_STAMP = /^([a-z][a-z0-9]*(?:-[a-z][a-z0-9]*)*)-(\d{4})-(\d{2})-(\d{2})-(\d{2})(\d{2})(\d{2})$/;

/**
 * A Loomwright run id as a title the owner reads: "automate-2026-12-17-202218" is "Automate run" started
 * "20:22, 17 Dec" (the id's stamp is the machine's wall clock). An id in any other shape is its own title, with no
 * start. Pure.
 */
export function runTitle(id: string): { readonly title: string; readonly started: string | null } {
  const m = RUN_STAMP.exec(id);
  if (m === null) return { title: safe(id), started: null };
  const [, kind, y, mo, d, h, mi, se] = m as unknown as [string, string, string, string, string, string, string, string];
  const at = new Date(Number(y), Number(mo) - 1, Number(d), Number(h), Number(mi), Number(se));
  const valid = !Number.isNaN(at.getTime()) && at.getMonth() === Number(mo) - 1 && at.getDate() === Number(d) && Number(h) < 24 && Number(mi) < 60 && Number(se) < 60;
  const name = kind.replace(/-/g, " ");
  return { title: `${name.charAt(0).toUpperCase()}${name.slice(1)} run`, started: valid ? timeText(at.toISOString()) : null };
}

/** A lane id ("automate-9-L2") as its parent run and its lane ("L2"); null for an id that is no lane. Pure. */
export function laneOf(id: string): { readonly run: string; readonly lane: string } | null {
  const m = /^(.+)-(L[0-9]+)$/.exec(id);
  return m === null ? null : { run: m[1] as string, lane: m[2] as string };
}

/** The overview card's reports, folded: the ones worth a line, the quiet ones by age, and the ones with no result. */
export interface ReportGroups {
  /** Signals found, failed, stale, or running now: each gets its own line. */
  readonly surfaced: readonly LoomwrightReportState[];
  /** Ran fine and found nothing, grouped by how long ago ("4 d ago"), newest group first. */
  readonly quiet: readonly { readonly age: string; readonly reports: readonly LoomwrightReportState[] }[];
  /** Never ran (or not run, unsafe with the host switch on). */
  readonly never: readonly LoomwrightReportState[];
}

export function reportGroups(reports: readonly LoomwrightReportState[], signals: readonly Pick<LoomwrightSignalHit, "report">[]): ReportGroups {
  const surfaced: LoomwrightReportState[] = [];
  const never: LoomwrightReportState[] = [];
  const quiet = new Map<string, { age: string; seconds: number; reports: LoomwrightReportState[] }>();
  for (const r of reports) {
    const view = reportView(r, signals);
    if (view.kind === "never") never.push(r);
    else if (view.kind === "ok" && !view.stale && reportCount(r, signals) === 0) {
      const age = r.age_seconds === null ? "" : agoText(r.age_seconds);
      const group = quiet.get(age) ?? { age, seconds: r.age_seconds ?? Number.POSITIVE_INFINITY, reports: [] };
      group.seconds = Math.min(group.seconds, r.age_seconds ?? Number.POSITIVE_INFINITY);
      group.reports.push(r);
      quiet.set(age, group);
    } else surfaced.push(r);
  }
  const groups = [...quiet.values()].sort((a, b) => a.seconds - b.seconds).map(({ age, reports: rs }) => ({ age, reports: rs }));
  return { surfaced, quiet: groups, never };
}

/**
 * 2026-12-11: the installed Loomwright version Studio has not checked by hand, or null. Unchecked means no pinned
 * cockpit for that exact version (`catch_up.effects` is not `pinned`) and no report the install's own contract declares
 * (`source: "contract"`): then a missing report is Studio's gap, not Loomwright's choice, and the tab says so.
 */
export function uncheckedVersion(data: Pick<LoomwrightWorkspaceOverview, "loomwright" | "catch_up" | "reports">): string | null {
  if (!("plugin_version" in data.loomwright)) return null;
  if (data.catch_up.effects === "pinned") return null;
  if (data.reports.some((r) => r.source === "contract")) return null;
  return data.loomwright.plugin_version;
}

/** The plain sentence for an unchecked version: "Studio hasn't checked Loomwright 18.16.0 yet," (the caller ends it). */
export function uncheckedWords(version: string): string {
  return `Studio hasn't checked Loomwright ${safe(version)} yet,`;
}

/** A report state by name, or undefined. */
export function reportNamed(reports: readonly LoomwrightReportState[], name: string): LoomwrightReportState | undefined {
  return reports.find((r) => r.report === name);
}

/**
 * For an install whose cockpit Studio has not checked (it declares no reports, actions, setup or signals, and Studio
 * has no pinned row for its exact version), what a report tab says instead of "does not declare" or a guess; null
 * for any other install. Pure.
 */
export function reportAbsence(report: LoomwrightReportState | undefined, body: unknown, label: string, unchecked: string | null = null): string | null {
  if (report === undefined || !report.declared) return unchecked === null ? `This Loomwright does not declare a ${label} report.` : `${uncheckedWords(unchecked)} so it doesn't read its ${label} report.`;
  if (report.running && !report.has_result) return `The ${label} report is running; its first result is not in yet.`;
  if (reportFailed(report) && !report.has_result) return `No ${label} result: ${reportFailure(report)}.`;
  if (!report.has_result || body === undefined || body === null) return `The ${label} report has no result yet. Refresh runs it.`;
  return null;
}

// ---- Report bodies ------------------------------------------------------------------------------------------------

const text = (value: unknown): string => (typeof value === "string" ? safe(value) : "");
const textOrNull = (value: unknown): string | null => (typeof value === "string" && value !== "" ? safe(value) : null);
const count = (value: unknown): number | null => (typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null);

/** The backlog states in the order the tab lists them; any other state the body names follows, in its own order. */
export const BACKLOG_STATE_ORDER: readonly string[] = Object.freeze([
  "in_flight",
  "pr_open",
  "conflict",
  "open",
  "proposed",
  "parked",
  "follow_up",
  "brief_shipped",
  "merged_unstamped",
  "unknown",
  "done",
  "abandoned",
]);

/** The groups that start collapsed (a board can hold hundreds of them). */
export const BACKLOG_COLLAPSED: ReadonlySet<string> = new Set(["done", "abandoned"]);

export interface BacklogItem {
  readonly item: string;
  /** What a requirement file is joined by (D187): its `path` as the board names items (`boardKey`), else `item`. */
  readonly key: string;
  readonly state: string;
  readonly evidence: string;
  /** `#123` for a PR number, else the board's own text; null when it names none. */
  readonly pr: string | null;
  /** The PR's number when the board gives one (a link is built from it and the saved repo, never from text). */
  readonly prNumber: number | null;
  /** The PR's state as the board reads it (`MERGED`, `OPEN`, …); null when none. */
  readonly prState: string | null;
  /** The run file the board ties the item to (`.supervisor/automate/<id>.md`); null when none. */
  readonly run: string | null;
  /** The lane working it; null when none. */
  readonly lane: string | null;
  /** D193: merged PRs the board lists as possible matches for an item it has no merge evidence for (weak: by branch name or title). */
  readonly candidates?: readonly number[];
}

export interface BacklogGroup {
  readonly state: string;
  readonly total: number;
  readonly items: readonly BacklogItem[];
}

export interface StaleRun {
  readonly runFile: string;
  readonly item: string;
  readonly reason: string;
}

export type BacklogView =
  | {
      readonly kind: "ok";
      readonly groups: readonly BacklogGroup[];
      readonly totals: readonly (readonly [string, number])[];
      readonly itemCount: number;
      readonly followUp: number | null;
      readonly unknown: number | null;
      readonly staleRuns: readonly StaleRun[];
    }
  | { readonly kind: "not_understood" };

/** Whether a board item names a run-level backlog doc (`_BACKLOG.md`, `_BACKLOG-wave2.md`, …), which is a plan, not an item. */
export function isRunBacklogDoc(item: string): boolean {
  return /^_BACKLOG/i.test(item.slice(item.lastIndexOf("/") + 1));
}

/** A run file path as its run id: `.supervisor/automate/20261206-125135.md` → `20261206-125135`. */
export function runIdOf(runFile: string): string {
  const name = runFile.slice(runFile.lastIndexOf("/") + 1);
  return name.endsWith(".md") ? name.slice(0, -".md".length) : name;
}

/** A state's words: `follow_up` → "follow up". */
export function stateWords(state: string): string {
  return safe(state).replace(/_/g, " ");
}

const candidatesOf = (raw: unknown): readonly number[] =>
  (Array.isArray(raw) ? (raw as unknown[]) : []).flatMap((c) => (isRecord(c) && typeof c.number === "number" && Number.isSafeInteger(c.number) && c.number > 0 ? [c.number] : [])).slice(0, 3);

/** The backlog report's body (`/loomwright:backlog --json`), grouped by state with its totals; read field by field. */
export function readBacklog(body: unknown): BacklogView {
  if (!isRecord(body) || !isRecord(body.totals)) return { kind: "not_understood" };
  const totals: [string, number][] = [];
  for (const [key, value] of Object.entries(body.totals)) {
    const n = count(value);
    if (n !== null) totals.push([safe(key), n]);
  }
  const byState = new Map<string, BacklogItem[]>();
  for (const raw of Array.isArray(body.items) ? (body.items as unknown[]) : []) {
    if (!isRecord(raw)) continue;
    const state = text(raw.state) || "unknown";
    const name = text(raw.item) || text(raw.path);
    // 2026-12-11: a run-level backlog doc (`_BACKLOG*.md`) is a plan, never a requirement item: it is not a row.
    if (isRunBacklogDoc(name)) continue;
    const prNumber = typeof raw.pr === "number" && Number.isSafeInteger(raw.pr) && raw.pr > 0 ? raw.pr : null;
    const pr = prNumber !== null ? `#${prNumber}` : textOrNull(raw.pr);
    const item: BacklogItem = { item: name, key: boardKey(text(raw.path)) || name, state, evidence: text(raw.evidence), pr, prNumber, prState: textOrNull(raw.pr_state), run: textOrNull(raw.run), lane: textOrNull(raw.lane), candidates: candidatesOf(raw.candidates) };
    const list = byState.get(state);
    if (list === undefined) byState.set(state, [item]);
    else list.push(item);
  }
  const totalOf = new Map(totals);
  const states = [...new Set([...BACKLOG_STATE_ORDER.filter((s) => byState.has(s) || (totalOf.get(s) ?? 0) > 0), ...byState.keys(), ...totals.filter(([, n]) => n > 0).map(([k]) => k)])];
  const groups = states.map((state) => {
    const items = byState.get(state) ?? [];
    return { state, total: totalOf.get(state) ?? items.length, items };
  });
  const staleRuns: StaleRun[] = [];
  for (const raw of Array.isArray(body.stale_runs) ? (body.stale_runs as unknown[]) : []) {
    if (isRecord(raw)) staleRuns.push({ runFile: text(raw.run_file), item: text(raw.item), reason: text(raw.reason) });
  }
  const itemCount = count(body.item_count) ?? [...byState.values()].reduce((n, l) => n + l.length, 0);
  return { kind: "ok", groups, totals, itemCount, followUp: totalOf.get("follow_up") ?? null, unknown: totalOf.get("unknown") ?? null, staleRuns };
}

// ---- lc-8: search ----------------------------------------------------------------------------------------------------

/** A search box's text as lower-cased terms; empty when there is nothing to search for. */
export function searchTerms(query: string): readonly string[] {
  return query.toLowerCase().split(/\s+/).filter((t) => t !== "");
}

/** Whether every term appears in at least one of `texts` (case-insensitive); no terms matches everything. */
export function matchesSearch(terms: readonly string[], ...texts: readonly (string | null | undefined)[]): boolean {
  if (terms.length === 0) return true;
  const text = texts.filter((t): t is string => typeof t === "string").join(" ").toLowerCase();
  return terms.every((t) => text.includes(t));
}

/** The line a filtered tab shows when nothing matches. */
export function noMatchWords(query: string): string {
  return `Nothing on this tab matches "${safe(query.trim())}".`;
}

// ---- lc-7: the Runs tab's plans ----------------------------------------------------------------

/** Board states that need no more work: done, abandoned, or merged and waiting only for its stamp. */
export const SETTLED_STATES: ReadonlySet<string> = new Set(["done", "abandoned", "merged_unstamped"]);

/**
 * Board states that are not work a run would take now: parked (waiting on something, or work the owner runs by hand),
 * an undecided proposal, a follow-up draft. They are counted by name, never as "still to do".
 */
export const WAITING_STATES: ReadonlySet<string> = new Set(["parked", "proposed", "follow_up"]);

/** A requirement path as the board names its item: `.supervisor/requirements/<rest>.md` → `<rest>`; else the path. */
export function boardKey(path: string): string {
  const rest = path.startsWith(".supervisor/requirements/") ? path.slice(".supervisor/requirements/".length) : path;
  return rest.endsWith(".md") ? rest.slice(0, -".md".length) : rest;
}

/** Each board item's state by its item name, or null when the backlog report's body is absent or not understood. */
export function boardStates(body: unknown): ReadonlyMap<string, string> | null {
  const view = readBacklog(body);
  if (view.kind !== "ok") return null;
  const states = new Map<string, string>();
  for (const group of view.groups) for (const item of group.items) states.set(item.item, group.state);
  return states;
}

/** The run file each board item names, by its item name (D193: what a `conflict` is newer or older than). */
export function boardRuns(body: unknown): ReadonlyMap<string, string> {
  const view = readBacklog(body);
  return new Map(view.kind !== "ok" ? [] : view.groups.flatMap((g) => g.items.flatMap((i): [string, string][] => (i.run === null ? [] : [[i.item, i.run]]))));
}

/**
 * D170 (2026-12-22, owner): where a plan item stands when the board's state is not settled. `in_run`: an unfinished run
 * in this checkout still holds it in its Queue (`queued_in`), so it is that run's work, not open. `ticked`: the plan doc
 * ticks it done while its own file and the board still read open (or unknown), so it is not work to start either.
 */
export type PlanItemPlace = "in_run" | "ticked";

/** The two places' words in a plan's counts: "5 in a running run · 2 done in this plan". */
export const PLAN_PLACE_WORDS: Readonly<Record<PlanItemPlace, string>> = Object.freeze({ in_run: "in a running run", ticked: "done in this plan" });

/** Board states that say no more than "nothing here yet": a plan's own tick (D170) overrides only these. */
const BOARD_OPEN: ReadonlySet<string> = new Set(["open", "unknown"]);

/**
 * Board states that newer evidence overrides (D186, D193): a run's finished check-off, or the item file's own done or
 * abandoned stamp. Loomwright's board looks for both first, so any of these says it found neither when it was read.
 */
const BOARD_UNFINISHED: ReadonlySet<string> = new Set([...BOARD_OPEN, "in_flight", "pr_open", "brief_shipped"]);

/** D186: what settled an item that the saved board still reads open: a run's check-off, or the item file's own stamp. */
export type PlanItemSettledBy = "run" | "file";

export interface PlanView {
  /**
   * Each checklist item with the board's state, or null when the board has no row for it (or no board was read).
   * `place` (D170) is set when the item is in a running run's Queue or ticked done in the plan; `queued_in` names the run.
   * `settled_by` (D186) is set when `state` is a run's or the item file's word over the saved board's; `board` is always
   * the board's own.
   */
  readonly items: readonly {
    readonly path: string;
    readonly state: string | null;
    readonly pending: boolean;
    readonly place: PlanItemPlace | null;
    readonly queued_in: string | null;
    readonly settled_by: PlanItemSettledBy | null;
    readonly board: string | null;
  }[];
  /** Items per board state, in the board's order (`not on the board` last). */
  readonly counts: readonly (readonly [string, number])[];
  /**
   * Items still needing work: a board state that is neither settled nor waiting; with no state at all, one the plan's
   * checklist leaves unchecked.
   */
  readonly pending: number;
  /** Items in a waiting state (`WAITING_STATES`): not work a run takes now, and not settled either. */
  readonly waiting: number;
  /** D170: items an unfinished run's Queue holds (`place: in_run`): its work now, never "still to do" or open. */
  readonly inRun: number;
  /** D170: the run ids those items are in, newest first as the kernel names them. */
  readonly inRunIds: readonly string[];
  /**
   * It has pending items and no run worked on it. A plan doc's own `done (index document …)` stamp does not count:
   * Loomwright stamps every plan doc so (the doc itself is no work item), so the stamp says nothing about its items.
   */
  readonly neverRun: boolean;
}

/** A plan count's words: a board state's, or a D170 place's (`place:in_run`, `place:ticked`). */
export function planCountWords(key: string): string {
  if (key === "place:in_run") return PLAN_PLACE_WORDS.in_run;
  if (key === "place:ticked") return PLAN_PLACE_WORDS.ticked;
  return stateWords(key);
}

/** What the runs, the item's own file and the plan docs say of it now (the kernel's `readItemFacts`). */
export interface ItemEvidence {
  readonly run_check?: LoomwrightBacklogPlan["items"][number]["run_check"];
  readonly run_checked_in?: string | null;
  readonly status?: LoomwrightItemStatus | null;
  readonly queued_in?: string | null;
  /** A plan doc ticks it. */
  readonly checked: boolean;
}

/** Where one item stands, read once for every list that shows it (D193). */
export interface ItemReading {
  readonly state: string | null;
  readonly settledBy: PlanItemSettledBy | null;
  /** Neither settled nor waiting. */
  readonly open: boolean;
  /** Set only for an open item. */
  readonly place: PlanItemPlace | null;
}

/**
 * D186: whether newer evidence settles an item the saved board reads unfinished. The board is a saved report, hours or
 * days old; the run files, item files and plan docs are read now. No clock is needed to order them: Loomwright's board
 * reads an item's own done or abandoned stamp first, then any run's done check-off, and says an unfinished state only
 * when it finds neither, so a board that says so about a finished item was built before it finished.
 * - An unfinished run that holds the item in its Queue now wins over an older check-off (`queued_in`: queued again).
 * - A run's done check-off settles it. So does an abandoned one, unless the item's own file says it is open: Loomwright
 *   lets the owner keep an abandoned item open ("Kept open"), and only then can a newer board say open.
 * - Then the plan's own tick (`checked`, D170), then the item file's own stamp.
 * - `conflict` (D193) is the board's word that a run finished an item whose file disagrees. Only a done check-off from
 *   another run than the one the board names is newer than it.
 */
function settledSinceBoard(i: ItemEvidence, board: string, boardRun: string | null): { readonly state: string; readonly by: PlanItemSettledBy } | null {
  if ((i.queued_in ?? null) !== null) return null;
  if (board === "conflict") return i.run_check === "done" && boardRun !== null && i.run_checked_in != null && i.run_checked_in !== runIdOf(boardRun) ? { state: "done", by: "run" } : null;
  if (!BOARD_UNFINISHED.has(board)) return null;
  if (i.run_check === "done" || (i.run_check === "abandoned" && i.status !== "open")) return { state: i.run_check, by: "run" };
  if (!i.checked && (i.status === "done" || i.status === "abandoned")) return { state: i.status, by: "file" };
  return null;
}

/**
 * Where one item stands, from the evidence in order (lc-9): newer evidence over an unfinished board (D186); the board's
 * state; else a run's done or abandoned check-off; else the item file's own status; else the plan's own check mark. A
 * `skipped` check-off is not settled work, so it falls through to the item's own status.
 *
 * D170: an open item an unfinished run holds is that run's; one a plan ticks while nothing says more than open is done
 * in the plan. Neither is still to do. Every list reads an item here, so no two lists can disagree (D193).
 */
export function readItem(i: ItemEvidence, board: string | null, boardRun: string | null = null): ItemReading {
  const ran = i.run_check === "done" || i.run_check === "abandoned" ? i.run_check : null;
  const newer = board === null ? null : settledSinceBoard(i, board, boardRun);
  const state = newer?.state ?? board ?? ran ?? i.status ?? null;
  const open = state !== null ? !SETTLED_STATES.has(state) && !WAITING_STATES.has(state) : !i.checked;
  const place: PlanItemPlace | null = !open ? null : (i.queued_in ?? null) !== null ? "in_run" : i.checked && (state === null || BOARD_OPEN.has(state)) ? "ticked" : null;
  return { state, settledBy: newer?.by ?? null, open, place };
}

/** A plan doc joined to the board's states (`boardStates`) and the runs it names (`boardRuns`): each item by `readItem`. */
export function planView(plan: LoomwrightBacklogPlan, states: ReadonlyMap<string, string> | null, runs?: ReadonlyMap<string, string>): PlanView {
  const items = plan.items.map((i) => {
    const key = boardKey(i.path);
    const board = states?.get(key) ?? null;
    const { state, settledBy, open, place } = readItem(i, board, runs?.get(key) ?? null);
    return { path: i.path, state, pending: open && place === null, place, queued_in: place === "in_run" ? (i.queued_in ?? null) : null, settled_by: settledBy, board };
  });
  const tally = new Map<string, number>();
  const keyOf = (i: (typeof items)[number]): string => (i.place !== null ? `place:${i.place}` : (i.state ?? "not on the board"));
  for (const i of items) tally.set(keyOf(i), (tally.get(keyOf(i)) ?? 0) + 1);
  const order = ["place:in_run", ...BACKLOG_STATE_ORDER.slice(0, BACKLOG_STATE_ORDER.indexOf("done")), "place:ticked", ...BACKLOG_STATE_ORDER.slice(BACKLOG_STATE_ORDER.indexOf("done")), "not on the board"];
  const counts = [...tally.entries()].sort((a, b) => {
    const ia = order.indexOf(a[0]);
    const ib = order.indexOf(b[0]);
    return (ia < 0 ? order.length - 1 : ia) - (ib < 0 ? order.length - 1 : ib);
  });
  const pending = items.filter((i) => i.pending).length;
  const waiting = items.filter((i) => i.state !== null && WAITING_STATES.has(i.state)).length;
  const inRunItems = items.filter((i) => i.place === "in_run");
  const inRunIds = [...new Set(inRunItems.map((i) => i.queued_in).filter((r): r is string => r !== null))];
  return { items, counts, pending, waiting, inRun: inRunItems.length, inRunIds, neverRun: pending > 0 && plan.runs.length === 0 };
}

export interface JanitorRow {
  readonly id: string;
  readonly what: string;
  readonly action: string;
  readonly reason: string;
  readonly state: string;
  readonly evidence: string;
  /** Its disk use in whole MB, on a row that names a folder; null otherwise. */
  readonly sizeMb: number | null;
}

export interface JanitorGroup {
  readonly group: string;
  readonly title: string;
  readonly notes: readonly string[];
  readonly rows: readonly JanitorRow[];
}

export type JanitorView = { readonly kind: "ok"; readonly groups: readonly JanitorGroup[]; readonly actionable: number | null; /** When Loomwright made this list; null when it doesn't say. */ readonly generatedAt: string | null } | { readonly kind: "not_understood" };

/** The janitor report's body (`janitor-report.sh --json`): its groups and each row's action and reason. */
export function readJanitor(body: unknown): JanitorView {
  if (!isRecord(body) || !Array.isArray(body.groups)) return { kind: "not_understood" };
  const groups: JanitorGroup[] = [];
  for (const raw of body.groups as unknown[]) {
    if (!isRecord(raw)) continue;
    const rows: JanitorRow[] = [];
    for (const r of Array.isArray(raw.rows) ? (raw.rows as unknown[]) : []) {
      if (!isRecord(r) || typeof r.id !== "string" || r.id === "") continue;
      rows.push({ id: safe(r.id), what: text(r.what), action: text(r.action) || "none", reason: text(r.reason), state: text(r.state), evidence: text(r.evidence), sizeMb: count(r.size_mb) });
    }
    const notes = Array.isArray(raw.notes) ? (raw.notes as unknown[]).filter((n): n is string => typeof n === "string").map(safe) : [];
    groups.push({ group: text(raw.group), title: text(raw.title) || text(raw.group) || "Other", notes, rows });
  }
  const actionable = isRecord(body.summary) ? count(body.summary.actionable) : null;
  return { kind: "ok", groups, actionable, generatedAt: textOrNull(body.generated_at) };
}

/** The row actions a cockpit start never takes (the kernel's fixed exception refuses them: `force_unlock_refused`). */
export const FIXED_EXCEPTION_ROW_ACTIONS: ReadonlySet<string> = new Set(["force-unlock"]);

/** Whether a janitor row gets its own Run, or the reason it shows instead. */
export function janitorRowRun(row: JanitorRow): { readonly kind: "run" } | { readonly kind: "reason"; readonly text: string } {
  if (row.action === "none") return { kind: "reason", text: row.reason === "" ? "Nothing to do for this row." : row.reason };
  if (FIXED_EXCEPTION_ROW_ACTIONS.has(row.action)) return { kind: "reason", text: `Studio never runs ${row.action}: a cockpit action never breaks the run lock. ${row.reason}`.trim() };
  return { kind: "run" };
}

/** The checks in the kernel's order, and its progress. */
export function readinessChecks(readiness: LoomwrightReadiness): readonly LoomwrightReadinessCheck[] {
  return readiness.result?.checks ?? [];
}

/** A check's state in words. */
export function checkStateWords(state: LoomwrightReadinessCheck["state"]): string {
  switch (state) {
    case "ok":
      return "Ready";
    case "missing":
      return "Missing";
    case "partial":
      return "Partly ready";
    case "unknown":
      return "Unknown";
  }
}

/** The reports the backlog and Cleanup sections already show; Insights shows the rest. */
export const TAB_REPORTS: ReadonlySet<string> = new Set(["backlog", "janitor"]);

/**
 * The reports Insights shows: each declared report whose scope is `project` and that Backlog and Cleanup do not
 * already show. A null scope means the contract does not say (every pinned 18.3.0 report carries null), so it is kept:
 * hiding it would leave Insights empty under the pin for no stated reason. A report that declares any other scope
 * (`machine`, …) is not this project's and is left out.
 */
export function insightReports<R extends Pick<LoomwrightReportState, "report" | "declared" | "scope">>(reports: readonly R[]): R[] {
  return reports.filter((r) => r.declared && !TAB_REPORTS.has(r.report) && (r.scope === null || r.scope === "project"));
}

/** A body as indented text for Insights (a body is data: shown, never run). Clipped so a large body stays cheap. */
export function bodyText(body: unknown, limit = 4000): string {
  let out: string;
  try {
    out = typeof body === "string" ? body : (JSON.stringify(body, null, 2) ?? "");
  } catch {
    out = "";
  }
  const clipped = out.length > limit ? `${out.slice(0, limit)}\n… (${out.length - limit} more characters)` : out;
  return printable(clipped, true);
}

/** The heading and the one sentence that say what an Insights report is for. An unknown report keeps its own name. */
export interface InsightBrief {
  readonly title: string;
  readonly about: string;
}

/** What this screen can say about a report before it reads the body. Names are the pinned 18.3.0 reports. */
export function insightBrief(report: string): InsightBrief {
  switch (report) {
    case "feature-scorecard":
      return {
        title: "Which checks earn their cost",
        about: "Each optional check Loomwright records, with whether it has caught anything and a suggestion. A suggestion never turns a check off.",
      };
    case "curation-status":
      return {
        title: "When reflection last ran",
        about: "How long since Dreaming, the insights dashboard and pull-request postmortems last ran, and whether enough new material is waiting.",
      };
    case "loop-evidence":
      return {
        title: "How unattended work held up",
        about: "For runs this project recorded: whether the pull request landed, whether a person had to correct it, whether it stayed, and what it cost. This never blocks a merge.",
      };
    case "machine-load":
      return {
        title: `This ${WORDS.computer}`,
        about: "How busy this computer is, from its load average and the system's own memory reading.",
      };
    default:
      return {
        title: safe(report),
        about: "This screen has no reading for this report. Its own text is below, shown as text and never followed.",
      };
  }
}

/**
 * When this report was read, in words, for the Insights tab. The overview's line counts signals; here the body is
 * the reading, so the line says whether it is current.
 */
export function insightStatus(report: LoomwrightReportState): string {
  if (report.running && report.has_result) return "Running again. The reading below is the previous one.";
  if (report.running) return "Running. The first reading is not in yet.";
  if (reportFailed(report) && report.stale && report.has_result) return `${reportFailure(report)}. An earlier reading is kept.`;
  if (reportFailed(report)) return reportFailure(report);
  if (!report.has_result) return report.host_mode_unsafe ? "Not run. It is unsafe with the host switch on." : "No reading yet.";
  if (report.stale) return `An earlier reading. ${staleWords(report)}.`;
  if (report.age_seconds === null) return "Read. No time was recorded.";
  return `Read ${agoText(report.age_seconds)}.`;
}

/** Reports declared for some other scope, which Insights leaves out, in one line. Null when every declared report is in. */
export function insightOmitted<R extends Pick<LoomwrightReportState, "report" | "declared" | "scope">>(reports: readonly R[]): string | null {
  const left = reports.filter((r) => r.declared && !TAB_REPORTS.has(r.report) && r.scope !== null && r.scope !== "project");
  if (left.length === 0) return null;
  const names = left.map((r) => `${safe(r.report)} (${safe(r.scope ?? "")})`).join(", ");
  return `Not on this tab: ${names}. This tab is for this project's reports only.`;
}

/** A scalar the report printed, or null when it printed nothing. `unknown` stays "not known"; a missing number is never shown as 0. */
function shown(value: unknown): string | null {
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  if (typeof value !== "string") return null;
  const text = value.trim();
  if (text === "" || text === "null") return null;
  if (text === "unknown") return "not known";
  if (text === "never") return "never";
  if (text === "-" || text === "insufficient_data") return "not recorded";
  return safe(text);
}

function shownTime(value: unknown): string | null {
  const text = shown(value);
  if (text === null || text === "not known" || text === "never" || text === "not recorded") return text;
  return timeText(text);
}

function stringList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is string => typeof item === "string" && item.trim() !== "").map((item) => safe(item.trim()));
}

// ---- feature-scorecard --------------------------------------------------------------------------------------------

/** One optional check on the scorecard, already in words. `attention` is a suggestion to look, or a record that could not be read. Counts stay null when the report did not print a number. */
export interface ScorecardFeature {
  readonly id: string;
  readonly label: string;
  readonly words: string;
  readonly detail: string;
  readonly attention: boolean;
  readonly ran: number | null;
  readonly caught: number | null;
  readonly available: number | null;
}

/** A bar on an Insights chart. `text` is the number a person reads; the bar is only the picture of it. */
export interface ChartRow {
  readonly label: string;
  readonly value: number;
  readonly max: number;
  readonly text: string;
}

/** One number on the dashboard strip. */
export interface DashFigure {
  readonly id: string;
  readonly value: string;
  readonly label: string;
}

/** A non-negative number the report actually printed, or null. A missing or unknown figure is never read as 0. */
function finiteCount(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value) && value >= 0) return value;
  if (typeof value !== "string" || !/^[0-9]+(?:\.[0-9]+)?$/.test(value.trim())) return null;
  const parsed = Number(value.trim());
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : null;
}

/** The scorecard as a person reads it. `not_understood` when `features` is not the list the 18.3.0 script prints. */
export type ScorecardView =
  | {
      readonly kind: "ok";
      readonly summary: string;
      readonly since: string | null;
      readonly features: readonly ScorecardFeature[];
      readonly needsEmitter: readonly string[];
      readonly unregistered: readonly string[];
      readonly error: string | null;
    }
  | { readonly kind: "not_understood" };

/** The closed verdict vocabulary of `build-feature-scorecard.sh` (18.3.0), in words. Anything else is shown as printed. */
function verdictReading(verdict: string, critical: boolean): Pick<ScorecardFeature, "label" | "words" | "attention"> {
  if (verdict === "keep") {
    return { label: "Keep", words: critical ? "It has caught something. It is marked critical." : "It has caught something.", attention: false };
  }
  if (verdict === "keep (critical)") return { label: "Keep", words: "It is marked critical, and it has caught something.", attention: false };
  if (verdict === "review: costs without catching") return { label: "Worth a look", words: "It has run enough times and caught nothing.", attention: true };
  if (verdict === "review: never ran") return { label: "Worth a look", words: "It has a record and has never run.", attention: true };
  if (verdict === "insufficient data") return { label: "Not enough", words: "There are not enough runs to judge it.", attention: false };
  if (verdict === "no record") return { label: "No record", words: "Nothing has been recorded for it yet.", attention: false };
  if (verdict.startsWith("unreadable:")) {
    const reason = verdict.slice("unreadable:".length).trim();
    return { label: "Could not read", words: reason === "" ? "Its record could not be read." : `Its record could not be read. ${safe(reason)}`, attention: true };
  }
  if (verdict === "") return { label: "No suggestion", words: "This check has no suggestion.", attention: false };
  return { label: "Suggestion", words: safe(verdict), attention: false };
}

function scorecardDetail(raw: Record<string, unknown>): string {
  const parts: string[] = [];
  const ran = shown(raw.ran);
  const available = shown(raw.runs_available);
  if (ran !== null && available !== null) parts.push(`Ran ${ran} of ${available}.`);
  else if (ran !== null) parts.push(`Ran ${ran}.`);
  else if (available !== null) parts.push(`${available} runs on record.`);
  const caught = shown(raw.caught);
  if (caught !== null) parts.push(`Caught ${caught}.`);
  const rate = shown(raw.catch_rate);
  if (rate !== null) parts.push(`Catch rate ${rate}.`);
  const cost = shown(raw.cost_total);
  if (cost !== null) parts.push(`Cost ${cost}.`);
  const each = shown(raw.cost_per_catch);
  if (each !== null) parts.push(`Cost per catch ${each}.`);
  const fired = shownTime(raw.last_fired);
  if (fired !== null) parts.push(`Last time it fired: ${fired}.`);
  return parts.join(" ");
}

/** Each check counted once, in the group its own verdict names. A printed verdict outside the 18.3.0 vocabulary is "other", never "not enough". */
interface ScorecardTally {
  readonly look: number;
  readonly unread: number;
  readonly keep: number;
  readonly notEnough: number;
  readonly noRecord: number;
  readonly noSuggestion: number;
  readonly other: number;
}

function tallyScorecard(features: readonly ScorecardFeature[]): ScorecardTally {
  const count = (test: (f: ScorecardFeature) => boolean): number => features.filter(test).length;
  return {
    look: count((f) => f.attention && f.label !== "Could not read"),
    unread: count((f) => f.label === "Could not read"),
    keep: count((f) => f.label === "Keep"),
    notEnough: count((f) => f.label === "Not enough"),
    noRecord: count((f) => f.label === "No record"),
    noSuggestion: count((f) => f.label === "No suggestion"),
    other: count((f) => f.label === "Suggestion"),
  };
}

function scorecardSummary(features: readonly ScorecardFeature[]): string {
  if (features.length === 0) return "No checks are listed.";
  const t = tallyScorecard(features);
  const parts: string[] = [];
  if (t.look > 0) parts.push(`${t.look} worth a look`);
  if (t.unread > 0) parts.push(`${t.unread} could not be read`);
  if (t.keep > 0) parts.push(`${t.keep} to keep`);
  if (t.notEnough > 0) parts.push(`${t.notEnough} not enough to judge`);
  if (t.noRecord > 0) parts.push(`${t.noRecord} with no record yet`);
  if (t.noSuggestion > 0) parts.push(`${t.noSuggestion} with no suggestion`);
  if (t.other > 0) parts.push(`${t.other} with another suggestion`);
  return `${parts.join(", ")}.`;
}

/** `build-feature-scorecard.sh --json`. A feature with no id is skipped; a `features` value that is not a list is not this report. */
export function readScorecard(body: unknown): ScorecardView {
  if (!isRecord(body) || !Array.isArray(body.features)) return { kind: "not_understood" };
  const features: ScorecardFeature[] = [];
  for (const raw of body.features) {
    if (!isRecord(raw) || typeof raw.id !== "string" || raw.id.trim() === "") continue;
    const verdict = typeof raw.verdict === "string" ? raw.verdict.trim() : "";
    const reading = verdictReading(verdict, raw.critical === true);
    features.push({
      id: safe(raw.id.trim()),
      ...reading,
      detail: scorecardDetail(raw),
      ran: finiteCount(raw.ran),
      caught: finiteCount(raw.caught),
      available: finiteCount(raw.runs_available),
    });
  }
  if (features.length === 0 && body.features.length > 0) return { kind: "not_understood" };
  features.sort((a, b) => rankFeature(a) - rankFeature(b));
  const since = typeof body.since === "string" && body.since.trim() !== "" ? safe(body.since.trim()) : null;
  const error = typeof body.error === "string" && body.error.trim() !== "" ? safe(body.error.trim()) : null;
  return {
    kind: "ok",
    summary: scorecardSummary(features),
    since,
    features,
    needsEmitter: stringList(body.needs_emitter),
    unregistered: stringList(body.unregistered),
    error,
  };
}

function chartRows(pairs: readonly (readonly [string, number])[], textOf: (value: number) => string = (value) => String(value)): ChartRow[] {
  const max = Math.max(1, ...pairs.map(([, value]) => value));
  return pairs.map(([label, value]) => ({ label, value, max, text: textOf(value) }));
}

/** Suggestion counts as bars. A group of zero is left off the chart; the headline numbers still say zero. */
export function scorecardChart(features: readonly ScorecardFeature[]): ChartRow[] {
  if (features.length === 0) return [];
  const t = tallyScorecard(features);
  const pairs: [string, number][] = [
    ["Worth a look", t.look],
    ["Keep", t.keep],
    ["Not enough", t.notEnough],
    ["No record", t.noRecord],
    ["No suggestion", t.noSuggestion],
    ["Other", t.other],
    ["Could not read", t.unread],
  ];
  return chartRows(pairs.filter((pair) => pair[1] > 0));
}

/** A report id as a short label: `risk_classification` reads "Risk classification". */
export function readableName(id: string): string {
  const words = id.replace(/[_-]+/g, " ").replace(/\s+/g, " ").trim();
  if (words === "") return id;
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/** Checks that caught at least once, largest first. A printed zero is a real count and is not drawn as an empty bar. */
export function caughtChart(features: readonly ScorecardFeature[]): ChartRow[] {
  const rows = features.filter((f): f is ScorecardFeature & { readonly caught: number } => f.caught !== null && f.caught > 0);
  if (rows.length === 0) return [];
  const ordered = [...rows].sort((a, b) => b.caught - a.caught);
  return chartRows(ordered.map((f) => [readableName(f.id), f.caught] as [string, number]));
}

/** How many listed checks printed a catch count of zero. */
export function caughtNothing(features: readonly ScorecardFeature[]): number {
  return features.filter((f) => f.caught === 0).length;
}

/** Headline counts for a scorecard that lists checks. */
export function scorecardFigures(features: readonly ScorecardFeature[]): DashFigure[] {
  if (features.length === 0) return [];
  const look = features.filter((f) => f.attention && f.label !== "Could not read").length;
  const keep = features.filter((f) => f.label === "Keep").length;
  return [
    { id: "look", value: String(look), label: look === 1 ? "check to look at" : "checks to look at" },
    { id: "keep", value: String(keep), label: keep === 1 ? "check to keep" : "checks to keep" },
  ];
}

function rankFeature(feature: ScorecardFeature): number {
  if (feature.label === "Could not read") return 0;
  if (feature.attention) return 1;
  if (feature.label === "Keep") return 2;
  return 3;
}

// ---- curation-status ----------------------------------------------------------------------------------------------

/** One command on the curation reading: its name, what it is, the sentences under it, and the counts the chart can draw. */
export interface CurationCommand {
  readonly name: string;
  readonly about: string;
  readonly lines: readonly string[];
  readonly pending: number | null;
  readonly threshold: number | null;
  readonly ready: "yes" | "no" | "always" | "unknown";
}

/** `curation-status.sh status --json`. `not_understood` when `commands` is missing. */
export type CurationView = { readonly kind: "ok"; readonly commands: readonly CurationCommand[]; readonly notice: string | null } | { readonly kind: "not_understood" };

const CURATION_ORDER = ["dreaming", "insights", "pr_postmortem"] as const;

const CURATION_COPY: Readonly<Record<string, { readonly name: string; readonly about: string }>> = {
  dreaming: { name: "Dreaming", about: "Reflects on session logs and writes memory." },
  insights: { name: "Insights dashboard", about: "Writes a dashboard from session logs. This is Loomwright's insights command, not this tab." },
  pr_postmortem: { name: "Pull-request postmortem", about: "Reviews one merged pull request you name." },
};

function curationWhen(lastRun: unknown, ageDays: unknown): string {
  const last = shown(lastRun);
  if (last === null) return "";
  if (last === "never") return "Never run.";
  if (last === "not known") return "Last run is not known.";
  const age = typeof ageDays === "number" && Number.isFinite(ageDays) && ageDays >= 0 ? ageDays : null;
  const ageBit = age === null ? "" : age === 0 ? ", today" : `, ${age} ${age === 1 ? "day" : "days"} ago`;
  return `Last run ${shownTime(lastRun)}${ageBit}.`;
}

function curationPending(raw: Record<string, unknown>): string {
  const pending = shown(raw.pending);
  if (pending === null) return "";
  if (pending === "not known") return "How much is waiting is not known.";
  const threshold = shown(raw.threshold);
  let sentence = threshold === null || threshold === "none" || threshold === "not known" ? `${pending} waiting.` : `${pending} waiting. Ready once ${threshold} are waiting.`;
  const have = typeof raw.pending === "number" ? raw.pending : null;
  const window = typeof raw.window === "number" ? raw.window : null;
  if (have !== null && window !== null && have > window) sentence += ` A default run reads the ${window} most recent.`;
  return sentence;
}

function curationReady(value: unknown): string {
  const text = shown(value);
  if (text === null) return "";
  if (text === "yes") return "Ready to run.";
  if (text === "no") return "Not ready.";
  if (text === "always") return "Always ready.";
  if (text === "not known") return "Whether it is ready is not known.";
  return text;
}

function curationCommand(key: string, value: unknown): CurationCommand | null {
  if (!isRecord(value)) return null;
  const copy = CURATION_COPY[key] ?? { name: safe(key), about: "" };
  const lines = [curationWhen(value.last_run, value.age_days), curationPending(value), curationReady(value.ready)];
  const decline = typeof value.decline_message === "string" ? value.decline_message.trim() : "";
  if (decline !== "") lines.push(safe(decline));
  const readyText = shown(value.ready);
  const ready = readyText === "yes" || readyText === "no" || readyText === "always" ? readyText : "unknown";
  return { name: copy.name, about: copy.about, lines: lines.filter((line) => line !== ""), pending: finiteCount(value.pending), threshold: finiteCount(value.threshold), ready };
}

/** Waiting against the ready line. A count of zero is said in words, not drawn as an empty bar. The bar stops at the line; the text keeps the real count. */
export function curationChart(commands: readonly CurationCommand[]): ChartRow[] {
  return commands.flatMap((command) => {
    if (command.pending === null || command.pending === 0) return [];
    const line = command.threshold !== null && command.threshold > 0 ? command.threshold : command.pending;
    const max = Math.max(line, 1);
    const text = command.threshold === null ? String(command.pending) : `${command.pending} of ${command.threshold}`;
    return [{ label: command.name, value: Math.min(command.pending, max), max, text }];
  });
}

/** The sentences worth showing on the card. A long decline from the script stays in the report text. */
export function curationCardLines(lines: readonly string[]): string[] {
  return lines.filter((line) => line.length <= 120);
}

/** How many of the listed commands are ready to run. */
export function curationFigures(commands: readonly CurationCommand[]): DashFigure[] {
  if (commands.length === 0) return [];
  const ready = commands.filter((command) => command.ready === "yes" || command.ready === "always").length;
  return [{ id: "ready", value: `${ready} of ${commands.length}`, label: ready === 1 ? "ready to run" : "ready to run" }];
}

/** `curation-status.sh status --json` (schema 2). A missing `commands` object is not this report. */
export function readCuration(body: unknown): CurationView {
  if (!isRecord(body) || !isRecord(body.commands)) return { kind: "not_understood" };
  const commands = body.commands;
  const keys = [...CURATION_ORDER.filter((key) => Object.hasOwn(commands, key)), ...Object.keys(commands).filter((key) => !CURATION_ORDER.includes(key as (typeof CURATION_ORDER)[number]))];
  const read = keys.flatMap((key) => {
    const command = curationCommand(key, commands[key]);
    return command === null ? [] : [command];
  });
  if (read.length === 0 && keys.length > 0) return { kind: "not_understood" };
  const notice: string[] = [];
  if (body.jq === false) notice.push("The formatter was missing, so every figure is not known.");
  else if (typeof body.error === "string" && body.error.trim() !== "") notice.push(safe(body.error.trim()));
  if (body.thresholds_unvalidated === true) notice.push("The numbers that decide ready are starting guesses, not measured.");
  return { kind: "ok", commands: read, notice: notice.length === 0 ? null : notice.join(" ") };
}

// ---- loop-evidence ------------------------------------------------------------------------------------------------

/** Counts the loop reading printed for the funnel. Null when a stage was not a number, so the chart is not drawn from a guess. */
export interface LoopFunnel {
  readonly runs: number;
  readonly landed: number;
  readonly clean: number;
  readonly durable: number;
}

/** `build-loop-evidence.sh --jsonl`, already in sentences. `inputsFine` is the script's own "nothing missing" note. */
export interface LoopEvidenceView {
  readonly kind: "ok";
  readonly eras: readonly string[];
  readonly runs: readonly string[];
  readonly trend: string | null;
  readonly rubric: string | null;
  readonly notes: readonly string[];
  readonly inputsFine: boolean;
  readonly funnel: LoopFunnel | null;
}

export type LoopView = LoopEvidenceView | { readonly kind: "not_understood" };

function loopYn(value: unknown): string {
  if (typeof value === "boolean") return value ? "yes" : "no";
  if (typeof value === "string") {
    const text = value.trim().toLowerCase();
    if (text === "true" || text === "yes") return "yes";
    if (text === "false" || text === "no") return "no";
    if (text.startsWith("pending")) return "too soon to say";
  }
  return shown(value) ?? "not recorded";
}

function tokenWords(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const text = value.trim();
  if (text === "" || text === "-" || text === "insufficient_data") return null;
  if (text.startsWith("real:")) return `Recorded token use ${safe(text.slice("real:".length).trim())}.`;
  if (text.startsWith("proxy:")) return `Token use is estimated from transcript size (${safe(text.slice("proxy:".length).trim())}).`;
  return `Token use ${safe(text)}.`;
}

function eraLine(raw: Record<string, unknown>): string {
  const era = typeof raw.era === "string" && raw.era.trim() !== "" ? safe(raw.era.trim()) : "Unnamed era";
  const parts = [`${era}: ${loopYn(raw.runs)} runs.`, `${loopYn(raw.landed)} landed.`, `${loopYn(raw.clean)} stayed clean.`, `${loopYn(raw.durable)} stayed.`];
  const heal = shown(raw.avg_heal_iterations);
  if (heal !== null && heal !== "not recorded") parts.push(`Average heal iterations ${heal}.`);
  const rounds = shown(raw.avg_review_rounds);
  if (rounds !== null && rounds !== "not recorded") parts.push(`Average review rounds ${rounds}.`);
  const tokens = tokenWords(raw.advisory_tokens);
  if (tokens !== null) parts.push(tokens);
  return parts.join(" ");
}

function runLine(raw: Record<string, unknown>): string {
  const run = typeof raw.run === "string" && raw.run.trim() !== "" ? safe(raw.run.trim()) : "Unnamed run";
  const version = typeof raw.version === "string" && raw.version.trim() !== "" && raw.version.trim() !== "-" ? safe(raw.version.trim()) : "";
  const name = version === "" ? run : `${run}, version ${version}`;
  return `${name}. Landed ${loopYn(raw.landed)}. Clean ${loopYn(raw.clean)}. Durable ${loopYn(raw.durable)}. Cost ${loopYn(raw.cheap)}.`;
}

function trendWords(value: unknown): string | null {
  if (typeof value !== "string" || value.trim() === "") return null;
  const text = value.trim();
  if (text.includes("insufficient_data")) return "The heal-signal trend is not recorded.";
  return `Heal signals: ${safe(text)}.`;
}

function rubricWords(value: unknown): string | null {
  if (typeof value !== "string" || value.trim() === "") return null;
  const text = value.trim();
  if (text.includes("self_graded_unverified")) return "Rubric scores are the run's own grade. This reading cannot tell whether a person approved them.";
  if (text.includes("human_approved") || text.includes("bucketed")) return "Rubric scores are split into ones the run wrote and ones a person approved.";
  return `Rubric: ${safe(text)}.`;
}

function eraFunnel(raw: Record<string, unknown>): LoopFunnel | null {
  const runs = finiteCount(raw.runs);
  const landed = finiteCount(raw.landed);
  const clean = finiteCount(raw.clean);
  const durable = finiteCount(raw.durable);
  if (runs === null || landed === null || clean === null || durable === null) return null;
  return { runs, landed, clean, durable };
}

function flag(value: unknown): boolean | null {
  if (typeof value === "boolean") return value;
  if (typeof value !== "string") return null;
  const text = value.trim().toLowerCase();
  if (text === "true" || text === "yes") return true;
  if (text === "false" || text === "no") return false;
  return null;
}

/** The funnel as four bars. Widths share one scale, so a shorter bar is a real drop. */
export function loopChart(funnel: LoopFunnel): ChartRow[] {
  return chartRows([
    ["Runs", funnel.runs],
    ["Landed", funnel.landed],
    ["Stayed clean", funnel.clean],
    ["Stayed", funnel.durable],
  ]);
}

/** "8 of 12" when the funnel has runs to count. */
export function loopFigures(funnel: LoopFunnel | null): DashFigure[] {
  if (funnel === null || funnel.runs === 0) return [];
  return [{ id: "clean", value: `${funnel.clean} of ${funnel.runs}`, label: "stayed clean" }];
}

/** `build-loop-evidence.sh --jsonl`, stored as the array of its lines. A list with none of its line types is not this report. */
export function readLoopEvidence(body: unknown): LoopView {
  if (!Array.isArray(body)) return { kind: "not_understood" };
  const eras: string[] = [];
  const runs: string[] = [];
  const notes: string[] = [];
  const eraFunnels: LoopFunnel[] = [];
  const runFlags: { readonly landed: boolean | null; readonly clean: boolean | null; readonly durable: boolean | null }[] = [];
  let eraIncomplete = false;
  let trend: string | null = null;
  let rubric: string | null = null;
  let inputsFine = false;
  let known = false;
  for (const line of body) {
    if (!isRecord(line) || typeof line.type !== "string") continue;
    if (line.type === "era_bucket") {
      known = true;
      eras.push(eraLine(line));
      const funnel = eraFunnel(line);
      if (funnel === null) eraIncomplete = true;
      else eraFunnels.push(funnel);
    } else if (line.type === "run") {
      known = true;
      runs.push(runLine(line));
      runFlags.push({ landed: flag(line.landed), clean: flag(line.clean), durable: flag(line.durable) });
    } else if (line.type === "meta") {
      known = true;
      trend = trendWords(line.heal_signal_trend);
      rubric = rubricWords(line.rubric_column);
    } else if (line.type === "data_quality") {
      known = true;
      const list = stringList(line.notes);
      if (list.length === 1 && list[0]?.toLowerCase().startsWith("none") === true) inputsFine = true;
      else notes.push(...list);
    }
  }
  if (!known) return { kind: "not_understood" };
  return { kind: "ok", eras, runs, trend, rubric, notes, inputsFine, funnel: loopFunnel(eraFunnels, eraIncomplete, runFlags) };
}

/** This Mac's load reading (`machine-load.sh --json`). `not_understood` when `state` is missing. */
export interface MachineLoadView {
  readonly kind: "ok";
  readonly headline: string;
  readonly load: string | null;
  readonly perCpu: string | null;
  readonly cpus: string | null;
  readonly memory: string;
  readonly bar: ChartRow | null;
}

function memoryWords(value: string): string {
  switch (value.trim()) {
    case "ok":
      return "Comfortable";
    case "busy":
      return "Tight";
    case "overloaded":
      return "Critical";
    default:
      return "Not known";
  }
}

function countText(value: number): string {
  if (Number.isInteger(value)) return String(value);
  return String(Math.round(value * 100) / 100);
}

export function readMachineLoad(body: unknown): MachineLoadView | { readonly kind: "not_understood" } {
  if (!isRecord(body) || typeof body.state !== "string" || body.state.trim() === "") return { kind: "not_understood" };
  const state = body.state.trim();
  const headline = state === "ok" ? "Comfortable" : state === "busy" ? "Busy" : state === "overloaded" ? "Overloaded" : "Not known";
  const load = finiteCount(body.load1);
  const perCpu = finiteCount(body.load_per_cpu);
  const cpus = finiteCount(body.cpus);
  const ceiling = finiteCount(body.overloaded_at);
  const memory = typeof body.mem_pressure === "string" ? memoryWords(body.mem_pressure) : "Not known";
  const bar =
    load === null
      ? null
      : { label: "Load average", value: Math.min(load, Math.max(ceiling ?? load, load, 1)), max: Math.max(ceiling ?? load, load, 1), text: countText(load) };
  return {
    kind: "ok",
    headline,
    load: load === null ? null : countText(load),
    perCpu: perCpu === null ? null : countText(perCpu),
    cpus: cpus === null ? null : countText(cpus),
    memory,
    bar,
  };
}

/** The state word for the headline strip. */
export function machineFigures(view: MachineLoadView): DashFigure[] {
  return [{ id: "mac", value: view.headline, label: `this ${WORDS.computer}` }];
}

function loopFunnel(
  eras: readonly LoopFunnel[],
  eraIncomplete: boolean,
  runs: readonly { readonly landed: boolean | null; readonly clean: boolean | null; readonly durable: boolean | null }[],
): LoopFunnel | null {
  if (eras.length > 0 && !eraIncomplete) {
    return eras.reduce((sum, era) => ({ runs: sum.runs + era.runs, landed: sum.landed + era.landed, clean: sum.clean + era.clean, durable: sum.durable + era.durable }));
  }
  if (runs.length === 0 || runs.some((run) => run.landed === null || run.clean === null || run.durable === null)) return null;
  return {
    runs: runs.length,
    landed: runs.filter((run) => run.landed).length,
    clean: runs.filter((run) => run.clean).length,
    durable: runs.filter((run) => run.durable).length,
  };
}
