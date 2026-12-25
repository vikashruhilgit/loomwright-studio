// @vitest-environment jsdom
// D120: the Manager and questions list of the project's standing answers. Live ones first with what each answers, how often it
// has, and Undo (one owner route); undone or replaced ones kept below for the record; a refusal is shown in words.
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { StandingAnswer } from "../../api/contract";
import { fakeBridge, ok } from "../../store/fake-bridge";
import { StandingAnswers } from "./StandingAnswers";
import { refused } from "./test-fixtures";

afterEach(cleanup);

const row = (over: Partial<StandingAnswer> = {}): StandingAnswer => ({ id: 3, workspace_id: 5, playbook: null, kind: "LP-SAVE-NOTE", answer: "Save and exit", from_approval: 197, set_at: "2026-12-17T10:00:00.000Z", revoked_at: null, revoked_by: null, applied: 2, last_applied_at: "2026-12-17T12:00:00.000Z", ...over });

describe("StandingAnswers (Manager and questions)", () => {
  it("lists live answers, undoes one with one POST, and keeps the undone one below", async () => {
    const fake = fakeBridge();
    let rows = [row(), row({ id: 1, kind: "LP-SCOPE", answer: "Extend Touches", revoked_at: "2026-12-16T09:00:00.000Z", revoked_by: "replaced" })];
    const posts: unknown[] = [];
    fake.route("GET /standing-answers", (req) => {
      expect(req.query).toEqual({ workspace_id: "5" });
      return ok({ workspace_id: 5, standing_answers: rows });
    });
    fake.route("POST /standing-answers/:id/revoke", (req) => {
      posts.push(req.params);
      rows = rows.map((r) => (r.id === 3 ? row({ revoked_at: "2026-12-17T13:00:00.000Z", revoked_by: "owner" }) : r));
      return ok({ standing_answer: rows[0] });
    });
    render(<StandingAnswers api={fake.bridge} workspace={5} pollMs={0} words={{ "LP-SAVE-NOTE": "The plan passed its review with notes" }} />);
    const live = await screen.findByTestId("loomwright-settings-standing-live");
    expect(within(live).getAllByTestId("loomwright-settings-standing-row")).toHaveLength(1);
    // Loomwright's words lead, with the code beside them.
    expect(live.textContent).toContain("The plan passed its review with notes LP-SAVE-NOTE");
    expect(live.textContent).toContain("Save and exit");
    fireEvent.click(within(live).getByTestId("loomwright-settings-standing-undo"));
    await screen.findByTestId("loomwright-settings-standing-none");
    expect(posts).toEqual([{ id: 3 }]);
    // The undone one keeps the same words, and a kind with none its code.
    const past = screen.getAllByRole("listitem", { hidden: true }).map((li) => li.textContent);
    expect(past).toEqual([expect.stringMatching(/^The plan passed its review with notes LP-SAVE-NOTE → “Save and exit” · answered 2 · undone /), expect.stringMatching(/^LP-SCOPE → “Extend Touches” · answered 2 · replaced /)]);
  });

  it("shows the kernel's refusal in words and changes nothing", async () => {
    const fake = fakeBridge();
    fake.route("GET /standing-answers", () => ok({ workspace_id: 5, standing_answers: [row()] }));
    fake.route("POST /standing-answers/:id/revoke", () => refused(409, "already_revoked", "standing answer 3 is already undone"));
    render(<StandingAnswers api={fake.bridge} workspace={5} pollMs={0} />);
    fireEvent.click(await screen.findByTestId("loomwright-settings-standing-undo"));
    await waitFor(() => expect(screen.getByTestId("loomwright-settings-standing-problem").textContent).toContain("standing answer 3 is already undone"));
  });

  it("not read: says some may still be in use, never that there are none", async () => {
    const fake = fakeBridge();
    fake.route("GET /standing-answers", () => refused(500, "boom", "no"));
    render(<StandingAnswers api={fake.bridge} workspace={5} pollMs={0} />);
    await waitFor(() => expect(screen.getByTestId("loomwright-settings-standing-state").textContent).toContain("Can't read the standing answers. Some may still be in use."));
    expect(screen.queryByTestId("loomwright-settings-standing-none")).toBeNull();
  });
});
