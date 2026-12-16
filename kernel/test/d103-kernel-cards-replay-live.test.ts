// D103 done-gate: the 2026-12-16 03:15Z Retry of run-login card #202 (run automate-2026-12-09-005520) replayed on a COPY
// of the owner's studio.db.
//
// Opt-in, never in CI: it runs only when `D103_LIVE_DB` names a backup copy (`sqlite3 -readonly
// ~/.loomwright-studio/studio.db ".backup <dir>/studio.db"`, with `cp -R ~/.loomwright-studio/run-steps <dir>/`), and
// refuses any path under the live data dir. The copy is rolled back to just before the owner's decision on #202 (event
// 126699, 03:15:13.803Z): #200 (lane watchdog), #201 (step loop) and #202 (run login) pending, run coordinator 651 (failed
// on the login). Nothing after the cut is put back: the owner's Retry is made as the app made it (`decideApproval`, by
// owner, at 03:15:13.803Z), and the kernel's own step check runs at the live retry moment (03:15:22.394Z) and once more.
// No process, Loomwright script or model runs. Results: `docs/evidence/d103-kernel-cards-replay-2026-12-16.md`.
import { copyFileSync, cpSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import Database from "better-sqlite3";
import { afterEach, describe, expect, it } from "vitest";
import { decideApproval } from "../src/approvals/store.js";
import { checkRunSteps } from "../src/sessions/run-steps.js";
import type { RunStepProcs } from "../src/sessions/run-steps.js";
import { Store } from "../src/store/index.js";

const LIVE = process.env.D103_LIVE_DB;
const RUN = "automate-2026-12-09-005520";
const REAL_CHECKOUT = join(homedir(), "studio-work", "loomwright");
const REAL_STEPS = join(homedir(), ".loomwright-studio", "run-steps");
const CUT = 126699;
const DECIDED_AT = "2026-12-16T03:15:13.803Z";
const RETRY_AT = "2026-12-16T03:15:22.394Z";

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe.skipIf(LIVE === undefined)("D103 replay of the 2026-12-16 03:15Z run-login Retry on a copy of the owner's studio.db", () => {
  it("the Retry's pass queues one wake and withdraws #200 and #201, each by its own rule; #202 stays the owner's", async () => {
    if (LIVE === undefined) throw new Error("D103_LIVE_DB is unset");
    if (resolve(LIVE).startsWith(resolve(homedir(), ".loomwright-studio"))) throw new Error("D103_LIVE_DB must be a backup copy, never the live studio.db");
    const tmp = realpathSync(mkdtempSync(join(tmpdir(), "d103-replay-")));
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
    const cutAt = db.prepare<[number], string>("SELECT at FROM events WHERE id = ?").pluck().get(CUT) ?? "";
    expect(cutAt).toBe(DECIDED_AT);
    db.prepare("DELETE FROM events WHERE id >= ?").run(CUT);
    db.prepare("DELETE FROM work_steps WHERE key LIKE 'event:%' AND created_at >= ?").run(cutAt);
    db.prepare("DELETE FROM event_queue WHERE enqueued_at >= ?").run(cutAt);
    db.prepare("DELETE FROM approvals WHERE requested_at >= ?").run(cutAt);
    db.prepare("DELETE FROM notifications WHERE created_at >= ?").run(cutAt);
    db.prepare("DELETE FROM sessions WHERE started_at >= ?").run(cutAt);
    db.prepare("UPDATE approvals SET status = 'pending', decision = NULL, decided_by = NULL, decided_at = NULL WHERE id IN (200, 201, 202)").run();
    db.prepare("UPDATE lane_runs SET coordinator_session = 651, settled_at = NULL WHERE parent_run_id = ?").run(RUN);
    for (const [t, c] of [["events", "payload_json"], ["event_queue", "payload_json"], ["lane_runs", "checkout"], ["sessions", "cwd"]] as const) {
      db.prepare(`UPDATE ${t} SET ${c} = replace(replace(${c}, ?, ?), ?, ?)`).run(REAL_STEPS, steps, REAL_CHECKOUT, checkout);
    }
    for (const t of triggers) if (/events_no_(delete|update)/.test(t.sql)) db.exec(t.sql);
    db.close();
    const store = new Store({ dataDir: data });

    const procs: RunStepProcs = { spawnDetached: () => 0, readLeader: async () => ({ status: "absent" }), isGroupAlive: () => false, killGroup: async () => true };
    const getSession = (id: number) => store.prepare<[number], { status: string }>("SELECT status FROM sessions WHERE id = ?").get(id);
    const cards = () => store.prepare<[], { id: number; status: string; decided_by: string | null }>("SELECT id, status, decided_by FROM approvals WHERE id IN (200, 201, 202) ORDER BY id").all();
    const since = (kinds: readonly string[]) =>
      store
        .prepare<[number], { id: number; at: string; kind: string; payload_json: string }>(`SELECT id, at, kind, payload_json FROM events WHERE id > ? AND kind IN (${kinds.map((k) => `'${k}'`).join(", ")}) ORDER BY id`)
        .all(CUT - 1)
        .map((r): Record<string, unknown> & { event: number; at: string; kind: string } => ({ ...(JSON.parse(r.payload_json) as Record<string, unknown>), event: r.id, at: r.at, kind: r.kind }));

    expect(cards()).toEqual([
      { id: 200, status: "pending", decided_by: null },
      { id: 201, status: "pending", decided_by: null },
      { id: 202, status: "pending", decided_by: null },
    ]);
    decideApproval(store, { id: 202, decision: "once", by: "owner", client: "app" }, new Date(DECIDED_AT));
    const out = await checkRunSteps(store, { now: () => new Date(RETRY_AT), getSession, killSwitchEngaged: () => false, procs });
    const kinds = ["approval_decided", "coordinator_wake", "run_login_settled", "lane_watchdog_settled", "run_step_loop_settled", "run_stall_settled"];
    const first = since(kinds);
    console.log(`[d103-replay] step outcomes at ${RETRY_AT}: ${JSON.stringify(out)}`);
    console.log(`[d103-replay] cards after the Retry's pass: ${JSON.stringify(cards())}`);
    console.log(`[d103-replay] events from the cut:\n${first.map((e) => JSON.stringify(e)).join("\n")}`);
    await checkRunSteps(store, { now: () => new Date("2026-12-16T03:16:00.000Z"), getSession, killSwitchEngaged: () => false, procs });

    expect(cards()).toEqual([
      { id: 200, status: "denied", decided_by: "kernel" },
      { id: 201, status: "denied", decided_by: "kernel" },
      { id: 202, status: "approved", decided_by: "owner" },
    ]);
    const wake = first.find((e) => e.kind === "coordinator_wake");
    expect(wake).toMatchObject({ by: "run_login_card", approval_id: 202, parent_run_id: RUN });
    const ownerDecision = first.find((e) => e.kind === "approval_decided" && e.id === 202 && e.by === "owner") as { event: number };
    expect(ownerDecision.event).toBe(CUT);
    expect(first.filter((e) => e.kind === "lane_watchdog_settled")).toEqual([expect.objectContaining({ approval_id: 200, outcome: "wake_came", why: `coordinator_wake: event ${String(wake?.event)} (run_login_card)`, at: RETRY_AT })]);
    expect(first.filter((e) => e.kind === "run_step_loop_settled")).toEqual([expect.objectContaining({ approval_id: 201, outcome: "withdrawn", why: `owner_decision: event ${ownerDecision.event} (#202 run-login, once)`, at: RETRY_AT })]);
    // One wake only, and the second pass changes nothing.
    expect(since(kinds)).toEqual(first);
    expect(since(["coordinator_wake"])).toHaveLength(1);
    store.close();
  });
});
