// A lane held `scope_hold` (Loomwright's scope re-gate, 18.11.4) is listed by `lane-status --inbox` with the id
// `scope_hold`, but it is no relayed question: `lane-answer` refuses it ("no recorded question scope_hold", seen live
// 2026-12-08 on L1 of automate-2026-12-08-223227). The owner's answer runs `lane-scope-decide` instead, with the
// decision the label names under the question's own gate. Never a real Loomwright: the script runner is a fake that
// records every call.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { LANE_QUESTION_NOTIFIED_EVENT, answerLane, laneAnswerInputOf, laneQuestionNotice, notifyLaneQuestions, scopeOutcome, workspaceLanes } from "../src/loomwright/lane-view.js";
import { resolvedPath } from "../src/protected-paths.js";
import { lanesRootOf } from "../src/loomwright/lanes.js";
import type { ScriptResult, ScriptRun } from "../src/loomwright/lanes.js";
import { toolEnv } from "./fixtures/loomwright-run-files/harness.js";
import type { ToolEnv } from "./fixtures/loomwright-run-files/harness.js";

const RUN = "automate-2026-12-08-223227";
const COORD = 339;
const OWNER_CMD = "/loomwright:automate --backlog b --parallel 3";
const AUT_OVERLAP_OPTIONS = ["Serialize", "Continue in parallel", "Defer to next wave", "Revise"];

let env: ToolEnv;
let inbox: unknown[];
let lanes: unknown[];
let calls: (readonly string[])[];
let decide: ScriptResult;

const held = (lane = "L1", over: Record<string, unknown> = {}) => ({
  lane,
  tool_use_id: "scope_hold",
  question: `${lane} is held before its Supervisor phase (scope_hold): run lane-scope-check ${lane} — clear ⇒ lane-scope-decide ${lane} continue; otherwise ask the owner`,
  asked_at: "2026-12-08T22:51:02Z",
  header: "AUT-OVERLAP",
  options: AUT_OVERLAP_OPTIONS,
  ...over,
});

const run: ScriptRun = async (_script, args) => {
  calls.push(args);
  if (args[0] === "lane-status") {
    const body = args.includes("--inbox") ? { schema_version: 1, parent_run_id: RUN, questions: inbox } : { lanes };
    return { code: 0, stdout: `${JSON.stringify(body)}\n`, stderr: "" };
  }
  if (args[0] === "lane-scope-check") return { code: 0, stdout: "overlap — kernel/src/x.ts shared with L2 (saved brief)\n", stderr: "" };
  if (args[0] === "lane-scope-decide") return decide;
  return { code: 1, stdout: "", stderr: "automate-lanes: lane-answer: refused — no recorded question scope_hold" };
};

const deps = () => ({
  run,
  installOf: (id: number) => (id === COORD ? "/lw-install" : undefined),
  envOf: () => ({ PATH: "/usr/bin" }),
  now: () => new Date("2026-12-08T23:30:00.000Z"),
});
const answer = (label: string, extra: Record<string, unknown> = {}) =>
  answerLane(env.store, env.checkout, { parent_run_id: RUN, lane: "L1", tool_use_id: "scope_hold", label, ...extra }, deps());
const lane1 = (): string => `${lanesRootOf(resolvedPath(env.checkout), RUN)}/L1`;
const decideCalls = () => calls.filter((c) => c[0] === "lane-scope-decide");

beforeEach(() => {
  env = toolEnv("studio-scope-hold-");
  env.store.prepare("INSERT INTO agents (id, display_name, avatar_shape, avatar_hue, status, created_by, charter_json) VALUES ('mason', 'Mason', 'crab', 'crew-teal', 'active', 'owner', '{}')").run();
  env.store.prepare("INSERT INTO sessions (id, agent, status, cwd) VALUES (?, 'mason', 'completed', ?)").run(COORD, env.checkout);
  env.store
    .prepare("INSERT INTO lane_runs (checkout, parent_run_id, coordinator_session, agent, owner_command, linked_at) VALUES (?, ?, ?, 'mason', ?, ?)")
    .run(resolvedPath(env.checkout), RUN, COORD, OWNER_CMD, "2026-12-08T22:32:27Z");
  inbox = [held()];
  lanes = [
    { lane: "L1", path: lane1(), state: "parked", reason: "scope_hold" },
    { lane: "L2", path: `${lanesRootOf(env.checkout, RUN)}/L2`, state: "running" },
    { lane: "L3", path: `${lanesRootOf(env.checkout, RUN)}/L3`, state: "abandoned" },
  ];
  calls = [];
  decide = { code: 0, stdout: "lane-scope-decide: released L1 (continue)\nlane-scope-decide: relaunch — lane-launch: launched L1 (pid 4242)\n", stderr: "" };
});
afterEach(() => env.close());

describe("a scope_hold answer runs lane-scope-decide, never lane-answer", () => {
  it.each([
    ["Continue in parallel", {}, ["continue", "--gate", "AUT-OVERLAP", "--owner-command", OWNER_CMD]],
    ["Serialize", { after: "L2" }, ["serialize", "--gate", "AUT-OVERLAP", "--after", "L2", "--owner-command", OWNER_CMD]],
    ["Defer to next wave", {}, ["defer", "--gate", "AUT-OVERLAP"]],
    ["Revise", {}, ["revise", "--gate", "AUT-OVERLAP", "--owner-command", OWNER_CMD]],
  ] as const)("%s", async (label, extra, tail) => {
    await answer(label, extra);
    expect(calls.some((c) => c[0] === "lane-answer")).toBe(false);
    expect(decideCalls()).toEqual([["lane-scope-decide", lane1(), ...tail]]);
  });

  it("takes the gate from the question: LP-SCOPE's Stop is drop, with no owner command", async () => {
    inbox = [held("L1", { header: "LP-SCOPE", options: ["Extend Touches", "Revise plan", "Stop"] })];
    await answer("Stop");
    expect(decideCalls()).toEqual([["lane-scope-decide", lane1(), "drop", "--gate", "LP-SCOPE"]]);
  });

  it("re-runs a decided Serialize after the lane it waits for, whatever lane the body names", async () => {
    inbox = [held("L1", { header: "scope_wait", options: [], question: "L1 waits for L2 (Serialize): re-run lane-scope-decide L1 serialize --after L2 --gate AUT-OVERLAP --owner-command <cmd> once L2 reads ready_for_release" })];
    await answer("Serialize", { after: "L5" });
    expect(decideCalls()).toEqual([["lane-scope-decide", lane1(), "serialize", "--gate", "AUT-OVERLAP", "--after", "L2", "--owner-command", OWNER_CMD]]);
  });

  it("refuses before running anything: a label not offered, Serialize with no lane or after itself, an unknown gate", async () => {
    expect(await answer("Stop")).toMatchObject({ ok: false, error: "invalid_label" });
    expect(await answer("Serialize")).toMatchObject({ ok: false, error: "invalid_input" });
    expect(await answer("Serialize", { after: "L1" })).toMatchObject({ ok: false, error: "invalid_input" });
    inbox = [held("L1", { header: "SOMETHING-NEW" })];
    expect(await answer("Revise")).toMatchObject({ ok: false, error: "scope_gate_unknown" });
    expect(decideCalls()).toEqual([]);
  });

  it("records the answer as lane_answered, via lane-scope-decide", async () => {
    await answer("Defer to next wave");
    const ev = env.store.prepare<[string], string>("SELECT payload_json FROM events WHERE kind = ?").pluck().all("lane_answered");
    expect(ev.map((p) => JSON.parse(p))).toEqual([
      expect.objectContaining({ by: "owner", lane: "L1", tool_use_id: "scope_hold", label: "Defer to next wave", via: "lane-scope-decide", decision: "defer", gate: "AUT-OVERLAP", after: null, code: 0 }),
    ]);
  });

  it("still answers a relayed question with lane-answer", async () => {
    inbox = [{ lane: "L1", tool_use_id: "toolu_1", question: "Save?", asked_at: null, header: "LP-SAVE-NOTE", options: ["Save and exit"] }];
    await answerLane(env.store, env.checkout, { parent_run_id: RUN, lane: "L1", tool_use_id: "toolu_1", label: "Save and exit" }, deps());
    expect(calls.filter((c) => c[0] === "lane-answer")).toHaveLength(1);
    expect(decideCalls()).toEqual([]);
  });

  it("S2: refuses a note on a held lane's decision (lane-scope-decide takes none), and runs nothing", async () => {
    expect(await answer("Defer to next wave", { note: "after L2" })).toMatchObject({ ok: false, error: "invalid_input", message: expect.stringContaining("no note") });
    expect(decideCalls()).toEqual([]);
  });

  it("reads an optional after lane in the body", () => {
    expect(laneAnswerInputOf({ parent_run_id: RUN, lane: "L1", tool_use_id: "scope_hold", label: "Serialize", after: "L2" })).toEqual({ parent_run_id: RUN, lane: "L1", tool_use_id: "scope_hold", label: "Serialize", after: "L2" });
    expect(laneAnswerInputOf({ parent_run_id: RUN, lane: "L1", tool_use_id: "scope_hold", label: "Serialize", after: "../x" })).toHaveProperty("error");
  });
});

describe("lane-scope-decide's outcome reaches the owner in plain words", () => {
  it("released and relaunched", async () => {
    expect(await answer("Continue in parallel")).toMatchObject({ ok: true, status: "released", line: "L1 is released and relaunched." });
  });

  it("released, but the relaunch held", () => {
    const r = scopeOutcome("L1", "continue", undefined, 0, ["lane-scope-decide: released L1 (continue)", "lane-scope-decide: relaunch — lane-launch: HELD — machine load"]);
    expect(r).toMatchObject({ ok: true, status: "relaunch_not_started", line: "L1 is released, but Loomwright did not relaunch it yet: lane-launch: HELD — machine load" });
  });

  it("held: waits for the other lane", () => {
    const r = scopeOutcome("L1", "serialize", "L2", 0, ["lane-scope-decide: held — L1 waits for L2 (running); re-run this command once lane-wait reports L2 ready_for_release"]);
    expect(r).toMatchObject({ ok: true, status: "held", line: "L1 waits for L2. When L2 is ready for release, choose Serialize again to bring its work into L1." });
  });

  it("integrate: keeps Loomwright's merge line for the owner", () => {
    const lines = ["lane-scope-decide: integrate — L1 stays held; L2's PR #12 head is fetched: in /x/L1 run the next line …", 'git merge --no-ff 0123456789abcdef0123456789abcdef01234567 -m "Merge lane L2"'];
    const r = scopeOutcome("L1", "serialize", "L2", 0, lines);
    expect(r).toMatchObject({ ok: true, status: "integrate", lines });
    expect(r.ok && r.line).toMatch(/^L1 stays held\. L2's pull request is fetched into L1; merge it there/);
  });

  it("BLOCKED (exit 3) and refused (exit 1) are refusals in words, never a raw error", () => {
    expect(scopeOutcome("L1", "continue", undefined, 3, ["lane-scope-decide: BLOCKED — L1 — no owner-invoked command — need the owner"])).toMatchObject({ ok: false, error: "lane_scope_blocked" });
    expect(scopeOutcome("L1", "serialize", "L2", 1, ["lane-scope-decide: refused — L1 — L2 ended escalated, so it will never read ready_for_release — nothing written; ask AUT-OVERLAP again"])).toEqual({
      ok: false,
      error: "lane_scope_refused",
      message: "Loomwright didn't change L1: L2 ended escalated, so it will never read ready_for_release — nothing written; ask AUT-OVERLAP again",
      lines: ["lane-scope-decide: refused — L1 — L2 ended escalated, so it will never read ready_for_release — nothing written; ask AUT-OVERLAP again"],
    });
  });

  it("deferred and dropped", () => {
    expect(scopeOutcome("L1", "defer", undefined, 0, ["lane-scope-decide: deferred L1 — item.md leaves wave 1 unchecked; the lane is removed (salvage s)"])).toMatchObject({ ok: true, status: "deferred" });
    expect(scopeOutcome("L1", "drop", undefined, 0, ["lane-scope-decide: dropped L1 — item.md is checked off # skipped", "remaining: 2"])).toMatchObject({ ok: true, status: "dropped" });
  });
});

describe("the lanes view shows a held lane's gate, re-check and the lanes it may wait for", () => {
  it("an undecided hold: re-checked read-only", async () => {
    const [view] = await workspaceLanes(env.store, env.checkout, deps());
    expect(view?.questions[0]?.scope).toEqual({ gate: "AUT-OVERLAP", waits_for: null, after: ["L2"], check: ["overlap — kernel/src/x.ts shared with L2 (saved brief)"] });
    expect(calls.filter((c) => c[0] === "lane-scope-check")).toEqual([["lane-scope-check", lane1()]]);
  });

  it("a decided Serialize: names the lane it waits for, no re-check", async () => {
    inbox = [held("L1", { header: "scope_wait", options: [], question: "L1 waits for L2 (Serialize): re-run …" })];
    const [view] = await workspaceLanes(env.store, env.checkout, deps());
    expect(view?.questions[0]?.scope).toMatchObject({ gate: "AUT-OVERLAP", waits_for: "L2", check: null });
    expect(calls.some((c) => c[0] === "lane-scope-check")).toBe(false);
  });
});

describe("a scope hold notifies the owner once per hold", () => {
  const ndeps = () => ({ run, installOf: deps().installOf, now: deps().now });

  it("in words for the owner, not Loomwright's coordinator instructions", () => {
    expect(laneQuestionNotice({ parent_run_id: RUN }, held() as never)).toEqual({
      title: "Lane L1 is held: it may share files with another lane",
      body: `L1 of run ${RUN} saved its plan and is held before it writes code, because its files may overlap another lane of this wave. Choose Serialize, Continue in parallel, Defer to next wave, Revise on the Loomwright page, Queue tab. The lane waits until you do.`,
    });
  });

  it("again when the lane is held again, never for a decided Serialize", async () => {
    expect(await notifyLaneQuestions(env.store, ndeps())).toBe(1);
    expect(await notifyLaneQuestions(env.store, ndeps())).toBe(0);
    inbox = [held("L1", { header: "scope_wait", options: [], question: "L1 waits for L2 (Serialize): re-run …" })];
    expect(await notifyLaneQuestions(env.store, ndeps())).toBe(0);
    inbox = [held("L1", { asked_at: "2026-12-08T23:40:00Z" })];
    expect(await notifyLaneQuestions(env.store, ndeps())).toBe(1);
    const keys = env.store.prepare<[string], string>("SELECT json_extract(payload_json, '$.tool_use_id') FROM events WHERE kind = ? ORDER BY id").pluck().all(LANE_QUESTION_NOTIFIED_EVENT);
    expect(keys).toEqual(["scope_hold@2026-12-08T22:51:02Z", "scope_hold@2026-12-08T23:40:00Z"]);
  });
});
