// D118 (item 10 of the rolling-pool plan): the Lanes page of a per-PR run (`wave_mode: off`) and of a wave run, read
// from Loomwright's `lane-status --json`: the run's mode, Loomwright's last lane fill (`fill`, `lane-fill --write`:
// running K of N lanes and one plain reason per slot that runs no lane), and who acts next on each lane. A field
// Loomwright does not report shows nothing. Never a real Loomwright, lane process or model: the scripts are fakes.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { laneFillOf, laneNextOf, lanePage, parseLaneStatusDetail } from "../src/loomwright/lane-page.js";
import { lanesRootOf } from "../src/loomwright/lanes.js";
import { slotHoldReason } from "../src/automate/lane-slots.js";
import type { PsRead, ScriptRun } from "../src/loomwright/lanes.js";
import { resolvedPath } from "../src/protected-paths.js";
import { toolEnv } from "./fixtures/loomwright-run-files/harness.js";
import type { ToolEnv } from "./fixtures/loomwright-run-files/harness.js";

const RUN = "automate-2026-12-08-223227";
const COORD = 339;
const START = "Tue Dec 8 22:34:05 2026";

let env: ToolEnv;
/** The checkout as the kernel stores it (`lane_runs.checkout`, symlinks resolved): what Loomwright's paths name. */
const co = (): string => resolvedPath(env.checkout);
const dir = (): string => join(co(), ".supervisor", "automate");
const root = (): string => lanesRootOf(co(), RUN);
const laneDir = (lane: string): string => join(root(), lane);

/** The `.lanes` table: `[lane, pid, state]` per row. */
function table(rows: readonly (readonly [string, string, string])[]): void {
  const head = "#lane\tpath\titem\trun_id\tpid\tpid_start\tsession_id\tstate\tlast_launch_utc\tblocked_reason\n";
  const body = rows.map(([lane, pid, state]) => `${lane}\t${laneDir(lane)}\t.supervisor/requirements/${lane}.md\t${RUN}-${lane}\t${pid}\t${START}\ts-${lane}\t${state}\t2026-12-08T17:04:05Z\t-\n`).join("");
  writeFileSync(join(dir(), `${RUN}.lanes`), head + body);
}

/** A stream-json line. */
const j = (v: unknown): string => `${JSON.stringify(v)}\n`;
const init = (session: string): string => j({ type: "system", subtype: "init", session_id: session, model: "claude-opus-5-5", apiKeySource: "none" });
const say = (session: string, text: string, at = "2026-12-08T17:10:00.000Z"): string => j({ type: "assistant", session_id: session, timestamp: at, message: { content: [{ type: "text", text }] } });
const tool = (session: string, name: string, input: unknown): string => j({ type: "assistant", session_id: session, timestamp: "2026-12-08T17:11:00.000Z", message: { content: [{ type: "tool_use", name, input }] } });
const toolResult = (session: string, content: string): string => j({ type: "user", session_id: session, message: { content: [{ type: "tool_result", content }] } });

/** Loomwright's `lane-status --json` document for the fixture's lanes. */
const STATUS = {
  schema_version: 1,
  parent_run_id: RUN,
  generated_at: "2026-12-08T17:20:00Z",
  run_started_at: "2026-12-08T17:04:00Z",
  waves: [{ built_at: "2026-12-08T17:15:00Z", branch: "lw/automate/w1", pr: "https://github.com/o/r/pull/40", lanes: ["L1"], wave: 1, state: "open" }],
  next_wave: { wave: 2, lanes: ["L2"] },
  lanes: [
    {
      lane: "L1",
      path: "/x/L1",
      item: ".supervisor/requirements/L1.md",
      run_id: `${RUN}-L1`,
      state: "ready_for_release",
      reason: "PR ready",
      pr: "https://github.com/o/r/pull/41",
      pr_state: "open",
      branch: "lw/item-L1",
      ci_slot: { state: "none", position: null, held: null },
      started_at: "2026-12-08T17:05:00Z",
      ended_at: null,
      timeline: { steps: [{ id: "pick", name: "Pick", state: "done", started_at: "2026-12-08T17:05:00Z", ended_at: "2026-12-08T17:06:00Z" }, { id: "plan", name: "Plan", state: "active", started_at: "2026-12-08T17:06:00Z", ended_at: null }, { id: "build", name: "Build", state: "pending", started_at: null, ended_at: null }] },
      questions: [],
    },
    { lane: "L2", path: "/x/L2", item: ".supervisor/requirements/L2.md", run_id: `${RUN}-L2`, state: "awaiting_input", reason: "question q2", pr: null, branch: null, ci_slot: { state: "waiting", position: 2, held: null }, started_at: "2026-12-08T17:07:00Z", timeline: null, questions: [{}] },
  ],
};
const INBOX = { schema_version: 1, parent_run_id: RUN, questions: [{ lane: "L2", tool_use_id: "toolu_2", question: "Save it?", header: "LP-SAVE-NOTE", options: ["Save and exit", "Discard"], asked_at: "2026-12-08T17:12:00Z" }] };

let status: Record<string, unknown> = STATUS;
const run: ScriptRun = async (_script, args) => ({ code: 0, stdout: j(args.includes("--inbox") ? INBOX : status), stderr: "" });
/** `ps` that sees pid 4242 as L1's `_lane-run` wrapper. */
const ps: PsRead = (p) => (p === 4242 ? { lstart: START, command: `bash /lw/scripts/automate-lanes.sh _lane-run ${laneDir("L1")} --owner-command x` } : undefined);
const deps = { run, ps, installOf: (id: number) => (id === COORD ? "/lw-install" : undefined), nowMs: () => Date.parse("2026-12-08T17:20:00Z") };

beforeEach(() => {
  env = toolEnv("studio-d118-lanes-pool-");
  mkdirSync(dir(), { recursive: true });
  env.store.prepare("INSERT INTO sessions (id, agent, status, cwd) VALUES (?, 'lw-manager', 'completed', ?)").run(COORD, env.checkout);
  env.store
    .prepare("INSERT INTO lane_runs (checkout, parent_run_id, coordinator_session, agent, owner_command, linked_at) VALUES (?, ?, ?, 'lw-manager', '/loomwright:automate --backlog b --parallel 3', ?)")
    .run(co(), RUN, COORD, "2026-12-08T17:04:12.978Z");
  table([["L1", "4242", "launched"], ["L2", "56226", "launched"], ["L3", "7", "removed"]]);
  mkdirSync(join(laneDir("L2"), ".supervisor", "inbox", "questions"), { recursive: true });
  writeFileSync(join(laneDir("L2"), ".supervisor", "inbox", "questions", "toolu_2.json"), "{}");
  writeFileSync(join(root(), "L1.stream.log"), `launching L1\n${init("s-1")}${say("s-1", "Reading the requirement.")}${tool("s-1", "Bash", { command: "git status", description: "Check the tree" })}${toolResult("s-1", "SECRET FILE TEXT")}`);
});
afterEach(() => {
  env.close();
  status = STATUS;
});


describe("D149: the Lanes page says what a lane waits for on purpose (the watchdog's own rule)", () => {
  it("a Serialize hold behind a live lane and a merge park with its watcher running are named; a plain wait is not", async () => {
    const pr = "https://github.com/o/r/pull/1233";
    mkdirSync(join(laneDir("L2"), ".supervisor", "automate"), { recursive: true });
    writeFileSync(join(laneDir("L2"), ".supervisor", "automate", `${RUN}-L2.merge-watch`), `pid\t9001\npr_url\t${pr}\nstarted\t2026-12-08T17:15:00Z\n`);
    status = {
      ...STATUS,
      waves: [],
      next_wave: null,
      wave_mode: "off",
      lanes: [
        { ...STATUS.lanes[0], state: "running", path: laneDir("L1"), scope_wait: null },
        { lane: "L2", path: laneDir("L2"), item: "x", run_id: `${RUN}-L2`, state: "escalated", reason: "parked", pr, scope_wait: null, timeline: null, questions: [] },
        { lane: "L3", path: laneDir("L3"), item: "y", run_id: `${RUN}-L3`, state: "scope_hold", reason: "re-run the serialize once L1 reads ready_for_release or closes out", pr: null, scope_wait: { after: "L1", ready: false }, timeline: null, questions: [] },
      ],
    };
    const watcher: PsRead = (p) => (p === 9001 ? { lstart: START, command: `bash /lw/scripts/automate-merge-watch.sh /x/run.md req.md ${pr}` } : ps(p));
    const view = await lanePage(env.store, env.checkout, RUN, { ...deps, ps: watcher });
    expect(view?.lanes.map((l) => [l.lane, l.waiting_for])).toEqual([
      ["L1", null],
      ["L2", `the merge of ${pr}: its merge watcher (pid 9001) is running`],
      ["L3", "L1 first: a Serialize answer runs L3 after L1, and L1 reads running"],
    ]);
    // The watcher gone: L2's wait is the coordinator's again, and the page says nothing of a purpose.
    const gone = await lanePage(env.store, env.checkout, RUN, deps);
    expect(gone?.lanes.find((l) => l.lane === "L2")?.waiting_for).toBeNull();
  });
});

/** Loomwright's fill record (`docs/result-schemas/lane-status-json.md`, `fill`), as `lane-fill --write` writes it. */
const FILL = {
  schema_version: 1,
  parent_run_id: RUN,
  at: "2026-12-17T09:00:00Z",
  running: 1,
  max: 3,
  line: "fill: running 1 of 3 lanes — slot 2: …",
  slots: [
    { slot: 2, kind: "owner_card", text: "L2 waits on your answer to q2", fixable: true, fix: "answer it", item: ".supervisor/requirements/L2.md", lane: "L2", card: "toolu_2" },
    { slot: 3, kind: "same_files", text: "archive-approved-03 shares kernel/src/x.ts with L1", fixable: false, fix: "L1 merges", item: "reqs/03.md", lane: null, card: null },
  ],
  fills: 4,
  counts: { owner_card: 2, same_files: 2 },
};

/** A per-PR run: L1 parked on its own PR, L2 asking, L3 merged and waiting for fleet-closeout; no wave. */
const PER_PR = {
  ...STATUS,
  waves: [],
  next_wave: null,
  wave_mode: "off",
  fill: FILL,
  lanes: [
    { ...STATUS.lanes[0], state: "awaiting_merge", reason: "PR parked for your merge" },
    STATUS.lanes[1],
    { lane: "L3", path: "/x/L3", item: ".supervisor/requirements/L3.md", run_id: `${RUN}-L3`, state: "merged", reason: "", pr: "https://github.com/o/r/pull/43", pr_state: "MERGED", timeline: null, questions: [] },
  ],
};

describe("a per-PR run's Lanes page (D118)", () => {
  it("reads per-PR mode, no wave per lane, Loomwright's fill, and who acts next on each lane", async () => {
    status = PER_PR;
    const view = await lanePage(env.store, env.checkout, RUN, deps);
    expect(view?.mode).toBe("per_pr");
    expect(view?.fill).toEqual({
      at: "2026-12-17T09:00:00Z",
      running: 1,
      max: 3,
      slots: [
        { slot: 2, kind: "owner_card", text: "L2 waits on your answer to q2", fixable: true, fix: "answer it", item: ".supervisor/requirements/L2.md", lane: "L2" },
        { slot: 3, kind: "same_files", text: "archive-approved-03 shares kernel/src/x.ts with L1", fixable: false, fix: "L1 merges", item: "reqs/03.md", lane: null },
      ],
    });
    expect(view?.lanes.map((l) => [l.lane, l.wave, l.next])).toEqual([
      ["L1", null, { who: "owner", words: "You: review and merge its PR" }],
      ["L2", null, { who: "owner", words: "You: answer its question" }],
      ["L3", null, { who: "coordinator", words: "Loomwright's coordinator: it closes the lane out and fills the free slot" }],
    ]);
  });

  it("a lane waiting for a merge with no recorded PR never sends the owner to a PR (D322)", async () => {
    status = { ...PER_PR, lanes: [{ ...PER_PR.lanes[0], pr: null, pr_state: null }] };
    const view = await lanePage(env.store, env.checkout, RUN, deps);
    expect(view?.lanes.find((l) => l.lane === "L1")?.next).toEqual({ who: "owner", words: "You: it waits for a merge, but no PR is recorded for it. Look at its last lines" });
  });

  it("the live wave run stays a wave run: its wave per lane, and no fill when Loomwright reports none", async () => {
    const view = await lanePage(env.store, env.checkout, RUN, deps);
    expect(view?.mode).toBe("wave");
    expect(view?.fill).toBeNull();
    expect(view?.lanes.map((l) => [l.lane, l.wave?.wave ?? null, l.next?.who ?? null])).toEqual([
      ["L1", 1, "coordinator"],
      ["L2", 2, "owner"],
      ["L3", null, null],
    ]);
  });

  it("an unreadable lane-status shows no mode, no fill and no next step: nothing is guessed", async () => {
    const view = await lanePage(env.store, env.checkout, RUN, { ...deps, run: async () => ({ code: 1, stdout: "", stderr: "boom" }) });
    expect(view).toMatchObject({ mode: null, fill: null });
    expect(view?.lanes.every((l) => l.next === null)).toBe(true);
  });
});

describe("Loomwright's fill record, checked (laneFillOf)", () => {
  it("is null for an older install (no fill), a fill not yet recorded, another schema or a malformed record", () => {
    expect(parseLaneStatusDetail(j(STATUS))?.fill).toBeNull();
    expect(laneFillOf(null)).toBeNull();
    expect(laneFillOf({ ...FILL, schema_version: 2 })).toBeNull();
    expect(laneFillOf({ ...FILL, slots: "x" })).toBeNull();
    expect(laneFillOf({ ...FILL, running: -1 })).toBeNull();
    expect(laneFillOf({ ...FILL, max: 0 })).toBeNull();
  });

  it("keeps only well-formed slots, bounds Loomwright's words, and names a lane only as L<n>", () => {
    const f = laneFillOf({ ...FILL, slots: [{ slot: 1, kind: "hold", text: "x".repeat(400), fixable: "yes", lane: "../L1" }, { slot: "2", kind: "hold", text: "t" }, { kind: "hold", text: "t" }] });
    expect(f?.slots).toEqual([{ slot: 1, kind: "hold", text: "x".repeat(300), fixable: false, fix: null, item: null, lane: null }]);
    expect(f).toMatchObject({ running: 1, max: 3 });
  });
});

describe("who acts next on a lane (laneNextOf)", () => {
  it("follows D63's sets, and says nothing for a state Studio does not know", () => {
    expect(laneNextOf("running", "per_pr")?.who).toBe("loomwright");
    expect(laneNextOf("held_for_load", "wave")?.who).toBe("loomwright");
    expect(laneNextOf("scope_hold", "wave")?.who).toBe("coordinator");
    expect(laneNextOf("ready_for_release", "wave")?.words).toBe("Loomwright's coordinator: it builds the wave PR once the wave's lanes are ready");
    expect(laneNextOf("merged", "wave")?.words).toBe("Loomwright's coordinator: it closes the lane out");
    expect(laneNextOf("stalled", "per_pr")?.who).toBe("coordinator");
    expect(laneNextOf("awaiting_go", "wave")?.who).toBe("owner");
    expect(laneNextOf("removed", "per_pr")).toEqual({ who: "none", words: "Nobody: the lane is finished" });
    expect(laneNextOf("something_new", "per_pr")).toBeNull();
    expect(laneNextOf(null, null)).toBeNull();
  });

  it("D119: a lane the kernel holds for the owner's lanes-at-once limit names that limit; a plain load hold keeps Loomwright's words", () => {
    const doc = {
      lanes: [
        { lane: "L1", path: "/w/L1", state: "held_for_load", hold: { state: "held", by: "owner", since: "2026-12-17T08:10:00Z", reason: slotHoldReason(2, 2) } },
        { lane: "L2", path: "/w/L2", state: "held_for_load" },
        { lane: "L3", path: "/w/L3", state: "held_for_load", hold: { state: "held", by: "owner", since: "2026-12-17T08:10:00Z", reason: "owner paused it" } },
      ],
    };
    const lanes = parseLaneStatusDetail(JSON.stringify(doc))?.lanes ?? [];
    const next = lanes.map((l) => laneNextOf(l.state, "wave", l.slot_held));
    expect(next[0]).toEqual({ who: "loomwright", words: "Studio: it starts the lane when a lane slot frees (your lanes at once, all runs)" });
    expect(next[1]).toEqual({ who: "loomwright", words: "Loomwright: it starts the lane when the machine has room" });
    expect(next[2]).toEqual({ who: "loomwright", words: "Loomwright: it starts the lane when the machine has room" });
    expect(laneNextOf("held_for_load", "wave")?.words).toBe("Loomwright: it starts the lane when the machine has room");
  });
});
