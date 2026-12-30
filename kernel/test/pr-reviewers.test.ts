// D294: what the two reviewers did on each PR of a run (`src/loomwright/pr-reviewers.ts`), and the reports that take
// input (`runInputReport`): the PRs go in as one argument, one run answers for all of them, nothing is stored, a plain
// refresh never runs such a report, and what isn't known is null with a word, never 0.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { loomwrightPart, registerLoomwrightCockpit } from "../src/console/loomwright.js";
import type { ContributedRouteRequest } from "../src/features/contribution.js";
import type { CockpitReport } from "../src/loomwright/cockpit-contract.js";
import { resolveCockpitContract } from "../src/loomwright/cockpit-contract.js";
import type { LoomwrightContract } from "../src/loomwright/contract.js";
import { MAX_REVIEWER_PRS, parsePrList, readPrReviewers } from "../src/loomwright/pr-reviewers.js";
import { readReportResults, refreshReports } from "../src/loomwright/reports.js";
import { Store } from "../src/store/store.js";
import { fakeEventSessions } from "./session-fakes.js";

const AT = "2026-12-30T08:00:00.000Z";
const reviewer = (role: string, over: Record<string, unknown> = {}) => ({ role, providers: [{ provider: role === "first" ? "claude" : "grok", model: "unknown" }], rounds_ran: 2, rounds_did_not_run: 0, did_not_run_reasons: {}, raised: 5, survived: 3, refuted: 1, not_checked: 1, fixed: 3, only_this_reviewer: 2, only_survived_and_fixed: 2, tokens: { total: 9000, rounds_known: 1, rounds: 2 }, seconds: { total: "unknown", rounds_known: 0, rounds: 2 }, ...over });
const added = { pr: 12, status: "added_problems", line: "The second one added 2 problems", text: "The second one added 2 problems.", runs: 1, rounds: 2, rounds_both_ran: 2, reviewers: [reviewer("first"), reviewer("second")] };
const nothing = { pr: 15, status: "no_data", line: "No data", text: "No reviewer figures are recorded for this PR.", runs: 0, rounds: 0, rounds_both_ran: "unknown", reviewers: [] };
const body = (over: Record<string, unknown> = {}) => ({ schema_version: 1, status: "ok", reason: null, unreadable_files: 0, skipped_records: 0, same_problem: { rule: "Same file and near lines.", limit: "Two can count as one." }, notes: ["Survived is not proof."], prs: [added, nothing], ...over });

describe("parsePrList", () => {
  it("takes numbers joined with commas, each once, and nothing else", () => {
    expect(parsePrList("12,15,12")).toEqual([12, 15]);
    for (const bad of [undefined, "", "0", "12,", "1 2", "1;ls", "-1", "--root", "12, 15", "$(x)"]) expect(parsePrList(bad)).toBeUndefined();
    const many = Array.from({ length: MAX_REVIEWER_PRS + 1 }, (_, i) => i + 1);
    expect(parsePrList(many.join(","))).toBeUndefined();
    expect(parsePrList(many.slice(1).join(","))).toHaveLength(MAX_REVIEWER_PRS);
  });
});

describe("readPrReviewers", () => {
  it("passes the report's words and figures on, with null for each it gave as a word", () => {
    const read = readPrReviewers(body());
    expect(read).toMatchObject({
      prs: [
        { pr: 12, line: "The second one added 2 problems", rounds_both_ran: 2, reviewers: [{ role: "first", providers: [{ provider: "claude", model: null }], raised: 5, only_this: 2, tokens: { total: 9000, known: 1, rounds: 2 }, seconds: { total: null, known: 0, rounds: 2 } }, { role: "second" }] },
        { pr: 15, status: "no_data", line: "No data", rounds_both_ran: null, reviewers: [] },
      ],
      notes: ["Survived is not proof.", "Same file and near lines.", "Two can count as one."],
    });
  });

  it("gives the report's own reason when it could not answer, and says when the form is another", () => {
    expect(readPrReviewers(body({ status: "unknown", reason: "jq is not installed", prs: [] }))).toEqual({ reason: "jq is not installed" });
    for (const other of [null, [], {}, { status: "ok", prs: "x" }]) expect(readPrReviewers(other)).toEqual({ reason: "the report is in a form Studio can't read" });
  });
});

const report = (over: Partial<CockpitReport> = {}): CockpitReport => ({ name: "reviewer-scores-by-pr", script: "scripts/r.sh", args: ["prs", "<prs>", "--json"], schema_version: 1, typical_seconds: 1, host_mode_safe: true, scope: "checkout", needs_input: ["prs"], ...over });
const contract = (reports: readonly CockpitReport[] | null): LoomwrightContract => ({
  plugin_name: "loomwright", plugin_version: "19.5.0", contract_schema_version: 1, agents: [], commands: [], skills: [], result_schemas: [], hooks: [],
  host_switch: { env: "LW_HOST", state_dir_env: "LW_HOST_STATE", version: 1 } as unknown as LoomwrightContract["host_switch"],
  cockpit: { reports, actions: null, setup: null, signals: null, command_effects_declared: false, dropped: [] },
});

describe("a report that takes input", () => {
  let tmp = "";
  let store: Store;
  let off: (() => void) | undefined;
  let calls: (readonly string[])[] = [];
  let answer: () => string = () => JSON.stringify(body());
  let id = 0;

  beforeEach(() => {
    tmp = mkdtempSync(join(tmpdir(), "studio-lw-pr-reviewers-"));
    mkdirSync(join(tmp, "install", "scripts"), { recursive: true });
    mkdirSync(join(tmp, "repo", ".git"), { recursive: true });
    writeFileSync(join(tmp, "install", "scripts", "r.sh"), "");
    writeFileSync(join(tmp, "repo", ".git", "config"), "");
    store = new Store({ dataDir: join(tmp, "data") });
    calls = [];
    answer = () => JSON.stringify(body());
    id = store.prepare("INSERT INTO saved_workspaces (path, repo, added_at, last_used_at) VALUES (?, ?, ?, ?) RETURNING id").pluck().get(join(tmp, "repo"), "acme/p1", AT, AT) as number;
  });
  afterEach(() => {
    off?.();
    if (store.isOpen) store.close();
    rmSync(tmp, { recursive: true, force: true });
  });

  function ask(c: LoomwrightContract, prs: string | undefined, killed = false) {
    off = registerLoomwrightCockpit(store, {
      now: () => new Date(AT), sessions: fakeEventSessions({ firstId: 1 }).sessions, wrightSettings: () => undefined, baseEnv: {}, homeDir: () => tmp,
      resolveInstall: () => ({ installPath: join(tmp, "install"), contract: c }),
      reportRunner: async (_script, args) => {
        calls.push(args);
        return answer();
      },
      ...(killed ? { killSwitchEngaged: () => true } : {}),
    });
    const { handler } = loomwrightPart.routes.find((r) => r.method === "GET" && r.path === "/loomwright/workspaces/:id/pr-reviewers")!;
    return Promise.resolve(handler({ params: { id: String(id) }, query: prs === undefined ? {} : { prs }, body: undefined, store, now: () => new Date(AT) } as unknown as ContributedRouteRequest));
  }

  it("answers for every PR from one run, with the numbers as one argument, and stores nothing", async () => {
    expect(await ask(contract([report()]), "12,15")).toMatchObject({ status: 200, body: { workspace_id: id, state: "ok", reason: null, plugin_version: "19.5.0", prs: [{ pr: 12 }, { pr: 15, line: "No data" }] } });
    expect(calls).toEqual([["prs", "12,15", "--json"]]);
    expect(readReportResults(store, id)).toEqual([]);
  });

  it("refuses anything but PR numbers before it runs anything", async () => {
    for (const bad of [undefined, "", "1;ls", "--root"]) expect(await ask(contract([report()]), bad)).toMatchObject({ body: { error: "invalid_input" } });
    expect(calls).toEqual([]);
  });

  it("says when this Loomwright has no such report, or one with another input", async () => {
    for (const c of [contract([]), contract([report({ needs_input: ["prs", "month"] })]), contract([report({ args: ["prs", "--json"] })]), contract([report({ host_mode_safe: false })])]) {
      expect(await ask(c, "12")).toMatchObject({ status: 200, body: { state: "no_report", plugin_version: "19.5.0", prs: [] } });
      off?.();
    }
    expect(calls).toEqual([]);
  });

  it("says why when the report failed, and starts nothing with the kill switch on", async () => {
    answer = () => {
      throw Object.assign(new Error("x"), { code: 2, stderr: "no jq here\n" });
    };
    expect(await ask(contract([report()]), "12")).toMatchObject({ status: 200, body: { state: "failed", reason: "exit 2: no jq here" } });
    off?.();
    answer = () => "not json";
    expect(await ask(contract([report()]), "12")).toMatchObject({ body: { state: "failed", reason: "output is not JSON" } });
    off?.();
    calls = [];
    expect(await ask(contract([report()]), "12", true)).toMatchObject({ body: { state: "kill_switch" } });
    expect(calls).toEqual([]);
  });

  it("is no part of a refresh: its placeholder is never run as it stands", async () => {
    const c = contract([report(), report({ name: "plain", args: ["--json"], needs_input: undefined as never })]);
    expect(resolveCockpitContract(c)).toMatchObject({ reports: [{ name: "plain" }], input_reports: [{ name: "reviewer-scores-by-pr" }] });
    const deps = { store, now: () => new Date(AT), resolveInstall: () => ({ installPath: join(tmp, "install"), contract: c }), baseEnv: {}, run: async (_s: string, args: readonly string[]) => (calls.push(args), "{}") };
    const all = refreshReports(deps, { id, path: join(tmp, "repo") });
    if (!all.ok) throw new Error(all.error);
    await all.done;
    expect(calls).toEqual([["--json"]]);
    expect(refreshReports(deps, { id, path: join(tmp, "repo") }, ["reviewer-scores-by-pr"])).toMatchObject({ ok: false, error: "unknown_report" });
  });
});
