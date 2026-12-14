// The Manager in auto mode (D65) could not answer two lane questions of run automate-2026-12-09-005520 (wave 4,
// 2026-12-12), so both waited for the owner and held Loomwright's auto-resume (event 114769):
//  - L10, approval 146 (event 114626): one LP-CLARIFY part with the ask's own labels. LP-CLARIFY's catalog row is
//    `(free text)` ("a gate whose answer is free-form", lane-policy.sh 18.18.0), and the kernel compared the offered labels
//    with that placeholder literally, so every answer was refused `labels_mismatch`.
//  - L11, approval 147 (event 114677): two parts, LP-NO-GO then LP-CLARIFY. The tool took one `answer`, checked only
//    part 1, and could not name part 2: a one-part answer was refused `parts_mismatch` by `answerLane`, and every
//    two-part string was refused `not_an_option`.
// The fixtures are those questions as recorded (approvals 146/147, `lane_question_notified` 114606/114647), in
// Loomwright's `lane-status --inbox --json` shape (one entry per part, same lane and id). Never a real Loomwright.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { ANSWERED_EVENT, MAX_PRIOR_ACKS, QUESTION_TOOLS, answerLaneQuestion, labelsMatch, parseCatalog, setQuestionSettings } from "../src/automate/question-routing.js";
import type { CatalogRead } from "../src/automate/question-routing.js";
import { STOP_KIND, priorAnswers } from "../src/automate/prior-answers.js";
import { fence, resetRunFileSweep, wakeManagersOnRunEvents } from "../src/automate/run-events.js";
import { notifyLaneQuestions } from "../src/loomwright/lane-view.js";
import type { ScriptResult, ScriptRun } from "../src/loomwright/lanes.js";
import { resolvedPath } from "../src/protected-paths.js";
import { Store } from "../src/store/index.js";
import { installRunFiles, makeCheckout } from "./fixtures/loomwright-run-files/harness.js";
import { writeManagerSettings } from "./fixtures/manager-settings.js";

const T0 = new Date("2026-12-12T18:00:00.000Z");
const T1 = new Date("2026-12-12T18:41:00.000Z");
const MANAGER = "lwm";
const RUN = "automate-2026-12-09-005520";
const OWNER_CMD = "/loomwright:automate --backlog b --parallel 3";
const L10_ID = "toolu_015ZfCoi4QLXPLe61rN9kCNT";
const L11_ID = "toolu_01SKcQTtCPUD76buU4vLUcwS";
const BRIEF = ".supervisor/requirements/190510.md";
const BRIEF_TEXT = "# 190510\n\nThis matches the owner decision that a signal never starts /janitor.\nStay inside the item's Touches list.\n";
const cite = [{ file: BRIEF, quote: "This matches the owner decision that a signal never starts /janitor." }];

/** The rows of Loomwright 18.18.0's `lane-policy.sh catalog` these questions name, verbatim. */
const CATALOG: CatalogRead = {
  ok: true,
  version: "18.18.0",
  rows: parseCatalog(
    [
      "LP-CLARIFY\thuman-only\t(free text)\tLaunch Pad Phase 2 clarification",
      "LP-NO-GO\thuman-only\tOverride and continue|Revise goal|Abort\tLaunch Pad Phase 2.5 feasibility NO-GO",
      "LP-APPROACH\thuman-only\tKeep <chosen>|Switch to <runner-up>|Decide later\tLaunch Pad Phase 2.7 approach pick",
    ].join("\n"),
  ),
};

/** Approval 146's question (L10), as `lane-status --inbox --json` lists it. */
const L10 = {
  lane: "L10",
  tool_use_id: L10_ID,
  asked_at: "2026-12-12T18:40:00Z",
  header: "LP-CLARIFY",
  question:
    "Per-repo automation profile (item 093304): the requirement makes `ignore_checks`, `required_checks` and `auto_gates` profile keys and says a repo-relative file is never read for them. But today their readers (checks-rollup.sh for ignore_checks, review-heal-next-step.sh for required_checks, gate-auto.sh for auto_gates) all read `.supervisor/config.json`, and none of those files is in the item's Touches list. What should this PR do with those three keys?",
  options: ["Store now, wire later (Recommended)", "Wire now: profile only", "Wire now: safer source wins"],
};

/** Approval 147's two parts (L11), one inbox entry each, in Loomwright's order. */
const L11_PARTS = [
  {
    header: "LP-NO-GO",
    question:
      "Item 190510 (host surfaces registry) was written 2026-12-03. Since then PR #1162 (merged 2026-12-11) shipped the same three arrays, reports[], actions[] and signals[], into capabilities.json from docs/cockpit.json. Taken literally, this item would add a second registry (docs/host-surfaces.json) that publishes the same keys, so I've marked feasibility NO-GO. How should I proceed?",
    options: ["Override and continue", "Revise goal", "Abort"],
  },
  {
    header: "LP-CLARIFY",
    question:
      "If I continue, the requirement's rule that a signal may not resolve to a manual_only action would refuse a signal that #1162 already ships: `janitor-actionable` resolves to the `janitor-act` action, which is manual_only, and the pin rule also marks `janitor-report.sh act` as manual_only. Which behaviour do you want?",
    options: ["Enforce the rule", "Allow manual_only targets"],
  },
] as const;
const l11 = (): unknown[] => L11_PARTS.map((p) => ({ lane: "L11", tool_use_id: L11_ID, asked_at: "2026-12-12T18:44:00Z", ...p, options: [...p.options] }));

let tmp: string;
let store: Store;
let checkout: string;
let ws: number;
let coord: number;
let inbox: unknown[];
/** The stdin each `lane-answer` call got: Loomwright reads `{answers: {"0": …, "1": …}, note?}` from it. */
let sent: unknown[];
let laneAnswerResult: ScriptResult;

const run: ScriptRun = async (_script, args, opts) => {
  if (args[0] === "lane-status") return { code: 0, stdout: `${JSON.stringify(args.includes("--inbox") ? { schema_version: 1, parent_run_id: RUN, questions: inbox } : { lanes: [] })}\n`, stderr: "" };
  if (args[0] === "lane-answer") {
    sent.push(JSON.parse(opts.input ?? "null"));
    return laneAnswerResult;
  }
  return { code: 1, stdout: "", stderr: "unexpected" };
};
const installOf = (id: number): string | undefined => (id === coord ? "/lw-install" : undefined);
const deps = () => ({ run, installOf, envOf: () => ({ PATH: "/usr/bin" }), now: () => T1 });
const laneOf = (lane: string, id: string) => ({ parent_run_id: RUN, lane, tool_use_id: id });

function session(agentId: string, status: string): number {
  return Number(store.prepare("INSERT INTO sessions (agent, status, cwd) VALUES (?, ?, ?)").run(agentId, status, checkout).lastInsertRowid);
}
const manager = (): number => session(MANAGER, "running");
const answered = (): Record<string, unknown>[] => (store.prepare("SELECT payload_json FROM events WHERE kind = ? ORDER BY id").pluck().all(ANSWERED_EVENT) as string[]).map((p) => JSON.parse(p) as Record<string, unknown>);

beforeEach(() => {
  resetRunFileSweep();
  tmp = mkdtempSync(join(tmpdir(), "studio-lane-live-"));
  store = new Store({ dataDir: join(tmp, "data") });
  checkout = makeCheckout(tmp, "sandbox");
  installRunFiles(checkout, "live");
  mkdirSync(join(checkout, ".supervisor", "requirements"), { recursive: true });
  writeFileSync(join(checkout, BRIEF), BRIEF_TEXT);
  ws = Number(store.prepare("INSERT INTO saved_workspaces (path, repo, added_at, last_used_at) VALUES (?, 'o/r', ?, ?)").run(checkout, T0.toISOString(), T0.toISOString()).lastInsertRowid);
  store.prepare("INSERT INTO agents (id, display_name, avatar_shape, avatar_hue, status, created_by, charter_json) VALUES (?, ?, 'crab', 'crew-teal', 'active', 'owner', '{}')").run(MANAGER, MANAGER);
  store.prepare("INSERT INTO loomwright_project_crew (workspace_id, manager, set_at) VALUES (?, ?, ?)").run(ws, MANAGER, T0.toISOString());
  writeManagerSettings(store.dataDir, MANAGER);
  coord = session(MANAGER, "completed");
  store
    .prepare("INSERT INTO lane_runs (checkout, parent_run_id, coordinator_session, agent, owner_command, linked_at) VALUES (?, ?, ?, ?, ?, ?)")
    .run(resolvedPath(checkout), RUN, coord, MANAGER, OWNER_CMD, T0.toISOString());
  expect(setQuestionSettings(store, ws, { allowed_kinds: [], answer_cap: null, auto_mode: true }, CATALOG, T0)).toEqual({ ok: true });
  inbox = [L10, ...l11()];
  sent = [];
  laneAnswerResult = { code: 0, stdout: "lane-answer: answered; relaunched\n", stderr: "" };
});

afterEach(() => {
  if (store.isOpen) store.close();
  rmSync(tmp, { recursive: true, force: true });
});

describe("a catalog row with no fixed labels (L10, approval 146)", () => {
  it("matches the ask's own labels: (free text) any, a <slot> its filled-in text; fixed rows stay exact", () => {
    const row = (code: string) => (CATALOG.ok ? CATALOG.rows.find((r) => r.code === code) : undefined)!;
    expect(labelsMatch(L10.options, row("LP-CLARIFY"))).toBe(true);
    expect(labelsMatch([], row("LP-CLARIFY"))).toBe(false);
    expect(labelsMatch(["Keep plan A (Recommended)", "Switch to plan B", "Decide later"], row("LP-APPROACH"))).toBe(true);
    expect(labelsMatch(["Keep plan A", "Switch to plan B", "Decide now"], row("LP-APPROACH"))).toBe(false);
    expect(labelsMatch(["Keep ", "Switch to plan B", "Decide later"], row("LP-APPROACH"))).toBe(false);
    expect(labelsMatch(["Override and continue (Recommended)", "Revise goal", "Abort"], row("LP-NO-GO"))).toBe(true);
    expect(labelsMatch(["Override and continue", "Revise the goal", "Abort"], row("LP-NO-GO"))).toBe(false);
    expect(labelsMatch(["Abort", "Abort", "Revise goal"], row("LP-NO-GO"))).toBe(false);
  });

  it("the Manager's pick is applied with the ask's own label; an answer the question does not offer is still refused", async () => {
    expect(await answerLaneQuestion(store, manager(), { ...laneOf("L10", L10_ID), answer: "Store now, wire everything", citations: cite }, CATALOG, deps())).toMatchObject({ ok: false, error: "not_an_option" });
    expect(sent).toEqual([]);
    const out = await answerLaneQuestion(store, manager(), { ...laneOf("L10", L10_ID), answer: "Store now, wire later", reason: "Stays inside the item's Touches list.", citations: cite }, CATALOG, deps());
    expect(out).toMatchObject({ ok: true, answered: "lane", lane: "L10", run_id: RUN });
    expect(sent).toEqual([{ answers: { "0": "Store now, wire later (Recommended)" }, note: "Stays inside the item's Touches list." }]);
    expect(answered()).toEqual([expect.objectContaining({ by: MANAGER, kind: "LP-CLARIFY", lane: "L10", answer: "Store now, wire later (Recommended)", mode: "auto" })]);
    expect(answered()[0]).not.toHaveProperty("parts");
  });
});

describe("a lane question with two parts (L11, approval 147)", () => {
  it("is answered with one option per part, each checked against its own part; Loomwright gets both", async () => {
    const out = await answerLaneQuestion(store, manager(), { ...laneOf("L11", L11_ID), answers: ["Override and continue", "Enforce the rule"], citations: cite }, CATALOG, deps());
    expect(out).toMatchObject({ ok: true, answered: "lane", lane: "L11" });
    expect(sent).toEqual([{ answers: { "0": "Override and continue", "1": "Enforce the rule" } }]);
    const lane = JSON.parse(store.prepare("SELECT payload_json FROM events WHERE kind = 'lane_answered'").pluck().get() as string);
    expect(lane).toMatchObject({ by: MANAGER, label: "Override and continue / Enforce the rule", labels: ["Override and continue", "Enforce the rule"] });
    expect(answered()).toEqual([
      expect.objectContaining({
        kind: "LP-NO-GO",
        lane: "L11",
        answer: "Override and continue / Enforce the rule",
        parts: [
          { kind: "LP-NO-GO", question: L11_PARTS[0].question, answer: "Override and continue" },
          { kind: "LP-CLARIFY", question: L11_PARTS[1].question, answer: "Enforce the rule" },
        ],
      }),
    ]);
    const note = store.prepare("SELECT body FROM notifications ORDER BY id DESC LIMIT 1").pluck().get() as string;
    expect(note).toContain("Part 2 (LP-CLARIFY)");
    expect(note).toContain("Answer: Enforce the rule");
  });

  it("refuses one answer for two parts, a wrong count, a label of the other part, and a part's options off its catalog row; nothing is sent", async () => {
    const answer = (a: { answer?: string; answers?: readonly string[] }) => answerLaneQuestion(store, manager(), { ...laneOf("L11", L11_ID), ...a, citations: cite }, CATALOG, deps());
    expect(await answer({ answer: "Override and continue", answers: ["Override and continue", "Enforce the rule"] })).toMatchObject({ ok: false, error: "invalid_input" });
    expect(await answer({})).toMatchObject({ ok: false, error: "invalid_input" });
    expect(await answer({ answer: "Override and continue" })).toMatchObject({ ok: false, error: "parts_mismatch", message: expect.stringContaining("answers") });
    expect(await answer({ answers: ["Override and continue"] })).toMatchObject({ ok: false, error: "parts_mismatch" });
    expect(await answer({ answers: ["Override and continue", "Enforce the rule", "Abort"] })).toMatchObject({ ok: false, error: "parts_mismatch" });
    expect(await answer({ answers: ["Enforce the rule", "Override and continue"] })).toMatchObject({ ok: false, error: "not_an_option", message: expect.stringContaining("answers[0]") });
    expect(await answer({ answers: ["Override and continue", "Abort"] })).toMatchObject({ ok: false, error: "not_an_option", message: expect.stringContaining("part 2's") });
    expect(await answer({ answers: ["Override and continue", "Override and continue / Enforce the rule"] })).toMatchObject({ ok: false, error: "not_an_option" });
    // LP-NO-GO's labels are fixed by the catalog: a part that offers others is refused, as a one-part question is.
    inbox = l11().map((p, i) => (i === 0 ? { ...(p as object), options: ["Override", "Revise goal", "Abort"] } : p));
    expect(await answer({ answers: ["Override", "Enforce the rule"] })).toMatchObject({ ok: false, error: "labels_mismatch", message: expect.stringContaining("part 1's") });
    expect(sent).toEqual([]);
    expect(answered()).toEqual([]);
  });

  it("each part's gate is checked: with auto mode off, a part whose gate is human-only stays the owner's", async () => {
    const allowedCatalog: CatalogRead = { ok: true, version: "18.18.0", rows: parseCatalog("LP-NO-GO\tallowed\tOverride and continue|Revise goal|Abort\tp\nLP-CLARIFY\thuman-only\t(free text)\tp") };
    expect(setQuestionSettings(store, ws, { allowed_kinds: ["LP-NO-GO"], answer_cap: null, auto_mode: false }, allowedCatalog, T0)).toEqual({ ok: true });
    expect(await answerLaneQuestion(store, manager(), { ...laneOf("L11", L11_ID), answers: ["Override and continue", "Enforce the rule"], citations: cite }, allowedCatalog, deps())).toMatchObject({ ok: false, error: "kind_not_allowed" });
    expect(sent).toEqual([]);
  });

  it("an answered part is an earlier answer on its own gate: a later LP-CLARIFY on L11 must acknowledge it (D83)", async () => {
    expect(await answerLaneQuestion(store, manager(), { ...laneOf("L11", L11_ID), answers: ["Override and continue", "Enforce the rule"], citations: cite }, CATALOG, deps())).toMatchObject({ ok: true });
    const firstId = store.prepare("SELECT id FROM events WHERE kind = ?").pluck().get(ANSWERED_EVENT) as number;
    inbox = [{ ...L11_PARTS[1], lane: "L11", tool_use_id: "toolu_later", asked_at: "2026-12-12T19:30:00Z", options: ["Enforce the rule", "Allow manual_only targets"] }];
    const later = { ...laneOf("L11", "toolu_later"), answer: "Enforce the rule", citations: cite };
    expect(await answerLaneQuestion(store, manager(), later, CATALOG, deps())).toMatchObject({ ok: false, error: "prior_answers_unacknowledged", message: expect.stringContaining("Enforce the rule") });
    expect(await answerLaneQuestion(store, manager(), { ...later, prior_answers: [{ id: firstId, stance: "same" }] }, CATALOG, deps())).toMatchObject({ ok: true });
  });

  it("only part 2 differs from an earlier answer: held for the owner, naming part 2's gate and answer, nothing sent (PR #468 review)", async () => {
    const insert = store.prepare("INSERT INTO events (at, kind, actor, payload_json) VALUES (?, ?, 'kernel', ?)");
    const prior = Number(insert.run(T0.toISOString(), ANSWERED_EVENT, JSON.stringify({ by: MANAGER, kind: "LP-CLARIFY", workspace_id: ws, run_id: RUN, lane: "L11", answer: "Allow manual_only targets" })).lastInsertRowid);
    const out = await answerLaneQuestion(
      store,
      manager(),
      { ...laneOf("L11", L11_ID), answers: ["Override and continue", "Enforce the rule"], prior_answers: [{ id: prior, stance: "differs", why: "The brief now says every target is enforced." }], citations: cite },
      CATALOG,
      deps(),
    );
    expect(out).toMatchObject({ ok: true, applied: false, held: "contradicts_prior", prior_answers: [prior] });
    expect(sent).toEqual([]);
    const ev = JSON.parse(store.prepare("SELECT payload_json FROM events WHERE kind = 'run_question_escalated'").pluck().get() as string) as Record<string, unknown>;
    expect(ev).toMatchObject({
      lane: "L11", kind: "LP-CLARIFY", proposed_answer: "Enforce the rule", proposed_set: "Override and continue / Enforce the rule",
      conflicting_parts: [{ part: 2, kind: "LP-CLARIFY", answer: "Enforce the rule", prior_answers: [prior] }],
    });
    const body = store.prepare("SELECT body FROM notifications ORDER BY id DESC LIMIT 1").pluck().get() as string;
    expect(body).toContain("Proposed now, part 2 (LP-CLARIFY): Enforce the rule");
    expect(body).not.toContain("part 1");
  });

  it("a stop question's prior lookup lists every part of a multi-part answer; a coded gate's lists only its own part (PR #461 review)", async () => {
    expect(await answerLaneQuestion(store, manager(), { ...laneOf("L11", L11_ID), answers: ["Override and continue", "Enforce the rule"], citations: cite }, CATALOG, deps())).toMatchObject({ ok: true });
    const id = store.prepare("SELECT id FROM events WHERE kind = ?").pluck().get(ANSWERED_EVENT) as number;
    const of = (kind: string) => priorAnswers(store, ws, RUN, { kind, lanes: ["L11"] }).map((p) => ({ id: p.id, kind: p.kind, answer: p.answer }));
    expect(of(STOP_KIND)).toEqual([
      { id, kind: "LP-NO-GO", answer: "Override and continue" },
      { id, kind: "LP-CLARIFY", answer: "Enforce the rule" },
    ]);
    expect(of("LP-CLARIFY")).toEqual([{ id, kind: "LP-CLARIFY", answer: "Enforce the rule" }]);
    expect(of("LP-NO-GO")).toEqual([{ id, kind: "LP-NO-GO", answer: "Override and continue" }]);
    expect(of("LP-APPROACH")).toEqual([]);
  });

  it("takes more acknowledgements than one gate's priors: up to 10 per part, 12 here across L11's two gates (PR #461 review)", async () => {
    const insert = store.prepare("INSERT INTO events (at, kind, actor, payload_json) VALUES (?, ?, 'kernel', ?)");
    for (const [kind, answer] of [["LP-NO-GO", "Override and continue"], ["LP-CLARIFY", "Enforce the rule"]] as const) {
      for (let i = 0; i < 6; i++) insert.run(T0.toISOString(), ANSWERED_EVENT, JSON.stringify({ by: MANAGER, kind, workspace_id: ws, run_id: RUN, lane: "L11", answer }));
    }
    const ids = store.prepare("SELECT id FROM events WHERE kind = ? ORDER BY id").pluck().all(ANSWERED_EVENT) as number[];
    expect(ids).toHaveLength(12);
    const acks = ids.map((id) => ({ id, stance: "same" as const }));
    const args = { lane: laneOf("L11", L11_ID), answers: ["Override and continue", "Enforce the rule"], citations: cite, prior_answers: acks };
    const shape = z.object(QUESTION_TOOLS.find((t) => t.name === "kernel_run_question_answer")!.shape as z.ZodRawShape);
    expect(shape.safeParse(args).success).toBe(true);
    expect(MAX_PRIOR_ACKS).toBe(40);
    expect(shape.safeParse({ ...args, prior_answers: Array.from({ length: MAX_PRIOR_ACKS + 1 }, (_, i) => ({ id: i + 1, stance: "same" })) }).success).toBe(false);
    const direct = { ...laneOf("L11", L11_ID), answers: args.answers, citations: cite };
    expect(await answerLaneQuestion(store, manager(), { ...direct, prior_answers: acks.slice(0, 11) }, CATALOG, deps())).toMatchObject({ ok: false, error: "prior_answers_unacknowledged" });
    expect(await answerLaneQuestion(store, manager(), { ...direct, prior_answers: acks }, CATALOG, deps())).toMatchObject({ ok: true, answered: "lane" });
    expect(answered().at(-1)?.prior_answers).toHaveLength(12);
  });

  it("the wake shows every part and says to answer with answers, one option per part", async () => {
    await notifyLaneQuestions(store, { run, installOf, now: () => T1 });
    wakeManagersOnRunEvents(store, T1, CATALOG);
    const text = (JSON.parse(store.prepare("SELECT payload_json FROM event_queue WHERE source_ref = ?").pluck().get(`lw-manager-lane:1:L11:${L11_ID}`) as string) as { text: string }).text;
    expect(text).toContain("asks one question in 2 parts (LP-NO-GO, LP-CLARIFY)");
    expect(text).toContain("Part 1, LP-NO-GO: Item 190510");
    expect(text).toContain("Part 2, LP-CLARIFY: If I continue");
    expect(text).toContain("Options: Enforce the rule | Allow manual_only targets");
    expect(text).toContain(`pass answers (not answer): 2 options in part order`);
    const l10 = (JSON.parse(store.prepare("SELECT payload_json FROM event_queue WHERE source_ref = ?").pluck().get(`lw-manager-lane:1:L10:${L10_ID}`) as string) as { text: string }).text;
    expect(l10).toContain("asks LP-CLARIFY.");
    expect(l10).not.toContain("pass answers");
  });
});

describe("the wake of a question at the inbox's bounds (PR #461 review)", () => {
  it("shows every part's whole question and every option of 4 maximal parts; nothing is cut", async () => {
    const ID = "toolu_maxparts";
    // The inbox read's bounds (`lanes.ts`): question 2,000 characters, header 60, each option 200; 4 options per part.
    const parts = [1, 2, 3, 4].map((n) => ({
      header: `H${n}-${"X".repeat(57)}`,
      question: `${"q".repeat(1990)} END-OF-Q${n}`,
      options: [1, 2, 3, 4].map((o) => `P${n}O${o} ${"o".repeat(195)}`),
    }));
    for (const p of parts) expect([p.header.length, p.question.length, ...p.options.map((o) => o.length)]).toEqual([60, 2000, 200, 200, 200, 200]);
    inbox = parts.map((p) => ({ lane: "L12", tool_use_id: ID, asked_at: "2026-12-12T19:00:00Z", ...p }));
    await notifyLaneQuestions(store, { run, installOf, now: () => T1 });
    wakeManagersOnRunEvents(store, T1, CATALOG);
    const text = (JSON.parse(store.prepare("SELECT payload_json FROM event_queue WHERE source_ref = ?").pluck().get(`lw-manager-lane:1:L12:${ID}`) as string) as { text: string }).text;
    for (const [i, p] of parts.entries()) {
      expect(text).toContain(`Part ${i + 1}, ${p.header}: ${p.question}`);
      expect(text).toContain(`Options: ${p.options.join(" | ")}`);
    }
    expect(text).toContain("pass answers (not answer): 4 options in part order");
    expect(text).not.toContain("The kernel cut");
  });

  it("a fenced text past its bound says so after the fence, never silently", () => {
    expect(fence("short")).not.toContain("The kernel cut");
    const cut = fence(`${"a".repeat(4000)}TAIL`);
    expect(cut).not.toContain("TAIL");
    expect(cut).toMatch(/RUN_TEXT>>>\n\(The kernel cut 4 more characters of the text above; read the rest at its source\.\)$/);
  });
});

describe("the answer tool", () => {
  const tool = QUESTION_TOOLS.find((t) => t.name === "kernel_run_question_answer")!;
  const call = (args: Record<string, unknown>) => tool.handler(args as never, { store, sessionId: manager(), now: () => T1, sessions: {} } as never);

  it("describes the per-part shape and takes exactly one of answer or answers; answers for a lane or a card (D89)", async () => {
    expect(tool.description).toContain("answers = one per part/question");
    await expect(call({ lane: laneOf("L11", L11_ID), answer: "Abort", answers: ["Abort", "Enforce the rule"], citations: cite })).rejects.toThrow(/invalid_input/);
    await expect(call({ lane: laneOf("L11", L11_ID), citations: cite })).rejects.toThrow(/invalid_input/);
    // D89: answers reaches the card path (here no such card), and a stopped session never takes it.
    await expect(call({ approval_id: 147, answers: ["Override and continue", "Enforce the rule"], citations: cite })).rejects.toThrow(/not_found: no approval 147/);
    await expect(call({ session_id: 1, answers: ["go on"], citations: cite })).rejects.toThrow(/invalid_input: a stopped session takes one answer/);
  });
});
