// lc-6: every `/automate` run in a checkout, newest first, with each run's items (`src/automate/run-history.ts`),
// and the cockpit route that serves one page of it (`GET /loomwright/workspaces/:id/automate-runs`).
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { RUN_HISTORY_MAX_LIMIT, parseRunHistory, readRunHistory, timeKey } from "../src/automate/run-history.js";
import type { RunHistoryRow, RunHistoryRun } from "../src/automate/run-history.js";
import { MAX_RUN_FILE_BYTES } from "../src/automate/run-state.js";
import { loomwrightPart, registerLoomwrightCockpit } from "../src/console/loomwright.js";
import { Store } from "../src/store/index.js";

const PR = (n: number): string => `https://github.com/acme/widgets/pull/${n}`;
const L1 = ".supervisor/requirements/set/2026-12-01-100000-a-first.md";
const L2 = ".supervisor/requirements/set/2026-12-01-100100-b-second.md";
const L3 = ".supervisor/requirements/set/2026-12-01-100200-c-third.md";

/** A done `--parallel 2` run: two lanes in one wave, a third item in its own lane PR. */
const PARALLEL_DONE = [
  "# Automate Run: backlog the set",
  "## Status: done",
  "## Source",
  "- backlog .supervisor/requirements/set/_BACKLOG.md",
  "## Run Config",
  "- mode: safe | limit: 5 | trust_unprotected: false",
  "- parallel: 2",
  "## Queue",
  `- [x] ${L1}`,
  `- [x] ${L2}`,
  `- [x] ${L3}`,
  "## Current",
  "## Progress",
  "- 2026-12-01T10:00:00Z run created from backlog .supervisor/requirements/set/_BACKLOG.md (--parallel 2)",
  `- 2026-12-01T11:00:00Z wave built: wave/run-w1 — PR ${PR(20)} (lanes: L1 PR #11, L2 PR #12; ci skipped)`,
  `- fleet closeout: L1 ${L1} done (PR ${PR(11)})`,
  `- fleet closeout: L2 ${L2} done (PR ${PR(12)})`,
  `- fleet closeout: L3 ${L3} done (PR ${PR(13)})`,
  "- 2026-12-01T12:30:00Z wave closed — Queue empty, run finalized",
].join("\n");

/** A paused sequential run: one skipped, one abandoned, the current item parked awaiting merge, one not started. */
const PAUSED = [
  "# Automate Run: folder work",
  "## Status: paused",
  "## Source",
  "- folder .supervisor/requirements/work",
  "## Run Config",
  "- mode: safe | limit: 5",
  "## Queue",
  "- [x] .supervisor/requirements/work/01-skip.md  # skipped: moved to a separate session by the owner",
  "- [x] .supervisor/requirements/work/02-drop.md  # abandoned: superseded",
  "- [ ] .supervisor/requirements/work/03-live.md",
  "- [ ] .supervisor/requirements/work/04-next.md",
  "## Current",
  `- item: .supervisor/requirements/work/03-live.md | status: awaiting_merge | pr: ${PR(31)} | branch: feature/03-live`,
  "- pause_reason: awaiting_merge",
  "## Progress",
  "- 2026-11-30T08:00:00Z run created from folder .supervisor/requirements/work",
  "- 2026-11-30T09:15:00Z parked awaiting_merge",
].join("\n");

const run = (row: RunHistoryRow | undefined): RunHistoryRun => {
  expect(row?.kind).toBe("run");
  return row as RunHistoryRun;
};

let tmp: string;
beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), "run-history-"));
});
afterEach(() => {
  rmSync(tmp, { recursive: true, force: true });
});

function write(rel: string, text: string): void {
  const path = join(tmp, rel);
  mkdirSync(join(path, ".."), { recursive: true });
  writeFileSync(path, text);
}

describe("parseRunHistory", () => {
  it("reads a parallel run's source, lanes, check-offs and times, and gives each item its lane PR first, then its wave PR", () => {
    const r = run(parseRunHistory("automate-2026-12-01-100000", PARALLEL_DONE, null));
    expect(r).toMatchObject({ status: "done", title: "backlog the set", parallel: 2, checked: 3, first_at: "2026-12-01T10:00:00Z", last_at: "2026-12-01T12:30:00Z" });
    expect(r.source).toEqual({ kind: "backlog", value: ".supervisor/requirements/set/_BACKLOG.md" });
    expect(r.items.map((i) => [i.path, i.check, i.prs.map((p) => `${p.kind}#${p.number}`)])).toEqual([
      [L1, "done", ["item#11", "wave#20"]],
      [L2, "done", ["item#12", "wave#20"]],
      [L3, "done", ["item#13"]],
    ]);
  });

  it("reads a paused run's skip and abandon reasons and marks the current item with its status, branch and PR", () => {
    const r = run(parseRunHistory("automate-2026-11-30-080000", PAUSED, null));
    expect(r).toMatchObject({ status: "paused", pause_reason: "awaiting_merge", parallel: null, checked: 2 });
    expect(r.source).toEqual({ kind: "folder", value: ".supervisor/requirements/work" });
    expect(r.items.map((i) => [i.check, i.reason, i.current, i.current_status, i.branch])).toEqual([
      ["skipped", "moved to a separate session by the owner", false, null, null],
      ["abandoned", "superseded", false, null, null],
      ["open", null, true, "awaiting_merge", "feature/03-live"],
      ["open", null, false, null, null],
    ]);
    expect(r.items[2]?.prs).toEqual([{ url: PR(31), number: 31, kind: "item" }]);
  });

  it("reads the run's earliest and latest Progress times, not its first and last lines", () => {
    const text = PAUSED.replace("- 2026-11-30T08:00:00Z run created", "- 2026-11-30T10:00:00Z run created\n- 2026-11-30T07:00:00Z start checks: ok\n- 2026-11-30T08:00:00Z run created");
    expect(run(parseRunHistory("r1", text, null))).toMatchObject({ first_at: "2026-11-30T07:00:00Z", last_at: "2026-11-30T10:00:00Z" });
  });

  it("never credits a PR to an item whose path is only the start of a longer path, and keeps only plain GitHub pull URLs", () => {
    const text = PAUSED.replace(
      "- 2026-11-30T09:15:00Z parked awaiting_merge",
      [
        `- 2026-11-30T09:10:00Z closeout ${PR(40)}: stamped — .supervisor/requirements/work/04-next.md.bak`,
        "- 2026-11-30T09:11:00Z closeout https://evil.example/acme/widgets/pull/41: .supervisor/requirements/work/04-next.md",
        "- 2026-11-30T09:15:00Z parked awaiting_merge",
      ].join("\n"),
    );
    const r = run(parseRunHistory("automate-2026-11-30-080000", text, null));
    expect(r.items[3]?.prs).toEqual([]);
  });

  it("is a malformed problem when the title is there but `## Queue` or `## Status:` is not, and nothing at all without the title", () => {
    expect(parseRunHistory("r1", PAUSED.replace(/## Queue[\s\S]*?## Current/, "## Current"), null)).toMatchObject({ kind: "problem", error: "run_file_malformed" });
    expect(parseRunHistory("r1", PAUSED.replace("## Status: paused\n", ""), null)).toMatchObject({ kind: "problem", error: "run_file_malformed" });
    expect(parseRunHistory("r1", "# Supervisor Result\n## Status: done\n## Queue\n", null)).toBeUndefined();
  });
});

describe("readRunHistory", () => {
  it("lists run files only (never a sidecar), newest first, with each item's job brief as its done stamp records it", () => {
    write(".supervisor/automate/automate-2026-11-30-080000.md", PAUSED);
    write(".supervisor/automate/automate-2026-12-01-100000.md", PARALLEL_DONE);
    write(".supervisor/automate/automate-2026-12-01-100000.supervisor-result.md", "## Supervisor Result\n");
    write(".supervisor/automate/automate-2026-12-01-100000.review-heal-result.md", "REVIEW_HEAL_RESULT\n");
    write(L1, "# a\n## Status: pending\n\n<!-- loomwright:requirement-closeout -->\n## Status: done\n- **Brief:** .supervisor/jobs/done/2026-12-01-a-first.md\n");
    write(L2, "# b\n## Status: done\n- **Brief:** unknown\n");
    write(L3, "# c\n## Status: done\n- **Brief:** ../../etc/passwd.md\n");
    const read = readRunHistory(tmp);
    expect(read.ok).toBe(true);
    if (!read.ok) return;
    expect(read.page.total).toBe(2);
    expect(read.page.runs.map((r) => r.run_id)).toEqual(["automate-2026-12-01-100000", "automate-2026-11-30-080000"]);
    const items = run(read.page.runs[0]).items;
    // Only a `.supervisor/jobs/…md` path inside the checkout is a brief; `unknown` and a path out of it are not.
    expect(items.map((i) => i.brief)).toEqual([".supervisor/jobs/done/2026-12-01-a-first.md", null, null]);
    // An item with no requirement file on disk has no brief either: never a guess from `.supervisor/jobs/`.
    expect(run(read.page.runs[1]).items.map((i) => i.brief)).toEqual([null, null, null, null]);
  });

  it("never reads an item path outside the checkout for its brief", () => {
    write(".supervisor/automate/automate-2026-11-30-080000.md", PAUSED.replace(".supervisor/requirements/work/04-next.md", "../outside.md").replace(".supervisor/requirements/work/04-next.md", "../outside.md"));
    writeFileSync(join(tmp, "..", "outside.md"), "- **Brief:** .supervisor/jobs/done/stolen.md\n");
    try {
      const read = readRunHistory(tmp);
      expect(read.ok && run(read.page.runs[0]).items.map((i) => i.brief)).toEqual([null, null, null, null]);
    } finally {
      rmSync(join(tmp, "..", "outside.md"), { force: true });
    }
  });

  it("shows an oversized or malformed run file as one problem row, and every other run still shows", () => {
    write(".supervisor/automate/automate-2026-11-30-080000.md", PAUSED);
    write(".supervisor/automate/automate-2026-12-01-100000.md", PARALLEL_DONE);
    write(".supervisor/automate/automate-2026-12-02-000000.md", `# Automate Run: huge\n## Status: done\n## Queue\n${"x".repeat(MAX_RUN_FILE_BYTES)}\n`);
    write(".supervisor/automate/automate-2026-12-03-000000.md", "# Automate Run: no queue\n## Status: done\n");
    const read = readRunHistory(tmp);
    expect(read.ok).toBe(true);
    if (!read.ok) return;
    expect(read.page.runs.map((r) => [r.run_id, r.kind === "problem" ? r.error : r.status])).toEqual([
      ["automate-2026-12-03-000000", "run_file_malformed"],
      ["automate-2026-12-02-000000", "run_file_too_large"],
      ["automate-2026-12-01-100000", "done"],
      ["automate-2026-11-30-080000", "paused"],
    ]);
  });

  it("pages by offset and limit over the whole run count, reading only the page's files in full", () => {
    for (let d = 1; d <= 5; d++) write(`.supervisor/automate/automate-2026-11-0${d}-000000.md`, PAUSED);
    // An oversized file off the page is never read in full, so it is no problem on this page.
    write(".supervisor/automate/automate-2026-10-01-000000.md", `# Automate Run: huge\n${"x".repeat(MAX_RUN_FILE_BYTES)}`);
    const read = readRunHistory(tmp, 1, 2);
    expect(read.ok).toBe(true);
    if (!read.ok) return;
    expect(read.page).toMatchObject({ total: 6, offset: 1, limit: 2 });
    expect(read.page.runs.map((r) => [r.run_id, r.kind])).toEqual([
      ["automate-2026-11-04-000000", "run"],
      ["automate-2026-11-03-000000", "run"],
    ]);
  });

  it("orders runs newest first by the date and time in the id, across Loomwright's and Studio's id formats", () => {
    // Seen live in studio-sandbox (2026-12-04): name order put the oldest `automate-…` run first and the newest,
    // paused `2026-12-03-230008-…` run last.
    expect([timeKey("automate-2026-12-03-162227"), timeKey("20261203-163153"), timeKey("2026-12-03-230008-studio-tickets"), timeKey("automate-2026-11-17-001"), timeKey("automate-2026-10-14-212726-L1"), timeKey("no-date")]).toEqual([
      "20261203162227",
      "20261203163153",
      "20261203230008",
      "20261117000000",
      "20261014212726",
      "",
    ]);
    for (const id of ["automate-2026-11-17-001", "20261124-133823", "20261203-163153", "2026-12-03-230008-studio-tickets", "automate-2026-12-03-162227", "no-date-run"]) {
      write(`.supervisor/automate/${id}.md`, PAUSED);
    }
    const read = readRunHistory(tmp);
    expect(read.ok && read.page.runs.map((r) => r.run_id)).toEqual(["2026-12-03-230008-studio-tickets", "20261203-163153", "automate-2026-12-03-162227", "20261124-133823", "automate-2026-11-17-001", "no-date-run"]);
  });

  it("is no runs when the folder does not exist", () => {
    expect(readRunHistory(tmp)).toEqual({ ok: true, page: { total: 0, offset: 0, limit: 50, runs: [] }, meta: null });
  });
});

describe("GET /loomwright/workspaces/:id/automate-runs", () => {
  const handler = loomwrightPart.routes.find((r) => r.method === "GET" && r.path === "/loomwright/workspaces/:id/automate-runs")?.handler;
  let store: Store;
  let unregister: () => void;
  let id: number;
  let ws: string;

  beforeEach(() => {
    store = new Store({ dataDir: join(tmp, "data") });
    ws = join(tmp, "ws");
    mkdirSync(ws);
    execFileSync("git", ["init", "-q", ws]);
    execFileSync("git", ["-C", ws, "remote", "add", "origin", "https://github.com/acme/widgets.git"]);
    id = store.prepare("INSERT INTO saved_workspaces (path, repo, added_at, last_used_at) VALUES (?, 'acme/widgets', 't', 't') RETURNING id").pluck().get(ws) as number;
    const contract = { plugin_name: "loomwright", plugin_version: "18.3.0", contract_schema_version: 1, agents: [], commands: [], skills: [], result_schemas: [], hooks: [], host_switch: { env: "LOOMWRIGHT_HOST_MODE", state_dir_env: "LOOMWRIGHT_HOST_STATE_DIR", effect: "e" } };
    unregister = registerLoomwrightCockpit(store, {
      now: () => new Date("2026-12-04T10:00:00.000Z"),
      sessions: { resumeSession: () => Promise.reject(new Error("never")), startSession: async () => Promise.reject(new Error("no session in this test")), getSession: () => undefined },
      wrightSettings: () => undefined,
      baseEnv: {},
      resolveInstall: () => ({ installPath: join(tmp, "install"), contract: contract as never }),
      reportRunner: async () => "{}",
      setupRunner: async () => "",
      gh: async () => "{}",
      readRunState: () => ({ ok: true, runs: [], lock: { held: false, pid: null } }),
      killSwitchEngaged: () => false,
    });
  });
  afterEach(() => {
    unregister();
    store.close();
  });

  const call = (query: Record<string, string>, wsId: number = id) =>
    (handler as NonNullable<typeof handler>)({ params: { id: String(wsId) }, query, body: undefined, store, now: () => new Date("2026-12-04T10:00:00.000Z") });

  it("answers one page of the workspace's runs, in progress first, then newest first, with the run count", async () => {
    write("ws/.supervisor/automate/automate-2026-11-30-080000.md", PAUSED);
    write("ws/.supervisor/automate/automate-2026-12-01-100000.md", PARALLEL_DONE);
    const answer = await call({ limit: "1" });
    expect(answer.status).toBe(200);
    // 2026-12-11: the older paused run is in progress, so it leads the page.
    expect(answer.body).toMatchObject({ workspace_id: id, total: 2, offset: 0, limit: 1, runs: [{ kind: "run", run_id: "automate-2026-11-30-080000", status: "paused", lane_runs: [] }] });
    const older = await call({ offset: "1", limit: "1" });
    expect(older.body).toMatchObject({ total: 2, offset: 1, runs: [{ run_id: "automate-2026-12-01-100000", parallel: 2 }] });
  });

  it("lc-8: searches every run before the page is cut, by id, title, item path, reason and PR number, all terms", async () => {
    write("ws/.supervisor/automate/automate-2026-11-30-080000.md", PAUSED);
    write("ws/.supervisor/automate/automate-2026-12-01-100000.md", PARALLEL_DONE);
    const ids = async (q: string, limit = "50") => {
      const answer = await call({ q, limit });
      const body = answer.body as { total: number; runs: { run_id: string }[] };
      return [body.total, body.runs.map((r) => r.run_id)];
    };
    expect(await ids("b-second")).toEqual([1, ["automate-2026-12-01-100000"]]);
    expect(await ids("#31")).toEqual([1, ["automate-2026-11-30-080000"]]);
    expect(await ids("SEPARATE session")).toEqual([1, ["automate-2026-11-30-080000"]]);
    expect(await ids("automate-2026")).toEqual([2, ["automate-2026-11-30-080000", "automate-2026-12-01-100000"]]);
    expect(await ids("paused set")).toEqual([0, []]);
    // A page of one still counts every match, so the second match is a page away, not lost.
    expect(await ids("automate-2026", "1")).toEqual([2, ["automate-2026-11-30-080000"]]);
    expect(await ids("   ")).toEqual([2, ["automate-2026-11-30-080000", "automate-2026-12-01-100000"]]);
    expect(await call({ q: "x".repeat(201) })).toMatchObject({ status: 400, body: { error: "invalid_input" } });
  });

  it("lc-9: GET …/automate-runs/:run_id answers one run's details, 404 for no such run, 400 for no run id", async () => {
    write("ws/.supervisor/automate/automate-2026-12-01-100000.md", PARALLEL_DONE);
    const detail = loomwrightPart.routes.find((r) => r.path === "/loomwright/workspaces/:id/automate-runs/:run_id")?.handler;
    const ask = (runId: string) => (detail as NonNullable<typeof detail>)({ params: { id: String(id), run_id: runId }, query: {}, body: undefined, store, now: () => new Date("2026-12-04T10:00:00.000Z") });
    const found = await ask("automate-2026-12-01-100000");
    expect(found.status).toBe(200);
    expect(found.body).toMatchObject({ workspace_id: id, run: { run_id: "automate-2026-12-01-100000", parallel: 2 }, meta: null, progress_cut: 0 });
    expect((found.body as { progress: { at: string | null; text: string }[] }).progress[1]).toEqual({ at: "2026-12-01T11:00:00Z", text: expect.stringContaining("wave built: wave/run-w1") });
    expect(await ask("automate-2000-01-01-000000")).toMatchObject({ status: 404, body: { error: "not_found" } });
    expect(await ask("../x")).toMatchObject({ status: 400, body: { error: "invalid_input" } });
  });

  it("refuses a bad page, an unknown workspace and a folder that reads missing, writing nothing", async () => {
    for (const query of [{ limit: "0" }, { offset: "0", limit: "0" }, { limit: String(RUN_HISTORY_MAX_LIMIT + 1) }, { offset: "-1" }, { offset: "1e3" }, { limit: "abc" }] as Record<string, string>[]) {
      expect(await call(query), JSON.stringify(query)).toMatchObject({ status: 400, body: { error: "invalid_input" } });
    }
    expect(await call({}, id + 1)).toMatchObject({ status: 404, body: { error: "not_found" } });
    rmSync(join(ws, ".git"), { recursive: true });
    expect(await call({})).toMatchObject({ status: 409, body: { error: "workspace_unavailable" } });
  });
});
