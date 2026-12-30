// D286: "How Loomwright is doing" (`src/loomwright/doing.ts`, `GET /loomwright/doing`). Studio scores nothing: these pin
// that a missing value is never 0, that a run held by two checkouts counts once and only by its ids, that a verdict is
// passed on and never merged, and that the read runs nothing. Bodies are made up; the shapes are the real ones of
// Loomwright 19.3.0 and of its next scorecard.
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { loomwrightPart, registerLoomwrightCockpit } from "../src/console/loomwright.js";
import type { ContributedRouteRequest } from "../src/features/contribution.js";
import type { LoomwrightContract } from "../src/loomwright/contract.js";
import { DOING_REPORTS, doingView, readTotals } from "../src/loomwright/doing.js";
import type { DoingProjectInput, DoingReportInput } from "../src/loomwright/doing.js";
import { Store } from "../src/store/store.js";
import { fakeEventSessions } from "./session-fakes.js";

const AT = "2026-12-29T10:00:00.000Z";

const report = (name: string, body: unknown, over: Partial<DoingReportInput> = {}): DoingReportInput => ({ report: name, declared: true, running: false, status: "ok", reason: null, finished_at: AT, plugin_version: "19.4.0", stale: false, body, ...over });

const project = (id: number, scorecard: unknown, over: Partial<DoingProjectInput> = {}, loop: unknown = []): DoingProjectInput => ({
  workspace_id: id,
  path: `/code/p${id}`,
  repo: `acme/p${id}`,
  plugin_version: "19.4.0",
  problem: null,
  is_loomwright: false,
  reports: [report("feature-scorecard", scorecard), report("loop-evidence", loop)],
  ...over,
});

/** A feature as the next scorecard prints it. */
const feature = (over: Record<string, unknown> = {}) => ({
  id: "contract_conformance",
  runs_available: 40,
  ran: 30,
  caught: 6,
  cost_total: "unknown",
  last_fired: "2026-12-05T10:00:00Z",
  verdict: "keep",
  name: "Behaviour notes check",
  about: "Compares a change with the saved notes.",
  state: { value: "on", source: "built_in", setting: null, reason: "It is built in.", runs_when: "It runs when there are notes." },
  activity: "ran",
  plain_verdict: { value: "helping", runs: 30, caught: 6, reason: "It caught something in 6 of 30 runs." },
  by_month: [{ month: "2026-12", runs_available: 40, ran: 30, could_catch: 30, caught: 6 }],
  run_set: "automate/*.md",
  ...over,
});
const scorecard = (features: unknown[], ids: string[] | null, count = ids?.length ?? 5) => ({ schema_version: 1, status: "ok", error: null, features, verdict_rule: { text: "Helping: at least 3 catches." }, run_sets: [{ records: "automate/*.md", count, ids }] });
/** The same feature as 19.3.0 prints it. */
const old = (over: Record<string, unknown> = {}) => ({ id: "ground_truth", runs_available: 40, ran: 30, caught: 0, cost_total: "unknown", last_fired: null, verdict: "review: costs without catching", ...over });
const oldCard = (features: unknown[]) => ({ schema_version: 1, status: "ok", error: null, since: null, features, needs_emitter: [], unregistered: [] });

const only = (inputs: DoingProjectInput[], workspace: number | null = null) => doingView(inputs, workspace).features[0]!;

describe("one feature over the projects", () => {
  it("adds the counts of projects with no run in common, and keeps each verdict with its project", () => {
    const f = only([
      project(1, scorecard([feature()], ["a", "b"])),
      project(2, scorecard([feature({ ran: 5, caught: 0, last_fired: "2026-12-20T10:00:00Z", plain_verdict: { value: "not_enough_data", runs: 5, caught: 0, reason: "Too few." } })], ["c"])),
    ]);
    expect(f).toMatchObject({ name: "Behaviour notes check", apart: null, together: { activity: "ran", ran: 35, caught: 6, last_used: "2026-12-20T10:00:00Z" } });
    expect(f.parts.map((p) => [p.workspace_id, p.verdict?.value])).toEqual([[1, "helping"], [2, "not_enough_data"]]);
  });

  it("counts the runs of a second copy of one repo once, in the copy that holds them all", () => {
    const f = only([project(1, scorecard([feature({ ran: 10, caught: 2 })], ["a", "b"]), { repo: "acme/one" }), project(2, scorecard([feature()], ["a", "b", "c"]), { repo: "acme/one" })]);
    expect(f).toMatchObject({ apart: null, together: { ran: 30, caught: 6 } });
    expect(f.parts.map((p) => p.counted_in)).toEqual([2, null]);
  });

  it("counts equal copies once, and a third project still adds", () => {
    const same = scorecard([feature()], ["a", "b"]);
    const f = only([project(1, same, { repo: "acme/one" }), project(2, same, { repo: "acme/one" }), project(3, same, { repo: "acme/one" }), project(4, scorecard([feature()], ["z"]))]);
    expect(f.together?.ran).toBe(60);
    expect(f.parts.map((p) => p.counted_in)).toEqual([null, 1, 1, null]);
  });

  it.each([
    ["one repo and some runs in common", ["a", "b"], ["b", "c"], "acme/one", "copies"],
    ["one repo and no run in common", ["a", "b"], ["c"], "acme/one", "copies"],
    ["an unknown repo and a run in common", ["a", "b"], ["b", "c"], null, "copies"],
    ["no ids", ["a"], null, "acme/one", "no_run_ids"],
  ])("shows them apart and adds nothing with %s", (_name, a, b, repo, apart) => {
    const f = only([project(1, scorecard([feature()], a), { repo: "acme/one" }), project(2, scorecard([feature()], b), { repo })]);
    expect(f).toMatchObject({ together: null, apart });
  });

  it("does not compare run ids between two repos: their counts add", () => {
    const f = only([project(1, scorecard([feature({ ran: 10, caught: 2 })], ["a", "b"]), { repo: "acme/one" }), project(2, scorecard([feature({ ran: 5, caught: 1 })], ["a", "b"]), { repo: "acme/two" })]);
    expect(f).toMatchObject({ apart: null, together: { ran: 15, caught: 3 } });
    expect(f.parts.map((p) => p.counted_in)).toEqual([null, null]);
  });

  it("treats a list with fewer ids than runs as no ids", () => {
    const f = only([project(1, scorecard([feature()], ["a"], 2)), project(2, scorecard([feature()], ["b"]))]);
    expect(f.apart).toBe("no_run_ids");
  });

  it("needs no ids from a project it never ran in", () => {
    const f = only([project(1, oldCard([old()])), project(2, oldCard([old({ ran: 0 })]))]);
    expect(f).toMatchObject({ apart: null, together: { activity: "ran", ran: 30, caught: 0 } });
  });

  it("with one project chosen, gives that project's figures and still lists every project", () => {
    const view = doingView([project(1, scorecard([feature()], null)), project(2, scorecard([feature({ ran: 7 })], null))], 2);
    expect(view.projects).toHaveLength(2);
    expect(view.features[0]).toMatchObject({ apart: null, together: { ran: 7 } });
  });
});

describe("what isn't known is never 0", () => {
  it("tells ran, never ran, no data, not recorded and unreadable apart on a 19.3.0 scorecard, with no plain verdict", () => {
    const view = doingView(
      [project(1, oldCard([old(), old({ id: "b", ran: 0 }), old({ id: "c", runs_available: 0, ran: 0 }), old({ id: "d", runs_available: null, ran: null, caught: null, cost_total: null, verdict: "no record" }), old({ id: "e", runs_available: null, ran: null, caught: null, verdict: "unreadable: bad date" })]))],
      null,
    );
    expect(view.features.map((f) => f.parts[0]?.activity)).toEqual(["ran", "never_ran", "no_data", "not_recorded", "unreadable"]);
    expect(view.features.map((f) => f.together?.ran)).toEqual([30, 0, null, null, null]);
    expect(view.features[4]?.parts[0]?.problem).toBe("bad date");
    expect(view.features.every((f) => f.name === null && f.parts[0]?.verdict === null && f.parts[0]?.state === null && f.parts[0]?.cost === null)).toBe(true);
    expect(view.projects[0]?.plain_verdicts).toBe(false);
  });

  it("keeps an unrecorded catch, a not-judged verdict and a word it doesn't know as they are", () => {
    const f = only([project(1, scorecard([feature({ caught: "unknown", activity: "resting", plain_verdict: { value: null, runs: null, caught: null, reason: "It sorts changes." }, state: { value: "unknown" } })], ["a"]))]);
    expect(f.parts[0]).toMatchObject({ caught: null, activity: "unknown", state: "unknown", verdict: { value: null, reason: "It sorts changes." } });
  });

  it("one project's unrecorded catches leave the sum unrecorded", () => {
    expect(only([project(1, scorecard([feature()], ["a"])), project(2, scorecard([feature({ caught: "unknown" })], ["b"]))]).together).toMatchObject({ ran: 60, caught: null });
  });

  it("shows a feature this Studio has never heard of", () => {
    expect(only([project(1, scorecard([feature({ id: "brand-new", name: "Brand new" })], ["a"]))])).toMatchObject({ id: "brand-new", name: "Brand new" });
  });

  it("cleans report text to one clipped line", () => {
    const f = only([project(1, scorecard([feature({ name: `a\n\u202eb${"x".repeat(900)}` })], ["a"]))]);
    expect(f.name).toMatch(/^a bx+…$/);
    expect(f.name).toHaveLength(400);
  });
});

describe("the top figures", () => {
  const run = (over: Record<string, unknown>) => ({ type: "run", landed: "yes", clean: "yes", durable: "yes", cheap: "insufficient_data", review_rounds: "0", ...over });

  it("counts yes and no as known, and nothing else", () => {
    expect(
      readTotals(1, [
        run({}),
        run({ clean: "no (review_rounds=2)", durable: "no (follow-up fix abc1234 touched same files <14d)", review_rounds: "2", cheap: "real:1200t" }),
        run({ clean: "insufficient_data(no_postmortem)", durable: "pending(<14d)", review_rounds: "-", cheap: "proxy:9000B" }),
        run({ landed: "no(not_in_history)", durable: "-", review_rounds: "1" }),
        run({ landed: "insufficient_data(no_pr_url)", clean: "insufficient_data(no_postmortem)", durable: "-", review_rounds: "-" }),
        { type: "data_quality", notes: ["one log could not be read"] },
      ]),
    ).toEqual({ workspace_id: 1, runs: 5, merged: { yes: 3, known: 4 }, clean: { yes: 2, known: 3 }, lasting: { yes: 1, known: 2 }, lasting_too_soon: 1, one_round: { yes: 2, known: 3 }, cost_known: 1, notes: ["one log could not be read"] });
  });

  it("gives each project its own figures, never a sum", () => {
    const view = doingView([project(1, oldCard([]), {}, [run({})]), project(2, oldCard([]), {}, [run({}), run({})])], null);
    expect(view.totals.map((t) => [t.workspace_id, t.runs])).toEqual([[1, 1], [2, 2]]);
  });

  it("another report's body is not this one", () => {
    expect(readTotals(1, { type: "run" })).toBeNull();
    expect(readTotals(1, [{ type: "other" }])).toBeNull();
  });
});

describe("a project whose report failed", () => {
  it("keeps its row with the reason, beside the ones that worked", () => {
    const view = doingView(
      [
        { ...project(1, undefined), reports: [report("feature-scorecard", undefined, { status: "timeout", reason: "no answer in 60 s" }), report("loop-evidence", { odd: true })] },
        { ...project(2, scorecard([feature()], ["a"])), reports: [report("feature-scorecard", scorecard([feature()], ["a"]), { status: "failed", reason: "exit 1", stale: true }), report("steps", undefined)] },
        { ...project(3, undefined), problem: "loomwright_unavailable", plugin_version: null, reports: [] },
      ],
      null,
    );
    expect(view.projects.map((p) => p.reports.filter((r) => r.report === "feature-scorecard" || r.report === "loop-evidence").map((r) => [r.result, r.reason, r.stale]))).toEqual([
      [["failed", "no answer in 60 s", false], ["unknown_shape", null, false]],
      [["failed", "exit 1", true], ["none", null, false]],
      [["none", null, false], ["none", null, false]],
    ]);
    expect(view.features).toHaveLength(1);
    // A report Studio has no place for yet is named, so it is not missed.
    expect(view.projects[1]?.new_reports).toEqual(["steps"]);
  });
});

describe("GET /loomwright/doing", () => {
  let tmp = "";
  let store: Store | undefined;
  let off: (() => void) | undefined;
  afterEach(() => {
    off?.();
    if (store?.isOpen === true) store.close();
    rmSync(tmp, { recursive: true, force: true });
  });

  it("serves the stored bodies, runs nothing, and refuses a project that isn't saved", async () => {
    tmp = mkdtempSync(join(tmpdir(), "studio-lw-doing-"));
    const s = (store = new Store({ dataDir: join(tmp, "data") }));
    const path = join(tmp, "widgets");
    mkdirSync(path);
    execFileSync("git", ["init", "-q", path]);
    const id = s.prepare("INSERT INTO saved_workspaces (path, repo, added_at, last_used_at) VALUES (?, ?, ?, ?) RETURNING id").pluck().get(path, "acme/widgets", AT, AT) as number;
    const dir = join(s.dataDir, "loomwright-reports", String(id));
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "feature-scorecard.json"), JSON.stringify(scorecard([feature()], ["a"])));
    s.prepare("INSERT INTO loomwright_report_results (workspace_id, report, source, plugin_version, started_at, finished_at, status, reason, result_path) VALUES (?, 'feature-scorecard', 'contract', '19.4.0', ?, ?, 'ok', NULL, ?)").run(id, AT, AT, join("loomwright-reports", String(id), "feature-scorecard.json"));
    const reportRunner = vi.fn(async () => "{}");
    const cockpit = { reports: DOING_REPORTS.map((name) => ({ name, script: `scripts/${name}.sh`, args: [], schema_version: null, typical_seconds: null, host_mode_safe: true, scope: null })), actions: null, setup: null, signals: null, command_effects_declared: false, dropped: [] };
    const contract = { schema_version: 1, plugin_version: "19.4.0", commands: [], cockpit } as unknown as LoomwrightContract;
    off = registerLoomwrightCockpit(s, { now: () => new Date(AT), sessions: fakeEventSessions({ firstId: 1 }).sessions, wrightSettings: () => undefined, baseEnv: {}, homeDir: () => tmp, resolveInstall: () => ({ installPath: tmp, contract }), reportRunner });
    const handler = loomwrightPart.routes.find((r) => r.method === "GET" && r.path === "/loomwright/doing")!.handler;
    const ask = async (query: Record<string, string>) => handler({ params: {}, query, body: undefined, store: s, now: () => new Date(AT) } as ContributedRouteRequest);
    const all = await ask({});
    expect(all).toMatchObject({ status: 200, body: { workspace: null, features: [{ together: { ran: 30, caught: 6 } }], projects: [{ workspace_id: id, plugin_version: "19.4.0", problem: null, reports: DOING_REPORTS.map((report) => ({ report, result: report === "feature-scorecard" ? "ok" : "none" })) }] } });
    expect(await ask({ workspace: String(id) })).toMatchObject({ status: 200, body: { workspace: id } });
    expect(await ask({ workspace: "99" })).toMatchObject({ status: 404 });
    expect(await ask({ workspace: "x" })).toMatchObject({ status: 404 });
    // D287: a session's press is refused by the route itself too, before anything is read or asked.
    for (const path of ["/loomwright/doing/ask", "/loomwright/doing/ask/stop"]) {
      const press = loomwrightPart.routes.find((r) => r.method === "POST" && r.path === path)!.handler;
      const by = async (client: string) => press({ params: {}, query: {}, body: {}, store: s, now: () => new Date(AT), caller: { client } } as unknown as ContributedRouteRequest);
      expect(await by("session"), path).toMatchObject({ status: 403, body: { error: "session_refused" } });
      expect((await by("app")).status, path).not.toBe(403);
    }
    expect(reportRunner).not.toHaveBeenCalled();
  });
});
