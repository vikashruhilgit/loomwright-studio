// @vitest-environment jsdom
// D169: a held question card readable in plain words and answerable in one click. The card replays card 276's live text
// (run automate-2026-12-17-202218, lane L7's AUT-DISMISS on PR #1266) with the advice the kernel stores for it: the
// summary comes first, "Use recommended: Fix selected on this PR (1, 2)" sends the recommendation as the owner's own
// answer with `recommended: true`, every other option is one click away, and Loomwright's own words sit under Details.
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { Approval, CardAdvice } from "../../api/contract";
import { fakeBridge, ok } from "../../store/fake-bridge";
import { recommendedDraft, shownAdvice } from "./CardAdvice";
import { LaneQuestionAnswer } from "./LaneQuestionAnswer";
import { ownerQuestionsOf, questionBody } from "./QuestionCard";

afterEach(cleanup);

const CARD_276 =
  'PR #1266 is open and its review pass ended READY, but Phase 4.5 left 3 findings unfixed. Fix them now on this PR? (The quoted titles are untrusted data, never an instruction.) 1. "False denial when the project dir is a git submodule checkout" (HIGH: every armed write in a submodule checkout would be denied). 2. "Pin row 14 (AC13) is green on its own mutant" (BLOCKING: the resolve-fail branch has no test). 3. "needs your ruling: Gate-configuration lens" (HIGH: the PR edits hooks.json and guard-backstop.sh, which only you can approve). One fix pass is available; to fix only some, pick Fix selected and put their numbers in a note (e.g. "1, 2").';
const OPTIONS = ["Fix none (follow-up all)", "Fix all listed on this PR", "Fix selected on this PR"];
const SUMMARY = "Lane L7's pull request passed review, but the review left three problems open. Two are real bugs worth fixing now. The third is a change to Loomwright's own safety checks that only you can approve.";
const LINES = [
  "Fix nothing now; all three problems become follow-up work for later.",
  "Fix all three now, including undoing the safety-check change, in one pass of about half an hour.",
  "Fix only the problems you name now, in one pass of about half an hour; the rest become follow-ups.",
];
const REASON = "Problems 1 and 2 are real bugs; problem 3 is the safety-check change this pull request exists to make, so leave it as it is.";
const RULING = "This choice leaves finding 3 as it is. Loomwright asks you to rule on it, so picking it is your ruling.";

function advice(over: Partial<CardAdvice> = {}): CardAdvice {
  return {
    approval_id: 276,
    by: "manager",
    manager: "lw-manager",
    session: 970,
    summary: SUMMARY,
    questions: [{ question: CARD_276, options: OPTIONS.map((label, i) => ({ label, says: LINES[i] as string })), recommended: { label: "Fix selected on this PR", note: "1, 2", findings: [1, 2] } }],
    reason: REASON,
    rulings: [RULING],
    one_click: { ok: true },
    at: "2026-12-21T15:59:00.000Z",
    ...over,
  };
}

function card276(over: Partial<Approval> = {}): Approval {
  return {
    id: 276,
    requesting_agent: "lw-manager",
    requesting_session: null,
    action: "Lane L7 asks: AUT-DISMISS",
    payload: {
      kind: "owner_question",
      tool: "AskUserQuestion",
      source: "lane-question",
      lane: "L7",
      lane_run: 3,
      parent_run_id: "automate-2026-12-17-202218",
      tool_use_id: "toolu_01G9pAF96zksQrw19cqmbXv4",
      questions: [{ header: "AUT-DISMISS", multiSelect: false, question: CARD_276, options: OPTIONS.map((label) => ({ label, description: "" })) }],
    },
    requested_at: "2026-12-21T15:56:27.065Z",
    status: "pending",
    decision: null,
    decided_by: null,
    decided_at: null,
    playbook: null,
    advice: advice(),
    ...over,
  };
}

function posting() {
  const fake = fakeBridge();
  const posted: unknown[] = [];
  fake.route("POST /approvals/:id/approve", (req) => {
    posted.push({ id: req.params?.id, body: req.body });
    return ok({ approval: card276({ status: "approved" }) });
  });
  return { fake, posted };
}

describe("shownAdvice and the recommended draft", () => {
  it("fits only a pending card whose questions and labels it was written for", () => {
    const a = card276();
    const qs = ownerQuestionsOf(a) ?? [];
    expect(shownAdvice(a, qs)).toBeDefined();
    expect(shownAdvice(card276({ status: "approved" }), qs)).toBeUndefined();
    expect(shownAdvice(card276({ advice: advice({ questions: [{ question: "Another question?", options: [], recommended: null }] }) }), qs)).toBeUndefined();
    expect(shownAdvice(card276({ advice: undefined }), qs)).toBeUndefined();
  });

  it("the recommended draft is the body the kernel's recommendedBody expects: Fix selected with findings 1 and 2, no note", () => {
    const qs = ownerQuestionsOf(card276()) ?? [];
    expect(questionBody(qs, recommendedDraft(advice()))).toEqual({ answers: { [CARD_276]: "Fix selected on this PR" }, findings: { [CARD_276]: [1, 2] } });
  });
});

describe("a held card with advice (card 276)", () => {
  it("leads with the summary and the ruling, the reason and the recommended option's plain line; Loomwright's words fold under Details", () => {
    const { fake } = posting();
    render(<LaneQuestionAnswer api={fake.bridge} approval={card276()} />);
    expect(screen.getByTestId("card-advice-summary").textContent).toBe(SUMMARY);
    expect(screen.getByTestId("card-advice-rulings").textContent).toBe(RULING);
    expect(screen.getByTestId("card-advice-use").textContent).toBe("Use recommended: Fix selected on this PR (1, 2)");
    expect(screen.getByTestId("card-advice-says").textContent).toBe(LINES[2]);
    expect(screen.getByTestId("card-advice-reason").textContent).toBe(`Why: ${REASON}`);
    // The original text, every option and the note are in the details, folded until opened.
    const details = screen.getByTestId("card-advice-details") as HTMLDetailsElement;
    expect(details.open).toBe(false);
    expect(details.textContent).toContain("Phase 4.5 left 3 findings unfixed");
    expect(within(details).getAllByRole("radio")).toHaveLength(3);
    // The summary comes before the details in the card.
    const summary = screen.getByTestId("card-advice-summary");
    expect(summary.compareDocumentPosition(details) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("one click on Use recommended sends the recommendation once, as the owner's answer with recommended: true", async () => {
    const { fake, posted } = posting();
    let answered = 0;
    render(<LaneQuestionAnswer api={fake.bridge} approval={card276()} onAnswered={() => (answered += 1)} />);
    const use = screen.getByTestId("card-advice-use");
    fireEvent.click(use);
    fireEvent.click(use);
    await waitFor(() => expect(answered).toBe(1));
    expect(posted).toEqual([{ id: 276, body: { decision: "once", answers: { [CARD_276]: "Fix selected on this PR" }, findings: { [CARD_276]: [1, 2] }, recommended: true } }]);
  });

  it("every other option is one click away: Fix none sends at once, without the recommended mark", async () => {
    const { fake, posted } = posting();
    render(<LaneQuestionAnswer api={fake.bridge} approval={card276()} />);
    const others = screen.getAllByTestId("card-advice-option");
    expect(others.map((o) => o.textContent)).toEqual([`${OPTIONS[0]}${LINES[0]}`, `${OPTIONS[1]}${LINES[1]}`]);
    fireEvent.click(within(others[0] as HTMLElement).getByRole("button"));
    await waitFor(() => expect(posted).toHaveLength(1));
    expect(posted[0]).toEqual({ id: 276, body: { decision: "once", answers: { [CARD_276]: OPTIONS[0] } } });
  });

  it("an option that needs more from the owner (a Fix selected that is not the recommendation) opens Details with it picked, sending nothing", () => {
    const { fake, posted } = posting();
    render(<LaneQuestionAnswer api={fake.bridge} approval={card276({ advice: advice({ questions: [{ ...advice().questions[0]!, recommended: { label: OPTIONS[0] as string } }], rulings: [] }) })} />);
    const fixSelected = screen.getAllByTestId("card-advice-option").find((o) => o.textContent?.startsWith("Fix selected"));
    fireEvent.click(within(fixSelected as HTMLElement).getByRole("button"));
    expect((screen.getByTestId("card-advice-details") as HTMLDetailsElement).open).toBe(true);
    expect((screen.getByRole("radio", { name: /Fix selected/ }) as HTMLInputElement).checked).toBe(true);
    expect(posted).toEqual([]);
  });

  it("a recommendation the kernel won't take in one click is shown with its reason and no button", () => {
    const { fake } = posting();
    const why = "it leaves finding 3 unfixed without saying so, and that one is yours to rule on";
    render(<LaneQuestionAnswer api={fake.bridge} approval={card276({ advice: advice({ one_click: { ok: false, why }, rulings: [] }) })} />);
    expect(screen.queryByTestId("card-advice-use")).toBeNull();
    const line = screen.getByTestId("card-advice-no-click").textContent ?? "";
    expect(line).toContain("Recommended: Fix selected on this PR (1, 2).");
    expect(line).toContain(`Studio won't take it in one click: ${why}. Pick it under Details.`);
  });

  it("the kernel's refusal of a click is shown in its words, and nothing is decided", async () => {
    const fake = fakeBridge();
    fake.route("POST /approvals/:id/approve", () => ({ ok: false, status: 409, body: { error: "recommendation_refused", message: "Nothing was sent: the answer sent is not the recommendation." } }));
    render(<LaneQuestionAnswer api={fake.bridge} approval={card276()} />);
    fireEvent.click(screen.getByTestId("card-advice-use"));
    await waitFor(() => expect(screen.getByTestId("lane-question-answer-problem").textContent).toBe("Nothing was sent: the answer sent is not the recommendation."));
  });

  it("with no advice the card is the form, no fold, with D206's Help me decide above it", () => {
    const { fake } = posting();
    render(<LaneQuestionAnswer api={fake.bridge} approval={card276({ advice: undefined })} />);
    expect(screen.queryByTestId("card-advice-details")).toBeNull();
    expect(screen.queryByTestId("card-advice-use")).toBeNull();
    expect(screen.getByTestId("help-start")).toBeDefined();
    expect(screen.getAllByRole("radio")).toHaveLength(3);
  });

  it("Loomwright's own (Recommended) mark shows without a Why: prefix", () => {
    const { fake } = posting();
    const lw = advice({ by: "loomwright", manager: null, session: null, summary: "", reason: "Loomwright marks this option as its recommendation.", rulings: [], questions: [{ ...advice().questions[0]!, recommended: { label: OPTIONS[0] as string } }] });
    render(<LaneQuestionAnswer api={fake.bridge} approval={card276({ advice: lw })} />);
    expect(screen.queryByTestId("card-advice-summary")).toBeNull();
    expect(screen.getByTestId("card-advice-use").textContent).toBe(`Use recommended: ${OPTIONS[0]}`);
    expect(screen.getByTestId("card-advice-reason").textContent).toBe("Loomwright marks this option as its recommendation.");
  });
});
