// @vitest-environment jsdom
// D121: a run's speed figures on its page: each figure with its source and window as the kernel words them, a refused
// figure as "Not enough data" or "Doesn't apply" with the kernel's reason, and a read that fails says so.
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { LoomwrightRunMetric, LoomwrightRunMetricsResponse } from "../../api/contract";
import { fakeBridge, ok } from "../../store/fake-bridge";
import { RUN_METRIC_LABELS, RunMetrics, figureText, windowText } from "./RunMetrics";

afterEach(cleanup);

const RUN = "automate-2026-12-09-005520";
const figure: LoomwrightRunMetric = { key: "items_per_day", state: "ok", value: 2.3, text: "2.3 items a day (19 of 42 done in 8.3 days)", notes: ["Counted to now."], source: "the run file", window: { from: "2026-12-08T19:26:01Z", to: "2026-12-17T02:41:00Z" } };
const refused: LoomwrightRunMetric = { key: "idle_slot_hours", state: "not_enough_data", reason: "Studio has not recorded this run's lane states", source: "lane states", window: null };
const na: LoomwrightRunMetric = { key: "first_pass_waves", state: "not_applicable", reason: "a per-PR run builds no wave", source: "wave steps", window: null };

describe("figureText and windowText", () => {
  it("says the figure, or why there is none, and the window when there is one", () => {
    expect(figureText(figure)).toBe("2.3 items a day (19 of 42 done in 8.3 days)");
    expect(figureText(refused)).toBe("Not enough data: Studio has not recorded this run's lane states.");
    expect(figureText(na)).toBe("Doesn't apply: a per-PR run builds no wave.");
    expect(windowText(figure)).toMatch(/^\d\d:\d\d, \d+ Dec to \d\d:\d\d, \d+ Dec$/);
    expect(windowText(refused)).toBeNull();
  });

  it("names every figure the kernel sends", () => {
    expect(Object.keys(RUN_METRIC_LABELS)).toEqual(["items_per_day", "hours_per_item", "first_pass_waves", "first_pass_lanes", "owner_minutes_per_item", "tokens_per_item", "idle_slot_hours"]);
  });
});

describe("RunMetrics", () => {
  it("shows each figure with its notes, source and window, in the kernel's order", async () => {
    const fake = fakeBridge();
    const body: LoomwrightRunMetricsResponse = { workspace_id: 1, run_id: RUN, shape: "wave", parallel: 3, computed_at: "2026-12-17T02:41:00Z", metrics: [figure, na, refused] };
    fake.route("GET /loomwright/workspaces/:id/automate-runs/:run_id/metrics", () => ok(body));
    render(<RunMetrics api={fake.bridge} workspace={1} runId={RUN} />);
    const rows = await screen.findAllByTestId("loomwright-run-metric");
    expect(rows.map((r) => [r.dataset.key, r.dataset.state])).toEqual([
      ["items_per_day", "ok"],
      ["first_pass_waves", "not_applicable"],
      ["idle_slot_hours", "not_enough_data"],
    ]);
    expect(rows[0]?.textContent).toContain("Items per day 2.3 items a day (19 of 42 done in 8.3 days) Counted to now. From the run file, ");
    expect(rows[2]?.textContent).toBe("Idle lane slots Not enough data: Studio has not recorded this run's lane states. From lane states.");
    expect(fake.requestsTo("GET /loomwright/workspaces/:id/automate-runs/:run_id/metrics").map((r) => r.req.params)).toEqual([{ id: 1, run_id: RUN }]);
  });

  it("says when the figures can't be read", async () => {
    const fake = fakeBridge();
    render(<RunMetrics api={fake.bridge} workspace={1} runId={RUN} />);
    expect((await screen.findByText(/^This run's figures can't be read: /)).getAttribute("data-testid")).toBe("loomwright-run-metrics-state");
  });
});
