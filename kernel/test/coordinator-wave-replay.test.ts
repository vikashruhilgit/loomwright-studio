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
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { HookCallback, HookInput } from "@anthropic-ai/claude-agent-sdk";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { placeHelpHold } from "../src/approvals/help-hold.js";
import { holdApproval, liftApprovalHold } from "../src/approvals/hold.js";
import { LANE_QUESTION_CARD_SOURCE, requestApproval } from "../src/approvals/store.js";
import { AUTOMATE_PARALLEL_RUN_POLICY } from "../src/automate/launch.js";
import { questionPayload } from "../src/sessions/owner-question.js";
import { SessionManager } from "../src/sessions/index.js";
import type { SessionManagerOptions } from "../src/sessions/index.js";
import { decideApproval } from "../src/approvals/store.js";
import { LANE_QUESTION_NOTIFIED_EVENT } from "../src/loomwright/lane-view.js";
import { relaySentNote, sendRelayedCardAnswer } from "../src/loomwright/lane-card.js";
import type { ScriptRun } from "../src/loomwright/lanes.js";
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
async function coordinator(options: Pick<SessionManagerOptions, "relayCardAnswer"> = {}) {
  const fakes = fakeSessions();
  const manager = new SessionManager(
    { store, authProvider: stubProvider(), loomwrightPath: lw, stopGraceMs: 10, baseEnv: { PATH: "/usr/bin" }, ...options },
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
  const hook = call.options.hooks?.PreToolUse?.[0]?.hooks[0] as HookCallback;
  /** The gate's answer to a Write of `path`. */
  const write = async (path: string): Promise<string> => {
    const input = { hook_event_name: "PreToolUse", tool_name: "Write", tool_input: { file_path: path, content: "{}" }, tool_use_id: "toolu_w", session_id: "s", transcript_path: "/dev/null", cwd: co } as unknown as HookInput;
    return ((await hook(input, "toolu_w", { signal: new AbortController().signal })) as { hookSpecificOutput: { permissionDecisionReason: string } }).hookSpecificOutput.permissionDecisionReason;
  };
  return { gate: bashGate(call, co), write, session: handle.id, end: async () => { call.stream.end(); await handle.done; } };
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

  it("D206: is refused owner_help while only a help hold covers it; the owner's own hold over it reads owner_hold", async () => {
    const l10 = lane("L10", "awaiting_input");
    const id = "toolu_01U38L1vvjauRwWPqCyqzQML";
    const q = { question: "Re-plan?", header: "Re-plan?", multiSelect: false, options: [{ label: "Re-plan now", description: "" }, { label: "Stop the lane", description: "" }] };
    const { gate, end } = await coordinator();
    const laneRun = store.prepare("SELECT id FROM lane_runs WHERE parent_run_id = ?").pluck().get(RUN) as number;
    const card = requestApproval(
      store,
      { agent: "kernel", sessionId: null, action: "Lane L10 asks: Re-plan?", payload: { ...questionPayload([q]), source: LANE_QUESTION_CARD_SOURCE, lane_run: laneRun, parent_run_id: RUN, lane: "L10", tool_use_id: id }, source: "tool" },
      new Date(),
    ).id;
    placeHelpHold(store, { approvalId: card, workspaceId: 1, manager: "lw-manager", managerWaits: true, checkMs: 60_000 }, new Date());
    const live = `bash ${lw}/scripts/automate-lanes.sh lane-answer ${l10} ${id} --owner-command ${OWN} --answer 'Re-plan now' --via lw-manager`;
    const lastReason = () => JSON.parse(store.prepare("SELECT payload_json FROM events WHERE kind = 'tool_decision' ORDER BY id DESC LIMIT 1").pluck().get() as string).reason;

    const helped = await gate(live);
    expect(helped.permissionDecision).toBe("deny");
    expect(helped.permissionDecisionReason).toMatch(new RegExp(`^owner_help: the owner asked for help deciding card ${card} and is reading it now`));
    expect(helped.permissionDecisionReason).toContain("Leave lane L10's question for the owner, and end your turn if it is all that is left.");
    expect(lastReason()).toBe("owner_help");

    holdApproval(store, { id: card }, new Date());
    const held = await gate(live);
    expect(held.permissionDecision).toBe("deny");
    expect(held.permissionDecisionReason).toMatch(new RegExp(`^owner_hold: card ${card} is held for the owner`));
    expect(lastReason()).toBe("owner_hold");
    // Neither call was let through to run.
    expect(store.prepare("SELECT COUNT(*) FROM events WHERE kind = 'lane_answer_relayed'").pluck().get()).toBe(0);
    await end();
  });
});

// D140, live (run automate-2026-12-17-202218; fixtures scrubbed from the owner's studio.db): the owner answered coordinator
// 740's card #233 "Save" in the app at 15:30:20Z; 740 ran its own `lane-answer … L4 … --answer 'Save'` six seconds later,
// it ran with the coordinator's own flags (none), and `lane_answer_relayed` (event 133503) credited the Manager.
describe("D140: a coordinator's lane-answer that carries a decided card's answer is that card's decider's", () => {
  const LIVE = JSON.parse(readFileSync(join(import.meta.dirname, "fixtures", "owner-questions", "2026-12-17-run-202218-relays.json"), "utf8")) as {
    cards: Record<string, { payload: Record<string, unknown> }>;
    lane_notified: Record<string, { payload: { tool_use_id: string; question: string; header: string; options: string[] } }>;
  };
  const D140 = JSON.parse(readFileSync(join(import.meta.dirname, "fixtures", "owner-questions", "2026-12-17-run-202218-d140.json"), "utf8")) as {
    owner_decided_233: { payload: { answers: Record<string, string>; client: "app" } };
    relay_tool_decision_233: { payload: { command: string } };
    relay_recorded_233: { payload: { answered_by: { role: string } } };
  };
  const L4 = LIVE.lane_notified["L4_LP-SAVE-NOTE"]?.payload as { tool_use_id: string; question: string; header: string; options: string[] };

  /** Card #233 as held live ("Save | Discard"), decided by the owner in the app with the live answer; L4's question as notified. */
  function setUp(session: number, l4: string): number {
    const laneRun = store.prepare("SELECT id FROM lane_runs WHERE parent_run_id = ?").pluck().get(RUN) as number;
    store
      .prepare("INSERT INTO events (at, kind, actor, session_id, payload_json) VALUES ('2026-12-17T15:18:52.137Z', ?, 'kernel', ?, ?)")
      .run(LANE_QUESTION_NOTIFIED_EVENT, session, JSON.stringify({ ...L4, lane_run: laneRun, parent_run_id: RUN }));
    const card = Number(
      store
        .prepare("INSERT INTO approvals (requesting_agent, requesting_session, action, payload_json, requested_at) VALUES ('lw-manager', ?, 'Question: LP-SAVE-NOTE', ?, '2026-12-17T15:19:11.123Z')")
        .run(session, JSON.stringify(LIVE.cards["233"]?.payload)).lastInsertRowid,
    );
    decideApproval(store, { id: card, decision: "once", by: "owner", client: D140.owner_decided_233.payload.client, answers: D140.owner_decided_233.payload.answers }, new Date("2026-12-17T15:30:20.148Z"));
    expect(l4).toBe(join(`${co}-lanes`, RUN, "L4"));
    return card;
  }
  /** The live command, on this harness's install and lane. */
  const liveCommand = (l4: string): string => D140.relay_tool_decision_233.payload.command.replace("<install>", lw).replace("<lanes>/automate-2026-12-17-202218/L4", l4);
  const relayed = (): Record<string, unknown>[] => (store.prepare("SELECT payload_json FROM events WHERE kind = 'lane_answer_relayed'").pluck().all() as string[]).map((p) => JSON.parse(p) as Record<string, unknown>);

  it("live it was recorded as the Manager's; with no kernel sender the call runs, and its record now credits the owner and names the card", async () => {
    expect(D140.relay_recorded_233.payload.answered_by.role).toBe("manager");
    const l4 = lane("L4", "awaiting_input");
    const { gate, session, end } = await coordinator();
    const card = setUp(session, l4);
    expect((await gate(liveCommand(l4))).permissionDecision).toBe("allow");
    expect(relayed()).toEqual([expect.objectContaining({ by: "owner", approval_id: card, answered_by: { role: "owner", agent: null, mode: null, session }, lane: "L4", tool_use_id: L4.tool_use_id, label: "Save" })]);
    await end();
  });

  it("with the kernel's sender (as the kernel wires it), the call is denied kernel_relay and Loomwright gets Studio's flags for the owner", async () => {
    const l4 = lane("L4", "awaiting_input");
    const calls: { args: readonly string[]; input: string | undefined }[] = [];
    let pending = true;
    const run: ScriptRun = async (_script, args, opts) => {
      calls.push({ args, input: opts?.input });
      if (args[0] === "lane-status") {
        const questions = pending ? [{ lane: "L4", tool_use_id: L4.tool_use_id, question: L4.question, header: L4.header, asked_at: "2026-12-17T15:18:40Z", options: ["Save", "Discard"] }] : [];
        return { code: 0, stdout: `${JSON.stringify({ schema_version: 1, parent_run_id: RUN, questions })}\n`, stderr: "" };
      }
      if (args[0] === "lane-answer") {
        pending = false;
        return { code: 0, stdout: "lane-answer: L4 LP-SAVE-NOTE — Save\n", stderr: "" };
      }
      return { code: 1, stdout: "", stderr: "unexpected" };
    };
    const now = (): Date => new Date("2026-12-17T15:30:26.413Z");
    const { gate, session, end } = await coordinator({
      relayCardAnswer: async (sessionId, relay) => relaySentNote(relay, await sendRelayedCardAnswer(store, sessionId, relay, { run, installOf: () => lw, envOf: () => ({ PATH: "/usr/bin" }), now })),
    });
    const card = setUp(session, l4);
    const decision = await gate(liveCommand(l4));
    expect(decision.permissionDecision).toBe("deny");
    expect(decision.permissionDecisionReason).toMatch(new RegExp(`^kernel_relay: this lane-answer carries the owner's answer on card #${card}, so Studio sent it to lane L4's question ${L4.tool_use_id} itself, as the owner's choice; your command did not run\\. Loomwright took it \\(`));
    const sent = calls.filter((c) => c.args[0] === "lane-answer");
    expect(sent.map((c) => c.args)).toEqual([["lane-answer", realpathSync(l4), L4.tool_use_id, "--owner-command", "x", "--via", "studio"]]);
    expect(JSON.parse(sent[0]?.input ?? "null")).toEqual({ answers: { "0": "Save" } });
    const answered = (store.prepare("SELECT payload_json FROM events WHERE kind = 'lane_answered'").pluck().all() as string[]).map((p) => JSON.parse(p) as Record<string, unknown>);
    expect(answered).toEqual([expect.objectContaining({ by: "owner", client: "app", approval_id: card, answered_by: { role: "owner", agent: null, mode: null }, lane: "L4", label: "Save", via: "studio", ok: true })]);
    expect(relayed()).toEqual([]);
    const last = JSON.parse(store.prepare("SELECT payload_json FROM events WHERE kind = 'tool_decision' ORDER BY id DESC LIMIT 1").pluck().get() as string);
    expect(last).toMatchObject({ decision: "deny", reason: "kernel_relay" });
    await end();
  });

  it("D330: the session's own choice called the owner's is refused before it runs, and told how to run it", async () => {
    const l4 = lane("L4", "awaiting_input");
    const { gate, session, end } = await coordinator({ relayCardAnswer: async () => "kernel_relay: should not be used" });
    setUp(session, l4);
    const own = liveCommand(l4).replace("--answer 'Save'", "--answer 'Discard'");
    const claimed = await gate(`${own} --answered-by owner`);
    expect(claimed.permissionDecision).toBe("deny");
    expect(claimed.permissionDecisionReason).toMatch(/^not_the_owners_answer: Studio has no record that the owner chose this answer for lane L4/);
    expect(relayed()).toEqual([]);
    expect((await gate(own)).permissionDecision).toBe("allow");
    await end();
  });

  describe("D332: no way of writing the call gets the owner's name past the gate", () => {
    const parts = (l4: string) => ({ L: `bash ${lw}/scripts/automate-lanes.sh`, own: `--owner-command ${OWN} --answer 'Discard'`, q: `${l4} ${L4.tool_use_id}` });
    const reasonOf = async (gate: (c: string) => Promise<{ permissionDecision: string; permissionDecisionReason: string }>, command: string): Promise<string> => {
      const out = await gate(command);
      return out.permissionDecision === "allow" ? "allow" : (out.permissionDecisionReason.split(":")[0] as string);
    };

    it("what the shell would fill in, chain or run from a file was never let through", async () => {
      const { L, own, q } = parts(lane("L4", "awaiting_input"));
      const { gate, end } = await coordinator();
      const call = `${L} lane-answer ${q} ${own}`;
      const meta = [`${call} --answered-by $W`, `${call} --answered-by "$W"`, `${call} --answered-by $(echo owner)`, `${call} --answered-by \`echo owner\``, `W=owner; ${call} --answered-by $W`, `for i in 1; do ${call} --answered-by owner; done`, `f() { ${call} --answered-by owner; }; f`, `( ${call} --answered-by owner )`];
      for (const command of meta) expect(await reasonOf(gate, command), command).toBe("bash_shell_metacharacter");
      const prefix = [`${call} --answered-by {owner,}`, `${call} --answered-by owne[r]`, `${call} --answered-by owne?`, `W=owner ${call} --answered-by owner`, `env ${call} --answered-by owner`, `bash ${co}/own.sh`, `bash own.sh`, `${co}/own.sh`, `bash -c "x"`, `source own.sh`];
      for (const command of prefix) expect(await reasonOf(gate, command), command).toBe("bash_prefix_not_allowed");
      // A phase session's answer: no form of it, whoever it names.
      for (const script of ["automate-lanes.sh", "automate-helpers.sh"]) {
        for (const rest of [`phase-answer ${q} ${own} --answered-by owner`, `"phase-answer" ${q} ${own}`]) expect(await reasonOf(gate, `bash ${lw}/scripts/${script} ${rest}`), rest).toBe("bash_prefix_not_allowed");
      }
      await end();
    });

    it("the words in another order, as another option's value, or in another letter case are read as Loomwright reads them", async () => {
      const l4 = lane("L4", "awaiting_input");
      const { L, own, q } = parts(l4);
      const { gate, end } = await coordinator();
      const claims = [
        `${L} lane-answer --answered-by owner ${q} ${own}`,
        `${L} lane-answer ${l4} --answered-by owner ${L4.tool_use_id} ${own}`,
        `echo '{"answers": {"0": "Discard"}}' | ${L} lane-answer --answered-by owner ${q} --owner-command ${OWN}`,
        `${L} lane-answer ${q} ${own} --answered-by owner --via --deliver-pending`,
        `${L} lane-answer ${q} ${own} --answered-by owner --note-file --answered-by`,
        `${L} lane-answer ${q} ${own} --answered-by Owner`,
        `${L} lane-answer ${q} ${own} --answered-by 'OWNER '`,
        `${L} lane-answer ../loomwright-lanes/${RUN}/L4 ${L4.tool_use_id} ${own} --answered-by owner`,
        `${L} lane-answer ${l4}/. ${L4.tool_use_id} ${own} --answered-by owner`,
        `${L} lane-answer ${l4.replace(/L4$/, "l4")} ${L4.tool_use_id} ${own} --answered-by owner`,
        // A lane of no open run Studio knows.
        `${L} lane-answer ${l4.replace(/L4$/, "L5")} ${L4.tool_use_id} ${own} --answered-by owner`,
      ];
      for (const command of claims) expect(await reasonOf(gate, command), command).toBe("not_the_owners_answer");
      expect(relayed()).toEqual([]);
      // The same orders without the owner's name still run, each recorded as the session's own.
      expect(await reasonOf(gate, `${L} lane-answer --via studio ${q} ${own}`)).toBe("allow");
      expect(await reasonOf(gate, `${L} lane-answer ${q} ${own} --answered-by --deliver-pending`)).toBe("allow");
      expect(relayed().map((r) => [r.lane, r.label])).toEqual([["L4", "Discard"], ["L4", "Discard"]]);
      await end();
    });

    it("a call Studio can't read is refused and told to write it out", async () => {
      const l4 = lane("L4", "awaiting_input");
      const { L, own, q } = parts(l4);
      const { gate, end } = await coordinator();
      for (const command of [`${L} lane-answer`, `${L} lane-answer ${l4} ${own}`, `${L} lane-answer ${q} ${own} --new-option x`, `${L} lane-answer ${q} more ${own}`, `${L} lane-answer ${q} ${own} --answered-by`]) {
        const out = await gate(command);
        expect(out.permissionDecision, command).toBe("deny");
        expect(out.permissionDecisionReason, command).toMatch(/^lane_answer_unread: .*Write it out in full/);
      }
      expect(relayed()).toEqual([]);
      expect(await reasonOf(gate, `${L} lane-answer --deliver-pending ${l4} --owner-command ${OWN}`)).toBe("allow");
      await end();
    });

    it("an answer held for the owner is held in any order too", async () => {
      const l4 = lane("L4", "awaiting_input");
      const { L, own, q } = parts(l4);
      const { gate, end } = await coordinator();
      const laneRun = store.prepare("SELECT id FROM lane_runs WHERE parent_run_id = ?").pluck().get(RUN) as number;
      const question = { question: L4.question, header: L4.header, multiSelect: false, options: [{ label: "Save", description: "" }, { label: "Discard", description: "" }] };
      const { id } = requestApproval(store, { agent: "kernel", sessionId: null, action: "Lane L4 asks", payload: { ...questionPayload([question]), source: LANE_QUESTION_CARD_SOURCE, lane_run: laneRun, parent_run_id: RUN, lane: "L4", tool_use_id: L4.tool_use_id }, source: "tool" }, new Date());
      holdApproval(store, { id }, new Date());
      for (const command of [`${L} lane-answer ${q} ${own}`, `${L} lane-answer --via studio ${q} ${own}`, `${L} lane-answer ../loomwright-lanes/${RUN}/L4 ${L4.tool_use_id} ${own}`]) {
        expect(await reasonOf(gate, command), command).toBe("owner_hold");
      }
      await end();
    });

    it("the files Loomwright keeps an answer in are Loomwright's to write", async () => {
      const l4 = lane("L4", "awaiting_input");
      const { write, gate, end } = await coordinator();
      const automate = join(co, ".supervisor", "automate");
      for (const path of [join(l4, ".supervisor/inbox/answers", `${L4.tool_use_id}.json`), join(l4, ".Supervisor/Inbox/Answers/x.json"), join(automate, "r.phase/drain/inbox/answers/x.json"), join(automate, `${RUN}.L4.answer-pending.json`)]) {
        expect(await write(path), path).toMatch(/^loomwright_run_state/);
      }
      // A command that puts a file there is refused as well, by the file's name, the folder's or the one above it.
      for (const to of [`.supervisor/inbox/answers/${L4.tool_use_id}.json`, ".supervisor/inbox/answers", ".Supervisor/logs/../Inbox/answers/", ".supervisor/inbox"]) {
        for (const program of ["cp", "mv"]) expect(await reasonOf(gate, `${program} ${join(co, "made.json")} ${l4}/${to}`), `${program} ${to}`).toMatch(/^loomwright_run_state/);
      }
      expect(await reasonOf(gate, `cat ${l4}/.supervisor/inbox/answers/${L4.tool_use_id}.json`)).not.toMatch(/^loomwright_run_state/);
      // `--answers-file`'s own file, and a project folder of the same name, stay the session's.
      expect(await write(join(co, ".supervisor/answers/L4.json"))).toBe("tool_allowed");
      expect(await write(join(co, "src/inbox/answers/x.json"))).toBe("tool_allowed");
      await end();
    });
  });

  it("a lane-answer with a label no decided card gave is the session's own choice: it runs and is credited to its agent", async () => {
    const l4 = lane("L4", "awaiting_input");
    const { gate, session, end } = await coordinator({ relayCardAnswer: async () => "kernel_relay: should not be used" });
    setUp(session, l4);
    expect((await gate(liveCommand(l4).replace("--answer 'Save'", "--answer 'Discard'"))).permissionDecision).toBe("allow");
    expect(relayed()).toEqual([expect.not.objectContaining({ approval_id: expect.anything() })]);
    expect(relayed()[0]?.by).not.toBe("owner");
    await end();
  });
});
