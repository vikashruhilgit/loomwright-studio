// D154: a lane's own run file whose parent run is over (done, or retired) is never a run, so it never makes the
// workspace "Running now".
//
// Live case (2026-12-18): the loomwright-studio project's overview read "Running now · Lanes L2 L9". Nothing ran.
// `automate-2026-10-20-112616-L2.md` and `automate-2026-11-01-042119-L9.md` sit beside their parents in the Studio
// checkout and still read `## Status: running` (each lane ended without its done stamp); both parents read
// `## Status: done`, neither lane has a `.lanes` row or a process. Every reader that counted `running` called the
// workspace live.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { readActiveRunState, recordRunRetired } from "../src/automate/retired-runs.js";
import { pausedRuns, readRunState, summarizeRuns } from "../src/automate/run-state.js";
import { workspaceRunningOf } from "../src/loomwright/catalogue.js";
import { Store } from "../src/store/store.js";

let tmp: string;
let checkout: string;
let store: Store;

beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), "d154-lanes-"));
  checkout = join(tmp, "checkout");
  mkdirSync(join(checkout, ".supervisor", "automate"), { recursive: true });
  store = new Store({ dataDir: join(tmp, "data") });
});

afterEach(() => {
  store.close();
  rmSync(tmp, { recursive: true, force: true });
});

function put(name: string, text: string): void {
  writeFileSync(join(checkout, ".supervisor", "automate", name), text);
}

function parent(id: string, status: "done" | "running" | "paused"): string {
  return `# Automate Run: ${id} — all open items\n## Status: ${status}\n`;
}

/** The live L9 file's head, as it reads in the Studio checkout: a lane that never reached its done stamp. */
function staleLane(id: string, item: string): string {
  return [
    `# Automate Run: ${id} — ${item}`,
    "## Status: running",
    "## Source",
    "- backlog .supervisor/lane-backlog.md",
    "## Current",
    `- item: ${item} | status: running | pr: null | branch: null`,
    "- pause_reason: null",
    "",
  ].join("\n");
}

const L2 = "automate-2026-10-20-112616-L2";
const L9 = "automate-2026-11-01-042119-L9";

function liveCase(): void {
  put("automate-2026-10-20-112616.md", parent("automate-2026-10-20-112616", "done"));
  put(`${L2}.md`, staleLane(L2, ".supervisor/requirements/phase-4/2026-10-20-111606-no-test-run-posts-a-real-notification.md"));
  put("automate-2026-11-01-042119.md", parent("automate-2026-11-01-042119", "done"));
  put(`${L9}.md`, staleLane(L9, ".supervisor/requirements/phase-7/2026-11-01-090019-phase-7-exit-live-re-run.md"));
}

function read() {
  const r = readRunState(checkout, { ps: () => undefined, nowMs: Date.parse("2026-12-18T19:00:00Z") });
  if (!r.ok) throw new Error(`unreadable: ${r.reason}`);
  return r;
}

describe("D154: a settled run's lane files are not running", () => {
  it("the live case: L2 and L9 under done parents leave the workspace idle, with no run ids", () => {
    liveCase();
    const state = read();
    expect(state.runs.map((r) => r.run_id)).not.toContain(L2);
    expect(state.runs.map((r) => r.run_id)).not.toContain(L9);
    expect(summarizeRuns(state).state).toBe("idle");
    expect(pausedRuns(state)).toEqual([]);
    expect(workspaceRunningOf(store, checkout).loomwright).toEqual({ state: "idle", run_ids: [] });
  });

  it("keeps a lane file whose parent is still running: that run is live", () => {
    put("automate-2026-12-17-202218.md", parent("automate-2026-12-17-202218", "running"));
    put("automate-2026-12-17-202218-L3.md", staleLane("automate-2026-12-17-202218-L3", ".supervisor/requirements/x.md"));
    const running = workspaceRunningOf(store, checkout).loomwright;
    expect("state" in running && running.state).toBe("live");
    expect("run_ids" in running && [...running.run_ids].sort()).toEqual(["automate-2026-12-17-202218", "automate-2026-12-17-202218-L3"]);
  });

  it("keeps a lane file whose parent is not in the folder: nothing says that run is over", () => {
    put(`${L9}.md`, staleLane(L9, ".supervisor/requirements/x.md"));
    expect(read().runs.map((r) => r.run_id)).toEqual([L9]);
  });

  it("drops a lane file once its paused parent is retired", () => {
    put("automate-2026-12-09-005520.md", parent("automate-2026-12-09-005520", "paused"));
    put("automate-2026-12-09-005520-L4.md", staleLane("automate-2026-12-09-005520-L4", ".supervisor/requirements/x.md"));
    expect(readActiveRunState(store, checkout).ok && workspaceRunningOf(store, checkout).loomwright).toEqual({ state: "live", run_ids: ["automate-2026-12-09-005520-L4"] });
    recordRunRetired(store, { checkout, run_id: "automate-2026-12-09-005520", items: [] }, "2026-12-18T19:00:00Z");
    expect(workspaceRunningOf(store, checkout).loomwright).toEqual({ state: "idle", run_ids: [] });
  });
});
