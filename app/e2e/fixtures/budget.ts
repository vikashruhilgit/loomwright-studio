// Budget & audit's canned kernel data (phase 7 item 07) for `startFixtureKernel({ routes })`.
// Every body is typed by the contract.
//
// It answers the way the kernel's routes do where the screen can tell (`kernel/src/gui/budget-audit.ts`):
//   GET /budget/usage   the last `days` days of per-agent, per-playbook counted tokens (cache reads beside
//                       them, never added), each limit against today's use, and the cap state with its resets
//   GET /budget/limits  the token limits (D327): nothing learned yet and no message, or with `suggestion` one better number
//   GET /audit          events newest first, each with its `actor` (the session's agent, else "you" for an owner
//                       action, else "kernel"); `kind`, `agent` (the payload's `agent`), `playbook` (the payload's
//                       slug), `since` and `before` narrow them; `next_before` is the last id of a full page;
//                       `matching` counts the events under the filters without `before`, `total` counts them all
//   GET /agents         the roster the screen names agents from (and the sidebar's Crew section)
//   GET /playbooks      the playbooks it names playbooks from
//   GET /status         a canned status whose `cap_state` labels the account ("personal subscription"), or, with
//                       `statusAccount: ""`, carries no label so the screen falls back to the provider's display name
// Every query a spec's screen sends is recorded in `usageReads` and `auditReads`.
//
// The state is mutable and the fixture is a script for a spec: `holdUsage` keeps the next usage read open
// (the loading state), `failUsage` answers it 500 (the route-failure card), and `liveUpdate` changes the data
// AND appends the events the kernel would (`session_status`, `budget_limit_reached`), which is how the screen
// learns. Times and days are relative to the moment the fixture is made, so "today" holds whenever the spec
// runs, and the five-hour reset is always a 17:00 still ahead (today, or tomorrow late in the day). The three states: `populated` (nobody at a limit), `waiting` (Ada has used her whole
// daily limit), and `empty` (nothing used, nothing logged). `staleCap` ends the seven-day window two days ago
// (the kernel last recorded it as `allowed_warning` before that), as a store the kernel has not touched since
// would answer; every audit payload follows the shape the kernel writes, so the screen's sentences read them.
//
// Every value here is fixture data: no real repo, account or task.
import type { AuditEvent, AuditResponse, BudgetLimitUsage, BudgetUsageResponse, BudgetUsageRow, EventFrame, PlaybookListing, RosterEntry, RouteKey, TokenLimit, TokenLimitsResponse, TokenLimitSuggestion, UsageAlert, UsageAlertsResponse } from "../../src/api/contract";
import type { FixtureAnswer, FixtureKernel, FixtureKernelOptions, FixtureRequest, FixtureRoute } from "../fixture-kernel";
import { cannedStatus } from "../fixture-kernel";

const MINUTE = 60_000;

/** The audit log's page size the screen asks for; the fixture's 20 events take three pages. */
export const AUDIT_PAGE = 8;

export type BudgetState = "populated" | "waiting" | "empty";

export interface BudgetFixtureOptions {
  /** Default `populated`. */
  readonly state?: BudgetState;
  /** The seven-day cap window's reset has passed (its status is what was last read). Default false. */
  readonly staleCap?: boolean;
  /**
   * The label `GET /status` gives the subscription account. Default "personal subscription"; `""` is no label, so
   * the cap card falls back to the provider's display name.
   */
  readonly statusAccount?: string;
  /**
   * D143: the cap as a kernel with this Mac's Claude login in use answers it: that account's week at 54%, with an
   * extra "overage included" window from the event's `unifiedWindows`, then the old subscription token, not in use,
   * whose rows ended weeks ago. Default false.
   */
  readonly inUseCap?: boolean;
  /** D161: the kernel has one open unusual-use alert (the 2026-12-19 L7 repeat) and answers `GET /budget/alerts`. Default false. */
  readonly unusual?: boolean;
  /** D327: Studio has learned from Mason's days and suggests a better number. Default false: nothing learned yet. */
  readonly suggestion?: boolean;
}

export interface BudgetFixture {
  /** Pass to `startFixtureKernel`. */
  readonly options: FixtureKernelOptions;
  /** Every `GET /budget/usage` query the kernel received, in order. */
  readonly usageReads: Readonly<Record<string, string>>[];
  /** Every `GET /audit` query the kernel received, in order. */
  readonly auditReads: Readonly<Record<string, string>>[];
  /** Give the routes the started kernel, so they can append events. */
  attach(kernel: FixtureKernel): void;
  /** The next `GET /budget/usage` is not answered until `releaseUsage`: the screen shows its loading state. */
  holdUsage(): void;
  releaseUsage(): void;
  /** `GET /budget/usage` answers `500 {"error": "store_unreadable"}` from now on (`false`: it answers normally again). */
  failUsage(failing: boolean): void;
  /** `GET /budget/limits` answers `500 {"error": "store_unreadable"}` from now on (`false`: it answers normally again). */
  failLimits(failing: boolean): void;
  /**
   * A session of Mason's ends (+4,456 counted tokens today, a new `session_status` row at the top of the log) and
   * the meter records that Ada's limit is reached (a `budget_limit_reached` event). Both events reach the feed.
   */
  liveUpdate(): void;
  /** Today's counted tokens (a copy of the current rows' sum). */
  todayTokens(): number;
}

const AT = "2026-10-21T09:00:00.000Z";

function entry(id: string, name: string, shape: string, hue: string, o: Partial<RosterEntry>): RosterEntry {
  return { id, display_name: name, avatar: { shape, hue }, status: "active", created_by: id === "wright" ? null : "owner", approval_id: null, model: null, settings_error: null, tokens_today: 0, tokens_per_day: null, sessions_running: 0, sessions_at_once: null, ...o };
}

const ROSTER: RosterEntry[] = [
  entry("wright", "Wright", "whale", "accent", { tokens_today: 12_380, sessions_running: 1 }),
  entry("mason", "Mason", "shark", "crew-teal", { tokens_today: 47_844, tokens_per_day: 150_000, sessions_running: 1, sessions_at_once: 2 }),
  entry("ada", "Ada", "turtle", "crew-berry", { tokens_today: 61_900, tokens_per_day: 100_000, sessions_running: 1, sessions_at_once: 2 }),
];

function playbook(id: number, slug: string, name: string, owner: string, status: string): PlaybookListing {
  return {
    id,
    slug,
    name,
    owning_agent: owner,
    intent: "",
    status,
    version: 1,
    dedupe_key_spec: null,
    dedupe_key_set_by: null,
    priority: "normal",
    priority_set_by: null,
    model: null,
    model_set_by: null,
    effort: null,
    effort_set_by: null,
    token_limit_per_day: null,
    token_limit_set_by: null,
    api_key_fallback_json: null,
    api_key_fallback_set_by: null,
    created_at: AT,
    updated_at: AT,
    mode: "draft",
    mode_set_by: null,
    merge_requirement: null,
    merge_requirement_set_by: null,
    trigger_id: null,
    next_fire_at: null,
  };
}

const PLAYBOOKS: PlaybookListing[] = [
  playbook(1, "review-prs", "Review PRs on studio-sandbox", "mason", "enabled"),
  playbook(2, "weekly-changelog", "Weekly changelog draft", "ada", "draft"),
  playbook(3, "morning-digest", "Morning digest", "wright", "enabled"),
];

const pad = (n: number): string => String(n).padStart(2, "0");

/** The host's local day `daysAgo` days back, as `YYYY-MM-DD` (what the kernel's `localDay` gives). */
function dayOf(daysAgo: number): string {
  const d = new Date();
  const at = new Date(d.getFullYear(), d.getMonth(), d.getDate() - daysAgo);
  return `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())}`;
}

function usageRow(daysAgo: number, agent: string | null, playbookSlug: string | null, counted: number, cacheReads: number, cost: number | null): BudgetUsageRow {
  return { day: dayOf(daysAgo), agent, playbook: playbookSlug, counted_tokens: counted, cache_read_tokens: cacheReads, cost_estimate_usd: cost };
}

/** Seven days in the mockup's proportions: a quiet Sunday, a busy Wednesday, and today's three agents. */
function makeRows(state: BudgetState, adaFull: boolean): BudgetUsageRow[] {
  if (state === "empty") return [];
  return [
    usageRow(0, "mason", "review-prs", 47_844, 904_300, 0.39),
    usageRow(0, "wright", null, 12_380, 300_000, null),
    usageRow(0, "ada", "weekly-changelog", adaFull ? 100_000 : 61_900, 0, 0.5),
    usageRow(1, "mason", "review-prs", 98_400, 1_000_000, 0.8),
    usageRow(1, "wright", null, 40_000, 488_020, null),
    usageRow(2, "ada", "weekly-changelog", 171_200, 1_760_410, 1.4),
    usageRow(3, "mason", "review-prs", 96_050, 902_600, 0.7),
    usageRow(4, "wright", null, 54_300, 410_880, null),
    usageRow(6, "ada", null, 18_900, 120_300, 0.15),
  ];
}

function limit(scope: BudgetLimitUsage["scope"], id: string, today: number, perDay: number | null, running: number, atOnce: number | null): BudgetLimitUsage {
  return { scope, id, tokens_today: today, tokens_per_day: perDay, sessions_running: running, sessions_at_once: atOnce };
}

const todayOf = (rows: readonly BudgetUsageRow[], agent: string | null, pb?: string): number =>
  rows.filter((r) => r.day === dayOf(0) && (pb === undefined ? r.agent === agent : r.playbook === pb)).reduce((n, r) => n + r.counted_tokens, 0);

function makeLimits(state: BudgetState, rows: readonly BudgetUsageRow[]): BudgetLimitUsage[] {
  const empty = state === "empty";
  return [
    limit("agent", "wright", todayOf(rows, "wright"), null, empty ? 0 : 1, null),
    limit("agent", "mason", todayOf(rows, "mason"), 150_000, empty ? 0 : 1, 2),
    limit("agent", "ada", todayOf(rows, "ada"), 100_000, empty ? 0 : 1, 2),
    limit("playbook", "review-prs", todayOf(rows, null, "review-prs"), 60_000, 0, null),
    limit("playbook", "weekly-changelog", todayOf(rows, null, "weekly-changelog"), null, 0, null),
    limit("playbook", "morning-digest", 0, null, 0, null),
  ];
}

/**
 * Two windows of the mockup's `budget-populated`: the five-hour one resets at 17:00 today (17:00 tomorrow from 16:30 on, so
 * a run late in the day never reads a live window as stale), the seven-day one in three days at 09:00. Each carries `updated_at`, when the kernel last recorded it. With `stale` the seven-day window ended two days ago at
 * 00:30 and was last recorded two hours and a half before that, still `allowed_warning`: nothing has touched it since.
 */
function makeCap(state: BudgetState, stale: boolean): BudgetUsageResponse["cap_state"] {
  if (state === "empty") return [];
  const now = new Date();
  const at = (days: number, h: number, m: number): Date => new Date(now.getFullYear(), now.getMonth(), now.getDate() + days, h, m);
  const sevenReset = stale ? at(-2, 0, 30) : at(3, 9, 0);
  const fiveReset = now < at(0, 16, 30) ? at(0, 17, 0) : at(1, 17, 0);
  return [
    {
      account: "subscription-token",
      provider: "subscription-token",
      limits: [
        { rate_limit_type: "five_hour", status: "allowed", resets_at: fiveReset.toISOString(), utilization: 0.41, reset_source: null, updated_at: new Date(now.getTime() - 14 * MINUTE).toISOString() },
        {
          rate_limit_type: "seven_day",
          status: "allowed_warning",
          resets_at: sevenReset.toISOString(),
          utilization: 0.83,
          reset_source: null,
          updated_at: stale ? new Date(sevenReset.getTime() - 150 * MINUTE).toISOString() : new Date(now.getTime() - 14 * MINUTE).toISOString(),
        },
      ],
    },
  ];
}

/** D143's cap: this Mac's Claude login in use, the old subscription token folded away. */
function makeInUseCap(): BudgetUsageResponse["cap_state"] {
  const now = new Date();
  const at = (days: number, h: number, m: number): Date => new Date(now.getFullYear(), now.getMonth(), now.getDate() + days, h, m);
  const weekReset = at(3, 22, 30).toISOString();
  const read = new Date(now.getTime() - 6 * MINUTE).toISOString();
  return [
    {
      account: "cli-login",
      provider: "cli-login",
      in_use: true,
      limits: [{ rate_limit_type: "seven_day", status: "allowed", resets_at: weekReset, utilization: 0.54, reset_source: null, updated_at: read }],
      windows: {
        read_at: read,
        list: [
          { rate_limit_type: "seven_day", utilization: 0.54, resets_at: weekReset, status: "allowed" },
          { rate_limit_type: "seven_day_overage_included", utilization: 0.12, resets_at: weekReset, status: "allowed" },
        ],
      },
    },
    {
      account: "subscription-token",
      provider: "subscription-token",
      in_use: false,
      limits: [
        { rate_limit_type: "five_hour", status: "allowed", resets_at: at(-60, 4, 0).toISOString(), utilization: null, reset_source: null, updated_at: at(-60, 1, 10).toISOString() },
        { rate_limit_type: "seven_day", status: "allowed_warning", resets_at: at(-30, 9, 0).toISOString(), utilization: 0.89, reset_source: null, updated_at: at(-31, 18, 40).toISOString() },
      ],
      windows: null,
    },
  ];
}

/** The first audit id; the log holds 20 events, ids 381 to 400, and a live one is 401. */
const FIRST_ID = 400;

/** Today at `h:m` local, as the ISO instant a payload carries. */
function todayAt(h: number, m: number): string {
  const d = new Date();
  return new Date(d.getFullYear(), d.getMonth(), d.getDate(), h, m).toISOString();
}

/**
 * The 20 events, newest first. Each payload has the fields the kernel writes for its kind (the screen's sentences read
 * them), plus the `agent` and `playbook` slug the route's filters match on. `actor` is what `GET /audit` answers: the
 * session's agent, else "you" for an owner action, else "kernel".
 */
function makeEvents(state: BudgetState): AuditEvent[] {
  if (state === "empty") return [];
  const rows: [string, string, Record<string, unknown>, Partial<EventFrame>?][] = [
    ["memory_updated", "mason", { agent: "mason", playbook: "review-prs", path: "memory/mason/lessons.md" }, { session_id: 41 }],
    ["draft_output_recorded", "mason", { agent: "mason", playbook: "review-prs", draft_output_id: 3, tool: "gh pr review", summary: "gh pr review studio-sandbox #3" }, { task_id: 9, session_id: 41 }],
    ["playbook_dry_run", "ada", { agent: "ada", playbook: "weekly-changelog", version: 1, status: "started" }, { session_id: 42 }],
    ["trigger_fired", "kernel", { agent: "mason", playbook: "review-prs", trigger_id: 4, items: 1 }],
    ["wakeup_scheduled", "mason", { agent: "mason", wakeup_id: 5, due_at: todayAt(15, 30), reason: "PR #3 review may be ready" }, { task_id: 7, session_id: 41 }],
    ["session_status", "ada", { agent: "ada", from: "running", to: "failed", reason: "auth" }, { session_id: 39 }],
    ["task_created", "wright", { agent: "wright", title: "Pick repos for Mason to review", state: "waiting" }, { task_id: 12, session_id: 36 }],
    ["session_status", "mason", { agent: "mason", playbook: "review-prs", from: "running", to: "completed", reason: "result_success" }, { session_id: 37 }],
    ["session_status", "ada", { from: "running", to: "interrupted", reason: "kernel_restarted" }, { session_id: 38 }],
    ["session_status", "mason", { agent: "mason", playbook: "review-prs", from: "running", to: "failed", reason: "result_error" }, { session_id: 35 }],
    ["admission_refused", "kernel", { kind: "start", agent: "mason", reason: "agent_sessions_at_once", retry_at: todayAt(15, 30) }],
    ["cap_warning", "kernel", { rate_limit_type: "seven_day", utilization: 0.83 }],
    ["kill_switch_released", "you", {}],
    ["trigger_missed", "kernel", { trigger_id: 6, reason: "kill_switch" }],
    ["kill_switch_engaged", "you", {}],
    ["playbook_updated", "you", { agent: "mason", playbook: "review-prs", version: 3, fields: ["priority"] }],
    ["playbook_updated", "you", { agent: "wright", playbook: "morning-digest", version: 2, fields: ["model"] }],
    ["session_status", "wright", { agent: "wright", playbook: "morning-digest", from: "running", to: "completed", reason: "result_success" }, { session_id: 30 }],
    ["playbook_updated", "wright", { agent: "mason", playbook: "review-prs", version: 2, fields: ["model"] }, { session_id: 22 }],
    ["playbook_created", "wright", { agent: "mason", playbook: "review-prs", version: 1 }, { session_id: 21 }],
  ];
  return rows.map(([kind, actor, payload, extra], i) => ({
    type: "event" as const,
    id: FIRST_ID - i,
    at: new Date(Date.now() - (i * 11 + 2) * MINUTE).toISOString(),
    kind,
    session_id: null,
    task_id: null,
    payload,
    actor,
    ...extra,
  }));
}

export function budgetFixture(options: BudgetFixtureOptions = {}): BudgetFixture {
  const state = options.state ?? "populated";
  const staleCap = options.staleCap ?? false;
  const inUseCap = options.inUseCap ?? false;
  const unusual = options.unusual ?? false;
  const alert: UsageAlert = {
    id: 1,
    rule: "repeat_wake",
    title: '"state L7 stalled" woke the coordinator 9 times with nothing changing',
    status: "open",
    severity: "unusual",
    evidence: { sessions: [918, 919, 920], tokens: 3_960_000, cost_usd: 7.2, wake_key: "state L7 stalled", lane_run: 3, run_id: "automate-2026-12-17-202218", checkout: "/w/lw", threshold: "3 wakes within 30 min", detail: "9 wakes since 17:01 (lane_watch)" },
    workspace_id: 4,
    opened_at: "2026-12-19T17:12:00.000Z",
    cleared_at: null,
    cleared_by: null,
  };
  const statusAccount = options.statusAccount ?? "personal subscription";
  let rows = makeRows(state, state === "waiting");
  let events = makeEvents(state);
  const usageReads: Record<string, string>[] = [];
  const auditReads: Record<string, string>[] = [];
  let kernel: FixtureKernel | undefined;
  let hold: Promise<void> | undefined;
  let release: (() => void) | undefined;
  let failing = false;
  let limitsFailing = false;
  const suggestion: TokenLimitSuggestion | null =
    options.suggestion === true ? { scope: "agent", key: "mason", kind: "raise", name: "Mason", number: 150_000, suggested: 200_000, per: "day", count: 7, well: null, usual: 155_000, most: 170_000 } : null;

  const limits = (): FixtureAnswer => {
    if (limitsFailing) return { status: 500, body: { error: "store_unreadable" } };
    const all = ROSTER.map((a): TokenLimit => {
      const number = a.tokens_per_day;
      return { scope: "agent", key: a.id, name: a.display_name, number, choice: number === null ? null : "wait", stop_at: null, learned: suggestion?.key === a.id ? 5 : 0, learns_from: 5 };
    });
    return { status: 200, body: { limits: all, notices: [], suggestion } satisfies TokenLimitsResponse };
  };

  const usage = async (req: FixtureRequest): Promise<FixtureAnswer> => {
    usageReads.push({ ...req.query });
    if (hold !== undefined) await hold;
    if (failing) return { status: 500, body: { error: "store_unreadable" } };
    const days = Number(req.query.days ?? 7);
    const oldest = dayOf(days - 1);
    const inWindow = rows.filter((r) => r.day >= oldest);
    return { status: 200, body: { rows: inWindow, limits: makeLimits(state, rows), cap_state: inUseCap ? makeInUseCap() : makeCap(state, staleCap), ...(suggestion === null ? {} : { limit_messages: 1 }), ...(unusual ? { alerts: { open: 1, burning: 0, newest: { id: alert.id, rule: alert.rule, title: alert.title, opened_at: alert.opened_at } } } : {}) } satisfies BudgetUsageResponse };
  };

  const payloadOf = (e: EventFrame): { agent?: unknown; playbook?: unknown } => (typeof e.payload === "object" && e.payload !== null ? (e.payload as { agent?: unknown; playbook?: unknown }) : {});

  const audit = (req: FixtureRequest): FixtureAnswer => {
    auditReads.push({ ...req.query });
    const q = req.query;
    const size = Number(q.limit ?? 50);
    const before = q.before === undefined ? Infinity : Number(q.before);
    const since = q.since === undefined ? -Infinity : Date.parse(q.since);
    // The filters alone count `matching`; the cursor and the page size only cut the page.
    const filtered = events
      .filter((e) => Date.parse(e.at) >= since)
      .filter((e) => q.kind === undefined || e.kind === q.kind)
      .filter((e) => q.agent === undefined || payloadOf(e).agent === q.agent)
      .filter((e) => q.playbook === undefined || payloadOf(e).playbook === q.playbook)
      .sort((a, b) => b.id - a.id);
    const page = filtered.filter((e) => e.id < before).slice(0, size);
    const last = page[page.length - 1];
    return {
      status: 200,
      body: { events: page, next_before: page.length === size && last !== undefined ? String(last.id) : null, matching: filtered.length, total: events.length } satisfies AuditResponse,
    };
  };

  const routes: Partial<Record<RouteKey, FixtureRoute>> = {
    "GET /status": () => ({ status: 200, body: cannedStatus({ cap_state: [{ account: statusAccount, provider: "subscription-token", limits: [] }] }) }),
    "GET /budget/usage": usage,
    "GET /budget/limits": limits,
    // D161: with `unusual`, one open alert; otherwise the kernel reads as one older than D161 (the section is left out,
    // so every other spec's screen is as it was).
    "GET /budget/alerts": () =>
      unusual
        ? { status: 200, body: { setting: { state: "set", checks: { every_minutes: 5, heavy_session: { p90_multiple: 3, max_tokens: 5_600_000 }, repeat_wake: { times: 3, within_minutes: 30 }, overhead_share: { percent: 50, min_tokens: 1_800_000 }, rate_spike: { multiple: 3, min_tokens_per_hour: 4_500_000 } } }, proposal: { checks: { every_minutes: 5 }, basis: [], sessions_read: 0 }, alerts: [alert], recent: [] } satisfies UsageAlertsResponse }
        : { status: 404, body: { error: "not_found" } },
    // D162: with `unusual`, the owner's repeat-wake limit is set to 5.
    "GET /automate/wake-stop": () => (unusual ? { status: 200, body: { setting: { state: "set", times: 5 } } } : { status: 404, body: { error: "not_found" } }),
    "GET /audit": audit,
    "GET /agents": () => ({ status: 200, body: { agents: ROSTER } }),
    "GET /playbooks": () => ({ status: 200, body: { playbooks: PLAYBOOKS } }),
    "GET /approvals": () => ({ status: 200, body: { approvals: [] } }),
    "GET /messages": () => ({ status: 200, body: { messages: [] } }),
    "GET /notifications": () => ({ status: 200, body: { notifications: [] } }),
  };

  // The log keeps the event with its `actor`; the feed carries none (`EventFrame`).
  const append = (event: AuditEvent): void => {
    events = [event, ...events];
    const { actor: _actor, ...frame } = event;
    kernel?.appendEvent(frame);
  };

  return {
    options: { routes },
    usageReads,
    auditReads,
    attach(started) {
      kernel = started;
    },
    holdUsage() {
      hold = new Promise<void>((resolve) => {
        release = resolve;
      });
    },
    releaseUsage() {
      release?.();
      hold = undefined;
      release = undefined;
    },
    failUsage(value) {
      failing = value;
    },
    failLimits(value) {
      limitsFailing = value;
    },
    liveUpdate() {
      const now = new Date().toISOString();
      rows = rows.map((r) => (r.day === dayOf(0) && r.agent === "mason" ? { ...r, counted_tokens: r.counted_tokens + 4_456, cache_read_tokens: r.cache_read_tokens + 120_000 } : r));
      // The rows change first, so the screen's read after the first event already sees both.
      append({ type: "event", id: FIRST_ID + 1, at: now, kind: "session_status", session_id: 44, task_id: null, payload: { agent: "mason", playbook: "review-prs", from: "running", to: "completed", reason: "result_success" }, actor: "mason" });
      append({ type: "event", id: FIRST_ID + 2, at: now, kind: "budget_limit_reached", session_id: null, task_id: null, payload: { agent: "ada", limit: 100_000 }, actor: "kernel" });
    },
    todayTokens: () => rows.filter((r) => r.day === dayOf(0)).reduce((n, r) => n + r.counted_tokens, 0),
  };
}
