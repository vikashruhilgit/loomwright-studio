// Read-only live harness (D82): event 112267's exact command for session 507, decided under the start's new link.
// The live store is opened `readonly: true` and never written. The start's link is replayed into a scratch store (a
// fresh temp data dir): the live `lane_runs` row of the run, and sessions 505 and 507's recorded launches, copied over.
// The lane table and the lane's git objects are read from the live disk, read-only, as the gate reads them.
import Database from "../../../kernel/node_modules/better-sqlite3/lib/index.js";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "vitest";
import { AUTOMATE_PARALLEL_RUN_POLICY } from "../../../kernel/src/automate/launch.ts";
import { runLaunchOf } from "../../../kernel/src/automate/run-sessions.ts";
import { linkCoordinator, linkedCoordinatorOf, runsAtStart } from "../../../kernel/src/loomwright/coordinator-link.ts";
import { coordinatorLaneMerge } from "../../../kernel/src/loomwright/lane-integration-gate.ts";
import { launchKindOf } from "../../../kernel/src/loomwright/lane-watch.ts";
import { enqueueEvent } from "../../../kernel/src/loop/index.ts";
import { decideToolUse, freezePolicy } from "../../../kernel/src/sessions/policy.ts";
import { Store } from "../../../kernel/src/store/index.ts";
import type { Store as StoreT } from "../../../kernel/src/store/store.ts";

const RUN = "automate-2026-12-09-005520";
const DENIED = "not a lane merge of this session (normal confinement applies: deny)";

it("decides event 112267 for session 507 under the start's link", () => {
  const db = new Database(process.env.HOME + "/.loomwright-studio/studio.db", { readonly: true, fileMustExist: true });
  const live = db as unknown as StoreT;
  const ev = JSON.parse((db.prepare("select session_id, payload_json from events where id = 112267").get() as { payload_json: string }).payload_json);
  const evSession = (db.prepare("select session_id from events where id = 112267").get() as { session_id: number }).session_id;
  const sessions = db.prepare("select id, agent, status, cwd from sessions where id in (505, 506, 507) order by id").all() as { id: number; agent: string; status: string; cwd: string }[];
  const liveLink = db.prepare("select id, checkout, parent_run_id, coordinator_session, agent, owner_command, settled_at from lane_runs where parent_run_id = ?").get(RUN) as Record<string, unknown>;
  const launch505 = runLaunchOf(live, 505);
  const launch507 = runLaunchOf(live, 507);
  if (launch505 === undefined || launch507 === undefined) throw new Error("a launch is missing");
  const checkout = sessions.find((s) => s.id === 507)?.cwd as string;
  const command = ev.command as string;
  const gate = (store: StoreT, sid: number) => coordinatorLaneMerge(command, checkout, store, sid, () => checkout) ?? DENIED;
  // Before: the live store, as the gate read it at 04:50:07Z.
  const before = { session_507: gate(live, 507), session_505: gate(live, 505) };

  // After: replay the start's link (`startRun` → `linkAtStart`) into a scratch store.
  const dir = mkdtempSync(join(tmpdir(), "relay-link-harness-"));
  const scratch = new Store({ dataDir: join(dir, "data") });
  try {
    scratch
      .prepare("INSERT INTO lane_runs (checkout, parent_run_id, coordinator_session, agent, owner_command, linked_at, settled_at) VALUES (?, ?, ?, ?, ?, 't', ?)")
      .run(liveLink.checkout, liveLink.parent_run_id, liveLink.coordinator_session, liveLink.agent, liveLink.owner_command, liveLink.settled_at);
    for (const [sid, l] of [[505, launch505], [507, launch507]] as const) {
      const q = enqueueEvent(scratch, { kind: "message", payload: { agent: l.agent, automate_run: l.run } }).id;
      scratch.prepare("UPDATE event_queue SET status = 'done' WHERE id = ?").run(q);
      scratch.prepare("INSERT INTO work_steps (key, status, result_json) VALUES (?, 'done', ?)").run(`event:${q}:automate-run`, JSON.stringify({ session_id: sid }));
    }
    const r = launch507.run;
    const runs = runsAtStart(scratch, checkout, launchKindOf(r) === "resume" ? (r.run_id as string) : undefined, typeof r.session === "number" ? r.session : undefined);
    for (const run of runs) linkCoordinator(scratch, checkout, run, 507, launch507.agent, new Date("2026-12-12T04:49:42.701Z"));
    const policy = { ...freezePolicy({ ...AUTOMATE_PARALLEL_RUN_POLICY, loomwrightRunId: RUN }), admittedScriptPaths: [] };
    const out = {
      event_112267: { session: evSession, recorded: ev.reason, command },
      sessions,
      live_lane_runs_row: liveLink,
      launch_505: { agent: launch505.agent, kind: launch505.run.kind, run_id: launch505.run.run_id },
      launch_507: { agent: launch507.agent, kind: launch507.run.kind, of: launch507.run.of, run_id: launch507.run.run_id, continues: launch507.run.session },
      before,
      runs_at_start_507: runs,
      linked_coordinator_after: linkedCoordinatorOf(scratch, checkout, RUN),
      policy_112267: decideToolUse(policy, "Bash", { command }),
      after: { session_507: gate(scratch, 507), session_505: gate(scratch, 505), session_506_manager: gate(scratch, 506), unlinked_999: gate(scratch, 999) },
    };
    console.log("HARNESS " + JSON.stringify(out, null, 2));
  } finally {
    scratch.close();
    rmSync(dir, { recursive: true, force: true });
    db.close();
  }
});
