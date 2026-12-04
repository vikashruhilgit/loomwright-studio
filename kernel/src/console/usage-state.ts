// The usage state (hk-1): for each crew member and playbook, whether it is in
// use, idle, unused, stale, off or archived, with when it was last used. The
// window ("recent") is the owner's setting (invariant 1):
//
//   <dataDir>/config/usage.json   {"days": N}: the window, absent = the kernel's
//                                 proposed default (`DEFAULT_USAGE_WINDOW_DAYS`),
//                                 shown as `set_by: "default"`
//
// The state is display only. Nothing in the kernel archives, turns off, skips
// or schedules anything because of it: it changes what the owner sees, never
// what runs. That is why a shown default is acceptable here, where a policy
// default would not be. Whether to keep it is an open owner decision (PR #367).
//
// A leaf: it imports only `node:*`, so the agents and playbooks features (and
// the `studio` CLI, which loads them) may import it without pulling in the
// console's parts.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Store } from "../store/store.js";

/** The usage states, in the order the app lists them. */
export const USAGE_STATES = Object.freeze(["in_use", "idle", "unused", "stale", "off", "archived"] as const);
export type UsageState = (typeof USAGE_STATES)[number];

/** The window setting, under the data dir. Absent: the proposed default. */
export const USAGE_WINDOW_FILE = join("config", "usage.json");

/** The window the kernel shows until the owner sets one: a proposal, labelled `set_by: "default"` wherever it is shown. */
export const DEFAULT_USAGE_WINDOW_DAYS = 14;

/** The largest accepted window (ten years): a validity bound for the date math, not a default. */
export const MAX_USAGE_WINDOW_DAYS = 3_650;

const DAY_MS = 86_400_000;

/** The window in force: the owner's, or the proposed default when the owner has set none (or the file does not read). */
export interface UsageWindow {
  readonly days: number;
  readonly set_by: "owner" | "default";
  /** Why the file was not used, when it exists but does not read as a setting; absent otherwise. */
  readonly file_error?: string;
}

/** One crew member's or playbook's usage: its state and the last time it was used (null: never). */
export interface Usage {
  readonly state: UsageState;
  readonly last_used_at: string | null;
}

/** Whether `value` is a whole number of days from 1 to `MAX_USAGE_WINDOW_DAYS`. */
export function isWindowDays(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 1 && value <= MAX_USAGE_WINDOW_DAYS;
}

/** A parsed `{days}` body, or why it is refused. Exactly the one key. */
export function parseUsageWindow(body: unknown): { readonly ok: true; readonly days: number } | { readonly ok: false; readonly message: string } {
  if (typeof body !== "object" || body === null || Array.isArray(body)) return { ok: false, message: "the body must be a JSON object {days}" };
  const extra = Object.keys(body).filter((k) => k !== "days");
  if (extra.length > 0) return { ok: false, message: `unknown field ${JSON.stringify(extra[0]?.slice(0, 64))}: the body is exactly {days}` };
  const { days } = body as { days?: unknown };
  if (!isWindowDays(days)) return { ok: false, message: `days must be a whole number of days from 1 to ${MAX_USAGE_WINDOW_DAYS}` };
  return { ok: true, days };
}

/** The window in force for `dataDir`: the file's `{days}` when it reads, else the proposed default (with why, when the file exists but is refused). */
export function readUsageWindow(dataDir: string): UsageWindow {
  let text: string;
  try {
    text = readFileSync(join(dataDir, USAGE_WINDOW_FILE), "utf8");
  } catch (err) {
    const code = (err as { code?: unknown }).code;
    if (code === "ENOENT") return { days: DEFAULT_USAGE_WINDOW_DAYS, set_by: "default" };
    return { days: DEFAULT_USAGE_WINDOW_DAYS, set_by: "default", file_error: `unreadable (${String(code ?? "error")})` };
  }
  let json: unknown;
  try {
    json = JSON.parse(text) as unknown;
  } catch {
    return { days: DEFAULT_USAGE_WINDOW_DAYS, set_by: "default", file_error: "not JSON" };
  }
  const parsed = parseUsageWindow(json);
  return parsed.ok ? { days: parsed.days, set_by: "owner" } : { days: DEFAULT_USAGE_WINDOW_DAYS, set_by: "default", file_error: parsed.message };
}

/**
 * The state of one crew member or playbook, in this order: `archived`; `unused`
 * (never used); then by whether it is on and whether its last use is within
 * `window.days` of `now`: `in_use` (on, recent), `idle` (on, not recent),
 * `off` (off, recent), `stale` (off, not recent). A last use that does not
 * parse counts as not recent.
 */
export function usageOf(subject: { readonly on: boolean; readonly archived: boolean; readonly lastUsedAt: string | null }, window: Pick<UsageWindow, "days">, now: Date): Usage {
  const last = subject.lastUsedAt;
  if (subject.archived) return { state: "archived", last_used_at: last };
  if (last === null) return { state: "unused", last_used_at: null };
  const ms = Date.parse(last);
  const recent = Number.isFinite(ms) && now.getTime() - ms <= window.days * DAY_MS;
  if (subject.on) return { state: recent ? "in_use" : "idle", last_used_at: last };
  return { state: recent ? "off" : "stale", last_used_at: last };
}

/** When agent `id` was last used: its newest session's start (or creation, for one that never started); null when it has none. */
export function agentLastUsedAt(store: Store, id: string): string | null {
  return store.prepare<[string], string | null>("SELECT MAX(COALESCE(started_at, created_at)) FROM sessions WHERE agent = ?").pluck().get(id) ?? null;
}

/**
 * When playbook `id` was last used: its newest run (any kind: fire, run now or
 * dry run) that started a session or ended `done`; null when it has none. A
 * skipped fire, or one refused before any session (such as `agent_off`), is
 * not a use.
 */
export function playbookLastUsedAt(store: Store, id: number): string | null {
  return (
    store
      .prepare<[number], string | null>("SELECT MAX(started_at) FROM playbook_runs WHERE playbook = ? AND (session_id IS NOT NULL OR status = 'done')")
      .pluck()
      .get(id) ?? null
  );
}

/** The words a state reads as on a terminal and in the app. */
export const USAGE_STATE_WORDS: Readonly<Record<UsageState, string>> = Object.freeze({ in_use: "in use", idle: "idle", unused: "unused", stale: "stale", off: "off", archived: "archived" });

/**
 * A usage for a terminal: the state's words, then its last use (`never used`
 * when none). Only a known state and an ISO instant are printed as they are
 * (`?` otherwise), so no stored text reaches the terminal.
 */
export function usageText(usage: unknown): string {
  if (typeof usage !== "object" || usage === null) return "usage -";
  const u = usage as { state?: unknown; last_used_at?: unknown };
  const state = (USAGE_STATES as readonly unknown[]).includes(u.state) ? USAGE_STATE_WORDS[u.state as UsageState] : "?";
  if (u.last_used_at === null || u.last_used_at === undefined) return `${state}, never used`;
  const at = typeof u.last_used_at === "string" && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,6})?Z$/.test(u.last_used_at) ? u.last_used_at : "?";
  return `${state}, last used ${at}`;
}
