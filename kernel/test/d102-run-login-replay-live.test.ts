// D102 done-gate: the 2026-12-16 expired run login of run automate-2026-12-09-005520 replayed on a COPY of the owner's
// studio.db.
//
// Opt-in, never in CI: it runs only when `D102_LIVE_DB` names a backup copy (`sqlite3 -readonly
// ~/.loomwright-studio/studio.db ".backup <dir>/studio.db"`, with `cp -R ~/.loomwright-studio/run-steps <dir>/`), and
// refuses any path under the live data dir. The copy is rolled back to just before step …bf0615's end (event 126547,
// 02:21:04.541Z), with the run's coordinator 649 as it was then. Every later event the live kernel recorded is put back
// in order but the ones the kernel under test derives itself (step ends and settles, the wakes they queued, and the
// Manager's session 652), and the kernel runs its own step check at each live moment: …bf0615's settle (02:21:04.545Z),
// the first pass after 651 failed (02:21:40Z), …aaf35c's settle (02:23:55.881Z), and a later quiet pass. 651 is put back
// as the live kernel ran it (the woken resume, linked, then `failed:auth` on `cli-login` with its own output). A
// step's exit file is hidden until its live end, and its group reads alive until then. The run's checkout is a temp
// copy of its run file alone. No process, Loomwright script or model runs. Results:
// `docs/evidence/d102-run-login-replay-2026-12-16.md`.
import { copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import Database from "better-sqlite3";
import { afterEach, describe, expect, it } from "vitest";
import { decideApproval, RUN_LOGIN_CARD_SOURCE } from "../src/approvals/store.js";
import { wakeBlock } from "../src/loomwright/coordinator-wake.js";
import { openLaneRuns } from "../src/loomwright/lane-watch.js";
import type { LaneRunRow } from "../src/loomwright/lane-watch.js";
import { checkRunSteps } from "../src/sessions/run-steps.js";
import type { RunStepOutcome, RunStepProcs } from "../src/sessions/run-steps.js";
import { isRunLoginFailure } from "../src/sessions/run-login.js";
import { Store } from "../src/store/index.js";

const LIVE = process.env.D102_LIVE_DB;
const RUN = "automate-2026-12-09-005520";
const REAL_CHECKOUT = join(homedir(), "studio-work", "loomwright");
const REAL_STEPS = join(homedir(), ".loomwright-studio", "run-steps");
const CUT = 126547;
const FIRST = "20261215T173037962Z-bf0615";
const SECOND = "20261215T174109583Z-aaf35c";
const DERIVED = ["run_step_ended", "run_step_settled", "notification_created", "coordinator_wake", "event_enqueued", "event_done"];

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

describe.skipIf(LIVE === undefined)("D102 replay of the 2026-12-16 expired run login on a copy of the owner's studio.db", () => {
  it("651 fails on cli-login: one card, …aaf35c's end held under it (no 'Run step ended'), no further wake; Retry wakes once", async () => {
    if (LIVE === undefined) throw new Error("D102_LIVE_DB is unset");
    if (resolve(LIVE).startsWith(resolve(homedir(), ".loomwright-studio"))) throw new Error("D102_LIVE_DB must be a backup copy, never the live studio.db");
    const tmp = realpathSync(mkdtempSync(join(tmpdir(), "d102-replay-")));
    dirs.push(tmp);
    const data = join(tmp, "data");
    mkdirSync(data, { recursive: true });
    copyFileSync(LIVE, join(data, "studio.db"));
    const steps = join(tmp, "run-steps");
    cpSync(join(dirname(LIVE), "run-steps"), steps, { recursive: true });
    const checkout = join(tmp, "loomwright");
    mkdirSync(join(checkout, ".supervisor", "automate"), { recursive: true });
    copyFileSync(join(REAL_CHECKOUT, ".supervisor", "automate", `${RUN}.md`), join(checkout, ".supervisor", "automate", `${RUN}.md`));
    const fixPath = (t: string): string => t.split(REAL_STEPS).join(steps).split(REAL_CHECKOUT).join(checkout);

    const db = new Database(join(data, "studio.db"));
    db.pragma("foreign_keys = OFF");
    const triggers = db.prepare<[], { sql: string }>("SELECT sql FROM sqlite_master WHERE type = 'trigger' AND tbl_name = 'events'").all();
    db.exec("DROP TRIGGER IF EXISTS events_no_delete; DROP TRIGGER IF EXISTS events_no_update;");
    const cutAt = db.prepare<[number], string>("SELECT at FROM events WHERE id = ?").pluck().get(CUT) ?? "";
    const later = db.prepare<[number], Recorded>("SELECT id, at, kind, actor, task_id, session_id, payload_json FROM events WHERE id >= ? ORDER BY id").all(CUT);
    const s651 = db.prepare<[], Record<string, unknown>>("SELECT * FROM sessions WHERE id = 651").get() as Record<string, unknown>;
    const launch651 = db.prepare<[], string>("SELECT payload_json FROM event_queue WHERE id = 15050").pluck().get() as string;
    db.prepare("DELETE FROM events WHERE id >= ?").run(CUT);
    db.prepare("DELETE FROM work_steps WHERE key LIKE 'event:%' AND created_at >= ?").run(cutAt);
    db.prepare("DELETE FROM event_queue WHERE enqueued_at >= ?").run(cutAt);
    db.prepare("DELETE FROM approvals WHERE requested_at >= ?").run(cutAt);
    db.prepare("DELETE FROM notifications WHERE created_at >= ?").run(cutAt);
    db.prepare("DELETE FROM sessions WHERE started_at >= ?").run(cutAt);
    db.prepare("UPDATE lane_runs SET coordinator_session = 649, settled_at = NULL WHERE parent_run_id = ?").run(RUN);
    for (const [t, c] of [["events", "payload_json"], ["event_queue", "payload_json"], ["lane_runs", "checkout"], ["sessions", "cwd"]] as const) {
      db.prepare(`UPDATE ${t} SET ${c} = replace(replace(${c}, ?, ?), ?, ?)`).run(REAL_STEPS, steps, REAL_CHECKOUT, checkout);
    }
    for (const t of triggers) if (/events_no_(delete|update)/.test(t.sql)) db.exec(t.sql);
    db.close();
    const store = new Store({ dataDir: data });

    // Each step's live end: its exit file is hidden until then; a group reads alive while its step has no exit file.
    const liveEnd: Record<string, string> = { [FIRST]: "2026-12-16T02:21:04.541Z", [SECOND]: "2026-12-16T02:23:55.881Z" };
    for (const s of Object.keys(liveEnd)) renameSync(join(steps, `step-${s}`, "exit"), join(steps, `step-${s}`, "exit.hidden"));
    const pgidOf = (d: string): number => (JSON.parse(readFileSync(join(steps, d, "marker.json"), "utf8")) as { pgid: number }).pgid;
    const procs: RunStepProcs = { spawnDetached: () => 0, readLeader: async () => ({ status: "absent" }), isGroupAlive: (pgid) => readdirSync(steps).some((d) => pgidOf(d) === pgid && !existsSync(join(steps, d, "exit"))), killGroup: async () => true };
    const getSession = (id: number) => store.prepare<[number], { status: string }>("SELECT status FROM sessions WHERE id = ?").get(id);
    const insert = store.prepare("INSERT INTO events (at, kind, actor, task_id, session_id, payload_json) VALUES (?, ?, ?, ?, ?, ?)");
    const putBack = (r: Recorded): boolean => !DERIVED.includes(r.kind) && r.session_id !== 652 && !(r.kind === "notify" && r.session_id === 652);

    /** 651 as the live kernel ran it: the woken resume's session, linked by the lane watch, then failed on the login. */
    const run651 = (): void => {
      const q = store.prepare<[], { id: number; payload_json: string }>("SELECT id, payload_json FROM event_queue WHERE status = 'pending' AND source_ref LIKE 'lw-coordinator-wake:%' ORDER BY id").all();
      expect(q).toHaveLength(1);
      const queued = q[0] as { id: number; payload_json: string };
      expect(JSON.parse(queued.payload_json)).toMatchObject(JSON.parse(fixPath(launch651)) as Record<string, unknown>);
      store.prepare("UPDATE event_queue SET status = 'done' WHERE id = ?").run(queued.id);
      store
        .prepare("INSERT INTO sessions (id, agent, status, model, auth_account, started_at, ended_at, created_at, updated_at, loomwright_path, cwd, auth_provider) VALUES (651, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
        .run(s651.agent, s651.status, s651.model, s651.auth_account, s651.started_at, s651.ended_at, s651.created_at, s651.updated_at, s651.loomwright_path, fixPath(String(s651.cwd)), s651.auth_provider);
      store.prepare("INSERT INTO work_steps (key, status, result_json) VALUES (?, 'done', ?)").run(`event:${queued.id}:automate-run`, JSON.stringify({ session_id: 651 }));
      store.prepare("UPDATE lane_runs SET coordinator_session = 651 WHERE parent_run_id = ?").run(RUN);
    };

    const outcomes: [string, RunStepOutcome[]][] = [];
    let i = 0;
    for (const moment of ["2026-12-16T02:21:04.545Z", "2026-12-16T02:21:40.000Z", "2026-12-16T02:23:55.882Z", "2026-12-16T02:28:00.000Z"]) {
      for (; i < later.length && (later[i] as Recorded).at <= moment; i++) {
        const r = later[i] as Recorded;
        if (putBack(r)) insert.run(r.at, r.kind, r.actor, r.task_id, r.session_id, r.payload_json === null ? null : fixPath(r.payload_json));
      }
      for (const [s, end] of Object.entries(liveEnd)) if (end <= moment && existsSync(join(steps, `step-${s}`, "exit.hidden"))) renameSync(join(steps, `step-${s}`, "exit.hidden"), join(steps, `step-${s}`, "exit"));
      if (moment === "2026-12-16T02:21:40.000Z") run651();
      outcomes.push([moment, await checkRunSteps(store, { now: () => new Date(moment), getSession, killSwitchEngaged: () => false, procs })]);
    }
    const run = openLaneRuns(store).find((r) => r.parent_run_id === RUN) as LaneRunRow;
    const block = wakeBlock(store, run, { run_status: "running", lanes: [], waves: [] }, { getSession, killSwitchEngaged: () => false });
    const cards = store.prepare<[string], { id: number; status: string; payload_json: string }>("SELECT id, status, payload_json FROM approvals WHERE json_extract(payload_json, '$.source') = ?").all(RUN_LOGIN_CARD_SOURCE);
    const display = store.prepare<[number], string>("SELECT json_extract(payload_json, '$.display') FROM events WHERE kind = 'approval_requested' AND json_extract(payload_json, '$.id') = ?").pluck().get(cards[0]?.id ?? -1);
    const notes = store.prepare<[string], { source: string; title: string; body: string }>("SELECT source, title, body FROM notifications WHERE created_at >= ? ORDER BY id").all(cutAt);
    const wakes = (): Record<string, unknown>[] => store.prepare<[number], string>("SELECT payload_json FROM events WHERE kind = 'coordinator_wake' AND id > ? ORDER BY id").pluck().all(CUT).map((p) => JSON.parse(p) as Record<string, unknown>);
    console.log(`[d102-replay] outcomes: ${JSON.stringify(outcomes)}`);
    console.log(`[d102-replay] wake block after 651: ${block}; cards: ${JSON.stringify(cards.map((c) => ({ id: c.id, status: c.status })))}`);
    console.log(`[d102-replay] notifications since the cut: ${JSON.stringify(notes)}`);
    console.log(`[d102-replay] card display:\n${display}`);
    console.log(`[d102-replay] wakes before Retry: ${JSON.stringify(wakes())}`);

    expect(outcomes.map(([m, o]) => [m, o.map((x) => [x.step, x.settled, x.why ?? null])])).toEqual([
      ["2026-12-16T02:21:04.545Z", [[FIRST, "woke", null]]],
      ["2026-12-16T02:21:40.000Z", []],
      ["2026-12-16T02:23:55.882Z", [[SECOND, "held", "run_login_expired"]]],
      ["2026-12-16T02:28:00.000Z", []],
    ]);
    expect(isRunLoginFailure(store, 651)).toBe(true);
    expect(block).toBe("run_login_expired");
    expect(cards).toHaveLength(1);
    expect(JSON.parse((cards[0] as { payload_json: string }).payload_json)).toMatchObject({ session: 651, run_id: RUN, error: "Failed to authenticate: OAuth session expired and could not be refreshed" });
    expect(notes).toEqual([expect.objectContaining({ source: "kernel:run-login", title: "Loomwright runs' sign-in on this Mac has expired" })]);
    expect(wakes().map((w) => w.by)).toEqual(["run_step"]);

    // The owner signs in again in Terminal and presses Retry: one wake of the run's coordinator, and nothing more after.
    decideApproval(store, { id: (cards[0] as { id: number }).id, decision: "once", by: "owner" }, new Date("2026-12-16T03:00:00.000Z"));
    await checkRunSteps(store, { now: () => new Date("2026-12-16T03:00:01.000Z"), getSession, killSwitchEngaged: () => false, procs });
    await checkRunSteps(store, { now: () => new Date("2026-12-16T03:05:00.000Z"), getSession, killSwitchEngaged: () => false, procs });
    const after = wakes();
    console.log(`[d102-replay] wakes after Retry: ${JSON.stringify(after)}`);
    expect(after.map((w) => w.by)).toEqual(["run_step", "run_login_card"]);
    store.close();
  });
});
