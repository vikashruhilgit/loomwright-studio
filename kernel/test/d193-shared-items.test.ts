// D193: the facts both tabs read each item by, the "looks already built" evidence, and the item list's own refresh.
// Fixtures only: no real GitHub call, no Loomwright install, no run.
import { existsSync, mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { startApiServer } from "../src/api/index.js";
import { engageKillSwitch, releaseKillSwitch } from "../src/api/kill-switch.js";
import { SESSION_MARKER_HEADER } from "../src/console/away.js";
import { LOOMWRIGHT_DUE_WORK, loomwrightPart, registerLoomwrightCockpit } from "../src/console/loomwright.js";
import type { LoomwrightCockpitDeps } from "../src/console/loomwright.js";
import type { ContributedRouteRequest, ContributedRouteResponse } from "../src/features/contribution.js";
import { PHASE1_RESERVED, SHIPPED_CONTRIBUTIONS, mergeContributions } from "../src/features/index.js";
import { createGitHubClient } from "../src/integrations/github/client.js";
import type { GitHubMergedPull, GitHubMergedPullReads } from "../src/integrations/types.js";
import { builtBy, readBuilt, readBuiltAfterBoard, requirementNames } from "../src/loomwright/built-evidence.js";
import type { LoomwrightContract } from "../src/loomwright/contract.js";
import { ITEM_REFRESH_FILE, ITEM_REFRESH_MIN_MS, ITEM_REFRESH_WAIT_MS, isItemRefreshWrite, itemRefreshOn, runDueItemRefreshes, setItemRefresh } from "../src/loomwright/item-refresh.js";
import { publishProblem } from "../src/loomwright/draft-requirements.js";
import { markRequirementDone } from "../src/loomwright/mark-done.js";
import { UPDATE_HOLD_FILE } from "../src/loomwright/plugin-update.js";
import { readReportResults } from "../src/loomwright/reports.js";
import type { DueReportDeps } from "../src/loomwright/reports.js";
import { lacksOf, requirementsView } from "../src/loomwright/requirements.js";
import type { RequirementFile } from "../src/loomwright/requirements.js";
import { Store } from "../src/store/store.js";
import { makeCheckout } from "./fixtures/loomwright-run-files/harness.js";
import { fakeEventSessions, stubProvider, unexpectedAbandon } from "./session-fakes.js";

const R = ".supervisor/requirements";
const RUN = "automate-2026-12-17-202218";
const T0 = new Date("2026-12-24T12:00:00.000Z");
/** The three live cases (loomwright PRs 1258, 1254 and 1174), each with its body's own words. */
const LIVE: readonly GitHubMergedPull[] = [
  { number: 1258, title: "retry GitHub network errors", merged_at: "2026-12-20T07:35:37Z", body: "## Why\nThe lane sat parked. Requirement: `automate-followups/41` (loomwright-meta f8129dd8)." },
  { number: 1254, title: "the owner can add items to a live parallel run", merged_at: "2026-12-19T14:25:28Z", body: "**What.** Requirement `parallel-automate/26`, on `loomwright-meta`.\n- `already_done` reads `backlog-for-clients/2026-12-18-182433-a-run-never-builds`." },
  { number: 1174, title: "lane-answer takes a typed answer", merged_at: "2026-12-12T00:00:00Z", body: "Requirement: `.supervisor/requirements/lane-answer-other/2026-12-12-140000-lane-answer-takes-a-typed-answer.md`" },
];
const ITEMS = ["automate-followups/41-network-retry-and-resume", "parallel-automate/26-a-live-run-takes-more-items", "lane-answer-other/2026-12-12-140000-lane-answer-takes-a-typed-answer", "backlog-for-clients/2026-12-18-182433-a-run-never-builds"];

let tmp: string;
let store: Store;
beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), "d193-"));
  store = new Store({ dataDir: join(tmp, "data") });
});
afterEach(() => {
  if (store.isOpen) store.close();
  rmSync(tmp, { recursive: true, force: true });
});

const reads = (pulls: readonly GitHubMergedPull[] | null): GitHubMergedPullReads & { calls: number } => ({
  calls: 0,
  searchMergedPulls() {
    this.calls += 1;
    return Promise.resolve(pulls === null ? { ok: false as const, error: "unreachable" as const } : { ok: true as const, data: pulls, rateLimit: { limit: 30, remaining: 29, reset_at: null } }) as never;
  },
});

/** An install that declares the item list, the load reading and one more report. */
function fakeInstall(): { installPath: string; contract: LoomwrightContract } {
  const install = join(tmp, "install");
  mkdirSync(join(install, "scripts"), { recursive: true });
  const report = (name: string): object => ({ name, script: `scripts/${name}.sh`, args: ["--json"], schema_version: null, typical_seconds: null, host_mode_safe: "unknown", scope: null });
  for (const n of ["backlog", "machine-load", "janitor"]) writeFileSync(join(install, "scripts", `${n}.sh`), "#!/bin/sh\n");
  const contract = { plugin_name: "loomwright", plugin_version: "19.1.0", contract_schema_version: 1, agents: [], commands: [], skills: [], result_schemas: [], hooks: [], host_switch: { env: "LOOMWRIGHT_HOST_MODE", state_dir_env: "LOOMWRIGHT_STATE_DIR", effect: "host mode" }, cockpit: { reports: ["backlog", "machine-load", "janitor"].map(report), actions: null, setup: null, signals: null, command_effects_declared: false, dropped: [] } } as unknown as LoomwrightContract;
  return { installPath: install, contract };
}

describe("looks already built", () => {
  it("finds the three live cases and not the item a body only mentions", () => {
    const pulls = LIVE.map((p) => ({ number: p.number, title: p.title, merged_at: p.merged_at, names: requirementNames(p.body) }));
    expect([...builtBy(ITEMS, pulls)].map(([k, p]) => [k, p.number])).toEqual([[ITEMS[0], 1258], [ITEMS[1], 1254], [ITEMS[2], 1174]]);
  });

  it("ignores a requirement named for later, and a name two items share", () => {
    expect(requirementNames("New requirement: `a/01`\nFollow-up requirement `a/02`\nrequirement `../x y`\nRequirement: `a/03`")).toEqual(["a/03"]);
    const pull = { number: 1, title: "x", merged_at: null, names: ["01-fix", "a/01"] };
    expect(builtBy(["a/01-fix", "b/01-fix"], [pull]).size).toBe(1);
    expect(builtBy(["a/01-fix", "a/01-other"], [pull]).size).toBe(1);
    expect(builtBy(["a/01-one", "a/01-other"], [pull]).size).toBe(0);
  });

  it("reads once per board read, keeps earlier pull requests, and keeps the last answer when GitHub fails", async () => {
    const run = (board: string, c: GitHubMergedPullReads) => readBuiltAfterBoard(store.dataDir, 3, "o/r", board, () => c, () => T0);
    const first = reads(LIVE);
    expect(await run("b1", first)).toBe(true);
    expect(await run("b1", first)).toBe(false);
    expect(first.calls).toBe(1);
    await run("b2", reads([]));
    expect(readBuilt(store.dataDir, 3, "o/r")?.pulls.map((p) => p.number)).toEqual([1258, 1254, 1174]);
    await run("b3", reads(null));
    const kept = readBuilt(store.dataDir, 3, "o/r");
    expect([kept?.pulls.length, kept?.failed_at, kept?.board]).toEqual([3, T0.toISOString(), "b3"]);
    expect(JSON.stringify(kept)).not.toContain("parked");
    expect(readBuilt(store.dataDir, 3, "o/other")).toBeUndefined();
  });

  it("asks GitHub for one page of the repo's merged pull requests, with GET", async () => {
    const seen: string[] = [];
    const client = createGitHubClient({
      readToken: () => `github_pat_${"a".repeat(40)}`,
      fetch: ((url: string | URL, init?: { method?: string }) => {
        seen.push(`${init?.method ?? "GET"} ${String(url)}`);
        return Promise.resolve(new Response(JSON.stringify({ items: [{ number: 7, title: "t", body: null, pull_request: { merged_at: "2026-12-20T00:00:00Z" } }] }), { status: 200 }));
      }) as never,
    });
    const answer = await client.searchMergedPulls("o/r", "requirement");
    expect(answer).toMatchObject({ ok: true, data: [{ number: 7, title: "t", body: "", merged_at: "2026-12-20T00:00:00Z" }] });
    expect(seen).toEqual(["GET https://api.github.com/search/issues?q=repo%3Ao%2Fr%20is%3Apr%20is%3Amerged%20requirement%20in%3Abody&sort=created&order=desc&per_page=100"]);
  });
});

describe("a file's facts", () => {
  it("carries the run's word, the missing sections, the note mark, the draft's origin and the evidence", async () => {
    const ws = makeCheckout(tmp, "loomwright", "https://github.com/o/r.git");
    const write = (rel: string, text: string): void => {
      mkdirSync(join(ws, rel, ".."), { recursive: true });
      writeFileSync(join(ws, rel), text);
    };
    write(`${R}/a/01-x.md`, "# X\n\n## Status: pending\n\n## Depends on\nnone\n\n## Touches\nsrc/a.ts\n");
    write(`${R}/a/02-y.md`, "# Y\n\n## Status: pending\n");
    write(`${R}/a/00-overview.md`, "# Overview\n");
    write(`${R}/loose-plan.md`, "# Loose\n");
    write(`${R}/proposed/${RUN}-L1--01-x--dismissed-ab.md`, `# Dismissed finding: z\n\n## Status: proposed\n\n- **Run:** ${RUN}-L1\n- **Item:** ${R}/a/01-x.md\n- **PR:** https://github.com/o/r/pull/12\n- **Decision:** undecided\n\n### Entry 1\n### Entry 2\n`);
    write(`.supervisor/automate/${RUN}.md`, `# Automate Run: x\n## Status: running\n## Run Config\n- parallel: 5\n## Queue\n- [x] ${R}/a/01-x.md\n- [ ] ${R}/a/02-y.md\n## Current\n## Progress\n`);
    await readBuiltAfterBoard(store.dataDir, 3, "o/r", "b", () => reads([{ number: 9, title: "built", body: "Requirement: `a/02`", merged_at: null }]), () => T0);
    const v = requirementsView(store, { id: 3, path: ws, repo: "o/r" });
    const all = new Map([...v.requirements, ...v.plans, ...v.proposed, ...v.drafts].map((f): [string, RequirementFile] => [f.path.slice(R.length + 1), f]));
    expect(all.get("a/01-x.md")?.facts).toEqual({ run_check: "done", run_checked_in: RUN, status: "open", queued_in: null, note: false, lacks: [], built_by: null, draft: null });
    expect(all.get("a/02-y.md")?.facts).toMatchObject({ queued_in: RUN, lacks: ["touches", "depends_on"], built_by: { number: 9, title: "built" } });
    expect([all.get("a/00-overview.md")?.facts?.note, all.get("loose-plan.md")?.facts?.note]).toEqual([true, true]);
    expect([...all.values()].find((f) => f.facts?.draft != null)?.facts?.draft).toEqual({ item: `${R}/a/01-x.md`, item_title: "X", run: `${RUN}-L1`, pr: 12, decision: "undecided", findings: 2 });
    // On another repo, or none, the draft's number would name an unrelated PR.
    const draftPrs = (repo: string | null): readonly (number | null)[] => {
      const moved = requirementsView(store, { id: 3, path: ws, repo });
      return [...moved.proposed, ...moved.drafts].flatMap((f) => (f.facts?.draft == null ? [] : [f.facts.draft.pr]));
    };
    expect([draftPrs("O/R"), draftPrs("o/r2"), draftPrs(null)]).toEqual([[12], [null], [null]]);
  });

  it("shows merged pull requests only while the workspace is on the repo they were read from", async () => {
    const ws = makeCheckout(tmp, "loomwright", "https://github.com/o/r.git");
    mkdirSync(join(ws, R, "a"), { recursive: true });
    writeFileSync(join(ws, R, "a/02-y.md"), "# Y\n\n## Status: pending\n");
    await readBuiltAfterBoard(store.dataDir, 3, "o/r", "b", () => reads([{ number: 9, title: "built", body: "Requirement: `a/02`", merged_at: null }]), () => T0);
    const builtOn = (repo: string | null) => {
      const v = requirementsView(store, { id: 3, path: ws, repo });
      return [...v.requirements, ...v.drafts].map((f) => [f.path, f.facts?.built_by]);
    };
    const path = `${R}/a/02-y.md`;
    expect(builtOn("o/r")).toEqual([[path, { number: 9, title: "built" }]]);
    expect(builtOn("o/r2")).toEqual([[path, null]]);
    expect(builtOn(null)).toEqual([[path, null]]);
  });

  it("the owner marks it done with the PR that says it built it; any other PR, or a live run, is refused (D322)", async () => {
    const path = makeCheckout(tmp, "loomwright", "https://github.com/o/r.git");
    const file = `${R}/a/02-y.md`;
    mkdirSync(join(path, R, "a"), { recursive: true });
    writeFileSync(join(path, file), "# Y\n\n## Status: pending\n");
    await readBuiltAfterBoard(store.dataDir, 3, "o/r", "b", () => reads([{ number: 9, title: "built", body: "Requirement: `a/02`", merged_at: null }]), () => T0);
    const { installPath, contract } = fakeInstall();
    for (const f of ["automate-helpers.sh", "automate-next-step.sh"]) writeFileSync(join(installPath, "scripts", f), "exit 9\n");
    const calls: (readonly string[])[] = [];
    const deps = {
      store,
      now: () => T0,
      killSwitchEngaged: () => false,
      targetOf: () => ({ workspace: { id: 3, path, repo: "o/r" }, installPath, contract: contract as never }),
      guardedRunner: async (_script: string, args: readonly string[]) => {
        calls.push(args);
        writeFileSync(join(path, file), "# Y\n\n## Status: pending\n\n## Status: done\n");
        return `backlog-stamp: stamped ${file} — done\n`;
      },
    } as unknown as Parameters<typeof markRequirementDone>[0];
    expect(await markRequirementDone(deps, 3, file, 8)).toMatchObject({ ok: false, error: "not_evidence" });
    expect(await markRequirementDone(deps, 3, "../x.md", 9)).toMatchObject({ ok: false, error: "invalid_input" });
    expect(await markRequirementDone({ ...deps, killSwitchEngaged: () => true }, 3, file, 9)).toMatchObject({ ok: false, error: "kill_switch" });
    store.prepare("INSERT INTO sessions (id, agent, status, cwd, started_at) VALUES (1, 'wright', 'running', ?, ?)").run(path, T0.toISOString());
    store.prepare("INSERT INTO work_steps (key, status, result_json) VALUES ('event:1:automate-run', 'done', '{\"session_id\":1}')").run();
    expect(await markRequirementDone(deps, 3, file, 9)).toMatchObject({ ok: false, error: "run_live" });
    store.prepare("UPDATE sessions SET status = 'completed'").run();
    expect(calls).toEqual([]);
    expect(await markRequirementDone(deps, 3, file, 9)).toEqual({ ok: true, problem: null });
    expect(calls).toEqual([["backlog-stamp", file, "done", "--pr", "https://github.com/o/r/pull/9", "--root", path, "--confirm"]]);
    expect(await markRequirementDone(deps, 3, file, 9)).toMatchObject({ ok: false, error: "already_done" });
    // What 19.5.2 prints when the link's repository isn't in the project's allow list (probed 2026-12-31).
    expect(publishProblem(`backlog-stamp: stamped ${file} — done\nbacklog-stamp: meta-publish: blocked — scrub hit (nothing pushed; files kept locally)\n`)).toBe("closed here, but not published: Loomwright's check for private text stopped it");
    expect(store.prepare("SELECT payload_json FROM events WHERE kind = 'requirement_marked_done'").pluck().all()).toEqual([JSON.stringify({ workspace: 3, path: file, pr: 9, published: true })]);
  });

  it("reads the two sections as Loomwright's own check does", () => {
    const text = (touches: string, depends: string): string => `## Touches\n${touches}\n\n## Depends on\n${depends}\n`;
    expect(lacksOf(text("unknown", "none"))).toEqual([]);
    expect(lacksOf(text("a/b.ts\nc.md", "07\n12a.md"))).toEqual([]);
    expect(lacksOf(text("- a/b.ts", "item 7"))).toEqual(["touches", "depends_on"]);
    expect(lacksOf("```\n## Touches\na\n```\n")).toEqual(["touches", "depends_on"]);
  });
});

describe("keep item states fresh", () => {
  const ran: string[] = [];
  let load: string;
  let clock: Date;
  let ws: { id: number; path: string };
  let deps: DueReportDeps;
  const touch = (at: Date): void => {
    const dir = join(ws.path, ".supervisor", "automate");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "r.md"), "x");
    utimesSync(join(dir, "r.md"), at, at);
    utimesSync(dir, new Date(0), new Date(0));
  };
  const tick = async (): Promise<readonly string[]> => Promise.all(runDueItemRefreshes(deps).map((r) => r.done));

  beforeEach(() => {
    ran.length = 0;
    load = "ok";
    clock = T0;
    const { installPath: install, contract } = fakeInstall();
    const path = join(tmp, "ws");
    mkdirSync(path, { recursive: true });
    const id = store.prepare<[string, string, string], number>("INSERT INTO saved_workspaces (path, repo, added_at, last_used_at) VALUES (?, NULL, ?, ?) RETURNING id").pluck().get(path, T0.toISOString(), T0.toISOString()) as number;
    ws = { id, path };
    deps = {
      store,
      now: () => clock,
      resolveInstall: () => ({ installPath: install, contract }),
      run: (script: string) => {
        const name = script.split("/").pop()!.replace(/\.sh$/, "");
        ran.push(name);
        return Promise.resolve(JSON.stringify(name === "machine-load" ? { state: load } : { items: [] }));
      },
      baseEnv: { PATH: "/usr/bin:/bin" },
      warn: () => undefined,
      listWorkspaces: () => [{ ...ws, state: "ready" }],
    } as unknown as DueReportDeps;
  });

  it("is off until the owner turns it on, for that path only", () => {
    expect(itemRefreshOn(store.dataDir, ws)).toBe(false);
    expect(runDueItemRefreshes(deps)).toEqual([]);
    setItemRefresh(store.dataDir, ws, true, T0);
    expect([itemRefreshOn(store.dataDir, ws), itemRefreshOn(store.dataDir, { ...ws, path: "/other" })]).toEqual([true, false]);
    setItemRefresh(store.dataDir, ws, false, T0);
    expect(itemRefreshOn(store.dataDir, ws)).toBe(false);
    writeFileSync(join(store.dataDir, ITEM_REFRESH_FILE), "[");
    expect(setItemRefresh(store.dataDir, ws, true, T0)).toBe(false);
  });

  it("reads only the item list, at most once an hour, only after a change", async () => {
    setItemRefresh(store.dataDir, ws, true, T0);
    expect(await tick()).toEqual(["read"]);
    expect(ran).toEqual(["machine-load", "backlog"]);
    touch(new Date(T0.getTime() + 60_000));
    clock = new Date(T0.getTime() + ITEM_REFRESH_MIN_MS - 1000);
    expect(await tick()).toEqual([]);
    clock = new Date(T0.getTime() + ITEM_REFRESH_MIN_MS);
    expect(await tick()).toEqual(["read"]);
    clock = new Date(T0.getTime() + 3 * ITEM_REFRESH_MIN_MS);
    expect(await tick()).toEqual([]);
  });

  it("waits while the Mac is busy or its load can't be read, and does nothing under the kill switch", async () => {
    setItemRefresh(store.dataDir, ws, true, T0);
    load = "overloaded";
    expect(await tick()).toEqual(["busy"]);
    expect(await tick()).toEqual([]);
    clock = new Date(T0.getTime() + ITEM_REFRESH_WAIT_MS);
    load = 7 as unknown as string;
    expect(await tick()).toEqual(["busy"]);
    expect(ran).toEqual(["machine-load", "machine-load"]);
    engageKillSwitch(store, T0.toISOString());
    clock = new Date(T0.getTime() + 2 * ITEM_REFRESH_WAIT_MS);
    expect(runDueItemRefreshes(deps)).toEqual([]);
  });

  it.each(["kill switch", "update hold"])("does not start the item list's read when the %s comes on during the load reading", async (stop) => {
    setItemRefresh(store.dataDir, ws, true, T0);
    const going = tick();
    if (stop === "kill switch") engageKillSwitch(store, T0.toISOString());
    else writeFileSync(join(store.dataDir, UPDATE_HOLD_FILE), JSON.stringify({ held_at: T0.toISOString(), phase: "waiting", update_started_at: null, stopped: [] }));
    expect(await going).toEqual(["not_started"]);
    expect(ran).toEqual(["machine-load"]);
  });
});

describe("the kill switch and the due work's outward calls", () => {
  let ws: { id: number; path: string };
  beforeEach(() => {
    const path = makeCheckout(tmp, "loomwright", "https://github.com/o/r.git");
    const id = store.prepare<[string, string, string], number>("INSERT INTO saved_workspaces (path, repo, added_at, last_used_at) VALUES (?, 'o/r', ?, ?) RETURNING id").pluck().get(path, T0.toISOString(), T0.toISOString()) as number;
    ws = { id, path };
  });
  const register = (extra: Partial<LoomwrightCockpitDeps>): (() => void) =>
    registerLoomwrightCockpit(store, {
      now: () => T0, sessions: fakeEventSessions({ firstId: 500 }).sessions, wrightSettings: () => ({ model: "claude-test-model", permissionMode: "default" }), baseEnv: {}, homeDir: () => tmp,
      resolveInstall: () => {
        throw new Error("no install in this test");
      },
      reportRunner: async () => "{}", guardedRunner: async () => "", setupRunner: async () => "", gh: async () => "{}", readRunState: () => ({ ok: true, runs: [], lock: { held: false, pid: null } }), metaFetch: () => null,
      ...extra,
    });

  it("reads the merged pull requests once after a board read, and never while it is engaged", async () => {
    store.prepare("INSERT INTO connectors (kind, status, reachable_repos_json) VALUES ('github', 'connected', ?)").run(JSON.stringify(["o/r"]));
    store.prepare("INSERT INTO loomwright_report_results (workspace_id, report, source, plugin_version, started_at, finished_at, status) VALUES (?, 'backlog', 'contract', '19.1.0', ?, ?, 'ok')").run(ws.id, T0.toISOString(), T0.toISOString());
    const pulls = reads(LIVE);
    const unregister = register({ mergedPulls: () => pulls });
    try {
      engageKillSwitch(store, T0.toISOString());
      await LOOMWRIGHT_DUE_WORK({ store, now: () => T0 });
      expect(pulls.calls).toBe(0);
      releaseKillSwitch(store, T0.toISOString());
      await LOOMWRIGHT_DUE_WORK({ store, now: () => T0 });
      await expect.poll(() => readBuilt(store.dataDir, ws.id, "o/r")?.pulls.length).toBe(3);
      await LOOMWRIGHT_DUE_WORK({ store, now: () => T0 });
      expect(pulls.calls).toBe(1);
    } finally {
      unregister();
    }
  });

  it.each([false, true])("fetches the meta branch after the item list was read, unless it came on during the read (%s)", async (engage) => {
    setItemRefresh(store.dataDir, ws, true, T0);
    const seen: string[] = [];
    const unregister = register({
      resolveInstall: fakeInstall,
      reportRunner: async (script: string) => {
        const name = script.split("/").pop()!;
        seen.push(name);
        if (engage && name === "backlog.sh") engageKillSwitch(store, T0.toISOString());
        return JSON.stringify(name === "machine-load.sh" ? { state: "ok" } : { items: [] });
      },
      metaFetch: () => {
        seen.push("fetch");
        return null;
      },
    });
    try {
      await LOOMWRIGHT_DUE_WORK({ store, now: () => T0 });
      await expect.poll(() => readReportResults(store, ws.id).find((r) => r.report === "backlog")?.finished_at ?? null).not.toBeNull();
      await new Promise((done) => setTimeout(done, 50));
      expect(seen).toEqual(["machine-load.sh", "backlog.sh", ...(engage ? [] : ["fetch"])]);
    } finally {
      unregister();
    }
  });
});

describe("only the owner turns it on: PUT …/item-refresh is refused to a kernel-started session", () => {
  const PATH = "/loomwright/workspaces/:id/item-refresh";
  let ws: { id: number; path: string };
  let unregister: () => void;
  beforeEach(() => {
    const path = makeCheckout(tmp, "loomwright", "https://github.com/o/r.git");
    const id = store.prepare<[string, string, string], number>("INSERT INTO saved_workspaces (path, repo, added_at, last_used_at) VALUES (?, 'o/r', ?, ?) RETURNING id").pluck().get(path, T0.toISOString(), T0.toISOString()) as number;
    ws = { id, path };
    unregister = registerLoomwrightCockpit(store, {
      now: () => T0, sessions: fakeEventSessions({ firstId: 500 }).sessions, wrightSettings: () => ({ model: "claude-test-model", permissionMode: "default" }), baseEnv: {}, homeDir: () => tmp,
      resolveInstall: () => {
        throw new Error("no install in this test");
      },
      reportRunner: async () => "{}", guardedRunner: async () => "", setupRunner: async () => "", gh: async () => "{}", readRunState: () => ({ ok: true, runs: [], lock: { held: false, pid: null } }), killSwitchEngaged: () => false,
    });
  });
  afterEach(() => unregister());

  const call = async (method: string, extra: Partial<ContributedRouteRequest>): Promise<ContributedRouteResponse> => {
    const found = loomwrightPart.routes.find((r) => r.method === method && r.path === PATH);
    if (found === undefined) throw new Error(`no route ${method} ${PATH}`);
    return (await found.handler({ params: { id: String(ws.id) }, query: {}, body: undefined, store, now: () => T0, ...extra } as ContributedRouteRequest)) as ContributedRouteResponse;
  };
  const session = { caller: { client: "session" } } as Partial<ContributedRouteRequest>;

  it("names only the write", () => {
    expect(isItemRefreshWrite("PUT", "/loomwright/workspaces/3/item-refresh")).toBe(true);
    expect(isItemRefreshWrite("GET", "/loomwright/workspaces/3/item-refresh")).toBe(false);
    expect(isItemRefreshWrite("PUT", "/loomwright/workspaces/3/lane-default")).toBe(false);
  });

  it("the route refuses a session and writes nothing; its GET stays open and the owner's PUT works", async () => {
    expect(await call("PUT", { ...session, body: { on: true } })).toMatchObject({ status: 403, body: { error: "session_refused" } });
    expect(existsSync(join(store.dataDir, ITEM_REFRESH_FILE))).toBe(false);
    expect(await call("PUT", { body: { on: true } })).toMatchObject({ status: 200, body: { on: true } });
    expect(await call("PUT", { ...session, body: { on: false } })).toMatchObject({ status: 403 });
    expect(await call("GET", session)).toMatchObject({ status: 200, body: { workspace_id: ws.id, on: true } });
  });

  it("the API server answers a session 403 session_refused before the route, and lets the owner's PUT through", async () => {
    const token = "t".repeat(32);
    const server = await startApiServer(
      { store, sessions: { stopAll: async () => [], abandonSession: unexpectedAbandon }, loop: { start: () => {}, stop: async () => {} }, authProviders: [stubProvider()], token, routes: mergeContributions(SHIPPED_CONTRIBUTIONS, PHASE1_RESERVED).routes },
      { now: () => T0 },
    );
    try {
      const put = (headers: Record<string, string>): Promise<Response> =>
        fetch(`http://127.0.0.1:${server.port}/loomwright/workspaces/${ws.id}/item-refresh`, { method: "PUT", headers: { authorization: `Bearer ${token}`, "content-type": "application/json", ...headers }, body: JSON.stringify({ on: true }) });
      const refused = await put({ [SESSION_MARKER_HEADER]: "1" });
      expect(refused.status).toBe(403);
      // The server's own words, so this fails if only the route's second check is left.
      expect(await refused.json()).toEqual({ error: "session_refused", message: "keeping the item list fresh is the owner's to turn on: a session can only propose it" });
      expect(itemRefreshOn(store.dataDir, ws)).toBe(false);
      expect((await put({})).status).toBe(200);
      expect(itemRefreshOn(store.dataDir, ws)).toBe(true);
    } finally {
      await server.close();
    }
  });
});
