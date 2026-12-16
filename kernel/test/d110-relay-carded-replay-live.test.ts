// D110 done-gate: the 2026-12-16 08:56:07Z end of coordinator 667's lane-wait (step …31c750, event 127863) replayed on a
// COPY of the owner's studio.db.
//
// Opt-in, never in CI: it runs only when `D110_LIVE_DB` names a backup copy (`sqlite3 -readonly
// ~/.loomwright-studio/studio.db ".backup <dir>/studio.db"`), and refuses any path under the live data dir. The step's
// output is read from a copy beside it (`<dir>/step-31c750-output.log`, copied from the step's `output.log`). The copy is
// rolled back to just before the step's end (event 127863, 08:56:07.291Z), so the ledger holds the step open with its
// exit file (0) and output as the wrapper left them; lane L20's inbox is a stubbed `lane-status --inbox --json` built from
// the question as the kernel recorded it (127872: header LP-SAVE-NOTE, options "Save and exit" / "Discard"). The run's
// checkout is a temp copy of its run file alone. No process, Loomwright script or model runs.
// - As live (the question cardable, its card not yet raised: the step check ran before the lane-question pass): settled
//   `carded`, no coordinator wake, nothing queued, so 670 would not have started.
// - The control, the same moment with the question one Studio cannot card (one option): the live wake, as 127865/127866
//   (`coordinator_wake` with `keys: []`, `by: run_step`, then `settled: woke`).
import { copyFileSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import Database from "better-sqlite3";
import { afterEach, describe, expect, it } from "vitest";
import type { ScriptRun } from "../src/loomwright/lanes.js";
import { checkRunSteps } from "../src/sessions/run-steps.js";
import type { RunStepProcs } from "../src/sessions/run-steps.js";
import { Store } from "../src/store/index.js";

const LIVE = process.env.D110_LIVE_DB;
const RUN = "automate-2026-12-09-005520";
const REAL_CHECKOUT = join(homedir(), "studio-work", "loomwright");
const REAL_DATA = join(homedir(), ".loomwright-studio");
const STEP = "20261216T073505502Z-31c750";
const END = { cut: 127863, at: "2026-12-16T08:56:07.291Z", coordinator: 667, notified: 127872 } as const;

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

/** A temp copy rolled back to just before the step's end; the step's files and the run's checkout are temp copies. */
function setUp(): { store: Store; asked: Record<string, unknown> } {
  if (LIVE === undefined) throw new Error("D110_LIVE_DB is unset");
  if (resolve(LIVE).startsWith(resolve(REAL_DATA))) throw new Error("D110_LIVE_DB must be a backup copy, never the live studio.db");
  const tmp = realpathSync(mkdtempSync(join(tmpdir(), "d110-replay-")));
  dirs.push(tmp);
  const data = join(tmp, "data");
  mkdirSync(data, { recursive: true });
  copyFileSync(LIVE, join(data, "studio.db"));
  const stepDir = join(data, "run-steps", `step-${STEP}`);
  mkdirSync(stepDir, { recursive: true });
  copyFileSync(join(dirname(LIVE), "step-31c750-output.log"), join(stepDir, "output.log"));
  writeFileSync(join(stepDir, "exit"), "0\n");
  const checkout = join(tmp, "loomwright");
  mkdirSync(join(checkout, ".supervisor", "automate"), { recursive: true });
  copyFileSync(join(REAL_CHECKOUT, ".supervisor", "automate", `${RUN}.md`), join(checkout, ".supervisor", "automate", `${RUN}.md`));
  const db = new Database(join(data, "studio.db"));
  const asked = JSON.parse(db.prepare<[number], string>("SELECT payload_json FROM events WHERE id = ?").pluck().get(END.notified) ?? "{}") as Record<string, unknown>;
  db.pragma("foreign_keys = OFF");
  const triggers = db.prepare<[], { sql: string }>("SELECT sql FROM sqlite_master WHERE type = 'trigger' AND tbl_name IN ('events', 'approvals')").all();
  for (const t of db.prepare<[], string>("SELECT name FROM sqlite_master WHERE type = 'trigger' AND tbl_name IN ('events', 'approvals')").pluck().all()) db.exec(`DROP TRIGGER IF EXISTS "${t}"`);
  db.prepare("DELETE FROM events WHERE id >= ?").run(END.cut);
  db.prepare("DELETE FROM event_queue WHERE enqueued_at >= ?").run(END.at);
  db.prepare("DELETE FROM approvals WHERE requested_at >= ?").run(END.at);
  db.prepare("DELETE FROM notifications WHERE created_at >= ?").run(END.at);
  db.prepare("DELETE FROM sessions WHERE started_at >= ?").run(END.at);
  db.prepare("UPDATE lane_runs SET coordinator_session = ?, settled_at = NULL WHERE parent_run_id = ?").run(END.coordinator, RUN);
  for (const [t, c] of [["events", "payload_json"], ["event_queue", "payload_json"], ["lane_runs", "checkout"], ["sessions", "cwd"], ["approvals", "payload_json"]] as const) {
    db.prepare(`UPDATE ${t} SET ${c} = replace(${c}, ?, ?)`).run(join(REAL_DATA, "run-steps"), join(data, "run-steps"));
    db.prepare(`UPDATE ${t} SET ${c} = replace(${c}, ?, ?)`).run(REAL_CHECKOUT, checkout);
  }
  for (const t of triggers) db.exec(t.sql);
  db.close();
  return { store: new Store({ dataDir: data }), asked };
}

/** L20's inbox at 08:56:07Z, from the question as the kernel recorded it; `options` overridden for the control. */
const inboxOf =
  (asked: Record<string, unknown>, options?: readonly string[]): ScriptRun =>
  async () => ({
    code: 0,
    stdout: `${JSON.stringify({ questions: [{ lane: asked.lane, tool_use_id: asked.tool_use_id, header: asked.header, question: asked.question, options: options ?? asked.options, asked_at: "2026-12-16T08:55:49Z" }] })}\n`,
    stderr: "",
  });
const procs: RunStepProcs = { spawnDetached: () => 0, readLeader: async () => ({ status: "absent" }), isGroupAlive: () => false, killGroup: async () => true };

describe.skipIf(LIVE === undefined)("D110 replay of the 2026-12-16 08:56:07Z lane-wait relay end on a copy of the owner's studio.db", () => {
  const pass = async (options?: readonly string[]) => {
    const { store, asked } = setUp();
    const getSession = (id: number) => store.prepare<[number], { status: string }>("SELECT status FROM sessions WHERE id = ?").get(id);
    const out = await checkRunSteps(store, { now: () => new Date(END.at), getSession, killSwitchEngaged: () => false, procs, installOf: () => "/lw/18.23.0", run: inboxOf(asked, options) });
    const rows = (kind: string) => store.prepare<[string, number], string>("SELECT payload_json FROM events WHERE kind = ? AND id >= ? ORDER BY id").pluck().all(kind, END.cut).map((p) => JSON.parse(p) as Record<string, unknown>);
    const result = {
      asked,
      out,
      ended: rows("run_step_ended"),
      wakes: rows("coordinator_wake"),
      settled: rows("run_step_settled"),
      queued: store.prepare<[], number>("SELECT COUNT(*) FROM event_queue WHERE status = 'pending' AND source_ref LIKE 'lw-coordinator-wake:%'").pluck().get(),
    };
    store.close();
    return result;
  };

  it("as live, the step settles carded and wakes nothing; with a question Studio cannot card, it wakes as 127865/127866", async () => {
    const live = await pass();
    console.log(`[d110-replay] as live at ${END.at}: ${JSON.stringify(live.out)}; ended ${JSON.stringify(live.ended)}; wakes ${live.wakes.length}; settled ${JSON.stringify(live.settled)}; queued ${String(live.queued)}`);
    expect(live.asked).toMatchObject({ lane: "L20", tool_use_id: "toolu_013unnWHVxmYcZF3HLYumoP2", header: "LP-SAVE-NOTE", approval_id: 208 });
    expect(live.ended).toEqual([expect.objectContaining({ step: STEP, outcome: "exited", code: 0 })]);
    expect(String(live.ended[0]?.last_line)).toMatch(/^lane-wait: relay — show each question to the owner verbatim/);
    expect(live.out).toEqual([{ step: STEP, ended: "exited", settled: "carded", why: "lane_questions_carded: L20 toolu_013unnWHVxmYcZF3HLYumoP2" }]);
    expect(live.wakes).toEqual([]);
    expect(live.settled).toEqual([{ step: STEP, settled: "carded", run_id: RUN, questions: [{ lane: "L20", tool_use_id: "toolu_013unnWHVxmYcZF3HLYumoP2" }] }]);
    expect(live.queued).toBe(0);
    const control = await pass(["Save and exit"]);
    console.log(`[d110-replay] control (one option, no card possible): ${JSON.stringify(control.out)}; wakes ${JSON.stringify(control.wakes)}; settled ${JSON.stringify(control.settled)}; queued ${String(control.queued)}`);
    expect(control.out).toEqual([expect.objectContaining({ step: STEP, ended: "exited", settled: "woke" })]);
    expect(control.wakes).toEqual([expect.objectContaining({ lane_run: 2, parent_run_id: RUN, keys: [], joined: false, by: "run_step", step: STEP, outcome: "exited" })]);
    expect(control.settled).toEqual([expect.objectContaining({ step: STEP, settled: "woke" })]);
    expect(control.queued).toBe(1);
  });
});
