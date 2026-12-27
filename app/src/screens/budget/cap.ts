// The subscription cap card's logic (phase 7 item 17): how a window reads once its reset has passed,
// the account's display name, and the note under the windows. Plain TypeScript, like `./model.ts`.
//
// Stale. The kernel's cap rules (`kernel/src/budget/cap.ts` header, `activeParks` in
// `kernel/src/budget/internal.ts`) park work only on a `rejected` window whose `resets_at` is null or still
// ahead. A window whose reset has passed is over: its stored status is what was last read, not what holds
// now, and admission does not wait on it. The card shows such a window as stale, with that last-read status
// word in a neutral tone and the time the kernel last recorded it (`updated_at`), never "resets {past time}".
// An older kernel sends no `updated_at`, and the caption then says the time is unknown.
import type { BudgetCapState, BudgetUsageCapState } from "../../api/contract";
import { capStatusView, resetLabel, safe, utilizationPercent, windowLabel } from "./model";

export { windowLabel };
import type { CapStatusView } from "./model";
import { WORDS } from "../../platform/words";

/** One account's cap entry as `GET /budget/usage` answers it. */
export type UsageCapEntry = BudgetUsageCapState[number];
/** One of its windows, with the optional `updated_at`. */
export type UsageCapWindow = UsageCapEntry["limits"][number];

/** True when the window's reset is known and has passed (equality counts): the window is over. */
export function isStale(window: Pick<UsageCapWindow, "resets_at">, now: Date): boolean {
  if (window.resets_at === null) return false;
  const resetMs = Date.parse(window.resets_at);
  const nowMs = now.getTime();
  return Number.isFinite(resetMs) && resetMs <= nowMs;
}

/**
 * The line under a live window's meter: "41% used · resets today 17:00". No utilization reads "no figure in the last reading"
 * (and the window draws no meter); no reset time reads "no reset time"; a reset the kernel could only recheck reads
 * "reset unknown · rechecked <time>".
 */
export function capCaption(window: Pick<UsageCapWindow, "utilization" | "resets_at" | "reset_source">, now: Date): string {
  const percent = utilizationPercent(window.utilization);
  // D143: a window's figure comes from the event's own `utilization` or its `unifiedWindows`; none means the kernel's
  // last reading of this window carried no figure (or no session has run on the account yet).
  // 2026-12-21 (owner): what is left beside what is used, and how long until the reset, not only its clock time.
  const used = percent === null ? "no figure in the last reading" : `${percent}% used · ${Math.max(0, 100 - percent)}% left`;
  let reset: string;
  if (window.reset_source === "recheck") reset = window.resets_at === null ? "reset unknown" : `reset unknown · rechecked ${resetLabel(window.resets_at, now)}`;
  else if (window.resets_at === null) reset = "no reset time";
  else {
    const left = Date.parse(window.resets_at) - now.getTime();
    reset = `resets ${resetLabel(window.resets_at, now)}${Number.isFinite(left) && left > 0 ? `, in ${spanText(left)}` : ""}`;
  }
  return `${used} · ${reset}`;
}

/** A span in whole minutes: `12m`, `5h 12m`, `2d 3h`. */
export function spanText(ms: number): string {
  const minutes = Math.max(0, Math.floor(ms / 60_000));
  const days = Math.floor(minutes / 1440);
  const hours = Math.floor((minutes % 1440) / 60);
  const mins = minutes % 60;
  if (days > 0) return hours > 0 ? `${days}d ${hours}h` : `${days}d`;
  if (hours > 0) return `${hours}h ${String(mins).padStart(2, "0")}m`;
  return `${mins}m`;
}

/** How old a reading is, once it is an hour or more: `1d 17h ago`; `null` under an hour (it reads as current). */
export function readingAge(readIso: string, now: Date): string | null {
  const age = now.getTime() - Date.parse(readIso);
  return Number.isFinite(age) && age >= 3_600_000 ? `${spanText(age)} ago` : null;
}

/** The line under a stale window: "last read Fri 30 Oct 00:30 · window ended Fri 30 Oct 00:30", or "last read time unknown · …" without `updated_at`. */
export function staleCaption(window: Pick<UsageCapWindow, "resets_at" | "updated_at">, now: Date): string {
  const read = window.updated_at !== undefined && Number.isFinite(Date.parse(window.updated_at)) ? `last read ${resetLabel(window.updated_at, now)}` : "last read time unknown";
  return window.resets_at === null ? read : `${read} · window ended ${resetLabel(window.resets_at, now)}`;
}

/** What the card draws for one window. */
export interface CapWindowView {
  readonly stale: boolean;
  /** The status word and its tone: neutral for a stale window, whatever its last-read status was. */
  readonly status: CapStatusView;
  /** The utilization meter's percent; `null` draws no meter (none reported, or the window is stale so the figure is old). */
  readonly percent: number | null;
  readonly caption: string;
}

export function capWindowView(window: UsageCapWindow, now: Date): CapWindowView {
  const status = capStatusView(window.status);
  if (isStale(window, now)) return { stale: true, status: { label: status.label, tone: "neutral" }, percent: null, caption: staleCaption(window, now) };
  return { stale: false, status, percent: utilizationPercent(window.utilization), caption: capCaption(window, now) };
}

/** A provider's display name when the status resource labels it with nothing better (item 18's Settings rule; D143 adds the CLI login). */
const PROVIDER_NAMES: Readonly<Record<string, string>> = {
  "cli-login": `This ${WORDS.computer}'s Claude login`,
  "subscription-token": "Subscription token",
  "api-key": "Anthropic API key",
};

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;

/** D143: how long a window runs, known only from its id: the 5-hour window, and every weekly window. */
function windowLength(type: string): { readonly ms: number; readonly unit: "hour" | "day"; readonly count: number } | undefined {
  if (type === "five_hour") return { ms: 5 * HOUR_MS, unit: "hour", count: 5 };
  if (type === "seven_day" || type.startsWith("seven_day_")) return { ms: 7 * DAY_MS, unit: "day", count: 7 };
  return undefined;
}

/**
 * D143: where now falls in a live window: "day 4 of 7", "hour 2 of 5". Arithmetic on a reset the kernel read and a
 * length known from the window's id, never an estimate of use. Null when the reset is unknown, past or only a recheck
 * time, or the length isn't known.
 */
export function paceText(window: PacedWindow, now: Date): string | null {
  const at = windowElapsed(window, now);
  if (at === null) return null;
  const step = at.length.unit === "hour" ? HOUR_MS : DAY_MS;
  return `${at.length.unit} ${Math.min(at.length.count, Math.floor(at.ms / step) + 1)} of ${at.length.count}`;
}

type PacedWindow = { readonly rate_limit_type: string; readonly resets_at: string | null; readonly reset_source?: string | null };

function windowElapsed(window: PacedWindow, now: Date): { readonly ms: number; readonly length: NonNullable<ReturnType<typeof windowLength>> } | null {
  const length = windowLength(window.rate_limit_type);
  // A recheck time is when the kernel looks again, not the window's reset, so no pace is drawn from it.
  if (length === undefined || window.resets_at === null || window.reset_source === "recheck") return null;
  const reset = Date.parse(window.resets_at);
  if (!Number.isFinite(reset) || reset <= now.getTime()) return null;
  const ms = now.getTime() - (reset - length.ms);
  return ms < 0 ? null : { ms, length };
}

/**
 * The words under the one bar: "60% of the week gone: use is ahead of an even pace." Within pace says so too.
 * Arithmetic on the reading and the clock; how fast to spend is the owner's, so it names no target.
 */
export function paceLine(type: string, percent: number, gone: number): string {
  const span = type === "five_hour" ? "the 5 hours" : "the week";
  return `${Math.round(gone)}% of ${span} gone: use is ${percent > gone ? "ahead of" : "within"} an even pace.`;
}

/**
 * How much of a live window has gone, for the one bar that shows use against time: `percent` of the window's length
 * (0 to 100, one decimal) and `steps`, its days or hours, drawn as cells. Null when `paceText` is null: no time is
 * drawn from an unknown, past or recheck reset.
 */
export function windowTime(window: PacedWindow, now: Date): { readonly percent: number; readonly steps: number; readonly unit: "hour" | "day" } | null {
  const at = windowElapsed(window, now);
  if (at === null) return null;
  return { percent: Math.min(100, Math.round((at.ms / at.length.ms) * 1000) / 10), steps: at.length.count, unit: at.length.unit };
}

/** D143: the accounts in use first, as they came, then the accounts not in use (`in_use: false`), folded by the screen. */
export function splitAccounts(cap: BudgetUsageCapState): { readonly live: BudgetUsageCapState; readonly older: BudgetUsageCapState } {
  return { live: cap.filter((e) => e.in_use !== false), older: cap.filter((e) => e.in_use === false) };
}

/** D143: the windows the newest event named that have no row of their own (`seven_day_overage_included`), still live. */
export function extraWindows(entry: UsageCapEntry, now: Date): NonNullable<UsageCapEntry["windows"]>["list"] {
  const rows = new Set(entry.limits.map((w) => w.rate_limit_type));
  return (entry.windows?.list ?? []).filter((w) => !rows.has(w.rate_limit_type) && !isStale(w, now));
}

/**
 * The account shown over a cap entry. `GET /status` labels `account` from the auth provider, so the live store's
 * entry for the same provider wins when it carries a label that is not just the provider id. Otherwise the entry's
 * own label when it differs from the id, else a display name per provider id; any other id shows as itself.
 */
export function capAccountLabel(entry: Pick<UsageCapEntry, "account" | "provider">, status: BudgetCapState | undefined): string {
  const labelled = status?.find((s) => s.provider === entry.provider)?.account.trim();
  if (labelled !== undefined && labelled !== "" && labelled !== entry.provider) return safe(labelled);
  const own = entry.account.trim();
  if (own !== "" && own !== entry.provider) return safe(own);
  return safe(Object.hasOwn(PROVIDER_NAMES, entry.provider) ? (PROVIDER_NAMES[entry.provider] ?? entry.provider) : entry.provider);
}

/** The note under the windows: only an unexpired `rejected` window parks work. D143: read over the accounts in use. */
export function capNote(all: BudgetUsageCapState, now: Date): string {
  const cap = splitAccounts(all).live;
  if (cap.length === 0) return all.length === 0 ? "No cap state has been reported yet." : "No account in use has a reading yet. Studio learns one when a session runs.";
  const rejected = cap.flatMap((entry) => entry.limits.filter((w) => w.status === "rejected"));
  if (rejected.some((w) => !isStale(w, now))) return "A window is rejected, so sessions wait on the cap until it resets.";
  if (rejected.length > 0) return "A rejected window has ended, so nothing is parked on the cap.";
  return "No window is rejected, so nothing is parked on the cap.";
}
