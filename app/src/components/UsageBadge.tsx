// The usage state of a crew member or a playbook (hk-1), as one Badge plus its
// last use: "In use · last used 2 Dec". The kernel computes the state against
// the owner's window (`GET /agents` / `GET /playbooks` `usage_window`); the app
// only shows it. A state the app does not know, or a missing `usage` (a kernel
// from before hk-1), shows nothing rather than a guessed state.
//
// Tone: `in_use` is the one ok state; `stale` is attention (a candidate to
// archive); `archived` is parked; the rest are neutral. Semantic colour is used
// only because the state is the kernel's (docs/design/design-system/components/Badge).
import type { Usage, UsageState, UsageWindow } from "../api/contract";
import { Badge } from "./Badge/Badge";
import type { BadgeTone } from "./Badge/Badge";
import { dateText } from "./format";
import "./UsageBadge.css";

/** Each state in words, as the kernel's `USAGE_STATE_WORDS` (`kernel/src/console/usage-state.ts`), capitalised for a badge. */
export const USAGE_WORDS: Readonly<Record<UsageState, string>> = Object.freeze({
  in_use: "In use",
  idle: "Idle",
  unused: "Unused",
  stale: "Stale",
  off: "Off",
  archived: "Archived",
});

const TONES: Readonly<Record<UsageState, BadgeTone>> = Object.freeze({ in_use: "ok", idle: "neutral", unused: "neutral", stale: "attention", off: "neutral", archived: "parked" });

/** Whether `usage` is one the app can show: a known state and a string or null last use. */
export function isUsage(usage: unknown): usage is Usage {
  if (typeof usage !== "object" || usage === null) return false;
  const u = usage as { state?: unknown; last_used_at?: unknown };
  return typeof u.state === "string" && Object.hasOwn(USAGE_WORDS, u.state) && (u.last_used_at === null || typeof u.last_used_at === "string");
}

/** "last used 2 Dec" (the year too when it is not this one), "never used", or "last used unknown" for a time that does not parse. */
export function lastUsedText(lastUsedAt: string | null, now: Date = new Date()): string {
  if (lastUsedAt === null) return "never used";
  const at = new Date(lastUsedAt);
  if (Number.isNaN(at.getTime())) return "last used unknown";
  const options: Intl.DateTimeFormatOptions = at.getFullYear() === now.getFullYear() ? { day: "numeric", month: "short" } : { day: "numeric", month: "short", year: "numeric" };
  return `last used ${dateText(at, options)}`;
}

/** The window in words, for a tooltip or a note: "Recent means the last 14 days (proposed default)". */
export function windowText(window: UsageWindow | undefined): string | undefined {
  if (window === undefined || !Number.isInteger(window.days) || window.days < 1) return undefined;
  return `Recent means the last ${window.days} ${window.days === 1 ? "day" : "days"}${window.set_by === "owner" ? "" : " (proposed default; studio usage-window set <days> changes it)"}`;
}

export interface UsageBadgeProps {
  readonly usage: unknown;
  readonly window?: UsageWindow | undefined;
  readonly testId?: string;
}

/** The badge and its last use; nothing when `usage` is not one the app can show. */
export function UsageBadge({ usage, window, testId }: UsageBadgeProps) {
  if (!isUsage(usage)) return null;
  return (
    <span className="usage" data-state={usage.state} data-testid={testId} title={windowText(window)}>
      <Badge tone={TONES[usage.state]}>{USAGE_WORDS[usage.state]}</Badge>
      <span className="usage-last"> · {lastUsedText(usage.last_used_at)}</span>
    </span>
  );
}
