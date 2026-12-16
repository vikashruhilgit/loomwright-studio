// D101 done-gate: the 2026-12-15 no-progress wakes of run automate-2026-12-09-005520 replayed on a COPY of the owner's
// studio.db.
//
// Opt-in, never in CI: it runs only when `D101_LIVE_DB` names a backup copy (`sqlite3 -readonly
// ~/.loomwright-studio/studio.db ".backup <dir>/studio.db"`, with `cp -R ~/.loomwright-studio/run-steps <dir>/`), and
// refuses any path under the live data dir. Each case copies it to a temp dir and rolls it back to just before one live
// moment (its append-only triggers are dropped there, never on the live file):
// - the step loop: back to just before c46c73's end (event 125998, 17:28:08.558Z), then every later event the live
//   kernel recorded is put back in order but the ones it derives itself (step ends and settles, and the wakes they
//   queued), and the kernel under test runs its own step check at each live settle (17:28:08.560Z, 17:38:33.499Z). A
//   step's exit file is hidden until its live end, and its group reads alive until then.
// - the restart re-arm: back to just before each live re-arm (125908 at 17:18:58.839Z, 126265 at 18:06:31.746Z), and
//   D81's `policyRearm` is asked as the kernel started then would have asked it.
// The run's checkout is a temp copy of its run file alone. No process, Loomwright script or model runs. Results:
// `docs/evidence/d101-no-progress-wakes-replay-2026-12-15.md`.
import { copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import Database from "better-sqlite3";
import { afterEach, describe, expect, it } from "vitest";
import { STEP_LOOP_CARD_SOURCE } from "../src/approvals/store.js";
import { policyRearm } from "../src/loomwright/coordinator-wake.js";
import { openLaneRuns } from "../src/loomwright/lane-watch.js";
import type { LaneRunRow } from "../src/loomwright/lane-watch.js";
import { checkRunSteps } from "../src/sessions/run-steps.js";
import type { RunStepOutcome, RunStepProcs } from "../src/sessions/run-steps.js";
import { Store } from "../src/store/index.js";

const LIVE = process.env.D101_LIVE_DB;
const RUN = "automate-2026-12-09-005520";
const REAL_CHECKOUT = join(homedir(), "studio-work", "loomwright");
const REAL_STEPS = join(homedir(), ".loomwright-studio", "run-steps");
/** What the kernel under test writes itself: a step's end and settle, the loop's records, and the wake a step's end queued. */
const DERIVED = ["run_step_ended", "run_step_settled", "run_step_loop", "run_step_loop_settled"];
const derived = (r: { readonly kind: string; readonly payload_json: string | null }): boolean => DERIVED.includes(r.kind) || (r.kind === "coordinator_wake" && (r.payload_json ?? "").includes('"by":"run_step"'));

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

interface Recorded {
  readonly id: number;
  readonly at: string;
  readonly kind: string;
  readonly actor: string | null;
  readonly task_id: number | null;
  readonly session_id: number | null;
  readonly payload_json: string | null;
}

/** A temp copy rolled back to just before event `cut`, the linked run's coordinator set to `coordinator`; the later events to put back up to `until`. */
function setUp(cut: number, coordinator: number, until: string): { store: Store; later: Recorded[]; steps: string; checkout: string } {
  if (LIVE === undefined) throw new Error("D101_LIVE_DB is unset");
  if (resolve(LIVE).startsWith(resolve(homedir(), ".loomwright-studio"))) throw new Error("D101_LIVE_DB must be a backup copy, never the live studio.db");
  const tmp = realpathSync(mkdtempSync(join(tmpdir(), "d101-replay-")));
  dirs.push(tmp);
  const data = join(tmp, "data");
  mkdirSync(data, { recursive: true });
  copyFileSync(LIVE, join(data, "studio.db"));
  const steps = join(tmp, "run-steps");
  cpSync(join(dirname(LIVE), "run-steps"), steps, { recursive: true });
  const checkout = join(tmp, "loomwright");
  mkdirSync(join(checkout, ".supervisor", "automate"), { recursive: true });
  copyFileSync(join(REAL_CHECKOUT, ".supervisor", "automate", `${RUN}.md`), join(checkout, ".supervisor", "automate", `${RUN}.md`));
  const db = new Database(join(data, "studio.db"));
  db.pragma("foreign_keys = OFF");
  const triggers = db.prepare<[], { sql: string }>("SELECT sql FROM sqlite_master WHERE type = 'trigger' AND tbl_name = 'events'").all();
  db.exec("DROP TRIGGER IF EXISTS events_no_delete; DROP TRIGGER IF EXISTS events_no_update;");
  const later = db.prepare<[number, string], Recorded>("SELECT id, at, kind, actor, task_id, session_id, payload_json FROM events WHERE id >= ? AND at <= ? ORDER BY id").all(cut, until);
  const at = db.prepare<[number], string>("SELECT at FROM events WHERE id = ?").pluck().get(cut) ?? "";
  db.prepare("DELETE FROM events WHERE id >= ?").run(cut);
  db.prepare("DELETE FROM event_queue WHERE enqueued_at >= ?").run(at);
  db.prepare("DELETE FROM approvals WHERE requested_at >= ?").run(at);
  db.prepare("DELETE FROM notifications WHERE created_at >= ?").run(at);
  // Sessions started after the cut had not started yet.
  db.prepare("DELETE FROM sessions WHERE started_at >= ?").run(at);
  db.prepare("UPDATE lane_runs SET coordinator_session = ?, settled_at = NULL WHERE parent_run_id = ?").run(coordinator, RUN);
  for (const t of ["events", "event_queue", "lane_runs", "sessions"]) {
    const cols = t === "events" || t === "event_queue" ? ["payload_json"] : t === "lane_runs" ? ["checkout"] : ["cwd"];
    for (const c of cols) db.prepare(`UPDATE ${t} SET ${c} = replace(replace(${c}, ?, ?), ?, ?)`).run(REAL_STEPS, steps, REAL_CHECKOUT, checkout);
  }
  for (const t of triggers) if (/events_no_(delete|update)/.test(t.sql)) db.exec(t.sql);
  db.close();
  const fix = (r: Recorded): Recorded => ({ ...r, payload_json: r.payload_json === null ? null : r.payload_json.split(REAL_STEPS).join(steps).split(REAL_CHECKOUT).join(checkout) });
  return { store: new Store({ dataDir: data }), later: later.map(fix), steps, checkout };
}

const runOf = (store: Store): LaneRunRow => openLaneRuns(store).find((r) => r.parent_run_id === RUN) as LaneRunRow;

describe.skipIf(LIVE === undefined)("D101 replay of the 2026-12-15 no-progress wakes on a copy of the owner's studio.db", () => {
  it("the step loop: c46c73's end wakes, 640's lane-wait end (the third no-news wake after the owner's 16:49Z answer) is held with one card", async () => {
    const UNTIL = "2026-12-15T17:38:34.000Z";
    const { store, later, steps } = setUp(125998, 643, UNTIL);
    // Each step's live end: its exit file is hidden until then, and its group reads alive until then.
    const liveEnd: Record<string, string> = { "20261215T172001278Z-c46c73": "2026-12-15T17:28:08.558Z", "20261215T164942982Z-5b8876": "2026-12-15T17:38:33.498Z" };
    for (const s of Object.keys(liveEnd)) renameSync(join(steps, `step-${s}`, "exit"), join(steps, `step-${s}`, "exit.hidden"));
    const pgidOf = (d: string): number => (JSON.parse(readFileSync(join(steps, d, "marker.json"), "utf8")) as { pgid: number }).pgid;
    const procs: RunStepProcs = { spawnDetached: () => 0, readLeader: async () => ({ status: "absent" }), isGroupAlive: (pgid) => readdirSync(steps).some((d) => pgidOf(d) === pgid && !existsSync(join(steps, d, "exit"))), killGroup: async () => true };
    const getSession = (id: number) => store.prepare<[number], { status: string }>("SELECT status FROM sessions WHERE id = ?").get(id);
    const insert = store.prepare("INSERT INTO events (at, kind, actor, task_id, session_id, payload_json) VALUES (?, ?, ?, ?, ?, ?)");
    const outcomes: RunStepOutcome[] = [];
    let i = 0;
    for (const moment of ["2026-12-15T17:28:08.560Z", "2026-12-15T17:38:33.499Z", UNTIL]) {
      for (; i < later.length && (later[i] as Recorded).at <= moment; i++) {
        const r = later[i] as Recorded;
        if (!derived(r)) insert.run(r.at, r.kind, r.actor, r.task_id, r.session_id, r.payload_json);
      }
      for (const [s, end] of Object.entries(liveEnd)) if (end <= moment && existsSync(join(steps, `step-${s}`, "exit.hidden"))) renameSync(join(steps, `step-${s}`, "exit.hidden"), join(steps, `step-${s}`, "exit"));
      outcomes.push(...(await checkRunSteps(store, { now: () => new Date(moment), getSession, killSwitchEngaged: () => false, procs })));
      // The woken coordinator is delivered (live: 645 started from 643's step end).
      store.prepare("UPDATE event_queue SET status = 'done' WHERE status = 'pending' AND source_ref LIKE 'lw-coordinator-wake:%'").run();
    }
    const cards = store.prepare<[string], { id: number; status: string; payload_json: string }>("SELECT id, status, payload_json FROM approvals WHERE json_extract(payload_json, '$.source') = ?").all(STEP_LOOP_CARD_SOURCE);
    const display = store.prepare<[number], string>("SELECT json_extract(payload_json, '$.display') FROM events WHERE kind = 'approval_requested' AND json_extract(payload_json, '$.id') = ? ORDER BY id DESC LIMIT 1").pluck().get(cards[0]?.id ?? -1);
    const wakes = store.prepare<[], string>("SELECT json_extract(payload_json, '$.step') FROM events WHERE kind = 'coordinator_wake' AND json_extract(payload_json, '$.by') = 'run_step' AND json_extract(payload_json, '$.step') IN ('20261215T172001278Z-c46c73', '20261215T164942982Z-5b8876')").pluck().all();
    console.log(`[d101-replay] outcomes: ${JSON.stringify(outcomes)}`);
    console.log(`[d101-replay] run_step wakes: ${JSON.stringify(wakes)}; cards: ${JSON.stringify(cards.map((c) => ({ id: c.id, status: c.status, chain: (JSON.parse(c.payload_json) as { chain?: unknown }).chain })))}`);
    console.log(`[d101-replay] card display:\n${display}`);
    expect(outcomes.map((o) => [o.step, o.settled])).toEqual([
      ["20261215T172001278Z-c46c73", "woke"],
      ["20261215T164942982Z-5b8876", "looped"],
    ]);
    expect(wakes).toEqual(["20261215T172001278Z-c46c73"]);
    expect(cards).toHaveLength(1);
    expect(JSON.parse((cards[0] as { payload_json: string }).payload_json)).toMatchObject({ chain: "no_progress", kind: "automate-lanes.sh lane-wait", repeats: 2 });
    expect(display).toMatch(/1\. After a kernel restart, .*session 640's turn/);
    expect(display).toMatch(/2\. Session 643's step exited 0 .*lane-wait: relaunch/);
    expect(display).toMatch(/3\. Session 640's step exited 0 .*lane-wait: relaunch/);
    store.close();
  });

  // At 18:06Z two lane-waits of the run were open: 645's (…bf0615, armed 17:30Z) and 647's (…aaf35c). Neither has ended
  // since: both still ran on the owner's machine on 2026-12-16 ~07:10 local, beside 649's (…3a7796).
  for (const [cut, coordinator, startedAt, open] of [
    [125908, 640, "2026-12-15T17:18:55.087Z", ["20261215T164942982Z-5b8876"]],
    [126265, 647, "2026-12-15T18:06:28.137Z", ["20261215T173037962Z-bf0615", "20261215T174109583Z-aaf35c"]],
  ] as const) {
    const step = open.join(" and ");
    it(`the restart re-arm at ${startedAt}: none while the run's lane-wait ${step} runs; with it ended, D81 would re-arm`, () => {
      const { store, checkout } = setUp(cut, coordinator, startedAt);
      const run = runOf(store);
      const doc = { run_status: "running", lanes: [{ lane: "L20", state: "held_for_load" }], waves: [] };
      const ask = () => policyRearm(store, run, doc, ["state L20 held_for_load"], { kernelStartedAt: new Date(startedAt) });
      const now = ask();
      console.log(`[d101-replay] re-arm at ${startedAt} with ${step} open: ${JSON.stringify(now ?? null)}`);
      expect(now).toBeUndefined();
      // The same moment with the step's end recorded: the D81 re-arm the live kernel made (the gate is the only difference).
      for (const s of open) store.prepare("INSERT INTO events (at, kind, actor, session_id, payload_json) VALUES (?, 'run_step_ended', 'kernel', ?, ?)").run(startedAt, coordinator, JSON.stringify({ step: s, run_id: RUN, checkout, outcome: "exited", code: 0, last_line: "x" }));
      const ended = ask();
      console.log(`[d101-replay] re-arm at ${startedAt} with ${step} ended: ${JSON.stringify(ended ?? null)}`);
      expect(ended).toMatchObject({ session: coordinator, keys: ["state L20 held_for_load"] });
      store.close();
    });
  }
});
