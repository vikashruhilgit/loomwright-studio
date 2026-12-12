// D84: the two pipes a Loomwright run session may run (`src/sessions/pipelines.ts`), read against the live events of run
// automate-2026-12-09-005520 (studio.db, 2026-12-12).
import { describe, expect, it } from "vitest";
import { AUTOMATE_PARALLEL_RUN_POLICY, AUTOMATE_RUN_POLICY } from "../src/automate/launch.js";
import { laneAnswerStdinCall, pipelineStages, readOnlyPipeline } from "../src/sessions/pipelines.js";
import { classifyToolCall, decideToolUse, freezePolicy, runGateView } from "../src/sessions/policy.js";
import type { ToolPolicy } from "../src/sessions/types.js";

const LW = "/Users/vikashruhil/.claude/plugins/cache/atelier/loomwright/18.17.0";
const RUN = "automate-2026-12-09-005520";
const RF = `/Users/vikashruhil/studio-work/loomwright/.supervisor/automate/${RUN}.md`;
const L9 = `/Users/vikashruhil/studio-work/loomwright-lanes/${RUN}/L9`;
const LANES = `bash ${LW}/scripts/automate-lanes.sh`;

function withPaths(policy: ToolPolicy): ToolPolicy {
  return { ...freezePolicy(policy), admittedScriptPaths: (policy.loomwrightScripts ?? []).map((s) => `${LW}/scripts/${s}`) };
}
const coordinator = withPaths({ ...AUTOMATE_PARALLEL_RUN_POLICY, loomwrightRunId: RUN });
const backlog = withPaths(AUTOMATE_RUN_POLICY);
const decide = (policy: ToolPolicy, command: string) => decideToolUse(policy, "Bash", { command });

/** Events 112173 and 112360 (sessions 505, 509), exactly as issued. */
const LIVE_GREP_HEAD = `grep -n "parallel" ${RF} | head`;
/** Event 112425 (session 509), exactly as issued. */
const LIVE_ECHO_ANSWER = `echo '{"answers": {"0": "Revise"}}' | ${LANES} lane-answer ${L9} scope_hold --owner-command '/loomwright:automate --resume ${RUN}'`;

describe("pipelineStages", () => {
  it("splits plain pipes only, on unquoted single |", () => {
    expect(pipelineStages(LIVE_GREP_HEAD)).toEqual([`grep -n "parallel" ${RF}`, "head"]);
    expect(pipelineStages(`grep 'a|b' f | head`)).toEqual(["grep 'a|b' f", "head"]);
    for (const c of ["grep x f", "a || b", "a |& b", "a | b; c", "a | b && c", "a | b > f", "a 2>&1 | b", "a | $(b)", "a | `b`", 'a "$x" | b', "a | | b", "| b", "a |", "a | b\nc", "a \\| b", "a | b | c | d | e"]) {
      expect(pipelineStages(c), c).toBeUndefined();
    }
  });
});

describe("a read-only pipe (D84)", () => {
  it("admits events 112173 / 112360 to every run policy, as bash_read_pipeline", () => {
    for (const policy of [coordinator, backlog]) expect(decide(policy, LIVE_GREP_HEAD)).toEqual({ decision: "allow", reason: "bash_read_pipeline" });
    expect(decide(coordinator, `cat ${RF} | wc -l`).decision).toBe("allow");
    expect(decide(coordinator, `${LANES} lane-status ${RF} --json | jq -r '.lanes[].state'`).decision).toBe("allow");
  });

  it("refuses a pipe outside a run policy, and every writer, runner or non-reader stage", () => {
    expect(decide({ allowedTools: ["Bash"], allowedBashPrefixes: ["grep", "head"] }, "grep x f | head")).toEqual({ decision: "deny", reason: "bash_shell_metacharacter" });
    for (const tail of ["tee /tmp/x", "sort -o /tmp/x", "uniq - /tmp/x", "sh", "bash", "xargs rm", "sed -i s/a/b/ f", "awk 1"]) {
      expect(decide(coordinator, `grep x ${RF} | ${tail}`).decision, tail).toBe("deny");
    }
    // A stage the policy refuses alone is refused in a pipe too (a non-reader first stage, a git -C, an unadmitted script).
    expect(decide(coordinator, `git log --oneline -5 | head`).decision).toBe("deny");
    expect(decide(coordinator, `bash /tmp/evil.sh | head`).decision).toBe("deny");
    expect(decide(coordinator, `${LANES} phase-launch x supervisor | head`).decision).toBe("deny");
    // Event 112407: a redirect and a `;` chain stay refused.
    expect(decide(coordinator, `ls ${L9}/.supervisor/jobs 2>&1 | head; git -C /x log --oneline -5 -- f`)).toEqual({ decision: "deny", reason: "bash_shell_metacharacter" });
    expect(readOnlyPipeline(["/bin/grep x f", "head"])).toBe(false);
  });

  it("reads as unconfined only when no stage has anything to confine", () => {
    expect(runGateView(LIVE_GREP_HEAD)).toEqual({ checkout: undefined, shape: { kind: "none" } });
    expect(runGateView(`git -C /x log | head`)).toBeUndefined();
    expect(runGateView(`rm -f x | head`)).toBeUndefined();
  });

  it("is railed stage by stage: a deny in any stage is the answer, and an admitted script keeps its path exemption", () => {
    const ctx = { dataDir: "/Users/o/.loomwright-studio", homeDir: "/Users/o", cwd: "/Users/o/work/loomwright", admittedScriptPaths: coordinator.admittedScriptPaths };
    expect(classifyToolCall("Bash", { command: "grep x f | head" }, ctx)).toEqual({ kind: "ordinary" });
    expect(classifyToolCall("Bash", { command: "cat /Users/o/.loomwright-studio/studio.db | head" }, ctx)).toMatchObject({ kind: "deny", reason: "protected_kernel_path" });
    expect(classifyToolCall("Bash", { command: `${LANES} lane-status x --json | jq .` }, { ...ctx, homeDir: "/Users/vikashruhil" })).toEqual({ kind: "ordinary" });
    // An outward stage's approval names the whole pipe, never the stage alone, so a card shows what the pipe feeds it.
    const piped = "git push origin main | tail -1";
    expect(classifyToolCall("Bash", { command: piped }, ctx)).toMatchObject({ kind: "outward", action: "git push", payload: { tool: "Bash", command: piped } });
    // A later outward stage still feeds alsoReads, so the never-boundary reads every stage, as it does for one command.
    const two = "git push origin main | gh pr comment 1 --body-file f";
    expect(classifyToolCall("Bash", { command: two }, ctx)).toMatchObject({ kind: "outward", action: "git push", payload: { command: two }, alsoReads: ["gh pr comment"] });
  });
});

describe("the coordinator's lane-answer stdin shape on Loomwright 18.17.0 (D84)", () => {
  it("admits event 112425 to the coordinator only, as loomwright_lane_answer_stdin", () => {
    expect(decide(coordinator, LIVE_ECHO_ANSWER)).toEqual({ decision: "allow", reason: "loomwright_lane_answer_stdin" });
    expect(decide(backlog, LIVE_ECHO_ANSWER)).toEqual({ decision: "deny", reason: "bash_shell_metacharacter" });
  });

  it("refuses event 112428's here-string, and every other shape", () => {
    expect(decide(coordinator, `${LANES} lane-answer ${L9} scope_hold --owner-command 'x' <<< '{"answers": {"0": "Revise"}}'`)).toEqual({ decision: "deny", reason: "bash_unparsed" });
    for (const c of [
      `echo "{\\"answers\\": {}}" | ${LANES} lane-answer ${L9} scope_hold --owner-command 'x'`,
      `echo '{"answers": {"0": "a\\nb"}}' | ${LANES} lane-answer ${L9} scope_hold --owner-command 'x'`,
      `echo '{"note": "x"}' | ${LANES} lane-answer ${L9} scope_hold --owner-command 'x'`,
      `echo 'not json' | ${LANES} lane-answer ${L9} scope_hold --owner-command 'x'`,
      `echo '{"answers": {}}' | ${LANES} lane-scope-decide ${L9} revise --gate AUT-DRIFT --owner-command 'x'`,
      `echo '{"answers": {}}' | ${LANES} lane-answer ${L9} --deliver-pending --owner-command 'x'`,
      `echo '{"answers": {}}' | ${LANES} lane-answer ${L9} t --answer Red --owner-command 'x'`,
      `echo '{"answers": {}}' | bash /tmp/automate-lanes.sh lane-answer ${L9} t --owner-command 'x'`,
      `echo '{"answers": {}}' -n | ${LANES} lane-answer ${L9} t --owner-command 'x'`,
      `printf '{"answers": {}}' | ${LANES} lane-answer ${L9} t --owner-command 'x'`,
    ]) {
      expect(decide(coordinator, c).decision, c).toBe("deny");
    }
    expect(laneAnswerStdinCall(["echo '{\"answers\":{\"0\":\"R\"}}'", "x"])).toBe("x");
  });

  it("is also admitted through automate-helpers.sh's lane-answer arm", () => {
    expect(decide(coordinator, `echo '{"answers": {"0": "Red"}}' | bash ${LW}/scripts/automate-helpers.sh lane-answer ${L9} toolu_1 --owner-command 'x'`).decision).toBe("allow");
  });
});
