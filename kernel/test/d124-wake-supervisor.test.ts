// D124: one supervisor of a run's coordinator wakes. Two triggers for one transition make one wake, and every wake
// carries its reason. No process runs: a step's exit file and output are written the way the wrapper writes them, and a
// woken session's run is recorded the way the launch records it.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { LANE_WATCHDOG_CARD_SOURCE, RUN_STALL_CARD_SOURCE, requestApproval } from "../src/approvals/store.js";
import { AUTOMATE_RUN_KEY } from "../src/automate/launch.js";
import { applyWake, wakeReasonNote } from "../src/loomwright/coordinator-wake.js";
import type { WakeDoc } from "../src/loomwright/coordinator-wake.js";
import { settleWatchdogCards } from "../src/loomwright/lane-watchdog.js";
import { openLaneRuns } from "../src/loomwright/lane-watch.js";
import type { LaneRunRow } from "../src/loomwright/lane-watch.js";
import { settleStallCards } from "../src/loomwright/run-stall.js";
import { enqueueEvent } from "../src/loop/index.js";
import { resolvedPath } from "../src/protected-paths.js";
import { checkRunSteps } from "../src/sessions/run-steps.js";
import type { RunStepProcs } from "../src/sessions/run-steps.js";
import { Store } from "../src/store/index.js";
import * as supervisor from "../src/loomwright/wake-supervisor.js";
import { makeCheckout } from "./fixtures/loomwright-run-files/harness.js";

const RUN = "automate-2026-12-17-000001";
const T0 = Date.parse("2026-12-17T09:00:00.000Z");
const at = (s: number): Date => new Date(T0 + s * 1000);
const LANE_WAIT = `bash /lw/18.26.0/scripts/automate-lanes.sh lane-wait .supervisor/automate/${RUN}.md`;
const WAVE_BUILD = `bash /lw/18.26.0/scripts/automate-wave.sh wave-build .supervisor/automate/${RUN}.md`;
const L1_HOLD = "lane-wait: state L1 scope_hold — pr -";
const ACT = "lane-wait: act — handle each state line per the automate-loop skill §14, then re-arm lane-wait";

let tmp: string;
let store: Store;
let checkout: string;
let run: LaneRunRow;
let nextSession = 701;

beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), "studio-d124-"));
  store = new Store({ dataDir: join(tmp, "data") });
  checkout = makeCheckout(tmp, "loomwright");
  const dir = join(checkout, ".supervisor", "automate");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, `${RUN}.md`), `# Automate Run: ${RUN} — backlog (parallel 3)\n## Status: running\n## Run Config\n- mode: safe | limit: 9\n- parallel: 3\n## Current\n- item: null | status: null | pr: null | branch: null\n- pause_reason: null\n`);
  // Session 700, the run's linked coordinator, as the kernel launched it; it had ended.
  const q = enqueueEvent(store, { kind: "message", payload: { agent: "lw-manager", [AUTOMATE_RUN_KEY]: { kind: "start", run_id: RUN, repo: "vikashruhilgit/loomwright", checkout } } }, at(-3600)).id;
  store.prepare("UPDATE event_queue SET status = 'done' WHERE id = ?").run(q);
  store.prepare("INSERT INTO sessions (id, agent, status, cwd, started_at, ended_at) VALUES (700, 'lw-manager', 'completed', ?, ?, ?)").run(checkout, at(-3600).toISOString(), at(-3500).toISOString());
  store.prepare("INSERT INTO work_steps (key, status, result_json) VALUES (?, 'done', ?)").run(`event:${q}:automate-run`, JSON.stringify({ session_id: 700 }));
  store.prepare("INSERT INTO lane_runs (checkout, parent_run_id, coordinator_session, agent, owner_command, linked_at) VALUES (?, ?, 700, 'lw-manager', 'x', ?)").run(checkout, RUN, at(-3550).toISOString());
  run = openLaneRuns(store)[0] as LaneRunRow;
  nextSession = 701;
});

afterEach(() => {
  if (store.isOpen) store.close();
  rmSync(tmp, { recursive: true, force: true });
});

const procs: RunStepProcs = { spawnDetached: () => 0, readLeader: async () => ({ status: "absent" }), isGroupAlive: () => false, killGroup: async () => true };
const getSession = (id: number) => store.prepare<[number], { status: string }>("SELECT status FROM sessions WHERE id = ?").get(id);
const deps = (s: number) => ({ now: () => at(s), getSession, killSwitchEngaged: () => false, holderAlive: () => false, kernelStartedAt: at(-7200) });
const doc = (lanes: [string, string][]): WakeDoc => ({ run_status: "running", lanes: lanes.map(([lane, state]) => ({ lane, state, pr: null })), waves: [] });

/** Queued coordinator wakes ever (the launches the kernel queued, done or not). */
const wakesQueued = (): number => store.prepare<[], number>("SELECT COUNT(*) FROM event_queue WHERE source_ref LIKE 'lw-coordinator-wake:%'").pluck().get() ?? 0;
const pending = (): number[] => store.prepare<[], number>("SELECT id FROM event_queue WHERE status = 'pending' AND source_ref LIKE 'lw-coordinator-wake:%' ORDER BY id").pluck().all();

/** The launch of every pending wake: its session runs from `from` to `to` seconds and ends `completed`. */
function runPendingWakes(from: number, to: number): number[] {
  const ids: number[] = [];
  for (const q of pending()) {
    const id = nextSession++;
    store.prepare("UPDATE event_queue SET status = 'done' WHERE id = ?").run(q);
    store.prepare("INSERT INTO sessions (id, agent, status, cwd, started_at, ended_at) VALUES (?, 'lw-manager', 'completed', ?, ?, ?)").run(id, checkout, at(from).toISOString(), at(to).toISOString());
    store.prepare("INSERT INTO events (at, kind, actor, session_id, payload_json) VALUES (?, 'session_status', 'kernel', ?, ?)").run(at(to).toISOString(), id, JSON.stringify({ to: "completed" }));
    store.prepare("INSERT INTO work_steps (key, status, result_json) VALUES (?, 'done', ?)").run(`event:${q}:automate-run`, JSON.stringify({ session_id: id }));
    ids.push(id);
  }
  return ids;
}

/** A kernel step of the run that `session` started at `started` seconds and that exited `code` with `lines`. */
function stepOf(id: string, command: string, session: number, started: number, code: number, lines: readonly string[]): void {
  const dir = join(tmp, "data", "run-steps", `step-${id}`);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "output.log"), `${lines.join("\n")}\n`);
  writeFileSync(join(dir, "exit"), `${code}\n`);
  const marker = { step: id, session, run_id: RUN, checkout: resolvedPath(checkout), command, cwd: checkout, pid: 4000, pgid: 4000, leader_started_at: null, output: join(dir, "output.log"), exit: join(dir, "exit"), started_at: at(started).toISOString() };
  store.prepare("INSERT INTO events (at, kind, actor, session_id, payload_json) VALUES (?, 'run_step_started', 'kernel', ?, ?)").run(marker.started_at, session, JSON.stringify(marker));
}

const check = (s: number) => checkRunSteps(store, { ...deps(s), procs, run: async () => ({ code: 0, stdout: `${JSON.stringify({ questions: [] })}\n`, stderr: "" }), installOf: () => "/lw/18.26.0" });

/** A decided kernel card of the run, asked at `asked` and approved by the owner at `decided` seconds. */
function approvedCard(source: string, asked: number, decided: number, payload: Record<string, unknown>): number {
  const card = requestApproval(store, { agent: "lw-manager", sessionId: null, action: "wake the coordinator?", payload: { source, lane_run: run.id, parent_run_id: RUN, checkout, ...payload }, source: "tool", notify: false }, at(asked));
  store.prepare("UPDATE approvals SET status = 'approved', decision = 'once', decided_by = 'owner', decided_at = ? WHERE id = ?").run(at(decided).toISOString(), card.id);
  return card.id;
}

describe("D124: a lane event has one owner, the lane watch", () => {
  it("lane watch first, then lane-wait's end for the same lane event: one wake", async () => {
    // 09:00:05 lane-wait (armed by 700 at 08:59:30) sees L1 enter scope_hold and exits; the lane watch's pass reads it too.
    stepOf("20261217T085930000Z-aaaaaa", LANE_WAIT, 700, -30, 0, [L1_HOLD, ACT]);
    expect(applyWake(store, run, doc([["L1", "scope_hold"]]), deps(5))).toMatchObject({ woke: true });
    // The woken coordinator 701 runs 09:00:06–09:01:00; the step check, waiting while it was live, settles after it.
    runPendingWakes(6, 60);
    const out = await check(75);
    expect(out).toEqual([expect.objectContaining({ step: "20261217T085930000Z-aaaaaa", ended: "exited", settled: "lane_event" })]);
    expect(wakesQueued()).toBe(1);
  });

  it("lane-wait's end first, then the lane watch: one wake, and it says why", async () => {
    stepOf("20261217T085930000Z-bbbbbb", LANE_WAIT, 700, -30, 0, [L1_HOLD, ACT]);
    const out = await check(5);
    expect(out).toEqual([expect.objectContaining({ settled: "lane_event" })]);
    expect(wakesQueued()).toBe(0);
    const woke = applyWake(store, run, doc([["L1", "scope_hold"]]), deps(15));
    expect(woke).toMatchObject({ woke: true });
    runPendingWakes(16, 60);
    expect(applyWake(store, run, doc([["L1", "scope_hold"]]), deps(75))).toMatchObject({ woke: false, why: "nothing_new" });
    expect(wakesQueued()).toBe(1);
    expect(wakeReasonNote(store, (woke as { queue_id: number }).queue_id)).toContain("L1 reads scope_hold");
  });

  it("controls: a lane-wait that failed, and a wave-build that ended well, still wake through the step's own end", async () => {
    stepOf("20261217T085930000Z-cccccc", LANE_WAIT, 700, -30, 2, ["lane-wait: unknown flag '--x'"]);
    stepOf("20261217T080000000Z-dddddd", WAVE_BUILD, 700, -3600, 0, ["wave-build: wave PR https://github.com/o/r/pull/9 opened"]);
    const out = await check(5);
    expect(out.map((o) => o.settled).sort()).toEqual(["joined", "woke"]);
    expect(wakesQueued()).toBe(1);
  });
});

describe("D124: the owner's yes on a card is covered by a wake that came after it was asked", () => {
  for (const [source, settle, extra] of [
    [LANE_WATCHDOG_CARD_SOURCE, settleWatchdogCards, { lane: "L2", key: "state L2 held_for_load", wait: 1 }],
    [RUN_STALL_CARD_SOURCE, settleStallCards, { stall: 1 }],
  ] as const) {
    it(`${source}: asked, then a lane event woke the coordinator, then the owner's yes: one wake`, () => {
      const card = approvedCard(source, 0, 120, extra);
      expect(applyWake(store, run, doc([["L1", "stalled"]]), deps(30))).toMatchObject({ woke: true });
      runPendingWakes(31, 90);
      const out = settle(store, at(125));
      expect(out).toEqual([{ approval_id: card, outcome: "wake_came" }]);
      expect(wakesQueued()).toBe(1);
    });

    it(`${source}: the control, a yes with no wake since it was asked, wakes once with its reason`, () => {
      const card = approvedCard(source, 0, 120, extra);
      expect(settle(store, at(125))).toEqual([{ approval_id: card, outcome: "woke" }]);
      expect(wakesQueued()).toBe(1);
      expect(wakeReasonNote(store, pending()[0] as number)).toContain(`the owner approved card #${card}`);
    });
  }
});

describe("D124: requestWake, the one door", () => {
  it("two requests for one transition make one wake", () => {
    expect(typeof supervisor.requestWake).toBe("function");
    const ask = () => store.transaction(() => supervisor.requestWake(store, run, { owner: "run_step", transition: "step x", reasons: ["kernel run step x exited 2"], now: at(1), wakeStep: "x" }));
    expect(ask()).toMatchObject({ woke: true });
    runPendingWakes(2, 30);
    expect(ask()).toMatchObject({ woke: false, why: "duplicate" });
    expect(wakesQueued()).toBe(1);
  });

  it("a request while a launch is queued joins it, and its reason reaches that launch's note", () => {
    const first = store.transaction(() => supervisor.requestWake(store, run, { owner: "watchdog", transition: "wait 1", reasons: ["nothing acted on L1 (stalled) for 20 min"], now: at(1) }));
    const second = store.transaction(() => supervisor.requestWake(store, run, { owner: "run_stall_card", transition: "card 9", reasons: ["the owner approved card #9"], now: at(2), card: { id: 9, requested_at: at(0).toISOString() } }));
    expect(first).toMatchObject({ woke: true });
    expect(second).toEqual({ woke: false, why: "joined", queue_id: (first as { queue_id: number }).queue_id });
    const note = wakeReasonNote(store, (first as { queue_id: number }).queue_id) as string;
    expect(note).toContain("nothing acted on L1 (stalled) for 20 min");
    expect(note).toContain("the owner approved card #9");
  });

  it("refuses a wake with no reason, a part asking for a transition it does not own, and an unknown owner", () => {
    expect(() => supervisor.requestWake(store, run, { owner: "run_step", transition: "step y", reasons: [], now: at(1) })).toThrow(/reason/);
    expect(() => supervisor.requestWake(store, run, { owner: "lane_watch", transition: "step y", reasons: ["r"], now: at(1) })).toThrow(/keys, not a transition/);
    expect(() => supervisor.requestWake(store, run, { owner: "run_step", reasons: ["r"], now: at(1) })).toThrow(/names its transition/);
    expect(() => supervisor.requestWake(store, run, { owner: "nobody" as never, transition: "t", reasons: ["r"], now: at(1) })).toThrow(/owns no transition/);
    expect(wakesQueued()).toBe(0);
  });

  it("every wake path records its owner and its reasons", async () => {
    stepOf("20261217T080000000Z-eeeeee", WAVE_BUILD, 700, -3600, 2, ["wave-build: STOPPED — local CI failed"]);
    await check(5);
    const rows = store.prepare<[], string>("SELECT payload_json FROM events WHERE kind = 'coordinator_wake'").pluck().all().map((p) => JSON.parse(p) as Record<string, unknown>);
    expect(rows).toEqual([expect.objectContaining({ owner: "run_step", by: "run_step", transition: "step 20261217T080000000Z-eeeeee", reasons: [expect.stringContaining("exited 2")] })]);
  });
});
