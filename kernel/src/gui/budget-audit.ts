// The `gui` feature's `budget-audit` part (phase 7, item 07): the two read
// routes behind the Budget & audit screen. Mechanism only (invariant 1): the
// kernel reports what was used and what happened, and sets no policy. Every
// gui route is an owner route that needs the API token: none sets
// `unauthenticated`. The two reads write nothing; D166 adds the owner's Read now (`../budget/cap-read.ts`).
//
//   GET /budget/usage[?days=]   {rows, limits, cap_state, start_reasons}: tokens per day, agent
//                               and playbook, every limit against today's use,
//                               and the subscription cap's windows (D143: each
//                               account's `in_use`, its `windows` from the event's
//                               `unifiedWindows`, and each row's figure filled from them), and
//                               D160's tokens by why each session started, today and this week
//   GET /audit[?kind=&agent=&playbook=&since=&until=&before=&limit=]
//                               {events, next_before, matching, total}: events,
//                               newest first, each with the `actor` that did it
//
// The shapes mirror `app/src/api/contract.ts` (`BudgetUsageResponse`,
// `AuditResponse`); `docs/architecture/budget.md` "Reading usage" is the
// reference for the semantics. Each cap window carries `updated_at` (when the
// kernel last recorded it), which `GET /status` does not. Tokens are counted per D26 through the
// `budget.counted_tokens` generated column (cache reads are reported beside,
// never added). An event payload is untrusted JSON (invariant 3): it is
// returned as stored, never interpreted, and a malformed one never raises.
//
// The `cap_state` SELECT and its grouping by `account` are the ones
// `readStatus` runs in `kernel/src/api/server.ts` (the one shared text; that
// file is not edited, and a contributed route has no auth-provider list, so
// `account` carries the provider id where `GET /status` shows the label).
//
// The `studio` CLI loads it, so it imports only types, the feature seam and
// helpers that load no SDK: never the Agent SDK, the session manager or
// `kernel.ts` (`kernel/test/feature-seams.test.ts` pins the registry's module
// graph).
import { rosterOf } from "../agents/roster.js";
import { localDay, playbookCountedTokens, playbookTokenLimit } from "../budget/internal.js";
import { eventFrameOf } from "../console/events.js";
import type { EventRow } from "../console/events.js";
import type { ContributedRoute, ContributedRouteRequest, ContributedRouteResponse } from "../features/contribution.js";
import { normalizeInstant } from "../loop/internal.js";
import { limitOf, positiveIntegerOf } from "./query.js";
import { alertSummaryOf } from "./usage-alerts.js";
import { START_REASON_KINDS, UNKNOWN_START_REASON, isOverheadReason, readStartReason } from "../sessions/start-reason.js";
import type { GuiPart } from "./types.js";
import { CAP_READ_PATH, readCapNow } from "../budget/cap-read.js";

/** `GET /budget/usage`'s `days`: default and ceiling. */
const DEFAULT_DAYS = 7;
const MAX_DAYS = 90;

/** `GET /audit`'s `limit`: default and ceiling. */
const DEFAULT_AUDIT_LIMIT = 50;
const MAX_AUDIT_LIMIT = 200;

const refusal = (error: string): ContributedRouteResponse => ({ status: 400, body: { error } });

// ---- GET /budget/usage -------------------------------------------------------------

/** One (day, agent, playbook) group, as the contract's `BudgetUsageRow`. */
interface UsageRow {
  readonly day: string;
  readonly agent: string | null;
  readonly playbook: string | null;
  readonly counted_tokens: number;
  readonly cache_read_tokens: number;
  readonly cost_estimate_usd: number | null;
}

/** One limit against today's use, as the contract's `BudgetLimitUsage`. */
interface LimitUsage {
  readonly scope: "agent" | "playbook";
  readonly id: string;
  readonly tokens_today: number;
  readonly tokens_per_day: number | null;
  readonly sessions_running: number;
  readonly sessions_at_once: number | null;
}

interface CapRow {
  readonly account: string;
  readonly rate_limit_type: string;
  readonly status: string;
  readonly resets_at: string | null;
  readonly utilization: number | null;
  readonly reset_source: string | null;
  readonly updated_at: string;
}

/** A row as read, with the event's `unifiedWindows` as stored (migration 006), before it is turned into figures. */
interface CapRowRead extends CapRow {
  readonly unified_windows_json: string | null;
}

/** D143: one window the event's `unifiedWindows` named, with its own figure, reset and status (each null when not sent). */
export interface CapWindowReading {
  readonly rate_limit_type: string;
  readonly utilization: number | null;
  readonly resets_at: string | null;
  readonly status: string | null;
}

/** A window id as the SDK names one (`seven_day`, `seven_day_overage_included`, …); anything else is dropped. */
const WINDOW_ID = /^[a-z][a-z0-9_]{0,63}$/;
const WINDOW_STATUS = /^[a-z][a-z_]{0,31}$/;

/**
 * D143: the windows of one stored `unifiedWindows` (untyped SDK data, invariant 3: read field by field, never trusted).
 * `utilization` is a fraction 0 to 1 and kept only in that range; `resetsAt` is epoch seconds. A value that is not that
 * shape reads null; JSON that is not an object of objects reads as no windows. Never throws.
 */
export function unifiedWindowsOf(json: string | null): CapWindowReading[] {
  if (json === null) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch {
    return [];
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return [];
  const out: CapWindowReading[] = [];
  for (const [type, raw] of Object.entries(parsed as Record<string, unknown>)) {
    if (!WINDOW_ID.test(type) || typeof raw !== "object" || raw === null || Array.isArray(raw)) continue;
    const w = raw as Record<string, unknown>;
    const utilization = typeof w.utilization === "number" && Number.isFinite(w.utilization) && w.utilization >= 0 && w.utilization <= 1 ? w.utilization : null;
    const resetsAt = typeof w.resetsAt === "number" && Number.isFinite(w.resetsAt) && w.resetsAt > 0 ? new Date(w.resetsAt * 1000) : null;
    out.push({
      rate_limit_type: type,
      utilization,
      resets_at: resetsAt === null || !Number.isFinite(resetsAt.getTime()) ? null : resetsAt.toISOString(),
      status: typeof w.status === "string" && WINDOW_STATUS.test(w.status) ? w.status : null,
    });
  }
  return out.sort((a, b) => a.rate_limit_type.localeCompare(b.rate_limit_type));
}

interface PlaybookRow {
  readonly id: number;
  readonly slug: string;
  readonly token_limit_per_day: unknown;
}

/** The local day `n` days before `at`'s, `YYYY-MM-DD` (built from a local date, so a DST change never shifts it). */
function dayBefore(at: Date, n: number): string {
  return localDay(new Date(at.getFullYear(), at.getMonth(), at.getDate() - n));
}

/**
 * The usage rows for the window. `cost_estimate_usd` is `SUM(cost_usd)`: SQLite
 * answers `NULL` when every row's is. The playbook is the slug through a LEFT
 * JOIN (`budget.playbook` holds the id as text); a value that names no
 * playbook keeps its stored text, so the day totals still equal the `budget`
 * rows. Agent and playbook `NULL`s sort first.
 */
function usageRows(req: ContributedRouteRequest, first: string, last: string): UsageRow[] {
  return req.store
    .prepare<[string, string], UsageRow>(
      `SELECT b.day AS day, b.agent AS agent, coalesce(p.slug, b.playbook) AS playbook,
              SUM(b.counted_tokens) AS counted_tokens, SUM(b.cache_read_tokens) AS cache_read_tokens,
              SUM(b.cost_usd) AS cost_estimate_usd
         FROM budget b LEFT JOIN playbooks p ON b.playbook = CAST(p.id AS TEXT)
        WHERE b.day >= ? AND b.day <= ?
        GROUP BY b.day, b.agent, b.playbook
        ORDER BY b.day DESC, b.agent, playbook`,
    )
    .all(first, last);
}

/** Every agent's limit (Wright first, then members in id order, as the roster has them), then every playbook's (id order). */
function limitsOf(req: ContributedRouteRequest, now: Date): LimitUsage[] {
  const agents = rosterOf(req.store, now).map(
    (entry): LimitUsage => ({
      scope: "agent",
      id: entry.id,
      tokens_today: entry.tokens_today,
      tokens_per_day: entry.tokens_per_day,
      sessions_running: entry.sessions_running,
      sessions_at_once: entry.sessions_at_once,
    }),
  );
  const today = localDay(now);
  const running = req.store.prepare<[number], number>("SELECT COUNT(*) FROM sessions WHERE playbook = ? AND status IN ('starting', 'running')").pluck();
  const playbooks = req.store
    .prepare<[], PlaybookRow>("SELECT id, slug, token_limit_per_day FROM playbooks ORDER BY id")
    .all()
    .map(
      (row): LimitUsage => ({
        scope: "playbook",
        id: row.slug,
        tokens_today: playbookCountedTokens(req.store, row.id, today),
        // A damaged stored limit reads as none, never a throw.
        tokens_per_day: playbookTokenLimit(row.token_limit_per_day) ?? null,
        sessions_running: running.get(row.id) ?? 0,
        sessions_at_once: null,
      }),
    );
  return [...agents, ...playbooks];
}

/**
 * The cap windows grouped by `account` (which holds the provider id since migration 9), as `readStatus` groups them,
 * each with `updated_at`: when the kernel last recorded it (`GET /status` does not carry it).
 *
 * D143, two additions the app's provider panels read:
 * - A row's `utilization` is the event's top-level figure when it sent one (only past a warning threshold), else the
 *   same window's figure in that event's `unifiedWindows`, which every event carries (845 of 845 on the owner's Mac,
 *   2026-12-18). Before this, a row read "usage not reported" while the kernel held its figure.
 * - `windows`: every window the account's newest event named in `unifiedWindows`, including ones with no row of their
 *   own (`seven_day_overage_included`), with `read_at`, the time of that event's row.
 * - `in_use`: whether the account is a provider this kernel's sessions or Loomwright's runs use now (`req.auth`'s
 *   `inUse` and `runsInUse`), so the app folds an old account's readings instead of mixing them in; `null` when the
 *   composition wired no auth controls and that is unknown.
 */
function capStateOf(req: ContributedRouteRequest): {
  account: string;
  provider: string;
  in_use: boolean | null;
  windows: { read_at: string; list: CapWindowReading[] } | null;
  limits: Omit<CapRow, "account">[];
}[] {
  const rows = req.store
    .prepare<[], CapRowRead>("SELECT account, rate_limit_type, status, resets_at, utilization, reset_source, updated_at, unified_windows_json FROM cap_state ORDER BY account, rate_limit_type")
    .all();
  const inUse = inUseProviders(req);
  const byKey = new Map<string, { limits: Omit<CapRow, "account">[]; newest: { at: string; json: string } | null }>();
  for (const { account: key, unified_windows_json: json, ...limit } of rows) {
    const entry = byKey.get(key) ?? { limits: [], newest: null };
    const own = unifiedWindowsOf(json).find((w) => w.rate_limit_type === limit.rate_limit_type);
    entry.limits.push({ ...limit, utilization: limit.utilization ?? own?.utilization ?? null });
    if (json !== null && (entry.newest === null || limit.updated_at > entry.newest.at)) entry.newest = { at: limit.updated_at, json };
    byKey.set(key, entry);
  }
  return [...byKey].map(([key, { limits, newest }]) => ({
    account: key,
    provider: key,
    in_use: inUse === null ? null : inUse.has(key),
    windows: newest === null ? null : { read_at: newest.at, list: unifiedWindowsOf(newest.json) },
    limits,
  }));
}

/**
 * The provider ids this kernel's sessions and Loomwright's runs use now; null (unknown) when the composition wired no
 * auth controls, or left `runsInUse` absent (`AuthControl`: "Absent: unknown"), so an account runs may use is never
 * folded away as not in use.
 */
function inUseProviders(req: ContributedRouteRequest): Set<string> | null {
  const auth = req.auth;
  if (auth === undefined || auth.runsInUse === undefined) return null;
  const ids = new Set([auth.inUse]);
  if (typeof auth.runsInUse === "string") ids.add(auth.runsInUse);
  return ids;
}

// ---- D160: where the tokens went --------------------------------------------------------------------------------------

/** One start reason's use over a window, as the contract's `BudgetStartReasonRow`. */
export interface StartReasonRow {
  /** One of `START_REASON_KINDS`, or `unknown` (a session from before migration 45, or a budget row with no session). */
  readonly reason: string;
  /** The kernel's coordination (wakes, Manager checks, messages), not work the owner asked for. */
  readonly overhead: boolean;
  readonly sessions: number;
  readonly counted_tokens: number;
  readonly cache_read_tokens: number;
  /** `SUM(cost_usd)`: an "≈ at API rates" estimate, null when no row had one (D24). */
  readonly cost_estimate_usd: number | null;
}

/** Each window's rows, then the window's overhead and total counted tokens. */
export interface StartReasonWindow {
  readonly first_day: string;
  readonly last_day: string;
  readonly rows: readonly StartReasonRow[];
  readonly overhead_tokens: number;
  readonly counted_tokens: number;
}

/** How many local days "this week" covers, today included. */
export const START_REASON_WEEK_DAYS = 7;

/**
 * D160: counted tokens by why their session started, over the local days `first`..`last`. Each `budget` row is joined
 * to its session's `start_reason`; a row with no session, or whose session predates migration 45, reads `unknown`.
 * Rows come in `START_REASON_KINDS` order with `unknown` last; a reason with no use in the window is left out.
 */
export function startReasonWindow(store: ContributedRouteRequest["store"], first: string, last: string): StartReasonWindow {
  const read = store
    .prepare<[string, string], { reason: string | null; sessions: number; counted_tokens: number; cache_read_tokens: number; cost_estimate_usd: number | null }>(
      `SELECT s.start_reason AS reason, COUNT(DISTINCT b.session_id) AS sessions,
              SUM(b.counted_tokens) AS counted_tokens, SUM(b.cache_read_tokens) AS cache_read_tokens, SUM(b.cost_usd) AS cost_estimate_usd
         FROM budget b LEFT JOIN sessions s ON s.id = b.session_id
        WHERE b.day >= ? AND b.day <= ?
        GROUP BY s.start_reason`,
    )
    .all(first, last);
  // A damaged stored kind reads `unknown`, so two groups can fold into one.
  const merged = new Map<string, { sessions: number; counted_tokens: number; cache_read_tokens: number; cost_estimate_usd: number | null }>();
  for (const r of read) {
    const reason = readStartReason(r.reason, null).kind;
    const at = merged.get(reason);
    merged.set(
      reason,
      at === undefined
        ? { sessions: r.sessions, counted_tokens: r.counted_tokens, cache_read_tokens: r.cache_read_tokens, cost_estimate_usd: r.cost_estimate_usd }
        : {
            sessions: at.sessions + r.sessions,
            counted_tokens: at.counted_tokens + r.counted_tokens,
            cache_read_tokens: at.cache_read_tokens + r.cache_read_tokens,
            cost_estimate_usd: at.cost_estimate_usd === null && r.cost_estimate_usd === null ? null : (at.cost_estimate_usd ?? 0) + (r.cost_estimate_usd ?? 0),
          },
    );
  }
  const order: readonly string[] = [...START_REASON_KINDS, UNKNOWN_START_REASON];
  const rows = order.flatMap((reason): StartReasonRow[] => {
    const m = merged.get(reason);
    return m === undefined ? [] : [{ reason, overhead: isOverheadReason(reason), ...m }];
  });
  return {
    first_day: first,
    last_day: last,
    rows,
    overhead_tokens: rows.filter((r) => r.overhead).reduce((n, r) => n + r.counted_tokens, 0),
    counted_tokens: rows.reduce((n, r) => n + r.counted_tokens, 0),
  };
}

function usage(req: ContributedRouteRequest): Promise<ContributedRouteResponse> {
  const days = limitOf(req.query.days, DEFAULT_DAYS, MAX_DAYS);
  if (days === undefined) return Promise.resolve(refusal("invalid_days"));
  const now = req.now();
  const today = localDay(now);
  // Today and the `days - 1` local days before it; `YYYY-MM-DD` compares as text with `budget.day`.
  const rows = usageRows(req, dayBefore(now, days - 1), today);
  // D160: where the tokens went, today and this week (whatever `days` asks for).
  const start_reasons = { today: startReasonWindow(req.store, today, today), week: startReasonWindow(req.store, dayBefore(now, START_REASON_WEEK_DAYS - 1), today) };
  // D161: the open usage alerts, for the Dock's badge (the page reads `GET /budget/alerts`).
  return Promise.resolve({ status: 200, body: { rows, limits: limitsOf(req, now), cap_state: capStateOf(req), start_reasons, alerts: alertSummaryOf(req.store) } });
}

// ---- GET /audit --------------------------------------------------------------------

/** An `events` row with who did it. */
interface AuditRow extends EventRow {
  readonly actor: string;
}

/** The count of every event, whatever the filters. */
function totalOf(req: ContributedRouteRequest): number {
  return req.store.prepare<[], number>("SELECT COUNT(*) FROM events").pluck().get() ?? 0;
}

/**
 * `GET /audit`: every filter optional, combined with AND; events newest first by id.
 *
 * - `kind`: exact match on `events.kind`.
 * - `agent`: the event's session has that agent, or the payload's `agent` key equals it.
 * - `playbook` (a slug): the event's session runs that playbook, or the payload's
 *   `playbook` key is the playbook's id or its slug. An unknown slug matches nothing.
 * - `since` / `until`: inclusive ISO-8601 instants, compared as text with `events.at`
 *   (both `%Y-%m-%dT%H:%M:%fZ`).
 * - `before`: an event id; only ids below it.
 *
 * Each event carries `actor`: its session's agent when it has one, else `you`
 * when the stored `events.actor` is `api` (the owner, through the API), else
 * `kernel`. The answer also carries `matching` (events under the same filters,
 * ignoring `before` and `limit`) and `total` (every event).
 *
 * `json_extract` raises on malformed JSON, so each payload condition is guarded
 * with `json_valid`: such a row never matches a payload condition but still
 * matches `kind` and time filters.
 */
function audit(req: ContributedRouteRequest): Promise<ContributedRouteResponse> {
  const { kind, agent, playbook: slug } = req.query;
  const limit = limitOf(req.query.limit, DEFAULT_AUDIT_LIMIT, MAX_AUDIT_LIMIT);
  if (limit === undefined) return Promise.resolve(refusal("invalid_limit"));
  let before: number | undefined;
  if (req.query.before !== undefined) {
    before = positiveIntegerOf(req.query.before);
    if (before === undefined) return Promise.resolve(refusal("invalid_cursor"));
  }
  let since: string | undefined;
  if (req.query.since !== undefined) {
    since = normalizeInstant(req.query.since);
    if (since === undefined) return Promise.resolve(refusal("invalid_since"));
  }
  let until: string | undefined;
  if (req.query.until !== undefined) {
    until = normalizeInstant(req.query.until);
    if (until === undefined) return Promise.resolve(refusal("invalid_until"));
  }
  if (since !== undefined && until !== undefined && since > until) return Promise.resolve(refusal("invalid_range"));

  const where: string[] = [];
  const params: (string | number)[] = [];
  if (kind !== undefined) {
    where.push("e.kind = ?");
    params.push(kind);
  }
  if (agent !== undefined) {
    where.push("(s.agent = ? OR CASE WHEN json_valid(e.payload_json) THEN json_extract(e.payload_json, '$.agent') END = ?)");
    params.push(agent, agent);
  }
  if (slug !== undefined) {
    const id = req.store.prepare<[string], number>("SELECT id FROM playbooks WHERE slug = ?").pluck().get(slug);
    if (id === undefined) return Promise.resolve({ status: 200, body: { events: [], next_before: null, matching: 0, total: totalOf(req) } });
    where.push("(s.playbook = ? OR CASE WHEN json_valid(e.payload_json) THEN json_extract(e.payload_json, '$.playbook') END IN (?, ?))");
    params.push(id, id, slug);
  }
  if (since !== undefined) {
    where.push("e.at >= ?");
    params.push(since);
  }
  if (until !== undefined) {
    where.push("e.at <= ?");
    params.push(until);
  }
  // The count runs over the filters only: no `before` cursor and no limit.
  const filterWhere = [...where];
  const filterParams = [...params];
  if (before !== undefined) {
    where.push("e.id < ?");
    params.push(before);
  }
  const rows = req.store
    .prepare<(string | number)[], AuditRow>(
      `SELECT e.id AS id, e.at AS at, e.kind AS kind, e.session_id AS session_id, e.task_id AS task_id, e.payload_json AS payload_json,
              CASE WHEN s.agent IS NOT NULL AND s.agent <> '' THEN s.agent WHEN e.actor = 'api' THEN 'you' ELSE 'kernel' END AS actor
         FROM events e LEFT JOIN sessions s ON s.id = e.session_id
        ${where.length === 0 ? "" : `WHERE ${where.join(" AND ")}`}
        ORDER BY e.id DESC LIMIT ?`,
    )
    .all(...params, limit);
  // The cursor is the last id on a full page; a short page is the last one.
  const last = rows.at(-1);
  const matching =
    req.store
      .prepare<(string | number)[], number>(
        `SELECT COUNT(*) FROM events e LEFT JOIN sessions s ON s.id = e.session_id
        ${filterWhere.length === 0 ? "" : `WHERE ${filterWhere.join(" AND ")}`}`,
      )
      .pluck()
      .get(...filterParams) ?? 0;
  return Promise.resolve({
    status: 200,
    body: {
      events: rows.map((row) => ({ ...eventFrameOf(row), actor: row.actor })),
      next_before: rows.length === limit && last !== undefined ? String(last.id) : null,
      matching,
      total: totalOf(req),
    },
  });
}

export const budgetAuditRoutes: readonly ContributedRoute[] = Object.freeze([
  { method: "GET", path: "/budget/usage", handler: usage },
  { method: "GET", path: "/audit", handler: audit },
  // D166: the owner's Read now of the usage limits (`../budget/cap-read.ts`).
  { method: "POST", path: CAP_READ_PATH, handler: readCapNow },
] satisfies ContributedRoute[]);

export const budgetAuditPart: GuiPart = Object.freeze({
  name: "budget-audit",
  tools: Object.freeze([]),
  routes: budgetAuditRoutes,
  subcommands: Object.freeze([]),
  handlers: Object.freeze({}),
  dueWork: Object.freeze([]),
});
