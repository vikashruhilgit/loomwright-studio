// @vitest-environment jsdom
// D120: under a question card, "Always answer <kind> this way" makes the owner's pick standing (one owner route), an
// option the kernel refuses is listed with its reason and can't be picked, Undo is one click, and "Let the Manager
// answer <kind>" adds the kind to the project's allowed kinds through the D57 owner route.
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { Approval, CardStandingResponse, ProjectQuestionSettingsResponse, StandingAnswer } from "../../api/contract";
import { fakeBridge, ok } from "../../store/fake-bridge";
import type { OwnerQuestion } from "./QuestionCard";
import { StandingAnswerPanel } from "./StandingAnswer";

afterEach(cleanup);

const Q: OwnerQuestion = {
  header: "LP-SAVE-NOTE",
  question: "Launch Pad brief for 'host limits': Plan Review PASSED. Save it?",
  multiSelect: false,
  options: [
    { label: "Save and exit", description: "" },
    { label: "Stop", description: "" },
  ],
};

const card: Approval = {
  id: 197,
  requesting_agent: "lw-manager",
  requesting_session: null,
  action: "Lane L8 asks: LP-SAVE-NOTE",
  payload: { kind: "owner_question", tool: "AskUserQuestion", questions: [Q] },
  requested_at: "2026-12-16T10:00:00.000Z",
  status: "pending",
  decision: null,
  decided_by: null,
  decided_at: null,
  playbook: null,
};

const standing = (over: Partial<StandingAnswer> = {}): StandingAnswer => ({ id: 3, workspace_id: 5, playbook: null, kind: "LP-SAVE-NOTE", answer: "Save and exit", from_approval: 197, set_at: "2026-12-17T10:00:00.000Z", revoked_at: null, revoked_by: null, applied: 0, last_applied_at: null, ...over });

const settings = (over: Partial<ProjectQuestionSettingsResponse> = {}): ProjectQuestionSettingsResponse => ({ workspace_id: 5, allowed_kinds: [], set_at: null, answers_nothing: true, selectable: ["LP-SAVE-NOTE"], auto_mode: false, ...over }) as ProjectQuestionSettingsResponse;

function kernel(live: CardStandingResponse["questions"][number]["live"] = null, s: ProjectQuestionSettingsResponse = settings()) {
  const fake = fakeBridge();
  const state = { live, settings: s, posts: [] as { path: string; params: unknown; body: unknown }[] };
  fake.route("GET /approvals/:id/standing-answer", () =>
    ok({
      approval_id: 197,
      workspace_id: 5,
      playbook: null,
      questions: [{ kind: "LP-SAVE-NOTE", live: state.live, options: [{ label: "Save and exit", allowed: true }, { label: "Stop", allowed: false, error: "owner_only_option", message: "an option that stops work stays yours on every card" }] }],
    } satisfies CardStandingResponse),
  );
  fake.route("GET /loomwright/workspaces/:id/manager/questions", () => ok(state.settings));
  fake.route("POST /approvals/:id/standing-answer", (req) => {
    state.posts.push({ path: "POST /approvals/:id/standing-answer", params: req.params, body: req.body });
    state.live = { id: 3, answer: "Save and exit", playbook: null };
    return ok({ standing_answer: standing() });
  });
  fake.route("POST /standing-answers/:id/revoke", (req) => {
    state.posts.push({ path: "POST /standing-answers/:id/revoke", params: req.params, body: req.body });
    state.live = null;
    return ok({ standing_answer: standing({ revoked_at: "2026-12-17T11:00:00.000Z", revoked_by: "owner" }) });
  });
  fake.route("PUT /loomwright/workspaces/:id/manager/questions", (req) => {
    state.posts.push({ path: "PUT /loomwright/workspaces/:id/manager/questions", params: req.params, body: req.body });
    state.settings = settings({ allowed_kinds: [{ kind: "LP-SAVE-NOTE", state: "selectable" }], answers_nothing: false });
    return ok(state.settings);
  });
  return { fake, state };
}

describe("StandingAnswerPanel", () => {
  it("makes the owner's pick standing with one POST, lists the refused option with the kernel's reason, and offers no way to pick it", async () => {
    const { fake, state } = kernel();
    render(<StandingAnswerPanel api={fake.bridge} approval={card} questions={[Q]} draft={{ picks: {}, notes: {} }} />);
    fireEvent.click(await screen.findByTestId("standing-open"));
    const form = screen.getByTestId("standing-form");
    expect(within(form).getAllByTestId("standing-option")).toHaveLength(1);
    expect(within(form).getByTestId("standing-refused").textContent).toBe("Stop: never standing. an option that stops work stays yours on every card");
    expect(state.posts).toEqual([]);
    fireEvent.click(within(form).getByTestId("standing-make"));
    await waitFor(() => expect(screen.getByTestId("standing-live").textContent).toContain("Studio answers LP-SAVE-NOTE with “Save and exit” for you in this project."));
    expect(state.posts).toEqual([{ path: "POST /approvals/:id/standing-answer", params: { id: 197 }, body: { answer: "Save and exit", question: 0, scope: "project" } }]);
    expect(screen.getByTestId("standing-done").textContent).toContain("Done.");
  });

  it("shows a live standing answer and undoes it with one POST", async () => {
    const { fake, state } = kernel({ id: 3, answer: "Save and exit", playbook: null });
    render(<StandingAnswerPanel api={fake.bridge} approval={card} questions={[Q]} draft={{ picks: {}, notes: {} }} />);
    fireEvent.click(await screen.findByTestId("standing-undo"));
    await screen.findByTestId("standing-open");
    expect(state.posts).toEqual([{ path: "POST /standing-answers/:id/revoke", params: { id: 3 }, body: undefined }]);
    expect(screen.getByTestId("standing-done").textContent).toContain("Undone.");
  });

  it("routes the kind to the Manager through the allowed-kinds owner route, and says so in auto mode", async () => {
    const { fake, state } = kernel();
    render(<StandingAnswerPanel api={fake.bridge} approval={card} questions={[Q]} draft={{ picks: {}, notes: {} }} />);
    fireEvent.click(await screen.findByTestId("standing-manager-add"));
    await screen.findByTestId("standing-manager-allowed");
    expect(state.posts).toEqual([{ path: "PUT /loomwright/workspaces/:id/manager/questions", params: { id: 5 }, body: { allowed_kinds: ["LP-SAVE-NOTE"], auto_mode: false } }]);
    cleanup();
    const auto = kernel(null, settings({ auto_mode: true }));
    render(<StandingAnswerPanel api={auto.fake.bridge} approval={card} questions={[Q]} draft={{ picks: {}, notes: {} }} />);
    expect((await screen.findByTestId("standing-manager-auto")).textContent).toBe("Your Manager answers LP-SAVE-NOTE already: auto mode is on for this project.");
  });

  it("draws nothing for a card of no saved project", async () => {
    const fake = fakeBridge();
    let read = 0;
    fake.route("GET /approvals/:id/standing-answer", () => {
      read += 1;
      return ok({ approval_id: 197, workspace_id: null, playbook: null, questions: [] } satisfies CardStandingResponse);
    });
    const { container } = render(<StandingAnswerPanel api={fake.bridge} approval={card} questions={[Q]} draft={{ picks: {}, notes: {} }} />);
    await waitFor(() => expect(read).toBe(1));
    expect(container.innerHTML).toBe("");
  });
});
