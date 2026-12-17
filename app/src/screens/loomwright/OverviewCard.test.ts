// D131: the overview card's pure helpers: a report's plain name, a run id's title, a lane id's parts, and how the
// card folds the reports (signals, failures and runs get a line; quiet ones group by age; never-run ones follow).
import { describe, expect, it } from "vitest";
import { laneOf, plainReportName, reportGroups, runTitle, timeText } from "./model";
import { report, signal } from "./test-fixtures";

describe("plainReportName", () => {
  it("reads a kernel report name as words", () => {
    expect(plainReportName("automation-profile.get")).toBe("Automation profile");
    expect(plainReportName("feature-scorecard")).toBe("Feature scorecard");
    expect(plainReportName("backlog")).toBe("Backlog");
    expect(plainReportName("setup-status")).toBe("Setup status");
    expect(plainReportName("machine_health")).toBe("Machine health");
  });
  it("keeps a name with no words as it came", () => {
    expect(plainReportName("--")).toBe("--");
  });
});

describe("runTitle", () => {
  it("reads an /automate run id as a title and its local start", () => {
    const t = runTitle("automate-2026-12-17-202218");
    expect(t.title).toBe("Automate run");
    expect(t.started).toBe(timeText(new Date(2026, 11, 17, 20, 22, 18).toISOString()));
    expect(runTitle("wave-build-2026-01-02-030405").title).toBe("Wave build run");
  });
  it("keeps any other id as its own title, with no start", () => {
    expect(runTitle("automate-9")).toEqual({ title: "automate-9", started: null });
    expect(runTitle("automate-2026-13-40-990000")).toEqual({ title: "Automate run", started: null });
    expect(runTitle("automate-2026-12-17-202299")).toEqual({ title: "Automate run", started: null });
  });
});

describe("laneOf", () => {
  it("splits a lane id into its run and its lane", () => {
    expect(laneOf("automate-2026-12-17-202218-L3")).toEqual({ run: "automate-2026-12-17-202218", lane: "L3" });
    expect(laneOf("automate-9")).toBeNull();
  });
});

describe("reportGroups", () => {
  it("gives signals, failures, stale bodies and runs a line; groups the quiet ones by age; lists the never-run", () => {
    const reports = [
      report("backlog", { age_seconds: 4 * 86_400 }),
      report("janitor", { age_seconds: 4 * 86_400 }),
      report("curation-status", { age_seconds: 4 * 86_400 + 30 }),
      report("automation-profile.get", { age_seconds: 3600 }),
      report("setup-status", { status: null, has_result: false, finished_at: null, age_seconds: null }),
      report("loop-evidence", { status: "failed", reason: "exit 1", has_result: false }),
      report("machine-load", { stale: true, status: "failed", reason: "exit 2", has_result: true }),
      report("machine-health", { running: true }),
    ];
    const groups = reportGroups(reports, [signal("a", { report: "backlog" })]);
    expect(groups.surfaced.map((r) => r.report)).toEqual(["backlog", "loop-evidence", "machine-load", "machine-health"]);
    expect(groups.never.map((r) => r.report)).toEqual(["setup-status"]);
    expect(groups.quiet.map((g) => [g.age, g.reports.map((r) => r.report)])).toEqual([
      ["1 h ago", ["automation-profile.get"]],
      ["4 d ago", ["janitor", "curation-status"]],
    ]);
  });
});
