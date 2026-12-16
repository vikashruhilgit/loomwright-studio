// D106 done-gate: the 2026-12-15 13:29Z–13:36Z close of wave PR #1206 (run automate-2026-12-09-005520) replayed on a
// COPY of the owner's studio.db.
//
// Opt-in, never in CI: it runs only when `D106_LIVE_DB` names a backup copy (`sqlite3 -readonly
// ~/.loomwright-studio/studio.db ".backup <dir>/studio.db"`), and refuses any path under the live data dir. No process,
// Loomwright script or model runs: lane-status and `automate-auto-resume.sh fire` are stubs that answer what the live
// kernel read, and every call to them is recorded.
//
// What happened: #1206's merge woke coordinator 629 through Loomwright's resumer (event 125039, 13:29:45Z). Mid-closeout
// Loomwright's read dropped the wave (cleared, 125105, 13:33:15Z) and listed it merged again at 13:35:02Z, so the kernel
// fired `wave_closed` a second time and queued 631 (125140). Manager 630 had raised card #195 for 629's stop at 13:35:19Z
// (125158); 631's start (125173) withdrew it at 13:36:07Z (125176, `run_moved_on: session 631`). Results:
// `docs/evidence/d106-repeat-wake-replay-2026-12-16.md`.
import { copyFileSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import Database from "better-sqlite3";
import { afterEach, describe, expect, it } from "vitest";
import { getApproval } from "../src/approvals/store.js";
import { settleEscalationCards } from "../src/automate/escalation-card.js";
import { wakeBlock, wakeCoordinators } from "../src/loomwright/coordinator-wake.js";
import { openLaneRuns } from "../src/loomwright/lane-watch.js";
import type { ScriptRun } from "../src/loomwright/lanes.js";
import { progressBetween } from "../src/sessions/step-loop.js";
import { Store } from "../src/store/index.js";

const LIVE = process.env.D106_LIVE_DB;
const RUN = "automate-2026-12-09-005520";
const REAL_CHECKOUT = join(homedir(), "studio-work", "loomwright");
const WAVE = "https://github.com/vikashruhilgit/loomwright/pull/1206";
/** The second wake (13:35:02.437Z) and the withdrawal of #195 (13:36:07.988Z). */
const SECOND_WAKE = 125140;
const WITHDRAWAL = 125176;

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

/** A scratch copy of the live copy, cut so events from `cut` on never happened, with paths moved into the scratch dir. */
function copyCutAt(cut: number | undefined, opts: { readonly coordinator?: number; readonly reopen?: readonly number[]; readonly drop?: readonly number[] } = {}): { store: Store; checkout: string; tmp: string } {
  if (LIVE === undefined) throw new Error("D106_LIVE_DB is unset");
  if (resolve(LIVE).startsWith(resolve(homedir(), ".loomwright-studio"))) throw new Error("D106_LIVE_DB must be a backup copy, never the live studio.db");
  const tmp = realpathSync(mkdtempSync(join(tmpdir(), "d106-replay-")));
  dirs.push(tmp);
  const data = join(tmp, "data");
  mkdirSync(data, { recursive: true });
  copyFileSync(LIVE, join(data, "studio.db"));
  const checkout = join(tmp, "loomwright");
  mkdirSync(join(checkout, ".supervisor", "automate"), { recursive: true });
  // The run file as the live kernel read it then: running (its own read, beside lane-status's run_status).
  writeFileSync(join(checkout, ".supervisor", "automate", `${RUN}.md`), `# Automate Run: ${RUN}\n## Status: running\n## Run Config\n- parallel: 3\n## Current\n- item: null | status: null | pr: null | branch: null\n- pause_reason: null\n`);
  const db = new Database(join(data, "studio.db"));
  db.pragma("foreign_keys = OFF");
  const triggers = db.prepare<[], { sql: string }>("SELECT sql FROM sqlite_master WHERE type = 'trigger' AND tbl_name = 'events'").all();
  db.exec("DROP TRIGGER IF EXISTS events_no_delete; DROP TRIGGER IF EXISTS events_no_update;");
  if (cut !== undefined) {
    const cutAt = db.prepare<[number], string>("SELECT at FROM events WHERE id = ?").pluck().get(cut) ?? "";
    db.prepare("DELETE FROM events WHERE id >= ?").run(cut);
    db.prepare("DELETE FROM work_steps WHERE key LIKE 'event:%' AND created_at >= ?").run(cutAt);
    db.prepare("DELETE FROM event_queue WHERE enqueued_at >= ?").run(cutAt);
    db.prepare("DELETE FROM approvals WHERE requested_at >= ?").run(cutAt);
    db.prepare("DELETE FROM sessions WHERE started_at >= ?").run(cutAt);
  }
  for (const id of opts.drop ?? []) db.prepare("DELETE FROM events WHERE id = ?").run(id);
  for (const id of opts.reopen ?? []) db.prepare("UPDATE approvals SET status = 'pending', decision = NULL, decided_by = NULL, decided_at = NULL WHERE id = ?").run(id);
  if (opts.coordinator !== undefined) db.prepare("UPDATE lane_runs SET coordinator_session = ?, settled_at = NULL WHERE parent_run_id = ?").run(opts.coordinator, RUN);
  for (const [t, c] of [["events", "payload_json"], ["event_queue", "payload_json"], ["lane_runs", "checkout"], ["sessions", "cwd"], ["saved_workspaces", "path"], ["approvals", "payload_json"]] as const) {
    db.prepare(`UPDATE ${t} SET ${c} = replace(${c}, ?, ?)`).run(REAL_CHECKOUT, checkout);
  }
  for (const t of triggers) if (/events_no_(delete|update)/.test(t.sql)) db.exec(t.sql);
  db.close();
  return { store: new Store({ dataDir: data }), checkout, tmp };
}

describe.skipIf(LIVE === undefined)("D106 replay of #1206's close (2026-12-15 13:29Z–13:36Z) on a copy of the owner's studio.db", () => {
  it("gap 1: the 13:35:02Z read of #1206 merged again fires no second wave_closed and queues no coordinator", async () => {
    const { store, checkout, tmp } = copyCutAt(SECOND_WAKE, { coordinator: 629 });
    const run = openLaneRuns(store).find((r) => r.parent_run_id === RUN);
    expect(run?.coordinator_session).toBe(629);
    if (run === undefined) throw new Error("no linked run");
    const install = join(tmp, "lw-18.21.1");
    mkdirSync(join(install, "scripts"), { recursive: true });
    writeFileSync(join(install, "scripts", "automate-auto-resume.sh"), "#!/bin/bash\n");
    // What lane-status read at 13:35:02Z: L16 and L17 removed by the closeout, #1206 merged again.
    const lanes = Array.from({ length: 18 }, (_, i) => ({ lane: `L${i + 1}`, state: i === 17 ? "abandoned" : "removed" }));
    const doc = { schema_version: 1, parent_run_id: RUN, run_status: "running", lanes, waves: [{ pr: WAVE, state: "merged", lanes: ["L16", "L17"] }] };
    const calls: string[][] = [];
    const runScript: ScriptRun = async (script, args) => {
      calls.push([script, ...args]);
      if (args[0] === "lane-status") return { code: 0, stdout: `${JSON.stringify(doc)}\n`, stderr: "" };
      // The live answer the kernel got at 13:35:02Z.
      return { code: 0, stdout: `auto-resume: wave_closed — resumed the coordinator (pid 31277) — ${WAVE} merged\n`, stderr: "" };
    };
    const getSession = (id: number) => store.prepare<[number], { status: string }>("SELECT status FROM sessions WHERE id = ?").get(id);
    const deps = { run: runScript, installOf: () => install, envOf: () => ({ PATH: "/usr/bin" }), getSession, now: () => new Date("2026-12-15T13:35:02.437Z"), killSwitchEngaged: () => false, holderAlive: () => false };
    // Control: nothing else would have held the wake, so the only reason none comes is the spent merge.
    expect(wakeBlock(store, run, { run_status: "running", lanes, waves: [] }, deps)).toBeUndefined();
    const before = store.prepare<[], number>("SELECT MAX(id) FROM events").pluck().get() ?? 0;
    const out = await wakeCoordinators(store, deps);
    console.log(`[d106-replay] gap 1 at 13:35:02Z in ${checkout}: ${JSON.stringify(out)}; script calls: ${JSON.stringify(calls.map((c) => c.slice(1, 2)))}`);
    expect(out.find((o) => o.lane_run === run.id)).toMatchObject({ woke: false, why: "nothing_new" });
    expect(calls.filter((c) => c[1] === "fire")).toEqual([]);
    expect(store.prepare<[number], number>("SELECT COUNT(*) FROM events WHERE id > ? AND kind = 'coordinator_wake'").pluck().get(before)).toBe(0);
    store.close();
  });

  it("gap 1, the chain's view: the live 125140 wake repeats #1206's merge, so it is no progress between 629's end and 631's start", () => {
    const { store } = copyCutAt(undefined);
    const run = store.prepare<[string], { id: number; parent_run_id: string; checkout: string }>("SELECT id, parent_run_id, checkout FROM lane_runs WHERE parent_run_id = ?").get(RUN);
    if (run === undefined) throw new Error("no linked run");
    // 629's end (125126) to 631's start (125173): the only candidate is the repeated wake.
    expect(progressBetween(store, run, 125126, 125173)).toBeUndefined();
    // The first wake for the merge (125039) is still news.
    expect(progressBetween(store, run, 125022, 125041)).toBe(`lane_event: event 125039 (state L16 merged, state L17 merged, wave ${WAVE} merged)`);
    store.close();
  });

  it("gap 2: 631's start no longer withdraws #195; the owner keeps it until 631's own stop raises #196, which supersedes it", () => {
    // At the live withdrawal's moment: #195 stays pending.
    const at = copyCutAt(WITHDRAWAL, { reopen: [195] });
    expect(getApproval(at.store, 195)).toMatchObject({ status: "pending" });
    const now = settleEscalationCards(at.store, new Date("2026-12-15T13:36:07.988Z"));
    console.log(`[d106-replay] gap 2 at 13:36:07.988Z: ${JSON.stringify(now)}`);
    expect(now.filter((o) => o.approval_id === 195)).toEqual([]);
    expect(getApproval(at.store, 195)).toMatchObject({ status: "pending" });
    at.store.close();

    // The ledger to the copy's top, with the withdrawal undone: #196 (13:38:20Z) is the newer stop's card.
    const top = copyCutAt(undefined, { drop: [WITHDRAWAL, WITHDRAWAL + 1], reopen: [195] });
    const later = settleEscalationCards(top.store, new Date("2026-12-16T09:39:00.000Z"));
    console.log(`[d106-replay] gap 2 to the top: ${JSON.stringify(later)}`);
    expect(later.filter((o) => o.approval_id === 195)).toEqual([{ approval_id: 195, outcome: "withdrawn" }]);
    const why = top.store.prepare<[], string>("SELECT json_extract(payload_json, '$.why') FROM events WHERE kind = 'manager_escalation_settled' AND json_extract(payload_json, '$.approval_id') = 195").pluck().get();
    expect(why).toBe("superseded: card #196");
    top.store.close();
  });
});
