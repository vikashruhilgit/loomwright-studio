// D222, part 3: a lane or a run at work says when the Mac's sleep is why it got little done. The figures are the night of
// 2026-12-25/26 (lane L37 of run automate-2026-12-17-202218): the lane started 02:18, and between 03:02 and 10:42 the Mac
// was asleep for 7 h 17 min. Never a real Loomwright, lane process or model: the scripts are fakes.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { lanePage, stopOneLane } from "../src/loomwright/lane-page.js";
import { lanesRootOf } from "../src/loomwright/lanes.js";
import type { PsRead } from "../src/loomwright/lanes.js";
import { laneAsleepOf, runSlowed, slowedOf } from "../src/loomwright/slowed.js";
import { appendEvent } from "../src/loop/internal.js";
import { SYSTEM_WAKE_EVENT } from "../src/loop/system-wake.js";
import { resolvedPath } from "../src/protected-paths.js";
import { toolEnv } from "./fixtures/loomwright-run-files/harness.js";
import type { ToolEnv } from "./fixtures/loomwright-run-files/harness.js";

const MIN = 60_000;
const HOUR = 60 * MIN;
const at = (iso: string): number => Date.parse(iso);
const STARTED = at("2026-12-25T20:48:00Z");
const SLEPT = at("2026-12-25T21:32:00Z");
const WOKE = at("2026-12-26T05:12:00Z");
const NOW = at("2026-12-26T05:17:00Z");
const NIGHT = { from: SLEPT, to: WOKE, asleep_ms: 7 * HOUR + 17 * MIN };
const SLOWED = { asleep_ms: 7 * HOUR + 17 * MIN, of_ms: 7 * HOUR + 45 * MIN };

describe("when a row says it", () => {
  it("says 7 h 17 min of the last 7 h 45 min for the night that started this, counted from the first sleep", () => {
    expect(slowedOf([NIGHT], STARTED, NOW)).toEqual(SLOWED);
  });

  it("drops it once the Mac has been awake for an hour", () => {
    expect(slowedOf([NIGHT], STARTED, WOKE + HOUR - 1)).not.toBeNull();
    expect(slowedOf([NIGHT], STARTED, WOKE + HOUR)).toBeNull();
  });

  it("needs 10 minutes asleep and a quarter of the stretch", () => {
    const nap = (ms: number) => ({ from: SLEPT, to: SLEPT + ms, asleep_ms: ms });
    expect(slowedOf([nap(9 * MIN)], STARTED, SLEPT + 10 * MIN)).toBeNull();
    expect(slowedOf([nap(10 * MIN)], STARTED, SLEPT + 40 * MIN)).toEqual({ asleep_ms: 10 * MIN, of_ms: 40 * MIN });
    expect(slowedOf([nap(10 * MIN)], STARTED, SLEPT + 41 * MIN)).toBeNull();
  });

  it("leaves out a sleep before the lane last started, and looks back 12 hours at most", () => {
    expect(slowedOf([NIGHT], WOKE + MIN, NOW)).toBeNull();
    const long = { from: NOW - 20 * HOUR, to: NOW - MIN, asleep_ms: 20 * HOUR - MIN };
    expect(slowedOf([long], NOW - 30 * HOUR, NOW)).toEqual({ asleep_ms: 12 * HOUR - MIN, of_ms: 12 * HOUR });
    expect(slowedOf([NIGHT], Number.NaN, NOW)).toBeNull();
  });
});

it("a lane's own total keeps every sleep since it started, and says how much fell outside its holds", () => {
  expect(laneAsleepOf([NIGHT], STARTED, NOW + 5 * HOUR, null)).toEqual({ total_ms: NIGHT.asleep_ms, working_ms: NIGHT.asleep_ms });
  const held = [{ from: new Date(SLEPT).toISOString(), to: new Date(SLEPT + HOUR).toISOString() }];
  expect(laneAsleepOf([NIGHT], STARTED, NOW, held)).toEqual({ total_ms: NIGHT.asleep_ms, working_ms: NIGHT.asleep_ms - HOUR });
  expect(laneAsleepOf([NIGHT], Number.NaN, NOW, null)).toBeNull();
});

describe("on the pages", () => {
  const RUN = "automate-2026-12-17-202218";
  const COORD = 731;
  let env: ToolEnv;
  const dir = (lane: string): string => join(lanesRootOf(resolvedPath(env.checkout), RUN), lane);
  /** `ps`'s own words for a start time: local time, as Loomwright's lane table keeps it. */
  const lstart = (ms: number): string => {
    const d = new Date(ms);
    return `${d.toDateString().slice(0, 10)} ${d.toTimeString().slice(0, 8)} ${d.getFullYear()}`;
  };
  const ps: PsRead = (p) => (p === 5817 ? { lstart: lstart(STARTED), command: `bash /lw/scripts/automate-lanes.sh _lane-run ${dir("L37")} --owner-command x` } : undefined);
  const gone: PsRead = () => undefined;
  const status = {
    schema_version: 1,
    parent_run_id: RUN,
    generated_at: "2026-12-26T05:17:00Z",
    run_started_at: "2026-12-17T14:52:18Z",
    waves: [],
    next_wave: null,
    lanes: [
      { lane: "L36", path: "/x/L36", item: "a.md", run_id: `${RUN}-L36`, state: "removed", reason: null, pr: null, branch: null, started_at: "2026-12-25T18:00:00Z", ended_at: "2026-12-25T19:04:00Z", timeline: null, questions: [] },
      { lane: "L37", path: "/x/L37", item: "b.md", run_id: `${RUN}-L37`, state: "running", reason: null, pr: null, branch: null, started_at: "2026-12-25T20:48:00Z", ended_at: null, timeline: null, questions: [] },
    ],
  };
  const page = (nowMs: number, read: PsRead = ps) =>
    lanePage(env.store, env.checkout, RUN, {
      run: async (_script, args) => ({ code: 0, stdout: JSON.stringify(args.includes("--inbox") ? { schema_version: 1, parent_run_id: RUN, questions: [] } : status), stderr: "" }),
      ps: read,
      installOf: () => "/lw-install",
      nowMs: () => nowMs,
    });

  beforeEach(() => {
    env = toolEnv("studio-d222-slowed-");
    const automate = join(resolvedPath(env.checkout), ".supervisor", "automate");
    mkdirSync(automate, { recursive: true });
    const row = (lane: string, pid: string, state: string): string => `${lane}\t${dir(lane)}\t${lane}.md\t${RUN}-${lane}\t${pid}\t${lstart(STARTED)}\ts-${lane}\t${state}\t2026-12-25T20:48:00Z\t-\n`;
    writeFileSync(join(automate, `${RUN}.lanes`), row("L36", "7", "removed") + row("L37", "5817", "launched"));
    env.store.prepare("INSERT INTO sessions (id, agent, status, cwd) VALUES (?, 'lw-manager', 'completed', ?)").run(COORD, env.checkout);
    env.store
      .prepare("INSERT INTO lane_runs (checkout, parent_run_id, coordinator_session, agent, owner_command, linked_at) VALUES (?, ?, ?, 'lw-manager', '/loomwright:automate --parallel 2', '2026-12-17T14:52:18Z')")
      .run(resolvedPath(env.checkout), RUN, COORD);
    appendEvent(env.store, SYSTEM_WAKE_EVENT, { sessionId: null, taskId: null }, { from: new Date(SLEPT).toISOString(), to: new Date(WOKE).toISOString(), gap_ms: WOKE - SLEPT, kind: "sleep", asleep_ms: NIGHT.asleep_ms }, new Date(WOKE).toISOString());
  });
  afterEach(() => env.close());

  it("the Lanes page says it on the lane at work only, and keeps the total after the row drops it", async () => {
    const lanes = (await page(NOW))?.lanes;
    expect(lanes?.map((l) => [l.lane, l.slowed, l.asleep?.total_ms])).toEqual([
      ["L36", null, 0],
      ["L37", SLOWED, NIGHT.asleep_ms],
    ]);
    const later = (await page(NOW + 2 * HOUR))?.lanes.find((l) => l.lane === "L37");
    expect([later?.slowed, later?.asleep?.total_ms]).toEqual([null, NIGHT.asleep_ms]);
  });

  it("a lane whose process is gone is not slowed", async () => {
    expect((await page(NOW, gone))?.lanes.find((l) => l.lane === "L37")).toMatchObject({ kernel_state: "stopped", slowed: null, asleep: null });
  });

  it("a lane the owner is stopping does not say it, though it still runs", async () => {
    // Stand-ins only: no process is signalled and no Loomwright script runs.
    let alive = true;
    let during: Awaited<ReturnType<typeof page>>;
    const run = async () => {
      during ??= await page(NOW);
      return { code: 0, stdout: "", stderr: "" };
    };
    const stop = { run, ps: (p: number) => (alive ? ps(p) : undefined), signal: () => void (alive = false), sleep: async () => void (await run()) };
    await stopOneLane(env.store, env.checkout, { parent_run_id: RUN, lane: "L37" }, { run, installOf: () => "/lw-install", now: () => new Date(NOW), stop });
    expect(during?.lanes.find((l) => l.lane === "L37")).toMatchObject({ kernel_state: "running", owner_stop: { state: "stopping" }, slowed: null });
  });

  it("a run says it by its lane at work, else by its own live session, else not at all", () => {
    const run = { run_id: RUN, status: "running", parallel: 2 };
    const now = new Date(NOW);
    expect(runSlowed(env.store, env.checkout, run, now, ps)).toEqual(SLOWED);
    expect(runSlowed(env.store, env.checkout, run, now, gone)).toBeNull();
    // A run with no lanes: the session that works through it, started before the night.
    env.store.prepare("INSERT INTO sessions (id, agent, status, cwd, started_at) VALUES (900, 'lw-manager', 'running', ?, ?)").run(env.checkout, new Date(STARTED).toISOString());
env.store.prepare("INSERT INTO work_steps (key, status, result_json) VALUES ('event:1:automate-run', 'done', ?)").run(JSON.stringify({ session_id: 900 }));
    expect(runSlowed(env.store, env.checkout, { ...run, parallel: null }, now, gone)).toEqual(SLOWED);
    expect(runSlowed(env.store, env.checkout, { ...run, parallel: null, status: "paused" }, now, gone)).toBeNull();
  });

  it("asks for no process list when the Mac has not slept in the last hour", () => {
    const never: PsRead = () => {
      throw new Error("ps was read");
    };
    expect(runSlowed(env.store, env.checkout, { run_id: RUN, status: "running", parallel: 2 }, new Date(WOKE + 2 * HOUR), never)).toBeNull();
  });
});
