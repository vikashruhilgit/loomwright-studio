// D98 done-gate: the 2026-12-15 wake loop of run automate-2026-12-09-005520 replayed on a COPY of the owner's studio.db.
//
// Opt-in, never in CI: it runs only when `D98_LIVE_DB` names a backup copy (`sqlite3 -readonly
// ~/.loomwright-studio/studio.db ".backup <dir>/studio.db"`, with `cp -R ~/.loomwright-studio/run-steps <dir>/`), and
// refuses any path under the live data dir. The copy goes to a temp dir, is rolled back to 07:48:38.9Z (just before
// the first step's end, event 123584; its append-only triggers are dropped there, never on the live file), and every
// event the live kernel recorded after that is put back in order, except the ones the kernel derives itself
// (`run_step_ended`, `run_step_settled`, `coordinator_wake`, which the kernel under test writes anew). At each moment the
// live kernel settled a step (events 123607, 123674, 123771) the kernel under test runs its own step check. The run's
// checkout is a temp copy of its run file alone, so the live checkout's current lock and lanes are not read. No
// process, Loomwright script or model runs. Results: `docs/evidence/d98-step-loop-replay-2026-12-15.md`.
import { copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import Database from "better-sqlite3";
import { afterEach, describe, expect, it } from "vitest";
import { STEP_LOOP_CARD_SOURCE } from "../src/approvals/store.js";
import { checkRunSteps } from "../src/sessions/run-steps.js";
import type { RunStepOutcome, RunStepProcs } from "../src/sessions/run-steps.js";
import { Store } from "../src/store/index.js";

const LIVE = process.env.D98_LIVE_DB;
const RUN = "automate-2026-12-09-005520";
const REAL_CHECKOUT = join(homedir(), "studio-work", "loomwright");
const REAL_STEPS = join(homedir(), ".loomwright-studio", "run-steps");
/** The first step end the live kernel recorded (event 123584, 07:48:38.965Z): the copy is rolled back to just before it. */
const FIRST_END = 123584;
/**
 * The live settle moments: 123607, 123674, 123771 (the first shape, two minutes apart), then 124159 (615's
 * `wave-build … --resolved`, an hour's build that STOPPED on local CI, exit 2) and 124216 (617's plain `wave-build`,
 * exit 2). Then the end of the record read (the backup of 09:24:42Z, 619's third build still running).
 */
const SETTLES = ["2026-12-15T07:48:55.027Z", "2026-12-15T07:50:59.046Z", "2026-12-15T07:53:07.916Z", "2026-12-15T09:19:19.003Z", "2026-12-15T09:20:37.706Z"];
const UNTIL = "2026-12-15T09:24:42.556Z";
/** What the kernel under test writes itself: a step's end and settle, and the wake a step's end queued. */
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

function setUp(): { store: Store; later: Recorded[]; running: Set<number> } {
  if (LIVE === undefined) throw new Error("D98_LIVE_DB is unset");
  if (resolve(LIVE).startsWith(resolve(homedir(), ".loomwright-studio"))) throw new Error("D98_LIVE_DB must be a backup copy, never the live studio.db");
  const tmp = realpathSync(mkdtempSync(join(tmpdir(), "d98-replay-")));
  dirs.push(tmp);
  const data = join(tmp, "data");
  mkdirSync(data, { recursive: true });
  copyFileSync(LIVE, join(data, "studio.db"));
  cpSync(join(dirname(LIVE), "run-steps"), join(tmp, "run-steps"), { recursive: true });
  const checkout = join(tmp, "loomwright");
  mkdirSync(join(checkout, ".supervisor", "automate"), { recursive: true });
  copyFileSync(join(REAL_CHECKOUT, ".supervisor", "automate", `${RUN}.md`), join(checkout, ".supervisor", "automate", `${RUN}.md`));
  const db = new Database(join(data, "studio.db"));
  db.pragma("foreign_keys = OFF");
  const triggers = db.prepare<[], { sql: string }>("SELECT sql FROM sqlite_master WHERE type = 'trigger' AND tbl_name = 'events'").all();
  db.exec("DROP TRIGGER IF EXISTS events_no_delete; DROP TRIGGER IF EXISTS events_no_update;");
  const later = db.prepare<[number, string], Recorded>("SELECT id, at, kind, actor, task_id, session_id, payload_json FROM events WHERE id >= ? AND at <= ? ORDER BY id").all(FIRST_END, UNTIL);
  const cut = later[0]?.at ?? "";
  db.prepare("DELETE FROM events WHERE id >= ?").run(FIRST_END);
  db.prepare("DELETE FROM event_queue WHERE enqueued_at >= ?").run(cut);
  db.prepare("DELETE FROM approvals WHERE requested_at >= ?").run(cut);
  db.prepare("DELETE FROM notifications WHERE created_at >= ?").run(cut);
  // At the cut the run's coordinator was 607 (the watchdog's wake, queue 14793); later sessions record their own as they come.
  db.prepare("UPDATE lane_runs SET coordinator_session = 607, settled_at = NULL WHERE parent_run_id = ?").run(RUN);
  // The run's checkout and its steps' files now point at the temp copies.
  for (const t of ["events", "event_queue", "lane_runs", "sessions"]) {
    const cols = t === "events" || t === "event_queue" ? ["payload_json"] : t === "lane_runs" ? ["checkout"] : ["cwd"];
    for (const c of cols) db.prepare(`UPDATE ${t} SET ${c} = replace(replace(${c}, ?, ?), ?, ?)`).run(REAL_STEPS, join(tmp, "run-steps"), REAL_CHECKOUT, checkout);
  }
  for (const t of triggers) if (/events_no_(delete|update)/.test(t.sql)) db.exec(t.sql);
  db.close();
  const fix = (r: Recorded): Recorded => ({ ...r, payload_json: r.payload_json === null ? null : r.payload_json.split(REAL_STEPS).join(join(tmp, "run-steps")).split(REAL_CHECKOUT).join(checkout) });
  // A step with no exit file in the backup was still building when it was taken: its group is alive.
  const running = new Set<number>();
  for (const d of readdirSync(join(tmp, "run-steps"))) {
    if (existsSync(join(tmp, "run-steps", d, "exit"))) continue;
    running.add((JSON.parse(readFileSync(join(tmp, "run-steps", d, "marker.json"), "utf8")) as { pgid: number }).pgid);
  }
  return { store: new Store({ dataDir: data }), later: later.map(fix), running };
}

describe.skipIf(LIVE === undefined)("D98 replay of the 2026-12-15 wake loop on a copy of the owner's studio.db", () => {
  it("the loop breaks at the ceiling: two wakes, not three, then one card naming the repeated wave-build", async () => {
    const { store, later, running } = setUp();
    // Every group is gone but the ones still building when the backup was taken.
    const procs: RunStepProcs = { spawnDetached: () => 0, readLeader: async () => ({ status: "absent" }), isGroupAlive: (pgid) => running.has(pgid), killGroup: async () => true };
    const getSession = (id: number) => store.prepare<[number], { status: string }>("SELECT status FROM sessions WHERE id = ?").get(id);
    const insert = store.prepare("INSERT INTO events (at, kind, actor, task_id, session_id, payload_json) VALUES (?, ?, ?, ?, ?, ?)");
    const outcomes: RunStepOutcome[] = [];
    let i = 0;
    for (const moment of [...SETTLES, UNTIL]) {
      for (; i < later.length && (later[i] as Recorded).at <= moment; i++) {
        const r = later[i] as Recorded;
        if (!derived(r)) insert.run(r.at, r.kind, r.actor, r.task_id, r.session_id, r.payload_json);
      }
      outcomes.push(...(await checkRunSteps(store, { now: () => new Date(moment), getSession, killSwitchEngaged: () => false, procs })));
      // The woken coordinator is delivered (live: sessions 609 and 611 started from these wakes).
      store.prepare("UPDATE event_queue SET status = 'done' WHERE status = 'pending' AND source_ref LIKE 'lw-coordinator-wake:%'").run();
    }
    const wakes = store.prepare<[], string>("SELECT payload_json FROM events WHERE kind = 'coordinator_wake' AND json_extract(payload_json, '$.by') = 'run_step'").pluck().all();
    const cards = store.prepare<[string], { id: number; status: string }>("SELECT id, status FROM approvals WHERE json_extract(payload_json, '$.source') = ?").all(STEP_LOOP_CARD_SOURCE);
    const display = store.prepare<[number], string>("SELECT json_extract(payload_json, '$.display') FROM events WHERE kind = 'approval_requested' AND json_extract(payload_json, '$.id') = ?").pluck().get(cards[0]?.id ?? -1);
    const loop = store.prepare<[], string>("SELECT payload_json FROM events WHERE kind = 'run_step_loop'").pluck().all();
    console.log(`[d98-replay] outcomes: ${JSON.stringify(outcomes)}`);
    console.log(`[d98-replay] run_step wakes: ${wakes.length}; cards: ${JSON.stringify(cards)}; run_step_loop: ${JSON.stringify(loop)}`);
    console.log(`[d98-replay] card display:\n${display}`);
    // The second shape counts too: 615's hour-long `--resolved` build and 617's plain one are the same step failing,
    // with only the 08:15 watchdog wake (a timer) and the owner's Leave it on its card #194 (no wake) between.
    expect(outcomes.map((o) => o.settled)).toEqual(["woke", "woke", "looped", "looped", "looped"]);
    expect(wakes).toHaveLength(2);
    expect(cards).toEqual([{ id: expect.any(Number), status: "pending" }]);
    expect(display).toMatch(/1\. Session 607's step exited 1 .*already exists/);
    expect(display).toMatch(/2\. Session 609's step exited 2 .*STOPPED/);
    expect(display).toMatch(/3\. Session 611's step exited 1 .*conflict pack/);
    // The watchdog's wake at 08:15 (a timer, not news) and the owner's no on the watchdog's card leave it standing.
    expect(loop.map((l) => (JSON.parse(l) as { card: string; repeats: number }).card)).toEqual(["raised", "pending", "pending"]);
    expect(loop.map((l) => (JSON.parse(l) as { repeats: number }).repeats)).toEqual([2, 3, 4]);
    store.close();
  });
});
