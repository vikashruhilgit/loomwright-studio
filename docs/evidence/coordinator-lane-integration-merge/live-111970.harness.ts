// Read-only live harness: event 111970's exact command through this branch's coordinator policy and session gate.
import Database from "../../../kernel/node_modules/better-sqlite3/lib/index.js";
import { it } from "vitest";
import { AUTOMATE_PARALLEL_RUN_POLICY } from "../../../kernel/src/automate/launch.ts";
import { coordinatorLaneMerge } from "../../../kernel/src/loomwright/lane-integration-gate.ts";
import { loomwrightScriptPaths } from "../../../kernel/src/sessions/loomwright-scripts.ts";
import { classifyToolCall, decideToolUse, freezePolicy } from "../../../kernel/src/sessions/policy.ts";
import type { Store } from "../../../kernel/src/store/store.ts";

it("decides event 111970", () => {
  const db = new Database(process.env.HOME + "/.loomwright-studio/studio.db", { readonly: true, fileMustExist: true });
  const store = db as unknown as Store;
  const ev = (id: number) => JSON.parse((db.prepare("select payload_json from events where id = ?").get(id) as { payload_json: string }).payload_json);
  const checkout = (db.prepare("select cwd from sessions where id = 499").get() as { cwd: string }).cwd;
  const install = process.env.HOME + "/.claude/plugins/cache/atelier/loomwright/18.16.1";
  const r = loomwrightScriptPaths(install, AUTOMATE_PARALLEL_RUN_POLICY.loomwrightScripts);
  if (!r.ok) throw new Error(r.message);
  const policy = { ...freezePolicy(AUTOMATE_PARALLEL_RUN_POLICY), admittedScriptPaths: r.paths };
  const c70 = ev(111970).command as string;
  const c67 = ev(111967).command as string;
  const otherRun = c70.replace("automate-2026-12-09-005520/L9", "automate-2026-12-08-223227/L3");
  const primary = c70.replace("/Users/vikashruhil/studio-work/loomwright-lanes/automate-2026-12-09-005520/L9", checkout);
  const gate = (c: string, sid = 499) => coordinatorLaneMerge(c, checkout, store, sid, () => checkout) ?? "not a lane merge of this session (normal confinement applies: deny)";
  const out = {
    event_111970: { recorded: ev(111970).reason, command: c70 },
    policy_111970: decideToolUse(policy, "Bash", { command: c70 }),
    gate_111970_session_499: gate(c70),
    gate_111970_other_session_498: gate(c70, 498),
    rail_111970: classifyToolCall("Bash", { command: c70 }, { dataDir: process.env.HOME + "/.loomwright-studio", homeDir: process.env.HOME!, cwd: checkout, admittedScriptPaths: r.paths }),
    other_runs_lane: gate(otherRun),
    primary_checkout: gate(primary),
    cd_form_111967: decideToolUse(policy, "Bash", { command: c67 }),
  };
  console.log("HARNESS " + JSON.stringify(out, null, 2));
  db.close();
});
