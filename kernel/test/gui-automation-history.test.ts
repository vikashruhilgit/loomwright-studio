// D326: the History of Automations. Every fire says what came of it, read from what the kernel already stores: the
// queue entry a fire made, and the run or session that entry became.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { appendEvent } from "../src/loop/internal.js";
import type { ContributedRouteResponse } from "../src/features/index.js";
import { automationHistoryRoutes } from "../src/gui/automation-history.js";
import { createPlaybook } from "../src/playbooks/store.js";
import { loopEnv } from "./loop-helpers.js";
import type { LoopEnv } from "./loop-helpers.js";

const NOW = "2026-12-31T10:00:00.000Z";
let env: LoopEnv;
let playbook: number;
let trigger: number;
beforeEach(() => {
  env = loopEnv(NOW);
  const made = createPlaybook(
    env.store,
    { agent: "wright", name: "Morning summary", intent: "Sum it up.", trigger: { kind: "cron", spec: "0 8 * * *", tz: "UTC" }, dedupe_key: ["playbook.id", "trigger.scheduled_at"], model: "claude-sonnet-5-6", token_limit: 1000, mode: "draft", by: "owner" },
    env.now(),
  );
  playbook = made.playbook.id;
  trigger = env.store.prepare<[], number>("SELECT id FROM triggers").pluck().get()!;
});
afterEach(() => env.cleanup());

const NONE = { sessionId: null, taskId: null };
const fire = (payload: Record<string, unknown> = {}, kind: "trigger_fired" | "trigger_missed" = "trigger_fired"): unknown =>
  appendEvent(env.store, kind, NONE, { trigger_id: trigger, action: "playbook", playbook: "morning-summary", playbook_id: playbook, scheduled_at: NOW, ...payload }, NOW);
const newest = (): number => env.store.prepare<[], number>("SELECT MAX(id) FROM events").pluck().get()!;
function queue(status = "done", error: string | null = null): number {
  return Number(env.store.prepare("INSERT INTO event_queue (kind, payload_json, status, last_error) VALUES ('message', '{}', ?, ?)").run(status, error).lastInsertRowid);
}
function run(queueId: number, status: string, result: unknown = null, item: string | null = null): number {
  const id = Number(
    env.store
      .prepare("INSERT INTO playbook_runs (playbook, version, kind, status, result_json, item_ref) VALUES (?, 1, 'fire', ?, ?, ?)")
      .run(playbook, status, result === null ? null : JSON.stringify(result), item).lastInsertRowid,
  );
  env.store.prepare("INSERT INTO work_steps (key, status, result_json) VALUES (?, 'done', ?)").run(`event:${queueId}:playbook-run`, JSON.stringify({ run_id: id, outcome: "start" }));
  return id;
}
function call(path: string, query: Record<string, string> = {}, params: Record<string, string> = {}): Promise<ContributedRouteResponse> {
  const route = automationHistoryRoutes.find((r) => r.path === path)!;
  return route.handler({ params, query, body: undefined, store: env.store, now: env.now, caller: { client: "app" } });
}
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const list = async (query: Record<string, string> = {}): Promise<any> => (await call("/automations/history", query)).body;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const states = async (query: Record<string, string> = {}): Promise<string[]> => (await list(query)).rows.map((r: any) => r.state);

describe("GET /automations/history", () => {
  it("says of each fire what came of it: its run, one that waits, a missed one, a notice, and one nobody kept", async () => {
    fire(); // before the queue entry was kept
    fire({ action: "notify", notification_id: 1 });
    fire({ reason: "paused" }, "trigger_missed");
    fire({ queue_id: queue("pending") });
    fire({ queue_id: queue("failed", "no agent") });
    for (const [status, result] of [["done", null], ["failed", { error: "model_unset" }], ["running", null], ["running", { parked: "paused" }], ["parked", { reason: "needs_github" }], ["skipped_duplicate", null]] as const) {
      const q = queue();
      run(q, status, result);
      fire({ queue_id: q });
    }
    expect(await states()).toEqual(["done", "waiting", "waiting", "running", "failed", "done", "failed", "waiting", "missed", "done", "unknown"]);
    const { rows } = await list({ state: "missed" });
    expect(rows).toEqual([expect.objectContaining({ kind: "trigger_missed", reason: "paused", trigger_id: trigger, name: "Morning summary", playbook: { id: playbook, slug: "morning-summary", name: "Morning summary" }, started: [] })]);
  });

  it("a poll's fire has one run per item, and only its own: another poll's items just before are not counted", async () => {
    const other = queue();
    run(other, "failed", null, "acme/other#1");
    appendEvent(env.store, "poll_item_queued", NONE, { trigger_id: trigger + 1, queue_id: other }, NOW);
    for (const [item, status] of [["acme/web#1", "done"], ["acme/web#2", "running"]] as const) {
      const q = queue();
      run(q, status, null, item);
      appendEvent(env.store, "poll_item_queued", NONE, { trigger_id: trigger, queue_id: q }, NOW);
    }
    fire({ items: 2 });
    const id = newest();
    fire({ items: 0 });
    const { rows } = await list();
    expect(rows.map((r: { state: string; count: number }) => [r.state, r.count])).toEqual([["done", 0], ["running", 2]]);
    expect(rows[1].started).toHaveLength(1);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const whole = (await call("/automations/history/:id", {}, { id: String(id) })).body as any;
    expect(whole.row.started.map((s: { run: { item_ref: string } }) => s.run.item_ref)).toEqual(["acme/web#1", "acme/web#2"]);
    expect((await list({ q: "WEB#2" })).rows.map((r: { id: number }) => r.id)).toEqual([id]);
  });

  it("a scheduled message leads to its session", async () => {
    const session = Number(env.store.prepare("INSERT INTO sessions (agent, status) VALUES ('wright', 'completed')").run().lastInsertRowid);
    const q = queue();
    env.store.prepare("INSERT INTO work_steps (key, status, result_json) VALUES (?, 'done', ?)").run(`event:${q}:start-session`, JSON.stringify({ session_id: session }));
    fire({ action: "wake_agent", playbook: undefined, playbook_id: undefined, queue_id: q });
    expect((await list()).rows[0].started).toEqual([{ kind: "session", state: "done", session, status: "completed" }]);
  });

  it("the one fire says why its run failed; a trigger that is gone keeps its row", async () => {
    const q = queue();
    run(q, "failed", { error: "model_unset" });
    fire({ queue_id: q, trigger_id: 999, playbook: "gone" });
    const id = newest();
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const { row } = (await call("/automations/history/:id", {}, { id: String(id) })).body as any;
    expect(row).toMatchObject({ trigger_id: 999, name: "gone", playbook: null, state: "failed" });
    expect(row.started[0].run.why).toBe("No model is chosen for it.");
    expect((await call("/automations/history/:id", {}, { id: "1" })).status).toBe(404);
    expect((await call("/automations/history/:id", {}, { id: "x" })).status).toBe(400);
  });

  it("pages without a gap or a repeat, and a filter that finds nothing in one look goes on from where it stopped", async () => {
    fire({ reason: "paused" }, "trigger_missed");
    for (let i = 0; i < 1_204; i += 1) fire({ action: "notify" });
    const seen: number[] = [];
    let before: string | null | undefined;
    do {
      const page = await list({ limit: "200", ...(before ? { before } : {}) });
      seen.push(...page.rows.map((r: { id: number }) => r.id));
      before = page.next_before;
    } while (before !== null);
    expect(seen).toHaveLength(1_205);
    expect(seen).toEqual([...new Set(seen)].sort((a, b) => b - a));
    const first = await list({ state: "missed" });
    expect(first.rows).toEqual([]);
    expect(first.newest).toBe(seen[0]);
    expect(first.next_before).not.toBeNull();
    const second = await list({ state: "missed", before: first.next_before });
    expect(second.rows).toHaveLength(1);
    expect(second.next_before).toBeNull();
  });

  it("one trigger's fires alone, and a bad question is refused", async () => {
    fire();
    fire({ trigger_id: trigger + 1 });
    expect((await list({ trigger: String(trigger) })).rows).toHaveLength(1);
    for (const query of [{ before: "x" }, { limit: "0" }, { state: "nope" }, { trigger: "-1" }, { q: "a".repeat(201) }]) expect((await call("/automations/history", query as unknown as Record<string, string>)).status).toBe(400);
  });
});
