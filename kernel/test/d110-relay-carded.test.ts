// D110: a kernel run step whose end only relays lane questions that Studio cards wakes no coordinator.
//
// Live case, run automate-2026-12-09-005520, 2026-12-16 08:56:07Z (the owner's studio.db, read only): 667's lane-wait
// (…31c750) exited 0 with `lane-wait: question L20 toolu_013unn… asked …` and the `lane-wait: relay — …` hint (event
// 127863). The step check queued a coordinator wake (127865, `by: run_step`) and settled `woke` (127866); in the same tick
// the lane-question pass carded the same question (#208, 127870/127872). The Manager answered #208; coordinator 670
// only restated the run's status. No process runs: the step's exit file and output are written as the wrapper writes them,
// and the lane inbox is a stubbed `lane-status --inbox --json`.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { agentSettingsPath } from "../src/agents/index.js";
import { AUTOMATE_RUN_KEY } from "../src/automate/launch.js";
import { openLaneRuns } from "../src/loomwright/lane-watch.js";
import type { LaneRunRow } from "../src/loomwright/lane-watch.js";
import type { ScriptRun } from "../src/loomwright/lanes.js";
import { enqueueEvent } from "../src/loop/index.js";
import { relayQuestionsOf } from "../src/sessions/relay-carded.js";
import { checkRunSteps } from "../src/sessions/run-steps.js";
import type { RunStepOutcome, RunStepProcs } from "../src/sessions/run-steps.js";
import { resolvedPath } from "../src/protected-paths.js";
import { Store } from "../src/store/index.js";
import { makeCheckout } from "./fixtures/loomwright-run-files/harness.js";

const RUN = "automate-2026-12-09-005520";
const AT = new Date("2026-12-16T08:56:07.291Z");
const ID = "toolu_013unnWHVxmYcZF3HLYumoP2";
const QUESTION = `lane-wait: question L20 ${ID} asked 2026-12-16T08:55:49Z — The plan for Selvedge read-only mode and the ready check passed review on its third and last attempt. Two MEDIUM notes are left open: two of the planned …`;
const RELAY = `lane-wait: relay — show each question to the owner verbatim (lane-status .supervisor/automate/${RUN}.md --inbox), deliver only the owner's answer with lane-answer, then re-arm lane-wait`;
const LANE_WAIT = `bash /lw/18.23.0/scripts/automate-lanes.sh lane-wait .supervisor/automate/${RUN}.md`;
const ASKED = { lane: "L20", tool_use_id: ID, header: "LP-SAVE-NOTE", question: "The plan passed review on its third and last attempt. Save it for Supervisor?", options: ["Save the plan", "Drop the plan"], asked_at: "2026-12-16T08:55:49Z" };

let tmp: string;
let store: Store;
let checkout: string;
let run: LaneRunRow;
let inboxCalls = 0;

beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), "studio-d110-"));
  const dataDir = join(tmp, "data");
  store = new Store({ dataDir });
  checkout = makeCheckout(tmp, "loomwright");
  const file = agentSettingsPath(dataDir, "lw-manager");
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify({ model: "claude-sonnet-5-5", permission_mode: "default", tool_policy: { allowedTools: ["Read"], allowedBashPrefixes: [] }, workspaces: [checkout] }));
  store.prepare("INSERT INTO agents (id, display_name, avatar_shape, avatar_hue, status, created_by, charter_json) VALUES ('lw-manager', 'Manager', 'crab', 'crew-teal', 'active', 'owner', '{}')").run();
  const dir = join(checkout, ".supervisor", "automate");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, `${RUN}.md`), `# Automate Run: ${RUN} — all open backlog items (parallel 3)\n## Status: running\n## Run Config\n- mode: safe | limit: 43\n- parallel: 3\n## Current\n- item: null | status: null | pr: null | branch: null\n- pause_reason: null\n`);
  // Session 667, the run's linked coordinator, as the kernel launched it; it had ended when its step's end was read.
  const launch = { kind: "resume", run_id: RUN, repo: "vikashruhilgit/loomwright", checkout };
  const q = enqueueEvent(store, { kind: "message", payload: { agent: "lw-manager", [AUTOMATE_RUN_KEY]: launch } }, new Date(AT.getTime() - 3_600_000)).id;
  store.prepare("UPDATE event_queue SET status = 'done' WHERE id = ?").run(q);
  store.prepare("INSERT INTO sessions (id, agent, status, cwd, started_at, ended_at) VALUES (667, 'lw-manager', 'completed', ?, ?, ?)").run(checkout, "2026-12-16T07:34:00.000Z", "2026-12-16T07:36:00.000Z");
  store.prepare("INSERT INTO work_steps (key, status, result_json) VALUES (?, 'done', ?)").run(`event:${q}:automate-run`, JSON.stringify({ session_id: 667 }));
  store.prepare("INSERT INTO lane_runs (checkout, parent_run_id, coordinator_session, agent, owner_command, linked_at) VALUES (?, ?, 667, 'lw-manager', 'x', ?)").run(checkout, RUN, "2026-12-16T07:00:00.000Z");
  run = openLaneRuns(store)[0] as LaneRunRow;
  inboxCalls = 0;
});

afterEach(() => {
  if (store.isOpen) store.close();
  rmSync(tmp, { recursive: true, force: true });
});

/** 667's lane-wait step, exited 0 with `lines` as its output. */
function stepOf(lines: readonly string[]): string {
  const step = "20261216T073505502Z-31c750";
  const dir = join(tmp, "data", "run-steps", `step-${step}`);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "output.log"), `${lines.join("\n")}\n`);
  writeFileSync(join(dir, "exit"), "0\n");
  const marker = { step, session: 667, run_id: RUN, checkout: resolvedPath(checkout), command: LANE_WAIT, cwd: checkout, pid: 27268, pgid: 27268, leader_started_at: null, output: join(dir, "output.log"), exit: join(dir, "exit"), started_at: "2026-12-16T07:35:05.502Z" };
  store.prepare("INSERT INTO events (at, kind, actor, session_id, payload_json) VALUES (?, 'run_step_started', 'kernel', 667, ?)").run(marker.started_at, JSON.stringify(marker));
  return join(dir, "output.log");
}

/** The lane inbox as `lane-status --inbox --json` prints it (`questions: null` when unreadable). */
const inbox =
  (questions: readonly Record<string, unknown>[] | null): ScriptRun =>
  async (_script, args) => {
    if (args.includes("--inbox")) inboxCalls += 1;
    return { code: 0, stdout: `${JSON.stringify({ questions })}\n`, stderr: "" };
  };
const procs: RunStepProcs = { spawnDetached: () => 0, readLeader: async () => ({ status: "absent" }), isGroupAlive: () => false, killGroup: async () => true };
const getSession = (id: number) => store.prepare<[number], { status: string }>("SELECT status FROM sessions WHERE id = ?").get(id);
const check = (scripts: ScriptRun, installed = true): Promise<RunStepOutcome[]> =>
  checkRunSteps(store, { now: () => AT, getSession, killSwitchEngaged: () => false, procs, run: scripts, ...(installed ? { installOf: () => "/lw/18.23.0" } : {}) });
const wakes = (): number => store.prepare<[], number>("SELECT COUNT(*) FROM events WHERE kind = 'coordinator_wake' AND json_extract(payload_json, '$.by') = 'run_step'").pluck().get() ?? 0;
const queued = (): number => store.prepare<[], number>("SELECT COUNT(*) FROM event_queue WHERE status = 'pending' AND source_ref LIKE 'lw-coordinator-wake:%'").pluck().get() ?? 0;
const settledOf = (): Record<string, unknown> | undefined => {
  const p = store.prepare<[], string>("SELECT payload_json FROM events WHERE kind = 'run_step_settled' ORDER BY id DESC LIMIT 1").pluck().get();
  return p === undefined ? undefined : (JSON.parse(p) as Record<string, unknown>);
};
/** The lane-question pass's record of the question's card, as `notifyLaneQuestions` writes it. */
function notified(approvalId: number | undefined): void {
  store.prepare("INSERT INTO events (at, kind, actor, session_id, payload_json) VALUES (?, 'lane_question_notified', 'kernel', 667, ?)").run(AT.toISOString(), JSON.stringify({ lane_run: run.id, parent_run_id: RUN, ...ASKED, notification_id: 434, ...(approvalId === undefined ? {} : { approval_id: approvalId }) }));
}

describe("a lane-wait end that only relays lane questions Studio cards", () => {
  it("live order (step check before the lane-question pass): the inbox's question is cardable, so the step settles carded with no wake", async () => {
    stepOf([QUESTION, RELAY]);
    const out = await check(inbox([ASKED]));
    expect(out).toEqual([{ step: "20261216T073505502Z-31c750", ended: "exited", settled: "carded", why: `lane_questions_carded: L20 ${ID}` }]);
    expect(wakes()).toBe(0);
    expect(queued()).toBe(0);
    expect(settledOf()).toEqual({ step: "20261216T073505502Z-31c750", settled: "carded", run_id: RUN, questions: [{ lane: "L20", tool_use_id: ID }] });
    expect(inboxCalls).toBe(1);
  });

  it("a question already carded (#208) needs no inbox read", async () => {
    stepOf([QUESTION, RELAY]);
    notified(208);
    const out = await check(inbox(null));
    expect(out.map((o) => o.settled)).toEqual(["carded"]);
    expect(wakes()).toBe(0);
    expect(inboxCalls).toBe(0);
  });
});

describe("controls: the step's end still wakes the coordinator", () => {
  it("a question Studio cannot card (one option): woke, as live", async () => {
    stepOf([QUESTION, RELAY]);
    const out = await check(inbox([{ ...ASKED, options: ["Save the plan"] }]));
    expect(out.map((o) => o.settled)).toEqual(["woke"]);
    expect(wakes()).toBe(1);
    expect(queued()).toBe(1);
  });

  it("a question notified without a card, and not cardable now: woke", async () => {
    stepOf([QUESTION, RELAY]);
    notified(undefined);
    const out = await check(inbox([{ ...ASKED, options: [] }]));
    expect(out.map((o) => o.settled)).toEqual(["woke"]);
  });

  it("one of two questions not cardable: woke", async () => {
    const second = { ...ASKED, lane: "L19", tool_use_id: "toolu_01Other", options: ["Only one"] };
    stepOf([QUESTION, `lane-wait: question L19 toolu_01Other asked 2026-12-16T08:55:50Z — another`, RELAY]);
    const out = await check(inbox([ASKED, second]));
    expect(out.map((o) => o.settled)).toEqual(["woke"]);
  });

  it.each([
    ["the inbox no longer lists the question", inbox([]), true],
    ["the inbox is unreadable", inbox(null), true],
    ["no install to read the inbox with", inbox([ASKED]), false],
  ] as const)("%s: woke", async (_what, scripts, installed) => {
    stepOf([QUESTION, RELAY]);
    expect((await check(scripts, installed)).map((o) => o.settled)).toEqual(["woke"]);
    expect(wakes()).toBe(1);
  });

  it("a relay beside an event the coordinator acts on (a state line and its act hint): woke", async () => {
    stepOf([QUESTION, "lane-wait: state L19 failed — pr -", "lane-wait: act — handle each state line …, then re-arm lane-wait", RELAY]);
    const out = await check(inbox([ASKED]));
    expect(out.map((o) => o.settled)).toEqual(["woke"]);
    expect(inboxCalls).toBe(0);
  });

  it("a scope hold's question: woke (D63's re-gate is the coordinator's)", async () => {
    stepOf([`lane-wait: question L20 scope_hold asked 2026-12-16T08:55:49Z — scope`, RELAY]);
    const out = await check(inbox([{ ...ASKED, tool_use_id: "scope_hold" }]));
    expect(out.map((o) => o.settled)).toEqual(["woke"]);
  });
});

describe("relayQuestionsOf reads lane-wait's documented lines only", () => {
  it("a relay alone gives its questions; any other line, no relay hint, or no question gives none", () => {
    expect(relayQuestionsOf(stepOf([QUESTION, RELAY]))).toEqual([{ lane: "L20", tool_use_id: ID }]);
    expect(relayQuestionsOf(stepOf([QUESTION]))).toBeUndefined();
    expect(relayQuestionsOf(stepOf([RELAY]))).toBeUndefined();
    expect(relayQuestionsOf(stepOf([QUESTION, "lane-wait: deliver L19 toolu_01X — held", RELAY]))).toBeUndefined();
    expect(relayQuestionsOf(stepOf([QUESTION, "lane-wait: idle — no lane is running; nothing changes until the owner acts"]))).toBeUndefined();
    expect(relayQuestionsOf(stepOf(["warning: something else", QUESTION, RELAY]))).toBeUndefined();
    expect(relayQuestionsOf(join(tmp, "missing.log"))).toBeUndefined();
  });
});
