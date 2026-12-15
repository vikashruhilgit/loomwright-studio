// D100 done-gate: cards #195-#199 of run automate-2026-12-09-005520 (2026-12-15) replayed on a COPY of the owner's
// studio.db, with the per-run answer cap gone.
//
// Opt-in, never in CI: it runs only when `D100_LIVE_DB` names a backup copy (`sqlite3 -readonly
// ~/.loomwright-studio/studio.db ".backup <dir>/studio.db"`, with `mkdir -p <dir>/config/agents && cp
// ~/.loomwright-studio/config/agents/lw-manager.json <dir>/config/agents/`), and refuses any path under the live data dir.
// For each question the copy goes to a temp dir and is rolled back to the moment it was asked: every event, queued
// wake, approval and session after that moment is removed, and any decided or ended later is put back pending or
// running. The project's settings are put back as the owner saved them on 2026-12-10 (event 102582: auto mode on, the
// cap 50) and the store is opened, so migration 40 drops the cap as it will on the owner's machine. The run's checkout
// is a temp copy of its run file alone (read from the live checkout, never written). No process, Loomwright script or
// model runs. Live, every Manager answer after 2026-12-14 17:01Z was refused `cap_reached`, so all five went to the
// owner. Results: `docs/evidence/d100-manager-cap-replay-2026-12-15.md`.
import { copyFileSync, cpSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import Database from "better-sqlite3";
import { afterEach, describe, expect, it } from "vitest";
import { approvalRoutes } from "../src/approvals/routes.js";
import { foldedLaneTwins } from "../src/automate/lane-twin.js";
import { answerRunQuestion, kindRefusal, questionSettings } from "../src/automate/question-routing.js";
import type { CatalogRead } from "../src/automate/question-routing.js";
import { resetRunFileSweep, wakeManagersOnRunEvents } from "../src/automate/run-events.js";
import { Store } from "../src/store/index.js";

const LIVE = process.env.D100_LIVE_DB;
const RUN = "automate-2026-12-09-005520";
const REAL_CHECKOUT = join(homedir(), "studio-work", "loomwright");
/** The owner's 2026-12-10 save (event 102582): auto mode on, with the cap of 50 still set. */
const SETTINGS = { set_at: "2026-12-10T15:43:18.544Z", kinds: '["run_stop_question","AUT-RESUME","AUT-QUEUE","AUT-SUMMARY","LP-SAVE","SUP-CHILDREN"]' };
/** In auto mode the kind is not checked against the catalog; a catalog row only pins a code's labels, and none of these questions' codes needs one here. */
const CATALOG: CatalogRead = { ok: true, version: "18.22.0", rows: [] };
const L19_TOOL = "toolu_01NzxxhXpXhcBqCcEeA9g1LQ";
/** A line of the run file the Manager could cite (escalation #195 quoted it). */
const RUN_FILE_QUOTE = "- fleet closeout: L16 .supervisor/requirements/2026-12-05-093306-capabilities-declare-host-callable-reports-and-actions.md done";

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
  resetRunFileSweep();
});

/** The copy as it stood at `moment`, with the run's checkout a temp copy of its run file. */
function at(moment: string): { store: Store; checkout: string } {
  if (LIVE === undefined) throw new Error("D100_LIVE_DB is unset");
  if (resolve(LIVE).startsWith(resolve(homedir(), ".loomwright-studio"))) throw new Error("D100_LIVE_DB must be a backup copy, never the live studio.db");
  const tmp = realpathSync(mkdtempSync(join(tmpdir(), "d100-replay-")));
  dirs.push(tmp);
  const data = join(tmp, "data");
  mkdirSync(data, { recursive: true });
  copyFileSync(LIVE, join(data, "studio.db"));
  cpSync(join(dirname(LIVE), "config"), join(data, "config"), { recursive: true });
  const checkout = join(tmp, "loomwright");
  mkdirSync(join(checkout, ".supervisor", "automate"), { recursive: true });
  copyFileSync(join(REAL_CHECKOUT, ".supervisor", "automate", `${RUN}.md`), join(checkout, ".supervisor", "automate", `${RUN}.md`));
  const db = new Database(join(data, "studio.db"));
  db.pragma("foreign_keys = OFF");
  const triggers = db.prepare<[], { sql: string }>("SELECT sql FROM sqlite_master WHERE type = 'trigger' AND tbl_name = 'events'").all();
  db.exec("DROP TRIGGER IF EXISTS events_no_delete; DROP TRIGGER IF EXISTS events_no_update;");
  db.prepare("DELETE FROM events WHERE at > ?").run(moment);
  db.prepare("DELETE FROM event_queue WHERE enqueued_at > ?").run(moment);
  db.prepare("UPDATE event_queue SET status = 'done' WHERE status = 'pending'").run();
  db.prepare("DELETE FROM approvals WHERE requested_at > ?").run(moment);
  db.prepare("UPDATE approvals SET status = 'pending', decision = NULL, decided_by = NULL, decided_at = NULL WHERE decided_at > ?").run(moment);
  db.prepare("DELETE FROM sessions WHERE started_at > ?").run(moment);
  db.prepare("UPDATE sessions SET status = 'running', ended_at = NULL WHERE ended_at > ?").run(moment);
  db.prepare("UPDATE lane_runs SET settled_at = NULL WHERE parent_run_id = ?").run(RUN);
  db.prepare("UPDATE project_question_settings SET allowed_kinds = ?, answer_cap = 50, set_at = ?, auto_mode = 1 WHERE workspace_id = 3").run(SETTINGS.kinds, SETTINGS.set_at);
  for (const [t, c] of [["events", "payload_json"], ["event_queue", "payload_json"], ["approvals", "payload_json"], ["lane_runs", "checkout"], ["sessions", "cwd"], ["saved_workspaces", "path"]] as const) {
    db.prepare(`UPDATE ${t} SET ${c} = replace(${c}, ?, ?)`).run(REAL_CHECKOUT, checkout);
  }
  for (const t of triggers) if (/events_no_(delete|update)/.test(t.sql)) db.exec(t.sql);
  db.close();
  return { store: new Store({ dataDir: data }), checkout };
}

const queued = (store: Store, like: string): string[] => store.prepare<[string], string>("SELECT source_ref FROM event_queue WHERE status = 'pending' AND source_ref LIKE ? ORDER BY id").pluck().all(like);
/**
 * The Manager's answer as it would give it: when D96's grounding gate asks it to place its earlier answers in this run
 * (the gate the cap used to stand in front of), it names each one and answers again, as it does live.
 */
function answer(store: Store, session: number, input: Record<string, unknown>, at: Date): ReturnType<typeof answerRunQuestion> {
  const first = answerRunQuestion(store, session, input as never, CATALOG, at);
  if (first.ok || first.error !== "prior_answers_unacknowledged") return first;
  const ids = [...new Set([...first.message.matchAll(/answer (\d+) at/g)].map((m) => Number(m[1])))];
  console.log(`[d100-replay] D96 asked for prior_answers ${JSON.stringify(ids)}; answering again with them`);
  return answerRunQuestion(store, session, { ...input, prior_answers: ids.map((id) => ({ id, stance: "unrelated", why: "an earlier lane's question, not this stop" })) } as never, CATALOG, at);
}
const manager = (store: Store): number => Number(store.prepare("INSERT INTO sessions (agent, status, cwd, started_at) VALUES ('lw-manager', 'running', '/tmp', ?)").run(new Date().toISOString()).lastInsertRowid);

describe.skipIf(LIVE === undefined)("D100 replay of cards #195-#199 on a copy of the owner's studio.db", () => {
  it("migration 40 drops the stored cap of 50 and records it; auto mode and the kinds stay", () => {
    const { store } = at("2026-12-15T13:34:36.000Z");
    expect(questionSettings(store, 3)).toEqual({ workspace_id: 3, allowed_kinds: JSON.parse(SETTINGS.kinds), set_at: SETTINGS.set_at, auto_mode: true });
    const removed = store.prepare<[], string>("SELECT payload_json FROM events WHERE kind = 'question_settings_cap_removed'").pluck().all();
    expect(removed.map((p) => JSON.parse(p))).toEqual([{ workspace_id: 3, answer_cap: 50, decision: "D100" }]);
    // The run had 50 answers by then (the cap's count): nothing counts them any more.
    console.log(`[d100-replay] answers in ${RUN} before 13:34Z: ${store.prepare("SELECT COUNT(*) FROM events WHERE kind = 'run_question_answered' AND json_extract(payload_json, '$.run_id') = ?").pluck().get(RUN)}`);
    store.close();
  });

  for (const [card, session, moment] of [
    [195, 629, "2026-12-15T13:34:35.000Z"],
    [196, 631, "2026-12-15T13:37:43.800Z"],
  ] as const) {
    it(`#${card}: stop ${session} wakes the Manager once (as live), and its answer is accepted (live: refused cap_reached, escalated as #${card})`, () => {
      const { store } = at(moment);
      wakeManagersOnRunEvents(store, new Date(moment), CATALOG);
      expect(queued(store, "lw-manager-stop:%")).toEqual([`lw-manager-stop:${session}`]);
      const out = answer(store, manager(store), { session_id: session, answer: "Fix the scrubbed line in L16's brief, then resume the run.", citations: [{ file: `.supervisor/automate/${RUN}.md`, quote: RUN_FILE_QUOTE }] }, new Date(moment));
      console.log(`[d100-replay] #${card} stop ${session}: ${JSON.stringify(out)}`);
      expect(out).toMatchObject({ ok: true, answered: "stop_question", session_id: session, run_id: RUN });
      store.close();
    });
  }

  it("#197: lane L19's LP-SAVE-NOTE wakes the Manager (live: the cap kept it from waking at all)", () => {
    const moment = "2026-12-15T15:41:24.000Z";
    const { store } = at(moment);
    const settings = questionSettings(store, 3);
    expect(kindRefusal(settings, "LP-SAVE-NOTE", CATALOG)).toBeUndefined();
    wakeManagersOnRunEvents(store, new Date(moment), CATALOG);
    expect(queued(store, "lw-manager-lane:%")).toEqual([`lw-manager-lane:2:L19:${L19_TOOL}`]);
    store.close();
  });

  it("#198: coordinator 638's copy of L19's question folds into #197: one card, no notification, no wake of its own", async () => {
    const moment = "2026-12-15T15:42:39.000Z";
    const { store } = at(moment);
    expect([...foldedLaneTwins(store)]).toEqual([[198, 197]]);
    const route = approvalRoutes.find((r) => r.method === "GET" && r.path === "/approvals");
    const listed = ((await route?.handler({ store, query: {} } as never)) as { body: { approvals: { id: number }[] } }).body.approvals.map((a) => a.id);
    console.log(`[d100-replay] pending cards listed at ${moment}: ${JSON.stringify(listed)}`);
    expect(listed).toContain(197);
    expect(listed).not.toContain(198);
    wakeManagersOnRunEvents(store, new Date(moment), CATALOG);
    expect(queued(store, "lw-manager-question:198%")).toEqual([]);
    expect(queued(store, "lw-manager-lane:%")).toEqual([`lw-manager-lane:2:L19:${L19_TOOL}`]);
    store.close();
  });

  it("#199: coordinator 640's LP-SCOPE card wakes the Manager once, and Extend Touches is accepted (live: refused cap_reached)", () => {
    const moment = "2026-12-15T16:08:53.500Z";
    const { store } = at(moment);
    wakeManagersOnRunEvents(store, new Date(moment), CATALOG);
    expect(queued(store, "lw-manager-question:%")).toEqual(["lw-manager-question:199"]);
    const out = answer(store, manager(store), { approval_id: 199, answer: "Extend Touches", reason: "the requirement needs these files", citations: [{ file: `.supervisor/automate/${RUN}.md`, quote: RUN_FILE_QUOTE }] }, new Date(moment));
    console.log(`[d100-replay] #199: ${JSON.stringify(out)}`);
    expect(out).toMatchObject({ ok: true, answered: "card", approval_id: 199, run_id: RUN });
    store.close();
  });
});
