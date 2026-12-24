// D184: a lane Loomwright put off and tried again is told apart from one that was dropped, on the live run
// automate-2026-12-17-202218's own lane table and Progress lines (fixtures/lane-tries/, read-only copy of 2026-12-24,
// cut to the item lanes L15 to L27; the home path and process columns are the only edits).
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { workspaceLanes } from "../src/loomwright/lane-view.js";
import { lanePage } from "../src/loomwright/lane-page.js";
import { countsWithTries, laneTriesOf } from "../src/loomwright/lane-tries.js";
import type { LaneEnd } from "../src/loomwright/lane-end.js";
import { parseLaneTable } from "../src/loomwright/lanes.js";
import type { PsRead, ScriptRun } from "../src/loomwright/lanes.js";
import { parkedLanesOf, readRunState } from "../src/automate/run-state.js";
import { resolvedPath } from "../src/protected-paths.js";
import { toolEnv } from "./fixtures/loomwright-run-files/harness.js";
import type { ToolEnv } from "./fixtures/loomwright-run-files/harness.js";

const RUN = "automate-2026-12-17-202218";
const FIX = join(import.meta.dirname, "fixtures", "lane-tries");
const RUN_FILE = readFileSync(join(FIX, `${RUN}.md`), "utf8");
const TABLE = readFileSync(join(FIX, `${RUN}.lanes`), "utf8");
const ROWS = parseLaneTable(TABLE);
const ROUTING = ".supervisor/requirements/2026-12-06-090001-review-loop-honours-the-repos-routing.md";
const CONFIG = ".supervisor/requirements/archive-approved/08a-config-check-core-cli-floor-hooks-loaded.md";

/** The live rows without `lanes`: the run as it stood before they started. */
const before = (...lanes: string[]) => ROWS.filter((r) => !lanes.includes(r.lane));
const brief = (m: ReturnType<typeof laneTriesOf>) => [...m].map(([l, t]) => [l, t.item, t.retried_as]);

describe("laneTriesOf on the live run", () => {
  it("L16 was retried as L17 (done), L18 to L21 as L26, L25 as L27; no other lane is a try", () => {
    expect(brief(laneTriesOf(ROWS, RUN_FILE))).toEqual([
      ["L16", "retried", "L17"],
      ["L18", "retried", "L26"],
      ["L19", "retried", "L26"],
      ["L20", "retried", "L26"],
      ["L21", "retried", "L26"],
      ["L25", "retried", "L27"],
    ]);
  });

  it("says why in plain words", () => {
    const t = laneTriesOf(ROWS, RUN_FILE);
    expect(t.get("L16")?.reason).toBe("Its plan stopped without a PR.");
    expect(t.get("L18")?.reason).toBe("It changes the same files as L15 and L19: docs/evidence/review-loop-honours-routing.md and 5 more.");
    expect(t.get("L20")?.reason).toBe("It changes the same file as L15: loomwright/scripts/test-dispatch-pr-review.sh.");
  });

  it("a deferred lane with no newer lane waits to be tried again; the older tries point at it", () => {
    const t = laneTriesOf(before("L26", "L27"), RUN_FILE);
    expect(brief(t).slice(1)).toEqual([
      ["L18", "retried", "L21"],
      ["L19", "retried", "L21"],
      ["L20", "retried", "L21"],
      ["L21", "waiting", null],
      ["L25", "waiting", null],
    ]);
  });

  it("a chain: L27 put off too and replaced by L30, so L25 and L27 both point at L30", () => {
    const rows = [...ROWS.map((r) => (r.lane === "L27" ? { ...r, state: "abandoned" } : r)), { lane: "L30", item: CONFIG, state: "launched" }];
    const text = `${RUN_FILE.trimEnd()}\n- lane abandoned: L27 (${RUN}-L27) — deferred to the next wave by the owner after its no-PR stop; salvage kept at x\n- 2026-12-24T05:00:00Z scope re-gate: L27 defer to next wave — ${CONFIG} left unchecked for the next plan-waves\n`;
    const t = laneTriesOf(rows, text);
    expect([t.get("L25")?.retried_as, t.get("L27")?.retried_as]).toEqual(["L30", "L30"]);
    // Put off with nothing after it yet: L25 folds under L27, and L27 itself waits.
    expect(brief(laneTriesOf(rows.slice(0, -1), text)).slice(-2)).toEqual([["L25", "retried", "L27"], ["L27", "waiting", null]]);
  });

  it("never calls a real drop deferred: a drop writes the same abandoned line", () => {
    const dropped = RUN_FILE.replace(/scope re-gate: L25 defer to next wave — (\S+) .*$/m, "scope re-gate: L25 drop — $1 checked off, stopped by the owner after its no-PR stop");
    expect(dropped).not.toBe(RUN_FILE);
    expect(laneTriesOf(ROWS, dropped).has("L25")).toBe(false);
    // Nor one removed with --abandon.
    const removed = RUN_FILE.replace(/lane abandoned: L25 .*$/m, `lane abandoned: L25 (${RUN}-L25) — state gone; salvage kept at x`);
    expect(laneTriesOf(ROWS, removed).has("L25")).toBe(false);
  });

  it("an unreadable reason keeps today's word: no file, no defer line, another item, or a gate Studio does not know", () => {
    expect(laneTriesOf(ROWS, undefined).size).toBe(0);
    const without = (from: RegExp, to: string) => laneTriesOf(ROWS, RUN_FILE.replace(from, to)).has("L25");
    expect(without(/^.*L25 defer to next wave.*\n/m, "")).toBe(false);
    expect(without(/L25 defer to next wave — \S+/, "L25 defer to next wave — .supervisor/requirements/other.md")).toBe(false);
    expect(without(/(L25\) — deferred to the next wave by )the owner after its no-PR stop/, "$1the scope re-gate (LP-NEW)")).toBe(false);
    expect(without(/(L25\) — deferred to the next wave by )[^;]*/, "$1something else")).toBe(false);
  });

  it("matches an item by its whole path, never by its file name", () => {
    const rows = [...before("L27"), { lane: "L30", item: CONFIG.replace("archive-approved/", "other/"), state: "launched" }];
    expect(laneTriesOf(rows, RUN_FILE).get("L25")).toMatchObject({ item: "waiting", retried_as: null });
  });

  it("an item checked off with no later lane is done or dropped, and a finished run waits for nothing", () => {
    const rows = before("L26", "L27");
    const row = (to: string) => laneTriesOf(rows, RUN_FILE.replace(`- [ ] ${CONFIG}`, to)).get("L25")?.item;
    expect(row(`- [x] ${CONFIG}`)).toBe("done");
    expect(row(`- [x] ${CONFIG}  # skipped: not now`)).toBe("dropped");
    expect(row(`- [x] ${CONFIG}  # abandoned: retired by the owner in Loomwright Studio`)).toBe("dropped");
    expect(laneTriesOf(rows, RUN_FILE.replace("## Status: running", "## Status: done")).get("L25")?.item).toBe("ended");
    expect(laneTriesOf(rows, RUN_FILE, undefined, true).get("L25")?.item).toBe("ended");
  });

  it("Loomwright's end wins where it is read: another outcome is never relabelled, and a defer needs no Progress line", () => {
    const end = (over: Partial<LaneEnd>): LaneEnd => ({ outcome: "deferred", reason_code: "no_pr_stop", reason: "Deferred", blocker: null, item_fate: { state: "requeued", lane: null, pr: null }, clears_when: null, ...over });
    expect(laneTriesOf(ROWS, RUN_FILE, new Map([["L25", end({ outcome: "stopped", reason_code: "pr_closed" })]])).has("L25")).toBe(false);
    expect(laneTriesOf(ROWS, undefined, new Map([["L25", end({})]])).get("L25")).toEqual({ item: "retried", retried_as: "L27", reason: "Its plan stopped without a PR." });
    expect(laneTriesOf(before("L27"), undefined, new Map([["L25", end({ reason_code: "NEW", reason: "Deferred by a new gate" })]])).get("L25")).toEqual({ item: "waiting", retried_as: null, reason: "Deferred by a new gate" });
  });

  it("counts the tries apart and leaves abandoned the whole count", () => {
    const counts = { total: 10, running: 2, waiting: 0, done: 2, closing: 0, abandoned: 6, stopped: 0 };
    expect(countsWithTries(counts, laneTriesOf(ROWS, RUN_FILE))).toEqual({ ...counts, retried: 6, deferred: 0 });
    expect(countsWithTries(counts, new Map())).toBe(counts);
  });
});

describe("the reads that show lanes", () => {
  let env: ToolEnv;
  const COORD = 339;
  const co = () => resolvedPath(env.checkout);
  const ps: PsRead = () => undefined;
  const NOW = Date.parse("2026-12-24T03:00:00Z");
  /** A read that failed: what the owner's page falls back from. */
  const failing: ScriptRun = async () => ({ code: null, stdout: "", stderr: "" });
  const deps = { run: failing, ps, installOf: () => "/lw-install", nowMs: () => NOW };

  beforeEach(() => {
    env = toolEnv("studio-d184-lane-tries-");
    const dir = join(co(), ".supervisor", "automate");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, `${RUN}.md`), RUN_FILE);
    writeFileSync(join(dir, `${RUN}.lanes`), TABLE);
    env.store.prepare("INSERT INTO sessions (id, agent, status, cwd) VALUES (?, 'lw-manager', 'completed', ?)").run(COORD, env.checkout);
    env.store
      .prepare("INSERT INTO lane_runs (checkout, parent_run_id, coordinator_session, agent, owner_command, linked_at) VALUES (?, ?, ?, 'lw-manager', '/loomwright:automate --backlog b --parallel 5', ?)")
      .run(co(), RUN, COORD, "2026-12-17T14:57:00.000Z");
  });
  afterEach(() => env.close());

  it("the Lanes page says it even when Loomwright's lane state can't be read, and once the run is settled", async () => {
    const view = await lanePage(env.store, env.checkout, RUN, deps);
    expect(view?.read_error).not.toBeNull();
    expect(view?.lanes.find((l) => l.lane === "L20")).toMatchObject({ kernel_state: "abandoned", end: null, put_off: { item: "retried", retried_as: "L26" }, next: { who: "loomwright", words: "L26: it is the newer try of this item" } });
    expect(view?.lanes.find((l) => l.lane === "L26")?.put_off).toBeNull();
    expect(view?.counts).toMatchObject({ total: 10, abandoned: 6, retried: 6, deferred: 0 });
    env.store.prepare("UPDATE lane_runs SET settled_at = '2026-12-25T00:00:00Z'").run();
    expect((await lanePage(env.store, env.checkout, RUN, deps))?.lanes.find((l) => l.lane === "L25")?.put_off).toMatchObject({ item: "retried", retried_as: "L27" });
  });

  it("the Tasks card's read says it on each lane and in its counts; what the run logic reads stays abandoned", () => {
    const read = readRunState(co(), { ps, nowMs: NOW });
    const parent = read.ok ? read.runs.find((r) => r.run_id === RUN) : undefined;
    expect(parent?.lane_counts).toMatchObject({ abandoned: 6, retried: 6, deferred: 0 });
    expect(parent?.lane_runs?.find((l) => l.lane === "L16")).toMatchObject({ state: "abandoned", put_off: { retried_as: "L17" } });
    expect(parent?.lane_runs?.find((l) => l.lane === "L26")).not.toHaveProperty("put_off");
    expect(parkedLanesOf(parent ?? {}).map((l) => l.lane)).toEqual(["L26", "L27"]);
  });

  it("the Queue tab's lanes say it too", async () => {
    const lanes = ROWS.map((r) => ({ lane: r.lane, path: r.path, item: r.item, run_id: r.run_id, state: r.state, questions: [] }));
    const run: ScriptRun = async (_s, args) => ({ code: 0, stdout: `${JSON.stringify(args.includes("--inbox") ? { questions: [] } : { lanes })}\n`, stderr: "" });
    const [view] = await workspaceLanes(env.store, env.checkout, { ...deps, run });
    expect(view?.lanes.find((l) => l.lane === "L21")).toMatchObject({ item: ROUTING, state: "abandoned", put_off: { item: "retried", retried_as: "L26" } });
    expect(view?.lanes.find((l) => l.lane === "L15")).not.toHaveProperty("put_off");
  });
});
