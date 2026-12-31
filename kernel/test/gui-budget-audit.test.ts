// Phase 7 item 07: the `gui` feature's `budget-audit` part. `GET /budget/usage`
// and `GET /audit` against a real store, through a real API server (so the
// query string is parsed as in the daemon). Never the SDK or a model.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { startApiServer } from "../src/api/index.js";
import type { ApiServer } from "../src/api/index.js";
import { activeParks, localDay } from "../src/budget/internal.js";
import { saveChoice } from "../src/budget/token-limits.js";
import { PHASE1_RESERVED, SHIPPED_CONTRIBUTIONS, mergeContributions } from "../src/features/index.js";
import type { AuthControl } from "../src/auth/choice.js";
import { unifiedWindowsOf } from "../src/gui/budget-audit.js";
import { GUI_PARTS, budgetAuditPart, budgetAuditRoutes } from "../src/gui/index.js";
import { appendEvent } from "../src/loop/internal.js";
import { loopEnv } from "./loop-helpers.js";
import type { LoopEnv } from "./loop-helpers.js";
import { stubProvider, unexpectedAbandon } from "./session-fakes.js";

const TOKEN = "0123456789abcdef".repeat(4);
const NOW = "2026-10-14T12:00:00.000Z";

let env: LoopEnv;
let server: ApiServer;

beforeEach(async () => {
  env = loopEnv(NOW);
  server = await startApiServer(
    {
      store: env.store,
      sessions: { stopAll: async () => [], abandonSession: unexpectedAbandon },
      loop: { start: () => {}, stop: async () => {} },
      authProviders: [stubProvider()],
      token: TOKEN,
      routes: mergeContributions(SHIPPED_CONTRIBUTIONS, PHASE1_RESERVED).routes,
    },
    { now: () => env.now() },
  );
});

afterEach(async () => {
  await server.close();
  env.cleanup();
});

async function get(path: string): Promise<{ status: number; body: any }> {
  const res = await fetch(`http://127.0.0.1:${server.port}${path}`, { headers: { Authorization: `Bearer ${TOKEN}` } });
  return { status: res.status, body: await res.json() };
}

/** The host's local day `n` days before the clock's today, as the route computes it. */
function dayAgo(n: number): string {
  const now = env.now();
  return localDay(new Date(now.getFullYear(), now.getMonth(), now.getDate() - n));
}

function playbook(slug: string, limit: number | null = null): number {
  return Number(
    env.store
      .prepare("INSERT INTO playbooks (slug, name, owning_agent, intent, token_limit_per_day) VALUES (?, ?, 'wright', 'do it', ?)")
      .run(slug, slug, limit).lastInsertRowid,
  );
}

function session(agent: string, status: string, playbookId: number | null = null): number {
  return Number(env.store.prepare("INSERT INTO sessions (agent, status, playbook) VALUES (?, ?, ?)").run(agent, status, playbookId).lastInsertRowid);
}

interface Spend {
  readonly day: string;
  readonly agent: string | null;
  readonly playbook?: string | null;
  readonly input?: number;
  readonly output?: number;
  readonly cacheWrite?: number;
  readonly cacheRead?: number;
  readonly cost?: number | null;
}

function spend(s: Spend): void {
  env.store
    .prepare(
      "INSERT INTO budget (day, agent, playbook, model, input_tokens, output_tokens, cache_write_tokens, cache_read_tokens, cost_usd) VALUES (?, ?, ?, 'm', ?, ?, ?, ?, ?)",
    )
    .run(s.day, s.agent, s.playbook ?? null, s.input ?? 0, s.output ?? 0, s.cacheWrite ?? 0, s.cacheRead ?? 0, s.cost ?? null);
}

/** Write `<dataDir>/config/agents/<id>.json`. */
function writeSettings(id: string, extra: Record<string, unknown>): void {
  const file = join(env.dataDir, "config", "agents", `${id}.json`);
  mkdirSync(join(file, ".."), { recursive: true });
  writeFileSync(file, `${JSON.stringify({ model: "claude-haiku-4-5", permission_mode: "default", tool_policy: { allowedTools: [], allowedBashPrefixes: [] }, ...extra }, null, 2)}\n`);
}

function crewMember(id: string): void {
  env.store
    .prepare("INSERT INTO agents (id, display_name, avatar_shape, avatar_hue, created_by, charter_json) VALUES (?, ?, 'crab', 'crew-teal', 'owner', '{}')")
    .run(id, id);
}

/** D143: a stored window's `unifiedWindows` JSON, as the cap tracker writes it from an event. */
function unified(account: string, type: string, json: string): void {
  env.store.prepare("UPDATE cap_state SET unified_windows_json = ? WHERE account = ? AND rate_limit_type = ?").run(json, account, type);
}

/** A stored cap window; `updatedAt` is when the kernel last recorded it (the table's default clock when omitted). */
function cap(account: string, type: string, status: string, resetsAt: string | null, utilization: number | null, source: string | null, updatedAt?: string): void {
  env.store
    .prepare("INSERT INTO cap_state (account, rate_limit_type, status, resets_at, utilization, reset_source, updated_at) VALUES (?, ?, ?, ?, ?, ?, coalesce(?, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')))")
    .run(account, type, status, resetsAt, utilization, source, updatedAt ?? null);
}

describe("the budget-audit part (phase 7 item 07)", () => {
  it("is the fifth gui part, holds exactly its owner routes (D166 adds Read now), and none is unauthenticated", () => {
    expect(GUI_PARTS[4]).toBe(budgetAuditPart);
    expect(budgetAuditPart.name).toBe("budget-audit");
    expect(budgetAuditPart.routes).toBe(budgetAuditRoutes);
    expect(Object.isFrozen(budgetAuditRoutes)).toBe(true);
    expect(budgetAuditRoutes.map((r) => `${r.method} ${r.path}`)).toEqual(["GET /budget/usage", "GET /audit", "POST /budget/usage/read-now"]);
    expect(budgetAuditRoutes.filter((r) => r.unauthenticated === true)).toEqual([]);
  });

  it("needs the API token", async () => {
    for (const path of ["/budget/usage", "/audit"]) {
      expect((await fetch(`http://127.0.0.1:${server.port}${path}`)).status).toBe(401);
    }
  });
});

describe("GET /budget/usage: rows", () => {
  function seed(): void {
    const review = playbook("review");
    const triage = playbook("triage");
    const today = dayAgo(0);
    // today, Wright, review: two rows that group together
    spend({ day: today, agent: "wright", playbook: String(review), input: 100, output: 50, cacheWrite: 10, cacheRead: 1_000, cost: 0.5 });
    spend({ day: today, agent: "wright", playbook: String(review), input: 30, output: 10, cacheRead: 5 });
    // today, scout, outside any playbook, no cost recorded
    spend({ day: today, agent: "scout", input: 5 });
    // yesterday: a playbook that exists, and a stored playbook that names none
    spend({ day: dayAgo(1), agent: "wright", playbook: String(triage), input: 7 });
    spend({ day: dayAgo(1), agent: "wright", playbook: "999", output: 3, cost: 0.25 });
    spend({ day: dayAgo(2), agent: "scout", input: 11 });
    // three days ago: outside a 3-day window
    spend({ day: dayAgo(3), agent: "wright", input: 9_000 });
  }

  it("groups by day, agent and playbook, newest day first, counting per D26", async () => {
    seed();
    const { status, body } = await get("/budget/usage?days=3");
    expect(status).toBe(200);
    expect(body.rows).toEqual([
      // agent NULLs would sort first; within a day by agent, then playbook
      { day: dayAgo(0), agent: "scout", playbook: null, counted_tokens: 5, cache_read_tokens: 0, cost_estimate_usd: null },
      // 100 + 50 + 10 and 30 + 10: cache reads (1005) are reported beside, never added
      { day: dayAgo(0), agent: "wright", playbook: "review", counted_tokens: 200, cache_read_tokens: 1_005, cost_estimate_usd: 0.5 },
      { day: dayAgo(1), agent: "wright", playbook: "999", counted_tokens: 3, cache_read_tokens: 0, cost_estimate_usd: 0.25 },
      { day: dayAgo(1), agent: "wright", playbook: "triage", counted_tokens: 7, cache_read_tokens: 0, cost_estimate_usd: null },
      { day: dayAgo(2), agent: "scout", playbook: null, counted_tokens: 11, cache_read_tokens: 0, cost_estimate_usd: null },
    ]);
  });

  it("leaves out a row older than the window and takes it back as the window grows", async () => {
    seed();
    const days = async (n: string): Promise<string[]> => [...new Set<string>((await get(`/budget/usage?days=${n}`)).body.rows.map((r: { day: string }) => r.day))];
    expect(await days("1")).toEqual([dayAgo(0)]);
    expect(await days("3")).toEqual([dayAgo(0), dayAgo(1), dayAgo(2)]);
    expect(await days("4")).toEqual([dayAgo(0), dayAgo(1), dayAgo(2), dayAgo(3)]);
    // default 7 days
    expect((await get("/budget/usage")).body.rows).toHaveLength(6);
  });

  it("keeps the day totals equal to the budget rows, the unknown-playbook row included", async () => {
    seed();
    const { body } = await get("/budget/usage?days=90");
    const total = (body.rows as { counted_tokens: number }[]).reduce((sum, r) => sum + r.counted_tokens, 0);
    const stored = env.store.prepare<[], number>("SELECT SUM(counted_tokens) FROM budget").pluck().get();
    expect(total).toBe(stored);
  });

  it("answers the cost estimate as null only when every cost in the group is null", async () => {
    const today = dayAgo(0);
    spend({ day: today, agent: "wright", input: 1 });
    spend({ day: today, agent: "wright", input: 1 });
    expect((await get("/budget/usage")).body.rows[0].cost_estimate_usd).toBeNull();
    spend({ day: today, agent: "wright", input: 1, cost: 0 });
    expect((await get("/budget/usage")).body.rows[0].cost_estimate_usd).toBe(0);
  });

  it("sorts a row with no agent first", async () => {
    spend({ day: dayAgo(0), agent: "wright", input: 1 });
    spend({ day: dayAgo(0), agent: null, input: 2 });
    expect((await get("/budget/usage")).body.rows.map((r: { agent: string | null }) => r.agent)).toEqual([null, "wright"]);
  });

  it.each(["0", "91", "x", "1.5", "-1", "", "01", "1e1", "9999999999999999999999"])("refuses days=%j with 400 invalid_days", async (days) => {
    expect(await get(`/budget/usage?days=${days}`)).toEqual({ status: 400, body: { error: "invalid_days" } });
  });

  it("accepts the ends of the range", async () => {
    expect((await get("/budget/usage?days=1")).status).toBe(200);
    expect((await get("/budget/usage?days=90")).status).toBe(200);
  });

  it("answers empty rows and only Wright's limit on an empty store", async () => {
    const { status, body } = await get("/budget/usage");
    expect(status).toBe(200);
    expect(body.rows).toEqual([]);
    expect(body.cap_state).toEqual([]);
    expect(body.limits).toEqual([{ scope: "agent", id: "wright", tokens_today: 0, tokens_per_day: null, sessions_running: 0, sessions_at_once: null }]);
  });

  it("writes nothing", async () => {
    seed();
    const before = env.store.prepare<[], number>("SELECT (SELECT COUNT(*) FROM budget) + (SELECT COUNT(*) FROM events) + (SELECT COUNT(*) FROM sessions)").pluck().get();
    await get("/budget/usage?days=30");
    await get("/audit");
    expect(env.store.prepare<[], number>("SELECT (SELECT COUNT(*) FROM budget) + (SELECT COUNT(*) FROM events) + (SELECT COUNT(*) FROM sessions)").pluck().get()).toBe(before);
  });
});

describe("GET /budget/usage: limits", () => {
  it("says which agent goes on past its number, and never of one that waits (D327)", async () => {
    writeSettings("wright", { limits: { tokens_per_day: 200 } });
    spend({ day: dayAgo(0), agent: "wright", input: 250 });
    expect((await get("/budget/usage")).body.limits[0].goes_on).toBeUndefined();
    saveChoice(env.store, { scope: "agent", key: "wright" }, "tell", "t");
    expect((await get("/budget/usage")).body.limits[0].goes_on).toBe(true);
  });

  it("reports an agent at its daily limit with tokens_today equal to tokens_per_day", async () => {
    writeSettings("wright", { limits: { tokens_per_day: 200, sessions_at_once: 2 } });
    spend({ day: dayAgo(0), agent: "wright", input: 150, output: 40, cacheWrite: 10, cacheRead: 9_999 });
    spend({ day: dayAgo(1), agent: "wright", input: 5_000 }); // yesterday never counts toward today
    session("wright", "running");
    session("wright", "completed");
    const { body } = await get("/budget/usage");
    expect(body.limits[0]).toEqual({ scope: "agent", id: "wright", tokens_today: 200, tokens_per_day: 200, sessions_running: 1, sessions_at_once: 2 });
  });

  it("lists Wright first, then the members in id order, then the playbooks in id order", async () => {
    crewMember("mason");
    crewMember("ada");
    writeSettings("ada", { limits: { tokens_per_day: 1_000 } });
    playbook("zeta");
    playbook("alpha");
    const { body } = await get("/budget/usage");
    expect(body.limits.map((l: { scope: string; id: string }) => `${l.scope}:${l.id}`)).toEqual(["agent:wright", "agent:ada", "agent:mason", "playbook:zeta", "playbook:alpha"]);
    expect(body.limits[1]).toMatchObject({ id: "ada", tokens_per_day: 1_000, sessions_at_once: null });
    // an agent whose settings file is missing reads as no limit, never a throw
    expect(body.limits[2]).toMatchObject({ id: "mason", tokens_per_day: null, sessions_at_once: null });
  });

  it("reads a playbook's limit, today's counted tokens by the meter's own query, and its running sessions", async () => {
    const review = playbook("review", 150);
    const triage = playbook("triage");
    const damaged = playbook("damaged", -5);
    spend({ day: dayAgo(0), agent: "wright", playbook: String(review), input: 100, output: 50, cacheRead: 77 });
    spend({ day: dayAgo(1), agent: "wright", playbook: String(review), input: 400 });
    spend({ day: dayAgo(0), agent: "wright", playbook: String(triage), input: 5 });
    session("wright", "running", review);
    session("wright", "starting", review);
    session("wright", "completed", review);
    session("wright", "running", triage);
    const { body } = await get("/budget/usage");
    const playbooks = body.limits.filter((l: { scope: string }) => l.scope === "playbook");
    expect(playbooks).toEqual([
      { scope: "playbook", id: "review", tokens_today: 150, tokens_per_day: 150, sessions_running: 2, sessions_at_once: null },
      { scope: "playbook", id: "triage", tokens_today: 5, tokens_per_day: null, sessions_running: 1, sessions_at_once: null },
      // a damaged stored limit reads as none
      { scope: "playbook", id: "damaged", tokens_today: 0, tokens_per_day: null, sessions_running: 0, sessions_at_once: null },
    ]);
    expect(damaged).toBeGreaterThan(0);
  });
});

describe("GET /budget/usage: cap_state, D143's figures from unifiedWindows", () => {
  const RESET_S = Date.parse("2026-12-21T17:00:00.000Z") / 1000;

  it("fills a row's missing figure from the same window in its event's unifiedWindows, and keeps a top-level one", async () => {
    // The owner's live case (2026-12-18): an allowed seven_day row with no top-level utilization, 54% in unifiedWindows.
    cap("cli-login", "seven_day", "allowed", "2026-12-21T17:00:00.000Z", null, "event", "2026-12-17T15:32:44.544Z");
    unified("cli-login", "seven_day", JSON.stringify({ seven_day: { utilization: 0.54, resetsAt: RESET_S, status: "allowed" }, seven_day_overage_included: { utilization: 0.31, resetsAt: RESET_S } }));
    cap("old", "seven_day", "allowed_warning", "2026-11-16T17:00:00.000Z", 0.89, "event", "2026-11-16T03:07:06.659Z");
    unified("old", "seven_day", JSON.stringify({ seven_day: { utilization: 0.5 } }));
    const { body } = await get("/budget/usage");
    const byAccount = Object.fromEntries((body.cap_state as { account: string }[]).map((c) => [c.account, c])) as Record<string, any>;
    expect(byAccount["cli-login"].limits[0].utilization).toBe(0.54);
    // The event's own top-level figure wins over the window list.
    expect(byAccount.old.limits[0].utilization).toBe(0.89);
    expect(byAccount["cli-login"].windows).toEqual({
      read_at: "2026-12-17T15:32:44.544Z",
      list: [
        { rate_limit_type: "seven_day", utilization: 0.54, resets_at: "2026-12-21T17:00:00.000Z", status: "allowed" },
        { rate_limit_type: "seven_day_overage_included", utilization: 0.31, resets_at: "2026-12-21T17:00:00.000Z", status: null },
      ],
    });
  });

  it("takes the windows of the account's newest event", async () => {
    cap("acct", "five_hour", "allowed", null, null, "event", "2026-10-29T15:48:13.077Z");
    unified("acct", "five_hour", JSON.stringify({ five_hour: { utilization: 0.02 } }));
    cap("acct", "seven_day", "allowed", null, null, "event", "2026-11-16T03:07:06.659Z");
    unified("acct", "seven_day", JSON.stringify({ seven_day: { utilization: 0.89 } }));
    const { body } = await get("/budget/usage");
    expect(body.cap_state[0].windows).toEqual({ read_at: "2026-11-16T03:07:06.659Z", list: [{ rate_limit_type: "seven_day", utilization: 0.89, resets_at: null, status: null }] });
  });

  it("reads untrusted window data field by field: bad JSON, odd ids and out-of-range figures read as nothing", async () => {
    expect(unifiedWindowsOf(null)).toEqual([]);
    expect(unifiedWindowsOf("{not json")).toEqual([]);
    expect(unifiedWindowsOf("[1,2]")).toEqual([]);
    expect(
      unifiedWindowsOf(JSON.stringify({ "Bad Id": { utilization: 0.1 }, five_hour: { utilization: 7, resetsAt: "soon", status: "<b>" }, seven_day: "x" })),
    ).toEqual([{ rate_limit_type: "five_hour", utilization: null, resets_at: null, status: null }]);
  });

  it("marks an account in use when this kernel's sessions or Loomwright's runs use it, and not otherwise", async () => {
    cap("cli-login", "seven_day", "allowed", null, 0.5, "event");
    cap("api-key", "five_hour", "allowed", null, 0.1, "event");
    cap("subscription-token", "seven_day", "allowed_warning", null, 0.89, "event");
    const route = budgetAuditRoutes.find((r) => r.method === "GET" && r.path === "/budget/usage");
    const answer = await route?.handler({
      params: {},
      query: {},
      body: undefined,
      store: env.store,
      now: () => env.now(),
      auth: { inUse: "api-key", runsInUse: "cli-login" } as unknown as AuthControl,
    });
    const inUse = Object.fromEntries((answer?.body as { cap_state: { account: string; in_use: boolean | null }[] }).cap_state.map((c) => [c.account, c.in_use]));
    expect(inUse).toEqual({ "api-key": true, "cli-login": true, "subscription-token": false });
  });

  it("an absent runsInUse is unknown, so no account is marked not in use", async () => {
    cap("cli-login", "seven_day", "allowed", null, 0.5, "event");
    cap("api-key", "five_hour", "allowed", null, 0.1, "event");
    const route = budgetAuditRoutes.find((r) => r.method === "GET" && r.path === "/budget/usage");
    const answer = await route?.handler({ params: {}, query: {}, body: undefined, store: env.store, now: () => env.now(), auth: { inUse: "api-key" } as unknown as AuthControl });
    const inUse = Object.fromEntries((answer?.body as { cap_state: { account: string; in_use: boolean | null }[] }).cap_state.map((c) => [c.account, c.in_use]));
    expect(inUse).toEqual({ "api-key": null, "cli-login": null });
  });
});

describe("GET /budget/usage: cap_state", () => {
  it("groups the stored windows by provider, with every field as stored", async () => {
    cap("stub-provider", "seven_day", "allowed_warning", "2026-10-20T00:00:00.000Z", 0.85, "event", "2026-10-14T11:30:00.000Z");
    cap("stub-provider", "five_hour", "allowed", "2026-10-14T15:00:00.000Z", 0.4, "event", "2026-10-14T11:45:00.000Z");
    cap("other-provider", "five_hour", "rejected", "2026-10-14T13:00:00.000Z", null, "recheck", "2026-10-14T11:50:00.000Z");
    const { body } = await get("/budget/usage");
    expect(body.cap_state).toEqual([
      {
        account: "other-provider",
        provider: "other-provider",
        in_use: null,
        windows: null,
        limits: [{ rate_limit_type: "five_hour", status: "rejected", resets_at: "2026-10-14T13:00:00.000Z", utilization: null, reset_source: "recheck", updated_at: "2026-10-14T11:50:00.000Z" }],
      },
      {
        account: "stub-provider",
        provider: "stub-provider",
        in_use: null,
        windows: null,
        limits: [
          { rate_limit_type: "five_hour", status: "allowed", resets_at: "2026-10-14T15:00:00.000Z", utilization: 0.4, reset_source: "event", updated_at: "2026-10-14T11:45:00.000Z" },
          { rate_limit_type: "seven_day", status: "allowed_warning", resets_at: "2026-10-20T00:00:00.000Z", utilization: 0.85, reset_source: "event", updated_at: "2026-10-14T11:30:00.000Z" },
        ],
      },
    ]);
  });

  it("answers the same windows GET /status does (labels and updated_at aside)", async () => {
    cap("stub-provider", "five_hour", "allowed", "2026-10-14T15:00:00.000Z", 0.4, "event");
    type Window = Record<string, unknown>;
    const status = (await get("/status")).body.cap_state as { provider: string; limits: Window[] }[];
    const usage = (await get("/budget/usage")).body.cap_state as { provider: string; limits: Window[] }[];
    // `updated_at` is the budget route's own extra field: `GET /status` carries none.
    const withoutUpdatedAt = (limits: Window[]): Window[] => limits.map(({ updated_at: _updatedAt, ...rest }) => rest);
    expect(usage.map((c) => ({ provider: c.provider, limits: withoutUpdatedAt(c.limits) }))).toEqual(
      status.map((c) => ({ provider: c.provider, limits: withoutUpdatedAt(c.limits) })),
    );
  });

  it("carries each window's updated_at: when the kernel last recorded it", async () => {
    cap("stub-provider", "five_hour", "allowed", "2026-10-14T15:00:00.000Z", 0.4, "event", "2026-10-14T09:15:00.000Z");
    cap("stub-provider", "seven_day", "allowed_warning", "2026-10-20T00:00:00.000Z", 0.85, "event", "2026-10-13T08:00:00.000Z");
    const windows = (await get("/budget/usage")).body.cap_state[0].limits as { rate_limit_type: string; updated_at: string }[];
    expect(windows.map((w) => [w.rate_limit_type, w.updated_at])).toEqual([
      ["five_hour", "2026-10-14T09:15:00.000Z"],
      ["seven_day", "2026-10-13T08:00:00.000Z"],
    ]);
  });

  it("leaves an expired allowed_warning with its stored status and updated_at, and it is not a park", async () => {
    // The clock is 2026-10-14T12:00Z. Both windows are `allowed_warning`: one over (reset passed), one still ahead.
    cap("stub-provider", "seven_day", "allowed_warning", "2026-10-12T00:30:00.000Z", 0.85, "event", "2026-10-11T22:00:00.000Z");
    cap("stub-provider", "five_hour", "allowed_warning", "2026-10-14T15:00:00.000Z", 0.9, "event", "2026-10-14T11:00:00.000Z");
    const windows = (await get("/budget/usage")).body.cap_state[0].limits as { rate_limit_type: string; status: string; resets_at: string; updated_at: string }[];
    expect(windows.find((w) => w.rate_limit_type === "seven_day")).toMatchObject({
      status: "allowed_warning",
      resets_at: "2026-10-12T00:30:00.000Z",
      updated_at: "2026-10-11T22:00:00.000Z",
    });
    // Neither an expired nor an unexpired allowed_warning parks admission: only a `rejected` row does.
    expect(activeParks(env.store, "stub-provider", NOW)).toEqual([]);
    // A rejected row with the reset still ahead does park, so the empty answer above is the status clause at work.
    cap("stub-provider", "opus", "rejected", "2026-10-14T13:00:00.000Z", null, "event");
    expect(activeParks(env.store, "stub-provider", NOW).map((p) => p.rate_limit_type)).toEqual(["opus"]);
    // And a rejected window whose reset has passed is over too.
    expect(activeParks(env.store, "stub-provider", "2026-10-14T13:00:00.001Z")).toEqual([]);
  });
});

// ---- GET /audit --------------------------------------------------------------------

interface Seeded {
  readonly [name: string]: number;
}

/** Seven events across a week, linked to sessions or naming agent and playbook only in the payload; one with a payload that is not JSON. */
function seedEvents(): Seeded {
  const review = playbook("review");
  const triage = playbook("triage");
  const s1 = session("wright", "completed", review);
  const s2 = session("scout", "completed", triage);
  const s3 = session("scout", "completed");
  const add = (kind: string, at: string, sessionId: number | null, payload: unknown): number => {
    appendEvent(env.store, kind, { taskId: null, sessionId }, payload as Record<string, unknown>, at);
    return env.store.prepare<[], number>("SELECT max(id) FROM events").pluck().get() as number;
  };
  const e1 = add("notify", "2026-10-08T09:00:00.000Z", s1, { text: "one" });
  const e2 = add("budget_limit_reached", "2026-10-09T09:00:00.000Z", null, { agent: "scout" });
  const e3 = add("admission_refused", "2026-10-10T09:00:00.000Z", s2, { reason: "agent_daily_limit" });
  const e4 = add("admission_refused", "2026-10-11T09:00:00.000Z", null, { playbook: review });
  const e5 = add("notify", "2026-10-12T09:00:00.000Z", null, { playbook: "triage" });
  const e6 = Number(
    env.store.prepare("INSERT INTO events (at, kind, actor, session_id, payload_json) VALUES ('2026-10-13T09:00:00.000Z', 'malformed_kind', 'kernel', ?, 'not json{')").run(s1).lastInsertRowid,
  );
  const e7 = add("notify", "2026-10-14T11:00:00.000Z", s3, [1, 2]);
  return { e1, e2, e3, e4, e5, e6, e7, review, triage };
}

const ids = (body: { events: { id: number }[] }): number[] => body.events.map((e) => e.id);

describe("GET /audit: filters", () => {
  it("answers every event newest first, as event frames", async () => {
    const e = seedEvents();
    const { status, body } = await get("/audit");
    expect(status).toBe(200);
    expect(ids(body)).toEqual([e.e7, e.e6, e.e5, e.e4, e.e3, e.e2, e.e1]);
    expect(body.next_before).toBeNull();
    expect(body.events.at(-1)).toEqual({ type: "event", id: e.e1, at: "2026-10-08T09:00:00.000Z", kind: "notify", session_id: 1, task_id: null, payload: { text: "one" }, actor: "wright" });
    // a payload that is not JSON is passed on as the stored text, never a throw
    expect(body.events.find((f: { id: number }) => f.id === e.e6).payload).toBe("not json{");
  });

  it("answers an empty page for an empty log", async () => {
    expect(await get("/audit")).toEqual({ status: 200, body: { events: [], next_before: null, matching: 0, total: 0 } });
  });

  it("filters by kind, exactly", async () => {
    const e = seedEvents();
    expect(ids((await get("/audit?kind=notify")).body)).toEqual([e.e7, e.e5, e.e1]);
    expect(ids((await get("/audit?kind=notif")).body)).toEqual([]);
    expect(ids((await get("/audit?kind=Notify")).body)).toEqual([]);
  });

  it("returns the malformed-payload row when it matches by kind, and still answers 200", async () => {
    const e = seedEvents();
    const { status, body } = await get("/audit?kind=malformed_kind");
    expect(status).toBe(200);
    expect(ids(body)).toEqual([e.e6]);
  });

  it("filters by agent through the event's session or the payload's agent", async () => {
    const e = seedEvents();
    // e6 and e1 are session 1's (wright); the malformed e6 matches through its session
    expect(ids((await get("/audit?agent=wright")).body)).toEqual([e.e6, e.e1]);
    // e2 names scout only in its payload; e3 and e7 are scout sessions'
    expect(ids((await get("/audit?agent=scout")).body)).toEqual([e.e7, e.e3, e.e2]);
    expect(ids((await get("/audit?agent=nobody")).body)).toEqual([]);
  });

  it("filters by playbook slug through the event's session or the payload's id or slug", async () => {
    const e = seedEvents();
    // review: session 1's e6 and e1, and e4 naming the playbook's id
    expect(ids((await get("/audit?playbook=review")).body)).toEqual([e.e6, e.e4, e.e1]);
    // triage: session 2's e3, and e5 naming the slug
    expect(ids((await get("/audit?playbook=triage")).body)).toEqual([e.e5, e.e3]);
  });

  it("answers an empty page for an unknown playbook slug, matching 0 and the real total", async () => {
    seedEvents();
    expect(await get("/audit?playbook=nope")).toEqual({ status: 200, body: { events: [], next_before: null, matching: 0, total: 7 } });
  });

  it("combines filters with AND", async () => {
    const e = seedEvents();
    expect(ids((await get("/audit?kind=admission_refused&playbook=triage")).body)).toEqual([e.e3]);
    expect(ids((await get("/audit?kind=notify&agent=scout")).body)).toEqual([e.e7]);
    expect(ids((await get("/audit?agent=wright&playbook=triage")).body)).toEqual([]);
    expect(ids((await get("/audit?agent=scout&playbook=triage&kind=admission_refused")).body)).toEqual([e.e3]);
  });

  it("filters by time, both bounds inclusive, offsets normalized", async () => {
    const e = seedEvents();
    // since is e3's exact instant and until is e5's: both events are in
    expect(ids((await get("/audit?since=2026-10-10T09:00:00.000Z&until=2026-10-12T09:00:00.000Z")).body)).toEqual([e.e5, e.e4, e.e3]);
    expect(ids((await get("/audit?since=2026-10-10T09:00:00.001Z&until=2026-10-12T08:59:59.999Z")).body)).toEqual([e.e4]);
    // 11:00+02:00 is 09:00Z
    expect(ids((await get("/audit?since=2026-10-13T11:00:00%2B02:00")).body)).toEqual([e.e7, e.e6]);
    expect(ids((await get("/audit?until=2026-10-09T09:00:00Z")).body)).toEqual([e.e2, e.e1]);
    // a one-instant range
    expect(ids((await get("/audit?since=2026-10-11T09:00:00Z&until=2026-10-11T09:00:00Z")).body)).toEqual([e.e4]);
  });

  it("treats a hostile filter value as data", async () => {
    seedEvents();
    for (const q of ["kind=%27%20OR%201%3D1%20--", "agent=%27)%20OR%201%3D1%20--", "playbook=%27%20OR%201%3D1%20--"]) {
      expect(await get(`/audit?${q}`)).toEqual({ status: 200, body: { events: [], next_before: null, matching: 0, total: 7 } });
    }
  });
});

describe("GET /audit: actor", () => {
  it("names the session's agent, else you for an API-stored event, else kernel", async () => {
    const s1 = session("scout", "completed");
    const insert = (kind: string, actor: string, sessionId: number | null): number =>
      Number(env.store.prepare("INSERT INTO events (at, kind, actor, session_id, payload_json) VALUES (?, ?, ?, ?, '{}')").run(NOW, kind, actor, sessionId).lastInsertRowid);
    const viaAgent = insert("note", "kernel", s1);
    const viaApi = insert("note", "api", null);
    const viaKernel = insert("note", "kernel", null);
    // the session's agent wins over the stored actor, even for an API-stored event
    const agentOverApi = insert("note", "api", s1);
    // a session with an empty agent falls through to the stored actor
    const blank = session("", "completed");
    const blankApi = insert("note", "api", blank);
    const blankKernel = insert("note", "kernel", blank);
    const actors = new Map<number, string>((await get("/audit")).body.events.map((e: { id: number; actor: string }) => [e.id, e.actor]));
    expect(actors.get(viaAgent)).toBe("scout");
    expect(actors.get(viaApi)).toBe("you");
    expect(actors.get(viaKernel)).toBe("kernel");
    expect(actors.get(agentOverApi)).toBe("scout");
    expect(actors.get(blankApi)).toBe("you");
    expect(actors.get(blankKernel)).toBe("kernel");
  });

  it("gives every event an actor, whatever its payload", async () => {
    seedEvents();
    const { events } = (await get("/audit")).body as { events: { actor: unknown }[] };
    expect(events.every((e) => typeof e.actor === "string" && e.actor !== "")).toBe(true);
  });
});

describe("GET /audit: matching and total", () => {
  it("counts the events under the filters as matching, and every event as total", async () => {
    seedEvents();
    const all = (await get("/audit")).body;
    expect([all.matching, all.total]).toEqual([7, 7]);
    const notify = (await get("/audit?kind=notify")).body;
    expect([notify.matching, notify.total]).toEqual([3, 7]);
    const scout = (await get("/audit?agent=scout&kind=notify")).body;
    expect([scout.matching, scout.total]).toEqual([1, 7]);
    const none = (await get("/audit?kind=nope")).body;
    expect([none.matching, none.total]).toEqual([0, 7]);
    const since = (await get("/audit?since=2026-10-12T09:00:00Z")).body;
    expect([since.matching, since.total]).toEqual([3, 7]);
  });

  it("counts the whole filtered set on every page: the cursor and the limit are not counted", async () => {
    const e = seedEvents();
    const first = (await get("/audit?limit=3")).body;
    expect([ids(first).length, first.matching, first.total]).toEqual([3, 7, 7]);
    const second = (await get(`/audit?limit=3&before=${first.next_before}`)).body;
    expect(ids(second)).toEqual([e.e4, e.e3, e.e2]);
    expect([second.matching, second.total]).toEqual([7, 7]);
    const filtered = (await get("/audit?kind=notify&limit=1")).body;
    const filteredNext = (await get(`/audit?kind=notify&limit=1&before=${filtered.next_before}`)).body;
    expect([filtered.matching, filteredNext.matching, filteredNext.total]).toEqual([3, 3, 7]);
  });

  it("counts a joined-session filter once per event", async () => {
    seedEvents();
    // e1 and e6 are session 1's: the LEFT JOIN yields one row per event, so the count matches the page
    const body = (await get("/audit?agent=wright")).body;
    expect([body.events.length, body.matching]).toEqual([2, 2]);
  });
});

describe("GET /audit: paging", () => {
  it("pages newest first with next_before, neither overlapping nor skipping", async () => {
    const e = seedEvents();
    const first = (await get("/audit?limit=3")).body;
    expect(ids(first)).toEqual([e.e7, e.e6, e.e5]);
    expect(first.next_before).toBe(String(e.e5));
    const second = (await get(`/audit?limit=3&before=${first.next_before}`)).body;
    expect(ids(second)).toEqual([e.e4, e.e3, e.e2]);
    expect(second.next_before).toBe(String(e.e2));
    const third = (await get(`/audit?limit=3&before=${second.next_before}`)).body;
    expect(ids(third)).toEqual([e.e1]);
    expect(third.next_before).toBeNull();
  });

  it("pages a filtered log by the same cursor", async () => {
    const e = seedEvents();
    const first = (await get("/audit?kind=notify&limit=2")).body;
    expect(ids(first)).toEqual([e.e7, e.e5]);
    expect(first.next_before).toBe(String(e.e5));
    const second = (await get(`/audit?kind=notify&limit=2&before=${first.next_before}`)).body;
    expect(ids(second)).toEqual([e.e1]);
    expect(second.next_before).toBeNull();
  });

  it("gives a full page a cursor, and the page after it is empty with none", async () => {
    const e = seedEvents();
    const full = (await get("/audit?limit=7")).body;
    expect(ids(full)).toHaveLength(7);
    expect(full.next_before).toBe(String(e.e1));
    expect(await get(`/audit?limit=7&before=${full.next_before}`)).toEqual({ status: 200, body: { events: [], next_before: null, matching: 7, total: 7 } });
  });

  it("takes limit 1 to 200 and defaults to 50", async () => {
    for (let i = 0; i < 205; i++) appendEvent(env.store, "bulk", { taskId: null, sessionId: null }, { i }, NOW);
    expect((await get("/audit")).body.events).toHaveLength(50);
    expect((await get("/audit?limit=1")).body.events).toHaveLength(1);
    expect((await get("/audit?limit=200")).body.events).toHaveLength(200);
  });
});

describe("GET /audit: refusals", () => {
  it.each(["0", "201", "x", "-1", "1.5", "", "01"])("refuses limit=%j with 400 invalid_limit", async (limit) => {
    expect(await get(`/audit?limit=${limit}`)).toEqual({ status: 400, body: { error: "invalid_limit" } });
  });

  it.each(["0", "x", "-1", "1.5", "", "01", "99999999999999999999"])("refuses before=%j with 400 invalid_cursor", async (before) => {
    expect(await get(`/audit?before=${before}`)).toEqual({ status: 400, body: { error: "invalid_cursor" } });
  });

  it.each(["yesterday", "2026-10-10", "2026-10-10T09:00:00", "", "2026-13-40T09:00:00Z"])("refuses since=%j with 400 invalid_since", async (since) => {
    expect(await get(`/audit?since=${since}`)).toEqual({ status: 400, body: { error: "invalid_since" } });
  });

  it.each(["yesterday", "2026-10-10", "2026-10-10T09:00:00", "", "2026-13-40T09:00:00Z"])("refuses until=%j with 400 invalid_until", async (until) => {
    expect(await get(`/audit?until=${until}`)).toEqual({ status: 400, body: { error: "invalid_until" } });
  });

  it("refuses a since after until with 400 invalid_range", async () => {
    expect(await get("/audit?since=2026-10-12T00:00:00Z&until=2026-10-11T00:00:00Z")).toEqual({ status: 400, body: { error: "invalid_range" } });
    // the same instant written with an offset is not after
    expect((await get("/audit?since=2026-10-12T02:00:00%2B02:00&until=2026-10-12T00:00:00Z")).status).toBe(200);
  });

  it("refuses a bad value even when the playbook slug is unknown", async () => {
    expect((await get("/audit?playbook=nope&limit=0")).status).toBe(400);
  });
});
