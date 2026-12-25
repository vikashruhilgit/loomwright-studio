// D129: where the Tasks board shows a listed run (`board_column`). A `--parallel` run's coordinator launches its lanes
// and ends, so `GET /automate/paused-runs` lists the run while its lanes work on. Such a run is going, not parked:
// it is `working` unless it waits on the owner (a lane's question, a held call, or a `paused` run file).
//
// The live case: run `automate-2026-12-17-202218` at about 15:35Z on 2026-12-17 (read-only): `## Status: running`,
// `pause_reason: null`, 4 lanes running. Its card sat under Parked ("lanes running (4)", Resume, Retire and Discard
// greyed out) and the owner read it as stuck. The fixture is that run file, scrubbed (`lanes-running/`); the lane table
// names temp-dir paths, so it is written here. Never a real Loomwright or lane process: `ps` is a fake.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { AUTOMATE_RUN_KEY } from "../src/automate/launch.js";
import { boardColumnOf, listPausedRuns } from "../src/gui/paused-runs.js";
import { enqueueEvent } from "../src/loop/index.js";
import { lanesRootOf } from "../src/loomwright/lanes.js";
import type { PsRead } from "../src/loomwright/lanes.js";
import { installRunFiles, toolEnv } from "./fixtures/loomwright-run-files/harness.js";
import type { ToolEnv } from "./fixtures/loomwright-run-files/harness.js";

const RUN = "automate-2026-12-17-202218";
const LANES = [
  ["L1", 65594, "Thu Dec 17 20:26:54 2026"],
  ["L2", 76894, "Thu Dec 17 20:27:09 2026"],
  ["L3", 14648, "Thu Dec 17 20:29:41 2026"],
  ["L4", 16199, "Thu Dec 17 20:31:34 2026"],
] as const;

let env: ToolEnv;
const dir = (): string => join(env.checkout, ".supervisor", "automate");
const laneDir = (lane: string): string => join(lanesRootOf(env.checkout, RUN), lane);

/** The run's `.lanes` table as Loomwright wrote it live: a comment line, then one launched row per lane. */
function lanesTable(): void {
  const head = "#lane\tpath\titem\trun_id\tpid\tpid_start\tsession_id\tstate\tlast_launch_utc\tblocked_reason\n# not carried into lanes: .claude/settings.local.json (relay hooks only)\n";
  const rows = LANES.map(([lane, pid, start]) => `${lane}\t${laneDir(lane)}\t.supervisor/requirements/${lane}.md\t${RUN}-${lane}\t${pid}\t${start}\ts-${lane}\tlaunched\t2026-12-17T20:26:54Z\t-\n`).join("");
  writeFileSync(join(dir(), `${RUN}.lanes`), head + rows);
}

/** `ps` that sees every lane's own `_lane-run` wrapper alive, started when the table says. */
const psAllRunning: PsRead = (pid) => {
  const lane = LANES.find(([, p]) => p === pid);
  return lane === undefined ? undefined : { lstart: lane[2], command: `bash /lw/scripts/automate-lanes.sh _lane-run ${laneDir(lane[0])} --owner-command x` };
};

/** A pending question in `lane`'s inbox: the lane waits on the owner's answer. */
function question(lane: string): void {
  const inbox = join(laneDir(lane), ".supervisor", "inbox");
  mkdirSync(join(inbox, "questions"), { recursive: true });
  writeFileSync(join(inbox, "questions", "toolu_01Q.json"), "{}");
}

beforeEach(() => {
  env = toolEnv("studio-board-column-");
  env.store.prepare("INSERT INTO agents (id, display_name, avatar_shape, avatar_hue, status, created_by, charter_json) VALUES ('mason', 'Mason', 'crab', 'crew-teal', 'active', 'owner', '{}')").run();
  installRunFiles(env.checkout, "lanes-running");
  lanesTable();
});
afterEach(() => env.close());

describe("the live case: a running parallel run whose 4 lanes work on (D129)", () => {
  it("is listed in the Working column with its lane counts, its Resume still refused lanes_running", () => {
    const { runs } = listPausedRuns(env.store, { ps: psAllRunning });
    expect(runs).toEqual([
      expect.objectContaining({
        run_id: RUN,
        board_column: "working",
        stranded: false,
        pause_reason: null,
        blocked: "lanes_running",
        lanes: LANES.map(([lane]) => ({ lane, state: "running" })),
        lane_counts: { total: 4, running: 4, waiting: 0, done: 0, closing: 0, abandoned: 0, stopped: 0 },
      }),
    ]);
  });

  it("moves to Parked once a lane asks the owner a question (its process ended on it)", () => {
    question("L2");
    const l2Ended: PsRead = (pid) => (pid === 76894 ? undefined : psAllRunning(pid));
    expect(listPausedRuns(env.store, { ps: l2Ended }).runs[0]).toMatchObject({ run_id: RUN, board_column: "parked", lane_counts: { running: 3, waiting: 1 } });
  });

  it("is Parked when its file reads paused, though lanes still run: the run waits on the owner", () => {
    writeFileSync(join(dir(), `${RUN}.md`), `# Automate Run: x\n## Status: paused\n## Current\n- item: null\n- pause_reason: owner_hold\n`);
    expect(listPausedRuns(env.store, { ps: psAllRunning }).runs[0]).toMatchObject({ run_id: RUN, board_column: "parked", blocked: "lanes_running" });
  });

  it("moves to Parked while a held call of its run session waits for the owner's decision, and back once it is decided", () => {
    // The run's coordinator session (a kernel `automate-run` step's session) ended its turn on a held call.
    const session = Number(env.store.prepare("INSERT INTO sessions (agent, status, cwd) VALUES ('mason', 'completed', ?)").run(env.checkout).lastInsertRowid);
    const launch = enqueueEvent(env.store, { kind: "message", payload: { agent: "mason", [AUTOMATE_RUN_KEY]: { kind: "resume", run_id: RUN, checkout: env.checkout } } }).id;
    env.store.prepare("UPDATE event_queue SET status = 'done' WHERE id = ?").run(launch);
    env.store.prepare("INSERT INTO work_steps (key, status, result_json) VALUES (?, 'done', ?)").run(`event:${launch}:automate-run`, JSON.stringify({ session_id: session }));
    const approval = Number(env.store.prepare("INSERT INTO approvals (requesting_agent, requesting_session, action, payload_json) VALUES ('mason', ?, 'Bash', '{}')").run(session).lastInsertRowid);
    expect(listPausedRuns(env.store, { ps: psAllRunning }).runs[0]).toMatchObject({ run_id: RUN, board_column: "parked", lane_counts: { running: 4 } });
    env.store.prepare("UPDATE approvals SET status = 'denied' WHERE id = ?").run(approval);
    expect(listPausedRuns(env.store, { ps: psAllRunning }).runs[0]).toMatchObject({ run_id: RUN, board_column: "working" });
  });

  it("is Parked once every lane has settled and nothing moves it without a Resume", () => {
    const none: PsRead = () => undefined;
    expect(listPausedRuns(env.store, { ps: none }).runs[0]).toMatchObject({ run_id: RUN, board_column: "parked", lanes: [], parked_lanes: LANES.map(([lane]) => ({ lane, state: "stopped" })) });
  });
});

describe("while the run's own coordinator holds the run lock (D196)", () => {
  /** The lock as `run-lock.sh` writes it; this test's own process stands in for the coordinator. */
  const lock = (owner: string, pid = process.pid): void => {
    mkdirSync(join(env.checkout, ".supervisor", "run.lock"), { recursive: true });
    writeFileSync(join(env.checkout, ".supervisor", "run.lock", "meta"), `pid\t${pid}\nowner\t${owner}\nsession_id\ts-1\nts\t1798092993\n`);
  };

  it("the run is served as going, in Working, and is still never one to resume", () => {
    lock(`automate-lanes:${RUN}`);
    const list = listPausedRuns(env.store, { ps: psAllRunning });
    expect(list.runs).toEqual([]);
    expect(list.going).toEqual([expect.objectContaining({ run_id: RUN, board_column: "working", stranded: false, lane_counts: expect.objectContaining({ running: 4 }) })]);
    expect(list.going[0]?.blocked).not.toBeNull();
    expect(list.going[0]?.reply_blocked).not.toBeNull();
  });

  it("is Working with no lane in flight, and Parked while a lane waits on the owner", () => {
    lock(`automate:${RUN}`);
    expect(listPausedRuns(env.store, { ps: () => undefined }).going[0]).toMatchObject({ run_id: RUN, board_column: "working", stranded: false, blocked: "run_live" });
    question("L2");
    expect(listPausedRuns(env.store, { ps: (pid) => (pid === 76894 ? undefined : psAllRunning(pid)) }).going[0]).toMatchObject({ board_column: "parked" });
  });

  it("a lock that names another run, or whose holder is gone, makes nothing going", () => {
    lock("supervisor:other");
    expect(listPausedRuns(env.store, { ps: psAllRunning }).going).toEqual([]);
    lock(`automate-lanes:${RUN}`, 2 ** 30);
    const list = listPausedRuns(env.store, { ps: psAllRunning });
    expect(list.going).toEqual([]);
    expect(list.runs).toHaveLength(1);
  });
});

describe("boardColumnOf (D129)", () => {
  const running = [{ lane: "L1", state: "running" }, { lane: "L2", state: "resuming" }] as const;
  it("is working only for a running file whose own lanes are in flight with nothing waiting on the owner", () => {
    expect(boardColumnOf({ status: "running", lanes: running }, false)).toBe("working");
    expect(boardColumnOf({ status: "running", lanes: running }, true)).toBe("parked");
    expect(boardColumnOf({ status: "paused", lanes: running }, false)).toBe("parked");
    expect(boardColumnOf({ status: "running", lanes: [] }, false)).toBe("parked");
    expect(boardColumnOf({ status: "running", lanes: [...running, { lane: "L3", state: "awaiting_input" }] }, false)).toBe("parked");
  });
});
