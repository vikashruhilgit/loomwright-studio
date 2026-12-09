// @vitest-environment jsdom
// The owner-question card (28o): a run's held AskUserQuestion. The owner picks an option per question (several for a
// multi-select one), the answers are built from the picks only, and every run-written string is shown as text.
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { afterEach, describe, expect, it } from "vitest";
import type { Approval } from "../../api/contract";
import { EMPTY_DRAFT, QuestionCard, isOwnerQuestion, ownerQuestionsOf, questionBody, questionComplete, togglePick } from "./QuestionCard";
import type { OwnerQuestion, QuestionDraft } from "./QuestionCard";

afterEach(cleanup);

const ONE: OwnerQuestion = { question: "Process the queue?", header: "AUT-QUEUE", multiSelect: false, options: [{ label: "Process", description: "Go on" }, { label: "Stop", description: "" }] };
const MANY: OwnerQuestion = { question: "Which checks?", header: "Checks", multiSelect: true, options: [{ label: "lint", description: "" }, { label: "test", description: "" }, { label: "build", description: "" }] };

function held(questions: unknown, overrides: Partial<Approval> = {}): Approval {
  return {
    id: 9,
    requesting_agent: "wright",
    requesting_session: 309,
    action: "Question: AUT-QUEUE",
    payload: { kind: "owner_question", tool: "AskUserQuestion", questions },
    requested_at: "2026-12-06T02:14:00.000Z",
    status: "pending",
    decision: null,
    decided_by: null,
    decided_at: null,
    playbook: null,
    ...overrides,
  };
}

describe("ownerQuestionsOf", () => {
  it("reads the questions from an owner-question payload, and nothing else", () => {
    expect(ownerQuestionsOf(held([ONE, MANY]))).toEqual([ONE, MANY]);
    expect(isOwnerQuestion(held([ONE]))).toBe(true);
    expect(ownerQuestionsOf(held([ONE], { payload: { tool: "AskUserQuestion", input: { questions: [ONE] } } }))).toBeUndefined();
    expect(ownerQuestionsOf(held([]))).toBeUndefined();
    expect(ownerQuestionsOf(held([{ ...ONE, options: [{ label: 3 }] }]))).toBeUndefined();
  });
});

describe("the picks", () => {
  it("one label for a single-select question (a new pick replaces it), several in option order for a multi-select one", () => {
    let draft: QuestionDraft = EMPTY_DRAFT;
    expect(questionComplete([ONE, MANY], draft)).toBe(false);
    draft = togglePick(draft, ONE, "Process", true);
    draft = togglePick(draft, ONE, "Stop", true);
    draft = togglePick(draft, MANY, "build", true);
    draft = togglePick(draft, MANY, "lint", true);
    expect(questionComplete([ONE, MANY], draft)).toBe(true);
    expect(questionBody([ONE, MANY], draft)).toEqual({ answers: { [ONE.question]: "Stop", [MANY.question]: ["lint", "build"] } });
    draft = togglePick(draft, MANY, "lint", false);
    expect(questionBody([ONE, MANY], { ...draft, notes: { [ONE.question]: "not now", [MANY.question]: " " } })).toEqual({
      answers: { [ONE.question]: "Stop", [MANY.question]: ["build"] },
      notes: { [ONE.question]: "not now" },
    });
  });
});

function Harness({ approval }: { readonly approval: Approval }) {
  const [draft, setDraft] = useState<QuestionDraft>(EMPTY_DRAFT);
  const questions = ownerQuestionsOf(approval) ?? [];
  return (
    <>
      <QuestionCard approval={approval} questions={questions} draft={draft} onChange={setDraft} disabled={false} />
      <output data-testid="body">{JSON.stringify(questionBody(questions, draft))}</output>
    </>
  );
}

describe("QuestionCard", () => {
  it("draws each question with its options, nothing picked, and a pick becomes the answer", () => {
    render(<Harness approval={held([ONE])} />);
    expect(screen.getByTestId("question-header").textContent).toBe("AUT-QUEUE");
    expect(screen.getByTestId("question-text").textContent).toBe("Process the queue?");
    const radios = screen.getAllByRole("radio") as HTMLInputElement[];
    expect(radios.map((r) => r.value)).toEqual(["Process", "Stop"]);
    expect(radios.some((r) => r.checked)).toBe(false);
    fireEvent.click(radios[0] as HTMLInputElement);
    expect(JSON.parse(screen.getByTestId("body").textContent ?? "{}")).toEqual({ answers: { [ONE.question]: "Process" } });
  });

  it("shows run-written text as text, never as markup", () => {
    const evil: OwnerQuestion = { question: "<img src=x onerror=alert(1)>?", header: "H\u001b[2J", multiSelect: false, options: [{ label: "<b>a</b>", description: "" }, { label: "b", description: "" }] };
    const { container } = render(<Harness approval={held([evil])} />);
    expect(container.querySelector("img")).toBeNull();
    expect(container.querySelector("b")).toBeNull();
    expect(screen.getByTestId("question-text").textContent).toBe("<img src=x onerror=alert(1)>?");
    expect(screen.getByTestId("question-header").textContent).toBe("H\\x1b[2J");
  });

  it("once decided, shows the owner's answer and note read-only, or that the kernel withdrew it", () => {
    render(<QuestionCard approval={held([ONE], { status: "approved", decision: "once", answers: { [ONE.question]: "Process" }, notes: { [ONE.question]: "go" } })} questions={[ONE]} draft={EMPTY_DRAFT} onChange={() => undefined} disabled={false} />);
    expect(screen.queryAllByRole("radio")).toHaveLength(0);
    expect(screen.getByTestId("question-answer").textContent).toBe("Answered: Process");
    expect(screen.getByTestId("question-note-read").textContent).toBe("Note: go");
    cleanup();
    render(<QuestionCard approval={held([ONE], { status: "denied", decision: "deny", decided_by: "kernel", withdrawn_question: "session_ended" })} questions={[ONE]} draft={EMPTY_DRAFT} onChange={() => undefined} disabled={false} />);
    expect(screen.getByTestId("question-gate").textContent).toMatch(/Withdrawn by the kernel/);
  });
});

// S5 (2026-12-09): a lane's question held by the kernel itself (no session). The run that waits is the lane, and the kernel
// sends the answer there; the gate line says so, and why the kernel withdrew one.
describe("a lane question's card (S5)", () => {
  const LANE = { kind: "owner_question", tool: "AskUserQuestion", questions: [ONE], source: "lane-question", lane_run: 2, parent_run_id: "automate-2026-12-09-005520", lane: "L3", tool_use_id: "toolu_01A" };
  const laneCard = (overrides: Partial<Approval> = {}): Approval => held([ONE], { requesting_session: null, action: "Lane L3 asks: AUT-QUEUE", payload: LANE, ...overrides });

  it("says the lane waits and that Answer sends the choice to the lane", () => {
    render(<QuestionCard approval={laneCard()} questions={[ONE]} draft={EMPTY_DRAFT} onChange={() => undefined} disabled={false} />);
    expect(screen.getByTestId("question-gate").textContent).toBe(
      "Lane L3 of run automate-2026-12-09-005520 waits until you answer. Answer sends your choice to the lane. Decline leaves the lane waiting; you can still answer it on the Loomwright page, Lanes tab.",
    );
  });

  it("once answered, says it went to the lane; once withdrawn, says why", () => {
    render(<QuestionCard approval={laneCard({ status: "approved", decision: "once", answers: { [ONE.question]: "Process" } })} questions={[ONE]} draft={EMPTY_DRAFT} onChange={() => undefined} disabled={false} />);
    expect(screen.getByTestId("question-gate").textContent).toBe("Studio sends your answer to lane L3. If it can't, you get a notification.");
    cleanup();
    render(<QuestionCard approval={laneCard({ status: "denied", decision: "deny", decided_by: "kernel", withdrawn_question: "lane_question_gone" })} questions={[ONE]} draft={EMPTY_DRAFT} onChange={() => undefined} disabled={false} />);
    expect(screen.getByTestId("question-gate").textContent).toBe("Withdrawn: lane L3 no longer asks this. It was answered elsewhere, or asked again as a new question.");
    cleanup();
    render(<QuestionCard approval={laneCard({ status: "denied", decision: "deny", decided_by: "kernel", withdrawn_question: "lane_run_closed" })} questions={[ONE]} draft={EMPTY_DRAFT} onChange={() => undefined} disabled={false} />);
    expect(screen.getByTestId("question-gate").textContent).toBe("Withdrawn: the run closed before you answered.");
  });
});
