// D84 done-gate: one full `--parallel` wave of Loomwright 18.17.0's coordinator protocol, replayed through the REAL
// session gate (the SessionManager's PreToolUse hook on the fake SDK) under the frozen coordinator policy, pinned to its
// run. Each line is the exact shape `skills/automate-loop/lanes.md` / `commands/automate.md` / the scripts' headers give
// (`docs/evidence/coordinator-command-inventory-lw-18.17.0.md` lists them with a verdict per row). Any deny fails it.
//
// It covers start, plan, budget, lane create and launch, the sampler and watcher, the scope hold (check, continue,
// answer), an awaiting_input answer in every form the inventory admits, the serialize and its integrate merge, the
// stall resumes, convert-ready, wave-build, fleet-closeout and the close-out, plus the read-only pipes coordinators issue
// between steps. No real lane, no GitHub: the scripts are empty files at their admitted paths, so nothing runs.
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { holdApproval, liftApprovalHold } from "../src/approvals/hold.js";
import { LANE_QUESTION_CARD_SOURCE, requestApproval } from "../src/approvals/store.js";
import { AUTOMATE_PARALLEL_RUN_POLICY } from "../src/automate/launch.js";
import { questionPayload } from "../src/sessions/owner-question.js";
import { SessionManager } from "../src/sessions/index.js";
import { Store } from "../src/store/index.js";
import { bashGate, fakeSessions, makePluginDir, startParams, stubProvider } from "./session-fakes.js";
import type { FakeCall } from "./session-fakes.js";

const RUN = "automate-2026-12-09-005520";
const OWN = `'/loomwright:automate --resume ${RUN}'`;

let tmp: string;
let lw: string;
let co: string;
let store: Store;

const git = (cwd: string, ...args: string[]): string =>
  execFileSync("git", ["-c", "user.email=t@t", "-c", "user.name=t", "-c", "commit.gpgsign=false", ...args], { cwd, encoding: "utf8" }).trim();

/** A lane clone `<co>-lanes/<run>/<lane>` with one commit, listed in the run's lane table. */
function lane(name: string, state: string): string {
  const path = join(`${co}-lanes`, RUN, name);
  mkdirSync(path, { recursive: true });
  git(path, "init", "-q", "-b", "main");
  writeFileSync(join(path, "README.md"), `${name}\n`);
  git(path, "add", "README.md");
  git(path, "commit", "-qm", "base");
  writeFileSync(join(co, ".supervisor", "automate", `${RUN}.lanes`), `${name}\t${path}\treqs/${name}.md\t${RUN}-${name}\t-\t-\t-\t${state}\t-\t-\n`, { flag: "a" });
  return path;
}

beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), "coordinator-replay-"));
  lw = makePluginDir(tmp);
  for (const name of AUTOMATE_PARALLEL_RUN_POLICY.loomwrightScripts ?? []) {
    mkdirSync(dirname(join(lw, "scripts", name)), { recursive: true });
    writeFileSync(join(lw, "scripts", name), "#!/bin/bash\n");
  }
  co = join(tmp, "loomwright");
  mkdirSync(join(co, ".supervisor", "automate"), { recursive: true });
  writeFileSync(join(co, ".supervisor", "automate", `${RUN}.lanes`), "#lane\tpath\titem\trun_id\tpid\tpid_start\tsession_id\tstate\tlast_launch_utc\tblocked_reason\n");
  writeFileSync(join(co, ".supervisor", "automate", `${RUN}.md`), `# Automate Run: ${RUN}\n`);
  store = new Store({ dataDir: join(tmp, "data") });
});
afterEach(() => {
  store.close();
  rmSync(tmp, { recursive: true, force: true });
});

/** The coordinator session, started as the kernel starts one (pinned to its run, linked to it: D82). */
async function coordinator() {
  const fakes = fakeSessions();
  const manager = new SessionManager(
    { store, authProvider: stubProvider(), loomwrightPath: lw, stopGraceMs: 10, baseEnv: { PATH: "/usr/bin" } },
    { ...fakes.deps, homeDir: join(tmp, "home") },
  );
  const handle = await manager.startSession(
    startParams(co, { policy: { ...AUTOMATE_PARALLEL_RUN_POLICY, loomwrightRunId: RUN }, closeInputOnResult: false }),
  );
  store
    .prepare("INSERT INTO lane_runs (checkout, parent_run_id, coordinator_session, agent, owner_command, linked_at, settled_at) VALUES (?, ?, ?, 'lw-manager', 'x', 't', NULL)")
    // D82 links the run under the session's own checkout path, as the session row records it (resolved on macOS).
    .run(manager.getSession(handle.id)?.cwd ?? co, RUN, handle.id);
  const call = fakes.calls[0] as FakeCall;
  return { gate: bashGate(call, co), end: async () => { call.stream.end(); await handle.done; } };
}

describe("one parallel wave of Loomwright 18.17.0's coordinator protocol, through the real session gate (D84)", () => {
  it("admits every protocol line the inventory admits, start to close-out", async () => {
    const l8 = lane("L8", "running");
    const l9 = lane("L9", "scope_hold");
    // L9's integrate merge takes L8's exact head (here a commit in L9's own clone, as lane-scope-decide fetches it).
    git(l9, "commit", "-q", "--allow-empty", "-m", "L8 head");
    const sha = git(l9, "rev-parse", "HEAD");
    git(l9, "reset", "-q", "--hard", "HEAD~1");
    const rf = join(co, ".supervisor", "automate", `${RUN}.md`);
    const H = `bash ${lw}/scripts/automate-helpers.sh`;
    const L = `bash ${lw}/scripts/automate-lanes.sh`;
    const S = (name: string): string => `bash ${lw}/scripts/${name}`;
    const lines: readonly string[] = [
      // INIT and the start order (§4, lanes.md INIT)
      `${H} init-check --parallel 3`,
      `${H} lane-info`,
      `${H} meta-entry`,
      `${S("meta-sync.sh")} pull --branch loomwright-meta`,
      `${S("run-lock.sh")} acquire --owner "automate-lanes:${RUN}" --session-id "s-1"`,
      `${H} pick-guard .supervisor/automate`,
      `${H} closeout-others .supervisor/automate --record ${rf}`,
      `${S("automate-auto-resume.sh")} set ${rf} pause_after_wave on`,
      `${S("automate-next-step.sh")} --resume .supervisor/automate --run ${RUN} --session-id s-1`,
      // per-wave loop 3–7
      `${L} lane-status ${rf}`,
      `${L} lane-status ${rf} --verbose`,
      `${L} lane-status ${rf} --json`,
      `${H} plan-waves ${rf} --max 3`,
      `${H} current-wave ${rf} --wave 3 --items reqs/L8.md,reqs/L9.md`,
      `${S("lane-policy.sh")} wave-set ${rf} SUP-OVERLAP=Proceed`,
      `${L} lane-status ${rf} --leaks --snapshot`,
      `${S("automate-budget.sh")} fit --run-file ${rf} --run-id ${RUN} --max 3 --session-log .supervisor/logs/s-1.jsonl --write -- reqs/L8.md reqs/L9.md`,
      `${L} lane-create ${rf} reqs/L8.md 8 --parallel 3`,
      `${L} lane-launch ${l8} --owner-command ${OWN}`,
      `${S("lane-sampler.sh")} --parent-run-id ${RUN} --parent-pid 20275`,
      `${L} lane-wait ${rf}`,
      // step 8: the inbox and an awaiting_input answer, every admitted form (the flags: Loomwright with #1169)
      `${L} lane-status ${rf} --inbox --json`,
      `${L} lane-answer ${l8} toolu_01Q --owner-command ${OWN} --answer 'Proceed'`,
      `${L} lane-answer ${l8} toolu_01Q --owner-command ${OWN} --answers-file .supervisor/answers/L8.json`,
      `echo '{"answers": {"0": "Proceed"}, "note": "keep it small"}' | ${L} lane-answer ${l8} toolu_01Q --owner-command ${OWN}`,
      `${L} lane-answer ${l8} --deliver-pending --owner-command ${OWN}`,
      // 8a: the scope hold — check, a clear continue, the owner's answer, then the serialize and its integrate merge
      `${L} lane-scope-check ${l9}`,
      `${L} lane-scope-decide ${l9} continue --owner-command ${OWN}`,
      `${L} lane-answer ${l9} scope_hold --owner-command ${OWN} --answer 'Serialize' --via studio`,
      `echo '{"answers": {"0": "Serialize"}}' | ${L} lane-answer ${l9} scope_hold --owner-command ${OWN}`,
      `${L} lane-scope-decide ${l9} serialize --after L8 --gate AUT-OVERLAP --owner-command ${OWN}`,
      `git -C ${l9} merge --no-ff ${sha} -m "Merge lane L8 (reqs/L8.md) PR #1166 — serialized before L9 (scope re-gate)"`,
      `${L} lane-scope-decide ${l9} serialize --after L8 --gate AUT-OVERLAP --owner-command ${OWN}`,
      // stalls, and the drain guard at a park
      `${L} lane-launch ${l9} --owner-command ${OWN} --continue`,
      `${L} lane-launch ${l9} --owner-command ${OWN} --resume-run ${RUN}-L9`,
      `${H} lane-drain-check ${l8}`,
      // step 9: wave end and build
      `${H} lane-convert-ready ${l8}`,
      `${H} lane-convert-ready ${l9}`,
      `${L} wave-plan ${rf}`,
      `${S("automate-wave.sh")} wave-build ${rf}`,
      // step 10: close the wave
      `${H} fleet-closeout ${rf}`,
      `${L} lane-remove ${l8} --abandon`,
      `${H} trail-pr ${rf} --reason skipped`,
      `${S("automate-trail.sh")} sweep`,
      `${S("run-lock.sh")} release --owner "automate-lanes:${RUN}"`,
      // the read-only pipes between steps (events 112173, 112360)
      `grep -n "parallel" ${rf} | head`,
      `cat ${rf} | wc -l`,
      `${L} lane-status ${rf} --json | jq -r '.lanes[].state'`,
    ];
    const { gate, end } = await coordinator();
    const denied: string[] = [];
    for (const command of lines) {
      const out = await gate(command);
      if (out.permissionDecision !== "allow") denied.push(`${out.permissionDecisionReason.split(":")[0]} ← ${command}`);
    }
    expect(denied).toEqual([]);
    await end();
  });

  it("still refuses what the inventory refuses, through the same gate", async () => {
    const l9 = lane("L9", "scope_hold");
    const rf = join(co, ".supervisor", "automate", `${RUN}.md`);
    const L = `bash ${lw}/scripts/automate-lanes.sh`;
    const H = `bash ${lw}/scripts/automate-helpers.sh`;
    const { gate, end } = await coordinator();
    const refused: readonly string[] = [
      // merges and the phase sessions stay refused
      `${H} gate-eval ${rf}`,
      `${L} phase-launch ${rf} supervisor --owner-command ${OWN} --coordinator-session 1 -- x`,
      // auto-resume's spawning subcommands (invariant 2), the sampler for another run
      `bash ${lw}/scripts/automate-auto-resume.sh fire --trigger hold_released`,
      `bash ${lw}/scripts/automate-auto-resume.sh scan`,
      `bash ${lw}/scripts/lane-sampler.sh --parent-run-id automate-2026-12-08-223227 --parent-pid 20275`,
      // a pipe that writes, chains, redirects or runs a non-reader
      `grep x ${rf} | tee /tmp/x`,
      `grep x ${rf} | sort -o /tmp/x`,
      `grep x ${rf} | sh`,
      `grep x ${rf} | head; rm -rf /`,
      `grep x ${rf} 2>&1 | head`,
      `git -C ${co} log --oneline -5 | head`,
      `ls ${l9}/.supervisor/jobs 2>&1 | head`,
      // the lane-answer stdin shape only as exactly echo-literal into the coordinator's lane-answer
      `echo '{"answers": {"0": "Revise"}}' | ${L} lane-scope-decide ${l9} revise --gate AUT-DRIFT --owner-command ${OWN}`,
      `echo "{\\"answers\\": {\\"0\\": \\"Revise\\"}}" | ${L} lane-answer ${l9} scope_hold --owner-command ${OWN}`,
      `echo '{"answers": {"0": "a\\nb"}}' | ${L} lane-answer ${l9} scope_hold --owner-command ${OWN}`,
      `echo '[1]' | ${L} lane-answer ${l9} scope_hold --owner-command ${OWN}`,
      `echo '{"answers": {"0": "Revise"}}' | ${L} lane-answer ${l9} scope_hold --owner-command ${OWN} | head`,
      `echo '{"answers": {"0": "Revise"}}' | bash ${l9}/scripts/automate-lanes.sh lane-answer ${l9} scope_hold --owner-command ${OWN}`,
      `${L} lane-answer ${l9} scope_hold --owner-command ${OWN} <<< '{"answers": {"0": "Revise"}}'`,
      // the integrate merge stays confined to a live lane of this run
      `git -C ${co} merge --no-ff ${"a".repeat(40)} -m x`,
      // events 112263 / 112543: the cd-chained form 18.17.0's bare printed merge invites (LW #1170 prints git -C instead)
      `cd ${l9} && git merge --no-ff ${"a".repeat(40)} -m "Merge lane L8 (reqs/L8.md) PR #1166 — serialized before L9 (scope re-gate)" 2>&1 | tail -15`,
    ];
    for (const command of refused) {
      expect((await gate(command)).permissionDecision, command).toBe("deny");
    }
    await end();
  });
});

describe("D90: a coordinator's own lane-answer on a question the owner holds", () => {
  it("is refused owner_hold through the real gate (the live 2026-12-13 command); released, it runs and is recorded as the Manager's relay", async () => {
    const l10 = lane("L10", "awaiting_input");
    const id = "toolu_01U38L1vvjauRwWPqCyqzQML";
    const q = { question: "Re-plan?", header: "Re-plan?", multiSelect: false, options: [{ label: "Re-plan now", description: "" }, { label: "Stop the lane", description: "" }] };
    const { gate, end } = await coordinator();
    const laneRun = store.prepare("SELECT id FROM lane_runs WHERE parent_run_id = ?").pluck().get(RUN) as number;
    // The kernel's own card for L10's question (S5), which the owner holds ("Leave for me").
    const card = requestApproval(
      store,
      { agent: "kernel", sessionId: null, action: "Lane L10 asks: Re-plan?", payload: { ...questionPayload([q]), source: LANE_QUESTION_CARD_SOURCE, lane_run: laneRun, parent_run_id: RUN, lane: "L10", tool_use_id: id }, source: "tool" },
      new Date(),
    ).id;
    holdApproval(store, { id: card }, new Date());
    const live = `bash ${lw}/scripts/automate-lanes.sh lane-answer ${l10} ${id} --owner-command ${OWN} --answer 'Re-plan now' --via lw-manager`;
    const refused = await gate(live);
    expect(refused.permissionDecision).toBe("deny");
    expect(refused.permissionDecisionReason).toContain(`owner_hold: card ${card} is held for the owner`);
    const stdin = await gate(`echo '{"answers": {"0": "Re-plan now"}}' | bash ${lw}/scripts/automate-lanes.sh lane-answer ${l10} ${id} --owner-command ${OWN}`);
    expect(stdin.permissionDecision).toBe("deny");
    const reasons = (store.prepare("SELECT payload_json FROM events WHERE kind = 'tool_decision' ORDER BY id DESC LIMIT 2").pluck().all() as string[]).map((p) => JSON.parse(p).reason);
    expect(reasons).toEqual(["owner_hold", "owner_hold"]);
    expect(store.prepare("SELECT COUNT(*) FROM events WHERE kind = 'lane_answer_relayed'").pluck().get()).toBe(0);

    liftApprovalHold(store, { id: card }, new Date());
    expect((await gate(live)).permissionDecision).toBe("allow");
    const relayed = JSON.parse(store.prepare("SELECT payload_json FROM events WHERE kind = 'lane_answer_relayed'").pluck().get() as string);
    expect(relayed).toMatchObject({ lane_run: laneRun, parent_run_id: RUN, lane: "L10", tool_use_id: id, label: "Re-plan now", via: "lw-manager" });
    // The coordinator here runs as crew member `wright`, no project's Manager: an agent's choice, never the owner's.
    expect(relayed.answered_by).toMatchObject({ role: "agent", agent: "wright" });
    await end();
  });
});
