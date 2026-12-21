// A parallel `/automate` run's coordinator launches its lanes and ends, releasing the run lock, while the lanes run on
// detached. Such a run is going, not stranded: it is listed as "lanes running", and nothing resumes, replies to,
// retires or discards it, or updates Loomwright under it, until its lanes settle (bug A). A lane's question notifies
// the owner once, as the coordinator's held questions do (bug B).
//
// The fixtures mirror the live run of 2026-12-08 (`automate-2026-12-08-223227`, read-only): at 23:07 its one lane L1
// had no process and one pending LP-SAVE-NOTE question (lanes running, not stranded); after the answer it parked at
// `scope_hold` with no process and no question (nothing moves it without the coordinator: since D97 parked, not stranded; Resume offered).
// Never a real Loomwright, lane process or model: `ps` and the lane script are fakes.
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { AUTOMATE_RUN_KEY } from "../src/automate/launch.js";
import { checkoutBusy } from "../src/automate/run-queue.js";
import { pausedRuns, readRunState, resumeWouldDoubleDrain, summarizeRuns } from "../src/automate/run-state.js";
import { discardAttemptRoutes } from "../src/gui/discard-attempt.js";
import { listPausedRuns, resumeRoutes } from "../src/gui/paused-runs.js";
import { ownerOf, parkedItemOf } from "../src/automate/routing.js";
import { LANE_QUESTION_NOTIFIED_EVENT, LANE_QUESTION_SOURCE, laneQuestionNotice, notifyLaneQuestions } from "../src/loomwright/lane-view.js";
import { LANE_RESUME_GRACE_MS, lanesRootOf, liveLanesOf, readLanesOf, runScript } from "../src/loomwright/lanes.js";
import type { PsRead, ScriptRun } from "../src/loomwright/lanes.js";
import { updateCheck } from "../src/loomwright/plugin-update.js";
import { enqueueEvent } from "../src/loop/index.js";
import { toolEnv, writeRunLock } from "./fixtures/loomwright-run-files/harness.js";
import type { ToolEnv } from "./fixtures/loomwright-run-files/harness.js";

const RUN = "automate-2026-12-08-223227";
const Q = "toolu_01AxtfSBAXhicxHs6VMumDT4";
const START = "Tue Dec 8 22:34:05 2026";

let env: ToolEnv;
const dir = (): string => join(env.checkout, ".supervisor", "automate");
const laneDir = (lane: string): string => join(lanesRootOf(env.checkout, RUN), lane);

function runFile(status = "running"): void {
  mkdirSync(dir(), { recursive: true });
  writeFileSync(join(dir(), `${RUN}.md`), `# Automate Run: ${RUN} — all open backlog items (parallel 3)\n## Status: ${status}\n## Run Config\n- mode: safe | limit: 43\n- parallel: 3\n## Current\n- item: null | status: null | pr: null | branch: null\n- pause_reason: null\n`);
}

/** The `.lanes` table: one row per lane, `[lane, pid, state]`. */
function table(rows: readonly (readonly [string, string, string])[]): void {
  const head = "#lane\tpath\titem\trun_id\tpid\tpid_start\tsession_id\tstate\tlast_launch_utc\tblocked_reason\n";
  const body = rows.map(([lane, pid, state]) => `${lane}\t${laneDir(lane)}\t.supervisor/requirements/${lane}.md\t${RUN}-${lane}\t${pid}\t${START}\ts-${lane}\t${state}\t2026-12-08T17:04:05Z\t-\n`).join("");
  writeFileSync(join(dir(), `${RUN}.lanes`), head + body);
}

/** A question recorded in `lane`'s inbox, answered (with the answer's mtime `answeredAgoMs` back) or not. */
function question(lane: string, id: string, answeredAgoMs?: number): void {
  const inbox = join(laneDir(lane), ".supervisor", "inbox");
  mkdirSync(join(inbox, "questions"), { recursive: true });
  mkdirSync(join(inbox, "answers"), { recursive: true });
  writeFileSync(join(inbox, "questions", `${id}.json`), "{}");
  if (answeredAgoMs !== undefined) {
    const path = join(inbox, "answers", `${id}.json`);
    writeFileSync(path, "{}");
    const t = (Date.now() - answeredAgoMs) / 1000;
    utimesSync(path, t, t);
  }
}

/** `ps` that sees `pid` as `lane`'s own `_lane-run` wrapper, started when the table says. */
const psSeeing = (pid: number, lane: string): PsRead => (p) =>
  p === pid ? { lstart: START, command: `bash /lw/scripts/automate-lanes.sh _lane-run ${laneDir(lane)} --owner-command x` } : undefined;
const psNone: PsRead = () => undefined;

beforeEach(() => {
  env = toolEnv("studio-lanes-in-flight-");
  env.store.prepare("INSERT INTO agents (id, display_name, avatar_shape, avatar_hue, status, created_by, charter_json) VALUES ('mason', 'Mason', 'crab', 'crew-teal', 'active', 'owner', '{}')").run();
  runFile();
});
afterEach(() => env.close());

describe("which lanes are in flight (liveLanesOf)", () => {
  it("reads a lane running when Loomwright's liveness proof holds, and never for a recycled pid", () => {
    table([["L1", "4242", "launched"]]);
    expect(liveLanesOf(env.checkout, RUN, psSeeing(4242, "L1"))).toEqual([{ lane: "L1", state: "running" }]);
    expect(liveLanesOf(env.checkout, RUN, (p) => (p === 4242 ? { lstart: "Mon Dec 7 01:00:00 2026", command: `automate-lanes.sh _lane-run ${laneDir("L1")} x` } : undefined))).toEqual([]);
  });

  it("reads a lane with no process and a pending question as awaiting the owner (the live run at 23:07)", () => {
    table([["L1", "56226", "launched"]]);
    question("L1", Q);
    expect(liveLanesOf(env.checkout, RUN, psNone)).toEqual([{ lane: "L1", state: "awaiting_input" }]);
  });

  it("reads a lane answered within the resume grace as resuming, and one answered before it as not in flight", () => {
    table([["L1", "56226", "launched"]]);
    question("L1", Q, 5_000);
    expect(liveLanesOf(env.checkout, RUN, psNone)).toEqual([{ lane: "L1", state: "resuming" }]);
    question("L1", Q, LANE_RESUME_GRACE_MS + 60_000);
    expect(liveLanesOf(env.checkout, RUN, psNone)).toEqual([]);
  });

  it("never counts a removed or abandoned lane, a lane parked with no question (scope_hold), or a table path outside the run", () => {
    table([["L1", "1", "removed"], ["L2", "2", "abandoned"], ["L3", "40959", "launched"]]);
    question("L1", "q1");
    question("L2", "q2");
    expect(liveLanesOf(env.checkout, RUN, psNone)).toEqual([]);
    writeFileSync(join(dir(), `${RUN}.lanes`), `L4\t/tmp/elsewhere/L4\tx.md\tr\t-\t-\t-\tlaunched\t-\t-\n`);
    expect(liveLanesOf(env.checkout, RUN, psNone)).toEqual([]);
  });

  it("counts every lane by where it stands: running (resuming included), waiting on the owner, done, abandoned, stopped", () => {
    table([["L1", "4242", "launched"], ["L2", "56226", "launched"], ["L3", "7", "launched"], ["L4", "8", "launched"], ["L5", "1", "removed"], ["L6", "2", "abandoned"]]);
    question("L2", Q);
    question("L3", "q3", 5_000);
    expect(readLanesOf(env.checkout, RUN, psSeeing(4242, "L1"))).toEqual({
      live: [
        { lane: "L1", state: "running" },
        { lane: "L2", state: "awaiting_input" },
        { lane: "L3", state: "resuming" },
      ],
      states: [
        { lane: "L1", state: "running" },
        { lane: "L2", state: "awaiting_input" },
        { lane: "L3", state: "resuming" },
        { lane: "L4", state: "stopped" },
        { lane: "L5", state: "done" },
        { lane: "L6", state: "abandoned" },
      ],
      counts: { total: 6, running: 2, waiting: 1, done: 1, closing: 0, abandoned: 1, stopped: 1 },
    });
    expect(readLanesOf(env.checkout, RUN, psNone)).toMatchObject({ counts: { running: 1, waiting: 1, stopped: 2 } });
  });

  it("is [] with no table and undefined when the table can't be read", () => {
    expect(liveLanesOf(env.checkout, RUN, psNone)).toEqual([]);
    mkdirSync(join(dir(), `${RUN}.lanes`));
    expect(liveLanesOf(env.checkout, RUN, psNone)).toBeUndefined();
  });
});

describe("a running run with lanes in flight is not stranded (bug A)", () => {
  it("lists it with its lanes, not stranded; it is live and blocks a resume, its own included", () => {
    table([["L1", "56226", "launched"]]);
    question("L1", Q);
    const read = readRunState(env.checkout, { ps: psNone });
    if (!read.ok) throw new Error(read.reason);
    expect(read.lock.held).toBe(false);
    expect(pausedRuns(read)).toEqual([
      expect.objectContaining({ run_id: RUN, stranded: false, lanes: [{ lane: "L1", state: "awaiting_input" }], lane_counts: { total: 1, running: 0, waiting: 1, done: 0, closing: 0, abandoned: 0, stopped: 0 } }),
    ]);
    expect(summarizeRuns(read)).toMatchObject({ state: "live", run_id: RUN });
    expect(resumeWouldDoubleDrain(read, RUN)).toBe(true);
  });

  it("is parked, not stranded, once no lane is in flight but one is parked (the live run after the answer: L1 at scope_hold); Resume wakes its coordinator (D97)", () => {
    table([["L1", "40959", "launched"]]);
    question("L1", Q, LANE_RESUME_GRACE_MS + 60_000);
    const read = readRunState(env.checkout, { ps: psNone });
    if (!read.ok) throw new Error(read.reason);
    expect(pausedRuns(read)).toEqual([
      expect.objectContaining({ run_id: RUN, stranded: false, lanes: [], parked_lanes: [{ lane: "L1", state: "stopped" }], lane_counts: { total: 1, running: 0, waiting: 0, done: 0, closing: 0, abandoned: 0, stopped: 1 } }),
    ]);
    expect(resumeWouldDoubleDrain(read, RUN)).toBe(false);
  });

  it("is stranded when every lane is done or abandoned: nothing of the parallel run is left but its coordinator", () => {
    table([["L1", "1", "removed"], ["L2", "2", "abandoned"]]);
    const read = readRunState(env.checkout, { ps: psNone });
    if (!read.ok) throw new Error(read.reason);
    expect(pausedRuns(read)).toEqual([expect.objectContaining({ run_id: RUN, stranded: true, lanes: [], parked_lanes: [] })]);
  });

  // Live, 2026-12-15 (`automate-2026-12-09-005520`, read-only): wave 6's L16 and L17 were converted, their own run files
  // (in each lane's folder, not beside the parent's) reading `awaiting_merge` with their PRs, and no lane process. The
  // card read the run "stranded" and the two rows "stopped" with no PR. L18 was abandoned and L1-L15 removed.
  it("reads a converted lane's own run file in its lane folder: its row and its parked state carry the file's status and PR (D97)", () => {
    table([["L15", "1", "removed"], ["L16", "6584", "launched"], ["L17", "12099", "launched"], ["L18", "63297", "abandoned"]]);
    for (const [lane, pr] of [["L16", 1193], ["L17", 1195]] as const) {
      mkdirSync(join(laneDir(lane), ".supervisor", "automate"), { recursive: true });
      writeFileSync(
        join(laneDir(lane), ".supervisor", "automate", `${RUN}-${lane}.md`),
        `# Automate Run: ${RUN}-${lane}\n## Status: paused\n## Current\n- item: .supervisor/requirements/${lane}.md | status: awaiting_merge | pr: https://github.com/vikashruhilgit/loomwright/pull/${pr} | branch: feature/${lane}\n- pause_reason: null\n`,
      );
    }
    question("L16", Q, LANE_RESUME_GRACE_MS + 60_000);
    const read = readRunState(env.checkout, { ps: psNone });
    if (!read.ok) throw new Error(read.reason);
    const [run] = pausedRuns(read);
    expect(run).toMatchObject({ run_id: RUN, stranded: false, lanes: [], parked_lanes: [{ lane: "L16", state: "awaiting_merge" }, { lane: "L17", state: "awaiting_merge" }] });
    expect(run?.lane_runs).toEqual([
      expect.objectContaining({ lane: "L15", state: "done", pr: null }),
      expect.objectContaining({ lane: "L16", state: "awaiting_merge", pr: "https://github.com/vikashruhilgit/loomwright/pull/1193" }),
      expect.objectContaining({ lane: "L17", state: "awaiting_merge", pr: "https://github.com/vikashruhilgit/loomwright/pull/1195" }),
      expect.objectContaining({ lane: "L18", state: "abandoned", pr: null }),
    ]);
    // A lane-folder file is the lane's, never a run of the checkout's own: nothing else is listed.
    expect(pausedRuns(read).map((r) => r.run_id)).toEqual([RUN]);
  });

  it("never reads a lane run file outside the run's lanes folder, or one that is not a regular file", () => {
    mkdirSync(join(env.checkout, "elsewhere", "L1", ".supervisor", "automate"), { recursive: true });
    writeFileSync(join(env.checkout, "elsewhere", "L1", ".supervisor", "automate", `${RUN}-L1.md`), `# Automate Run: x\n## Status: paused\n## Current\n- item: a | status: awaiting_merge | pr: https://github.com/o/r/pull/9 | branch: b\n`);
    writeFileSync(join(dir(), `${RUN}.lanes`), `L1\t${join(env.checkout, "elsewhere", "L1")}\tx.md\t${RUN}-L1\t-\t-\t-\tlaunched\t-\t-\n`);
    const read = readRunState(env.checkout, { ps: psNone });
    if (!read.ok) throw new Error(read.reason);
    expect(pausedRuns(read)[0]?.lane_runs).toEqual([expect.objectContaining({ lane: "L1", state: "stopped", pr: null })]);
  });

  it("a paused run's live lanes block a resume as well", () => {
    runFile("paused");
    table([["L1", "56226", "launched"]]);
    question("L1", Q);
    const read = readRunState(env.checkout, { ps: psNone });
    if (!read.ok) throw new Error(read.reason);
    expect(summarizeRuns(read).state).toBe("live");
    expect(resumeWouldDoubleDrain(read, RUN)).toBe(true);
  });

  it("fails the read closed when a run's lane table can't be read, and never reads lanes of a done run", () => {
    mkdirSync(join(dir(), `${RUN}.lanes`));
    expect(readRunState(env.checkout, { ps: psNone })).toEqual({ ok: false, reason: "lane_table_unreadable" });
    runFile("done");
    expect(readRunState(env.checkout, { ps: psNone }).ok).toBe(true);
  });

  describe("the owner's routes refuse it 409 lanes_running", () => {
    const post = async (action: "retire" | "resume" | "reply", body: Record<string, unknown> = {}) => {
      const route = resumeRoutes.find((r) => r.path === `/automate/paused-runs/:run_id/${action}`);
      return route?.handler({ params: { run_id: RUN }, query: {}, body: { agent: "mason", checkout: env.checkout, ...body }, store: env.store, now: () => new Date() } as never);
    };
    const queueSource = (): void => {
      const run = { repo: "o/r", backlog: join(env.checkout, "_BACKLOG.md"), checkout: env.checkout, playbook: env.playbook("live"), playbook_version: 1, task: null, source_session: 99 };
      const id = enqueueEvent(env.store, { kind: "message", payload: { agent: "mason", [AUTOMATE_RUN_KEY]: run } }).id;
      env.store.prepare("UPDATE event_queue SET status = 'done' WHERE id = ?").run(id);
    };

    it("lists it blocked lanes_running ahead of every other block, and Resume, Reply, Retire and Discard answer 409", async () => {
      table([["L1", "56226", "launched"]]);
      question("L1", Q);
      // A run Studio never started still reads lanes_running first: the owner sees why, not "Studio didn't start this run".
      expect(listPausedRuns(env.store).runs).toEqual([expect.objectContaining({ run_id: RUN, stranded: false, blocked: "lanes_running", lanes: [{ lane: "L1", state: "awaiting_input" }], workspace_id: null })]);
      // The card links to the lanes of the saved workspace whose folder is the checkout.
      const ws = Number(env.store.prepare("INSERT INTO saved_workspaces (path, added_at, last_used_at) VALUES (?, ?, ?)").run(env.checkout, new Date().toISOString(), new Date().toISOString()).lastInsertRowid);
      expect(listPausedRuns(env.store).runs[0]?.workspace_id).toBe(ws);
      queueSource();
      expect(listPausedRuns(env.store).runs[0]?.blocked).toBe("lanes_running");
      expect(await post("resume")).toEqual({ status: 409, body: { error: "lanes_running" } });
      // The run's own lanes don't block a reply (it reaches the run's own coordinator), but Studio started no session for it.
      expect(listPausedRuns(env.store).runs[0]?.reply_blocked).toBeNull();
      expect(await post("reply", { text: "Go on." })).toEqual({ status: 409, body: { error: "no_run_session" } });
      expect(await post("retire")).toEqual({ status: 409, body: { error: "lanes_running" } });
      const discard = discardAttemptRoutes.find((r) => r.method === "POST");
      expect(await discard?.handler({ params: { run_id: RUN }, query: {}, body: { agent: "mason", checkout: env.checkout, plan_id: "x", remote: false }, store: env.store, now: () => new Date() } as never)).toEqual({ status: 409, body: { error: "lanes_running" } });
      // Nothing was queued or recorded.
      expect(env.store.prepare("SELECT COUNT(*) FROM event_queue WHERE status = 'pending'").pluck().get()).toBe(0);
      // The queue holds a resume behind it, naming the run.
      expect(checkoutBusy(env.store, env.checkout, { kind: "resume", run_id: RUN })).toBe(`lanes_running: ${RUN} (L1 awaiting_input)`);
    });

    /** The coordinator, session 368: a resume of the run whose turn ended asking the owner how to handle a stalled lane. */
    function coordinatorEnded(status = "completed"): void {
      queueSource();
      const run = { kind: "resume", run_id: RUN, repo: "o/r", checkout: env.checkout, playbook: env.playbook("live"), playbook_version: 1, task: null, source_session: 99 };
      const q = enqueueEvent(env.store, { kind: "message", payload: { agent: "mason", [AUTOMATE_RUN_KEY]: run } }).id;
      env.store.prepare("UPDATE event_queue SET status = 'done' WHERE id = ?").run(q);
      env.store.prepare("INSERT INTO sessions (id, agent, status, cwd) VALUES (368, 'mason', ?, ?)").run(status, env.checkout);
      env.store.prepare("INSERT INTO work_steps (key, status, result_json) VALUES (?, 'done', ?)").run(`event:${q}:automate-run`, JSON.stringify({ session_id: 368 }));
      env.store.prepare("INSERT INTO session_output (session_id, seq, kind, payload_json) VALUES (368, 1, 'assistant_text', ?)").run(JSON.stringify({ text: "L2 stalled after the outage. Relaunch it, or leave it?" }));
    }
    const pendingContinues = (): unknown[] =>
      env.store.prepare<[], string>("SELECT payload_json FROM event_queue WHERE status = 'pending' AND json_extract(payload_json, '$.automate_run.kind') = 'continue'").pluck().all().map((p) => JSON.parse(p));

    it("a reply reaches the run's coordinator while its own lanes work (live, 2026-12-09 session 368); Resume still waits", async () => {
      table([["L1", "56226", "launched"]]);
      question("L1", Q);
      coordinatorEnded();
      const view = listPausedRuns(env.store).runs[0];
      expect(view).toMatchObject({ run_id: RUN, blocked: "lanes_running", reply_blocked: null, last_session: { id: 368, status: "completed", message: "L2 stalled after the outage. Relaunch it, or leave it?" } });
      expect(await post("resume")).toEqual({ status: 409, body: { error: "lanes_running" } });
      expect(await post("reply", { text: "Relaunch L2 with lane-launch --continue." })).toMatchObject({ status: 200, body: { session: 368, run_id: RUN } });
      expect(pendingContinues()).toEqual([expect.objectContaining({ agent: "mason", automate_run: expect.objectContaining({ kind: "continue", session: 368, run_id: RUN }) })]);
      // A second reply waits for the first: the run carries on from it next.
      expect(listPausedRuns(env.store).runs[0]?.reply_blocked).toBe("continuation_queued");
      expect(await post("reply", { text: "Also L3." })).toEqual({ status: 409, body: { error: "continuation_queued" } });
    });

    it("never a second coordinator: a held run lock or a live coordinator refuses the reply, and nothing is queued", async () => {
      table([["L1", "56226", "launched"]]);
      question("L1", Q);
      coordinatorEnded("running");
      expect(listPausedRuns(env.store).runs[0]?.reply_blocked).toBe("run_live");
      expect(await post("reply", { text: "Go on." })).toEqual({ status: 409, body: { error: "run_live" } });
      env.store.prepare("UPDATE sessions SET status = 'completed' WHERE id = 368").run();
      expect(listPausedRuns(env.store).runs[0]?.reply_blocked).toBeNull();
      // Another run's lanes in flight still block it, as they block the coordinator's own wake.
      writeFileSync(join(dir(), "automate-2026-12-08-000001.md"), "# Automate Run: automate-2026-12-08-000001 — other\n## Status: paused\n## Current\n- item: null | status: null | pr: null | branch: null\n- pause_reason: x\n");
      writeFileSync(join(dir(), "automate-2026-12-08-000001.lanes"), `#lane\tpath\titem\trun_id\tpid\tpid_start\tsession_id\tstate\tlast_launch_utc\tblocked_reason\nL1\t${join(lanesRootOf(env.checkout, "automate-2026-12-08-000001"), "L1")}\tx.md\tr-L1\t1\t${START}\ts\tlaunched\t2026-12-08T17:04:05Z\t-\n`);
      mkdirSync(join(lanesRootOf(env.checkout, "automate-2026-12-08-000001"), "L1", ".supervisor", "inbox", "questions"), { recursive: true });
      writeFileSync(join(lanesRootOf(env.checkout, "automate-2026-12-08-000001"), "L1", ".supervisor", "inbox", "questions", "toolu_x.json"), "{}");
      expect(listPausedRuns(env.store).runs.find((r) => r.run_id === RUN)?.reply_blocked).toBe("lanes_running");
      expect(pendingContinues()).toEqual([]);
    });

    it("a held run lock refuses the reply run_live", async () => {
      table([["L1", "56226", "launched"]]);
      question("L1", Q);
      coordinatorEnded();
      writeRunLock(env.checkout, process.pid);
      // A live holder means the run is running, so it is not listed at all and the reply finds nothing to continue.
      expect(listPausedRuns(env.store).runs).toEqual([]);
      expect((await post("reply", { text: "Go on." }))?.status).toBe(404);
      expect(pendingContinues()).toEqual([]);
    });

    it("offers Resume again once no lane is in flight (its lane parked: not stranded, nothing blocks)", async () => {
      table([["L1", "40959", "launched"]]);
      queueSource();
      expect(listPausedRuns(env.store).runs).toEqual([expect.objectContaining({ run_id: RUN, stranded: false, blocked: null, lanes: [], parked_lanes: [{ lane: "L1", state: "stopped" }] })]);
      expect((await post("resume"))?.status).toBe(200);
    });
  });

  it("a Loomwright update is blocked by a lane that runs or is resuming, not by one awaiting input (S6, D66), and waits on a stranded one", () => {
    table([["L1", "56226", "launched"]]);
    question("L1", Q);
    const ws = [{ id: 1, path: env.checkout }];
    // Awaiting the owner's answer: no lane process runs, so the update may go; the lane is named as waiting.
    const waiting = readRunState(env.checkout, { ps: psNone });
    expect(updateCheck(env.store, ws, () => waiting)).toEqual({ blockers: [], waiting: [{ workspace_id: 1, path: env.checkout, stranded: [], paused: [], lanes_awaiting_input: [`${RUN} L1`], lanes_parked: [] }] });
    // Just answered: its relaunch may be starting (resuming), so the update waits.
    question("L1", Q, 1_000);
    const resuming = readRunState(env.checkout, { ps: psNone });
    expect(updateCheck(env.store, ws, () => resuming).blockers).toEqual([{ workspace_id: 1, text: `${env.checkout}: Loomwright run ${RUN} has lanes running (L1 resuming)` }]);
    question("L1", Q, LANE_RESUME_GRACE_MS + 60_000);
    const after = readRunState(env.checkout, { ps: psNone });
    // Parked once its answer's grace has passed (no process, no question): not stranded (D97), and still no blocker.
    expect(updateCheck(env.store, ws, () => after)).toEqual({ blockers: [], waiting: [{ workspace_id: 1, path: env.checkout, stranded: [], paused: [], lanes_awaiting_input: [], lanes_parked: [`${RUN} L1`] }] });
    // With every lane done or abandoned the run is stranded, the same rule as Resume's list (`isStranded`).
    table([["L1", "1", "removed"]]);
    const settled = readRunState(env.checkout, { ps: psNone });
    expect(updateCheck(env.store, ws, () => settled)).toEqual({ blockers: [], waiting: [{ workspace_id: 1, path: env.checkout, stranded: [RUN], paused: [], lanes_awaiting_input: [], lanes_parked: [] }] });
    if (!settled.ok) throw new Error(settled.reason);
    expect(pausedRuns(settled)[0]?.stranded).toBe(true);
  });
});

// Live, 2026-12-10 (read-only): run automate-2026-12-09-005520 (parallel 3) showed two Parked run cards, the coordinator
// and lane L2's run file `automate-2026-12-09-005520-L2.md`, which Loomwright's `lane-convert-ready` placed beside it in
// the primary. Each offered Resume and Retire: resuming the lane's alone starts a second drain beside the coordinator.
describe("a converted lane's run file is its parent's, never a run of its own", () => {
  const PR_L2 = "https://github.com/o/r/pull/1129";

  /** A lane's own run file in the primary, as `lane-convert-ready` leaves it: paused, awaiting merge with its PR. */
  function laneRunFile(id: string, item = "b.md", pr = PR_L2): void {
    writeFileSync(
      join(dir(), `${id}.md`),
      `# Automate Run: ${id} — .supervisor/requirements/${item}\n## Status: paused\n## Run Config\n- mode: safe | limit: 5\n## Queue\n- [ ] .supervisor/requirements/${item}\n## Current\n- item: .supervisor/requirements/${item} | status: awaiting_merge | pr: ${pr} | branch: feature/x\n- pause_reason: awaiting_merge\n- ready_sha: ${"d".repeat(40)} | ready_at: 2026-12-09T10:58:15Z | termination_reason: converged\n`,
    );
  }

  it("lists one run with its lanes as rows (lane, state, PR); the lane file is no paused or parked run", () => {
    table([["L1", "94304", "launched"], ["L2", "86562", "launched"], ["L3", "26648", "launched"]]);
    laneRunFile(`${RUN}-L2`);
    const read = readRunState(env.checkout, { ps: psSeeing(94304, "L1") });
    if (!read.ok) throw new Error(read.reason);
    expect(read.runs.find((r) => r.run_id === `${RUN}-L2`)?.lane_of).toEqual({ parent_run_id: RUN, lane: "L2" });
    const listed = pausedRuns(read);
    expect(listed.map((p) => p.run_id)).toEqual([RUN]);
    expect(listed[0]?.lane_runs).toEqual([
      { lane: "L1", run_id: `${RUN}-L1`, item: ".supervisor/requirements/L1.md", state: "running", pr: null },
      { lane: "L2", run_id: `${RUN}-L2`, item: ".supervisor/requirements/b.md", state: "awaiting_merge", pr: PR_L2 },
      { lane: "L3", run_id: `${RUN}-L3`, item: ".supervisor/requirements/L3.md", state: "stopped", pr: null },
    ]);
    // The lane's PR is the coordinator's: no parked item to merge or fix, and routing records only.
    expect(summarizeRuns(read).parked).toEqual([]);
    expect(parkedItemOf(read, "o/r", 1129)).toBeUndefined();
    expect(ownerOf(read, "o/r", 1129, "octo", { login: "octo", appBot: null })).toBe("automate_live");
  });

  it("a paused parent with converted lane files is one parked entry carrying its lanes", () => {
    writeFileSync(
      join(dir(), `${RUN}.md`),
      `# Automate Run: ${RUN} — all open backlog items (parallel 3)\n## Status: paused\n## Run Config\n- parallel: 3\n## Current\n- item: .supervisor/requirements/z.md | status: escalated | pr: null | branch: null\n- pause_reason: wave_pr_open\n`,
    );
    table([["L1", "1", "launched"], ["L2", "2", "launched"]]);
    laneRunFile(`${RUN}-L1`, "a.md", "https://github.com/o/r/pull/1128");
    laneRunFile(`${RUN}-L2`);
    const read = readRunState(env.checkout, { ps: psNone });
    if (!read.ok) throw new Error(read.reason);
    const summary = summarizeRuns(read);
    expect(summary.state).toBe("parked");
    expect(summary.parked).toHaveLength(1);
    expect(summary.parked[0]).toMatchObject({ run_id: RUN, lane_runs: [{ lane: "L1", state: "awaiting_merge", pr: "https://github.com/o/r/pull/1128" }, { lane: "L2", state: "awaiting_merge", pr: PR_L2 }] });
    expect(pausedRuns(read).map((p) => p.run_id)).toEqual([RUN]);
  });

  // D138: Loomwright's resume rule (`_resume_lane_skip`) decides by the title run id: a hand-made id that merely ends in
  // -L2, with no run of the parent id beside it, is a run of its own; an engine-minted one is always a lane.
  it("a hand-made run whose id merely ends in -L2, with no parent beside it, is listed as a run of its own", () => {
    rmSync(join(dir(), `${RUN}.md`));
    laneRunFile("nightly-L2");
    const read = readRunState(env.checkout, { ps: psNone });
    if (!read.ok) throw new Error(read.reason);
    expect(read.runs[0]?.lane_of).toBeUndefined();
    expect(pausedRuns(read).map((p) => p.run_id)).toEqual(["nightly-L2"]);
    expect(summarizeRuns(read).parked).toEqual([expect.objectContaining({ run_id: "nightly-L2", status: "awaiting_merge", lane_runs: [] })]);
    expect(ownerOf(read, "o/r", 1129, "octo", { login: "octo", appBot: null })).toBe("automate_parked");
  });

  it("D138: an engine-minted -L2 run file is its parent's even when no table names it", () => {
    rmSync(join(dir(), `${RUN}.md`));
    laneRunFile(`${RUN}-L2`);
    const read = readRunState(env.checkout, { ps: psNone });
    if (!read.ok) throw new Error(read.reason);
    expect(read.runs[0]?.lane_of).toEqual({ parent_run_id: RUN, lane: "L2" });
    expect(pausedRuns(read)).toEqual([]);
  });

  it("D138: a parent table that names some other id still leaves the -L2 run its parent's, by Loomwright's name rule", () => {
    table([["L1", "1", "launched"]]);
    laneRunFile(`${RUN}-L2`);
    const read = readRunState(env.checkout, { ps: psNone });
    if (!read.ok) throw new Error(read.reason);
    expect(pausedRuns(read).map((p) => p.run_id)).toEqual([RUN]);
  });

  it("the paused-runs list serves one card, and a Resume or Retire of the lane's run file is refused", async () => {
    table([["L2", "86562", "launched"]]);
    laneRunFile(`${RUN}-L2`);
    const { runs } = listPausedRuns(env.store);
    expect(runs.map((r) => r.run_id)).toEqual([RUN]);
    expect(runs[0]?.lane_runs).toEqual([expect.objectContaining({ lane: "L2", state: "awaiting_merge", pr: PR_L2 })]);
    for (const action of ["resume", "retire"] as const) {
      const route = resumeRoutes.find((r) => r.path === `/automate/paused-runs/:run_id/${action}`);
      const res = (await route?.handler({ params: { run_id: `${RUN}-L2` }, query: {}, body: { agent: "mason", checkout: env.checkout }, store: env.store, now: () => new Date() } as never)) as { status: number };
      expect(res.status).toBeGreaterThanOrEqual(400);
    }
  });
});

describe("a lane's question notifies the owner once (bug B)", () => {
  const COORD = 339;
  let inbox: unknown[];
  const run: ScriptRun = async (_script, args) => ({ code: 0, stdout: args.includes("--inbox") ? `${JSON.stringify({ schema_version: 1, parent_run_id: RUN, questions: inbox })}\n` : "", stderr: "" });
  const deps = { run, installOf: (id: number) => (id === COORD ? "/lw-install" : undefined), now: () => new Date("2026-12-08T17:23:40.000Z") };
  const q1 = { lane: "L1", tool_use_id: Q, question: "Save it to .supervisor/jobs/pending/?", asked_at: "2026-12-08T17:23:36Z", header: "LP-SAVE-NOTE", options: ["Save and exit", "Discard"] };

  beforeEach(() => {
    inbox = [];
    env.store.prepare("INSERT INTO sessions (id, agent, status, cwd) VALUES (?, 'lw-manager', 'completed', ?)").run(COORD, env.checkout);
    env.store
      .prepare("INSERT INTO lane_runs (checkout, parent_run_id, coordinator_session, agent, owner_command, linked_at) VALUES (?, ?, ?, 'lw-manager', '/loomwright:automate --backlog b --parallel 3', ?)")
      .run(env.checkout, RUN, COORD, "2026-12-08T17:04:12.978Z");
  });

  const notifications = () => env.store.prepare<[string], { title: string; body: string; delivery_status: string }>("SELECT title, body, delivery_status FROM notifications WHERE source = ? ORDER BY id").all(LANE_QUESTION_SOURCE);

  it("records one pending notification per question, however many passes read it pending", async () => {
    inbox = [q1];
    expect(await notifyLaneQuestions(env.store, deps)).toBe(1);
    expect(await notifyLaneQuestions(env.store, deps)).toBe(0);
    expect(notifications()).toEqual([
      {
        title: "Lane L1 asks: LP-SAVE-NOTE",
        // S5: the question is also an Approvals card, so the notice names both places.
        body: `Save it to .supervisor/jobs/pending/?\nOptions: Save and exit / Discard\nAnswer it in Approvals, or on the Loomwright page, Queue tab, lane L1 of run ${RUN}. The lane waits until you do.`,
        delivery_status: "pending",
      },
    ]);
    const ev = env.store.prepare<[string], { session_id: number; payload_json: string }>("SELECT session_id, payload_json FROM events WHERE kind = ?").all(LANE_QUESTION_NOTIFIED_EVENT);
    expect(ev).toHaveLength(1);
    expect(ev[0]?.session_id).toBe(COORD);
    expect(JSON.parse(ev[0]?.payload_json ?? "{}")).toMatchObject({ parent_run_id: RUN, lane: "L1", tool_use_id: Q, header: "LP-SAVE-NOTE" });
  });

  it("notifies a new question (another id, or another lane) and nothing once none is pending", async () => {
    inbox = [q1];
    await notifyLaneQuestions(env.store, deps);
    inbox = [q1, { ...q1, tool_use_id: "toolu_2" }, { ...q1, lane: "L2" }];
    expect(await notifyLaneQuestions(env.store, deps)).toBe(2);
    inbox = [];
    expect(await notifyLaneQuestions(env.store, deps)).toBe(0);
    expect(notifications()).toHaveLength(3);
  });

  it("reads no settled run, no run without a recorded install, and no unreadable inbox", async () => {
    inbox = [q1];
    const broken: ScriptRun = async () => ({ code: 1, stdout: "", stderr: "boom" });
    expect(await notifyLaneQuestions(env.store, { ...deps, run: broken })).toBe(0);
    expect(await notifyLaneQuestions(env.store, { ...deps, installOf: () => undefined })).toBe(0);
    env.store.prepare("UPDATE lane_runs SET settled_at = ?").run("2026-12-09T00:00:00Z");
    expect(await notifyLaneQuestions(env.store, deps)).toBe(0);
    expect(notifications()).toEqual([]);
  });

  it("words a question with no header or text plainly", () => {
    expect(laneQuestionNotice({ parent_run_id: RUN }, { lane: "L3", tool_use_id: "t", question: null, header: null, options: [], asked_at: null, parts: [{ question: null, header: null, options: [] }] })).toEqual({
      title: "Lane L3 asks: a question",
      body: `(Loomwright recorded no question text.)\nAnswer it on the Loomwright page, Queue tab, lane L3 of run ${RUN}. The lane waits until you do.`,
    });
  });
});

// A lane the owner answers through Studio is relaunched by `lane-answer` with `nohup … &`, which keeps the group of
// whoever ran it. Run from the kernel's group, launchd would kill it with the kernel (AbandonProcessGroup unset).
describe("a lane script runs in its own process group", () => {
  const pgidOf = (pid: number): number => Number(execFileSync("/bin/ps", ["-o", "pgid=", "-p", String(pid)], { encoding: "utf8" }).trim());
  let tmp: string;
  beforeEach(() => {
    tmp = mkdtempSync(join(tmpdir(), "lane-script-"));
  });
  afterEach(() => rmSync(tmp, { recursive: true, force: true }));

  it("a process the script launches with nohup & is outside the caller's group, and outlives the script", async () => {
    const script = join(tmp, "launch.sh");
    writeFileSync(script, "nohup sleep 30 >/dev/null 2>&1 &\necho \"$!\"\n");
    const r = await runScript(script, [], { cwd: tmp, timeoutMs: 10_000 });
    expect(r.code).toBe(0);
    const pid = Number(r.stdout.trim());
    try {
      expect(pgidOf(pid)).not.toBe(pgidOf(process.pid));
    } finally {
      process.kill(pid, "SIGTERM");
    }
  });

  it("passes stdin, reads stdout, stderr and the exit code, and ends a script past its timeout", async () => {
    const script = join(tmp, "echo.sh");
    writeFileSync(script, 'read -r line; echo "got $line"; echo oops >&2; exit 3\n');
    expect(await runScript(script, [], { cwd: tmp, input: "hello\n", timeoutMs: 10_000 })).toEqual({ code: 3, stdout: "got hello\n", stderr: "oops\n" });
    const slow = join(tmp, "slow.sh");
    // `exec`: the timeout ends only the script's own pid (never its group, which may hold a lane), so a forked `sleep`
    // would outlive the test (the leaked-child guard, `setup-no-leaked-children.ts`).
    writeFileSync(slow, "exec sleep 20\n");
    const started = Date.now();
    expect((await runScript(slow, [], { cwd: tmp, timeoutMs: 300 })).code).toBeNull();
    expect(Date.now() - started).toBeLessThan(5_000);
  });
});
