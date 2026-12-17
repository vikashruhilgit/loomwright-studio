// D128: an `interrupted` session of a Loomwright run that is over leaves Parked (`../src/automate/finished-run-sessions.ts`).
//
// The live case (2026-12-17): the owner's Tasks board showed "Session #543" and "Session #546" (lw-manager, 13 Dec) as
// Parked/interrupted. Both were coordinators of run automate-2026-12-09-005520, launched by Resume (`automate-run`
// steps of queue events 14122 and 14138). 543 ended `interrupted` (`group_gone`) at 09:22Z, 546 (`kernel_shutdown`) at
// 14:15Z. The owner retired the run on 17 Dec (`automate_run_retired` at 10:16:29Z) and its run file reads
// `## Status: done`. The fixture below is those rows' shape, scrubbed: the checkout is a temp folder, the run file only
// its head, no prompts or output. On the old code nothing moved them: both stayed `interrupted`, and the board's
// `interrupted -> park` mapping kept them Parked for good.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { FINISHED_RUN_SWEEP_MS, RUN_FINISHED_REASON, finishedRunSessionsDueWork, settleFinishedRunSessions } from "../src/automate/finished-run-sessions.js";
import { AUTOMATE_RUN_KEY } from "../src/automate/run-sessions.js";
import { tasksRoutes } from "../src/gui/tasks.js";
import { Store } from "../src/store/index.js";

const RUN = "automate-2026-12-09-005520";
const NOW = new Date("2026-12-17T12:00:00.000Z");

let tmp: string;
let checkout: string;
let store: Store;

beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), "studio-d128-"));
  checkout = join(tmp, "loomwright");
  mkdirSync(join(checkout, ".supervisor", "automate"), { recursive: true });
  store = new Store({ dataDir: join(tmp, "data") });
});
afterEach(() => {
  store.close();
  rmSync(tmp, { recursive: true, force: true });
});

const event = (at: string, kind: string, session: number | null, payload: Record<string, unknown>): void => {
  store.prepare("INSERT INTO events (at, kind, actor, session_id, payload_json) VALUES (?, ?, 'kernel', ?, ?)").run(at, kind, session, JSON.stringify(payload));
};

/** A run session as the live kernel left it: launched by queue event `queue`'s `automate-run` step, then interrupted. */
function liveSession(id: number, queue: number, created: string, launch: Record<string, unknown>, interrupted: { at: string; reason: string; pgid?: number }): void {
  store
    .prepare("INSERT INTO sessions (id, agent, status, sdk_session_id, cwd, created_at, updated_at, started_at) VALUES (?, 'lw-manager', 'interrupted', ?, ?, ?, ?, ?)")
    .run(id, `sid-${id}`, checkout, created, interrupted.at, created);
  store.prepare("INSERT INTO event_queue (id, kind, payload_json, status) VALUES (?, 'message', ?, 'done')").run(queue, JSON.stringify({ agent: "lw-manager", [AUTOMATE_RUN_KEY]: launch }));
  store.prepare("INSERT INTO work_steps (key, status, result_json) VALUES (?, 'done', ?)").run(`event:${queue}:automate-run`, JSON.stringify({ session_id: id }));
  event(created, "session_status", id, { from: null, to: "starting" });
  event(created, "session_status", id, { from: "starting", to: "running" });
  event(interrupted.at, "session_status", id, { from: "running", to: "interrupted", reason: interrupted.reason, ...(interrupted.pgid === undefined ? {} : { pgid: interrupted.pgid }) });
}

const resumeOf = (runId: string) => ({
  kind: "resume",
  run_id: runId,
  coordinator_wake: 2,
  repo: "owner/loomwright",
  checkout,
  playbook: null,
  playbook_version: null,
  task: null,
  source_session: null,
  workspace_id: 3,
  started_by: "owner",
});

function runFile(runId: string, status: string): void {
  writeFileSync(
    join(checkout, ".supervisor", "automate", `${runId}.md`),
    `# Automate Run: ${runId} — all open backlog items (parallel 3)\n## Status: ${status}\n## Source\n- backlog .supervisor/requirements/_BACKLOG.md\n## Run Config\n- mode: safe | limit: 43\n- parallel: 3\n`,
  );
}

/** The live case: 543 and 546, the run file done, and (unless `retired` is false) the owner's Retire. */
function seedLiveCase(retired = true): void {
  liveSession(543, 14122, "2026-12-13T08:39:17.401Z", resumeOf(RUN), { at: "2026-12-13T09:22:00.289Z", reason: "group_gone", pgid: 22957 });
  liveSession(546, 14138, "2026-12-13T09:43:20.805Z", resumeOf(RUN), { at: "2026-12-13T14:15:49.982Z", reason: "kernel_shutdown" });
  runFile(RUN, "done");
  if (retired) event("2026-12-17T10:16:29.272Z", "automate_run_retired", null, { checkout, run_id: RUN, items: [] });
}

const statusOf = (id: number): string | undefined => store.prepare<[number], string>("SELECT status FROM sessions WHERE id = ?").pluck().get(id);
const lastStatusEvent = (id: number): Record<string, unknown> =>
  JSON.parse(store.prepare<[number], string>("SELECT payload_json FROM events WHERE kind = 'session_status' AND session_id = ? ORDER BY id DESC LIMIT 1").pluck().get(id) ?? "{}") as Record<string, unknown>;

async function boardCards(): Promise<{ kind: string; id: number; state: string; settled: unknown }[]> {
  const route = tasksRoutes.find((r) => r.path === "/tasks");
  if (route === undefined) throw new Error("no /tasks route");
  const res = await route.handler({ params: {}, query: {}, body: undefined, store, now: () => NOW });
  return (res.body as { groups: { items: { kind: string; id: number; state: string; settled: unknown }[] }[] }).groups.flatMap((g) => g.items);
}

describe("D128 live case: sessions 543 and 546 of the retired run automate-2026-12-09-005520", () => {
  it("both leave interrupted (Parked) for abandoned, each with a session_status event naming the run and why", async () => {
    seedLiveCase();
    // Before: what the old code left on the board.
    expect((await boardCards()).filter((c) => c.kind === "session").map((c) => [c.id, c.state])).toEqual([
      [546, "interrupted"],
      [543, "interrupted"],
    ]);

    expect(settleFinishedRunSessions(store, NOW)).toEqual([
      { session: 543, run_id: RUN, run: "retired" },
      { session: 546, run_id: RUN, run: "retired" },
    ]);
    for (const id of [543, 546]) {
      expect(statusOf(id)).toBe("abandoned");
      expect(lastStatusEvent(id)).toEqual({ from: "interrupted", to: "abandoned", reason: RUN_FINISHED_REASON, by: "kernel", run_id: RUN, run: "retired" });
      const row = store.prepare<[number], { ended_at: string | null; updated_at: string }>("SELECT ended_at, updated_at FROM sessions WHERE id = ?").get(id);
      expect(row).toEqual({ ended_at: NOW.toISOString(), updated_at: NOW.toISOString() });
    }
    // The board serves them abandoned (the app's Done column), with why.
    const cards = (await boardCards()).filter((c) => c.kind === "session");
    expect(cards.map((c) => [c.id, c.state])).toEqual([
      [546, "abandoned"],
      [543, "abandoned"],
    ]);
    for (const c of cards) expect(c.settled).toEqual({ reason: "run_finished", by: "kernel", run_id: RUN, run: "retired" });

    // A second pass settles nothing more and writes nothing.
    const events = store.prepare<[], number>("SELECT count(*) FROM events").pluck().get();
    expect(settleFinishedRunSessions(store, NOW)).toEqual([]);
    expect(store.prepare<[], number>("SELECT count(*) FROM events").pluck().get()).toBe(events);
  });

  it("without the Retire record, the run file's `## Status: done` alone settles them (run: done)", () => {
    seedLiveCase(false);
    expect(settleFinishedRunSessions(store, NOW).map((s) => [s.session, s.run])).toEqual([
      [543, "done"],
      [546, "done"],
    ]);
  });

  it("a run file that is gone from an existing checkout settles them (run: no_run)", () => {
    liveSession(543, 14122, "2026-12-13T08:39:17.401Z", resumeOf(RUN), { at: "2026-12-13T09:22:00.289Z", reason: "group_gone" });
    expect(settleFinishedRunSessions(store, NOW)).toEqual([{ session: 543, run_id: RUN, run: "no_run" }]);
  });
});

describe("D128: what stays Parked", () => {
  it("a session of a run still running or paused stays interrupted: a Resume of it still means something", () => {
    liveSession(600, 1, "2026-12-13T08:00:00.000Z", resumeOf("automate-2026-12-13-000001"), { at: "2026-12-13T09:00:00.000Z", reason: "kernel_shutdown" });
    liveSession(601, 2, "2026-12-13T08:00:00.000Z", resumeOf("automate-2026-12-13-000002"), { at: "2026-12-13T09:00:00.000Z", reason: "kernel_shutdown" });
    runFile("automate-2026-12-13-000001", "running");
    runFile("automate-2026-12-13-000002", "paused");
    expect(settleFinishedRunSessions(store, NOW)).toEqual([]);
    expect([statusOf(600), statusOf(601)]).toEqual(["interrupted", "interrupted"]);
  });

  it("a session with no run link (a chat, a backlog launch before its run had an id) is left for the owner's Dismiss", () => {
    store.prepare("INSERT INTO sessions (id, agent, status, cwd) VALUES (67, 'wright', 'interrupted', ?)").run(checkout);
    liveSession(602, 3, "2026-12-13T08:00:00.000Z", { kind: "backlog", backlog: ".supervisor/requirements/_BACKLOG.md", checkout }, { at: "2026-12-13T09:00:00.000Z", reason: "group_gone" });
    expect(settleFinishedRunSessions(store, NOW)).toEqual([]);
    expect([statusOf(67), statusOf(602)]).toEqual(["interrupted", "interrupted"]);
  });

  it("a checkout that is gone, or a run state that can't be read, settles nothing (fail closed)", () => {
    liveSession(543, 14122, "2026-12-13T08:39:17.401Z", resumeOf(RUN), { at: "2026-12-13T09:22:00.289Z", reason: "group_gone" });
    expect(settleFinishedRunSessions(store, NOW, () => ({ ok: false, reason: "run_folder_unreadable" }))).toEqual([]);
    rmSync(checkout, { recursive: true, force: true });
    expect(settleFinishedRunSessions(store, NOW)).toEqual([]);
    expect(statusOf(543)).toBe("interrupted");
  });

  it("only an interrupted row moves: a session a Resume took (starting) or one already ended is never touched", () => {
    seedLiveCase();
    store.prepare("UPDATE sessions SET status = 'starting' WHERE id = 543").run();
    store.prepare("UPDATE sessions SET status = 'completed' WHERE id = 546").run();
    expect(settleFinishedRunSessions(store, NOW)).toEqual([]);
    expect([statusOf(543), statusOf(546)]).toEqual(["starting", "completed"]);
  });

  it("a parallel run's coordinator with only a lane_runs link is matched by it", () => {
    store.prepare("INSERT INTO sessions (id, agent, status, cwd) VALUES (730, 'lw-manager', 'interrupted', ?)").run(checkout);
    store
      .prepare("INSERT INTO lane_runs (checkout, parent_run_id, coordinator_session, agent, owner_command, linked_at) VALUES (?, ?, 730, 'lw-manager', '/loomwright:automate --resume x', '2026-12-17T09:29:57.875Z')")
      .run(checkout, RUN);
    runFile(RUN, "done");
    expect(settleFinishedRunSessions(store, NOW)).toEqual([{ session: 730, run_id: RUN, run: "done" }]);
  });
});

describe("D128: the due work", () => {
  it("runs at most once a minute per store", async () => {
    seedLiveCase();
    const at = (ms: number) => () => new Date(NOW.getTime() + ms);
    await finishedRunSessionsDueWork({ store, now: at(0) });
    expect(statusOf(543)).toBe("abandoned");
    liveSession(700, 9000, "2026-12-13T08:00:00.000Z", resumeOf(RUN), { at: "2026-12-13T09:00:00.000Z", reason: "group_gone" });
    await finishedRunSessionsDueWork({ store, now: at(FINISHED_RUN_SWEEP_MS - 1) });
    expect(statusOf(700)).toBe("interrupted");
    await finishedRunSessionsDueWork({ store, now: at(FINISHED_RUN_SWEEP_MS) });
    expect(statusOf(700)).toBe("abandoned");
  });
});
