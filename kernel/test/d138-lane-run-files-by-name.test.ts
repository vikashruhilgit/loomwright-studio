// D138: a lane's own run file is never a run to resume, by Loomwright's own resume rule (`_resume_lane_skip`,
// `automate-helpers.d/resume.sh`, 18.28.0), even once its parent's `.lanes` table no longer names it.
//
// Live case (2026-12-17, before the 21-item run): the retired run automate-2026-12-09-005520's lane files L21 and L22
// read `## Status: paused` (awaiting merge) beside their parent. Loomwright's resume skips them; Studio listed them as
// paused runs a new run "may resume", and the owner read that as something blocking the start.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { laneByName, pausedRuns, readRunState, summarizeRuns, titleRunIdOf } from "../src/automate/run-state.js";

let checkout: string;

beforeEach(() => {
  checkout = mkdtempSync(join(tmpdir(), "d138-lanes-"));
  mkdirSync(join(checkout, ".supervisor", "automate"), { recursive: true });
});

afterEach(() => {
  rmSync(checkout, { recursive: true, force: true });
});

function put(name: string, text: string): void {
  writeFileSync(join(checkout, ".supervisor", "automate", name), text);
}

/** A lane run file as Loomwright 18.28.0's `lane-convert-ready` leaves it beside its parent (the L21/L22 shape). */
function laneFile(parent: string, n: number): string {
  return [
    `# Automate Run: ${parent}-L${n} — .supervisor/requirements/item-${n}.md`,
    "## Status: paused",
    "## Source",
    "- backlog .supervisor/lane-backlog.md",
    "## Current",
    `- item: .supervisor/requirements/item-${n}.md | status: awaiting_merge | pr: https://github.com/o/r/pull/12${n} | branch: lane-${n}`,
    "- pause_reason: awaiting_merge",
    "",
  ].join("\n");
}

function read() {
  const r = readRunState(checkout, { ps: () => undefined, nowMs: Date.parse("2026-12-17T14:00:00Z") });
  if (!r.ok) throw new Error(`unreadable: ${r.reason}`);
  return r;
}

describe("D138: engine lane run files are their parent's", () => {
  it("ties the live case's L21 and L22 to their done parent, so no paused run is listed", () => {
    put("automate-2026-12-09-005520.md", "# Automate Run: automate-2026-12-09-005520 — all open items\n## Status: done\n");
    put("automate-2026-12-09-005520-L21.md", laneFile("automate-2026-12-09-005520", 21));
    put("automate-2026-12-09-005520-L22.md", laneFile("automate-2026-12-09-005520", 22));
    const state = read();
    // D154: tied to a done parent, they leave the read altogether (`withoutSettledLanes`).
    expect(state.runs.map((r) => r.run_id)).toEqual(["automate-2026-12-09-005520"]);
    expect(pausedRuns(state)).toEqual([]);
    expect(summarizeRuns(state).parked).toEqual([]);
  });

  it("ties a lane file to its parent while the parent is paused", () => {
    put("automate-2026-12-09-005520.md", "# Automate Run: automate-2026-12-09-005520 — all open items\n## Status: paused\n");
    put("automate-2026-12-09-005520-L21.md", laneFile("automate-2026-12-09-005520", 21));
    const state = read();
    expect(state.runs.find((r) => r.run_id === "automate-2026-12-09-005520-L21")?.lane_of).toEqual({ parent_run_id: "automate-2026-12-09-005520", lane: "L21" });
    expect(pausedRuns(state).map((r) => r.run_id)).toEqual(["automate-2026-12-09-005520"]);
  });

  it("skips an engine-minted lane id even with no parent file beside it", () => {
    put("automate-2026-10-15-163325-L5.md", laneFile("automate-2026-10-15-163325", 5));
    expect(pausedRuns(read())).toEqual([]);
  });

  it("skips a hand-named lane only when its parent's run file is in the folder", () => {
    put("nightly-L3.md", "# Automate Run: nightly-L3\n## Status: paused\n");
    expect(pausedRuns(read()).map((r) => r.run_id)).toEqual(["nightly-L3"]);
    put("nightly.md", "# Automate Run: nightly\n## Status: done\n");
    expect(pausedRuns(read())).toEqual([]);
  });

  it("keeps this checkout's own lane run (named by .supervisor/lane.json) resumable", () => {
    put("automate-2026-12-09-005520-L21.md", laneFile("automate-2026-12-09-005520", 21));
    writeFileSync(join(checkout, ".supervisor", "lane.json"), JSON.stringify({ run_id: "automate-2026-12-09-005520-L21" }));
    expect(pausedRuns(read()).map((r) => r.run_id)).toEqual(["automate-2026-12-09-005520-L21"]);
  });

  it("fails closed on a lane.json that is there but can't be parsed (review of #522)", () => {
    put("automate-2026-12-09-005520-L21.md", laneFile("automate-2026-12-09-005520", 21));
    writeFileSync(join(checkout, ".supervisor", "lane.json"), '{"run_id": "automate-2026-12');
    expect(readRunState(checkout, { ps: () => undefined })).toEqual({ ok: false, reason: "run_state_unreadable" });
  });

  it("reads the lane id from the title, as Loomwright does, not the file name", () => {
    expect(titleRunIdOf({ run_id: "x", title: "automate-2026-12-09-005520-L21 — item" })).toBe("automate-2026-12-09-005520-L21");
    expect(titleRunIdOf({ run_id: "x", title: "" })).toBe("x");
    expect(laneByName("automate-2026-12-09-005520-L21", new Set())).toEqual({ parent_run_id: "automate-2026-12-09-005520", lane: "L21" });
    expect(laneByName("automate-2026-12-09-005520", new Set())).toBeUndefined();
    expect(laneByName("run-L", new Set(["run"]))).toBeUndefined();
  });
});
