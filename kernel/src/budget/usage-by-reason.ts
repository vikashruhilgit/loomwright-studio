// D189: the one reading of where counted tokens went, for the owner's overhead check (`usage-checks.ts`) and Budget &
// audit's "Where the tokens went" (`../gui/budget-audit.ts`), so the alert and the page never disagree.
//
// A `budget` row belongs to the reason its session started (D160), except a lane build. A parallel run's coordinator
// records its lanes' Loomwright phases under its own session (`lane_usage.budget_id` names each such `budget` row), and a
// lane build is work whatever started the session that recorded it. Those rows are their own group, `lane_builds`.
//
// Loads no SDK (the gui part's rule).
import type { Store } from "../store/store.js";
import { START_REASON_KINDS, UNKNOWN_START_REASON, isOverheadReason, readStartReason } from "../sessions/start-reason.js";

/** The group of every `budget` row a lane build was recorded in. Never a stored start reason. */
export const LANE_BUILDS = "lane_builds";

/** The `budget` rows that are lane builds, each once (several `lane_usage` rows can name one), to join as `lu`. */
export const LANE_BUILD_ROWS = "(SELECT DISTINCT budget_id FROM lane_usage WHERE budget_id IS NOT NULL)";

/** One group's use over a window, as the contract's `BudgetStartReasonRow`. */
export interface StartReasonRow {
  /** One of `START_REASON_KINDS`, `lane_builds`, or `unknown` (a session from before migration 45, or a row with no session). */
  readonly reason: string;
  /** The kernel's coordination (wakes, Manager checks, messages), not work the owner asked for. */
  readonly overhead: boolean;
  /**
   * Studio sessions with use of their own in the window. For `lane_builds`, the lanes' own Claude sessions, never the
   * coordinators that recorded them: a coordinator is counted in its own reason's row only.
   */
  readonly sessions: number;
  readonly counted_tokens: number;
  readonly cache_read_tokens: number;
  /** `SUM(cost_usd)`: an "≈ at API rates" estimate, null when no row had one (D24). */
  readonly cost_estimate_usd: number | null;
}

/** Work in the order the page lists it: lane builds follow the run work they belong to. */
const ORDER: readonly string[] = START_REASON_KINDS.flatMap((k): string[] => (k === "run_work" ? [k, LANE_BUILDS] : [k])).concat(UNKNOWN_START_REASON);

/** Counted tokens by group over the local days `first`..`last`; a group with no use is left out. */
export function usageByReason(store: Store, first: string, last: string): StartReasonRow[] {
  const read = store
    .prepare<[string, string], { lane: number; reason: string | null; sessions: number; counted_tokens: number; cache_read_tokens: number; cost_estimate_usd: number | null }>(
      `SELECT lu.budget_id IS NOT NULL AS lane, CASE WHEN lu.budget_id IS NULL THEN s.start_reason END AS reason,
              COUNT(DISTINCT b.session_id) AS sessions, SUM(b.counted_tokens) AS counted_tokens,
              SUM(b.cache_read_tokens) AS cache_read_tokens, SUM(b.cost_usd) AS cost_estimate_usd
         FROM budget b LEFT JOIN sessions s ON s.id = b.session_id
         LEFT JOIN ${LANE_BUILD_ROWS} lu ON lu.budget_id = b.id
        WHERE b.day >= ? AND b.day <= ?
        GROUP BY 1, 2`,
    )
    .all(first, last);
  // A damaged stored kind reads `unknown`, so two groups can fold into one.
  const merged = new Map<string, Omit<StartReasonRow, "reason" | "overhead">>();
  for (const r of read) {
    const reason = r.lane === 1 ? LANE_BUILDS : readStartReason(r.reason, null).kind;
    const was = merged.get(reason);
    merged.set(reason, {
      sessions: (was?.sessions ?? 0) + (r.lane === 1 ? laneSessions(store, first, last) : r.sessions),
      counted_tokens: (was?.counted_tokens ?? 0) + r.counted_tokens,
      cache_read_tokens: (was?.cache_read_tokens ?? 0) + r.cache_read_tokens,
      cost_estimate_usd: r.cost_estimate_usd === null ? (was?.cost_estimate_usd ?? null) : (was?.cost_estimate_usd ?? 0) + r.cost_estimate_usd,
    });
  }
  return ORDER.flatMap((reason): StartReasonRow[] => {
    const m = merged.get(reason);
    return m === undefined ? [] : [{ reason, overhead: isOverheadReason(reason), ...m }];
  });
}

/** The lanes' own Claude sessions whose builds were recorded on the days `first`..`last`. */
function laneSessions(store: Store, first: string, last: string): number {
  return store
    .prepare<[string, string], number>("SELECT COUNT(DISTINCT lu.claude_session) FROM lane_usage lu JOIN budget b ON b.id = lu.budget_id WHERE b.day >= ? AND b.day <= ?")
    .pluck()
    .get(first, last) as number;
}
