// D327: what happens at a token limit: the owner's choice, the quiet message, the stop at five times, and a crash at each
// point of it. A real store, a fixed clock, no session and no model.
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { agentSettingsPath } from "../src/agents/settings.js";
import { decideApproval, listApprovals } from "../src/approvals/store.js";
import { Budget } from "../src/budget/index.js";
import type { AgentLimitsLookup } from "../src/budget/index.js";
import { clockOf } from "../src/budget/internal.js";
import { openSuggestion, recordAnswer, roundUp, suggestionFor } from "../src/budget/limit-suggestions.js";
import { allowedFrom, countLive, endedToday, holdAtStop, noteReached, numberSaved, openStop, saveChoice, savedChoice, settleStops, startNow, usedToday } from "../src/budget/token-limits.js";
import type { BrowserUse, LimitOf } from "../src/budget/token-limits.js";
import { defaultWrightSettingsJson } from "../src/brain/index.js";
import { createPlaybook, enablePlaybook, setPlaybookTokenNumber } from "../src/playbooks/store.js";
import { Store } from "../src/store/index.js";
import { migrations } from "../src/store/migrations/index.js";
import { AUTH, events, insertSession, nextUtcMidnight, result, testEnv, utcDay } from "./budget-helpers.js";
import type { TestEnv } from "./budget-helpers.js";

const DAY = "2026-10-02";
const WRIGHT: LimitOf = { scope: "agent", key: "wright" };
let env: TestEnv;
let store: Store;

const setNumber = (n: number | null): void => {
  const file = agentSettingsPath(store.dataDir, "wright");
  mkdirSync(dirname(file), { recursive: true });
  const json = JSON.parse(defaultWrightSettingsJson()) as Record<string, unknown>;
  writeFileSync(file, JSON.stringify({ ...json, model: "claude-sonnet-5-6", limits: n === null ? {} : { tokens_per_day: n } }));
};
beforeEach(() => {
  env = testEnv();
  store = env.store;
  setNumber(100);
});
afterEach(() => {
  if (store !== env.store) store.close();
  env.cleanup();
});

const clock = () => clockOf(env.deps);
const budget = (limit: number | null = 100): Budget => new Budget({ store, authProvider: AUTH, agentLimits: (): AgentLimitsLookup => ({ ok: true, ...(limit === null ? {} : { tokensPerDay: limit }) }) }, env.deps);
const ask = (kind: "start" | "resume" = "start", playbook: number | null = null) => ({ kind, agent: "wright", account: AUTH.account, provider: AUTH.id, task: null, playbook });
const spend = (n: number, fields: { session?: number; playbook?: number; day?: string } = {}): void =>
  void store.prepare("INSERT INTO budget (day, session_id, agent, playbook, model, input_tokens) VALUES (?, ?, 'wright', ?, 'haiku', ?)").run(fields.day ?? DAY, fields.session ?? null, fields.playbook === undefined ? null : String(fields.playbook), n);
const cards = () => listApprovals(store).filter((a) => a.status === "pending" && (a.payload as { source?: string }).source === "limit-stop");
const answer = (approve: boolean): void => void decideApproval(store, { id: cards()[0]!.id, decision: approve ? "once" : "deny", by: "owner" }, env.clock.at);
/** One tool call of `session` at the gate: its answer, or "held" while it waits. `turns` is how often it looks before the test gives up. */
async function call(session: number, during: (turn: number) => void = () => undefined, over: { browser?: () => BrowserUse; tool?: string } = {}): Promise<string> {
  let turn = 0;
  const said = await holdAtStop({ store, clock: clock(), ...(over.browser === undefined ? {} : { browserUse: over.browser }), wait: async () => void during(turn++) }, session, over.tool ?? "Bash", () => turn > 3);
  return said === "gone" ? "held" : said;
}
/** As after a crash: a new store on the same folder, with its sessions cut off. */
function crash(): void {
  const dataDir = store.dataDir;
  store.close();
  store = new Store({ dataDir });
  store.prepare("UPDATE sessions SET status = 'interrupted' WHERE status = 'running'").run();
}

describe("a limit that was saved before", () => {
  it("does what it did: finishes this one, then waits, with no stop at five times", async () => {
    expect(savedChoice(store, WRIGHT)).toBeNull();
    const id = insertSession(store);
    budget().observe(id, result({ haiku: { input: 700 } }));
    expect(events(store, "budget_limit_reached")).toHaveLength(1);
    expect(events(store, "token_limit_told")).toEqual([]);
    expect(budget().check(ask())).toMatchObject({ admitted: false, reason: "agent_daily_limit" });
    expect(budget().check(ask("resume"))).toMatchObject({ admitted: true });
    expect(await call(id)).toBe("go");
    expect(cards()).toEqual([]);
  });

  it("keeps its choice when its number changes, and only a first number starts at telling", () => {
    numberSaved(store, WRIGHT, 100, 200, "t");
    expect(savedChoice(store, WRIGHT)).toBeNull();
    numberSaved(store, WRIGHT, null, 200, "t");
    expect(savedChoice(store, WRIGHT)).toBe("tell");
    saveChoice(store, WRIGHT, "wait", "t");
    numberSaved(store, WRIGHT, 200, 300, "t");
    expect(savedChoice(store, WRIGHT)).toBe("wait");
    numberSaved(store, WRIGHT, 300, null, "t");
    expect(savedChoice(store, WRIGHT)).toBeNull();
  });

  it("still waits after the update, in a data folder from before it", () => {
    const dataDir = join(store.dataDir, "older");
    const old = new Store({ dataDir, migrations: migrations.slice(0, 62) });
    mkdirSync(dirname(agentSettingsPath(dataDir, "wright")), { recursive: true });
    copyFileSync(agentSettingsPath(store.dataDir, "wright"), agentSettingsPath(dataDir, "wright"));
    old.prepare("INSERT INTO playbooks (slug, name, owning_agent, intent, status, version, priority, token_limit_per_day, created_at, updated_at) VALUES ('w', 'Wrap-up', 'wright', 'x', 'enabled', 1, 'normal', 50, 't', 't')").run();
    old.prepare("INSERT INTO budget (day, agent, playbook, model, input_tokens) VALUES (?, 'wright', '1', 'haiku', 900)").run(DAY);
    const before = readFileSync(agentSettingsPath(dataDir, "wright"), "utf8");
    old.close();
    store = new Store({ dataDir });
    expect(savedChoice(store, WRIGHT)).toBeNull();
    expect(savedChoice(store, { scope: "playbook", key: "1" })).toBeNull();
    expect(budget().checkPlaybook(ask("start", 1))).toMatchObject({ admitted: false, reason: "playbook_daily_limit" });
    expect(budget().check(ask())).toMatchObject({ admitted: false, reason: "agent_daily_limit" });
    expect(budget().check(ask("resume"))).toMatchObject({ admitted: true });
    expect(cards()).toEqual([]);
    expect(readFileSync(agentSettingsPath(dataDir, "wright"), "utf8")).toBe(before);
  });

  it("starts now when the owner says so, and waits again after as much more", () => {
    spend(150);
    expect(budget().check(ask())).toMatchObject({ admitted: false });
    startNow(store, clock(), WRIGHT);
    expect(budget().check(ask())).toMatchObject({ admitted: true });
    spend(99);
    expect(budget().check(ask())).toMatchObject({ admitted: true });
    spend(1);
    expect(budget().check(ask())).toMatchObject({ admitted: false, reason: "agent_daily_limit" });
  });
});

describe("tell me and go on", () => {
  beforeEach(() => saveChoice(store, WRIGHT, "tell", "2026-10-02T09:00:00.000Z"));

  it("tells once a day, quietly, and the next one starts", async () => {
    const id = insertSession(store);
    budget().observe(id, result({ haiku: { input: 150 } }));
    budget().observe(id, result({ haiku: { input: 160 } }));
    expect(budget().check(ask())).toMatchObject({ admitted: true });
    expect(await call(id)).toBe("go");
    expect(events(store, "token_limit_told")).toHaveLength(1);
    expect(events(store, "budget_limit_reached")).toEqual([]);
    expect(events(store, "notify")).toEqual([]);
  });

  it("holds the next tool call at five times the number, asks once, and goes on where it was", async () => {
    const [a, b] = [insertSession(store), insertSession(store)];
    spend(499);
    expect(await call(a)).toBe("go");
    spend(1);
    expect(await call(a)).toBe("held");
    expect(await call(b)).toBe("held");
    expect(cards()).toHaveLength(1);
    for (const kind of ["start", "resume"] as const) expect(budget().check(ask(kind))).toMatchObject({ admitted: false, reason: "limit_stop", retryAt: null });
    expect(await call(a, (turn) => turn === 1 && answer(true))).toBe("go");
    expect(openStop(store, WRIGHT)).toBeUndefined();
    expect(allowedFrom(store, WRIGHT, DAY)).toBe(500);
    expect(await call(b)).toBe("go");
    expect(budget().check(ask())).toMatchObject({ admitted: true });
    // As much again, then it asks again.
    spend(500);
    expect(await call(a)).toBe("held");
    expect(cards()).toHaveLength(1);
  });

  it("counts what a session uses while it works, once for each answer, and drops it when the result holds it", async () => {
    const id = insertSession(store);
    const says = (mid: string, usage: object, text = ""): void => countLive(store, clock(), id, { type: "assistant", message: { id: mid, usage, content: [{ type: "text", text }] } });
    says("m1", { input_tokens: 300, cache_creation_input_tokens: 100, cache_read_input_tokens: 9_999, output_tokens: 1 });
    says("m1", { input_tokens: 300, cache_creation_input_tokens: 100, output_tokens: 1 });
    const first = usedToday(store, WRIGHT, DAY);
    expect(first).toBeGreaterThanOrEqual(401);
    expect(first).toBeLessThan(450);
    expect(await call(id)).toBe("go");
    says("m2", { input_tokens: 10, output_tokens: 1 }, "x".repeat(400));
    expect(await call(id)).toBe("held");
    budget().observe(id, result({ haiku: { input: 520 } }));
    expect(usedToday(store, WRIGHT, DAY)).toBe(520);
  });

  it("ends the work when the owner says so, and starts nothing of it until tomorrow or their press", async () => {
    const id = insertSession(store);
    spend(500);
    expect(await call(id, (turn) => turn === 0 && answer(false))).toBe("stop");
    expect(budget().check(ask())).toMatchObject({ admitted: false, reason: "limit_stop_ended", retryAt: "2026-10-03T00:00:00.000Z" });
    env.clock.at = new Date("2026-10-02T11:00:00.000Z");
    startNow(store, clock(), WRIGHT);
    expect(budget().check(ask())).toMatchObject({ admitted: true });
    env.clock.at = new Date("2026-10-03T08:00:00.000Z");
    expect(endedToday(store, WRIGHT, "2026-10-03")).toBe(false);
  });

  it("holds over midnight, over a settings file that can't be read, and over a card somebody else closed", async () => {
    const id = insertSession(store);
    spend(500);
    expect(await call(id)).toBe("held");
    env.clock.at = new Date("2026-10-03T08:00:00.000Z");
    expect(await call(id)).toBe("held");
    const file = agentSettingsPath(store.dataDir, "wright");
    const good = readFileSync(file);
    writeFileSync(file, "{");
    expect(await call(id)).toBe("held");
    writeFileSync(file, good);
    const card = cards()[0]!.id;
    store.prepare("UPDATE approvals SET status = 'denied', decided_by = 'kernel' WHERE id = ?").run(card);
    expect(await call(id)).toBe("held");
    expect(cards()).toHaveLength(1);
    expect(cards()[0]!.id).not.toBe(card);
  });

  it("is let go by a number or a choice the owner changed, not by one that is still passed", async () => {
    const id = insertSession(store);
    spend(500);
    expect(await call(id)).toBe("held");
    setNumber(90);
    expect(await call(id)).toBe("held");
    setNumber(200);
    expect(await call(id)).toBe("go");
    expect(cards()).toEqual([]);
    setNumber(100);
    expect(await call(id)).toBe("held");
    saveChoice(store, WRIGHT, "wait", "2026-10-02T10:00:00.000Z");
    expect(await call(id)).toBe("go");
  });

  it("takes only the owner's own answer", () => {
    spend(500);
    budget().check(ask());
    const card = cards()[0]!.id;
    expect(() => decideApproval(store, { id: card, decision: "once", by: "wright" }, env.clock.at)).toThrow();
    expect(() => decideApproval(store, { id: card, decision: "once", by: "owner", answeredBy: "manager" } as never, env.clock.at)).toThrow();
    expect(cards()).toHaveLength(1);
  });

  it("holds a playbook's run at the playbook's number, and no other work", async () => {
    saveChoice(store, WRIGHT, "wait", "t");
    const pb = Number(store.prepare("INSERT INTO playbooks (slug, name, owning_agent, intent, token_limit_per_day) VALUES ('a', 'A', 'wright', 'x', 10)").run().lastInsertRowid);
    saveChoice(store, { scope: "playbook", key: String(pb) }, "tell", "t");
    const [run, chat] = [insertSession(store), insertSession(store)];
    store.prepare("UPDATE sessions SET playbook = ? WHERE id = ?").run(pb, run);
    spend(50, { playbook: pb });
    expect(await call(chat)).toBe("go");
    expect(await call(run)).toBe("held");
    expect(budget().checkPlaybook(ask("start", pb))).toMatchObject({ admitted: false, reason: "limit_stop" });
    expect(budget().checkPlaybook(ask("resume", pb))).toMatchObject({ admitted: false, reason: "limit_stop" });
    expect(budget().check(ask())).toMatchObject({ admitted: true });
  });

  it("holds a web task by its own number, lets its report through, and closes the question with it", async () => {
    saveChoice(store, WRIGHT, "wait", "t");
    const id = insertSession(store);
    store.prepare("INSERT INTO browser_tasks (id, agent, session_id, task, status, model, model_by, page_limit, token_limit, pause_ms, minute_limit, started_at) VALUES (4, 'wright', ?, 'x', 'running', 'm', 'member', 1, 10, 0, 1, 't')").run(id);
    const browser = (): BrowserUse => ({ task: 4, agent: "wright", limit: 10, tokens: 50, goesOn: true });
    expect(await call(id, undefined, { browser })).toBe("held");
    expect(await call(id, undefined, { browser, tool: "mcp__kernel__kernel_look_report" })).toBe("go");
    store.prepare("UPDATE browser_tasks SET status = 'done' WHERE id = 4").run();
    settleStops(store, clock());
    expect(cards()).toEqual([]);
  });

  it("writes no question without its stop, and no stop without its question", () => {
    spend(500);
    store.prepare("CREATE TRIGGER fail_stop BEFORE INSERT ON token_limit_stops BEGIN SELECT RAISE(ABORT, 'disk'); END").run();
    expect(() => budget().check(ask())).toThrow();
    expect(cards()).toEqual([]);
    store.prepare("DROP TRIGGER fail_stop").run();
    expect(budget().check(ask())).toMatchObject({ admitted: false, reason: "limit_stop" });
    expect(cards()).toHaveLength(1);
  });
});

describe("a crash at each point", () => {
  let id: number;
  const queued = (): string[] => store.prepare<[], string>("SELECT source_ref FROM event_queue WHERE kind = 'message'").pluck().all();
  beforeEach(() => {
    saveChoice(store, WRIGHT, "tell", "t");
    id = insertSession(store);
  });

  it("while it works: what it used is still counted", () => {
    countLive(store, clock(), id, { type: "assistant", message: { id: "m", usage: { input_tokens: 500 }, content: [] } });
    crash();
    expect(usedToday(store, WRIGHT, DAY)).toBeGreaterThanOrEqual(500);
    expect(budget().check(ask("resume"))).toMatchObject({ admitted: false, reason: "limit_stop" });
  });

  it("while it is held: it stays held, with one question, and goes on after the answer", async () => {
    spend(500);
    await call(id);
    crash();
    expect(budget().check(ask("resume"))).toMatchObject({ admitted: false, reason: "limit_stop" });
    settleStops(store, clock());
    expect(cards()).toHaveLength(1);
    answer(true);
    settleStops(store, clock());
    expect(queued()).toHaveLength(1);
    settleStops(store, clock());
    expect(queued()).toHaveLength(1);
    expect(budget().check(ask("resume"))).toMatchObject({ admitted: true });
  });

  it("between the answer and acting on it: the answer still counts", async () => {
    spend(500);
    await call(id);
    answer(true);
    crash();
    settleStops(store, clock());
    expect(openStop(store, WRIGHT)).toBeUndefined();
    expect(queued()).toHaveLength(1);
  });

  it("after the owner ended it: it stays ended", async () => {
    spend(500);
    await call(id);
    answer(false);
    crash();
    settleStops(store, clock());
    expect(queued()).toEqual([]);
    expect(budget().check(ask("resume"))).toMatchObject({ admitted: false, reason: "limit_stop_ended" });
  });

  it("after the message: it isn't sent twice", () => {
    noteReached(store, { of: WRIGHT, day: DAY, limit: 100, used: 120, choice: "tell", session: id }, "t");
    crash();
    noteReached(store, { of: WRIGHT, day: DAY, limit: 100, used: 130, choice: "tell", session: null }, "t");
    expect(events(store, "token_limit_told")).toHaveLength(1);
  });
});

describe("suggestions", () => {
  const make = (tokens: number | null): number => createPlaybook(store, { agent: "wright", name: "Evening wrap-up", intent: "x", trigger: { kind: "cron", spec: "0 18 * * *", tz: "UTC" }, ...(tokens === null ? {} : { token_limit: tokens }) }, env.clock.at).playbook.id;
  const run = (pb: number, day: number, tokens: number, status = "done"): void =>
    void store.prepare("INSERT INTO playbook_runs (playbook, version, kind, status, tokens, started_at, ended_at) VALUES (?, 1, 'fire', ?, ?, ?, ?)").run(pb, status, tokens, `2026-09-${String(day).padStart(2, "0")}T12:00:00.000Z`, "t");

  it("says what the owner's picture says: 68,000 at most, so 80,000", () => {
    const pb = make(50_000);
    [61_000, 60_500, 61_200, 68_000, 61_000, 60_900, 61_400].forEach((n, i) => run(pb, 20 + i, n));
    expect(openSuggestion(store, env.clock.at)).toEqual({ scope: "playbook", key: String(pb), kind: "raise", name: "Evening wrap-up", number: 50_000, suggested: 80_000, per: "each", count: 7, well: 7, usual: 61_000, most: 68_000 });
  });

  it("says nothing before five, and then a first number; one runaway doesn't set it", () => {
    const pb = make(null);
    [10_000, 11_000, 10_500, 900_000].forEach((n, i) => run(pb, 20 + i, n));
    expect(openSuggestion(store, env.clock.at)).toBeUndefined();
    run(pb, 25, 10_400, "failed");
    expect(openSuggestion(store, env.clock.at)).toMatchObject({ kind: "first", number: null, suggested: 13_000, well: 4, most: 900_000 });
  });

  it("counts whole days for one that runs several times a day", () => {
    const pb = make(null);
    for (const day of [20, 21]) for (let i = 0; i < 4; i += 1) run(pb, day, 1_000);
    expect(openSuggestion(store, env.clock.at)).toBeUndefined();
    for (let i = 0; i < 4; i += 1) run(pb, 22, 1_000);
    expect(openSuggestion(store, env.clock.at)).toMatchObject({ per: "day", suggested: 5_000, count: 12 });
  });

  it("offers a lower one only when it is far too high, and never again after Keep", () => {
    const pb = make(100_000);
    for (let i = 0; i < 6; i += 1) run(pb, 20 + i, 30_000);
    expect(openSuggestion(store, env.clock.at)).toBeUndefined();
    setPlaybookTokenNumber(store, pb, 900_000, env.clock.at);
    const s = openSuggestion(store, env.clock.at)!;
    expect(s).toMatchObject({ kind: "lower", suggested: 35_000 });
    recordAnswer(store, s, "keep", env.clock.at.toISOString());
    expect(openSuggestion(store, new Date("2026-10-15T10:00:00.000Z"))).toBeUndefined();
    const later = new Date("2026-10-18T10:00:00.000Z");
    expect(suggestionFor(store, { scope: "playbook", key: String(pb) }, later)).toBeDefined();
    expect(openSuggestion(store, later)).toBeUndefined();
  });

  it("rounds up to a number that is easy to read", () => {
    expect([78_200, 11_730, 35_100, 4_600, 1, 1_840_000].map(roundUp)).toEqual([80_000, 12_000, 40_000, 5_000, 1_000, 1_900_000]);
  });

  it("sets a playbook's number and leaves it switched on, at its version", () => {
    const pb = make(50_000);
    enablePlaybook(store, { id: pb, version: 1, sessionId: null, approvalId: 1, mode: "live" }, env.clock.at);
    expect(setPlaybookTokenNumber(store, pb, 80_000, env.clock.at)).toBeUndefined();
    expect(store.prepare("SELECT status, version, token_limit_per_day AS n FROM playbooks WHERE id = ?").get(pb)).toEqual({ status: "enabled", version: 1, n: 80_000 });
    expect(savedChoice(store, { scope: "playbook", key: String(pb) })).toBe("tell");
  });
});

it("uses the test's own days", () => expect(nextUtcMidnight(new Date(`${DAY}T01:00:00Z`)).toISOString()).toContain(utcDay(new Date("2026-10-03T00:00:00Z"))));
