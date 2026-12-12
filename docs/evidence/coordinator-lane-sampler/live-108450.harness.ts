// Read-only live acceptance harness: event 108450's exact command through this branch's kernel policy.
import { execFileSync } from "node:child_process";
import { it } from "vitest";
import { AUTOMATE_PARALLEL_RUN_POLICY, AUTOMATE_RUN_POLICY } from "../../../kernel/src/automate/launch.ts";
import { samplerPinnedPolicy } from "../../../kernel/src/loomwright/lane-sampler-pin.ts";
import { loomwrightScriptPaths } from "../../../kernel/src/sessions/loomwright-scripts.ts";
import { decideToolUse, freezePolicy } from "../../../kernel/src/sessions/policy.ts";

const q = (sql: string) => execFileSync("sqlite3", ["-readonly", process.env.HOME + "/.loomwright-studio/studio.db", sql], { encoding: "utf8" }).trim();
it("decides event 108450", () => {
  const ev = JSON.parse(q("select payload_json from events where id = 108450"));
  const sess = q("select id || '|' || cwd from sessions where id = 487");
  const checkout = sess.split("|")[1];
  const install = process.env.HOME + "/.claude/plugins/cache/atelier/loomwright/18.16.1";
  const paths = (p: typeof AUTOMATE_RUN_POLICY) => { const r = loomwrightScriptPaths(install, p.loomwrightScripts); if (!r.ok) throw new Error(r.message); return r.paths; };
  const input = { command: ev.command, run_in_background: true };
  const resumed = { ...freezePolicy({ ...AUTOMATE_PARALLEL_RUN_POLICY, loomwrightRunId: "automate-2026-12-09-005520" }), admittedScriptPaths: paths(AUTOMATE_PARALLEL_RUN_POLICY) };
  const fresh = { ...freezePolicy(AUTOMATE_PARALLEL_RUN_POLICY), admittedScriptPaths: paths(AUTOMATE_PARALLEL_RUN_POLICY) };
  const freshPinned = samplerPinnedPolicy(fresh, ev.command, () => checkout);
  const sequential = { ...freezePolicy(AUTOMATE_RUN_POLICY), admittedScriptPaths: paths(AUTOMATE_RUN_POLICY) };
  const out = {
    event: { id: 108450, recorded: { decision: ev.decision, reason: ev.reason }, command: ev.command },
    session_487_checkout: checkout,
    sampler_path_admitted: paths(AUTOMATE_PARALLEL_RUN_POLICY).filter((p) => p.endsWith("lane-sampler.sh")),
    coordinator_resume_pinned_to_005520: decideToolUse(resumed, "Bash", input),
    coordinator_fresh_pinned_from_checkout: { pinned_run_id: freshPinned.loomwrightRunId ?? null, decision: decideToolUse(freshPinned, "Bash", input) },
    foreign_run_223227: decideToolUse(resumed, "Bash", { command: ev.command.replace("automate-2026-12-09-005520", "automate-2026-12-08-223227"), run_in_background: true }),
    ppid_form_98411: decideToolUse(resumed, "Bash", { command: ev.command.replace("20275", "$PPID") }),
    sequential_backlog_policy: decideToolUse(sequential, "Bash", input),
  };
  console.log("HARNESS " + JSON.stringify(out, null, 2));
});
