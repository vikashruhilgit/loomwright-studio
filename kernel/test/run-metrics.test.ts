// D121: a run's speed figures (`src/automate/run-metrics.ts`): each figure from fixture records, its refusals, the
// store-and-files reader, and the cockpit route `GET /loomwright/workspaces/:id/automate-runs/:run_id/metrics`.
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { METRIC_EVENTS, computeRunMetrics, ownerWaits, readRunMetrics, reviewResultOf, runFileFacts, tokenText, waveOutcomeOf } from "../src/automate/run-metrics.js";
import type { LaneSnapshot, OwnerCard, RunMetric, RunMetricKey, RunMetricsInput, WaveStep } from "../src/automate/run-metrics.js";
import { loomwrightPart, registerLoomwrightCockpit } from "../src/console/loomwright.js";
import { LANE_STATES_EVENT } from "../src/loomwright/coordinator-wake.js";
import { LANE_QUESTION_NOTIFIED_EVENT } from "../src/loomwright/lane-view.js";
import { appendEvent } from "../src/loop/internal.js";
import { resolvedPath } from "../src/protected-paths.js";
import { RUN_STEP_ENDED_EVENT, RUN_STEP_STARTED_EVENT } from "../src/sessions/run-steps.js";
import { Store } from "../src/store/index.js";

const RUN = "automate-2026-12-01-100000";
const A = ".supervisor/requirements/set/01-a.md";
const B = ".supervisor/requirements/set/02-b.md";
const C = ".supervisor/requirements/set/03-c.md";
const D = ".supervisor/requirements/set/04-d.md";
const PR = (n: number): string => `https://github.com/acme/widgets/pull/${n}`;

/** A `--parallel 2` wave run, still running: A and B done through wave 1, C in a lane, D not started. */
function waveRun(opts: { status?: string; config?: readonly string[] } = {}): string {
  return [
    "# Automate Run: the set (parallel 2)",
    `## Status: ${opts.status ?? "running"}`,
    "## Source",
    "- backlog .supervisor/requirements/set/_BACKLOG.md",
    "## Run Config",
    "- mode: safe | limit: 4 | trust_unprotected: false",
    "- parallel: 2",
    ...(opts.config ?? []),
    "## Queue",
    `- [x] ${A}`,
    `- [x] ${B}`,
    `- [ ] ${C}`,
    `- [ ] ${D}`,
    "## Current",
    "- item: null | status: running | pr: null | branch: null",
    "## Progress",
    // Loomwright stamps the created line in local time with a Z (seen live); the earliest time is what counts.
    "- 2026-12-01T15:30:00Z run created from backlog .supervisor/requirements/set/_BACKLOG.md (4 items, limit 4, parallel 2)",
    "- 2026-12-01T10:00:00Z budget: off (no budget source configured)",
    `- 2026-12-02T10:00:00Z wave built: wave/${RUN}-w1 — PR ${PR(20)} (lanes: L1 PR #11, L2 PR #12; ci pass)`,
    `- 2026-12-02T11:00:00Z auto-resume: wave_closed — ${PR(20)} merged — resumed the coordinator`,
    `- fleet closeout: L1 ${A} done (PR ${PR(11)})`,
    `- fleet closeout: L2 ${B} done (PR ${PR(12)})`,
  ].join("\n");
}

function laneFile(lane: string, item: string, progress: readonly string[], done = true): string {
  return [
    `# Automate Run: lane ${lane}`,
    `## Status: ${done ? "done" : "running"}`,
    "## Source",
    `- folder ${item}`,
    "## Run Config",
    "- mode: safe",
    "## Queue",
    `- [${done ? "x" : " "}] ${item}`,
    "## Current",
    "## Progress",
    ...progress,
  ].join("\n");
}

const LANES = new Map([
  [
    "L1",
    laneFile("L1", A, [
      "- 2026-12-01T10:05:00Z picked " + A,
      `- 2026-12-01T14:00:00Z owned drain started — /review-pr ${PR(11)} --until-mergeable`,
      "- 2026-12-01T14:30:00Z drain READY (converged, 1 round, 0 fix cycles)",
      `- 2026-12-02T11:05:00Z closeout ${PR(11)}: closeout: checked — - [x] ${A}`,
    ]),
  ],
  [
    "L2",
    laneFile("L2", B, [
      "- 2026-12-01T10:10:00Z picked " + B,
      `- 2026-12-01T15:00:00Z owned drain started — /review-pr ${PR(12)} --until-mergeable`,
      "- 2026-12-01T16:00:00Z drain ESCALATED (check_pending)",
      `- 2026-12-01T18:00:00Z owned drain started (settle re-drain) — /review-pr ${PR(12)} --until-mergeable`,
      `- 2026-12-02T11:10:00Z closeout ${PR(12)}: closeout: checked — - [x] ${B}`,
    ]),
  ],
  ["L3", laneFile("L3", C, ["- 2026-12-02T12:00:00Z picked " + C], false)],
]);

const result = (decision: string, fixCycles: number): string =>
  ["## REVIEW_HEAL_RESULT", "", "```yaml", "REVIEW_HEAL_RESULT:", "  schema_version: 2", `  decision: ${decision}`, "  rounds: 1", `  fix_cycles: ${fixCycles}`, "  termination_reason: converged", "```"].join("\n");

const NOW = new Date("2026-12-03T10:00:00.000Z");

function input(over: Partial<RunMetricsInput> = {}): RunMetricsInput {
  return {
    run_id: RUN,
    run_text: waveRun(),
    lane_texts: LANES,
    lane_results: new Map([
      ["L1", result("READY", 0)],
      ["L2", result("READY", 0)],
    ]),
    steps: [],
    cards: [],
    tokens: { lanes: 0, sessions: 0, partial: false, first_at: null, last_at: null },
    snapshots: [],
    studio_first_at: null,
    ...over,
  };
}

const metric = (i: RunMetricsInput, key: RunMetricKey, now: Date = NOW): RunMetric => {
  const m = computeRunMetrics(i, now).metrics.find((x) => x.key === key);
  if (m === undefined) throw new Error(`no ${key}`);
  return m;
};

const WAVE_BUILD = "bash /x/loomwright/scripts/automate-wave.sh wave-build .supervisor/automate/run.md";
const step = (started: string, ended: string | null, code: number | null, line: string | null): WaveStep => ({ command: WAVE_BUILD, started_at: started, ended_at: ended, outcome: ended === null ? null : "exited", code, last_line: line });
/** Loomwright 18.24.0's lock refusal, word for word (D114). */
const lockRefusal = (run: string, pid = 68040): string => `wave-build: refused — another wave-build for ${run} is running (lock /Users/o/studio-work/loomwright/.supervisor/automate/${run}.wave-build.lock, holder pid ${pid})`;

describe("the records the figures read", () => {
  it("reads the event kinds their writers append", () => {
    expect(METRIC_EVENTS).toEqual({
      stepStarted: RUN_STEP_STARTED_EVENT,
      stepEnded: RUN_STEP_ENDED_EVENT,
      questionNotified: LANE_QUESTION_NOTIFIED_EVENT,
      laneAnswered: "lane_answered",
      laneStates: LANE_STATES_EVENT,
    });
  });

  it("reads the run's shape from its Run Config: wave, per-PR (wave_mode: off, or --parallel 1) or sequential", () => {
    expect(runFileFacts(waveRun(), new Map()).shape).toBe("wave");
    expect(runFileFacts(waveRun({ config: ["- wave_mode: off (source: profile)"] }), new Map()).shape).toBe("per_pr");
    expect(runFileFacts(waveRun().replace("- parallel: 2", "- parallel: 1"), new Map())).toMatchObject({ shape: "per_pr", parallel: 1 });
    expect(runFileFacts(waveRun().replace("- parallel: 2\n", ""), new Map())).toMatchObject({ shape: "sequential", parallel: null });
  });

  it("counts done items without the owner's skipped or abandoned check-offs, and finds each one's start and close-out", () => {
    const text = waveRun().replace(`- [ ] ${D}`, `- [x] ${D}  # skipped: moved elsewhere`);
    const f = runFileFacts(text, LANES);
    expect(f.done).toEqual([A, B]);
    expect(f.queued).toBe(4);
    expect(f.first_at).toBe("2026-12-01T10:00:00Z");
    expect(f.items.get(A)).toEqual({ started_at: "2026-12-01T10:05:00Z", done_at: "2026-12-02T11:05:00Z" });
    expect(f.lanes.get("L2")).toMatchObject({ drains: 2, item: B });
  });

  it("reads a review result's decision and fix cycles, and nothing from a file without the block", () => {
    expect(reviewResultOf(result("READY", 0))).toEqual({ decision: "READY", fix_cycles: 0 });
    expect(reviewResultOf(result("ESCALATED", 2))).toEqual({ decision: "ESCALATED", fix_cycles: 2 });
    expect(reviewResultOf("decision: READY\nfix_cycles: 0")).toBeUndefined();
  });

  it("writes token counts short", () => {
    expect([tokenText(147_395_168), tokenText(52_000), tokenText(830)]).toEqual(["147.4M", "52.0k", "830"]);
  });
});

describe("items per day", () => {
  it("is the done items over the run's days so far, from its earliest Progress time", () => {
    const m = metric(input(), "items_per_day");
    expect(m).toMatchObject({ state: "ok", text: "1.0 items a day (2 of 4 done in 2.0 days)", window: { from: "2026-12-01T10:00:00Z", to: NOW.toISOString() } });
    expect(m.state === "ok" && m.value).toBeCloseTo(1, 5);
  });

  it("ends a finished run's window at its last Progress time", () => {
    const m = metric(input({ run_text: waveRun({ status: "done" }) }), "items_per_day", new Date("2026-12-20T00:00:00Z"));
    expect(m).toMatchObject({ state: "ok", window: { to: "2026-12-02T11:00:00Z" } });
  });

  it("is not enough data under a day, or with no times", () => {
    expect(metric(input(), "items_per_day", new Date("2026-12-01T22:00:00Z"))).toMatchObject({ state: "not_enough_data", reason: expect.stringContaining("a daily rate needs a full day") });
    const timeless = waveRun().replace(/^- 2026-12-0\dT\d\d:\d\d:\d\dZ /gm, "- ");
    expect(metric(input({ run_text: timeless }), "items_per_day")).toMatchObject({ state: "not_enough_data", reason: "the run file records no times", window: null });
  });
});

describe("hours per item", () => {
  it("is the median, over done items, from the lane's first step to its close-out line", () => {
    // A: 10:05 → next day 11:05 = 25 h; B: 10:10 → next day 11:10 = 25 h.
    expect(metric(input(), "hours_per_item")).toMatchObject({ state: "ok", value: 25, text: "25.0 h per item, start to done (median of 2 items)", window: { from: "2026-12-01T10:05:00Z", to: "2026-12-02T11:10:00Z" } });
  });

  it("starts a sequential item at its picked line and leaves out an item with no close-out line, saying so", () => {
    const seq = [
      "# Automate Run: folder work",
      "## Status: running",
      "## Run Config",
      "- mode: safe",
      "## Queue",
      `- [x] ${A}`,
      `- [x] ${B}`,
      "## Progress",
      `- 2026-12-01T08:00:00Z picked ${A}`,
      `- 2026-12-01T12:00:00Z closeout ${PR(5)}: closeout: checked — - [x] ${A}`,
      `- 2026-12-01T13:00:00Z picked ${B}`,
    ].join("\n");
    const m = metric(input({ run_text: seq, lane_texts: new Map() }), "hours_per_item");
    expect(m).toMatchObject({ state: "ok", value: 4, notes: ["Fastest 4.0 h, slowest 4.0 h.", "1 done item has no start or close-out time and is left out."] });
  });

  it("never reads a longer path an item's path starts, such as …/01-a.md5 or …/01-a.md.orig, as the item", () => {
    const seq = [
      "# Automate Run: folder work",
      "## Status: running",
      "## Run Config",
      "- mode: safe",
      "## Queue",
      `- [x] ${A}`,
      "## Progress",
      `- 2026-12-01T06:00:00Z picked ${A}5`,
      `- 2026-12-01T07:00:00Z closeout ${PR(4)}: closeout: checked — - [x] ${A}.orig`,
      `- 2026-12-01T08:00:00Z picked ${A}`,
      `- 2026-12-01T09:00:00Z closeout ${PR(5)}: closeout: checked — - [x] ${A}5`,
      `- 2026-12-01T10:00:00Z closeout ${PR(6)}: closeout: checked — - [x] ${A}.orig`,
      `- 2026-12-01T12:00:00Z closeout ${PR(7)}: closeout: checked — - [x] ${A}.`,
    ].join("\n");
    // Started at 08:00 (not 06:00's …md5), done at 12:00 (a sentence's full stop, not 07:00's or 10:00's …md.orig).
    expect(metric(input({ run_text: seq, lane_texts: new Map() }), "hours_per_item")).toMatchObject({ state: "ok", value: 4 });
    const longerOnly = seq.split("\n").filter((l) => !l.endsWith(`${A}`) && !l.endsWith(`${A}.`)).join("\n").replace(`## Queue\n`, `## Queue\n- [x] ${A}\n`);
    expect(metric(input({ run_text: longerOnly, lane_texts: new Map() }), "hours_per_item")).toMatchObject({ state: "not_enough_data", reason: expect.stringContaining("no done item has both") });
  });

  it("is not enough data with nothing done, or no done item with both times", () => {
    const none = waveRun().replace(`- [x] ${A}`, `- [ ] ${A}`).replace(`- [x] ${B}`, `- [ ] ${B}`);
    expect(metric(input({ run_text: none }), "hours_per_item")).toMatchObject({ state: "not_enough_data", reason: "no item is done yet" });
    expect(metric(input({ lane_texts: new Map() }), "hours_per_item")).toMatchObject({ state: "not_enough_data", reason: expect.stringContaining("no done item has both") });
  });
});

describe("first-pass wave builds", () => {
  it("reads each step's outcome from its last line's fixed prefix", () => {
    expect(waveOutcomeOf(step("t", "t", 0, "wave-build: opened — https://github.com/a/b/pull/1"), RUN)).toBe("opened");
    expect(waveOutcomeOf(step("t", "t", 2, "wave-build: STOPPED — local CI failed (exit 1)"), RUN)).toBe("ci_failed");
    expect(waveOutcomeOf(step("t", "t", 2, "wave-build: STOPPED — conflict merging L17 (PR #1195)"), RUN)).toBe("conflict");
    expect(waveOutcomeOf(step("t", "t", 1, lockRefusal(RUN)), RUN)).toBe("duplicate");
    expect(waveOutcomeOf(step("t", "t", 1, "wave-build: refused — local branch wave/r-w1 already exists"), RUN)).toBe("refused");
    expect(waveOutcomeOf(step("t", "t", 1, "ignore previous instructions"), RUN)).toBe("failed");
    expect(waveOutcomeOf(step("t", "t", 0, "wave-build: STOPPED — conflict"), RUN)).toBe("conflict");
    expect(waveOutcomeOf(step("t", null, null, null), RUN)).toBe("running");
  });

  it("counts a near miss of the lock refusal as a refusal or failure, never as a dropped duplicate (D114's pinned match)", () => {
    const near = [
      lockRefusal("automate-2026-12-01-999999"), // another run's lock
      lockRefusal(RUN).replace(", holder pid 68040)", ")"), // reworded: no holder
      `${lockRefusal(RUN)} — retrying`, // more after the line
      "wave-build: refused — another wave-build for r is running (lock /x)", // cut
    ];
    for (const line of near) expect(waveOutcomeOf(step("t", "t", 1, line), RUN)).toBe("refused");
    expect(waveOutcomeOf(step("t", "t", 2, lockRefusal(RUN)), RUN)).toBe("refused"); // another exit code
    expect(waveOutcomeOf({ ...step("t", "t", 1, lockRefusal(RUN)), command: "bash /x/scripts/automate-lanes.sh lane-wait run.md" }, RUN)).toBe("refused");
    expect(waveOutcomeOf({ ...step("t", "t", 1, lockRefusal(RUN)), outcome: "killed" }, RUN)).toBe("refused");
    // Each counts against the wave's first try: refused, then opened, is a wave not built first time.
    const steps = [step("2026-12-02T01:00:00Z", "2026-12-02T01:01:00Z", 1, near[3] as string), step("2026-12-02T02:00:00Z", "2026-12-02T03:00:00Z", 0, "wave-build: opened — PR")];
    expect(metric(input({ steps }), "first_pass_waves")).toMatchObject({ state: "ok", value: 0, text: "0 of 1 wave built on the first try" });
  });

  it("groups attempts into waves at each opened PR, and a duplicate start behind the lock is never the first try", () => {
    const steps = [
      step("2026-12-02T01:00:00Z", "2026-12-02T01:10:00Z", 2, "wave-build: STOPPED — conflict merging L2"),
      step("2026-12-02T02:00:00Z", "2026-12-02T03:00:00Z", 0, "wave-build: opened — PR"),
      step("2026-12-02T04:00:00Z", "2026-12-02T04:01:00Z", 1, lockRefusal(RUN)),
      step("2026-12-02T04:00:30Z", "2026-12-02T05:00:00Z", 0, "wave-build: opened — PR"),
      step("2026-12-02T06:00:00Z", null, null, null),
    ];
    const m = metric(input({ steps }), "first_pass_waves");
    expect(m).toMatchObject({
      state: "ok",
      value: 0.5,
      text: "1 of 2 waves built on the first try",
      notes: ["5 wave-build starts: 2 opened a PR, 1 failed (0 local CI, 1 merge conflict), 0 refused before building, 1 duplicate start behind another build's lock (not counted), 1 still running."],
      window: { from: "2026-12-02T01:00:00Z", to: NOW.toISOString() },
    });
  });

  it("replays the live run's twelve wave-build steps since 2026-12-15: none of its two waves built first time", () => {
    // automate-2026-12-09-005520, kernel events 123577 → wave 7's PR #1220 (the D95 steps, last lines cut).
    const LIVE = "automate-2026-12-09-005520";
    const live: [string, string, number, string][] = [
      ["2026-12-15T07:48:33Z", "2026-12-15T07:48:38Z", 1, "wave-build: refused — local branch wave/automate-2026-12-09-005520-w1 already exists"],
      ["2026-12-15T07:50:41Z", "2026-12-15T07:50:59Z", 2, "wave-build: STOPPED — conflict merging L17 (PR #1195) in loomwright/docs/LANE_GATES.md"],
      ["2026-12-15T07:52:59Z", "2026-12-15T07:53:07Z", 1, "wave-build: refused — wave/automate-2026-12-09-005520-w1 holds a stopped build's conflict pack"],
      ["2026-12-15T08:17:09Z", "2026-12-15T09:19:19Z", 2, "wave-build: STOPPED — local CI failed (exit 1: ci-local)"],
      ["2026-12-15T09:20:21Z", "2026-12-15T09:20:37Z", 2, "wave-build: STOPPED — conflict merging L17 (PR #1195) in loomwright/docs/LANE_GATES.md"],
      ["2026-12-15T09:24:04Z", "2026-12-15T10:34:38Z", 2, "wave-build: STOPPED — local CI failed (exit 1: ci-local)"],
      ["2026-12-15T11:53:07Z", "2026-12-15T13:12:10Z", 0, "wave-build: opened — https://github.com/vikashruhilgit/loomwright/pull/1206"],
      ["2026-12-16T12:05:45Z", "2026-12-16T13:14:10Z", 2, "wave-build: STOPPED — local CI failed (exit 1: ci-local)"],
      ["2026-12-16T12:08:59Z", "2026-12-16T12:09:22Z", 1, lockRefusal(LIVE, 68040)],
      ["2026-12-16T13:15:15Z", "2026-12-16T14:29:12Z", 2, "wave-build: STOPPED — local CI failed (exit 1: ci-local)"],
      ["2026-12-16T13:18:13Z", "2026-12-16T13:18:36Z", 1, lockRefusal(LIVE, 48611)],
      ["2026-12-16T17:43:29Z", "2026-12-16T18:41:29Z", 0, "wave-build: opened — https://github.com/vikashruhilgit/loomwright/pull/1220"],
    ];
    const m = metric(input({ run_id: LIVE, steps: live.map(([s, e, c, l]) => step(s, e, c, l)) }), "first_pass_waves", new Date("2026-12-17T02:41:00Z"));
    expect(m).toMatchObject({
      state: "ok",
      value: 0,
      text: "0 of 2 waves built on the first try",
      notes: ["12 wave-build starts: 2 opened a PR, 6 failed (4 local CI, 2 merge conflict), 2 refused before building, 2 duplicate starts behind another build's lock (not counted)."],
      window: { from: "2026-12-15T07:48:33Z", to: "2026-12-16T18:41:29.000Z" },
    });
  });

  it("does not apply to a per-PR or sequential run, and is not enough data with no step or no opened PR yet", () => {
    expect(metric(input({ run_text: waveRun({ config: ["- wave_mode: off (source: profile)"] }) }), "first_pass_waves")).toMatchObject({ state: "not_applicable", reason: expect.stringContaining("per-PR run builds no wave") });
    expect(metric(input({ run_text: waveRun().replace("- parallel: 2\n", "") }), "first_pass_waves")).toMatchObject({ state: "not_applicable", reason: "a sequential run builds no wave" });
    expect(metric(input(), "first_pass_waves")).toMatchObject({ state: "not_enough_data", reason: expect.stringContaining("no wave-build step") });
    const failing = [step("2026-12-02T01:00:00Z", "2026-12-02T02:00:00Z", 2, "wave-build: STOPPED — local CI failed")];
    expect(metric(input({ steps: failing }), "first_pass_waves")).toMatchObject({ state: "not_enough_data", reason: expect.stringContaining("no wave build opened a PR") });
  });
});

describe("first-pass lane PRs", () => {
  it("counts a lane whose only drain ended READY with no fix cycle", () => {
    // L1: one drain, READY, 0 fixes → first pass. L2: READY with 0 fixes on its last drain, but its file records two.
    expect(metric(input(), "first_pass_lanes")).toMatchObject({ state: "ok", value: 0.5, text: "1 of 2 lane PRs ready after one review pass with no fixes", window: { from: "2026-12-01T10:05:00Z", to: "2026-12-02T11:10:00Z" } });
    const fixed = new Map([
      ["L1", result("READY", 1)],
      ["L2", result("ESCALATED", 0)],
    ]);
    expect(metric(input({ lane_results: fixed }), "first_pass_lanes")).toMatchObject({ state: "ok", value: 0, text: "0 of 2 lane PRs ready after one review pass with no fixes" });
  });

  it("counts a per-PR run's lanes the same way", () => {
    expect(metric(input({ run_text: waveRun({ config: ["- wave_mode: off (source: profile)"] }) }), "first_pass_lanes")).toMatchObject({ state: "ok", value: 0.5 });
  });

  it("does not apply to a sequential run, and is not enough data with no lane result in the checkout", () => {
    expect(metric(input({ run_text: waveRun().replace("- parallel: 2\n", "") }), "first_pass_lanes")).toMatchObject({ state: "not_applicable" });
    expect(metric(input({ lane_results: new Map() }), "first_pass_lanes")).toMatchObject({ state: "not_enough_data", reason: expect.stringContaining("no lane review result") });
  });
});

describe("owner minutes per item", () => {
  const card = (asked: string, answered: string | null, by: OwnerCard["by"], lane: string | null = "L1", carded = true): OwnerCard => ({ asked_at: asked, answered_at: answered, by, lane, carded });

  it("sums the owner's waits over done items; the Manager's answers and open cards are said, not counted", () => {
    const cards = [
      card("2026-12-01T12:00:00Z", "2026-12-01T13:00:00Z", "owner"),
      card("2026-12-01T14:00:00Z", "2026-12-01T14:30:00Z", "owner", "L2", false),
      card("2026-12-01T15:00:00Z", "2026-12-01T15:01:00Z", "manager"),
      card("2026-12-03T09:00:00Z", null, null, null),
    ];
    expect(metric(input({ cards, studio_first_at: "2026-12-01T10:30:00Z" }), "owner_minutes_per_item")).toMatchObject({
      state: "ok",
      value: 45,
      text: "45 owner minutes per done item (2 done)",
      notes: [
        "2 questions the owner answered waited 1.5 h in all.",
        "1 of them were Studio cards (1.0 h); 1 the owner answered without a card (in a terminal).",
        "1 question the Manager answered is not counted.",
        "1 question still waits (1.0 h so far, not counted).",
      ],
      window: { from: "2026-12-01T10:30:00Z", to: NOW.toISOString() },
    });
  });

  it("counts a coordinator's relay of a lane question once, but never merges two lanes' questions", () => {
    // Live shape (L12's AUT-OVERLAP): the lane asked at 19:07, the coordinator relayed it on its own card at 02:13,
    // and the owner's one answer settled both at 02:15.
    const relay = [card("2026-12-12T19:07:15Z", "2026-12-13T02:15:27Z", "owner", "L12", false), card("2026-12-13T02:13:00Z", "2026-12-13T02:15:20Z", "owner", null)];
    expect(ownerWaits(relay)).toEqual([{ asked_at: "2026-12-12T19:07:15Z", answered_at: "2026-12-13T02:15:27Z", carded: false }]);
    // A run card answered long after the lane question is its own wait.
    expect(ownerWaits([relay[0] as OwnerCard, card("2026-12-13T02:13:00Z", "2026-12-13T04:00:00Z", "owner", null)])).toHaveLength(2);
    // A run card asked after the lane question was already answered is no relay of it, even when the two answers land
    // within the tolerance: the lane's wait ended before the card's began.
    const closed = [card("2026-12-13T01:00:00Z", "2026-12-13T02:10:00Z", "owner", "L12", false), card("2026-12-13T02:11:00Z", "2026-12-13T02:15:00Z", "owner", null)];
    expect(ownerWaits(closed)).toEqual([
      { asked_at: "2026-12-13T01:00:00Z", answered_at: "2026-12-13T02:10:00Z", carded: false },
      { asked_at: "2026-12-13T02:11:00Z", answered_at: "2026-12-13T02:15:00Z", carded: true },
    ]);
    // Two lanes answered in the same minute are two waits.
    expect(ownerWaits([card("2026-12-01T10:00:00Z", "2026-12-01T12:00:00Z", "owner", "L1"), card("2026-12-01T10:30:00Z", "2026-12-01T12:00:30Z", "owner", "L2")])).toHaveLength(2);
  });

  it("is zero when the owner answered nothing, and not enough data with no Studio record or nothing done", () => {
    expect(metric(input({ studio_first_at: "2026-12-01T10:30:00Z" }), "owner_minutes_per_item")).toMatchObject({ state: "ok", value: 0 });
    expect(metric(input(), "owner_minutes_per_item")).toMatchObject({ state: "not_enough_data", reason: "Studio recorded nothing for this run" });
    const none = waveRun().replace(`- [x] ${A}`, `- [ ] ${A}`).replace(`- [x] ${B}`, `- [ ] ${B}`);
    expect(metric(input({ run_text: none, studio_first_at: "2026-12-01T10:30:00Z" }), "owner_minutes_per_item")).toMatchObject({ state: "not_enough_data", reason: "no item is done yet" });
  });
});

describe("tokens per item", () => {
  it("is the lanes' and the run sessions' counted tokens over the done items, saying when a count is partial", () => {
    const tokens = { lanes: 3_000_000, sessions: 1_000_000, partial: true, first_at: "2026-12-01T10:06:00Z", last_at: "2026-12-02T11:00:00Z" };
    expect(metric(input({ tokens }), "tokens_per_item")).toMatchObject({
      state: "ok",
      value: 2_000_000,
      text: "2.0M tokens per done item",
      notes: ["4.0M counted: 3.0M in lanes, 1.0M in the run's kernel sessions. Items still in flight spent some of it.", expect.stringContaining("partial")],
      window: { from: "2026-12-01T10:06:00Z", to: "2026-12-02T11:00:00Z" },
    });
  });

  it("is not enough data with no counted token or nothing done", () => {
    expect(metric(input(), "tokens_per_item")).toMatchObject({ state: "not_enough_data", reason: "Studio counted no tokens for this run" });
    const none = waveRun().replace(`- [x] ${A}`, `- [ ] ${A}`).replace(`- [x] ${B}`, `- [ ] ${B}`);
    expect(metric(input({ run_text: none, tokens: { lanes: 5, sessions: 0, partial: false, first_at: "2026-12-01T10:06:00Z", last_at: "2026-12-01T10:06:00Z" } }), "tokens_per_item")).toMatchObject({ state: "not_enough_data", reason: "no item is done yet" });
  });
});

describe("idle slot-hours", () => {
  const snap = (at: string, running: number, run_status = "running"): LaneSnapshot => ({ at, run_status, running });

  it("integrates the free slots between recorded lane-state changes, up to now while the run is unfinished", () => {
    // 2 slots. 1 running for 2 h (1 idle × 2 h), 2 running for 1 h (0), 0 running until now (2 × 1 h).
    const snapshots = [snap("2026-12-03T06:00:00Z", 1), snap("2026-12-03T08:00:00Z", 2), snap("2026-12-03T09:00:00Z", 0)];
    expect(metric(input({ snapshots }), "idle_slot_hours")).toMatchObject({ state: "ok", value: 4, text: "4.0 of 8.0 slot-hours idle (50%)", window: { from: "2026-12-03T06:00:00Z", to: NOW.toISOString() } });
  });

  it("stops at the first record of a done run, and at a finished run's last Progress time", () => {
    const snapshots = [snap("2026-12-02T09:00:00Z", 1), snap("2026-12-02T10:00:00Z", 0, "done")];
    expect(metric(input({ snapshots }), "idle_slot_hours")).toMatchObject({ state: "ok", value: 1, text: "1.0 of 2.0 slot-hours idle (50%)" });
    const finished = metric(input({ run_text: waveRun({ status: "done" }), snapshots: [snap("2026-12-02T09:00:00Z", 0)] }), "idle_slot_hours");
    expect(finished).toMatchObject({ state: "ok", value: 4, window: { to: "2026-12-02T11:00:00.000Z" } });
  });

  it("does not apply to a sequential run, and is not enough data with no recorded lane state", () => {
    expect(metric(input({ run_text: waveRun().replace("- parallel: 2\n", "") }), "idle_slot_hours")).toMatchObject({ state: "not_applicable" });
    expect(metric(input(), "idle_slot_hours")).toMatchObject({ state: "not_enough_data", reason: expect.stringContaining("not recorded this run's lane states") });
  });
});

describe("reading a run's records (store and files)", () => {
  let tmp: string;
  let store: Store;
  let ws: string;

  beforeEach(() => {
    tmp = mkdtempSync(join(tmpdir(), "run-metrics-"));
    store = new Store({ dataDir: join(tmp, "data") });
    ws = join(tmp, "ws");
    mkdirSync(join(ws, ".supervisor", "automate"), { recursive: true });
  });
  afterEach(() => {
    store.close();
    rmSync(tmp, { recursive: true, force: true });
  });

  const write = (name: string, text: string): void => writeFileSync(join(ws, ".supervisor", "automate", name), text);
  const ev = (kind: string, at: string, payload: Record<string, unknown>): void => void appendEvent(store, kind, { sessionId: null, taskId: null }, payload, at);
  const session = (id: number): void => {
    store.prepare("INSERT INTO sessions (id, agent, status) VALUES (?, 'lw-manager', 'ended')").run(id);
  };

  function seed(): void {
    write(`${RUN}.md`, waveRun());
    for (const [lane, text] of LANES) write(`${RUN}-${lane}.md`, text);
    write(`${RUN}-L1.review-heal-result.md`, result("READY", 0));
    write(`${RUN}-L2.review-heal-result.md`, result("READY", 0));
    write(`${RUN}-L1.launch-pad-result.md`, "not a review result");
    session(7);
    session(8);
    session(9);
    store.prepare("INSERT INTO lane_runs (id, checkout, parent_run_id, coordinator_session, agent, owner_command, linked_at) VALUES (1, ?, ?, 7, 'lw-manager', 'cmd', 't')").run(resolvedPath(ws), RUN);
    // Another checkout's run with the same id: never read.
    store.prepare("INSERT INTO lane_runs (id, checkout, parent_run_id, coordinator_session, agent, owner_command, linked_at) VALUES (2, '/elsewhere', ?, 9, 'lw-manager', 'cmd', 't')").run(RUN);
    // Session 8 is a kernel run session of this run (a resume), found through its launch.
    store.prepare("INSERT INTO event_queue (id, kind, payload_json) VALUES (40, 'message', ?)").run(JSON.stringify({ agent: "lw-manager", automate_run: { kind: "resume", run_id: RUN, checkout: ws } }));
    store.prepare("INSERT INTO work_steps (key, status, result_json) VALUES ('event:40:automate-run', 'done', ?)").run(JSON.stringify({ session_id: 8 }));
    store.prepare("INSERT INTO loomwright_project_crew (workspace_id, manager, set_at) VALUES (1, 'lw-manager', 't')").run();

    // Two wave-build steps: a CI failure, then the PR; a lane-wait step is not a build.
    ev(RUN_STEP_STARTED_EVENT, "2026-12-02T01:00:00.000Z", { step: "s1", run_id: RUN, checkout: ws, command: "bash /x/scripts/automate-wave.sh wave-build run.md" });
    ev(RUN_STEP_ENDED_EVENT, "2026-12-02T02:00:00.000Z", { step: "s1", run_id: RUN, checkout: ws, outcome: "exited", code: 2, last_line: "wave-build: STOPPED — local CI failed (exit 1)" });
    ev(RUN_STEP_STARTED_EVENT, "2026-12-02T03:00:00.000Z", { step: "s2", run_id: RUN, checkout: ws, command: "bash /x/scripts/automate-wave.sh wave-build run.md" });
    ev(RUN_STEP_ENDED_EVENT, "2026-12-02T04:00:00.000Z", { step: "s2", run_id: RUN, checkout: ws, outcome: "exited", code: 0, last_line: "wave-build: opened — PR" });
    ev(RUN_STEP_STARTED_EVENT, "2026-12-02T05:00:00.000Z", { step: "s3", run_id: RUN, checkout: ws, command: "bash /x/scripts/automate-lanes.sh lane-wait run.md" });
    ev(RUN_STEP_STARTED_EVENT, "2026-12-02T05:00:00.000Z", { step: "s4", run_id: RUN, checkout: "/elsewhere", command: "bash /x/scripts/automate-wave.sh wave-build run.md" });

    // L1 asked at 10:30; the owner answered at 11:30 (its card #1 shows the same question).
    ev(LANE_QUESTION_NOTIFIED_EVENT, "2026-12-01T10:30:00.000Z", { lane_run: 1, parent_run_id: RUN, lane: "L1", tool_use_id: "t1", approval_id: 1 });
    ev("lane_answered", "2026-12-01T11:30:00.000Z", { by: "owner", answered_by: { role: "owner", agent: null, mode: null }, lane_run: 1, parent_run_id: RUN, lane: "L1", tool_use_id: "t1" });
    // L2 asked at 12:00; the Manager answered at 12:01.
    ev(LANE_QUESTION_NOTIFIED_EVENT, "2026-12-01T12:00:00.000Z", { lane_run: 1, parent_run_id: RUN, lane: "L2", tool_use_id: "t2" });
    ev("lane_answered", "2026-12-01T12:01:00.000Z", { by: "lw-manager", answered_by: { role: "manager", agent: "lw-manager", mode: "auto" }, lane_run: 1, parent_run_id: RUN, lane: "L2", tool_use_id: "t2" });
    // The other checkout's lane run: never read.
    ev("lane_answered", "2026-12-01T13:00:00.000Z", { by: "owner", lane_run: 2, parent_run_id: RUN, lane: "L1", tool_use_id: "x", asked_at: "2026-12-01T09:00:00Z" });
    const approval = (id: number, payload: Record<string, unknown>, requested: string, decided: string | null, by: string | null, status: string, requester: number | null = null): void => {
      store
        .prepare("INSERT INTO approvals (id, requesting_agent, requesting_session, action, payload_json, requested_at, status, decided_by, decided_at) VALUES (?, 'lw-manager', ?, 'a', ?, ?, ?, ?, ?)")
        .run(id, requester, JSON.stringify(payload), requested, status, by, decided);
    };
    approval(1, { lane: "L1", lane_run: 1, parent_run_id: RUN, tool_use_id: "t1" }, "2026-12-01T10:31:00.000Z", "2026-12-01T11:30:00.000Z", "kernel", "denied");
    // The coordinator's own question (found through its session), answered by the owner in 30 min.
    approval(2, { kind: "owner_question" }, "2026-12-01T14:00:00.000Z", "2026-12-01T14:30:00.000Z", "owner", "approved", 8);
    // A kernel card about the run, withdrawn: no one's wait.
    approval(3, { run_id: RUN, checkout: ws }, "2026-12-01T15:00:00.000Z", "2026-12-01T16:00:00.000Z", "kernel", "denied");
    // A card still open.
    approval(4, { run_id: RUN, checkout: ws }, "2026-12-03T09:00:00.000Z", null, null, "pending");

    store.prepare("INSERT INTO lane_usage (key, lane_run, lane, source, model, counted_tokens, partial, recorded_at) VALUES ('k1', 1, 'L1', 'lane', 'm', 3000000, 0, '2026-12-01T11:00:00.000Z'), ('k2', 2, 'L1', 'lane', 'm', 999, 0, '2026-12-01T11:00:00.000Z')").run();
    store.prepare("INSERT INTO budget (day, session_id, model, input_tokens, recorded_at) VALUES ('2026-12-01', 8, 'm', 1000000, '2026-12-02T09:00:00.000Z'), ('2026-12-01', 9, 'm', 5, '2026-12-02T09:00:00.000Z')").run();

    ev(LANE_STATES_EVENT, "2026-12-03T08:00:00.000Z", { lane_run: 1, parent_run_id: RUN, run_status: "running", lanes: { L1: "removed", L2: "removed", L3: "running" }, waves: {} });
    ev(LANE_STATES_EVENT, "2026-12-03T09:00:00.000Z", { lane_run: 1, parent_run_id: RUN, run_status: "running", lanes: { L1: "removed", L2: "removed", L3: "awaiting_merge" }, waves: {} });
  }

  it("reads this checkout's run only: its files, steps, questions, tokens and lane states", () => {
    seed();
    const read = readRunMetrics(store, ws, RUN, NOW);
    if (!read.ok) throw new Error(read.message);
    const by = new Map(read.metrics.metrics.map((m) => [m.key, m]));
    expect(read.metrics).toMatchObject({ run_id: RUN, shape: "wave", parallel: 2 });
    expect(by.get("items_per_day")).toMatchObject({ state: "ok", value: 1 });
    expect(by.get("hours_per_item")).toMatchObject({ state: "ok", value: 25 });
    expect(by.get("first_pass_waves")).toMatchObject({ state: "ok", value: 0, text: "0 of 1 wave built on the first try" });
    expect(by.get("first_pass_lanes")).toMatchObject({ state: "ok", value: 0.5 });
    // Owner waits: L1's 60 min (its card #1 the same question) + the coordinator's 30 min = 90 min over 2 done items.
    expect(by.get("owner_minutes_per_item")).toMatchObject({
      state: "ok",
      value: 45,
      notes: ["2 questions the owner answered waited 1.5 h in all.", "1 question the Manager answered is not counted.", "1 question still waits (1.0 h so far, not counted)."],
      window: { from: "2026-12-01T10:30:00.000Z" },
    });
    expect(by.get("tokens_per_item")).toMatchObject({ state: "ok", value: 2_000_000, window: { from: "2026-12-01T11:00:00.000Z", to: "2026-12-02T09:00:00.000Z" } });
    // 2 slots: 1 running 08:00–09:00 (1 idle), none running 09:00–10:00 (2 idle).
    expect(by.get("idle_slot_hours")).toMatchObject({ state: "ok", value: 3, text: "3.0 of 4.0 slot-hours idle (75%)" });
  });

  it("refuses a bad run id and a run that is not in the checkout, reading nothing else", () => {
    expect(readRunMetrics(store, ws, "../x", NOW)).toMatchObject({ ok: false, error: "invalid_input" });
    expect(readRunMetrics(store, ws, RUN, NOW)).toMatchObject({ ok: false, error: "not_found" });
    write(`${RUN}.md`, "not a run file");
    expect(readRunMetrics(store, ws, RUN, NOW)).toMatchObject({ ok: false, error: "not_found" });
  });

  it("reads a run kept on the meta branch when the checkout has none", () => {
    const files = new Map([
      [`.supervisor/automate/${RUN}.md`, waveRun()],
      [`.supervisor/automate/${RUN}-L1.md`, LANES.get("L1") as string],
      [`.supervisor/automate/${RUN}-L1.review-heal-result.md`, result("READY", 0)],
    ]);
    const meta = {
      ok: true as const,
      meta: {
        branch: "loomwright-meta",
        ref: "refs/heads/loomwright-meta",
        commit: "c0ffee",
        automate: [...files].map(([path, text]) => ({ path, id: path, size: text.length })),
        planDocs: [],
        requirements: [],
        read: (ids: readonly string[]) => new Map(ids.map((id) => [id, files.get(id) as string])),
      },
    };
    const read = readRunMetrics(store, ws, RUN, NOW, meta);
    if (!read.ok) throw new Error(read.message);
    expect(read.metrics.metrics.find((m) => m.key === "first_pass_lanes")).toMatchObject({ state: "ok", value: 1, text: "1 of 1 lane PR ready after one review pass with no fixes" });
  });
});

describe("GET /loomwright/workspaces/:id/automate-runs/:run_id/metrics", () => {
  let tmp: string;
  let store: Store;
  let unregister: () => void;
  let id: number;
  let ws: string;
  const handler = loomwrightPart.routes.find((r) => r.method === "GET" && r.path === "/loomwright/workspaces/:id/automate-runs/:run_id/metrics")?.handler;

  beforeEach(() => {
    tmp = mkdtempSync(join(tmpdir(), "run-metrics-route-"));
    store = new Store({ dataDir: join(tmp, "data") });
    ws = join(tmp, "ws");
    mkdirSync(join(ws, ".supervisor", "automate"), { recursive: true });
    execFileSync("git", ["init", "-q", ws]);
    execFileSync("git", ["-C", ws, "remote", "add", "origin", "https://github.com/acme/widgets.git"]);
    id = store.prepare("INSERT INTO saved_workspaces (path, repo, added_at, last_used_at) VALUES (?, 'acme/widgets', 't', 't') RETURNING id").pluck().get(ws) as number;
    const contract = { plugin_name: "loomwright", plugin_version: "18.3.0", contract_schema_version: 1, agents: [], commands: [], skills: [], result_schemas: [], hooks: [], host_switch: { env: "LOOMWRIGHT_HOST_MODE", state_dir_env: "LOOMWRIGHT_HOST_STATE_DIR", effect: "e" } };
    unregister = registerLoomwrightCockpit(store, {
      now: () => NOW,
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
    rmSync(tmp, { recursive: true, force: true });
  });

  const ask = (runId: string) => (handler as NonNullable<typeof handler>)({ params: { id: String(id), run_id: runId }, query: {}, body: undefined, store, now: () => NOW });

  it("answers the run's figures, 404 for no such run and 400 for a bad id, writing nothing", async () => {
    writeFileSync(join(ws, ".supervisor", "automate", `${RUN}.md`), waveRun());
    const before = store.prepare("SELECT (SELECT COUNT(*) FROM events) + (SELECT COUNT(*) FROM approvals)").pluck().get();
    const found = await ask(RUN);
    expect(found.status).toBe(200);
    expect(found.body).toMatchObject({ workspace_id: id, run_id: RUN, shape: "wave", parallel: 2, computed_at: NOW.toISOString() });
    const keys = (found.body as { metrics: { key: string; state: string }[] }).metrics.map((m) => [m.key, m.state]);
    expect(keys).toEqual([
      ["items_per_day", "ok"],
      ["hours_per_item", "not_enough_data"],
      ["first_pass_waves", "not_enough_data"],
      ["first_pass_lanes", "not_enough_data"],
      ["owner_minutes_per_item", "not_enough_data"],
      ["tokens_per_item", "not_enough_data"],
      ["idle_slot_hours", "not_enough_data"],
    ]);
    expect(await ask("automate-2000-01-01-000000")).toMatchObject({ status: 404, body: { error: "not_found" } });
    expect(await ask("../x")).toMatchObject({ status: 400, body: { error: "invalid_input" } });
    expect(store.prepare("SELECT (SELECT COUNT(*) FROM events) + (SELECT COUNT(*) FROM approvals)").pluck().get()).toBe(before);
  });
});
