// D161: the owner's unusual-use checks. Deterministic reads of the kernel's own records (`budget`, `sessions`, `events`),
// no LLM, run every few minutes (`usageChecksDue`) and again when the meter records a running session's usage
// (`BudgetMeter.observe`). A finding opens one alert (`usage_alerts`, migration 46) and one notification; it never stops,
// kills or pauses anything.
//
// Policy is the owner's (invariant 1). Every threshold is in `config/usage-checks.json` under the data dir, written only
// by the owner's route (`PUT /budget/usage-checks`, refused to a kernel-started session). With no file, no check runs:
// nothing is built in. A rule the file leaves out does not run either. Wright may only propose values in a draft the
// owner sees and edits (`proposeUsageChecks`, computed from the owner's own last 7 days); the page's "Use these" saves
// the draft as the owner's file.
//
// The rules:
// - `heavy_session`: a session whose own counted tokens are over `p90_multiple` × the 90th percentile of the own use of
//   the sessions with its start reason over 7 days (with at least `MIN_SESSIONS_FOR_P90` of them, and a known reason),
//   or whose counted tokens with the lane builds it records are over `max_tokens`. D165: a coordinator records its
//   lanes' Loomwright phases (`lane_usage`) under its own session, so its own use and its lanes' are told apart; and
//   only a session with use since the owner turned the checks on is judged (`checksOnSince`), never the week before.
// - `repeat_wake`: one coordinator wake key woke a run's coordinator `times` times within `within_minutes`, the run's
//   lane and wave states the same at each wake (`../loomwright/wake-repeats.ts`).
// - `overhead_share`: today's overhead (D160: coordinator wakes, Manager checks, messages) is at least `percent` of
//   today's counted tokens, once today has at least `min_tokens`.
// - `idle_burn`: a parallel run with no lane building (`created` or `running`) has spent `tokens` or more since its
//   last lane stopped building.
// - `rate_spike`: the last hour's counted tokens are at least `multiple` × the median hour of the 7 days before it (hours
//   with use), and at least `min_tokens_per_hour`.
//
// An alert clears only when the owner acts on it (Dismiss, or Mute this rule) or its cause stops, never by age: a live
// rule's alert (`repeat_wake`, `idle_burn`, `rate_spike`) clears when a pass finds its condition no longer holds; a
// heavy session or a day's overhead share is a fact that does not stop, so only the owner clears it. The owner's Dismiss or
// Mute holds for its key: a fact never reopens, a live rule's key only after a pass found its cause gone.

import { readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { appendEvent } from "../loop/internal.js";
import { recordNotification } from "../notifications/record.js";
import type { Store } from "../store/store.js";
import { writeFileAtomic } from "../tools/handoff.js";
import { OVERHEAD_START_REASONS, UNKNOWN_START_REASON, readStartReason } from "../sessions/start-reason.js";
import { LANE_STATES_EVENT, wakeKeysSince, wakeRepeat } from "../loomwright/wake-repeats.js";
import { localDay } from "./internal.js";

/** D165: the owner's Dismiss of every open alert at once. */
export const DISMISS_ALL_PATH = "/budget/alerts/dismiss-all";
/** The owner's file, under the data dir. */
export const USAGE_CHECKS_FILE = join("config", "usage-checks.json");
/** The notification source of an alert. */
export const USAGE_ALERT_SOURCE = "kernel:usage-alert";
/** The events: the owner set the checks, an alert opened, an alert cleared. */
export const USAGE_CHECKS_SET_EVENT = "usage_checks_set";
export const USAGE_ALERT_OPENED_EVENT = "usage_alert_opened";
export const USAGE_ALERT_CLEARED_EVENT = "usage_alert_cleared";

export const USAGE_RULES = Object.freeze(["heavy_session", "repeat_wake", "overhead_share", "idle_burn", "rate_spike"] as const);
export type UsageRule = (typeof USAGE_RULES)[number];
/** The rules whose cause can stop; the others are facts only the owner clears. */
export const LIVE_RULES: readonly UsageRule[] = Object.freeze(["repeat_wake", "idle_burn", "rate_spike"]);
/** A p90 needs this many sessions of the reason in the week; below it only `max_tokens` applies. */
export const MIN_SESSIONS_FOR_P90 = 10;
/** Lane states in which a lane is building (`../loomwright/coordinator-wake.ts` `LANE_WORKING_STATES`). */
const BUILDING = ["created", "running"];
const WEEK_DAYS = 7;
const HOUR_MS = 3_600_000;

export interface UsageChecks {
  readonly every_minutes: number;
  readonly heavy_session?: { readonly p90_multiple?: number; readonly max_tokens?: number };
  readonly repeat_wake?: { readonly times: number; readonly within_minutes: number };
  readonly overhead_share?: { readonly percent: number; readonly min_tokens: number };
  readonly idle_burn?: { readonly tokens: number };
  readonly rate_spike?: { readonly multiple: number; readonly min_tokens_per_hour: number };
  readonly muted?: readonly UsageRule[];
}

/** The owner's setting as read: `set`, `unset` (no check runs) or `invalid` (no check runs, named). */
export interface UsageChecksSetting {
  readonly state: "set" | "unset" | "invalid";
  readonly checks: UsageChecks | null;
  readonly reason?: string;
}

const isInt = (v: unknown, min: number, max: number): v is number => typeof v === "number" && Number.isInteger(v) && v >= min && v <= max;
const isNum = (v: unknown, min: number, max: number): v is number => typeof v === "number" && Number.isFinite(v) && v >= min && v <= max;
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const onlyKeys = (o: Record<string, unknown>, keys: readonly string[]): boolean => Object.keys(o).every((k) => keys.includes(k));
const MAX_TOKENS = 1_000_000_000_000;

/** `value` checked as the owner's checks, or the first thing wrong with it. Pure. */
export function checkUsageChecks(value: unknown): { readonly ok: true; readonly checks: UsageChecks } | { readonly ok: false; readonly reason: string } {
  if (!isObj(value)) return { ok: false, reason: "not an object" };
  if (!onlyKeys(value, ["every_minutes", ...USAGE_RULES, "muted"])) return { ok: false, reason: `unknown key; allowed: every_minutes, ${USAGE_RULES.join(", ")}, muted` };
  if (!isInt(value.every_minutes, 1, 1440)) return { ok: false, reason: "every_minutes must be a whole number from 1 to 1440" };
  const out: Record<string, unknown> = { every_minutes: value.every_minutes };
  const h = value.heavy_session;
  if (h !== undefined) {
    if (!isObj(h) || !onlyKeys(h, ["p90_multiple", "max_tokens"]) || (h.p90_multiple === undefined && h.max_tokens === undefined)) return { ok: false, reason: "heavy_session takes p90_multiple, max_tokens or both" };
    if (h.p90_multiple !== undefined && !isNum(h.p90_multiple, 1, 1000)) return { ok: false, reason: "heavy_session.p90_multiple must be a number from 1 to 1000" };
    if (h.max_tokens !== undefined && !isInt(h.max_tokens, 1, MAX_TOKENS)) return { ok: false, reason: "heavy_session.max_tokens must be a positive whole number" };
    out.heavy_session = { ...(h.p90_multiple === undefined ? {} : { p90_multiple: h.p90_multiple }), ...(h.max_tokens === undefined ? {} : { max_tokens: h.max_tokens }) };
  }
  const r = value.repeat_wake;
  if (r !== undefined) {
    if (!isObj(r) || !onlyKeys(r, ["times", "within_minutes"]) || !isInt(r.times, 2, 1000) || !isInt(r.within_minutes, 1, 10_080)) return { ok: false, reason: "repeat_wake takes times (2 to 1000) and within_minutes (1 to 10080)" };
    out.repeat_wake = { times: r.times, within_minutes: r.within_minutes };
  }
  const o = value.overhead_share;
  if (o !== undefined) {
    if (!isObj(o) || !onlyKeys(o, ["percent", "min_tokens"]) || !isInt(o.percent, 1, 100) || !isInt(o.min_tokens, 0, MAX_TOKENS)) return { ok: false, reason: "overhead_share takes percent (1 to 100) and min_tokens (0 or more)" };
    out.overhead_share = { percent: o.percent, min_tokens: o.min_tokens };
  }
  const i = value.idle_burn;
  if (i !== undefined) {
    if (!isObj(i) || !onlyKeys(i, ["tokens"]) || !isInt(i.tokens, 1, MAX_TOKENS)) return { ok: false, reason: "idle_burn takes tokens, a positive whole number" };
    out.idle_burn = { tokens: i.tokens };
  }
  const s = value.rate_spike;
  if (s !== undefined) {
    if (!isObj(s) || !onlyKeys(s, ["multiple", "min_tokens_per_hour"]) || !isNum(s.multiple, 1, 1000) || !isInt(s.min_tokens_per_hour, 0, MAX_TOKENS)) return { ok: false, reason: "rate_spike takes multiple (1 to 1000) and min_tokens_per_hour (0 or more)" };
    out.rate_spike = { multiple: s.multiple, min_tokens_per_hour: s.min_tokens_per_hour };
  }
  const m = value.muted;
  if (m !== undefined) {
    if (!Array.isArray(m) || !m.every((x) => (USAGE_RULES as readonly unknown[]).includes(x))) return { ok: false, reason: `muted must list rules from ${USAGE_RULES.join(", ")}` };
    out.muted = [...new Set(m as UsageRule[])];
  }
  return { ok: true, checks: out as unknown as UsageChecks };
}

/** The owner's setting. Never throws. */
export function readUsageChecks(dataDir: string): UsageChecksSetting {
  let text: string;
  try {
    text = readFileSync(join(dataDir, USAGE_CHECKS_FILE), "utf8");
  } catch (err) {
    if ((err as { code?: unknown }).code === "ENOENT") return { state: "unset", checks: null };
    return { state: "invalid", checks: null, reason: "unreadable" };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { state: "invalid", checks: null, reason: "not JSON" };
  }
  const c = checkUsageChecks(parsed);
  return c.ok ? { state: "set", checks: c.checks } : { state: "invalid", checks: null, reason: c.reason };
}

/** Set the owner's checks (`null`: back to unset, the file removed) and record it. Owner route only. Throws `RangeError` on a bad value. */
export function writeUsageChecks(store: Store, value: unknown, at: Date): UsageChecksSetting {
  const path = join(store.dataDir, USAGE_CHECKS_FILE);
  if (value === null) rmSync(path, { force: true });
  else {
    const c = checkUsageChecks(value);
    if (!c.ok) throw new RangeError(c.reason);
    writeFileAtomic(path, `${JSON.stringify(c.checks, null, 2)}\n`);
  }
  const setting = readUsageChecks(store.dataDir);
  // The record and the clearing are one transaction; a kill after the file write is healed by the next pass, which
  // clears the same alerts (`clearInactive`).
  store.transaction(() => {
    appendEvent(store, USAGE_CHECKS_SET_EVENT, { sessionId: null, taskId: null }, { checks: value }, at.toISOString());
    clearInactive(store, setting, at);
  });
  return setting;
}

/** A rule the owner turned off or muted keeps no open alert: the owner acted on it. Returns how many cleared. */
function clearInactive(store: Store, setting: UsageChecksSetting, at: Date): number {
  const active = activeRules(setting);
  let n = 0;
  for (const a of openAlerts(store)) if (!active.includes(a.rule as UsageRule) && clearAlert(store, a.id, "owner_muted", at)) n++;
  return n;
}

/** Whether `method path` is the owner's write of the checks or of an alert: refused to a kernel-started session. */
export function isUsageChecksWrite(method: string | undefined, path: string): boolean {
  if (method === "PUT" && path === "/budget/usage-checks") return true;
  return method === "POST" && (path === DISMISS_ALL_PATH || /^\/budget\/alerts\/[^/]+\/(dismiss|mute)$/.test(path));
}

/** The rules the setting runs: set and not muted. */
export function activeRules(setting: UsageChecksSetting): UsageRule[] {
  const c = setting.checks;
  if (c === null) return [];
  return USAGE_RULES.filter((r) => c[r] !== undefined && !(c.muted ?? []).includes(r));
}

// ---- Reading the week -------------------------------------------------------------------------------------------

/** The local day `n` days before `now`'s. */
function dayBefore(now: Date, n: number): string {
  return localDay(new Date(now.getFullYear(), now.getMonth(), now.getDate() - n));
}

/** The `p` quantile (0..1) of `values`, nearest rank; 0 for none. */
export function quantile(values: readonly number[], p: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil(p * sorted.length) - 1))] as number;
}

interface SessionUse {
  readonly id: number;
  readonly agent: string | null;
  readonly status: string;
  readonly reason: string;
  readonly cwd: string | null;
  readonly counted: number;
  /** `counted` less the lane builds the session records (D165). */
  readonly own: number;
  readonly cost: number | null;
  readonly last_at: string;
}

/**
 * Every session with counted use on the 7 local days to today, with its total and its own part: the total less the
 * lane builds it records (`lane_usage` rows naming its budget rows, D165).
 */
function weekSessions(store: Store, now: Date): SessionUse[] {
  return store
    .prepare<[string], { id: number; agent: string | null; status: string | null; start_reason: string | null; cwd: string | null; counted: number; own: number; cost: number | null; last_at: string }>(
      `SELECT s.id, s.agent, s.status, s.start_reason, s.cwd, SUM(b.counted_tokens) AS counted,
              SUM(CASE WHEN lu.budget_id IS NULL THEN b.counted_tokens ELSE 0 END) AS own, SUM(b.cost_usd) AS cost, MAX(b.recorded_at) AS last_at
         FROM budget b JOIN sessions s ON s.id = b.session_id
         LEFT JOIN (SELECT DISTINCT budget_id FROM lane_usage WHERE budget_id IS NOT NULL) lu ON lu.budget_id = b.id
        WHERE b.day >= ?
        GROUP BY s.id`,
    )
    .all(dayBefore(now, WEEK_DAYS - 1))
    .map((r) => ({ id: r.id, agent: r.agent, status: r.status ?? "", reason: readStartReason(r.start_reason, null).kind, cwd: r.cwd, counted: r.counted, own: r.own, cost: r.cost, last_at: r.last_at }));
}

/** The lane builds session `id` recorded since `day`: each lane's counted tokens, largest first. */
function laneBuildsOf(store: Store, id: number, day: string): { readonly lane: string; readonly tokens: number }[] {
  return store
    .prepare<[number, string], { lane: string; tokens: number }>(
      `SELECT lu.lane, SUM(lu.counted_tokens) AS tokens FROM lane_usage lu JOIN budget b ON b.id = lu.budget_id
        WHERE b.session_id = ? AND b.day >= ? GROUP BY lu.lane ORDER BY tokens DESC, lu.lane`,
    )
    .all(id, day);
}

/**
 * D165: when the owner's checks last went on (the first `usage_checks_set` with checks after the last one without):
 * a heavy session is judged only on use since then, so turning the checks on never alerts on the week before.
 * `undefined` when no write is recorded (a file the owner's route did not write): the whole week is read.
 */
export function checksOnSince(store: Store): string | undefined {
  let since: string | undefined;
  const rows = store
    .prepare<[string], { at: string; is_on: number }>("SELECT at, json_extract(payload_json, '$.checks') IS NOT NULL AS is_on FROM events WHERE kind = ? AND json_valid(payload_json) ORDER BY id")
    .all(USAGE_CHECKS_SET_EVENT);
  for (const r of rows) since = r.is_on === 1 ? (since ?? r.at) : undefined;
  return since;
}

/** The hourly counted tokens over the 7 days before `end` (ms), hours with use only. */
function hourlyTotals(store: Store, end: number): number[] {
  const rows = store
    .prepare<[string, string], { hour: string; counted: number }>(
      "SELECT substr(recorded_at, 1, 13) AS hour, SUM(counted_tokens) AS counted FROM budget WHERE recorded_at >= ? AND recorded_at < ? GROUP BY hour",
    )
    .all(new Date(end - WEEK_DAYS * 24 * HOUR_MS).toISOString(), new Date(end).toISOString());
  return rows.map((r) => r.counted).filter((n) => n > 0);
}

/** Two significant figures, rounded up: a proposal reads as a round number, never below what it was computed from. */
export function roundUp2(n: number): number {
  if (!(n > 0)) return 0;
  const mag = 10 ** Math.max(0, Math.floor(Math.log10(n)) - 1);
  return Math.ceil(n / mag) * mag;
}

/** One proposed rule, and what it was computed from (the owner's words). */
export interface ProposedRule {
  readonly rule: UsageRule;
  readonly basis: string;
}

/** Wright's draft: values computed from the owner's own week, never saved by the kernel. */
export interface UsageChecksProposal {
  readonly checks: UsageChecks;
  readonly basis: readonly ProposedRule[];
  readonly sessions_read: number;
}

/**
 * Wright's proposal (D161), from the 7 local days to today: a check every 5 minutes; a heavy session at 3 × its
 * reason's p90 or over the week's 99th-percentile session; a repeat wake at 3 wakes in 30 minutes; overhead at half the
 * day once a day has a tenth of the week's median day; idle burn at twice the week's 90th-percentile Manager check; a
 * spike at 3 × the median hour once over the week's 90th-percentile hour. A rule with nothing to compute from is left
 * out. Only ever a draft: the owner edits and saves it, or not.
 */
export function proposeUsageChecks(store: Store, now: Date): UsageChecksProposal {
  const sessions = weekSessions(store, now);
  const basis: ProposedRule[] = [];
  const checks: Record<string, unknown> = { every_minutes: 5 };
  const totals = sessions.map((s) => s.counted);
  if (totals.length > 0) {
    const p99 = quantile(totals, 0.99);
    checks.heavy_session = { p90_multiple: 3, max_tokens: roundUp2(p99) };
    basis.push({ rule: "heavy_session", basis: `${sessions.length} sessions this week; the 99th percentile used ${p99.toLocaleString("en-US")} tokens` });
  }
  checks.repeat_wake = { times: 3, within_minutes: 30 };
  basis.push({ rule: "repeat_wake", basis: "a starting value, not sized from your week" });
  const days = store
    .prepare<[string], number>("SELECT SUM(counted_tokens) FROM budget WHERE day >= ? GROUP BY day")
    .pluck()
    .all(dayBefore(now, WEEK_DAYS - 1));
  if (days.length > 0) {
    const median = quantile(days, 0.5);
    checks.overhead_share = { percent: 50, min_tokens: roundUp2(median / 10) };
    basis.push({ rule: "overhead_share", basis: `the week's median day counted ${median.toLocaleString("en-US")} tokens` });
  }
  const checksTokens = sessions.filter((s) => s.reason === "manager_check").map((s) => s.counted);
  if (checksTokens.length > 0) {
    const p90 = quantile(checksTokens, 0.9);
    checks.idle_burn = { tokens: roundUp2(p90 * 2) };
    basis.push({ rule: "idle_burn", basis: `${checksTokens.length} Manager checks this week; the 90th percentile used ${p90.toLocaleString("en-US")} tokens` });
  }
  const hours = hourlyTotals(store, now.getTime());
  if (hours.length > 0) {
    const p90 = quantile(hours, 0.9);
    checks.rate_spike = { multiple: 3, min_tokens_per_hour: roundUp2(p90) };
    basis.push({ rule: "rate_spike", basis: `${hours.length} hours with use this week; the 90th-percentile hour counted ${p90.toLocaleString("en-US")} tokens` });
  }
  return { checks: checks as unknown as UsageChecks, basis, sessions_read: sessions.length };
}

// ---- The checks ------------------------------------------------------------------------------------------------

/** What an alert rests on: shown on its row, never interpreted. */
export interface AlertEvidence {
  readonly sessions: readonly number[];
  readonly tokens: number;
  readonly cost_usd: number | null;
  readonly wake_key?: string;
  readonly lane_run?: number;
  readonly run_id?: string;
  readonly checkout?: string;
  readonly reason?: string;
  readonly threshold: string;
  readonly detail: string;
}

export interface Finding {
  readonly rule: UsageRule;
  readonly key: string;
  readonly title: string;
  readonly evidence: AlertEvidence;
}

const fmt = (n: number): string => Math.round(n).toLocaleString("en-US");

function heavySessions(store: Store, c: NonNullable<UsageChecks["heavy_session"]>, now: Date): Finding[] {
  // A heavy session is a fact the owner sees once and clears; one the owner already cleared is not opened again
  // (`runUsageChecks`). D165: judged only with use since the checks went on; the week before is only the baseline.
  const week = weekSessions(store, now);
  const since = checksOnSince(store);
  // D165: the baseline is each reason's own use (a coordinator's lane builds are not its own), and a session whose
  // reason was never recorded (before D160) has no peers: only `max_tokens` judges it.
  const byReason = new Map<string, number[]>();
  for (const s of week) if (s.reason !== UNKNOWN_START_REASON) byReason.set(s.reason, [...(byReason.get(s.reason) ?? []), s.own]);
  const out: Finding[] = [];
  for (const s of week) {
    if (since !== undefined && s.last_at < since) continue;
    const peers = byReason.get(s.reason) ?? [];
    const p90 = peers.length >= MIN_SESSIONS_FOR_P90 ? quantile(peers, 0.9) : undefined;
    const overP90 = c.p90_multiple !== undefined && p90 !== undefined && p90 > 0 && s.own > p90 * c.p90_multiple;
    const overMax = c.max_tokens !== undefined && s.counted > c.max_tokens;
    if (!overP90 && !overMax) continue;
    const reason = s.reason === UNKNOWN_START_REASON ? "" : s.reason.replace(/_/g, " ");
    const threshold = overMax ? `over ${fmt(c.max_tokens as number)} tokens` : `its own use over ${c.p90_multiple} × the ${reason} p90 (${fmt(p90 as number)})`;
    const lanes = s.own < s.counted ? laneBuildsOf(store, s.id, dayBefore(now, WEEK_DAYS - 1)) : [];
    const who = `${s.agent ?? "a session"}${reason === "" ? "" : ` (${reason})`}`;
    const detail =
      lanes.length === 0
        ? who
        : `${who}: ${fmt(s.own)} of its own, ${fmt(s.counted - s.own)} from the Loomwright build of ${lanes.length === 1 ? "lane" : "lanes"} ${lanes.map((l) => l.lane).join(", ")}, which it records`;
    out.push({
      rule: "heavy_session",
      key: `heavy_session:${s.id}`,
      title: `Session ${s.id} used ${fmt(s.counted)} tokens`,
      evidence: { sessions: [s.id], tokens: s.counted, cost_usd: s.cost, reason: s.reason, threshold, detail },
    });
  }
  return out;
}

interface OpenLaneRun {
  readonly id: number;
  readonly checkout: string;
  readonly parent_run_id: string;
  readonly agent: string;
}

const openLaneRunsOf = (store: Store): OpenLaneRun[] => store.prepare<[], OpenLaneRun>("SELECT id, checkout, parent_run_id, agent FROM lane_runs WHERE settled_at IS NULL ORDER BY id").all();

/** Counted tokens (and ≈$) of the sessions in `ids` recorded since `since`. */
function tokensOf(store: Store, ids: readonly number[], since?: string): { tokens: number; cost: number | null } {
  if (ids.length === 0) return { tokens: 0, cost: null };
  const marks = ids.map(() => "?").join(", ");
  const r = store
    .prepare<unknown[], { tokens: number | null; cost: number | null }>(`SELECT SUM(counted_tokens) AS tokens, SUM(cost_usd) AS cost FROM budget WHERE session_id IN (${marks})${since === undefined ? "" : " AND recorded_at >= ?"}`)
    .get(...ids, ...(since === undefined ? [] : [since]));
  return { tokens: r?.tokens ?? 0, cost: r?.cost ?? null };
}

/** The sessions each wake of `queueIds` started (`work_steps` of the launch). */
function sessionsOfQueues(store: Store, queueIds: readonly number[]): number[] {
  const step = store.prepare<[string], string>("SELECT result_json FROM work_steps WHERE key = ? AND status = 'done'").pluck();
  const out: number[] = [];
  for (const q of queueIds) {
    const raw = step.get(`event:${q}:automate-run`);
    if (raw === undefined) continue;
    try {
      const id = (JSON.parse(raw) as { session_id?: unknown }).session_id;
      if (typeof id === "number") out.push(id);
    } catch {
      // A damaged step names no session.
    }
  }
  return out;
}

function repeatWakes(store: Store, c: NonNullable<UsageChecks["repeat_wake"]>, now: Date): Finding[] {
  const since = new Date(now.getTime() - c.within_minutes * 60_000).toISOString();
  const out: Finding[] = [];
  for (const run of openLaneRunsOf(store)) {
    for (const key of wakeKeysSince(store, run.id, since)) {
      const rep = wakeRepeat(store, run.id, key, since);
      if (rep === undefined || rep.wakes.length < c.times) continue;
      const coordinators = sessionsOfQueues(store, rep.wakes.map((w) => w.queue_id));
      // The Manager's stop judge of each woken coordinator (`lw-manager-stop:<session>`), D160's `of_session`.
      const judges = coordinators.length === 0 ? [] : store.prepare<[], number>(`SELECT id FROM sessions WHERE start_reason = 'manager_check' AND json_extract(start_detail_json, '$.of_session') IN (${coordinators.join(", ")})`).pluck().all();
      const sessions = [...coordinators, ...judges].sort((a, b) => a - b);
      const use = tokensOf(store, sessions);
      const owners = [...new Set(rep.wakes.map((w) => w.owner))];
      out.push({
        rule: "repeat_wake",
        key: `repeat_wake:${run.id}:${key}`,
        title: `"${key}" woke the coordinator ${rep.wakes.length} times with nothing changing`,
        evidence: {
          sessions,
          tokens: use.tokens,
          cost_usd: use.cost,
          wake_key: key,
          lane_run: run.id,
          run_id: run.parent_run_id,
          checkout: run.checkout,
          threshold: `${c.times} wakes within ${c.within_minutes} min`,
          detail: `${rep.wakes.length} wakes since ${rep.wakes.at(-1)?.at ?? since} (${owners.join(", ")}), ${coordinators.length} coordinator sessions and ${judges.length} Manager checks`,
        },
      });
    }
  }
  return out;
}

function overheadShare(store: Store, c: NonNullable<UsageChecks["overhead_share"]>, now: Date): Finding[] {
  const day = localDay(now);
  const rows = store
    .prepare<[string], { reason: string | null; tokens: number; cost: number | null }>(
      "SELECT s.start_reason AS reason, SUM(b.counted_tokens) AS tokens, SUM(b.cost_usd) AS cost FROM budget b LEFT JOIN sessions s ON s.id = b.session_id WHERE b.day = ? GROUP BY s.start_reason",
    )
    .all(day);
  const total = rows.reduce((n, r) => n + r.tokens, 0);
  const over = rows.filter((r) => (OVERHEAD_START_REASONS as readonly string[]).includes(r.reason ?? ""));
  const overhead = over.reduce((n, r) => n + r.tokens, 0);
  if (total < c.min_tokens || total === 0 || (overhead / total) * 100 < c.percent) return [];
  const share = Math.round((overhead / total) * 100);
  const cost = over.some((r) => r.cost !== null) ? over.reduce((n, r) => n + (r.cost ?? 0), 0) : null;
  return [
    {
      rule: "overhead_share",
      key: `overhead_share:${day}`,
      title: `Overhead is ${share}% of today's tokens`,
      evidence: { sessions: [], tokens: overhead, cost_usd: cost, threshold: `${c.percent}% once the day has ${fmt(c.min_tokens)} tokens`, detail: `${fmt(overhead)} of ${fmt(total)} tokens on ${day} were coordinator wakes, Manager checks and messages` },
    },
  ];
}

/** The run's lane states, newest first, as recorded (`lane_states_seen`). */
function laneStatesOf(store: Store, laneRun: number): { id: number; at: string; lanes: Record<string, unknown> }[] {
  return store
    .prepare<[string, number], { id: number; at: string; payload_json: string }>("SELECT id, at, payload_json FROM events WHERE kind = ? AND json_valid(payload_json) AND json_extract(payload_json, '$.lane_run') = ? ORDER BY id DESC LIMIT 500")
    .all(LANE_STATES_EVENT, laneRun)
    .map((r) => {
      const p = JSON.parse(r.payload_json) as { lanes?: unknown };
      return { id: r.id, at: r.at, lanes: isObj(p.lanes) ? p.lanes : {} };
    });
}

const building = (lanes: Record<string, unknown>): boolean => Object.values(lanes).some((s) => typeof s === "string" && BUILDING.includes(s));

function idleBurn(store: Store, c: NonNullable<UsageChecks["idle_burn"]>): Finding[] {
  const out: Finding[] = [];
  for (const run of openLaneRunsOf(store)) {
    const states = laneStatesOf(store, run.id);
    const newest = states[0];
    if (newest === undefined || building(newest.lanes)) continue;
    // The idle stretch starts at the oldest record after the last one that had a lane building.
    let idleSince = newest.at;
    for (const s of states) {
      if (building(s.lanes)) break;
      idleSince = s.at;
    }
    // The run's own sessions only: those in its checkout, and the Manager checks of those (their cwd is the Manager's
    // memory). An agent can coordinate two runs at once, so its name alone would count the other run's work.
    const ids = store
      .prepare<[string, string, string], number>(
        `SELECT DISTINCT b.session_id FROM budget b JOIN sessions s ON s.id = b.session_id
          WHERE b.recorded_at >= ?
            AND (s.cwd = ? OR (s.start_reason = 'manager_check' AND json_valid(s.start_detail_json)
                 AND json_extract(s.start_detail_json, '$.of_session') IN (SELECT id FROM sessions WHERE cwd = ?)))`,
      )
      .pluck()
      .all(idleSince, run.checkout, run.checkout);
    const use = tokensOf(store, ids, idleSince);
    if (use.tokens < c.tokens) continue;
    out.push({
      rule: "idle_burn",
      key: `idle_burn:${run.id}:${idleSince}`,
      title: `${fmt(use.tokens)} tokens spent while run ${run.parent_run_id} has no lane building`,
      evidence: { sessions: ids, tokens: use.tokens, cost_usd: use.cost, lane_run: run.id, run_id: run.parent_run_id, checkout: run.checkout, threshold: `${fmt(c.tokens)} tokens with no lane building`, detail: `no lane created or running since ${idleSince}; ${run.agent}'s sessions spent ${fmt(use.tokens)} tokens since` },
    });
  }
  return out;
}

function rateSpike(store: Store, c: NonNullable<UsageChecks["rate_spike"]>, now: Date): Finding[] {
  const start = now.getTime() - HOUR_MS;
  const last = store
    .prepare<[string], { tokens: number | null; cost: number | null }>("SELECT SUM(counted_tokens) AS tokens, SUM(cost_usd) AS cost FROM budget WHERE recorded_at >= ?")
    .get(new Date(start).toISOString());
  const tokens = last?.tokens ?? 0;
  const hours = hourlyTotals(store, start);
  if (hours.length === 0) return [];
  const median = quantile(hours, 0.5);
  if (tokens < c.min_tokens_per_hour || tokens < median * c.multiple) return [];
  const ids = store.prepare<[string], number>("SELECT DISTINCT session_id FROM budget WHERE recorded_at >= ? AND session_id IS NOT NULL").pluck().all(new Date(start).toISOString());
  return [
    {
      rule: "rate_spike",
      key: "rate_spike",
      title: `${fmt(tokens)} tokens in the last hour, ${(tokens / Math.max(1, median)).toFixed(1)} × a normal hour`,
      evidence: { sessions: ids, tokens, cost_usd: last?.cost ?? null, threshold: `${c.multiple} × the median hour (${fmt(median)}) and ${fmt(c.min_tokens_per_hour)} tokens`, detail: `${ids.length} sessions recorded use in the last hour` },
    },
  ];
}

/** Every finding of the owner's active rules, now. Reads only. */
export function findUsage(store: Store, setting: UsageChecksSetting, now: Date): Finding[] {
  const c = setting.checks;
  if (c === null) return [];
  const out: Finding[] = [];
  for (const rule of activeRules(setting)) {
    if (rule === "heavy_session" && c.heavy_session !== undefined) out.push(...heavySessions(store, c.heavy_session, now));
    if (rule === "repeat_wake" && c.repeat_wake !== undefined) out.push(...repeatWakes(store, c.repeat_wake, now));
    if (rule === "overhead_share" && c.overhead_share !== undefined) out.push(...overheadShare(store, c.overhead_share, now));
    if (rule === "idle_burn" && c.idle_burn !== undefined) out.push(...idleBurn(store, c.idle_burn));
    if (rule === "rate_spike" && c.rate_spike !== undefined) out.push(...rateSpike(store, c.rate_spike, now));
  }
  return out;
}

// ---- The alerts ------------------------------------------------------------------------------------------------

export interface UsageAlertRow {
  readonly id: number;
  readonly rule: string;
  readonly key: string;
  readonly title: string;
  readonly evidence_json: string;
  readonly status: "open" | "cleared";
  readonly opened_at: string;
  readonly updated_at: string;
  readonly cleared_at: string | null;
  readonly cleared_by: string | null;
  readonly released_at: string | null;
}

export const openAlerts = (store: Store): UsageAlertRow[] => store.prepare<[], UsageAlertRow>("SELECT * FROM usage_alerts WHERE status = 'open' ORDER BY id DESC").all();

export function clearAlert(store: Store, id: number, by: "owner_dismissed" | "owner_muted" | "cause_stopped", at: Date): boolean {
  const changed = store.prepare("UPDATE usage_alerts SET status = 'cleared', cleared_at = ?, cleared_by = ?, updated_at = ? WHERE id = ? AND status = 'open'").run(at.toISOString(), by, at.toISOString(), id).changes;
  if (changed > 0) appendEvent(store, USAGE_ALERT_CLEARED_EVENT, { sessionId: null, taskId: null }, { alert: id, by }, at.toISOString());
  return changed > 0;
}

/** D165: the owner dismissed every open alert at once (each as its own Dismiss). Returns how many cleared. */
export function dismissAll(store: Store, at: Date): number {
  let n = 0;
  store.transaction(() => {
    for (const a of openAlerts(store)) if (clearAlert(store, a.id, "owner_dismissed", at)) n++;
  });
  return n;
}

/**
 * One pass: open an alert (and one notification) for each new finding, refresh an open one's evidence, and clear a
 * live rule's open alert whose finding is gone (its cause stopped). A rule the owner turned off or muted keeps nothing
 * open (`writeUsageChecks` clears it). Never stops, kills or pauses anything.
 */
export function runUsageChecks(store: Store, now: Date): { readonly opened: number; readonly cleared: number } {
  const setting = readUsageChecks(store.dataDir);
  const findings = findUsage(store, setting, now);
  const at = now.toISOString();
  let opened = 0;
  let cleared = 0;
  store.transaction(() => {
    // A setting written without its clearing (killed between the two) is settled here.
    if (setting.state !== "invalid") cleared += clearInactive(store, setting, now);
    const open = new Map(openAlerts(store).map((a) => [a.key, a]));
    const found = new Set<string>(findings.map((f) => f.key));
    // The owner's Dismiss or Mute holds for its key: a fact rule's key never reopens; a live rule's key reopens only
    // after a pass found its cause gone (`released_at`), so a dismissed alert does not come back while nothing changed.
    const held = new Set<string>();
    for (const c of store.prepare<[], UsageAlertRow>("SELECT * FROM usage_alerts WHERE status = 'cleared' AND cleared_by IN ('owner_dismissed', 'owner_muted') AND released_at IS NULL").all()) {
      if ((LIVE_RULES as readonly string[]).includes(c.rule) && !found.has(c.key)) store.prepare("UPDATE usage_alerts SET released_at = ? WHERE id = ?").run(at, c.id);
      else held.add(c.key);
    }
    for (const f of findings) {
      if (held.has(f.key) && !open.has(f.key)) continue;
      const evidence = JSON.stringify(f.evidence);
      const was = open.get(f.key);
      if (was !== undefined) {
        if (was.evidence_json !== evidence || was.title !== f.title) store.prepare("UPDATE usage_alerts SET title = ?, evidence_json = ?, updated_at = ? WHERE id = ?").run(f.title, evidence, at, was.id);
        continue;
      }
      const id = Number(store.prepare("INSERT INTO usage_alerts (rule, key, title, evidence_json, status, opened_at, updated_at) VALUES (?, ?, ?, ?, 'open', ?, ?)").run(f.rule, f.key, f.title, evidence, at, at).lastInsertRowid);
      appendEvent(store, USAGE_ALERT_OPENED_EVENT, { sessionId: f.evidence.sessions.at(-1) ?? null, taskId: null }, { alert: id, rule: f.rule, key: f.key }, at);
      const cost = f.evidence.cost_usd === null ? "" : ` (≈$${f.evidence.cost_usd.toFixed(2)} at API rates)`;
      recordNotification(store, { source: USAGE_ALERT_SOURCE, title: `Unusual use: ${f.title}`.slice(0, 200), body: `${fmt(f.evidence.tokens)} tokens${cost}. ${f.evidence.detail}. Rule: ${f.evidence.threshold}. Nothing was stopped; see Budget & audit › Unusual use.`.slice(0, 4000) }, now);
      opened++;
    }
    for (const a of open.values()) {
      if (found.has(a.key) || !(LIVE_RULES as readonly string[]).includes(a.rule)) continue;
      if (clearAlert(store, a.id, "cause_stopped", now)) cleared++;
    }
  });
  return { opened, cleared };
}

const lastPass = new WeakMap<Store, number>();

/** The due-work entry: one pass at most every `every_minutes` of the owner's setting; none when no check is set. */
export function usageChecksDue(store: Store, now: Date): void {
  const setting = readUsageChecks(store.dataDir);
  if (setting.checks === null) return;
  const last = lastPass.get(store);
  if (last !== undefined && now.getTime() - last < setting.checks.every_minutes * 60_000) return;
  lastPass.set(store, now.getTime());
  runUsageChecks(store, now);
}

/** The least time between two meter-driven passes, so a chatty session's results don't each read the week. */
export const METER_PASS_MS = 30_000;
const lastMeterPass = new WeakMap<Store, number>();

/** The live pass: after the meter records a running session's usage. Never throws (a metered result must never fail on it). */
export function usageChecksOnMeter(store: Store, now: Date): void {
  try {
    const last = lastMeterPass.get(store);
    if (last !== undefined && now.getTime() - last < METER_PASS_MS) return;
    if (readUsageChecks(store.dataDir).checks === null) return;
    lastMeterPass.set(store, now.getTime());
    runUsageChecks(store, now);
  } catch {
    // The next pass reads again.
  }
}

/** Whether an alert's evidence names a session that is running now (`burning`). */
export function isBurning(store: Store, evidenceJson: string): boolean {
  let ids: unknown;
  try {
    ids = (JSON.parse(evidenceJson) as { sessions?: unknown }).sessions;
  } catch {
    return false;
  }
  if (!Array.isArray(ids)) return false;
  const nums = ids.filter((x): x is number => typeof x === "number" && Number.isInteger(x));
  if (nums.length === 0) return false;
  return (store.prepare(`SELECT COUNT(*) FROM sessions WHERE id IN (${nums.join(", ")}) AND status IN ('starting', 'running')`).pluck().get() as number) > 0;
}
