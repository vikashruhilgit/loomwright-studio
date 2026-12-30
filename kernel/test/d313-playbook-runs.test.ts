// D313: a playbook run a crash left "running" is closed at start-up (D3), and one that failed or waits says why and when
// it tries again (D2). Rows are seeded straight into a temp store. No SDK, no model.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { playbookHistoryRoutes } from "../src/gui/playbook-history.js";
import { tasksRoutes } from "../src/gui/tasks.js";
import { closeDeadRuns } from "../src/playbooks/runs.js";
import { archivePlaybook, createPlaybook } from "../src/playbooks/store.js";
import type { SessionStatus } from "../src/sessions/types.js";
import { loopEnv } from "./loop-helpers.js";
import type { LoopEnv } from "./loop-helpers.js";

const NOW = "2026-12-30T10:00:00.000Z";
const NEXT = "2026-12-30T10:05:00.000Z";

let env: LoopEnv;
let playbook: number;

beforeEach(() => {
  env = loopEnv(NOW);
  env.store.prepare("INSERT INTO connectors (kind, status, reachable_repos_json) VALUES ('github', 'connected', '[\"o/r\"]')").run();
  playbook = make("Reviews", { kind: "poll", spec: JSON.stringify({ source: "github.pulls", repos: ["o/r"], filters: {}, interval_seconds: 300 }) });
});

afterEach(() => env.cleanup());

function make(name: string, trigger: { kind: "poll" | "cron"; spec: string; tz?: string }): number {
  const change = createPlaybook(env.store, { agent: "wright", name, intent: "Review it.", trigger, priority: "normal", model: "claude-test", ...(trigger.kind === "poll" ? { dedupe_key: ["playbook.id", "item.id"] } : {}) }, new Date(NOW));
  env.store.prepare("UPDATE playbooks SET status = 'enabled' WHERE id = ?").run(change.playbook.id);
  env.store.prepare("UPDATE triggers SET enabled = 1, next_fire_at = ? WHERE id = ?").run(NEXT, change.trigger?.id);
  return change.playbook.id;
}

function session(id: number, status: SessionStatus): number {
  env.store.prepare("INSERT INTO sessions (id, agent, status, model, pgid, started_at) VALUES (?, 'wright', ?, 'claude-test', ?, ?)").run(id, status, 2_000_000_000 + id, NOW);
  return id;
}

function run(o: { status: string; session?: number; result?: unknown; kind?: string; item?: string; playbook?: number }): number {
  return Number(
    env.store
      .prepare("INSERT INTO playbook_runs (playbook, version, kind, status, session_id, result_json, started_at, item_ref) VALUES (?, 1, ?, ?, ?, ?, ?, ?)")
      .run(o.playbook ?? playbook, o.kind ?? "fire", o.status, o.session ?? null, o.result === undefined ? null : JSON.stringify(o.result), NOW, o.item ?? null).lastInsertRowid,
  );
}

const rowOf = (id: number) => env.store.prepare<[number], { status: string; result_json: string | null; ended_at: string | null }>("SELECT status, result_json, ended_at FROM playbook_runs WHERE id = ?").get(id)!;

describe("a run left running by a crash (D3)", () => {
  it("is closed when its session has ended, and then no longer blocks Archive", () => {
    const cut = run({ status: "running", session: session(1, "interrupted") });
    const dry = run({ status: "running", kind: "dry_run", session: session(2, "interrupted") });
    const finished = run({ status: "running", session: session(3, "completed") });
    expect(() => archivePlaybook(env.store, { id: playbook }, new Date(NOW))).toThrow(/live run/);
    expect(closeDeadRuns(env.store, new Date(NOW))).toBe(3);
    expect(rowOf(cut)).toMatchObject({ status: "failed", ended_at: NOW, result_json: '{"error":"session_interrupted"}' });
    expect(rowOf(dry)).toMatchObject({ status: "failed", ended_at: NOW });
    // Its work was finished, so it is never done twice.
    expect(rowOf(finished)).toMatchObject({ status: "done", ended_at: NOW });
    expect(archivePlaybook(env.store, { id: playbook }, new Date(NOW)).changed).toBe(true);
  });

  it("stays when it waits for a free place, or when its session may still run", () => {
    const waits = run({ status: "running", result: { parked: "agent_sessions_at_once", retry_at: null } });
    const live = [session(1, "running"), session(2, "starting"), session(3, "orphaned")].map((s) => run({ status: "running", session: s }));
    expect(closeDeadRuns(env.store, new Date(NOW))).toBe(0);
    for (const id of [waits, ...live]) expect(rowOf(id).status).toBe("running");
  });
});

describe("why a run failed or waits, and when it tries again (D2)", () => {
  async function shown(id: number): Promise<Record<string, unknown>> {
    const get = playbookHistoryRoutes.find((r) => r.path === "/playbooks/:id/runs")!;
    const of = env.store.prepare<[number], number>("SELECT playbook FROM playbook_runs WHERE id = ?").pluck().get(id) as number;
    const list = await get.handler({ params: { id: String(of) }, query: {}, body: undefined, store: env.store, now: env.now });
    const row = (list.body as { runs: { id: number }[] }).runs.find((r) => r.id === id) as Record<string, unknown> & { id: number };
    const one = await tasksRoutes[1]!.handler({ params: { kind: "playbook_run", id: String(id) }, query: {}, body: undefined, store: env.store, now: env.now });
    // Both screens say the same.
    expect((one.body as { runs: unknown[] }).runs[0]).toEqual(row);
    return row;
  }

  it("an item's failed run says why and is tried again at the next check", async () => {
    expect(await shown(run({ status: "failed", item: "github:o/r#1", result: { error: "session_interrupted" } }))).toMatchObject({ why: "Studio stopped while it ran.", again: { at: NEXT, how: "check" } });
  });

  it("only the item's newest run says when", async () => {
    const old = run({ status: "failed", item: "github:o/r#1", result: { error: "session_failed" } });
    run({ status: "done", item: "github:o/r#1" });
    const row = await shown(old);
    expect(row.why).toBe("Its session ended with an error.");
    expect(row).not.toHaveProperty("again");
  });

  it("a parked run names what is missing", async () => {
    expect(await shown(run({ status: "parked", item: "github:o/r#1", result: { reason: "needs_github", missing: "connector", connector_status: null } }))).toMatchObject({ why: "GitHub isn't connected.", again: { at: NEXT, how: "check" } });
    expect(await shown(run({ status: "parked", item: "jira:x.atlassian.net/A-1", result: { reason: "needs_tracker", tracker: "jira", missing: "grant" } }))).toMatchObject({ why: "Its agent may not read Jira." });
  });

  it("a run that waits for a free place says for what, and when", async () => {
    expect(await shown(run({ status: "running", item: "github:o/r#1", result: { parked: "agent_daily_limit", retry_at: NEXT } }))).toMatchObject({ why: "Its agent reached its limit for today.", again: { at: NEXT, how: "try" } });
    expect(await shown(run({ status: "running", session: session(9, "running") }))).not.toHaveProperty("why");
  });

  it("a failed run on a schedule isn't tried again, the next one runs at its time; one run by hand isn't at all", async () => {
    const timed = make("Morning", { kind: "cron", spec: "0 8 * * *", tz: "UTC" });
    expect(await shown(run({ status: "failed", playbook: timed, result: { error: "agent_off" } }))).toMatchObject({ why: "Its agent was turned off.", again: { at: NEXT, how: "schedule" } });
    expect(await shown(run({ status: "failed", kind: "run_now", result: { error: "session_silent: the session ended without saying anything, and it did nothing" } }))).toMatchObject({ why: "It ended without saying or doing anything.", again: { at: null } });
    env.store.prepare("UPDATE playbooks SET status = 'disabled' WHERE id = ?").run(playbook);
    expect(await shown(run({ status: "failed", item: "github:o/r#2", result: { error: "session_failed" } }))).toMatchObject({ again: { at: null } });
  });

  it("an unknown reason is shown as it is, and a run with none says nothing", async () => {
    expect((await shown(run({ status: "failed", result: { error: "a_new_code: with detail" } }))).why).toBe("a_new_code: with detail");
    expect(await shown(run({ status: "failed", kind: "dry_run", result: { would_do: [], why: "the answer was cut off at the model's length limit" } }))).toMatchObject({ why: "The answer was cut off at the model's length limit." });
    expect(await shown(run({ status: "done", result: { secret: true } }))).not.toHaveProperty("why");
  });
});
