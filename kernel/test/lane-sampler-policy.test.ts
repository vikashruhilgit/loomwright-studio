// The parallel coordinator's `lane-sampler.sh` (2026-12-12). Studio refused it on every Studio-driven parallel run
// (events 98411 and 98860: `--parent-pid $PPID`, bash_shell_metacharacter; 108450: a literal pid,
// bash_prefix_not_allowed), so the sampler never ran `automate-hold.sh tick-run` and D70's hold was never evaluated
// mid-wave. It is admitted to the coordinator only, as exactly `--parent-run-id <its own run> --parent-pid <digits>`.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { AUTOMATE_PARALLEL_RUN_POLICY, AUTOMATE_RUN_POLICY } from "../src/automate/launch.js";
import { samplerPinnedPolicy } from "../src/loomwright/lane-sampler-pin.js";
import { soleRunningParallelParent } from "../src/loomwright/parallel-parents.js";
import { laneSamplerRunId, matchLoomwrightScript } from "../src/sessions/loomwright-scripts.js";
import { decideToolUse, freezePolicy } from "../src/sessions/policy.js";
import type { ToolPolicy } from "../src/sessions/types.js";

const LW = "/Users/o/.claude/plugins/cache/atelier/loomwright/18.16.1";
const SAMPLER = `${LW}/scripts/lane-sampler.sh`;
const RUN = "automate-2026-12-09-005520";
/** Event 108450's command, exactly as the coordinator (session 487) issued it, with `run_in_background: true`. */
const LIVE_108450 = `bash /Users/vikashruhil/.claude/plugins/cache/atelier/loomwright/18.16.1/scripts/lane-sampler.sh --parent-run-id ${RUN} --parent-pid 20275`;

function withPaths(policy: ToolPolicy, install = LW): ToolPolicy {
  // Lexical paths, as `loomwrightScriptPaths` writes them for an install that has every listed script.
  return { ...freezePolicy(policy), admittedScriptPaths: (policy.loomwrightScripts ?? []).map((s) => `${install}/scripts/${s}`) };
}

/** The coordinator's policy pinned to `runId`; `null` = unpinned (a new run, before the gate pins its sampler call). */
const coordinator = (runId: string | null = RUN): ToolPolicy =>
  withPaths(runId === null ? AUTOMATE_PARALLEL_RUN_POLICY : { ...AUTOMATE_PARALLEL_RUN_POLICY, loomwrightRunId: runId });

const decide = (policy: ToolPolicy, command: string) => decideToolUse(policy, "Bash", { command, run_in_background: true });

describe("the coordinator's lane-sampler.sh shape", () => {
  it("admits event 108450's command for the coordinator pinned to its run, started with run_in_background", () => {
    const policy = withPaths({ ...AUTOMATE_PARALLEL_RUN_POLICY, loomwrightRunId: RUN }, "/Users/vikashruhil/.claude/plugins/cache/atelier/loomwright/18.16.1");
    expect(decide(policy, LIVE_108450)).toEqual({ decision: "allow", reason: "bash_prefix_allowed" });
  });

  it("admits the two pairs in either order and the double-quoted path", () => {
    expect(decide(coordinator(), `bash ${SAMPLER} --parent-run-id ${RUN} --parent-pid 20275`).decision).toBe("allow");
    expect(decide(coordinator(), `bash ${SAMPLER} --parent-pid 20275 --parent-run-id ${RUN}`).decision).toBe("allow");
    expect(decide(coordinator(), `bash "${SAMPLER}" --parent-run-id ${RUN} --parent-pid 20275`).decision).toBe("allow");
  });

  it("refuses $PPID and every other expansion of the pid", () => {
    expect(decide(coordinator(), `bash ${SAMPLER} --parent-run-id ${RUN} --parent-pid $PPID`)).toEqual({ decision: "deny", reason: "bash_shell_metacharacter" });
    expect(decide(coordinator(), `bash ${SAMPLER} --parent-run-id ${RUN} --parent-pid "$PPID"`).decision).toBe("deny");
    expect(decide(coordinator(), `bash ${SAMPLER} --parent-run-id ${RUN} --parent-pid '$PPID'`).decision).toBe("deny");
    expect(decide(coordinator(), `bash ${SAMPLER} --parent-run-id ${RUN} --parent-pid $(pgrep claude)`).decision).toBe("deny");
    for (const pid of ["0", "020275", "-1", "20275x", "12345678901"]) {
      expect(decide(coordinator(), `bash ${SAMPLER} --parent-run-id ${RUN} --parent-pid ${pid}`).decision, pid).toBe("deny");
    }
  });

  it("refuses a foreign run id, and any run id while the coordinator is pinned to none", () => {
    expect(decide(coordinator(), `bash ${SAMPLER} --parent-run-id automate-2026-12-08-223227 --parent-pid 20275`)).toEqual({ decision: "deny", reason: "bash_prefix_not_allowed" });
    expect(decide(coordinator(null), LIVE_108450.replace("/Users/vikashruhil", "/Users/o")).decision).toBe("deny");
    expect(decide(coordinator(), `bash ${SAMPLER} --parent-run-id ../${RUN} --parent-pid 20275`).decision).toBe("deny");
  });

  it("refuses extra, missing or repeated arguments, and the background `&`", () => {
    for (const args of [
      `--parent-run-id ${RUN} --parent-pid 20275 --root /tmp`,
      `--parent-run-id ${RUN} --parent-pid 20275 --fleet-log /tmp/x`,
      `--parent-run-id ${RUN} --parent-pid 20275 --interval 1`,
      `--once --parent-run-id ${RUN}`,
      `--parent-run-id ${RUN}`,
      `--parent-run-id ${RUN} --parent-run-id ${RUN}`,
      `--parent-run-id=${RUN} --parent-pid=20275`,
      `--help`,
      ``,
    ]) {
      expect(decide(coordinator(), `bash ${SAMPLER} ${args}`.trimEnd()).decision, args).toBe("deny");
    }
    expect(decide(coordinator(), `bash ${SAMPLER} --parent-run-id ${RUN} --parent-pid 20275 &`)).toEqual({ decision: "deny", reason: "bash_shell_metacharacter" });
  });

  it("refuses the sampler outside the coordinator role", () => {
    // Pinned or not, no other run policy lists it, and the matcher refuses it to a non-coordinator even if listed.
    for (const policy of [AUTOMATE_RUN_POLICY, { ...AUTOMATE_RUN_POLICY, loomwrightRunId: RUN }]) {
      expect(decide(withPaths(policy), `bash ${SAMPLER} --parent-run-id ${RUN} --parent-pid 20275`).decision).toBe("deny");
    }
    expect(matchLoomwrightScript(`bash ${SAMPLER} --parent-run-id ${RUN} --parent-pid 20275`, [SAMPLER], "automate_run", RUN, false)).toBeUndefined();
    expect(matchLoomwrightScript(`bash ${SAMPLER} --parent-run-id ${RUN} --parent-pid 20275`, [SAMPLER], "automate_run", RUN, true)).toBe(SAMPLER);
  });

  it("reads the run id only from an admitted path in the one shape (laneSamplerRunId)", () => {
    expect(laneSamplerRunId(`bash ${SAMPLER} --parent-run-id ${RUN} --parent-pid 1`, [SAMPLER])).toBe(RUN);
    expect(laneSamplerRunId(`bash /other/lane-sampler.sh --parent-run-id ${RUN} --parent-pid 1`, [SAMPLER])).toBeUndefined();
    expect(laneSamplerRunId(`bash ${SAMPLER} --parent-run-id ${RUN} --parent-pid 1 --once`, [SAMPLER])).toBeUndefined();
    expect(laneSamplerRunId(`bash ${SAMPLER} --parent-run-id ${RUN} --parent-pid 1`, [])).toBeUndefined();
  });
});

describe("a new parallel run's coordinator is pinned per call to its checkout's one running parallel run", () => {
  let checkout: string;
  beforeEach(() => {
    checkout = mkdtempSync(join(tmpdir(), "sampler-pin-"));
    mkdirSync(join(checkout, ".supervisor", "automate"), { recursive: true });
  });
  afterEach(() => rmSync(checkout, { recursive: true, force: true }));

  function parent(runId: string, status: string, parallel = true): void {
    const dir = join(checkout, ".supervisor", "automate");
    writeFileSync(join(dir, `${runId}.md`), `# Automate Run: ${runId}\n\n## Status: ${status}\n\n## Run Config\n- limit: 3\n${parallel ? "- parallel: 3\n" : ""}\n## Queue\n- [ ] 01-a.md\n`);
    writeFileSync(join(dir, `${runId}.lanes`), "lane\tpath\n");
  }
  const call = `bash ${SAMPLER} --parent-run-id ${RUN} --parent-pid 20275`;
  const pinned = (command = call) => decide(samplerPinnedPolicy(coordinator(null), command, () => checkout), command);

  it("allows the sampler for the one running parallel run, and only that run", () => {
    parent(RUN, "running");
    parent("automate-2026-12-08-223227", "done");
    expect(soleRunningParallelParent(checkout)).toBe(RUN);
    expect(pinned()).toEqual({ decision: "allow", reason: "bash_prefix_allowed" });
    expect(pinned(call.replace(RUN, "automate-2026-12-08-223227")).decision).toBe("deny");
  });

  it("pins nothing, so refuses, with no running parallel run or with two", () => {
    expect(pinned().decision).toBe("deny");
    parent(RUN, "done");
    expect(pinned().decision).toBe("deny");
    parent(RUN, "running", false);
    expect(pinned().decision).toBe("deny");
    parent(RUN, "running");
    parent("automate-2026-12-10-000000", "running");
    expect(soleRunningParallelParent(checkout)).toBeUndefined();
    expect(pinned().decision).toBe("deny");
  });

  it("never re-pins a coordinator pinned at launch, and leaves every other call's policy as it was", () => {
    parent(RUN, "running");
    const resumed = coordinator("automate-2026-12-10-000000");
    expect(samplerPinnedPolicy(resumed, call, () => checkout)).toBe(resumed);
    const fresh = coordinator(null);
    expect(samplerPinnedPolicy(fresh, `bash ${LW}/scripts/automate-lanes.sh lane-status x`, () => checkout)).toBe(fresh);
    expect(samplerPinnedPolicy(withPaths(AUTOMATE_RUN_POLICY), call, () => checkout).loomwrightRunId).toBeUndefined();
  });
});
