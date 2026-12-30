// The parts of "How Loomwright is doing" from Loomwright 19.4.0's five reports (`src/loomwright/doing-parts.ts`). The
// bodies are made up in the documented forms. These pin that each number and answer is the report's own, that what it
// left out or gave as a word is null, that one report's trouble stays its own, and that a trial gives counts only.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { loomwrightPart, registerLoomwrightCockpit } from "../src/console/loomwright.js";
import type { ContributedRouteRequest } from "../src/features/contribution.js";
import { askText, doingFigures } from "../src/loomwright/doing-ask.js";
import { readMisses, readReviewers, readRounds, readStepRuns, readSteps, readTrial } from "../src/loomwright/doing-parts.js";
import { DOING_REPORTS, doingView } from "../src/loomwright/doing.js";
import type { DoingProjectInput } from "../src/loomwright/doing.js";
import { Store } from "../src/store/store.js";
import { fakeEventSessions } from "./session-fakes.js";

const AT = "2026-12-30T08:00:00.000Z";
const none = { status: "no_data", runs_with_record: 0, runs_repeated: null, total: null };
const step = (over: Record<string, unknown> = {}) => ({
  id: "build", name: "Building", what_for: "Makes the change.", answer: "as_expected", rule: { expected: "started builds give a result", at_least: 0.9, min_runs: 10 }, judged: 40, met: 38, share: 0.95, recorded: 40,
  outcomes: { finished: 38, failed: 2, skipped: 0, switched_off: 0, waiting: 0, in_progress: 0, not_run: 0, no_data: 5 },
  repeats: { status: "recorded", runs_with_record: 40, runs_repeated: 3, total: 4 },
  asked_owner: { status: "recorded", runs_with_record: 30, runs_that_asked: 6, total: 7 },
  seconds: { status: "recorded", runs: 5, median: 1705, total: 9964, includes: ["owner_waits"] },
  tokens: { context: { status: "recorded", runs: 5, median: 900, total: 5000 }, output: { status: "unknown", runs: 0, median: null, total: null } },
  runs: [{ run: 0, outcome: "finished", rule: "met", repeats: 0, asked_owner: null, seconds: 60, tokens: { context: 10, output: 2 } }, { run: 1, outcome: "failed", rule: "not_met", repeats: 1, asked_owner: 1, seconds: null, tokens: { context: null, output: null } }, { run: 9, outcome: "finished", rule: "met" }],
  ...over,
});
const RUNS = [{ run_id: "automate-1", item: "work/a.md", lane: null, pr: "https://github.com/acme/p1/pull/4", picked_at: AT, record_id: "a" }, { run_id: "automate-2-L3", item: "work/b.md", lane: "L3", pr: "javascript:alert(1)", picked_at: AT, record_id: "b" }];
const steps = (each: unknown[] = [step()]) => ({ schema_version: 1, status: "ok", error: null, rules: { status: "ok", version: 1, limits_are: "judgement", min_runs: 10 }, coverage: { runs: 45, first_picked: AT, last_picked: AT }, runs: RUNS, steps: each });
const later = (over: Record<string, unknown> = {}) => ({ state: "ok", runs: 100, no_data: 1, not_run: 0, runs_with_later_problem: 30, share_percent: 30, problems_confirmed: 44, problems_fixed: 40, after_merge: { state: "ok", settled: 20, reverted: 0, followed_by_fix: 9, neither: 11, pending: 2, no_data: {}, limit: "A hint, not proof." }, ...over });
const misses = (over: Record<string, unknown> = {}) => ({ schema_version: 1, status: "ok", project: "acme/p1", as_of: AT, rules: { min_runs: 10, after_merge_days: 14 }, runs: {}, self_review: { pass: 100, escalated: 9, not_run: 1, switched_off: 0, not_finished: 0 }, passed: later(), escalated: later({ state: "not_enough_runs", runs: 9, runs_with_later_problem: 4, share_percent: null, problems_confirmed: 5, problems_fixed: 5 }), ledger: {}, by_month: [{ month: "2026-12", passed: later(), escalated: later() }], run_list: [], ...over });
const roundsOf = (over: Record<string, unknown> = {}) => ({ state: "ok", prs: 50, zero: 20, one: 20, two: 6, three_or_more: 4, total: 46, average: 0.9, ...over });
const rounds = (over: Record<string, unknown> = {}) => ({ schema_version: 1, status: "ok", project: "acme/p1", as_of: AT, rules: { min_runs: 10 }, history: {}, records: {}, merged: { state: "ok", prs: 80, with_record: 50, no_data: 30, merged_in_group: 0 }, rounds: roundsOf(), escalated: { state: "ok", prs: 50, escalated: 3, no_data: 0 }, self_review_rounds: roundsOf({ average: 1.6, no_data: 1 }), causes: { state: "ok", rounds_with_cause: 21, prs_with_cause: 9, cause_unknown: 25, by_cause: { convention_mismatch: 12, execution_bug: 9, plan_gap: 0 }, most_common: ["convention_mismatch"], oldest: "2026-06-10", newest: "2026-11-24" }, by_month: [{ month: "2026-12", rounds: roundsOf({ state: "not_enough_runs", prs: 3, average: null }) }], pr_list: [], ...over });
const reviewer = (role: string, over: Record<string, unknown> = {}) => ({ role, provider: role === "first" ? "claude" : "grok", model: "unknown", runs: 12, rounds_ran: 20, rounds_did_not_run: 2, did_not_run_reasons: { task_error: 2 }, raised: 30, survived: 22, refuted: 6, not_checked: 2, fixed: 20, only_this_reviewer: 9, only_survived_and_fixed: 7, average_per_run: {}, tokens: { total: 90000, rounds_known: 15, rounds: 20 }, seconds: { total: "unknown", rounds_known: 0, rounds: 20 }, ...over });
const scores = (over: Record<string, unknown> = {}) => ({ schema_version: 1, status: "ok", setting: "on", unreadable_files: 0, skipped_records: 0, same_problem: { rule: "Same file and near lines.", limit: "Two can count as one." }, notes: ["Survived is not proof."], runs: { recorded: 14, both_ran: 12, second_did_not_run: 2 }, rounds: {}, verdict: { status: "added_problems", runs: 12, min_runs: 10, runs_with_added_problems: 5, text: "The second reviewer added 7 problems in 5 of 12 runs." }, reviewers: [reviewer("first"), reviewer("second")], ...over });
const trial = (over: Record<string, unknown> = {}) => ({ schema_version: 1, status: "ok", repo: "acme/p1", trial: "on", finished: false, answer: null, judged: 9, marked: 4, stops_right: 1, stops_wrong: 0, misses: 1, waiting: 5, not_checked: 0, invalid: 0, unreadable: 0, needed_items: 16, needed_stops: 4, ends_at: 40, count_started_again: false, instructions_version: "x", model: "m", ...over });

const BODIES = { "run-steps": steps(), "self-review-misses": misses(), "review-rounds": rounds(), "reviewer-scores": scores(), "requirement-check": trial() } as const;
const project = (id: number, bodies: Readonly<Record<string, unknown>>, over: Partial<DoingProjectInput> = {}): DoingProjectInput => ({
  workspace_id: id, path: `/private/p${id}`, repo: `acme/p${id}`, plugin_version: "19.4.0", problem: null, is_loomwright: false,
  reports: Object.entries(bodies).map(([report, body]) => ({ report, declared: true, running: false, status: "ok", reason: null, finished_at: AT, plugin_version: "19.4.0", stale: false, body })),
  ...over,
});
const resultsOf = (p: DoingProjectInput) => Object.fromEntries(doingView([p], null).projects[0]!.reports.map((r) => [r.report, r.result]));

describe("each report's part", () => {
  it("passes a step's answer, rule and counts on, and leaves what was not measured null", () => {
    const got = readSteps(1, steps([step(), step({ id: "merge", repeats: none, asked_owner: { status: "no_data", runs_with_record: 0, runs_that_asked: null, total: null }, seconds: { status: "unknown", runs: 0, median: null, total: null, includes: [] }, rule: null })]))!;
    expect(got).toMatchObject({ status: "ok", runs: 45, min_runs: 10, limits_chosen: true });
    expect(got.steps[0]).toMatchObject({ answer: "as_expected", rule: { expected: "started builds give a result", at_least: 0.9 }, judged: 40, met: 38, repeated: { runs: 3, total: 4, of: 40 }, asked: { runs: 6, total: 7, of: 30 }, seconds: { runs: 5, median: 1705 }, seconds_include: ["owner_waits"], tokens_output: null });
    expect(got.steps[1]).toMatchObject({ rule: null, repeated: null, asked: null, seconds: null });
  });

  it("gives the runs behind a step newest first, with a PR only when it is an https address", () => {
    expect(readStepRuns(steps(), "build")).toEqual([
      { run_id: "automate-2-L3", item: "work/b.md", lane: "L3", pr: null, picked_at: AT, outcome: "failed", rule: "not_met", repeats: 1, asked: 1, seconds: null, tokens_context: null, tokens_output: null },
      { run_id: "automate-1", item: "work/a.md", lane: null, pr: "https://github.com/acme/p1/pull/4", picked_at: AT, outcome: "finished", rule: "met", repeats: 0, asked: null, seconds: 60, tokens_context: 10, tokens_output: 2 },
    ]);
    expect(readStepRuns(steps(), "nope")).toBeNull();
    expect(readStepRuns(undefined, "build")).toBeNull();
  });

  it("keeps a reviewer's unknown apart from 0", () => {
    const got = readReviewers(1, scores({ reviewers: [reviewer("first", { raised: 0 }), reviewer("second", { runs: 0, raised: "unknown", tokens: { total: "unknown", rounds_known: 0, rounds: 0 } })] }))!;
    expect(got.reviewers.map((r) => [r.raised, r.tokens.total, r.seconds.total, r.model])).toEqual([[0, 90000, null, null], [null, null, null, null]]);
    expect(got.notes).toEqual(["Survived is not proof.", "Same file and near lines.", "Two can count as one."]);
    expect(readReviewers(1, { schema_version: 1, error: "jq_missing" })).toMatchObject({ status: "error", error: "jq_missing", reviewers: [], runs_recorded: null });
  });

  it("keeps misses apart from the problems self-review knew of, and a share the report didn't give null", () => {
    expect(readMisses(1, misses())).toMatchObject({ after_merge_days: 14, passed: { runs: 100, with_problem: 30, share_percent: 30, after_merge: { settled: 20, followed_by_fix: 9 } }, escalated: { state: "not_enough_runs", runs: 9, share_percent: null }, months: [{ month: "2026-12" }] });
  });

  it("gives rounds and causes as the report counts them", () => {
    expect(readRounds(1, rounds())).toMatchObject({ rounds: { prs: 50, average: 0.9 }, self_rounds: { average: 1.6 }, merged: { no_data: 30 }, causes: { with_cause: 21, unknown: 25, most_common: ["convention_mismatch"], each: [{ id: "convention_mismatch", count: 12 }, { id: "execution_bug", count: 9 }, { id: "plan_gap", count: 0 }] }, months: [{ rounds: { state: "not_enough_runs", average: null } }] });
    expect(readRounds(1, rounds({ causes: { state: "not_enough_runs", rounds_with_cause: 3, most_common: null } }))?.causes.most_common).toEqual([]);
  });

  it("reads a report that could only say it can't run, and not another report's body", () => {
    const bare = { schema_version: 1, status: "unreadable" };
    for (const read of [readMisses, readRounds, readTrial]) {
      expect(read(1, bare)?.status).toBe("unreadable");
      expect(read(1, { ...bare, features: [] })).toBeNull();
    }
    for (const read of [readSteps, readReviewers, readMisses, readRounds, readTrial]) for (const odd of [undefined, null, 4, "x", [], { features: [] }]) expect(read(1, odd)).toBeNull();
  });
});

describe("a trial", () => {
  it("gives its state and counts, and no other text the report could hold", () => {
    const got = readTrial(1, trial({ hole: "SECRET", answer: "SECRET", trial: "SECRET", notes: ["SECRET"] }));
    expect(JSON.stringify(got)).not.toContain("SECRET");
    expect(got).toMatchObject({ trial: "unknown", answer: "unknown", judged: 9 });
  });
});

describe("the parts in the view", () => {
  it("are each project's own, only for the project on show, and never added", () => {
    const both = [project(1, BODIES), project(2, BODIES, { repo: "acme/p1" })];
    const all = doingView(both, null);
    for (const part of [all.steps, all.reviewers, all.misses, all.rounds, all.trials]) expect(part.map((x) => x.workspace_id)).toEqual([1, 2]);
    expect(doingView(both, 2).misses.map((x) => x.workspace_id)).toEqual([2]);
    expect(all.projects.flatMap((p) => p.new_reports)).toEqual([]);
  });

  it("one report in a form Studio can't read leaves the others as they are", () => {
    expect(resultsOf(project(1, { ...BODIES, "run-steps": { steps: 4 } }))).toMatchObject({ "run-steps": "unknown_shape", "self-review-misses": "ok", "review-rounds": "ok", "reviewer-scores": "ok", "requirement-check": "ok" });
  });
});

describe("what a model is sent of them", () => {
  const lines = (bodies: Readonly<Record<string, unknown>>) => doingFigures(doingView([project(1, bodies)], null)).map((f) => f.text);

  it("is each part's figures in words, with Loomwright's answers as its own", () => {
    const said = lines(BODIES).join("\n");
    expect(said).toContain('Step "Building", p1: runs: finished 38, failed 2, no data 5. Loomwright\'s answer: as expected. It expects: started builds give a result, in at least 90% of runs. That held in 38 of 40 runs it could judge (a chosen limit, not a measured one). Asked the owner in 6 of 30 runs. Repeated in 3 of 40 runs.');
    expect(said).toContain("after self-review said pass, PR review confirmed a problem in 30 of 100 runs (30%), 44 problems in all, 40 fixed.");
    expect(said).toContain("which is not a miss, PR review confirmed a problem in 4 of 9 runs (too few for a share)");
    expect(said).toContain("causes named for 21 rounds, not for 25: convention mismatch 12, execution bug 9. They are from 2026-06-10 to 2026-11-24.");
    expect(said).toContain("second reviewer grok, over 12 runs where both ran: raised 30, held up 22, rejected 6, fixed 20, raised only by it 9.");
    expect(said).toContain("switched on, 9 requirements judged, 4 marked by the owner: 1 stops right, 0 wrong, 1 missed. Answer: none yet.");
  });

  it("has no line for a part with nothing recorded, and no path", () => {
    const empty = { "run-steps": steps([step({ recorded: 0, answer: "no_data" })]), "reviewer-scores": scores({ status: "no_data", reviewers: [] }), "requirement-check": trial({ trial: "off", judged: 0, marked: 0 }), "self-review-misses": { schema_version: 1, status: "unreadable" } };
    expect(lines(empty)).toEqual([]);
    const v = doingView([project(1, BODIES)], null);
    expect(askText(v, doingFigures(v))).not.toMatch(/\/private|work\/a\.md|automate-1/);
  });
});

describe("GET /loomwright/doing/step", () => {
  let tmp = "";
  let store: Store | undefined;
  let off: (() => void) | undefined;
  afterEach(() => {
    off?.();
    if (store?.isOpen === true) store.close();
    rmSync(tmp, { recursive: true, force: true });
  });

  it("serves the runs behind a step from the stored body, and refuses what isn't there", async () => {
    tmp = mkdtempSync(join(tmpdir(), "studio-lw-doing-step-"));
    const s = (store = new Store({ dataDir: join(tmp, "data") }));
    const id = s.prepare("INSERT INTO saved_workspaces (path, repo, added_at, last_used_at) VALUES (?, ?, ?, ?) RETURNING id").pluck().get(join(tmp, "gone"), "acme/p1", AT, AT) as number;
    let ran = 0;
    off = registerLoomwrightCockpit(s, { now: () => new Date(AT), sessions: fakeEventSessions({ firstId: 1 }).sessions, wrightSettings: () => undefined, baseEnv: {}, homeDir: () => tmp, resolveInstall: () => undefined as never, reportRunner: async () => String((ran += 1)) });
    const { handler } = loomwrightPart.routes.find((r) => r.method === "GET" && r.path === "/loomwright/doing/step")!;
    const ask = async (query: Record<string, string>) => handler({ params: {}, query, body: undefined, store: s, now: () => new Date(AT) } as ContributedRouteRequest);
    expect(await ask({ workspace: String(id), step: "build" })).toMatchObject({ status: 404 });
    const at = join("loomwright-reports", String(id), "run-steps.json");
    mkdirSync(join(s.dataDir, "loomwright-reports", String(id)), { recursive: true });
    writeFileSync(join(s.dataDir, at), JSON.stringify(steps()));
    s.prepare("INSERT INTO loomwright_report_results (workspace_id, report, source, plugin_version, started_at, finished_at, status, reason, result_path) VALUES (?, 'run-steps', 'contract', '19.4.0', ?, ?, 'ok', NULL, ?)").run(id, AT, AT, at);
    expect(await ask({ workspace: String(id), step: "build" })).toMatchObject({ status: 200, body: { workspace_id: id, step: "build", runs: [{ run_id: "automate-2-L3" }, { run_id: "automate-1" }] } });
    for (const bad of [{ workspace: String(id), step: "nope" }, { workspace: String(id) }, { workspace: "99", step: "build" }, { step: "build" }] as Record<string, string>[]) expect(await ask(bad)).toMatchObject({ status: 404 });
    expect(ran).toBe(0);
  });

  it("the page's Refresh runs the slow reports last", () => {
    expect(DOING_REPORTS.slice(-2)).toEqual(["run-steps", "self-review-misses"]);
  });
});
