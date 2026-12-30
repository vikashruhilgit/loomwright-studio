// @vitest-environment jsdom
// The parts of "How Loomwright is doing" from Loomwright's newer reports. These pin that off, no data, failed, still
// reading and an older Loomwright each have their own words and never a 0, that one part's trouble leaves the others,
// that no figure is added over projects, and that a step opens the runs behind it.
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { LoomwrightDoingLater, LoomwrightDoingMisses, LoomwrightDoingProject, LoomwrightDoingReport, LoomwrightDoingResponse, LoomwrightDoingReviewer, LoomwrightDoingReviewers, LoomwrightDoingRounds, LoomwrightDoingStep, LoomwrightDoingSteps, LoomwrightDoingTrial } from "../../api/contract";
import { createCommandRegistry } from "../../commands/registry";
import { fakeBridge, ok } from "../../store/fake-bridge";
import type { FakeBridge } from "../../store/fake-bridge";
import { DOING_REPORTS } from "./doing-model";
import { averageText, happenedText, laterText, noFiguresText, ruleText, secondsText, stepLine, sumText, timeOfStep, trialCounts, trialNeeds } from "./doing-parts-model";
import { LoomwrightScreen } from "./LoomwrightScreen";
import { AT } from "./test-fixtures";

const report = (name: string, over: Partial<LoomwrightDoingReport> = {}): LoomwrightDoingReport => ({ report: name, declared: true, running: false, read_at: AT, result: "ok", reason: null, stale: false, plugin_version: "19.4.0", ...over });
const project = (id: number, over: Readonly<Record<string, Partial<LoomwrightDoingReport>>> = {}): LoomwrightDoingProject => ({ workspace_id: id, path: `/code/p${id}`, repo: `acme/p${id}`, plugin_version: "19.4.0", problem: null, is_loomwright: false, reports: DOING_REPORTS.map((r) => report(r, over[r])), plain_verdicts: true, new_reports: [] });
const step = (over: Partial<LoomwrightDoingStep> = {}): LoomwrightDoingStep => ({ id: "build", name: "Building", what_for: "Makes the change.", answer: "as_expected", rule: { expected: "started builds give a result", at_least: 0.9 }, judged: 40, met: 38, recorded: 40, outcomes: [{ id: "finished", count: 38 }, { id: "failed", count: 2 }, { id: "no_data", count: 5 }], repeated: { runs: 3, total: 4, of: 40 }, asked: { runs: 6, total: 7, of: 30 }, seconds: { runs: 5, median: 1705, total: 9964 }, seconds_include: ["owner_waits"], tokens_context: null, tokens_output: null, ...over });
const steps = (id: number, over: Partial<LoomwrightDoingSteps> = {}): LoomwrightDoingSteps => ({ workspace_id: id, status: "ok", error: null, min_runs: 10, limits_chosen: true, runs: 45, first: "2026-10-01T10:00:00Z", last: "2026-12-20T10:00:00Z", steps: [step(), step({ id: "checks", name: "Checks written in the plan", answer: "not_as_expected", asked: null, repeated: null, outcomes: [{ id: "skipped", count: 40 }] })], ...over });
const later = (over: Partial<LoomwrightDoingLater> = {}): LoomwrightDoingLater => ({ state: "ok", runs: 119, no_data: 0, not_run: 0, with_problem: 38, share_percent: 32, confirmed: 58, fixed: 56, ...over });
const after = { state: "ok", settled: 29, reverted: 0, followed_by_fix: 14, pending: 0, limit: "A hint, not proof." };
const misses = (id: number, over: Partial<LoomwrightDoingMisses> = {}): LoomwrightDoingMisses => ({ workspace_id: id, status: "ok", min_runs: 10, after_merge_days: 14, passed: { ...later(), after_merge: after }, escalated: { ...later({ runs: 48, with_problem: 19, share_percent: 40 }), after_merge: after }, not_run: 2, switched_off: 0, not_finished: 0, months: [{ month: "2026-12", passed: later({ state: "not_enough_runs", runs: 2, with_problem: 1, share_percent: null }), escalated: later() }], ...over });
const roundCount = { state: "ok", prs: 201, zero: 133, one: 57, two: 8, three_or_more: 3, total: 82, average: 0.4 };
const rounds = (id: number, over: Partial<LoomwrightDoingRounds> = {}): LoomwrightDoingRounds => ({ workspace_id: id, status: "ok", min_runs: 10, rounds: roundCount, self_rounds: { ...roundCount, average: 1.4 }, escalated: { state: "ok", prs: 200, escalated: 6 }, merged: { state: "ok", prs: 363, no_data: 162 }, causes: { state: "ok", with_cause: 21, unknown: 61, each: [{ id: "convention_mismatch", count: 21 }, { id: "plan_gap", count: 0 }], most_common: ["convention_mismatch"], oldest: "2026-06-10", newest: "2026-11-24" }, months: [], ...over });
const reviewer = (role: string, over: Partial<LoomwrightDoingReviewer> = {}): LoomwrightDoingReviewer => ({ role, provider: role === "first" ? "claude" : "grok", model: null, runs: 12, rounds_ran: 20, rounds_did_not_run: 0, did_not_run: [], raised: 30, survived: 22, refuted: 6, not_checked: 2, fixed: 20, only_this: 9, only_survived_and_fixed: 7, tokens: { total: 90000, known: 15, rounds: 20 }, seconds: { total: null, known: 0, rounds: 20 }, verdict: null, ...over });
const scores = (id: number, over: Partial<LoomwrightDoingReviewers> = {}): LoomwrightDoingReviewers => ({ workspace_id: id, status: "ok", error: null, setting: "on", runs_recorded: 12, runs_both: 12, runs_second_did_not_run: 0, verdict: { status: "added_problems", text: "The second reviewer added 7 problems." }, reviewers: [reviewer("first"), reviewer("second")], notes: ["Survived is not proof."], ...over });
const trial = (id: number, over: Partial<LoomwrightDoingTrial> = {}): LoomwrightDoingTrial => ({ workspace_id: id, status: "ok", trial: "on", finished: false, answer: null, judged: 9, marked: 4, waiting: 5, stops_right: 1, stops_wrong: 0, misses: 1, not_checked: 0, invalid: 0, unreadable: 0, needed_items: 16, needed_stops: 4, ends_at: 40, count_started_again: false, ...over });
const OFF = { trial: "off", judged: 0, marked: 0, waiting: 0, stops_right: 0, misses: 0, needed_items: 20, needed_stops: 5 };
const view = (over: Partial<LoomwrightDoingResponse> = {}): LoomwrightDoingResponse => ({ projects: [project(1)], workspace: null, totals: [], features: [], rules: [], steps: [steps(1)], misses: [misses(1)], rounds: [rounds(1)], reviewers: [scores(1)], trials: [trial(1)], ...over });

async function open(answer: LoomwrightDoingResponse): Promise<FakeBridge> {
  window.location.hash = "#/loomwright/doing";
  const fake = fakeBridge();
  fake.route("GET /loomwright/doing", () => ok(answer));
  fake.route("GET /loomwright/doing/ask", () => ok({ sends: null, running: null, opinion: null, failed: null }));
  fake.route("GET /loomwright/doing/step", (req) => ok({ workspace_id: 1, step: String((req.query as { step?: string }).step), runs: Array.from({ length: 12 }, (_, i) => ({ run_id: `automate-${i}-L3`, item: `work/item-${i}.md`, lane: "L3", pr: "https://github.com/acme/p1/pull/4", picked_at: AT, outcome: "finished", rule: "met", repeats: 0, asked: null, seconds: null, tokens_context: null, tokens_output: null })) }));
  render(<LoomwrightScreen api={fake.bridge} registry={createCommandRegistry()} pollMs={10_000} />);
  await waitFor(() => expect(screen.queryByTestId("doing-loading")).toBeNull());
  return fake;
}
const said = (id: string): string => screen.getByTestId(id).textContent ?? "";

beforeEach(() => {
  window.location.hash = "";
  window.sessionStorage.clear();
});
afterEach(() => {
  cleanup();
  window.location.hash = "";
});

describe("the parts", () => {
  it("show the report's own figures and answers", async () => {
    await open(view());
    const [build, checks] = screen.getAllByTestId("doing-step");
    expect(build?.textContent).toBe("Build2 failed, 6 asked youAs expected");
    expect(checks?.textContent).toBe("Checks40 skippedNot as expected");
    expect(said("doing-misses-row")).toBe("p138 of 119 runs (32%)58, 56 fixed14 of 29 known");
    expect(said("doing-misses-more")).toContain("PR review confirmed one: 19 of 48 runs (40%). These are not misses.");
    expect(said("doing-rounds-row")).toBe("p120113357830.4Not in the project's style");
    expect(said("doing-rounds-more")).toContain("162 merged PRs have no record, so they are not counted.");
    expect(said("doing-rounds-more")).not.toContain("A gap in the plan");
    expect(said("doing-reviewers-verdict")).toBe("The second reviewer added 7 problems.");
    expect(screen.getByRole("columnheader", { name: "Grok, second" })).toBeTruthy();
    expect(said("doing-reviewers")).toContain("90,000 (15 of 20 rounds)");
    expect(said("doing-reviewers")).toContain("TimeNot reported");
    expect(said("doing-trials")).toContain("Running");
    expect(said("doing-trials")).toContain("An answer needs 16 more marks and 4 more marked stops.");
  });

  it("are by project, never added", async () => {
    await open(view({ projects: [project(1), project(2)], steps: [steps(1), steps(2)], misses: [misses(1), misses(2)], rounds: [rounds(1), rounds(2)], reviewers: [scores(1), scores(2)], trials: [trial(1), trial(2, OFF)] }));
    for (const id of ["doing-path", "doing-misses-row", "doing-rounds-row", "doing-reviewers-of"]) expect(screen.getAllByTestId(id).map((e) => e.dataset.id), id).toEqual(["1", "2"]);
    expect(screen.getAllByTestId("doing-trial").map((e) => e.dataset.id)).toEqual(["1"]);
    expect(said("doing-trials-none")).toBe("p2: It is off and has no records.");
  });

  it("say switched off and no data in words, with no number at all", async () => {
    await open(view({ steps: [steps(1, { runs: 0, steps: [] })], misses: [misses(1, { status: "no_data" })], rounds: [rounds(1, { status: "no_data" })], reviewers: [scores(1, { status: "no_data", setting: "off", reviewers: [], notes: [] })], trials: [trial(1, OFF)] }));
    expect(said("doing-steps-none")).toBe("No runs on record yet.");
    expect(said("doing-misses-none")).toBe("No runs on record yet.");
    expect(said("doing-rounds-none")).toBe("No PR on record yet.");
    expect(said("doing-reviewers-none")).toBe("The second reviewer is switched off, and no run has a record of one.");
    expect(said("doing-trials-none")).toBe("It is off and has no records.");
    expect(within(screen.getByTestId("doing-trials")).getByText("Switched off")).toBeTruthy();
    for (const id of ["doing-steps", "doing-misses", "doing-review-rounds", "doing-reviewers", "doing-trials"]) expect(said(id), id).not.toMatch(/\d/);
  });

  it("each say their own trouble, while the others show", async () => {
    const p = project(1, { "run-steps": { result: "none", running: true, read_at: null }, "self-review-misses": { result: "failed", reason: "timed out" }, "review-rounds": { result: "none", declared: false, read_at: null }, "reviewer-scores": { result: "unknown_shape" } });
    await open(view({ projects: [p], steps: [], misses: [], rounds: [], reviewers: [] }));
    expect(said("doing-steps-none")).toBe("Reading now.");
    expect(said("doing-misses-none")).toBe("The report failed: timed out.");
    expect(said("doing-rounds-none")).toBe("Loomwright 19.4.0 has no report for this. Update Loomwright to get it.");
    expect(said("doing-reviewers-none")).toBe("The report is in a form Studio can't read.");
    expect(screen.getByTestId("doing-trial")).toBeTruthy();
    expect(screen.queryByTestId("doing-problems")).toBeNull();
  });

  it("keep an earlier reading's figures when the last one failed, and say so", async () => {
    await open(view({ projects: [project(1, { "self-review-misses": { result: "failed", reason: "timed out", stale: true }, "review-rounds": { running: true } })] }));
    expect(said("doing-misses-row")).toContain("From an earlier reading. The last one failed: timed out.");
    expect(said("doing-misses-row")).toContain("38 of 119 runs");
    expect(said("doing-rounds-row")).toContain("Reading again.");
  });
});

describe("a step", () => {
  it("opens to its rule and the runs behind it, read only then", async () => {
    const fake = await open(view());
    expect(fake.requestsTo("GET /loomwright/doing/step")).toHaveLength(0);
    await act(async () => {
      fireEvent.click(within(screen.getAllByTestId("doing-step")[0] as HTMLElement).getByRole("button"));
    });
    const more = screen.getByTestId("doing-step-more");
    expect(more.textContent).toContain("Started builds give a result, in at least 90% of runs. True in 38 of 40 runs it could judge. Loomwright chose this limit; it is not measured.");
    expect(more.textContent).toContain("TokensNot reported");
    const table = await screen.findByTestId("doing-step-runs");
    expect(fake.requestsTo("GET /loomwright/doing/step").map((r) => r.req.query)).toEqual([{ workspace: "1", step: "build" }]);
    expect(within(table).getAllByRole("row")).toHaveLength(11);
    expect(within(table).getByRole("link", { name: "item-0" }).getAttribute("href")).toBe("#/loomwright/1/runs?run=automate-0");
    expect(within(table).getAllByRole("row")[1]?.textContent).toContain("Not recordedNot recordedNot reported");
    fireEvent.click(screen.getByRole("button", { name: "Show all 12 runs" }));
    expect(within(screen.getByTestId("doing-step-runs")).getAllByRole("row")).toHaveLength(13);
  });

  it("says what stands out in one line", () => {
    expect(stepLine(step({ recorded: 0 }))).toBe("Not recorded");
    expect(stepLine(step({ outcomes: [{ id: "finished", count: 40 }], asked: null }))).toBe("3 repeated");
    expect(stepLine(step({ outcomes: [{ id: "finished", count: 40 }], asked: null, repeated: null }))).toBe("40 of 40 finished");
    expect(ruleText(step({ rule: null }))).toBe("Loomwright has no rule for this step.");
    expect(ruleText(step({ judged: 0, met: null, rule: { expected: "plans pass", at_least: 1 } }))).toBe("Plans pass, in every run. No run could be judged yet.");
    expect(timeOfStep(step())).toBe("28 min in the middle run of 5, with waits for you");
    expect(happenedText(null)).toBe("Not recorded");
    expect(happenedText({ runs: 0, total: 0, of: 40 })).toBe("0 of 40 runs");
  });
});

describe("words for what a report leaves out", () => {
  it("never give a number", () => {
    expect(laterText(later({ state: "switched_off", runs: 0, with_problem: null }), 10)).toBe("Switched off");
    expect(laterText(later({ state: "not_enough_runs", runs: 4, with_problem: 1, share_percent: null }), 10)).toBe("1 of 4 runs (a share needs 10)");
    expect(averageText({ ...roundCount, state: "not_enough_runs", average: null }, 10)).toBe("Needs 10 PRs");
    expect(sumText({ total: null, known: 0, rounds: 4 }, String)).toBe("Not reported");
    expect([secondsText(45), secondsText(1705), secondsText(11100), secondsText(7200)]).toEqual(["45 s", "28 min", "3 h 5 min", "2 h"]);
    expect(noFiguresText({ ...project(1), problem: "loomwright_unavailable" }, "run-steps")).toBe("No Loomwright was found for it.");
  });

  it("wait for the owner's first mark before saying a stop was right", () => {
    const counts = Object.fromEntries(trialCounts(trial(1, { marked: 0, stops_right: 0, stops_wrong: 0, misses: 0 })));
    expect(counts).toMatchObject({ Checked: "9", "Marked by you": "0", "Stops right": "No data yet", "Holes missed": "No data yet" });
    expect(trialNeeds(trial(1, { answer: "passed" }))).toBeNull();
  });
});
