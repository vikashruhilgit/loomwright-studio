// @vitest-environment jsdom
// D203: the questions the project's Manager answered, in Insights: newest first with how many there are in all, the
// reason and quotes folded, older ones a page at a time, the tab's search over what is shown, and no count and no
// "none" when they can't be read. Shown also on a Loomwright with no other report.
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { ManagerAnswer } from "../../api/contract";
import { type FakeBridge, fakeBridge, ok } from "../../store/fake-bridge";
import { InsightsTab } from "./InsightsTab";
import { ANSWERS_PAGE, ManagerAnswers } from "./ManagerAnswers";
import { refused, workspace } from "./test-fixtures";

afterEach(cleanup);

const answer = (id: number, over: Partial<ManagerAnswer> = {}): ManagerAnswer => ({ id, at: "2026-12-06T10:00:00.000Z", by: "lw-manager", kind: "AUT-SUMMARY", workspace_id: 5, run_id: `run-${id}`, session: 40, question: `Question ${id}?`, answer: "Keep summary", citations: [{ file: ".supervisor/jobs/brief.md", quote: "keep the summary" }], ...over });

/** A kernel holding `all` (newest first) that pages as the real one does. */
function kernel(all: ManagerAnswer[]): FakeBridge & { all: ManagerAnswer[] } {
  const fake = fakeBridge() as FakeBridge & { all: ManagerAnswer[] };
  fake.all = all;
  fake.route("GET /loomwright/workspaces/:id/manager/answers", (req) => {
    const q = (req.query ?? {}) as { limit?: string; before?: string };
    const older = q.before === undefined ? fake.all : fake.all.filter((a) => a.id < Number(q.before));
    return ok({ workspace_id: 5, answers: older.slice(0, Number(q.limit ?? 100)), total: fake.all.length, first_at: "2026-12-06T10:00:00.000Z", handed: 0 });
  });
  return fake;
}
const many = (n: number): ManagerAnswer[] => Array.from({ length: n }, (_, i) => answer(n - i));
const mount = (fake: FakeBridge, query = "") => render(<ManagerAnswers api={fake.bridge} workspace={5} pollMs={10_000} query={query} />);
const items = () => screen.queryAllByTestId("loomwright-answer");

describe("the Manager's answers", () => {
  it("shows question, answer, run and who, with the reason and quotes folded", async () => {
    mount(kernel([answer(9, { kind: "AUT-WAIVE", answer: "Waive this step", mode: "auto", reason: "The e2e needs the deployed app.", post_merge_validation: "Run the app e2e on main", follow_up_task: 12 })]));
    const item = await screen.findByTestId("loomwright-answer");
    expect(item.textContent).toMatch(/lw-manager, run run-9, auto mode/);
    expect(item.textContent).toContain("Question 9?");
    expect(item.textContent).toContain("Waive this step");
    expect(within(item).getByTestId("loomwright-answer-follow-up").textContent).toBe("Check after the merge: Run the app e2e on main (task 12)");
    const fold = within(item).getByText("Why, and the evidence it quoted").closest("details") as HTMLDetailsElement;
    expect(fold.open).toBe(false);
    expect(within(fold).getByTestId("loomwright-answer-reason").textContent).toBe("The e2e needs the deployed app.");
    expect(within(fold).getByTestId("loomwright-answer-citation").textContent).toBe('.supervisor/jobs/brief.md: "keep the summary"');
    expect(fold.textContent).toContain("AUT-WAIVE");
  });

  it("counts them all and shows older ones a page at a time, each once", async () => {
    const fake = kernel(many(ANSWERS_PAGE + 5));
    mount(fake);
    await waitFor(() => expect(items()).toHaveLength(ANSWERS_PAGE));
    expect(screen.getByTestId("loomwright-answers-count").textContent).toBe(`${ANSWERS_PAGE + 5} since 6 December, newest first`);
    fireEvent.click(screen.getByRole("button", { name: "Show older answers" }));
    await waitFor(() => expect(items()).toHaveLength(ANSWERS_PAGE + 5));
    expect(new Set(items().map((i) => i.getAttribute("data-answer"))).size).toBe(ANSWERS_PAGE + 5);
    expect(items().at(-1)?.getAttribute("data-answer")).toBe("1");
    expect(screen.queryByRole("button", { name: "Show older answers" })).toBeNull();
  });

  it("a failed older page keeps what is shown and can be asked again", async () => {
    const fake = kernel(many(ANSWERS_PAGE + 5));
    mount(fake);
    await waitFor(() => expect(items()).toHaveLength(ANSWERS_PAGE));
    fake.route("GET /loomwright/workspaces/:id/manager/answers", () => refused(500, "boom", "no"));
    fireEvent.click(screen.getByRole("button", { name: "Show older answers" }));
    expect((await screen.findByRole("alert")).textContent).toMatch(/^The older answers can't be read/);
    expect(items()).toHaveLength(ANSWERS_PAGE);
    expect(screen.getByRole("button", { name: "Show older answers" })).toBeTruthy();
  });

  it("filters what is shown by the tab's search, and says when none shown matches", async () => {
    const fake = kernel([answer(2, { question: "Which base branch?" }), answer(1)]);
    const { rerender } = mount(fake, "base branch");
    await waitFor(() => expect(items().map((i) => i.getAttribute("data-answer"))).toEqual(["2"]));
    rerender(<ManagerAnswers api={fake.bridge} workspace={5} pollMs={10_000} query="zzz" />);
    expect(screen.getByTestId("loomwright-answers-no-match").textContent).toBe("None of the 2 answers shown match.");
  });

  it("none: says so. Not read: says the count is not known, never none", async () => {
    mount(kernel([]));
    expect((await screen.findByTestId("loomwright-answers-none")).textContent).toBe("The Manager has answered no question in this project.");
    cleanup();
    const fake = kernel([]);
    fake.route("GET /loomwright/workspaces/:id/manager/answers", () => refused(500, "boom", "no"));
    mount(fake);
    await waitFor(() => expect(screen.getByTestId("loomwright-answers-state").textContent).toContain("Can't read the Manager's answers, so the count is not known."));
    expect(screen.queryByTestId("loomwright-answers-none")).toBeNull();
    expect(screen.queryByTestId("loomwright-answers-count")).toBeNull();
  });

  it("an older kernel that gives no total shows what it sent, with no count and no older page", async () => {
    const fake = kernel([]);
    fake.route("GET /loomwright/workspaces/:id/manager/answers", () => ok({ workspace_id: 5, answers: [answer(1)] }));
    mount(fake);
    await waitFor(() => expect(items()).toHaveLength(1));
    expect(screen.getByTestId("loomwright-answers-count").textContent).toBe("newest first");
    expect(screen.queryByRole("button", { name: "Show older answers" })).toBeNull();
  });

  it("is on the Insights tab, also when Loomwright has no other report", async () => {
    const fake = kernel([answer(1)]);
    const data = { ...workspace(5), reports: [], bodies: {} };
    render(<InsightsTab api={fake.bridge} workspace={5} data={data} reload={() => undefined} action={null} args={{}} pollMs={10_000} />);
    expect(screen.getByTestId("loomwright-insights-none")).toBeTruthy();
    expect(await screen.findByRole("region", { name: "Questions the Manager answered" })).toBeTruthy();
    await waitFor(() => expect(items()).toHaveLength(1));
  });
});
