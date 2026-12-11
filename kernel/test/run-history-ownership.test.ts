// 2026-12-11 (owner, live on run automate-2026-12-09-005520, `--parallel 3`, 42 items from many plans): a plan's runs say
// which one this plan started (`own`), lane run files (`<run>-L<n>`) are never a plan's run, and the Automate runs page
// nests lanes under their parent with runs in progress first (`src/automate/run-history.ts`).
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { laneOf, pageRows, readAutomateHistory } from "../src/automate/run-history.js";
import type { RunPageRun } from "../src/automate/run-history.js";

const REQ = ".supervisor/requirements";
const ALL = `${REQ}/_BACKLOG-2026-12-05-153000-all-open-items.md`;
const HOST = `${REQ}/_BACKLOG-2026-12-03-190500-host-contract.md`;
const PLAIN = `${REQ}/_BACKLOG-2026-11-13-220000-plain-language.md`;
const H1 = `${REQ}/2026-12-03-190508-one-machine-readable-setup-status.md`;
const H2 = `${REQ}/2026-12-03-190509-command-detail-in-commands.md`;
const H3 = `${REQ}/2026-12-03-190510-host-surfaces-registry.md`;
const P1 = `${REQ}/2026-11-13-220040-plain-language-rule.md`;
const P2 = `${REQ}/2026-11-13-220041-start-of-session-messages.md`;
const D1 = `${REQ}/2026-12-05-093301-ready-means-every-check-is-green.md`;
const PR = (n: number): string => `https://github.com/acme/widgets/pull/${n}`;
const RUN = "automate-2026-12-09-005520";

const plan = (title: string, items: readonly string[]): string => [`# ${title}`, "## Status: pending", "## Checklist", ...items.map((i) => `- [ ] ${i}`)].join("\n");

const parent = [
  `# Automate Run: ${RUN} — all open backlog items (parallel 3)`,
  "## Status: running",
  "## Source",
  `- backlog ${ALL}`,
  "## Run Config",
  "- parallel: 3",
  "## Queue",
  `- [x] ${D1}`,
  `- [ ] ${H1}`,
  `- [x] ${H2}`,
  `- [ ] ${H3}`,
  `- [ ] ${P1}`,
  `- [ ] ${P2}`,
  "## Current",
  `- item: null | status: running | pr: null | branch: null`,
  `- wave: 2 | items: ${H1}`,
  "## Progress",
  `- 2026-12-09T00:55:20Z run created from backlog ${ALL} (--parallel 3)`,
  `- 2026-12-10T09:00:00Z wave built: wave/${RUN}-w1 — PR ${PR(1148)} (lanes: L1 PR #1140, L2 PR #1141, L3 PR #1142)`,
  `- 2026-12-10T10:00:00Z auto-resume: wave_closed — ${PR(1148)} merged — 3 lanes`,
  `- fleet closeout: L1 ${D1} done`,
  `- fleet closeout: L2 ${H2} done`,
  `- fleet closeout: L3 ${P1} done`,
].join("\n");

const lane = (n: number, item: string, status: "done" | "paused", pr: number): string =>
  [
    `# Automate Run: ${RUN}-L${n} — ${item}`,
    `## Status: ${status}`,
    "## Source",
    "- backlog .supervisor/lane-backlog.md",
    "## Queue",
    `- [${status === "done" ? "x" : " "}] ${item}`,
    "## Current",
    status === "done" ? "- item: null | status: done | pr: null | branch: null" : `- item: ${item} | status: awaiting_merge | pr: ${PR(pr)} | branch: feature/l${n}`,
    `- pause_reason: ${status === "done" ? "null" : "awaiting_merge"}`,
    "## Progress",
    `- 2026-12-10T0${n}:00:00Z lane L${n} created for ${item}`,
  ].join("\n");

/** An older, done run the host plan started itself. */
const hostDone = [
  "# Automate Run: host contract",
  "## Status: done",
  "## Source",
  `- backlog ${HOST}`,
  "## Queue",
  `- [x] ${H2}`,
  "## Progress",
  "- 2026-12-04T10:00:00Z run created",
].join("\n");

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "run-ownership-"));
  mkdirSync(join(dir, ".supervisor", "automate"), { recursive: true });
  mkdirSync(join(dir, REQ), { recursive: true });
  writeFileSync(join(dir, ALL), plan("All open items, one parallel run", [D1, H1, H2, H3, P1, P2]));
  writeFileSync(join(dir, HOST), plan("Host contract", [H1, H2, H3]));
  writeFileSync(join(dir, PLAIN), plan("Plain language to the owner", [P1, P2]));
  const run = (id: string, text: string): void => writeFileSync(join(dir, ".supervisor", "automate", `${id}.md`), text);
  run(RUN, parent);
  run(`${RUN}-L1`, lane(1, D1, "done", 1140));
  run(`${RUN}-L2`, lane(2, H2, "done", 1141));
  run(`${RUN}-L3`, lane(3, P1, "done", 1142));
  run(`${RUN}-L4`, lane(4, H3, "paused", 1151));
  run(`${RUN}-L5`, lane(5, H1, "paused", 1152));
  run("automate-2026-12-04-100000", hostDone);
});

afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe("laneOf", () => {
  it("reads a lane run file's parent and lane from its name only", () => {
    expect(laneOf(`${RUN}-L5`)).toEqual({ parent_run_id: RUN, lane: "L5" });
    expect(laneOf(`${RUN}-L12`)).toEqual({ parent_run_id: RUN, lane: "L12" });
    expect(laneOf(RUN)).toBeNull();
    expect(laneOf(`${RUN}-L0`)).toBeNull();
    expect(laneOf(`${RUN}-l5`)).toBeNull();
  });
});

describe("plan runs: own, shared, never a lane", () => {
  it("marks the run the plan started as its own and lists no lane run file", () => {
    const read = readAutomateHistory(dir);
    if (!read.ok) throw new Error(read.reason);
    const all = read.plans.find((p) => p.path === ALL);
    expect(all?.runs).toEqual([
      { run_id: RUN, status: "running", origin: "checkout", parallel: 3, waves: expect.anything(), own: true, shared_items: 6 },
      { run_id: "automate-2026-12-04-100000", status: "done", origin: "checkout", parallel: null, waves: null, own: false, shared_items: 1 },
    ]);
  });

  it("lists a run that only shares items as not its own, with how many it shares", () => {
    const read = readAutomateHistory(dir);
    if (!read.ok) throw new Error(read.reason);
    const host = read.plans.find((p) => p.path === HOST);
    expect(host?.runs.map((r) => [r.run_id, r.own, r.shared_items])).toEqual([
      [RUN, false, 3],
      ["automate-2026-12-04-100000", true, 1],
    ]);
    const plain = read.plans.find((p) => p.path === PLAIN);
    expect(plain?.runs.map((r) => [r.run_id, r.own, r.shared_items])).toEqual([[RUN, false, 2]]);
    for (const p of read.plans) expect(p.runs.some((r) => r.run_id.includes("-L"))).toBe(false);
  });
});

describe("the Automate runs page", () => {
  it("nests each lane under its parent and puts runs in progress first", () => {
    const read = readAutomateHistory(dir);
    if (!read.ok) throw new Error(read.reason);
    expect(read.page.total).toBe(2);
    expect(read.page.runs.map((r) => r.run_id)).toEqual([RUN, "automate-2026-12-04-100000"]);
    const top = read.page.runs[0] as RunPageRun;
    expect(top.lane_runs.map((l) => [l.lane, l.status, l.pause_reason, l.item, l.current_status, l.prs.map((p) => p.number)])).toEqual([
      ["L1", "done", null, D1, null, []],
      ["L2", "done", null, H2, null, []],
      ["L3", "done", null, P1, null, []],
      ["L4", "paused", "awaiting_merge", H3, "awaiting_merge", [1151]],
      ["L5", "paused", "awaiting_merge", H1, "awaiting_merge", [1152]],
    ]);
  });

  it("puts an older paused run above a newer done one", () => {
    const rows = pageRows([
      { kind: "run", origin: "checkout", run_id: "automate-2026-12-10-000000", status: "done", lane: null } as never,
      { kind: "run", origin: "checkout", run_id: "automate-2026-12-01-000000", status: "paused", lane: null } as never,
      { kind: "run", origin: "meta", run_id: "automate-2026-11-01-000000", status: "running", lane: null } as never,
    ]);
    expect(rows.map((r) => r.run_id)).toEqual(["automate-2026-12-01-000000", "automate-2026-12-10-000000", "automate-2026-11-01-000000"]);
  });

  it("keeps an orphan lane file (its parent's file gone) as a row of its own", () => {
    rmSync(join(dir, ".supervisor", "automate", `${RUN}.md`));
    const read = readAutomateHistory(dir);
    if (!read.ok) throw new Error(read.reason);
    expect(read.page.runs.map((r) => r.run_id)).toEqual([`${RUN}-L5`, `${RUN}-L4`, `${RUN}-L3`, `${RUN}-L2`, `${RUN}-L1`, "automate-2026-12-04-100000"]);
  });

  it("finds a parent by a lane's item when searching", () => {
    const read = readAutomateHistory(dir, 0, 50, undefined, "feature/l5");
    if (!read.ok) throw new Error(read.reason);
    expect(read.page.runs.map((r) => r.run_id)).toEqual([RUN]);
  });
});
