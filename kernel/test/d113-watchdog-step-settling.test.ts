// D113: the lane watchdog holds while a kernel run step of the run is not yet recorded ended, live or not.
//
// Live case, run automate-2026-12-09-005520 (2026-12-16, read from the owner's studio.db, read-only): the wave 7
// wave-build, step 20261216T120545377Z-78f8ea, wrote its exit status at 13:14:01Z (its `exit` file's mtime). At
// 13:14:02.402Z, before the kernel's next step check (every RUN_STEP_CHECK_MS) recorded the end, the watchdog read the
// step as nothing coming (its process group was gone) and woke coordinator 692 for L19 (events 129208, 129209). The end
// was recorded at 13:14:10Z (129215, STOPPED: local CI failed); its own end-wake then waited for 692 and settled `woke`
// at 13:15:28Z (129281). 692 never saw the stop and started a second wave-build. Never a real Loomwright or model.
import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { AUTOMATE_RUN_KEY } from "../src/automate/launch.js";
import { queuedRuns } from "../src/automate/run-queue.js";
import type { CoordinatorWakeDeps, WakeDoc } from "../src/loomwright/coordinator-wake.js";
import { watchLanes } from "../src/loomwright/lane-watchdog.js";
import { openLaneRuns } from "../src/loomwright/lane-watch.js";
import type { LaneRunRow } from "../src/loomwright/lane-watch.js";
import { RUN_STEP_ENDED_EVENT, RUN_STEP_SETTLED_EVENT, RUN_STEP_STARTED_EVENT, checkRunSteps, openRunStepsOf } from "../src/sessions/run-steps.js";
import type { RunStepProcs } from "../src/sessions/run-steps.js";
import type { ScriptRun } from "../src/loomwright/lanes.js";
import { isProcessGroupAlive } from "../src/sessions/spawner.js";
import { enqueueEvent } from "../src/loop/index.js";
import { resolvedPath } from "../src/protected-paths.js";
import { Store } from "../src/store/index.js";
import { makeCheckout } from "./fixtures/loomwright-run-files/harness.js";

const RUN = "automate-2026-12-09-005520";
const COORD = 690;
const STEP = "20261216T120545377Z-78f8ea";
/** A process group no process runs in: the step's group after its wave-build exited. */
const GONE_PGID = 2_147_000_001;
const T0 = new Date("2026-12-16T12:05:45.377Z");
const at = (minutes: number): Date => new Date(T0.getTime() + minutes * 60_000);

let tmp: string;
let store: Store;
let checkout: string;

beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), "studio-d113-"));
  store = new Store({ dataDir: join(tmp, "data") });
  checkout = makeCheckout(tmp, "loomwright");
  const dir = join(checkout, ".supervisor", "automate");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, `${RUN}.md`), `# Automate Run: ${RUN} — all open backlog items (parallel 3)\n## Status: running\n## Run Config\n- mode: safe | limit: 43\n- parallel: 3\n## Current\n- item: null | status: null | pr: null | branch: null\n- pause_reason: null\n`);
});

afterEach(() => {
  if (store.isOpen) store.close();
  rmSync(tmp, { recursive: true, force: true });
});

/** Coordinator 690 as the kernel started it, ended, and linked to the run's lanes. */
function coordinator(): LaneRunRow {
  const run = { kind: "resume", run_id: RUN, repo: "vikashruhilgit/loomwright", checkout };
  const q = enqueueEvent(store, { kind: "message", payload: { agent: "lw-manager", [AUTOMATE_RUN_KEY]: run } }, at(-3)).id;
  store.prepare("UPDATE event_queue SET status = 'done' WHERE id = ?").run(q);
  store.prepare("INSERT INTO sessions (id, agent, status, cwd, started_at, ended_at) VALUES (?, 'lw-manager', 'completed', ?, ?, ?)").run(COORD, checkout, at(-3).toISOString(), at(0).toISOString());
  store.prepare("INSERT INTO work_steps (key, status, result_json) VALUES (?, 'done', ?)").run(`event:${q}:automate-run`, JSON.stringify({ session_id: COORD }));
  store.prepare("INSERT INTO events (at, kind, actor, session_id, payload_json) VALUES (?, 'session_status', 'kernel', ?, ?)").run(at(0).toISOString(), COORD, JSON.stringify({ from: "running", to: "completed", reason: "result_success" }));
  store.prepare("INSERT INTO lane_runs (checkout, parent_run_id, coordinator_session, agent, owner_command, linked_at) VALUES (?, ?, ?, 'lw-manager', 'x', ?)").run(checkout, RUN, COORD, at(-3).toISOString());
  return openLaneRuns(store)[0] as LaneRunRow;
}

const deps = (now: Date): Pick<CoordinatorWakeDeps, "getSession" | "killSwitchEngaged" | "now"> => ({
  getSession: (id) => store.prepare<[number], { status: string }>("SELECT status FROM sessions WHERE id = ?").get(id),
  killSwitchEngaged: () => false,
  now: () => now,
});

/** The live read: L19 converted with no wave PR built for it. */
const doc: WakeDoc = { run_status: "running", lanes: [{ lane: "L19", state: "awaiting_merge" }], waves: [] };

function event(kind: string, when: Date, payload: Record<string, unknown>): void {
  store.prepare("INSERT INTO events (at, kind, actor, session_id, payload_json) VALUES (?, ?, 'kernel', ?, ?)").run(when.toISOString(), kind, COORD, JSON.stringify(payload));
}

/** The wave-build step as the kernel recorded it at 12:05:45Z: its group is gone now (the build exited). */
function wavebuild(): void {
  event(RUN_STEP_STARTED_EVENT, at(0), {
    step: STEP,
    session: COORD,
    run_id: RUN,
    checkout: resolvedPath(checkout),
    command: "bash automate-wave.sh wave-build",
    cwd: checkout,
    pid: GONE_PGID,
    pgid: GONE_PGID,
    leader_started_at: at(0).toISOString(),
    output: join(tmp, "output.log"),
    exit: join(tmp, "exit"),
    started_at: at(0).toISOString(),
  });
}

const ended = (when: Date): void => event(RUN_STEP_ENDED_EVENT, when, { step: STEP, run_id: RUN, checkout: resolvedPath(checkout), outcome: "exited", code: 2, last_line: "wave-build: STOPPED — local CI failed" });
const settled = (when: Date, how: string): void => event(RUN_STEP_SETTLED_EVENT, when, { step: STEP, settled: how });

describe("D113: the watchdog wakes no coordinator while a kernel run step of the run is not yet seen to end", () => {
  it("the group is gone and the end is not yet recorded (13:14:02Z): the watchdog holds", () => {
    expect(isProcessGroupAlive(GONE_PGID)).toBe(false);
    const run = coordinator();
    wavebuild();
    watchLanes(store, run, doc, deps(at(-5)));
    // 13:14:02Z is 68 min after the build started, past the 20-minute default period.
    expect(watchLanes(store, run, doc, deps(at(68)))).toEqual([]);
    expect(queuedRuns(store)).toHaveLength(0);
    // Not running (D95's "does it still run" read), yet not seen to end by the kernel's ledger.
    expect(openRunStepsOf(store, checkout, RUN)).toEqual([]);
    expect(openRunStepsOf(store, checkout, RUN, () => true)).toEqual([expect.objectContaining({ step: STEP })]);
  });

  it("a lane-wait end whose relay read is in flight: the end is not recorded until its settle, so the watchdog holds", async () => {
    const run = coordinator();
    const step = "20261216T131001000Z-aaaaaa";
    const dir = join(tmp, "data", "run-steps", `step-${step}`);
    mkdirSync(dir, { recursive: true });
    const id = "toolu_013unnWHVxmYcZF3HLYumoP2";
    writeFileSync(join(dir, "output.log"), `lane-wait: question L20 ${id} asked 2026-12-16T13:09:49Z — a question\nlane-wait: relay — show each question to the owner verbatim\n`);
    writeFileSync(join(dir, "exit"), "0\n");
    event(RUN_STEP_STARTED_EVENT, at(0), { step, session: COORD, run_id: RUN, checkout: resolvedPath(checkout), command: "bash automate-lanes.sh lane-wait", cwd: checkout, pid: GONE_PGID, pgid: GONE_PGID, leader_started_at: null, output: join(dir, "output.log"), exit: join(dir, "exit"), started_at: at(0).toISOString() });
    watchLanes(store, run, doc, deps(at(-5)));
    // Another pass of the kernel runs while the step check awaits the lane inbox (`lane-status --inbox --json`).
    let during: ReturnType<typeof watchLanes> | undefined;
    const inbox: ScriptRun = async () => {
      during = watchLanes(store, run, doc, deps(at(68)));
      return { code: 0, stdout: `${JSON.stringify({ questions: [] })}\n`, stderr: "" };
    };
    const procs: RunStepProcs = { spawnDetached: () => 0, readLeader: async () => ({ status: "absent" }), isGroupAlive: () => false, killGroup: async () => true };
    const out = await checkRunSteps(store, { now: () => at(68), getSession: deps(at(68)).getSession, killSwitchEngaged: () => false, procs, run: inbox, installOf: () => "/lw/18.24.0" });
    expect(during).toEqual([]);
    // The question is gone from the inbox, so the step's own end-wake is what wakes the coordinator: one wake, its.
    expect(out).toEqual([expect.objectContaining({ step, ended: "exited", settled: "woke" })]);
    expect(queuedRuns(store)).toHaveLength(1);
    expect(store.prepare<[], number>("SELECT COUNT(*) FROM events WHERE kind = 'lane_watchdog'").pluck().get()).toBe(0);
  });

  it("re-checked once the end is recorded: a real stall still fires (the settle told the owner and woke nothing)", () => {
    const run = coordinator();
    wavebuild();
    watchLanes(store, run, doc, deps(at(-5)));
    ended(at(68.1));
    settled(at(68.1), "told_owner");
    expect(openRunStepsOf(store, checkout, RUN, () => true)).toEqual([]);
    const steps = watchLanes(store, run, doc, deps(at(68.2)));
    expect(steps.map((s) => [s.key, s.step])).toEqual([["state L19 awaiting_merge", "wake"]]);
    expect(queuedRuns(store)).toHaveLength(1);
  });

  it("the control: no kernel step of the run at all, and the same moment wakes the coordinator as before", () => {
    const run = coordinator();
    watchLanes(store, run, doc, deps(at(-5)));
    const steps = watchLanes(store, run, doc, deps(at(68)));
    expect(steps.map((s) => [s.key, s.step])).toEqual([["state L19 awaiting_merge", "wake"]]);
    expect(queuedRuns(store)).toHaveLength(1);
  });

  it("a step of another run, or of another checkout, not seen to end holds nothing", () => {
    const run = coordinator();
    event(RUN_STEP_STARTED_EVENT, at(0), { step: "other", session: COORD, run_id: "automate-2026-12-01-000000", checkout: resolvedPath(checkout), command: "x", cwd: checkout, pid: GONE_PGID, pgid: GONE_PGID, leader_started_at: null, output: "/dev/null", exit: "/dev/null", started_at: at(0).toISOString() });
    event(RUN_STEP_STARTED_EVENT, at(0), { step: "elsewhere", session: COORD, run_id: RUN, checkout: "/nowhere", command: "x", cwd: checkout, pid: GONE_PGID, pgid: GONE_PGID, leader_started_at: null, output: "/dev/null", exit: "/dev/null", started_at: at(0).toISOString() });
    watchLanes(store, run, doc, deps(at(-5)));
    expect(watchLanes(store, run, doc, deps(at(68))).map((s) => s.step)).toEqual(["wake"]);
  });
});
