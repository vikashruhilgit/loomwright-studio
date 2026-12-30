// @vitest-environment jsdom
// D294: the two reviewers in each item's box: folded until opened, in Loomwright's own words, one read for the run
// however many items it has, kept as the owner left it while the page reads again, and never a 0 for what isn't known.
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { LoomwrightPrReviewer, LoomwrightPrReviewers, LoomwrightPrReviewersResponse } from "../../api/contract";
import { fakeBridge, ok } from "../../store/fake-bridge";
import { RunOpened } from "./RunDetails";
import type { Run } from "./runs-model";

afterEach(cleanup);

const ROUTE = "GET /loomwright/workspaces/:id/pr-reviewers";
const item = (n: number, kind: "item" | "wave" = "item") => ({ path: `work/${n}.md`, check: "done" as const, reason: null, current: false, current_status: null, branch: null, prs: [{ url: `https://github.com/acme/widgets/pull/${n}`, number: n, kind }], brief: null });
const run = (items: Run["items"], over: Partial<Run> = {}): Run => ({ kind: "run", origin: "checkout", run_id: "automate-1", title: "t", status: "done", pause_reason: null, source: null, parallel: null, items, checked: 0, first_at: null, last_at: null, ...over });
const reviewer = (role: string, provider: string, over: Partial<LoomwrightPrReviewer> = {}): LoomwrightPrReviewer => ({ role, providers: [{ provider, model: null }], rounds_ran: 2, rounds_did_not_run: 0, did_not_run: [], raised: 5, survived: 3, refuted: 1, not_checked: 1, fixed: 3, only_this: 2, only_survived_and_fixed: 2, tokens: { total: 9000, known: 2, rounds: 2 }, seconds: { total: null, known: 0, rounds: 2 }, ...over });
const row = (pr: number, over: Partial<LoomwrightPrReviewers> = {}): LoomwrightPrReviewers => ({ pr, status: "added_problems", line: "The second one added 2 problems", text: "The second one added 2 problems that held up and were fixed.", runs: 1, rounds: 2, rounds_both_ran: 2, reviewers: [reviewer("first", "claude"), reviewer("second", "grok")], ...over });
const NONE = { status: "no_data", line: "No data", text: "No reviewer figures are recorded for this PR.", runs: 0, rounds: 0, rounds_both_ran: null, reviewers: [] };
const answer = (over: Partial<LoomwrightPrReviewersResponse> = {}): LoomwrightPrReviewersResponse => ({ workspace_id: 5, state: "ok", reason: null, plugin_version: "19.5.0", prs: [], notes: [], ...over });

function mount(r: Run, body: () => LoomwrightPrReviewersResponse) {
  const fake = fakeBridge();
  fake.route(ROUTE, () => ok(body()));
  const view = (of: Run) => <RunOpened api={fake.bridge} workspace={5} run={of} pollMs={10} finished id="x" />;
  const { rerender } = render(view(r));
  return { fake, again: (of: Run) => rerender(view(of)) };
}
const folds = () => screen.getAllByTestId<HTMLDetailsElement>("loomwright-item-reviewers");
const line = (f: HTMLElement | undefined) => f?.querySelector("summary")?.textContent;
/** jsdom opens a `<details>` on a press of its summary; the browser does the same for Enter and Space. */
const press = (f: HTMLElement | undefined) => fireEvent.click(f?.querySelector("summary") as HTMLElement);

describe("an item's reviewers", () => {
  it("reads all of a run's PRs at once and starts folded, each with Loomwright's own words", async () => {
    const items = Array.from({ length: 30 }, (_, i) => item(i + 1));
    const { fake } = mount(run(items), () => answer({ prs: items.map((_, i) => (i === 0 ? row(1) : row(i + 1, NONE))) }));
    await waitFor(() => expect(line(folds()[0])).toBe("Reviewers: The second one added 2 problems"));
    expect(folds()).toHaveLength(30);
    expect(folds().every((f) => !f.open && f.closest("li") !== null)).toBe(true);
    expect(line(folds()[1])).toBe("Reviewers: No data");
    expect(screen.queryByRole("table")).toBeNull();
    expect(fake.requestsTo(ROUTE).map((r) => r.req.query)).toEqual([{ prs: items.map((_, i) => i + 1).join(",") }]);
  });

  it("opens to the table and the lines below it, with words for what isn't known", async () => {
    mount(run([item(7)]), () => answer({ prs: [row(7, { reviewers: [reviewer("first", "claude", { fixed: null }), reviewer("second", "grok", { rounds_ran: 0 })] })] }));
    await waitFor(() => expect(line(folds()[0])).toContain("added 2"));
    press(folds()[0]);
    const table = await screen.findByRole("table");
    const cells = within(table).getAllByRole("row").slice(1).map((r) => [...r.children].map((c) => c.textContent));
    expect(cells).toEqual([
      ["ClaudeFirst, 2 of 2 rounds", "5", "31 not checked", "1", "Not known", "2", "9,000", "Not reported"],
      ["GrokSecond, 0 of 2 rounds", "Did not run"],
    ]);
    expect(folds()[0]?.textContent).toContain("The second one added 2 problems that held up and were fixed.");
    expect(folds()[0]?.textContent).toContain("It is not proof that the problem was real.");
  });

  it("stays as the owner left it while the run is read again", async () => {
    const live = run([item(7), item(8)], { status: "running" });
    const { again } = mount(live, () => answer({ prs: [row(7), row(8)] }));
    await waitFor(() => expect(line(folds()[0])).toContain("added 2"));
    press(folds()[0]);
    await screen.findByRole("table");
    again({ ...live, items: [item(7), { ...item(8), brief: "b.md" }] });
    expect(folds().map((f) => f.open)).toEqual([true, false]);
    press(folds()[0]);
    await waitFor(() => expect(screen.queryByRole("table")).toBeNull());
    again({ ...live });
    expect(folds().map((f) => f.open)).toEqual([false, false]);
  });

  it("says why there are no figures", async () => {
    const cases: readonly [Partial<LoomwrightPrReviewersResponse>, string, string][] = [
      [{ state: "no_report", plugin_version: "19.4.0" }, "Needs a newer Loomwright", "Loomwright 19.4.0 has no report for this. Update Loomwright to get it."],
      [{ state: "failed", reason: "exit 2: no jq here" }, "Can't be read", "Loomwright's report failed: exit 2: no jq here."],
      [{ state: "kill_switch" }, "Not read, the kill switch is on", "Studio starts nothing while the kill switch is on."],
      [{ prs: [row(7, NONE)] }, "No data", "No reviewer figures are recorded for this PR."],
      [{ prs: [] }, "Not read", "Loomwright's report did not answer for this PR."],
    ];
    for (const [over, folded, opened] of cases) {
      mount(run([item(7)]), () => answer(over));
      await waitFor(() => expect(line(folds()[0])).toBe(`Reviewers: ${folded}`));
      press(folds()[0]);
      await waitFor(() => expect(folds()[0]?.textContent).toContain(opened));
      expect(screen.queryByRole("table")).toBeNull();
      cleanup();
    }
  });

  it("says a read that fails, and asks nothing for a run with no PR of its own", async () => {
    const fake = fakeBridge();
    render(<RunOpened api={fake.bridge} workspace={5} run={run([item(7)])} pollMs={10} finished id="x" />);
    await waitFor(() => expect(line(folds()[0])).toBe("Reviewers: Can't be read"));
    press(folds()[0]);
    expect((await screen.findByTestId("loomwright-item-reviewers-state")).textContent).toMatch(/^This PR's reviewers can't be read/);
    cleanup();
    const { fake: other } = mount(run([{ ...item(1), prs: [] }, item(2, "wave")]), () => answer());
    await screen.findAllByTestId("loomwright-automate-item");
    expect(screen.queryAllByTestId("loomwright-item-reviewers")).toEqual([]);
    expect(other.requestsTo(ROUTE)).toEqual([]);
  });
});
