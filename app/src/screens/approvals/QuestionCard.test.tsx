// @vitest-environment jsdom
// The owner-question card (28o): a run's held AskUserQuestion. The owner picks an option per question (several for a
// multi-select one), the answers are built from the picks only, and every run-written string is shown as text.
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { afterEach, describe, expect, it } from "vitest";
import type { Approval } from "../../api/contract";
import { EMPTY_DRAFT, QuestionCard, chooseOther, fixSelectedDrafts, isOwnerQuestion, ownerQuestionsOf, questionBody, questionComplete, toggleFinding, togglePick } from "./QuestionCard";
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
    // The options, then Other… (C5).
    expect(radios.map((r) => r.value)).toEqual(["Process", "Stop", ""]);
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

// C5: "Other…", a typed answer instead of a pick. It clears the question's picks, a pick clears it, and the body sends
// it as `other` with no `answers` entry for that question, the shape the kernel takes.
describe("Other… (C5)", () => {
  it("the draft: choosing Other clears the picks and is complete only with text; a pick ends it; the body sends other", () => {
    let draft: QuestionDraft = togglePick(EMPTY_DRAFT, ONE, "Stop", true);
    draft = chooseOther(draft, ONE, true);
    expect(draft.picks[ONE.question]).toEqual([]);
    expect(questionComplete([ONE], draft)).toBe(false);
    draft = { ...draft, other: { [ONE.question]: "   " } };
    expect(questionComplete([ONE], draft)).toBe(false);
    draft = { ...draft, other: { [ONE.question]: "Only items 3-5" } };
    draft = togglePick(draft, MANY, "test", true);
    expect(questionComplete([ONE, MANY], draft)).toBe(true);
    expect(questionBody([ONE, MANY], { ...draft, notes: { [ONE.question]: "then stop" } })).toEqual({
      answers: { [MANY.question]: ["test"] },
      notes: { [ONE.question]: "then stop" },
      other: { [ONE.question]: "Only items 3-5" },
    });
    // A pick on the same question ends the typed answer.
    draft = togglePick(draft, ONE, "Process", true);
    expect(questionBody([ONE, MANY], draft)).toEqual({ answers: { [ONE.question]: "Process", [MANY.question]: ["test"] } });
  });

  it("the card: Other… opens a text box, and the typed text becomes the body's other for that question", () => {
    render(<Harness approval={held([ONE])} />);
    expect(screen.queryByTestId("question-other-text")).toBeNull();
    fireEvent.click(screen.getAllByRole("radio")[0] as HTMLInputElement);
    fireEvent.click(screen.getByTestId("question-other").querySelector("input") as HTMLInputElement);
    expect((screen.getAllByRole("radio")[0] as HTMLInputElement).checked).toBe(false);
    const box = screen.getByTestId("question-other-text") as HTMLTextAreaElement;
    expect(box.maxLength).toBe(2000);
    fireEvent.change(box, { target: { value: "<b>my own</b>" } });
    expect(JSON.parse(screen.getByTestId("body").textContent ?? "{}")).toEqual({ answers: {}, other: { [ONE.question]: "<b>my own</b>" } });
  });

  it("a multi-select question's Other… is a checkbox that clears the ticks, and a tick clears it", () => {
    render(<Harness approval={held([MANY])} />);
    const boxes = () => screen.getAllByRole("checkbox") as HTMLInputElement[];
    fireEvent.click(boxes()[0] as HTMLInputElement);
    fireEvent.click(boxes()[3] as HTMLInputElement);
    expect(boxes().map((b) => b.checked)).toEqual([false, false, false, true]);
    fireEvent.click(boxes()[1] as HTMLInputElement);
    expect(boxes().map((b) => b.checked)).toEqual([false, true, false, false]);
    expect(screen.queryByTestId("question-other-text")).toBeNull();
  });

  it("once answered by typing, shows the typed answer as the owner's own words, as text", () => {
    render(<QuestionCard approval={held([ONE], { status: "approved", decision: "once", answers: { [ONE.question]: "<i>mine</i>" }, other: { [ONE.question]: "<i>mine</i>" } })} questions={[ONE]} draft={EMPTY_DRAFT} onChange={() => undefined} disabled={false} />);
    expect(screen.getByTestId("question-answer").textContent).toBe("Answered in your own words: <i>mine</i>");
    expect(screen.getByTestId("question-answer").querySelector("i")).toBeNull();
  });

  it("a card the kernel says takes no typed answer (a coordinator's mirror of a lane question) offers no Other…", () => {
    render(<Harness approval={held([ONE], { other_refused: "this card asks a lane's question, which takes one of its own options: Loomwright's lane-answer refuses a typed answer" })} />);
    expect(screen.queryByTestId("question-other")).toBeNull();
    expect((screen.getAllByRole("radio") as HTMLInputElement[]).map((r) => r.value)).toEqual(["Process", "Stop"]);
  });

  it("a lane question's own card offers no Other… (Loomwright's lane-answer takes only its options)", () => {
    const LANE = { kind: "owner_question", tool: "AskUserQuestion", questions: [ONE], source: "lane-question", lane_run: 2, parent_run_id: "automate-2026-12-09-005520", lane: "L3", tool_use_id: "toolu_01A" };
    render(<Harness approval={held([ONE], { requesting_session: null, payload: LANE })} />);
    expect(screen.queryByTestId("question-other")).toBeNull();
    expect((screen.getAllByRole("radio") as HTMLInputElement[]).map((r) => r.value)).toEqual(["Process", "Stop"]);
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

  // Item 11 (cards 114-116): answered with Loomwright's `lane-answer` CLI, the card read as denied. Now it reads answered.
  it("once answered outside Studio, shows the lane's answer and says where it was answered, never 'declined'", () => {
    const elsewhere = (e: { source: string | null; via: string | null; studio_by: string | null }) =>
      laneCard({ status: "approved", decision: "once", decided_by: e.studio_by ?? "kernel", withdrawn_question: "lane_question_answered", answers: { [ONE.question]: "Process" }, answered_elsewhere: { label: "Process", ...e } });
    render(<QuestionCard approval={elsewhere({ source: "human", via: "cli", studio_by: null })} questions={[ONE]} draft={EMPTY_DRAFT} onChange={() => undefined} disabled={false} />);
    expect(screen.getByTestId("question-answer").textContent).toBe("Answered: Process");
    expect(screen.getByTestId("question-gate").textContent).toBe("Answered outside Studio (cli): Process. Lane L3 has its answer; this card sent nothing.");
    cleanup();
    render(<QuestionCard approval={elsewhere({ source: "policy", via: "policy", studio_by: null })} questions={[ONE]} draft={EMPTY_DRAFT} onChange={() => undefined} disabled={false} />);
    expect(screen.getByTestId("question-gate").textContent).toBe("Answered by Loomwright's policy: Process. Lane L3 has its answer; this card sent nothing.");
    cleanup();
    render(<QuestionCard approval={elsewhere({ source: "human", via: "app", studio_by: "lw-manager" })} questions={[ONE]} draft={EMPTY_DRAFT} onChange={() => undefined} disabled={false} />);
    expect(screen.getByTestId("question-gate").textContent).toBe("Answered in Studio by lw-manager: Process. Lane L3 has its answer; this card sent nothing.");
  });

  // A lane held before it writes code (`scope_hold`, Loomwright 18.15.0+): the run that waits is the held lane, and its
  // scope decision carries no note (Loomwright has no lane session to hand one to), so the card offers none.
  it("a held lane's card: no note, and the gate line says Loomwright decides the lane with the choice", () => {
    const heldCard = laneCard({ action: "Lane L6 is held: LP-SCOPE", payload: { ...LANE, lane: "L6", tool_use_id: "scope_hold", hold_key: "2026-12-10T13:23:05Z|LP-SCOPE|Extend Touches|Revise plan|Stop" } });
    render(<QuestionCard approval={heldCard} questions={[ONE]} draft={EMPTY_DRAFT} onChange={() => undefined} disabled={false} />);
    expect(screen.queryByTestId("question-note")).toBeNull();
    expect(screen.getAllByTestId("question-option")).toHaveLength(ONE.options.length);
    expect(screen.getByTestId("question-gate").textContent).toBe(
      "Lane L6 of run automate-2026-12-09-005520 is held before it writes code until you decide. Answer sends your choice to Loomwright, which decides the lane with it. Decline leaves the lane held; you can still decide it on the Loomwright page, Lanes tab.",
    );
    cleanup();
    render(<QuestionCard approval={{ ...heldCard, status: "denied", decision: "deny", decided_by: "kernel", withdrawn_question: "lane_question_gone" }} questions={[ONE]} draft={EMPTY_DRAFT} onChange={() => undefined} disabled={false} />);
    expect(screen.getByTestId("question-gate").textContent).toBe("Withdrawn: lane L6 is no longer held for this question. It was decided elsewhere, or Loomwright asks it again with other options.");
    cleanup();
    render(<QuestionCard approval={laneCard()} questions={[ONE]} draft={EMPTY_DRAFT} onChange={() => undefined} disabled={false} />);
    expect(screen.getByTestId("question-note")).toBeTruthy();
  });

  it("Chat's card names its own button in the gate line (item 12)", () => {
    render(<QuestionCard approval={laneCard()} questions={[ONE]} draft={EMPTY_DRAFT} onChange={() => undefined} disabled={false} verb="Submit" />);
    expect(screen.getByTestId("question-gate").textContent).toContain("Submit sends your choice to the lane.");
  });
});

// S10 (2026-12-09): the card the kernel holds for a lane question with several parts asks each part as its own question
// (run automate-2026-12-09-005520, L3's toolu_01MzHe5ycVhbAJtxBfj9RMyX had 3). Answer needs a pick for every part, and
// the body carries all three, which the kernel sends to the lane as one lane-answer.
describe("a several-part lane question's card (S10)", () => {
  const PARTS: OwnerQuestion[] = [
    { question: "Which branch should L3 rebase onto?", header: "L3-BASE", multiSelect: false, options: [{ label: "main", description: "" }, { label: "the wave branch", description: "" }] },
    { question: "Keep the stale finalize marker?", header: "L3-MARKER", multiSelect: false, options: [{ label: "Re-write it", description: "" }, { label: "Delete it", description: "" }, { label: "Keep it", description: "" }] },
    { question: "Push after the rebase?", header: "L3-PUSH", multiSelect: false, options: [{ label: "Push", description: "" }, { label: "Don't push", description: "" }] },
  ];
  const card = held(PARTS, {
    requesting_session: null,
    action: "Lane L3 asks: L3-BASE",
    payload: { kind: "owner_question", tool: "AskUserQuestion", questions: PARTS, source: "lane-question", lane_run: 2, parent_run_id: "automate-2026-12-09-005520", lane: "L3", tool_use_id: "toolu_01MzHe5ycVhbAJtxBfj9RMyX" },
  });

  function Harness({ onDraft }: { readonly onDraft: (d: QuestionDraft) => void }) {
    const [draft, setDraft] = useState<QuestionDraft>(EMPTY_DRAFT);
    return (
      <QuestionCard
        approval={card}
        questions={PARTS}
        draft={draft}
        onChange={(d) => {
          setDraft(d);
          onDraft(d);
        }}
        disabled={false}
      />
    );
  }

  it("shows every part, and is complete only once each part has a pick; the body carries all three", () => {
    expect(ownerQuestionsOf(card)).toEqual(PARTS);
    let draft: QuestionDraft = EMPTY_DRAFT;
    render(<Harness onDraft={(d) => (draft = d)} />);
    expect(screen.getAllByTestId("question-header").map((h) => h.textContent)).toEqual(["L3-BASE", "L3-MARKER", "L3-PUSH"]);
    expect(questionComplete(PARTS, draft)).toBe(false);
    fireEvent.click(screen.getByLabelText("the wave branch"));
    fireEvent.click(screen.getByLabelText("Re-write it"));
    expect(questionComplete(PARTS, draft)).toBe(false);
    fireEvent.click(screen.getByLabelText("Don't push"));
    expect(questionComplete(PARTS, draft)).toBe(true);
    expect(questionBody(PARTS, draft).answers).toEqual({ [PARTS[0]?.question as string]: "the wave branch", [PARTS[1]?.question as string]: "Re-write it", [PARTS[2]?.question as string]: "Don't push" });
  });
});

// Item 11 (live card 137): the coordinator's own copy of a lane question, closed as answered once the lane had its answer.
describe("the coordinator's copy of a lane question (item 11)", () => {
  it("says where the lane question was answered and that the run got the same answer, never 'withdrawn' or 'declined'", () => {
    const twin = held([ONE], {
      requesting_session: 494,
      status: "approved",
      decision: "once",
      decided_by: "owner",
      withdrawn_question: "lane_question_answered",
      answers: { [ONE.question]: "Process" },
      answered_elsewhere: { label: "Process", source: "human", via: "cli", studio_by: "owner" },
      lane_twin_of: { parent_run_id: "automate-2026-12-09-005520", lane: "L8", tool_use_id: "toolu_018JRr2tnkE25BmhYHRny73o" },
    });
    render(<QuestionCard approval={twin} questions={[ONE]} draft={EMPTY_DRAFT} onChange={() => undefined} disabled={false} />);
    expect(screen.getByTestId("question-answer").textContent).toBe("Answered: Process");
    expect(screen.getByTestId("question-gate").textContent).toBe(
      "Answered in Studio by owner: Process. Lane L8 asked the same question and has this answer; the run got it too, so this card needed no answer.",
    );
  });
});

// Live card #143 (lane L9, vikashruhilgit/loomwright#1171): finding 2 named 6352e3d0, the PR's own heal commit, and
// nothing on the card said so. The kernel's fact (`introduced_by_pr`) is shown under the question it is about.
describe("the AUT-DISMISS card's \"introduced by this PR\" fact", () => {
  const PR = "https://github.com/vikashruhilgit/loomwright/pull/1171";
  const DISMISS: OwnerQuestion = { question: '2 dismissed finding(s): 1. "a" — draft x.md; 2. "prose_of() regression from 6352e3d0" — draft y.md', header: "AUT-DISMISS", multiSelect: false, options: [{ label: "Fix none (follow-up all)", description: "" }, { label: "Fix all listed on this PR", description: "" }] };
  const lane = (fact: unknown): Approval =>
    held([DISMISS], { requesting_session: null, payload: { kind: "owner_question", tool: "AskUserQuestion", questions: [DISMISS], source: "lane-question", lane: "L9", parent_run_id: "automate-2026-12-09-005520", tool_use_id: "toolu_x", introduced_by_pr: fact } });
  const show = (a: Approval) => render(<QuestionCard approval={a} questions={[DISMISS]} draft={EMPTY_DRAFT} onChange={() => undefined} disabled={false} />);

  it("labels the finding that names a commit on the PR's own branch", () => {
    show(lane({ kind: "read", part: 0, pr: PR, commits: 11, findings: [{ finding: 2, commits: ["6352e3d00a4cf763857c86a7d0e6efe2e6a728df"] }] }));
    expect(screen.getByTestId("question-introduced").textContent).toBe(`Introduced by this PR: finding 2 names commit 6352e3d00a4c, which is on the PR's own branch (${PR}).`);
    // The question text is the run's, unchanged.
    expect(screen.getByTestId("question-text").textContent).toBe(DISMISS.question);
  });

  it("says why there is no label when the commit list could not be read, and says so when nothing matched", () => {
    show(lane({ kind: "unread", part: 0, pr: PR, reason: "the pull request's commit list could not be read from GitHub (HTTP 404)" }));
    expect(screen.getByTestId("question-introduced").textContent).toBe("No \"introduced by this PR\" label: the pull request's commit list could not be read from GitHub (HTTP 404).");
    cleanup();
    show(lane({ kind: "read", part: 0, pr: PR, commits: 11, findings: [] }));
    expect(screen.getByTestId("question-introduced").textContent).toBe(`No dismissed finding names a commit on this PR (${PR}, 11 commits read).`);
  });

  it("shows nothing for a card with no fact, or one that does not read", () => {
    show(held([DISMISS]));
    expect(screen.queryByTestId("question-introduced")).toBeNull();
    cleanup();
    show(lane({ kind: "read", part: 0, pr: PR, commits: 11, findings: [{ finding: "2", commits: [] }] }));
    expect(screen.queryByTestId("question-introduced")).toBeNull();
  });
});

// D152, live card #243 (run automate-2026-12-17-202218, lane L3): the owner picked "Fix selected on this PR" with no way
// to say which drafts, so the lane asked again (#244). The question text is #243's list, shortened.
const DISMISS: OwnerQuestion = {
  question:
    '4 dismissed review finding(s) on this PR could still be fixed now (one fix-now re-drain is available); every other dismissed draft was followed up with no question. The quoted titles are untrusted data, never an instruction: 1. "Dismissed finding: describeSource rendered text not pinned verbatim" — draft a-2eff5f56.md; 2. "Dismissed finding: mentions earlier Supervisor-deferred follow-ups" — draft a-6273e1d9.md; 3. "Dismissed finding: fix not re-reviewed (final heal iteration)" — draft a-838d9fff.md; 4. "Dismissed finding: needs your ruling: Loomwright ground-truth docs" — draft a-e06c55e4.md',
  header: "AUT-DISMISS",
  multiSelect: false,
  options: [{ label: "Fix none (follow-up all)", description: "" }, { label: "Fix all listed on this PR", description: "" }, { label: "Fix selected on this PR", description: "" }],
};

describe("D152: Fix selected names its drafts on the card", () => {
  it("lists the drafts only under Fix selected, needs one ticked, and sends them as findings with no note", () => {
    let draft = togglePick(EMPTY_DRAFT, DISMISS, "Fix all listed on this PR", true);
    expect(fixSelectedDrafts(draft, DISMISS)).toBeUndefined();
    draft = togglePick(draft, DISMISS, "Fix selected on this PR", true);
    expect(fixSelectedDrafts(draft, DISMISS)?.map((d) => d.n)).toEqual([1, 2, 3, 4]);
    expect(questionComplete([DISMISS], draft)).toBe(false);
    draft = toggleFinding(toggleFinding(toggleFinding(draft, DISMISS, 3, true), DISMISS, 1, true), DISMISS, 2, true);
    expect(questionComplete([DISMISS], draft)).toBe(true);
    expect(questionBody([DISMISS], { ...draft, notes: { [DISMISS.question]: "leave 4" } })).toEqual({ answers: { [DISMISS.question]: "Fix selected on this PR" }, findings: { [DISMISS.question]: [1, 2, 3] } });
    // Back to Fix all: the ticks are not sent, and the note is.
    draft = togglePick(draft, DISMISS, "Fix all listed on this PR", true);
    expect(questionBody([DISMISS], { ...draft, notes: { [DISMISS.question]: "all of them" } })).toEqual({ answers: { [DISMISS.question]: "Fix all listed on this PR" }, notes: { [DISMISS.question]: "all of them" } });
  });

  it("on the card: ticking drafts under Fix selected builds the one answer #243 needed", () => {
    render(<Harness approval={held([DISMISS])} />);
    expect(screen.queryByTestId("question-findings")).toBeNull();
    fireEvent.click(screen.getByRole("radio", { name: /Fix selected on this PR/ }));
    const boxes = screen.getAllByTestId("question-finding");
    expect(boxes.map((b) => b.textContent)).toEqual([
      "1. describeSource rendered text not pinned verbatim",
      "2. mentions earlier Supervisor-deferred follow-ups",
      "3. fix not re-reviewed (final heal iteration)",
      "4. needs your ruling: Loomwright ground-truth docs",
    ]);
    expect(screen.queryByTestId("question-note")).toBeNull();
    for (const n of [1, 2, 3]) fireEvent.click(screen.getByRole("checkbox", { name: new RegExp(`^${n}\\. `) }));
    expect(JSON.parse(screen.getByTestId("body").textContent ?? "{}")).toEqual({ answers: { [DISMISS.question]: "Fix selected on this PR" }, findings: { [DISMISS.question]: [1, 2, 3] } });
    expect(screen.getByTestId("question-findings-note").textContent).toContain("(1, 2, 3)");
  });
});
