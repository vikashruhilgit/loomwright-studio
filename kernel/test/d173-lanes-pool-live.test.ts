// D173: the Lanes page's pool is led by the live lane states, never by Loomwright's last fill record alone. Live case
// (run automate-2026-12-17-202218, workspace 3, 2026-12-22 09:10 local): the record, written at 02:13:05Z, read
// "running 1 of 5" and held L11 and L12 for load, though lane-status read both running since 02:15Z and 02:16Z. The
// record below is that file's own slots (item paths shortened); lane-status is a fake. Never a real Loomwright.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { lanePage, laneFillOf } from "../src/loomwright/lane-page.js";
import type { LaneFill } from "../src/loomwright/lane-page.js";
import { lanePoolOf, runConfigParallel } from "../src/loomwright/lane-pool.js";
import type { PoolLane } from "../src/loomwright/lane-pool.js";
import type { PsRead, ScriptRun } from "../src/loomwright/lanes.js";
import { resolvedPath } from "../src/protected-paths.js";
import { toolEnv } from "./fixtures/loomwright-run-files/harness.js";
import type { ToolEnv } from "./fixtures/loomwright-run-files/harness.js";

const RUN = "automate-2026-12-17-202218";
const COORD = 963;
const R = ".supervisor/requirements/";
const CLAIM = `${R}claim.md`; // L11's item
const PROVIDER = `${R}provider.md`; // L12's item
const BUDGET = `${R}budget.md`; // depends on CLAIM
const DRAIN = `${R}01-drain.md`; // shares files with CLAIM

/** `<run_id>.fill.json` as Loomwright wrote it at 02:13:05Z (the live file's slots, item paths shortened). */
const LIVE_FILL = {
  schema_version: 1,
  parent_run_id: RUN,
  at: "2026-12-22T02:13:05Z",
  running: 1,
  max: 5,
  line: "fill: running 1 of 5 lanes — …",
  slots: [
    { slot: 1, kind: "hold", text: `L11 (${CLAIM}) is held: load overloaded`, fixable: false, fix: "it starts itself once the load drops or the hold is released", item: CLAIM, lane: "L11", card: null },
    { slot: 2, kind: "hold", text: `L12 (${PROVIDER}) is held: load overloaded`, fixable: false, fix: "it starts itself once the load drops or the hold is released", item: PROVIDER, lane: "L12", card: null },
    { slot: 3, kind: "waiting_on_item", text: `${BUDGET}: waiting on ${CLAIM} (L11)`, fixable: false, fix: `it starts once ${CLAIM} merges`, item: BUDGET, lane: "L11", card: null },
    { slot: 4, kind: "same_files", text: `${DRAIN}: same files as L11 (${CLAIM}): loomwright/docs/ARCHITECTURE_CONTRACTS.md and 5 more (both items declare it)`, fixable: false, fix: "it frees once L11 merges", item: DRAIN, lane: "L11", card: null },
  ],
  fills: 5,
  counts: { same_files: 5, waiting_on_item: 4, lane_parked: 1, owner_card: 1, hold: 2 },
};

/** The parent run file: done items checked, the rest open, `- parallel: 5`. */
const RUN_FILE = [
  `# Automate Run: ${RUN}`,
  "",
  "## Run Config",
  "- parallel: 5",
  "- wave_mode: off",
  "",
  "## Queue",
  `- [x] ${R}done-1.md`,
  `- [ ] ${CLAIM}`,
  `- [ ] ${BUDGET}`,
  `- [ ] ${DRAIN}`,
  `- [ ] ${PROVIDER}`,
  `- [ ] ${R}10-other.md`,
  `- [ ] ${R}12-later.md`,
  `- [ ] ${R}13-later.md`,
  "",
  "## Progress",
  "- 2026-12-22T02:13:05Z fill: running 1 of 5 lanes — …",
  "",
].join("\n");

const lw = (lane: string, item: string, state: string): Record<string, unknown> => ({ lane, path: `/x/${lane}`, item, run_id: `${RUN}-${lane}`, state, reason: "", pr: null, timeline: null, questions: [] });

/** lane-status at 09:10: L10, L11 and L12 run; L9 merged and waits for close-out. */
const STATUS = {
  schema_version: 1,
  parent_run_id: RUN,
  generated_at: "2026-12-22T09:10:00Z",
  run_started_at: "2026-12-17T20:22:18Z",
  wave_mode: "off",
  waves: [],
  next_wave: null,
  fill: LIVE_FILL,
  lanes: [lw("L9", `${R}done-1.md`, "merged"), lw("L10", `${R}10-other.md`, "running"), lw("L11", CLAIM, "running"), lw("L12", PROVIDER, "running")],
};

let env: ToolEnv;
let status: Record<string, unknown> = STATUS;
const j = (v: unknown): string => `${JSON.stringify(v)}\n`;
const run: ScriptRun = async (_script, args) => ({ code: 0, stdout: j(args.includes("--inbox") ? { schema_version: 1, parent_run_id: RUN, questions: [] } : status), stderr: "" });
const ps: PsRead = () => undefined;
const deps = { run, ps, installOf: (id: number) => (id === COORD ? "/lw-install" : undefined), nowMs: () => Date.parse("2026-12-22T09:10:00Z") };
const co = (): string => resolvedPath(env.checkout);

beforeEach(() => {
  env = toolEnv("studio-d172-lanes-pool-");
  mkdirSync(join(co(), ".supervisor", "automate"), { recursive: true });
  writeFileSync(join(co(), ".supervisor", "automate", `${RUN}.md`), RUN_FILE);
  env.store.prepare("INSERT INTO sessions (id, agent, status, cwd) VALUES (?, 'lw-manager', 'completed', ?)").run(COORD, env.checkout);
  env.store
    .prepare("INSERT INTO lane_runs (checkout, parent_run_id, coordinator_session, agent, owner_command, linked_at) VALUES (?, ?, ?, 'lw-manager', '/loomwright:automate --backlog b --parallel 5', ?)")
    .run(co(), RUN, COORD, "2026-12-17T20:22:30.000Z");
});
afterEach(() => {
  env.close();
  status = STATUS;
});

describe("D173: the live case, a stale fill record beside running lanes", () => {
  it("leads with the live count, drops the held slots of lanes now running, keeps the companion waits, and groups the queue", async () => {
    const view = await lanePage(env.store, env.checkout, RUN, deps);
    // The record itself is still passed on unchanged (an older app reads it).
    expect(view?.fill?.running).toBe(1);
    expect(view?.pool).toEqual({
      running: 3,
      max: 5,
      plan_at: "2026-12-22T02:13:05Z",
      slots: [expect.objectContaining({ slot: 3, kind: "waiting_on_item", item: BUDGET, lane: "L11" }), expect.objectContaining({ slot: 4, kind: "same_files", item: DRAIN, lane: "L11" })],
      dropped: 2,
      queue: {
        left: 7,
        groups: [
          { key: "running", words: "running", count: 3 },
          { key: "waiting_on_item", words: "waiting on an item that hasn't merged", count: 1 },
          { key: "same_files:L11", words: "waiting on files L11 is changing", count: 1 },
          { key: "no_reason", words: "with no reason from Loomwright yet", count: 2 },
        ],
      },
    });
    // No slot says a running lane is held.
    expect(view?.pool?.slots.some((s) => s.kind === "hold")).toBe(false);
  });

  it("a settled run, or a lane-status that doesn't read, has no pool: no count is made up", async () => {
    status = { not: "a status" };
    expect((await lanePage(env.store, env.checkout, RUN, deps))?.pool).toBeNull();
    status = STATUS;
    env.store.prepare("UPDATE lane_runs SET settled_at = ?").run("2026-12-22T10:00:00Z");
    expect((await lanePage(env.store, env.checkout, RUN, deps))?.pool).toBeNull();
  });
});

describe("lanePoolOf (pure)", () => {
  const fill = laneFillOf(LIVE_FILL) as LaneFill;
  const lanes = (rows: readonly (readonly [string, string, string])[]): PoolLane[] => rows.map(([lane, item, state]) => ({ lane, item, state }));

  it("a fresh record (its held lanes still held) keeps every slot, and the held items group as held", () => {
    const pool = lanePoolOf(fill, lanes([["L10", `${R}10-other.md`, "running"], ["L11", CLAIM, "held_for_load"], ["L12", PROVIDER, "held_for_load"]]), RUN_FILE);
    expect(pool?.running).toBe(1);
    expect(pool?.slots.map((s) => s.slot)).toEqual([1, 2, 3, 4]);
    expect(pool?.dropped).toBe(0);
    expect(pool?.queue?.groups.find((g) => g.key === "held")).toEqual({ key: "held", words: "held until the load or a slot frees", count: 2 });
  });

  it("a free-slot reason for an item that has started since is dropped, whatever its lane's state", () => {
    const pool = lanePoolOf(fill, lanes([["L11", CLAIM, "running"], ["L13", DRAIN, "awaiting_input"]]), RUN_FILE);
    expect(pool?.slots.map((s) => s.slot)).toEqual([2, 3]);
    expect(pool?.queue?.groups.find((g) => g.key === "owner")).toEqual({ key: "owner", words: "waiting for you", count: 1 });
  });

  it("a held slot whose lane has since merged or died is dropped; one whose lane is still held stays (review of #569)", () => {
    const pool = lanePoolOf(fill, lanes([["L11", CLAIM, "merged"], ["L12", PROVIDER, "died"]]), RUN_FILE);
    expect(pool?.slots.map((s) => s.slot)).toEqual([3, 4]);
    expect(pool?.dropped).toBe(2);
    expect(pool?.queue?.groups.find((g) => g.key === "closing")).toEqual({ key: "closing", words: "merged, closing out", count: 1 });
    const owner: LaneFill = { ...fill, slots: [{ slot: 1, kind: "owner_card", text: "L11 waits on your answer", fixable: true, fix: "answer it", item: CLAIM, lane: "L11" }, { slot: 2, kind: "brand_new_kind", text: "said by Loomwright", fixable: false, fix: null, item: PROVIDER, lane: "L12" }] };
    expect(lanePoolOf(owner, lanes([["L11", CLAIM, "awaiting_input"], ["L12", PROVIDER, "merged"]]), RUN_FILE)?.slots.map((s) => s.slot)).toEqual([1, 2]);
    expect(lanePoolOf(owner, lanes([["L11", CLAIM, "merged"]]), RUN_FILE)?.slots.map((s) => s.slot)).toEqual([2]);
  });

  it("with no record the limit is the run file's parallel and every unplaced item has no reason yet", () => {
    const pool = lanePoolOf(null, lanes([["L11", CLAIM, "running"]]), RUN_FILE);
    expect(pool).toMatchObject({ running: 1, max: 5, plan_at: null, slots: [], dropped: 0 });
    expect(pool?.queue?.groups).toEqual([
      { key: "running", words: "running", count: 1 },
      { key: "no_reason", words: "with no reason from Loomwright yet", count: 6 },
    ]);
  });

  it("an unreadable run file still gives the live count and the record's limit, with no queue", () => {
    expect(lanePoolOf(fill, lanes([["L11", CLAIM, "running"]]), undefined)).toMatchObject({ running: 1, max: 5, queue: null });
    expect(lanePoolOf(null, [], undefined)).toBeNull();
  });

  it("reads `- parallel: N` only under ## Run Config", () => {
    expect(runConfigParallel(RUN_FILE)).toBe(5);
    expect(runConfigParallel("## Progress\n- parallel: 4\n")).toBeNull();
    expect(runConfigParallel("## Run Config\n- parallel: 0\n")).toBeNull();
  });

  it("every group's words are plain: no file path, flag or Loomwright state word", () => {
    const all = lanePoolOf(fill, lanes([["L1", `${R}10-other.md`, "stalled"], ["L2", `${R}12-later.md`, "scope_hold"], ["L3", `${R}13-later.md`, "awaiting_merge"], ["L11", CLAIM, "merged"]]), RUN_FILE);
    for (const g of all?.queue?.groups ?? []) expect(g.words).not.toMatch(/[/_`]|\.md|--/);
  });
});
