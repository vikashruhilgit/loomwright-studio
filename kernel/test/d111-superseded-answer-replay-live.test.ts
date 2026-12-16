// D111: the Manager's answer to coordinator 680's stop question in run automate-2026-12-09-005520 (2026-12-16), replayed
// on a COPY of the owner's studio.db.
//
// Opt-in, never in CI: it runs only when `D111_LIVE_DB` names a backup copy (`sqlite3 -readonly
// ~/.loomwright-studio/studio.db ".backup <dir>/studio.db"`), and refuses any path under the live data dir. The copy is
// rolled back to a live moment (events, queue rows, sessions and work steps after it removed), every other queue row
// is set done so the loop handles only the launches named here, and the run's checkout is a temp copy of its run file
// alone (the launch writes the checkout's Loomwright config, never the owner's). The session manager is a fake: no
// process, Loomwright script or model runs.
// - 15241's live retry (11:41:32.130Z, coordinator 682 still live): before D111 `continue_session_superseded`; now the
//   answer waits for 682 to end.
// - The same answer just after 682 ended (11:41:59Z): a continuation of 682 carrying "Option 1".
// - 15240's retry (11:40:49Z), the wake and the answer both parked behind the same limit: the wake now waits, and the
//   answer continues 680 first.
import { copyFileSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import Database from "better-sqlite3";
import { afterEach, describe, expect, it } from "vitest";
import { handleAutomateRun } from "../src/automate/launch.js";
import { EventLoop, getWorkStep } from "../src/loop/index.js";
import type { EventSessions } from "../src/loop/types.js";
import type { SessionHandle, SessionRow, StartSessionParams } from "../src/sessions/index.js";
import { Store } from "../src/store/index.js";

const LIVE = process.env.D111_LIVE_DB;
const LIVE_DATA = join(homedir(), ".loomwright-studio");
const RUN = "automate-2026-12-09-005520";
const REAL_CHECKOUT = join(homedir(), "studio-work", "loomwright");
const WAKE = 15240;
const ANSWER = 15241;
const OPTION_1 = "Option 1: resume L20 once with lane-launch (--resume-run) so it converts, then run wave-build.";

/** A live moment: the first event after it, its time, the queue rows the loop handles, and 682's status then. */
interface Moment {
  readonly cut: number;
  readonly at: string;
  readonly pending: readonly number[];
  readonly s682: "running" | "completed" | "gone";
}
/** 15241's live retry: event 128713 is its `event_done`; 682 ended at 11:41:58.732Z. */
const RETRY = { cut: 128713, at: "2026-12-16T11:41:32.119Z", pending: [ANSWER], s682: "running" } as const;
/** Just after 682 ended (128736) and before the Manager's stop wake for it (128737, queue 15243). */
const ENDED = { cut: 128737, at: "2026-12-16T11:41:59.000Z", pending: [ANSWER], s682: "completed" } as const;
/** 15240's retry: 128670 is 682's `session_status` (starting); both launches parked behind sessions-at-once. */
const BOTH = { cut: 128670, at: "2026-12-16T11:40:49.000Z", pending: [WAKE, ANSWER], s682: "gone" } as const;

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function setUp(m: Moment): { store: Store; checkout: string } {
  if (LIVE === undefined) throw new Error("D111_LIVE_DB is unset");
  if (resolve(LIVE).startsWith(resolve(LIVE_DATA))) throw new Error("D111_LIVE_DB must be a backup copy, never the live studio.db");
  const tmp = realpathSync(mkdtempSync(join(tmpdir(), "d111-replay-")));
  dirs.push(tmp);
  const data = join(tmp, "data");
  mkdirSync(join(data, "config", "agents"), { recursive: true });
  copyFileSync(LIVE, join(data, "studio.db"));
  copyFileSync(join(LIVE_DATA, "config", "agents", "lw-manager.json"), join(data, "config", "agents", "lw-manager.json"));
  const checkout = join(tmp, "loomwright");
  mkdirSync(join(checkout, ".supervisor", "automate"), { recursive: true });
  copyFileSync(join(REAL_CHECKOUT, ".supervisor", "automate", `${RUN}.md`), join(checkout, ".supervisor", "automate", `${RUN}.md`));
  const db = new Database(join(data, "studio.db"));
  db.pragma("foreign_keys = OFF");
  const tables = "('events', 'approvals', 'event_queue', 'work_steps', 'sessions', 'notifications')";
  const triggers = db.prepare<[], { name: string; sql: string }>(`SELECT name, sql FROM sqlite_master WHERE type = 'trigger' AND tbl_name IN ${tables}`).all();
  for (const t of triggers) db.exec(`DROP TRIGGER IF EXISTS "${t.name}"`);
  db.prepare("DELETE FROM events WHERE id >= ?").run(m.cut);
  db.prepare("DELETE FROM event_queue WHERE enqueued_at >= ?").run(m.at);
  db.prepare("DELETE FROM work_steps WHERE created_at >= ?").run(m.at);
  db.prepare("DELETE FROM notifications WHERE created_at >= ?").run(m.at);
  db.prepare("DELETE FROM sessions WHERE started_at >= ?").run(m.at);
  db.prepare("DELETE FROM session_output WHERE created_at >= ?").run(m.at);
  db.prepare("UPDATE event_queue SET status = 'done' WHERE status = 'pending'").run();
  // The replayed rows as they stood before their own step ran (ENDED is 15241's retry after a D111 wait, so its live
  // 11:41:32Z skip is cleared too).
  for (const id of m.pending) {
    db.prepare("UPDATE event_queue SET status = 'pending', done_at = NULL, not_before = NULL WHERE id = ?").run(id);
    db.prepare("DELETE FROM work_steps WHERE key = ?").run(`event:${id}:automate-run`);
  }
  if (m.s682 === "running") db.prepare("UPDATE sessions SET status = 'running', ended_at = NULL WHERE id = 682").run();
  for (const [t, c] of [["events", "payload_json"], ["event_queue", "payload_json"], ["lane_runs", "checkout"], ["sessions", "cwd"], ["approvals", "payload_json"], ["saved_workspaces", "path"]] as const) {
    db.prepare(`UPDATE ${t} SET ${c} = replace(${c}, ?, ?)`).run(REAL_CHECKOUT, checkout);
  }
  for (const t of triggers) db.exec(t.sql);
  db.close();
  return { store: new Store({ dataDir: data }), checkout };
}

/** The loop at the moment, with a fake session manager that reads session rows from the copy. */
async function tick(store: Store, at: string): Promise<StartSessionParams[]> {
  const starts: StartSessionParams[] = [];
  const sessions: EventSessions = {
    async startSession(params) {
      starts.push(params);
      return { id: 9000 + starts.length } as unknown as SessionHandle;
    },
    resumeSession: () => Promise.reject(new Error("unexpected resume")),
    getSession: (id) => store.prepare("SELECT * FROM sessions WHERE id = ?").get(id) as SessionRow | undefined,
    runAuthProviderId: "cli-login",
  };
  await new EventLoop({ store, handlers: { message: handleAutomateRun }, sessions }, { now: () => new Date(at) }).tick();
  return starts;
}

const row = (store: Store, id: number) => store.prepare<[number], { status: string; last_error: string | null }>("SELECT status, last_error FROM event_queue WHERE id = ?").get(id);

describe.skipIf(LIVE === undefined)("D111 replay of the Manager's answer to coordinator 680 on a copy of the owner's studio.db", () => {
  it("at 15241's live retry (682 live) the answer is not skipped: it waits for 682", async () => {
    const { store } = setUp(RETRY);
    const starts = await tick(store, RETRY.at);
    const step = getWorkStep(store, `event:${ANSWER}:automate-run`);
    console.log(`[d111-replay] ${RETRY.at}: step ${JSON.stringify(step?.result ?? null)}; queue ${ANSWER} ${JSON.stringify(row(store, ANSWER))}; starts ${starts.length}`);
    expect(step?.status).not.toBe("done");
    expect(starts).toEqual([]);
    expect(row(store, ANSWER)).toEqual({ status: "pending", last_error: "run_queued: answer_waits: session 680's answer goes to session 682, the run's newest, once it ends" });
    store.close();
  });

  it("once 682 has ended, the answer continues 682 carrying Option 1 and 680's question, with one event and one notification", async () => {
    const { store } = setUp(ENDED);
    const starts = await tick(store, ENDED.at);
    const step = getWorkStep(store, `event:${ANSWER}:automate-run`);
    const events = store.prepare<[], string>("SELECT payload_json FROM events WHERE kind = 'run_answer_retargeted'").pluck().all();
    const notes = store.prepare<[], string>("SELECT title FROM notifications WHERE source = 'kernel:run-answer'").pluck().all();
    console.log(`[d111-replay] ${ENDED.at}: step ${JSON.stringify(step?.result ?? null)}; continueFrom ${String(starts[0]?.continueFrom)}; events ${JSON.stringify(events)}; notifications ${JSON.stringify(notes)}`);
    console.log(`[d111-replay] prompt:\n${starts[0]?.prompt ?? ""}`);
    expect(step?.result).toEqual({ session_id: 9001 });
    expect(starts).toHaveLength(1);
    expect(starts[0]?.continueFrom).toBe(682);
    expect(starts[0]?.prompt).toContain(OPTION_1);
    expect(starts[0]?.prompt).toContain("session 680");
    expect(events.map((e) => JSON.parse(e) as unknown)).toEqual([{ run_id: RUN, from_session: 680, to_session: 682, queue_id: ANSWER, session: 9001 }]);
    expect(notes).toEqual([`Run ${RUN}: an answer went to its newest session`]);
    store.close();
  });

  it("at 15240's retry, with the answer queued behind the same limit, the wake waits and the answer continues 680 first", async () => {
    const { store } = setUp(BOTH);
    const starts = await tick(store, BOTH.at);
    console.log(`[d111-replay] ${BOTH.at}: wake ${JSON.stringify(row(store, WAKE))} step ${JSON.stringify(getWorkStep(store, `event:${WAKE}:automate-run`)?.result ?? null)}; answer step ${JSON.stringify(getWorkStep(store, `event:${ANSWER}:automate-run`)?.result ?? null)}; starts ${JSON.stringify(starts.map((s) => s.continueFrom ?? s.prompt))}`);
    expect(row(store, WAKE)).toEqual({ status: "pending", last_error: `run_queued: stop_answer_first: queue ${ANSWER} answers this run's stop question; the wake waits for it` });
    expect(starts).toHaveLength(1);
    expect(starts[0]?.continueFrom).toBe(680);
    expect(starts[0]?.prompt).toContain(OPTION_1);
    store.close();
  });
});
