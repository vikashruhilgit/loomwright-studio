// @vitest-environment jsdom
// A lane question answered where the lane is shown (2026-12-12): the kernel-held lane card, from the shared approvals
// read, drawn with the Approvals screen's QuestionCard; Answer posts the Approvals screen's own request once.
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { Approval } from "../../api/contract";
import { fakeBridge, ok } from "../../store/fake-bridge";
import { LaneQuestionAnswer, LaneQuestionAnswers, pendingLaneCards } from "./LaneQuestionAnswer";

afterEach(cleanup);

const RUN = "automate-2026-12-09-005520";
const Q = "Launch Pad brief for 'host limits' (lane L8): Plan Review PASSED on attempt 3/3. Save it?";

function laneCard(id: number, lane: string, over: Partial<Approval> = {}, multi = false): Approval {
  return {
    id,
    requesting_agent: "lw-manager",
    requesting_session: null,
    action: `Lane ${lane} asks: LP-SAVE-NOTE`,
    payload: {
      kind: "owner_question",
      tool: "AskUserQuestion",
      source: "lane-question",
      lane,
      lane_run: 2,
      parent_run_id: RUN,
      tool_use_id: `toolu_${id}`,
      questions: [{ header: "LP-SAVE-NOTE", multiSelect: multi, question: Q, options: [{ label: "Save and exit", description: "" }, { label: "Discard", description: "" }] }],
    },
    requested_at: "2026-12-11T19:37:04.325Z",
    status: "pending",
    decision: null,
    decided_by: null,
    decided_at: null,
    playbook: null,
    ...over,
  };
}

describe("pendingLaneCards", () => {
  it("keeps only pending lane question cards of the run (and lane), oldest first", () => {
    const coordinatorCopy: Approval = { ...laneCard(131, "L8"), requesting_session: 487, payload: { kind: "owner_question", tool: "AskUserQuestion", questions: [] } };
    const all = [laneCard(133, "L7"), laneCard(130, "L8"), laneCard(132, "L9", { status: "approved" }), laneCard(140, "L1", { payload: { ...(laneCard(140, "L1").payload as object), parent_run_id: "automate-other" } }), coordinatorCopy];
    expect(pendingLaneCards(all, RUN).map((a) => a.id)).toEqual([130, 133]);
    expect(pendingLaneCards(all, RUN, "L8").map((a) => a.id)).toEqual([130]);
    expect(pendingLaneCards(undefined, RUN)).toEqual([]);
  });
});

describe("LaneQuestionAnswer", () => {
  it("first click: one press of Answer after picking sends exactly one approve, with the pick and the note", async () => {
    const fake = fakeBridge();
    const posted: unknown[] = [];
    fake.route("POST /approvals/:id/approve", (req) => {
      posted.push({ id: req.params?.id, body: req.body });
      return ok({ approval: laneCard(130, "L8", { status: "approved" }) });
    });
    let answered = 0;
    render(<LaneQuestionAnswer api={fake.bridge} approval={laneCard(130, "L8")} onAnswered={() => (answered += 1)} />);
    const send = screen.getByTestId("lane-question-answer-send") as HTMLButtonElement;
    expect(send.disabled).toBe(true);
    fireEvent.click(screen.getByRole("radio", { name: /Save and exit/ }));
    // The owner's focus is in the note when they press Answer: the press still lands on the first click.
    const note = screen.getByTestId("question-note");
    note.focus();
    fireEvent.change(note, { target: { value: "minor notes only" } });
    expect(send.disabled).toBe(false);
    fireEvent.click(send);
    fireEvent.click(send);
    await waitFor(() => expect(answered).toBe(1));
    expect(posted).toEqual([{ id: 130, body: { decision: "once", answers: { [Q]: "Save and exit" }, notes: { [Q]: "minor notes only" } } }]);
    expect(screen.getByTestId("lane-question-answer-card").getAttribute("href")).toBe("#/approvals/130");
  });

  it("a multi-select question sends every pick; a card decided elsewhere shows the kernel's words", async () => {
    const fake = fakeBridge();
    const bodies: unknown[] = [];
    fake.route("POST /approvals/:id/approve", (req) => {
      bodies.push(req.body);
      return { ok: false, status: 409, body: { error: "approval_not_pending", message: "Approval 130 was already decided." } };
    });
    render(<LaneQuestionAnswer api={fake.bridge} approval={laneCard(130, "L8", {}, true)} />);
    fireEvent.click(screen.getByRole("checkbox", { name: /Discard/ }));
    fireEvent.click(screen.getByRole("checkbox", { name: /Save and exit/ }));
    fireEvent.click(screen.getByTestId("lane-question-answer-send"));
    await waitFor(() => expect(screen.getByRole("alert").textContent).toBe("Approval 130 was already decided. Nothing was sent."));
    expect(bodies).toEqual([{ decision: "once", answers: { [Q]: ["Save and exit", "Discard"] } }]);
  });
});

describe("Decline", () => {
  it("sends the Approvals screen's deny, with no pick needed", async () => {
    const fake = fakeBridge();
    fake.route("POST /approvals/:id/deny", () => ok({ approval: laneCard(130, "L8", { status: "denied" }) }));
    let answered = 0;
    render(<LaneQuestionAnswer api={fake.bridge} approval={laneCard(130, "L8")} onAnswered={() => (answered += 1)} />);
    fireEvent.click(screen.getByTestId("lane-question-answer-decline"));
    await waitFor(() => expect(answered).toBe(1));
    expect(fake.requestsTo("POST /approvals/:id/deny").map((r) => r.req.params)).toEqual([{ id: 130 }]);
    expect(fake.requestsTo("POST /approvals/:id/approve")).toHaveLength(0);
  });
});

describe("LaneQuestionAnswers", () => {
  it("reads the shared approvals and drops a card once a read says it is decided", async () => {
    const fake = fakeBridge();
    let decided = false;
    fake.route("GET /approvals", () => ok({ approvals: [laneCard(130, "L8", decided ? { status: "approved" } : {}), laneCard(133, "L7")] }));
    fake.route("POST /approvals/:id/approve", () => {
      decided = true;
      return ok({ approval: laneCard(130, "L8", { status: "approved" }) });
    });
    render(<LaneQuestionAnswers api={fake.bridge} run={RUN} lane="L8" />);
    const form = await screen.findByTestId("lane-question-answer");
    expect(form.getAttribute("data-approval")).toBe("130");
    fireEvent.click(within(form).getByRole("radio", { name: /Save and exit/ }));
    fireEvent.click(within(form).getByTestId("lane-question-answer-send"));
    await waitFor(() => expect(screen.queryByTestId("lane-question-answer")).toBeNull());
  });
});
