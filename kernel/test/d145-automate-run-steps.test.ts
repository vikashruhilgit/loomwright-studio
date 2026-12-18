// D145: the reads that map a run session to its `automate-run` step walked every work step (62k on the owner's db,
// for 211 such steps) and parsed each row's JSON. Migration 43's partial index holds only those steps, keyed by their
// stored session id. These tests pin that each such read goes through it however many other work steps there are, and
// that the answers are unchanged.
import { rmSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { liveRunSessions } from "../src/automate/run-queue.js";
import { runRecords } from "../src/automate/run-metrics.js";
import {
  AUTOMATE_RUN_SESSION_IDS,
  AUTOMATE_RUN_STEP_WHERE,
  latestRunSessionOf,
  laterRunSessionsOf,
  runLaunchOf,
} from "../src/automate/run-sessions.js";
import { newestLoomwrightPath, runSessionLive } from "../src/gui/paused-runs.js";
import { Store } from "../src/store/index.js";
import { migrations } from "../src/store/migrations/index.js";
import { automateRunStepSessionIndex } from "../src/store/migrations/043_automate_run_step_session_index.js";
import { loopEnv } from "./loop-helpers.js";
import type { LoopEnv } from "./loop-helpers.js";

let env: LoopEnv;
let checkout: string;
beforeEach(() => {
  env = loopEnv();
  checkout = env.dataDir;
});
afterEach(() => env.cleanup());

const RUN_ID = "automate-2026-12-17-202218";

/** A done `automate-run` step for a new queue row, storing `sessionId`, and that session (running in `checkout`). */
function runStep(store: Store, sessionId: number, status = "running"): void {
  store.prepare("INSERT INTO sessions (id, agent, status, cwd, loomwright_path) VALUES (?, 'lw-manager', ?, ?, '/lw')").run(sessionId, status, checkout);
  const payload = { agent: "lw-manager", automate_run: { kind: "resume", run_id: RUN_ID, repo: "o/r", checkout } };
  const q = store.prepare("INSERT INTO event_queue (kind, payload_json, status) VALUES ('message', ?, 'done')").run(JSON.stringify(payload)).lastInsertRowid;
  store.prepare("INSERT INTO work_steps (key, status, result_json) VALUES (?, 'done', ?)").run(`event:${q}:automate-run`, JSON.stringify({ session_id: sessionId }));
}

/** Many other work steps (the owner's db: every event's steps), a malformed `automate-run` one, and a started one. */
function seedNoise(store: Store, n: number): void {
  const step = store.prepare("INSERT INTO work_steps (key, status, result_json) VALUES (?, ?, ?)");
  store.transaction(() => {
    for (let i = 0; i < n; i++) step.run(`event:${100_000 + i}:${i % 2 === 0 ? "start-session" : "notify"}`, "done", JSON.stringify({ session_id: 1 }));
    step.run("event:99998:automate-run", "done", "{not json");
    step.run("event:99999:automate-run", "started", null);
    // A key of another shape ending the same way (D122's decoy): never a run session's step.
    store.prepare("INSERT INTO sessions (id, agent, status, cwd, loomwright_path) VALUES (99, 'lw-manager', 'running', ?, '/decoy')").run(checkout);
    step.run("trigger:2:automate-run", "done", JSON.stringify({ session_id: 99 }));
  });
}

/** `store` wrapped so every statement the callee runs is recorded with its arguments. */
function recording(store: Store): { readonly spy: Store; readonly runs: { sql: string; args: unknown[] }[] } {
  const runs: { sql: string; args: unknown[] }[] = [];
  const realPrepare = store.prepare.bind(store);
  const spy = new Proxy(store, {
    get(target, key) {
      if (key !== "prepare") return Reflect.get(target, key, target) as unknown;
      return (sql: string) => {
        const wrap = <T extends object>(st: T): T =>
          new Proxy(st, {
            get(t, k) {
              const v = Reflect.get(t, k, t) as unknown;
              if (typeof v !== "function") return v;
              const fn = v as (...a: unknown[]) => unknown;
              if (k === "get" || k === "all") return (...args: unknown[]) => (runs.push({ sql, args }), fn.apply(t, args));
              if (k === "pluck") return (...args: unknown[]) => (fn.apply(t, args), wrap(t));
              return fn.bind(t);
            },
          });
        return wrap(realPrepare(sql));
      };
    },
  });
  return { spy, runs };
}

/** Every plan step on `work_steps` (alias `w`) reads migration 43's index, never the table or its key index. */
function expectIndexed(store: Store, sql: string, args: readonly unknown[]): void {
  const detail = store
    .prepare<unknown[], { detail: string }>(`EXPLAIN QUERY PLAN ${sql}`)
    .all(...args)
    .map((r) => r.detail);
  const onSteps = detail.filter((d) => /^(SCAN|SEARCH) w\b/.test(d));
  expect(onSteps.length, sql).toBeGreaterThan(0);
  for (const d of onSteps) expect(d, sql).toMatch(/^(SCAN|SEARCH) w USING (COVERING )?INDEX work_steps_automate_run_session\b/);
}

describe("D145: migration 43 indexes the automate-run steps by session", () => {
  it("sits directly below 44 (requirement_threads, the last migration) and adds a partial index over the done automate-run steps with valid JSON only", () => {
    expect([automateRunStepSessionIndex.version, automateRunStepSessionIndex.name]).toEqual([43, "automate_run_step_session_index"]);
    expect(migrations.at(-2)).toBe(automateRunStepSessionIndex);
    const sql = env.store.prepare<[], string>("SELECT sql FROM sqlite_master WHERE name = 'work_steps_automate_run_session'").pluck().get();
    expect(sql).toContain("WHERE substr(key, -13) = ':automate-run' AND substr(key, 1, 6) = 'event:' AND length(key) >= 19 AND status = 'done' AND json_valid(result_json)");
    // A malformed result is never indexed, so writing one still works.
    expect(() => env.store.prepare("INSERT INTO work_steps (key, status, result_json) VALUES ('event:1:automate-run', 'done', '{bad')").run()).not.toThrow();
  });

  it("upgrades a v42 store without touching a row, and re-runs as a no-op", () => {
    const dataDir = env.dataDir;
    env.store.close();
    rmSync(dataDir, { recursive: true, force: true });
    const v42 = new Store({ dataDir, migrations: migrations.slice(0, 42) });
    runStep(v42, 7);
    seedNoise(v42, 20);
    const ROWS = "SELECT id, key, status, result_json FROM work_steps ORDER BY id";
    const before = v42.prepare(ROWS).all();
    v42.close();
    const store = env.restart();
    expect(store.appliedMigrations().map((m) => [m.version, m.name]).slice(-2)).toEqual([[43, "automate_run_step_session_index"], [44, "requirement_threads"]]);
    expect(store.prepare(ROWS).all()).toEqual(before);
    store.prepare("DELETE FROM schema_migrations WHERE version >= 43").run();
    const rerun = env.restart();
    expect(rerun.appliedMigrations().map((m) => m.version).at(-1)).toBe(44);
    expect(rerun.prepare(ROWS).all()).toEqual(before);
  });
});

describe("D145: the session-to-run-step reads go through the index, whatever else work_steps holds", () => {
  it("each read's answer is unchanged and every statement it runs on work_steps reads the partial index", () => {
    const store = env.store;
    runStep(store, 11, "completed");
    runStep(store, 12);
    runStep(store, 13);
    seedNoise(store, 3_000);
    store.prepare("ANALYZE").run();
    const { spy, runs } = recording(store);

    const launch = runLaunchOf(spy, 12);
    expect(launch?.run).toMatchObject({ run_id: RUN_ID });
    expect(laterRunSessionsOf(spy, 11, launch as NonNullable<typeof launch>)).toEqual([12, 13]);
    expect(latestRunSessionOf(spy, checkout, RUN_ID)).toBe(13);
    expect(liveRunSessions(spy).map((s) => s.id)).toEqual([12, 13]);
    expect(runSessionLive(spy, "lw-manager", checkout)).toBe(true);
    expect(newestLoomwrightPath(spy, checkout)).toBe("/lw");
    runRecords(spy, checkout, RUN_ID);

    const onSteps = runs.filter((r) => /\bwork_steps\b/.test(r.sql));
    expect(onSteps.length).toBeGreaterThanOrEqual(7);
    for (const { sql, args } of onSteps) expectIndexed(store, sql, args);
  });

  it("the shared session-id subquery reads only the index, and its terms are the index's WHERE", () => {
    expect(AUTOMATE_RUN_STEP_WHERE).toBe("substr(w.key, -13) = ':automate-run' AND substr(w.key, 1, 6) = 'event:' AND length(w.key) >= 19 AND w.status = 'done' AND json_valid(w.result_json)");
    seedNoise(env.store, 500);
    expectIndexed(env.store, AUTOMATE_RUN_SESSION_IDS, []);
  });

  it("the key terms select exactly the keys GLOB 'event:*:automate-run' selects, short and odd keys included", () => {
    const keys = ["event:automate-run", "event::automate-run", "event:1:automate-run", "event:12:automate-run", "event:1:2:automate-run",
      "EVENT:1:automate-run", "event:1:Automate-run", "event:1automate-run", "trigger:2:automate-run", "event:1:automate-run:x", "event:", ":automate-run"];
    const step = env.store.prepare("INSERT INTO work_steps (key, status, result_json) VALUES (?, 'done', '{}')");
    for (const k of keys) step.run(k);
    const select = (where: string): string[] => env.store.prepare<[], string>(`SELECT w.key FROM work_steps w WHERE ${where} ORDER BY w.key`).pluck().all();
    const terms = AUTOMATE_RUN_STEP_WHERE.replace(/ AND w\.status.*$/, "");
    expect(select(terms)).toEqual(select("w.key GLOB 'event:*:automate-run'"));
    expect(select(terms)).toEqual(["event:12:automate-run", "event:1:2:automate-run", "event:1:automate-run", "event::automate-run"]);
    expect(select(AUTOMATE_RUN_STEP_WHERE)).not.toContain("event:automate-run");
  });
});
