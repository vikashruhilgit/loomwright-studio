// D114 done-gate: the 2026-12-16 wave-build ends of run automate-2026-12-09-005520 replayed on a COPY of the owner's
// studio.db.
//
// Opt-in, never in CI: it runs only when `D114_LIVE_DB` names a backup copy (`sqlite3 -readonly
// ~/.loomwright-studio/studio.db ".backup <dir>/studio.db"`), and refuses any path under the live data dir. Each step's
// output is read from a copy beside it (`<dir>/step-<short>-output.log`, copied from the step's `output.log`). Each case
// rolls a fresh temp copy back to just before one step's end, so the ledger holds that step open with its exit file and
// output as the wrapper left them, and the run's coordinator is the session the live settle woke for. Every other open
// step's group reads alive (…adcf58 was still running at 13:18). No process, Loomwright script or model runs.
// - …3deba8 (session 688, event 129050, 12:09:22Z), refused on …78f8ea's lock: live it woke a coordinator (queue 15255);
//   now it settles `duplicate` and wakes nothing.
// - …78f8ea (session 686, event 129215, settled 13:15:28Z), STOPPED on local CI: live its wake (queue 15272) carried no
//   reason and 694's prompt was the bare --resume; now the wake names the step and its note carries the whole STOPPED
//   line, the CI log path included (the ledger's `last_line` cut it at 300 characters).
// - …f50a3e (session 694, event 129365, 13:18:36Z), refused on …adcf58's lock: live D98's chain counted 3 (event 129368,
//   card #212 "failed 3 times in a row"); now the chain of the run's one real failure counts 1, the refusal settles
//   `duplicate`, and no card is raised.
import { copyFileSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import Database from "better-sqlite3";
import { afterEach, describe, expect, it } from "vitest";
import { AUTOMATE_RUN_KEY } from "../src/automate/launch.js";
import { openLaneRuns } from "../src/loomwright/lane-watch.js";
import type { LaneRunRow } from "../src/loomwright/lane-watch.js";
import { checkRunSteps, stepWakeNote } from "../src/sessions/run-steps.js";
import type { RunStepProcs } from "../src/sessions/run-steps.js";
import { stepLoopOf } from "../src/sessions/step-loop.js";
import { Store } from "../src/store/index.js";

const LIVE = process.env.D114_LIVE_DB;
const RUN = "automate-2026-12-09-005520";
const REAL_CHECKOUT = join(homedir(), "studio-work", "loomwright");
const REAL_DATA = join(homedir(), ".loomwright-studio");
const STEPS = {
  dup1: { step: "20261216T120859705Z-3deba8", short: "3deba8", pgid: 47594, code: 1, cut: 129050, now: "2026-12-16T12:09:22.285Z", coordinator: 688 },
  build: { step: "20261216T120545377Z-78f8ea", short: "78f8ea", pgid: 68038, code: 2, cut: 129215, now: "2026-12-16T13:15:28.181Z", coordinator: 692 },
  dup2: { step: "20261216T131813035Z-f50a3e", short: "f50a3e", pgid: 72031, code: 1, cut: 129365, now: "2026-12-16T13:18:36.933Z", coordinator: 694 },
} as const;
type Case = (typeof STEPS)[keyof typeof STEPS];

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

/** A temp copy rolled back to just before `c`'s end; its step files and the run's checkout are temp copies. */
function setUp(c: Case): { store: Store; checkout: string; recorded: (id: number) => Record<string, unknown> } {
  if (LIVE === undefined) throw new Error("D114_LIVE_DB is unset");
  if (resolve(LIVE).startsWith(resolve(REAL_DATA))) throw new Error("D114_LIVE_DB must be a backup copy, never the live studio.db");
  const tmp = realpathSync(mkdtempSync(join(tmpdir(), "d114-replay-")));
  dirs.push(tmp);
  const data = join(tmp, "data");
  mkdirSync(data, { recursive: true });
  copyFileSync(LIVE, join(data, "studio.db"));
  const stepDir = join(data, "run-steps", `step-${c.step}`);
  mkdirSync(stepDir, { recursive: true });
  copyFileSync(join(dirname(LIVE), `step-${c.short}-output.log`), join(stepDir, "output.log"));
  writeFileSync(join(stepDir, "exit"), `${c.code}\n`);
  const checkout = join(tmp, "loomwright");
  mkdirSync(join(checkout, ".supervisor", "automate"), { recursive: true });
  copyFileSync(join(REAL_CHECKOUT, ".supervisor", "automate", `${RUN}.md`), join(checkout, ".supervisor", "automate", `${RUN}.md`));
  const db = new Database(join(data, "studio.db"));
  const live = new Map(db.prepare<[], { id: number; payload_json: string }>("SELECT id, payload_json FROM events WHERE id IN (129052, 129280, 129368)").all().map((r) => [r.id, JSON.parse(r.payload_json) as Record<string, unknown>]));
  db.pragma("foreign_keys = OFF");
  const triggers = db.prepare<[], { sql: string }>("SELECT sql FROM sqlite_master WHERE type = 'trigger' AND tbl_name IN ('events', 'approvals')").all();
  for (const t of db.prepare<[], string>("SELECT name FROM sqlite_master WHERE type = 'trigger' AND tbl_name IN ('events', 'approvals')").pluck().all()) db.exec(`DROP TRIGGER IF EXISTS "${t}"`);
  const cutAt = db.prepare<[number], string>("SELECT at FROM events WHERE id = ?").pluck().get(c.cut) as string;
  db.prepare("DELETE FROM events WHERE id >= ?").run(c.cut);
  db.prepare("DELETE FROM event_queue WHERE enqueued_at >= ?").run(cutAt);
  db.prepare("DELETE FROM approvals WHERE requested_at >= ?").run(cutAt);
  db.prepare("DELETE FROM notifications WHERE created_at >= ?").run(cutAt);
  db.prepare("DELETE FROM sessions WHERE started_at >= ?").run(cutAt);
  db.prepare("UPDATE sessions SET status = 'completed' WHERE id = ?").run(c.coordinator);
  db.prepare("UPDATE lane_runs SET coordinator_session = ?, settled_at = NULL WHERE parent_run_id = ?").run(c.coordinator, RUN);
  for (const [t, col] of [["events", "payload_json"], ["event_queue", "payload_json"], ["lane_runs", "checkout"], ["sessions", "cwd"], ["approvals", "payload_json"]] as const) {
    db.prepare(`UPDATE ${t} SET ${col} = replace(${col}, ?, ?)`).run(join(REAL_DATA, "run-steps"), join(data, "run-steps"));
    db.prepare(`UPDATE ${t} SET ${col} = replace(${col}, ?, ?)`).run(REAL_CHECKOUT, checkout);
  }
  for (const t of triggers) db.exec(t.sql);
  db.close();
  return { store: new Store({ dataDir: data }), checkout, recorded: (id) => live.get(id) ?? {} };
}

/** One settle pass at the live settle's moment: only `c`'s group is gone. */
async function pass(c: Case) {
  const { store, checkout, recorded } = setUp(c);
  const procs: RunStepProcs = { spawnDetached: () => 0, readLeader: async () => ({ status: "absent" }), isGroupAlive: (pgid) => pgid !== c.pgid, killGroup: async () => true };
  const getSession = (id: number) => store.prepare<[number], { status: string }>("SELECT status FROM sessions WHERE id = ?").get(id);
  const out = await checkRunSteps(store, { now: () => new Date(c.now), getSession, killSwitchEngaged: () => false, procs });
  const rows = (kind: string) => store.prepare<[string, number], string>("SELECT payload_json FROM events WHERE kind = ? AND id >= ? ORDER BY id").pluck().all(kind, c.cut).map((p) => JSON.parse(p) as Record<string, unknown>);
  const run = openLaneRuns(store).find((r) => r.parent_run_id === RUN) as LaneRunRow;
  const queued = store
    .prepare<[], string>("SELECT payload_json FROM event_queue WHERE status = 'pending' AND source_ref LIKE 'lw-coordinator-wake:%'")
    .pluck()
    .all()
    .map((p) => (JSON.parse(p) as Record<string, Record<string, unknown>>)[AUTOMATE_RUN_KEY] as Record<string, unknown>);
  return { store, checkout, run, out, recorded, wakes: rows("coordinator_wake"), settled: rows("run_step_settled"), loops: rows("run_step_loop"), cards: store.prepare("SELECT COUNT(*) FROM approvals WHERE requested_at >= ?").pluck().get(c.now) as number, queued };
}

describe.skipIf(LIVE === undefined)("D114 replay of the 2026-12-16 wave-build ends on a copy of the owner's studio.db", () => {
  it("…3deba8, refused on …78f8ea's lock: live it woke a coordinator; now it settles duplicate and wakes nothing", async () => {
    const r = await pass(STEPS.dup1);
    console.log(`[d114-replay] 3deba8 at ${STEPS.dup1.now}: live wake ${JSON.stringify(r.recorded(129052))}; now ${JSON.stringify(r.out)}; wakes ${r.wakes.length}; queued ${r.queued.length}`);
    expect(r.recorded(129052)).toMatchObject({ by: "run_step", step: STEPS.dup1.step, queue_id: 15255 });
    expect(r.out).toEqual([{ step: STEPS.dup1.step, ended: "exited", settled: "duplicate", why: `lock_refused: held by step ${STEPS.build.step}` }]);
    expect(r.wakes).toEqual([]);
    expect(r.queued).toEqual([]);
    r.store.close();
  });

  it("…78f8ea, STOPPED: the wake names the step, and the note carries the whole STOPPED line with its CI log path", async () => {
    const r = await pass(STEPS.build);
    const note = stepWakeNote(r.store, STEPS.build.step, RUN) as string;
    console.log(`[d114-replay] 78f8ea at ${STEPS.build.now}: live wake ${JSON.stringify(r.recorded(129280))}; now ${JSON.stringify(r.out)}; queued ${JSON.stringify(r.queued)}\n[d114-replay] note:\n${note}`);
    expect(r.recorded(129280)).toMatchObject({ by: "run_step", step: STEPS.build.step, queue_id: 15272 });
    expect(r.recorded(129280)).not.toHaveProperty("wake_step");
    expect(r.out).toEqual([expect.objectContaining({ step: STEPS.build.step, ended: "exited", settled: "woke" })]);
    expect(r.queued).toEqual([expect.objectContaining({ kind: "resume", run_id: RUN, coordinator_wake: r.run.id, wake_step: STEPS.build.step })]);
    expect(note).toContain(`kernel run step ${STEPS.build.step} (\`automate-wave.sh wave-build\`, started by session 686) exited 2 at `);
    expect(note).toMatch(/wave-build: STOPPED — local CI failed \(exit 1: ci-local: log .*\) — log \/var\/folders\/.*\/ci-local\.log; nothing pushed; worktree kept at /);
    // The chain this end closes: 3deba8's refusal is no link, so it is one failure (live it was two, 129050 and 129215).
    expect(stepLoopOf(r.store, r.run, r.run.checkout, STEPS.build.step)).toMatchObject({ chain: "failed", repeats: 0 });
    r.store.close();
  });

  it("…f50a3e, refused on …adcf58's lock: live the chain counted 3 and raised #212; now it counts 1, the refusal is a duplicate, and no card", async () => {
    const r = await pass(STEPS.dup2);
    const live = r.recorded(129368);
    const chain = stepLoopOf(r.store, r.run, r.run.checkout, STEPS.build.step);
    console.log(`[d114-replay] f50a3e at ${STEPS.dup2.now}: live loop ${JSON.stringify(live)}; now ${JSON.stringify(r.out)}; chain of 78f8ea ${JSON.stringify(chain?.links.map((l) => l.step))}; loops ${r.loops.length}; cards ${r.cards}`);
    expect(live).toMatchObject({ step: STEPS.dup2.step, repeats: 2, approval_id: 212, card: "raised", steps: [STEPS.dup1.step, STEPS.build.step, STEPS.dup2.step] });
    expect(r.out).toEqual([{ step: STEPS.dup2.step, ended: "exited", settled: "duplicate", why: "lock_refused: held by step 20261216T131515065Z-adcf58" }]);
    expect(stepLoopOf(r.store, r.run, r.run.checkout, STEPS.dup2.step)).toBeUndefined();
    expect(chain?.links.map((l) => l.step)).toEqual([STEPS.build.step]);
    expect(r.loops).toEqual([]);
    expect(r.cards).toBe(0);
    expect(r.wakes).toEqual([]);
    r.store.close();
  });
});
