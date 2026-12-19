// A lane held `scope_hold` (Loomwright's scope re-gate) is listed by `lane-status --inbox` with the id `scope_hold`.
// From Loomwright 18.15.0 (vikashruhilgit/loomwright#1150) that entry is the owner's question itself, rebuilt from a
// fresh scope check on every read (`LP-SCOPE`, `AUT-OVERLAP`, …), and it is answered by the same verb as every inbox
// entry: `lane-answer <lane_dir> scope_hold --owner-command '<cmd>' --via studio`, stdin `{"answers":{"0":<label>}}`,
// which runs the matching `lane-scope-decide` itself. The kernel never runs `lane-scope-decide` (invariant 1). An older
// install is shown read-only. Seen live 2026-12-10 13:23Z, lane L6 of run automate-2026-12-09-005520: an LP-SCOPE hold
// sat 15 minutes with no way to decide it. Never a real Loomwright: the script runner is a fake that records every call,
// and each install is a folder holding only its `.claude-plugin/plugin.json`.
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { decideApproval, getApproval } from "../src/approvals/store.js";
import { cardDeliveryNote, deliverCardAnswer, laneCardsOf, settleLaneCards } from "../src/loomwright/lane-card.js";
import {
  LANE_QUESTION_NOTIFIED_EVENT,
  answerLane,
  answersScopeQuestion,
  asksOwner,
  laneAnswerInputOf,
  laneQuestionNotice,
  notifyLaneQuestions,
  scopeDecisionOf,
  scopeOutcome,
  versionAtLeast,
  workspaceLanes,
} from "../src/loomwright/lane-view.js";
import { resolvedPath } from "../src/protected-paths.js";
import { lanesRootOf } from "../src/loomwright/lanes.js";
import type { ScriptResult, ScriptRun } from "../src/loomwright/lanes.js";
import { ownerQuestionsOf } from "../src/sessions/owner-question.js";
import { laneQuestionKind } from "../src/automate/question-routing.js";
import { toolEnv } from "./fixtures/loomwright-run-files/harness.js";
import type { ToolEnv } from "./fixtures/loomwright-run-files/harness.js";

const RUN = "automate-2026-12-09-005520";
const COORD = 339;
const OWNER_CMD = "/loomwright:automate --backlog b --parallel 3";
const LP_SCOPE_OPTIONS = ["Extend Touches", "Revise plan", "Stop"];
const LP_SCOPE_TEXT = "L6 (28m-lane-scope.md) plans files outside its Touches: app/src/x.tsx app/src/y.tsx. Extend its Touches to cover them, revise the plan to stay inside them, or stop this item?";
const AUT_OVERLAP_OPTIONS = ["Serialize", "Continue in parallel", "Defer to next wave", "Revise"];

let env: ToolEnv;
let installs: string;
let newInstall: string;
let oldInstall: string;
let install: string;
let inbox: unknown[];
let calls: { args: readonly string[]; input: string | undefined }[];
let answerResult: ScriptResult;

/** L6's hold as Loomwright 18.15.0's `lane-status --inbox --json` lists it. */
const held = (over: Record<string, unknown> = {}) => ({ lane: "L6", tool_use_id: "scope_hold", question: LP_SCOPE_TEXT, asked_at: "2026-12-10T13:23:05Z", header: "LP-SCOPE", options: LP_SCOPE_OPTIONS, ...over });

const run: ScriptRun = async (_script, args, opts) => {
  calls.push({ args, input: opts?.input });
  if (args[0] === "lane-status") {
    const body = args.includes("--inbox") ? { schema_version: 1, parent_run_id: RUN, questions: inbox } : { lanes: [{ lane: "L6", path: lane6(), state: "parked", reason: "scope_hold" }, { lane: "L9", path: laneDir("L9"), state: "parked", reason: "scope_hold" }] };
    return { code: 0, stdout: `${JSON.stringify(body)}\n`, stderr: "" };
  }
  if (args[0] === "lane-scope-check") return { code: 0, stdout: "clear\nwidening — app/src/x.tsx\n", stderr: "" };
  if (args[0] === "lane-answer") {
    if (answerResult.code === 0) inbox = inbox.filter((q) => (q as { tool_use_id: string }).tool_use_id !== args[2]);
    return answerResult;
  }
  return { code: 1, stdout: "", stderr: "unexpected" };
};

const deps = () => ({
  run,
  installOf: (id: number) => (id === COORD ? install : undefined),
  envOf: () => ({ PATH: "/usr/bin" }),
  now: () => new Date("2026-12-10T13:30:00.000Z"),
});
const answer = (label: string, extra: Record<string, unknown> = {}) => answerLane(env.store, env.checkout, { parent_run_id: RUN, lane: "L6", tool_use_id: "scope_hold", label, ...extra }, deps());
const laneDir = (lane: string): string => `${lanesRootOf(resolvedPath(env.checkout), RUN)}/${lane}`;
const lane6 = (): string => laneDir("L6");
const called = (verb: string) => calls.filter((c) => c.args[0] === verb);

function fakeInstall(version: string): string {
  const dir = join(installs, version);
  mkdirSync(join(dir, ".claude-plugin"), { recursive: true });
  writeFileSync(join(dir, ".claude-plugin", "plugin.json"), JSON.stringify({ name: "loomwright", version }));
  return dir;
}

beforeEach(() => {
  env = toolEnv("studio-scope-hold-");
  installs = mkdtempSync(join(tmpdir(), "studio-scope-hold-installs-"));
  newInstall = fakeInstall("18.15.0");
  oldInstall = fakeInstall("18.14.1");
  install = newInstall;
  env.store.prepare("INSERT INTO agents (id, display_name, avatar_shape, avatar_hue, status, created_by, charter_json) VALUES ('mason', 'Mason', 'crab', 'crew-teal', 'active', 'owner', '{}')").run();
  env.store.prepare("INSERT INTO sessions (id, agent, status, cwd) VALUES (?, 'mason', 'completed', ?)").run(COORD, env.checkout);
  env.store
    .prepare("INSERT INTO lane_runs (checkout, parent_run_id, coordinator_session, agent, owner_command, linked_at) VALUES (?, ?, ?, 'mason', ?, ?)")
    .run(resolvedPath(env.checkout), RUN, COORD, OWNER_CMD, "2026-12-09T00:55:20Z");
  inbox = [held()];
  calls = [];
  answerResult = {
    code: 0,
    stdout: "lane-answer: L6 LP-SCOPE — Extend Touches ⇒ lane-scope-decide continue\nlane-scope-decide: released L6 (continue)\nlane-scope-decide: relaunch — lane-launch: launched L6 (pid 4242)\n",
    stderr: "",
  };
});
afterEach(() => {
  env.close();
  rmSync(installs, { recursive: true, force: true });
});

describe("the version gate", () => {
  it("is 18.15.0 or later, by the install's own plugin.json", () => {
    expect(versionAtLeast("18.15.0", "18.15.0")).toBe(true);
    expect(versionAtLeast("18.16.1", "18.15.0")).toBe(true);
    expect(versionAtLeast("19.0.0", "18.15.0")).toBe(true);
    expect(versionAtLeast("18.14.9", "18.15.0")).toBe(false);
    expect(versionAtLeast("18.9.0", "18.15.0")).toBe(false);
    expect(versionAtLeast(undefined, "18.15.0")).toBe(false);
    expect(versionAtLeast("18.15", "18.15.0")).toBe(false);
    expect(answersScopeQuestion(newInstall)).toBe(true);
    expect(answersScopeQuestion(oldInstall)).toBe(false);
    expect(answersScopeQuestion(join(installs, "missing"))).toBe(false);
    expect(answersScopeQuestion(undefined)).toBe(false);
  });
});

describe("a held lane is answered with lane-answer scope_hold, never lane-scope-decide", () => {
  it.each(LP_SCOPE_OPTIONS)("LP-SCOPE: %s", async (label) => {
    await answer(label);
    expect(called("lane-scope-decide")).toEqual([]);
    expect(called("lane-answer").map((c) => c.args)).toEqual([["lane-answer", lane6(), "scope_hold", "--owner-command", OWNER_CMD, "--via", "studio"]]);
    expect(JSON.parse(called("lane-answer")[0]?.input ?? "null")).toEqual({ answers: { "0": label } });
  });

  it.each(AUT_OVERLAP_OPTIONS)("AUT-OVERLAP: %s, with whatever lane the body names ignored (Loomwright's question names it)", async (label) => {
    inbox = [held({ header: "AUT-OVERLAP", options: AUT_OVERLAP_OPTIONS, question: "L6 (x.md) shares app/src/x.tsx with L2 in this wave. Serialize after L2 …?" })];
    await answer(label, { after: "L5" });
    expect(called("lane-scope-decide")).toEqual([]);
    expect(called("lane-answer").map((c) => c.args)).toEqual([["lane-answer", lane6(), "scope_hold", "--owner-command", OWNER_CMD, "--via", "studio"]]);
    expect(JSON.parse(called("lane-answer")[0]?.input ?? "null")).toEqual({ answers: { "0": label } });
  });

  it("answers any header Loomwright offers options for (a gate added later, AUT-DRIFT)", async () => {
    inbox = [held({ header: "AUT-DRIFT", options: ["Revise", "Continue anyway", "Defer"] })];
    expect(await answer("Continue anyway")).toMatchObject({ ok: true });
    expect(called("lane-answer")).toHaveLength(1);
  });

  it("refuses before running anything: a label not offered, a hold that takes no answer, a note, two parts", async () => {
    expect(await answer("Continue in parallel")).toMatchObject({ ok: false, error: "invalid_label" });
    expect(await answer("Stop", { note: "why" })).toMatchObject({ ok: false, error: "invalid_input", message: expect.stringContaining("no note") });
    expect(await answer("Stop", { labels: ["Stop", "Stop"] })).toMatchObject({ ok: false, error: "invalid_input" });
    inbox = [held({ header: "scope_clear", options: [], question: "L6 is held before its Supervisor phase and its scope check is clear: the coordinator continues it" })];
    expect(await answer("Stop")).toMatchObject({ ok: false, error: "no_owner_decision" });
    inbox = [held({ header: "scope_wait", options: [], question: "L6 waits for L2 (Serialize): re-run lane-scope-decide …" })];
    expect(await answer("Serialize")).toMatchObject({ ok: false, error: "no_owner_decision" });
    inbox = [held({ header: "AUT-OVERLAP", options: [], question: "L6 is held … and its lane context cannot be read" })];
    expect(await answer("Revise")).toMatchObject({ ok: false, error: "no_owner_decision" });
    expect(calls.filter((c) => c.args[0] === "lane-answer" || c.args[0] === "lane-scope-decide")).toEqual([]);
  });

  it("on an install older than 18.15.0: refused in words, nothing run (no lane-scope-decide in its place)", async () => {
    install = oldInstall;
    expect(await answer("Extend Touches")).toMatchObject({ ok: false, error: "needs_loomwright", message: expect.stringContaining("18.15.0 or later, and this run's coordinator runs 18.14.1") });
    expect(calls.filter((c) => c.args[0] === "lane-answer" || c.args[0] === "lane-scope-decide")).toEqual([]);
  });

  it("records the answer as lane_answered, via lane-answer, with the decision Loomwright named", async () => {
    expect(await answer("Extend Touches")).toMatchObject({ ok: true, status: "released", line: "L6 is released and relaunched." });
    const ev = env.store.prepare<[string], string>("SELECT payload_json FROM events WHERE kind = ?").pluck().all("lane_answered");
    expect(ev.map((p) => JSON.parse(p))).toEqual([
      expect.objectContaining({ by: "owner", lane: "L6", tool_use_id: "scope_hold", label: "Extend Touches", via: "lane-answer", gate: "LP-SCOPE", decision: "continue", after: null, asked_at: "2026-12-10T13:23:05Z", code: 0, ok: true }),
    ]);
  });

  it("still answers a relayed question with plain lane-answer", async () => {
    inbox = [{ lane: "L6", tool_use_id: "toolu_1", question: "Save?", asked_at: null, header: "LP-SAVE-NOTE", options: ["Save and exit", "Keep going"] }];
    await answerLane(env.store, env.checkout, { parent_run_id: RUN, lane: "L6", tool_use_id: "toolu_1", label: "Save and exit" }, deps());
    expect(called("lane-answer").map((c) => c.args)).toEqual([["lane-answer", lane6(), "toolu_1", "--owner-command", OWNER_CMD, "--via", "studio"]]);
  });

  it("reads an optional after lane in the body (accepted, not sent)", () => {
    expect(laneAnswerInputOf({ parent_run_id: RUN, lane: "L6", tool_use_id: "scope_hold", label: "Serialize", after: "L2" })).toEqual({ parent_run_id: RUN, lane: "L6", tool_use_id: "scope_hold", label: "Serialize", after: "L2" });
    expect(laneAnswerInputOf({ parent_run_id: RUN, lane: "L6", tool_use_id: "scope_hold", label: "Serialize", after: "../x" })).toHaveProperty("error");
  });
});

describe("lane-answer's outcome reaches the owner in plain words", () => {
  it("reads the decision lane-answer ran", () => {
    expect(scopeDecisionOf(["lane-answer: L6 LP-SCOPE — Extend Touches ⇒ lane-scope-decide continue"])).toEqual({ decision: "continue" });
    expect(scopeDecisionOf(["lane-answer: L6 AUT-OVERLAP — Serialize ⇒ lane-scope-decide serialize --after L2"])).toEqual({ decision: "serialize", after: "L2" });
    expect(scopeDecisionOf(["lane-scope-decide: released L6 (continue)"])).toBeUndefined();
  });

  it("lane-answer's own refusal (exit 1, nothing written) and BLOCKED (exit 3)", () => {
    const refused = ["automate-lanes: lane-answer: refused — \"Continue in parallel\" is not one of the question's options"];
    expect(scopeOutcome("L6", undefined, undefined, 1, refused)).toEqual({ ok: false, error: "lane_scope_refused", message: "Loomwright didn't change L6: \"Continue in parallel\" is not one of the question's options", lines: refused });
    expect(scopeOutcome("L6", undefined, undefined, 3, ["lane-answer: BLOCKED — L6 — no owner-invoked command — need the owner"])).toMatchObject({ ok: false, error: "lane_scope_blocked" });
    expect(scopeOutcome("L6", undefined, undefined, null, [])).toMatchObject({ ok: false, error: "lane_scope_failed" });
  });

  it("lane-scope-decide's own refusal after the answer line", () => {
    const lines = ["lane-answer: L6 AUT-OVERLAP — Serialize ⇒ lane-scope-decide serialize --after L2", "lane-scope-decide: refused — L6 — L2 ended escalated, so it will never read ready_for_release — nothing written"];
    expect(scopeOutcome("L6", "serialize", "L2", 1, lines)).toMatchObject({ ok: false, error: "lane_scope_refused", message: "Loomwright didn't change L6: L2 ended escalated, so it will never read ready_for_release — nothing written" });
  });

  it("released, held, relaunch not started, deferred and dropped", () => {
    expect(scopeOutcome("L6", "continue", undefined, 0, ["lane-scope-decide: released L6 (continue)", "lane-scope-decide: relaunch — lane-launch: HELD — machine load"])).toMatchObject({ ok: true, status: "relaunch_not_started" });
    expect(scopeOutcome("L6", "serialize", "L2", 0, ["lane-scope-decide: held — L6 waits for L2 (running)"])).toMatchObject({ ok: true, status: "held", line: "L6 waits for L2. Loomwright brings its work into L6 once L2 is ready for release." });
    expect(scopeOutcome("L6", "defer", undefined, 0, ["lane-scope-decide: deferred L6 — item.md leaves wave 1 unchecked"])).toMatchObject({ ok: true, status: "deferred" });
    expect(scopeOutcome("L6", "drop", undefined, 0, ["lane-scope-decide: dropped L6 — item.md is checked off # skipped"])).toMatchObject({ ok: true, status: "dropped" });
  });
});

describe("the lanes view: a held lane's header, whether Studio can answer it, and the re-check", () => {
  it("18.15.0+: answerable, with Loomwright's own question and options", async () => {
    const [view] = await workspaceLanes(env.store, env.checkout, deps());
    expect(view?.questions[0]).toMatchObject({ question: LP_SCOPE_TEXT, options: LP_SCOPE_OPTIONS, scope: { gate: "LP-SCOPE", answerable: true, waits_for: null, check: ["clear", "widening — app/src/x.tsx"] } });
  });

  it("an older coordinator install (the one an answer runs from): read-only, even when the read install is new", async () => {
    const [view] = await workspaceLanes(env.store, env.checkout, { ...deps(), answerInstallOf: () => oldInstall });
    expect(view?.questions[0]?.scope).toMatchObject({ gate: "LP-SCOPE", answerable: false });
    install = oldInstall;
    const [old] = await workspaceLanes(env.store, env.checkout, deps());
    expect(old?.questions[0]?.scope).toMatchObject({ answerable: false });
  });

  it("a hold that takes no answer (scope_clear, a decided Serialize): read-only", async () => {
    inbox = [held({ header: "scope_wait", options: [], question: "L6 waits for L2 (Serialize): re-run …" })];
    const [view] = await workspaceLanes(env.store, env.checkout, deps());
    expect(view?.questions[0]?.scope).toEqual({ gate: "scope_wait", answerable: false, in_approvals: false, waits_for: "L2", check: null });
    expect(called("lane-scope-check")).toEqual([]);
    inbox = [held({ header: "scope_clear", options: [] })];
    const [clear] = await workspaceLanes(env.store, env.checkout, deps());
    expect(clear?.questions[0]?.scope).toMatchObject({ gate: "scope_clear", answerable: false });
  });
});

/** L6's entry verbatim from Loomwright 18.29.0's `lane-status --inbox --json`, run automate-2026-12-17-202218, 2026-12-19. */
const LIVE_L6_WAIT = {
  lane: "L6",
  tool_use_id: "scope_hold",
  question: "L6 waits for L5 (Serialize): no owner question — the coordinator re-runs lane-scope-decide L6 serialize --after L5 --gate AUT-OVERLAP --owner-command <cmd> once L5 reads ready_for_release or closes out",
  asked_at: "2026-12-19T03:52:22Z",
  header: "scope_wait",
  options: [],
  multiSelect: false,
};

describe("a lane that waits for another lane asks the owner nothing (live 2026-12-19, L6 after L5)", () => {
  it("its inbox entry stays listed, read as a wait for L5, and is not counted as a question", async () => {
    inbox = [LIVE_L6_WAIT];
    const [view] = await workspaceLanes(env.store, env.checkout, deps());
    expect(view?.questions[0]?.scope).toMatchObject({ gate: "scope_wait", answerable: false, waits_for: "L5" });
    expect(view?.lanes.find((l) => l.lane === "L6")?.questions).toBe(0);
  });

  it("a hold that asks a decision, and a lane's own question, still count", async () => {
    inbox = [held(), { lane: "L9", tool_use_id: "toolu_01ABC", question: "Which base?", asked_at: null, header: "Base", options: ["main", "dev"] }];
    const [view] = await workspaceLanes(env.store, env.checkout, deps());
    expect(view?.lanes.map((l) => [l.lane, l.questions])).toEqual([
      ["L6", 1],
      ["L9", 1],
    ]);
  });

  it("asksOwner: only a scope_clear or scope_wait hold, or a decided Serialize, asks nothing", () => {
    expect(asksOwner(LIVE_L6_WAIT)).toBe(false);
    expect(asksOwner(held({ header: "scope_clear", options: [] }))).toBe(false);
    expect(asksOwner(held({ header: null, options: [], question: "L6 waits for L2 (Serialize): re-run …" }))).toBe(false);
    expect(asksOwner(held())).toBe(true);
    expect(asksOwner(held({ header: "AUT-OVERLAP", options: AUT_OVERLAP_OPTIONS }))).toBe(true);
    expect(asksOwner({ ...LIVE_L6_WAIT, tool_use_id: "toolu_01ABC" })).toBe(true);
  });
});

describe("a held lane's owner card in Approvals (18.15.0+)", () => {
  const ndeps = () => ({ run, installOf: deps().installOf, now: deps().now });
  const cardDeps = () => ({ run, installOf: deps().installOf, envOf: deps().envOf, now: deps().now, boot: "kernel-1" });
  const cards = () => laneCardsOf(env.store);

  it("holds one card with the question's own options, and one notification that names it", async () => {
    expect(await notifyLaneQuestions(env.store, ndeps())).toBe(1);
    expect(await notifyLaneQuestions(env.store, ndeps())).toBe(0);
    expect(cards()).toEqual([expect.objectContaining({ lane: "L6", tool_use_id: "scope_hold", hold_key: `2026-12-10T13:23:05Z|LP-SCOPE|${LP_SCOPE_OPTIONS.join("|")}` })]);
    const card = getApproval(env.store, cards()[0]?.approval_id ?? 0);
    expect(card).toMatchObject({ status: "pending", action: "Lane L6 is held: LP-SCOPE" });
    expect(ownerQuestionsOf(JSON.parse(card?.payload_json ?? "null"))).toEqual([expect.objectContaining({ header: "LP-SCOPE", question: LP_SCOPE_TEXT, options: LP_SCOPE_OPTIONS.map((label) => ({ label, description: "" })) })]);
    const title = env.store.prepare<[], string>("SELECT title FROM notifications").pluck().all();
    expect(title).toEqual(["Lane L6 is held: it plans files outside its item's Touches"]);
  });

  // D87 gap 2 (live, 2026-12-12): L12's Lanes-tab box said "Also in Approvals" for 7 hours while no card existed (the
  // hold's notice was held for a coordinator wake that never came), so the Manager never saw it. The view says so only
  // while the hold's own card is pending.
  it("the Lanes view says the hold is in Approvals only while its own card is pending there", async () => {
    const before = await workspaceLanes(env.store, env.checkout, deps());
    expect(before[0]?.questions[0]?.scope).toMatchObject({ answerable: true, in_approvals: false });
    await notifyLaneQuestions(env.store, ndeps());
    const after = await workspaceLanes(env.store, env.checkout, deps());
    expect(after[0]?.questions[0]?.scope).toMatchObject({ answerable: true, in_approvals: true });
    decideApproval(env.store, { id: cards()[0]?.approval_id ?? 0, decision: "deny", by: "owner", client: "app" }, deps().now());
    const decided = await workspaceLanes(env.store, env.checkout, deps());
    expect(decided[0]?.questions[0]?.scope).toMatchObject({ in_approvals: false });
  });

  it("no card for an older install, nor for a hold that takes no answer", async () => {
    install = oldInstall;
    expect(await notifyLaneQuestions(env.store, ndeps())).toBe(1);
    expect(cards()).toEqual([]);
    install = newInstall;
    inbox = [held({ header: "scope_clear", options: [], asked_at: "2026-12-10T14:00:00Z" })];
    await notifyLaneQuestions(env.store, ndeps());
    expect(cards()).toEqual([]);
  });

  it("the owner's answer on the card goes through lane-answer scope_hold, without its note", async () => {
    await notifyLaneQuestions(env.store, ndeps());
    const id = cards()[0]?.approval_id ?? 0;
    decideApproval(env.store, { id, decision: "once", by: "owner", client: "app", answers: { [LP_SCOPE_TEXT]: "Revise plan" }, notes: { [LP_SCOPE_TEXT]: "keep it small" } }, deps().now());
    answerResult = { code: 0, stdout: "lane-answer: L6 LP-SCOPE — Revise plan ⇒ lane-scope-decide revise\nlane-scope-decide: released L6 (revise)\n", stderr: "" };
    const out = await settleLaneCards(env.store, cardDeps());
    expect(out).toEqual([expect.objectContaining({ approval_id: id, kind: "delivered", lane: "L6", tool_use_id: "scope_hold" })]);
    expect(called("lane-scope-decide")).toEqual([]);
    expect(called("lane-answer").map((c) => c.args)).toEqual([["lane-answer", lane6(), "scope_hold", "--owner-command", OWNER_CMD, "--via", "studio"]]);
    expect(JSON.parse(called("lane-answer")[0]?.input ?? "null")).toEqual({ answers: { "0": "Revise plan" } });
    expect(await settleLaneCards(env.store, cardDeps())).toEqual([]);
  });

  it("is withdrawn when the hold ends, and replaced when Loomwright rebuilds the question with other options", async () => {
    await notifyLaneQuestions(env.store, ndeps());
    const first = cards()[0]?.approval_id ?? 0;
    inbox = [held({ header: "AUT-OVERLAP", options: AUT_OVERLAP_OPTIONS, question: "L6 shares app/src/x.tsx with L2 in this wave. …?" })];
    await notifyLaneQuestions(env.store, ndeps());
    expect(getApproval(env.store, first)?.status).not.toBe("pending");
    const second = cards().find((c) => c.approval_id !== first);
    expect(second).toMatchObject({ hold_key: expect.stringContaining("|AUT-OVERLAP|Serialize|") });
    expect(getApproval(env.store, second?.approval_id ?? 0)?.status).toBe("pending");
    inbox = [];
    await notifyLaneQuestions(env.store, ndeps());
    expect(cards().map((c) => getApproval(env.store, c.approval_id)?.status)).not.toContain("pending");
    // One notification for the hold, however often its card is rebuilt.
    expect(env.store.prepare<[string], string>("SELECT json_extract(payload_json, '$.tool_use_id') FROM events WHERE kind = ?").pluck().all(LANE_QUESTION_NOTIFIED_EVENT)).toEqual(["scope_hold@2026-12-10T13:23:05Z"]);
  });

  it("a card answered after its question changed is not sent to the new question", async () => {
    await notifyLaneQuestions(env.store, ndeps());
    const id = cards()[0]?.approval_id ?? 0;
    decideApproval(env.store, { id, decision: "once", by: "owner", client: "app", answers: { [LP_SCOPE_TEXT]: "Stop" } }, deps().now());
    inbox = [held({ header: "AUT-OVERLAP", options: AUT_OVERLAP_OPTIONS })];
    const out = await settleLaneCards(env.store, cardDeps());
    expect(out).toEqual([expect.objectContaining({ approval_id: id, kind: "failed" })]);
    expect(called("lane-answer")).toEqual([]);
  });
});

describe("a scope hold notifies the owner once per hold", () => {
  const ndeps = () => ({ run, installOf: deps().installOf, now: deps().now });

  it("in words for the owner, with Loomwright's question", () => {
    expect(laneQuestionNotice({ parent_run_id: RUN }, held() as never, true)).toEqual({
      title: "Lane L6 is held: it plans files outside its item's Touches",
      body: `L6 of run ${RUN} saved its plan and is held before it writes code.\n${LP_SCOPE_TEXT}\nChoose Extend Touches, Revise plan, Stop in Approvals, or on the Loomwright page, Queue tab. The lane waits until you do.`,
    });
    expect(laneQuestionNotice({ parent_run_id: RUN }, held({ header: "AUT-OVERLAP" }) as never).title).toBe("Lane L6 is held: it may share files with another lane");
  });

  it("again when the lane is held again, never for a decided Serialize", async () => {
    expect(await notifyLaneQuestions(env.store, ndeps())).toBe(1);
    expect(await notifyLaneQuestions(env.store, ndeps())).toBe(0);
    inbox = [held({ header: "scope_wait", options: [], question: "L6 waits for L2 (Serialize): re-run …" })];
    expect(await notifyLaneQuestions(env.store, ndeps())).toBe(0);
    inbox = [held({ asked_at: "2026-12-10T13:40:00Z" })];
    expect(await notifyLaneQuestions(env.store, ndeps())).toBe(1);
    const keys = env.store.prepare<[string], string>("SELECT json_extract(payload_json, '$.tool_use_id') FROM events WHERE kind = ? ORDER BY id").pluck().all(LANE_QUESTION_NOTIFIED_EVENT);
    expect(keys).toEqual(["scope_hold@2026-12-10T13:23:05Z", "scope_hold@2026-12-10T13:40:00Z"]);
  });
});

// Live 2026-12-12 05:40Z, run automate-2026-12-09-005520: coordinator 509 raised its own AUT-DRIFT card for L9 (#138,
// "Question: AUT-DRIFT"), and the Manager answered Revise. L9 was not asking anything: it was serialized behind L8
// (`scope_wait`, no options). When the owner ran `lane-answer <L9> scope_hold` by hand, Loomwright refused it ("L9 waits
// for L8 (Serialize): nothing to answer"). So such a card is never delivered, and the lane is shown as waiting, never
// as a question. A coordinator's copy of a hold that does ask a question is delivered through `lane-answer … scope_hold`
// on 18.15.0+, because the coordinator can't pipe the answer itself.
describe("a coordinator's own card about a held lane (live card #138)", () => {
  const DRIFT_OPTIONS = ["Revise", "Continue anyway", "Defer"];
  // #138's text and options, verbatim from the owner's store.
  const CARD_138 =
    "L9 (plain-language-rule-and-glossary) is held. Its requirement changed since the brief was saved (unrecorded..c37343b20225). It shares capabilities.json with L8 (L8 is now ready_for_release, L9 was serialized behind it) and commands/automate.md with L7. Pending widening paths: docs/prompt-history-refs-baseline.json, scripts/test-plain-language-eval.sh, docs/evidence/plain-language-readability.md, capabilities.json. How should L9 proceed?";
  const card138 = () => ({
    kind: "owner_question",
    tool: "AskUserQuestion",
    questions: [
      {
        header: "AUT-DRIFT",
        multiSelect: false,
        question: CARD_138,
        options: [
          { label: "Revise", description: "Refresh the requirement copy from the metadata branch, re-run Launch Pad for L9, then check it again" },
          { label: "Continue anyway", description: "Release L9 on the changed requirement; also accepts the overlap and the widening paths (needs the L8 head merged first for the serialize)" },
          { label: "Defer", description: "Remove L9 from this wave; its Queue row stays open for the next wave" },
        ],
      },
    ],
  });
  // L9's live inbox entry: serialized behind L8, as Loomwright 18.17.0's `scope.sh` writes it (no options).
  const waiting = () =>
    held({
      lane: "L9",
      header: "scope_wait",
      options: [],
      asked_at: "2026-12-12T05:30:00Z",
      question: "L9 waits for L8 (Serialize): re-run lane-scope-decide L9 serialize --after L8 --gate AUT-OVERLAP --owner-command <cmd> once L8 reads ready_for_release",
    });
  // A hold that does ask AUT-DRIFT (not the live case): Loomwright's header and labels (18.17.0 `lane-policy.sh`).
  const drift = (over: Record<string, unknown> = {}) =>
    held({ lane: "L9", header: "AUT-DRIFT", options: DRIFT_OPTIONS, asked_at: "2026-12-12T05:30:00Z", question: "L9's requirement changed on the metadata branch since its brief was saved. Revise, continue anyway, or defer?", ...over });
  const coordinatorCard = (): number => {
    const id = Number(
      env.store
        .prepare("INSERT INTO approvals (requesting_agent, requesting_session, action, payload_json) VALUES ('mason', ?, 'Question: AUT-DRIFT', ?)")
        .run(COORD, JSON.stringify(card138())).lastInsertRowid,
    );
    decideApproval(env.store, { id, decision: "once", by: "lw-manager", answers: { [CARD_138]: "Revise" } }, deps().now());
    return id;
  };
  const cardDeps = () => ({ run, installOf: deps().installOf, envOf: deps().envOf, now: deps().now, boot: "kernel-1" });
  const ndeps = () => ({ run, installOf: deps().installOf, now: deps().now });

  beforeEach(() => {
    answerResult = { code: 0, stdout: "lane-answer: L9 AUT-DRIFT — Revise ⇒ lane-scope-decide revise\nlane-scope-decide: released L9 (revise)\n", stderr: "" };
  });

  it("the live case: L9 waits for L8, so the card is never delivered and lane-answer never runs", async () => {
    inbox = [waiting()];
    const id = coordinatorCard();
    expect(await deliverCardAnswer(env.store, id, cardDeps())).toEqual({ kind: "not_mirrored" });
    expect(called("lane-answer")).toEqual([]);
    expect(called("lane-scope-decide")).toEqual([]);
  });

  it("the live case: the lane is shown waiting for L8, no question, and the kernel holds no card for it", async () => {
    inbox = [waiting()];
    await notifyLaneQuestions(env.store, ndeps());
    expect(laneCardsOf(env.store)).toEqual([]);
    const [view] = await workspaceLanes(env.store, env.checkout, deps());
    expect(view?.questions.find((q) => q.lane === "L9")?.scope).toEqual({ gate: "scope_wait", answerable: false, in_approvals: false, waits_for: "L8", check: null });
  });

  it("the live case: the Manager is given nothing to answer, and the owner is not asked to Serialize again", () => {
    const kind = laneQuestionKind({ ...waiting(), header: "scope_wait" });
    expect(kind).toMatchObject({ ok: false, error: "scope_wait" });
    expect(JSON.stringify(kind)).not.toMatch(/owner/);
    expect(laneQuestionKind(drift())).toBe("AUT-DRIFT");
  });

  it("a copy of a hold that does ask AUT-DRIFT is delivered through lane-answer scope_hold (18.15.0+), once", async () => {
    inbox = [drift()];
    const id = coordinatorCard();
    expect(await deliverCardAnswer(env.store, id, cardDeps())).toMatchObject({ kind: "delivered", parent_run_id: RUN, lane: "L9", tool_use_id: "scope_hold" });
    expect(called("lane-answer").map((c) => c.args)).toEqual([["lane-answer", laneDir("L9"), "scope_hold", "--owner-command", OWNER_CMD, "--via", "studio-manager"]]);
    expect(JSON.parse(called("lane-answer")[0]?.input ?? "null")).toEqual({ answers: { "0": "Revise" } });
    expect(await deliverCardAnswer(env.store, id, cardDeps())).toMatchObject({ kind: "delivered" });
    expect(called("lane-answer")).toHaveLength(1);
  });

  it("D117: on Loomwright 18.28.0+ a crew member's answer says who chose (--answered-by), so the run file never reads \"owner answered\" for it", async () => {
    install = fakeInstall("18.28.0");
    inbox = [drift()];
    const id = coordinatorCard();
    expect(await deliverCardAnswer(env.store, id, cardDeps())).toMatchObject({ kind: "delivered" });
    const args = called("lane-answer")[0]?.args ?? [];
    expect(args.slice(0, 7)).toEqual(["lane-answer", laneDir("L9"), "scope_hold", "--owner-command", OWNER_CMD, "--via", "studio-manager"]);
    expect(args.slice(7)).toEqual(["--answered-by", "agent lw-manager"]);
  });

  // 18.26.0 and 18.27.0 shipped without the flag (loomwright#1223 first ships in 18.28.0): both refuse it.
  it.each(["18.25.0", "18.26.0", "18.27.0"])("D117: an install older than 18.28.0 (%s) gets no --answered-by (it refuses an unknown flag)", async (version) => {
    install = fakeInstall(version);
    inbox = [drift()];
    const id = coordinatorCard();
    expect(await deliverCardAnswer(env.store, id, cardDeps())).toMatchObject({ kind: "delivered" });
    expect(called("lane-answer")[0]?.args).not.toContain("--answered-by");
  });

  it("no mirror on an install older than 18.15.0, nor with other labels", async () => {
    install = oldInstall;
    inbox = [drift()];
    expect(await deliverCardAnswer(env.store, coordinatorCard(), cardDeps())).toEqual({ kind: "not_mirrored" });
    install = newInstall;
    inbox = [drift({ options: ["Revise", "Defer"] })];
    expect(await deliverCardAnswer(env.store, coordinatorCard(), cardDeps())).toEqual({ kind: "not_mirrored" });
    expect(called("lane-answer")).toEqual([]);
  });
});

describe("D117: the owner's own scope answer", () => {
  it("passes no --answered-by on 18.28.0+ (Loomwright's default is the owner), so its line keeps \"owner answered\"", async () => {
    install = fakeInstall("18.28.0");
    expect(await answer("Extend Touches")).toMatchObject({ ok: true });
    expect(called("lane-answer").map((c) => c.args)).toEqual([["lane-answer", lane6(), "scope_hold", "--owner-command", OWNER_CMD, "--via", "studio"]]);
  });

});

// D132, item 3 of run automate-2026-12-17-202218 (fixture scrubbed from the owner's studio.db): coordinator 740 asked
// card #231 with three questions, each a different lane's: L2's LP-RULE-OVR, and the AUT-OVERLAP holds of L3 and L1.
// The Manager answered it (15:17:37Z). The whole card mirrored no one lane question, so Studio sent nothing, and 740
// relayed each answer with its own `lane-answer`, with no --answered-by: the run file read "L1 owner answered
// AUT-OVERLAP: Continue in parallel (via cli)" for the Manager's choice. Studio now sends it question by question.
describe("D132: a card whose questions relay different lanes' questions is delivered question by question", () => {
  const LIVE = JSON.parse(readFileSync(join(import.meta.dirname, "fixtures", "owner-questions", "2026-12-17-run-202218-relays.json"), "utf8")) as {
    cards: Record<string, { payload: { questions: { question: string; header: string; options: { label: string }[] }[] } }>;
    lane_notified: Record<string, { payload: { tool_use_id: string; question: string; header: string; options: string[] } }>;
    session_740_relay_bash: string[];
    run_file_line: string;
  };
  const Q231 = LIVE.cards["231"]?.payload.questions ?? [];
  const L2 = LIVE.lane_notified["L2_LP-RULE-OVR"]?.payload as { tool_use_id: string; question: string; header: string; options: string[] };
  const hold = (lane: string, q: { question: string; header: string; options: { label: string }[] }) => ({
    lane, tool_use_id: "scope_hold", question: q.question, asked_at: "2026-12-17T15:14:47Z", header: q.header, options: q.options.map((o) => o.label),
  });
  let laneInboxNow: { lane: string; tool_use_id: string }[];
  const splitRun: ScriptRun = async (_script, args, opts) => {
    calls.push({ args, input: opts?.input });
    if (args[0] === "lane-status") return { code: 0, stdout: `${JSON.stringify({ schema_version: 1, parent_run_id: RUN, questions: laneInboxNow })}\n`, stderr: "" };
    if (args[0] === "lane-answer") {
      const lane = (args[1] as string).split("/").pop() as string;
      laneInboxNow = laneInboxNow.filter((q) => !(q.lane === lane && q.tool_use_id === args[2]));
      return { code: 0, stdout: `lane-answer: ${lane} AUT-OVERLAP — ok\nlane-scope-decide: released ${lane}\n`, stderr: "" };
    }
    return { code: 1, stdout: "", stderr: "unexpected" };
  };
  const splitDeps = () => ({ run: splitRun, installOf: deps().installOf, envOf: deps().envOf, now: () => new Date("2026-12-17T15:17:37.376Z"), boot: "kernel-1" });
  const laneRunId = (): number => env.store.prepare("SELECT id FROM lane_runs").pluck().get() as number;

  beforeEach(() => {
    install = fakeInstall("18.28.0");
    laneInboxNow = [hold("L3", Q231[1] as (typeof Q231)[number]), hold("L1", Q231[2] as (typeof Q231)[number])];
    // L2's question was notified, then answered by the Manager's lane wake (session 741) before the card was decided.
    env.store
      .prepare("INSERT INTO events (at, kind, actor, session_id, payload_json) VALUES ('2026-12-17T15:14:51Z', ?, 'kernel', ?, ?)")
      .run(LANE_QUESTION_NOTIFIED_EVENT, COORD, JSON.stringify({ lane_run: laneRunId(), parent_run_id: RUN, lane: "L2", tool_use_id: L2.tool_use_id, header: L2.header, question: L2.question, options: L2.options }));
    env.store
      .prepare("INSERT INTO events (at, kind, actor, session_id, payload_json) VALUES ('2026-12-17T15:16:17Z', 'lane_answered', 'kernel', ?, ?)")
      .run(COORD, JSON.stringify({ by: "lw-manager", answered_by: { role: "manager", agent: "lw-manager", mode: "auto" }, via: "studio-manager", lane_run: laneRunId(), parent_run_id: RUN, lane: "L2", tool_use_id: L2.tool_use_id, label: "honor-rule (Recommended)", ok: true }));
  });

  const card231 = (): number => {
    const id = Number(
      env.store.prepare("INSERT INTO approvals (requesting_agent, requesting_session, action, payload_json) VALUES ('mason', ?, 'Question: LP-RULE-OVR (+2 more)', ?)").run(COORD, JSON.stringify(LIVE.cards["231"]?.payload)).lastInsertRowid,
    );
    // The Manager's live answers (session 742), in card order.
    const answers = Object.fromEntries(Q231.map((q, i) => [q.question, ["honor-rule (Recommended)", "Serialize", "Continue in parallel"][i] as string]));
    decideApproval(env.store, { id, decision: "once", by: "lw-manager", answeredBy: { role: "manager", agent: "lw-manager", mode: "auto" }, answers }, new Date("2026-12-17T15:17:37.376Z"));
    return id;
  };

  it("the live relay was the coordinator's own lane-answer, which names no chooser (the run file then reads it as the owner's)", () => {
    expect(LIVE.session_740_relay_bash[0]).toContain("lane-answer <lanes>/automate-2026-12-17-202218/L1 scope_hold");
    expect(LIVE.session_740_relay_bash.some((c) => c.includes("--answered-by") || c.includes("--via"))).toBe(false);
    expect(LIVE.run_file_line).toContain("L1 owner answered AUT-OVERLAP: Continue in parallel (via cli)");
  });

  it("sends L3's and L1's answers with who chose them (--via studio-manager --answered-by), and reports L2's as already answered", async () => {
    const id = card231();
    const out = await deliverCardAnswer(env.store, id, splitDeps());
    expect(out).toMatchObject({
      kind: "split",
      parent_run_id: RUN,
      parts: [
        { question: 1, header: "LP-RULE-OVR", kind: "already_answered", lane: "L2", tool_use_id: L2.tool_use_id, by: "lw-manager", label: "honor-rule (Recommended)" },
        { question: 2, header: "AUT-OVERLAP", kind: "delivered", lane: "L3", tool_use_id: "scope_hold" },
        { question: 3, header: "AUT-OVERLAP", kind: "delivered", lane: "L1", tool_use_id: "scope_hold" },
      ],
    });
    const sent = called("lane-answer");
    expect(sent.map((c) => c.args)).toEqual([
      ["lane-answer", laneDir("L3"), "scope_hold", "--owner-command", OWNER_CMD, "--via", "studio-manager", "--answered-by", "manager, auto mode"],
      ["lane-answer", laneDir("L1"), "scope_hold", "--owner-command", OWNER_CMD, "--via", "studio-manager", "--answered-by", "manager, auto mode"],
    ]);
    expect(sent.map((c) => JSON.parse(c.input ?? "null"))).toEqual([{ answers: { "0": "Serialize" } }, { answers: { "0": "Continue in parallel" } }]);
    // The coordinator is told, per question, not to relay any of them itself.
    const note = cardDeliveryNote(out) ?? "";
    expect(note.match(/Don't run lane-answer for it\./g)).toHaveLength(3);
    // Delivered once: a second delivery of the card sends nothing again.
    expect(await deliverCardAnswer(env.store, id, splitDeps())).toMatchObject({ kind: "split" });
    expect(called("lane-answer")).toHaveLength(2);
  });

  it("a split cut off by a stop is finished by another kernel: only the question still pending is sent", async () => {
    const id = card231();
    env.store
      .prepare("INSERT INTO events (kind, actor, session_id, payload_json) VALUES ('lane_card_delivery', 'kernel', ?, ?)")
      .run(COORD, JSON.stringify({ approval_id: id, kind: "claimed", boot: "kernel-0", split: true, parent_run_id: RUN, lane: "L3", tool_use_id: "scope_hold" }));
    laneInboxNow = laneInboxNow.filter((q) => q.lane !== "L3");
    const out = await deliverCardAnswer(env.store, id, splitDeps());
    // L3's question, gone, restates L1's templated text; L1's own card question holds it whole, so only that one is sent.
    expect(out).toMatchObject({ kind: "split", parts: [{ kind: "already_answered" }, { question: 2, kind: "ambiguous", lanes: ["L1"] }, { question: 3, kind: "delivered", lane: "L1" }] });
    expect(called("lane-answer").map((c) => c.args[1])).toEqual([laneDir("L1")]);
  });

  it("a card none of whose questions is a lane's stays the coordinator's own (nothing sent)", async () => {
    const own = [
      { question: "Run the wave build now?", header: "AUT-WAVE", multiSelect: false, options: [{ label: "Build", description: "" }, { label: "Wait", description: "" }] },
      { question: "Notify the owner on park?", header: "AUT-NOTIFY", multiSelect: false, options: [{ label: "Yes", description: "" }, { label: "No", description: "" }] },
    ];
    const id = Number(env.store.prepare("INSERT INTO approvals (requesting_agent, requesting_session, action, payload_json) VALUES ('mason', ?, 'Question: AUT-WAVE (+1 more)', ?)").run(COORD, JSON.stringify({ kind: "owner_question", tool: "AskUserQuestion", questions: own })).lastInsertRowid);
    decideApproval(env.store, { id, decision: "once", by: "lw-manager", answers: { [own[0]?.question as string]: "Build", [own[1]?.question as string]: "No" } }, new Date("2026-12-17T15:17:37.376Z"));
    expect(await deliverCardAnswer(env.store, id, splitDeps())).toEqual({ kind: "not_mirrored" });
    expect(called("lane-answer")).toEqual([]);
  });
});
