// @vitest-environment jsdom
// "How Loomwright is doing" (D286): the page only draws the kernel's view. These pin that nothing unknown reads as 0,
// that a verdict is never made from several projects, that opening it starts nothing, and that what Loomwright has no
// report for says so.
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { LoomwrightDoingFeature, LoomwrightDoingFeaturePart, LoomwrightDoingProject, LoomwrightDoingResponse, LoomwrightDoingTotals } from "../../api/contract";
import { createCommandRegistry } from "../../commands/registry";
import { fakeBridge, ok } from "../../store/fake-bridge";
import type { FakeBridge } from "../../store/fake-bridge";
import { costText, summaryOf, verdictsOf } from "./doing-model";
import { LoomwrightScreen } from "./LoomwrightScreen";
import { AT, refused, row } from "./test-fixtures";

const project = (id: number, over: Partial<LoomwrightDoingProject> = {}): LoomwrightDoingProject => ({
  workspace_id: id,
  path: `/code/p${id}`,
  repo: `acme/p${id}`,
  plugin_version: "19.4.0",
  problem: null,
  is_loomwright: false,
  reports: ["feature-scorecard", "loop-evidence"].map((report) => ({ report, declared: true, running: false, read_at: AT, result: "ok" as const, reason: null, stale: false, plugin_version: "19.4.0" })),
  plain_verdicts: true,
  new_reports: [],
  ...over,
});
const part = (id: number, over: Partial<LoomwrightDoingFeaturePart> = {}): LoomwrightDoingFeaturePart => ({
  workspace_id: id,
  state: "on",
  state_reason: null,
  runs_when: null,
  activity: "ran",
  problem: null,
  runs_on_record: 40,
  ran: 30,
  caught: 6,
  cost: null,
  last_used: "2026-12-05T10:00:00Z",
  verdict: { value: "helping", runs: 30, caught: 6, reason: "It caught something in 6 of 30 runs." },
  months: [{ month: "2026-12", ran: 30, caught: 6 }],
  counted_in: null,
  ...over,
});
const feature = (id: string, over: Partial<LoomwrightDoingFeature> = {}): LoomwrightDoingFeature => ({
  id,
  name: null,
  about: null,
  parts: [part(1)],
  together: { activity: "ran", ran: 30, caught: 6, last_used: "2026-12-05T10:00:00Z" },
  apart: null,
  ...over,
});
const totals = (id: number, over: Partial<LoomwrightDoingTotals> = {}): LoomwrightDoingTotals => ({
  workspace_id: id,
  runs: 140,
  merged: { yes: 105, known: 106 },
  clean: { yes: 25, known: 93 },
  lasting: { yes: 12, known: 105 },
  lasting_too_soon: 5,
  one_round: { yes: 71, known: 83 },
  cost_known: 0,
  notes: [],
  ...over,
});
const view = (over: Partial<LoomwrightDoingResponse> = {}): LoomwrightDoingResponse => ({ projects: [project(1)], workspace: null, totals: [totals(1)], features: [feature("risk_check", { name: "Risk check", about: "Marks risky changes." })], rules: [], steps: [], reviewers: [], misses: [], rounds: [], trials: [], ...over });

function kernel(answer: LoomwrightDoingResponse | (() => ReturnType<typeof refused>)): FakeBridge {
  const fake = fakeBridge();
  fake.route("GET /loomwright/overview", () => ok({ workspaces: [row(1)] }));
  fake.route("GET /loomwright/doing", () => (typeof answer === "function" ? answer() : ok(answer)));
  fake.route("GET /loomwright/doing/ask", () => ok({ sends: null, running: null, opinion: null, failed: null }));
  fake.route("POST /loomwright/workspaces/:id/refresh", (req) => ok({ workspace_id: Number(req.params?.id), started: [], joined: [], skipped: [] }));
  return fake;
}
async function open(answer: Parameters<typeof kernel>[0], hash = "#/loomwright/doing"): Promise<FakeBridge> {
  window.location.hash = hash;
  const fake = kernel(answer);
  render(<LoomwrightScreen api={fake.bridge} registry={createCommandRegistry()} pollMs={10_000} />);
  await waitFor(() => expect(screen.queryByTestId("doing-loading")).toBeNull());
  return fake;
}
const rowOf = (id: string): HTMLElement => screen.getAllByTestId("doing-feature").find((r) => r.dataset.id === id) as HTMLElement;

// The screen adds the year to a date that isn't this year's, so every test runs with `Date` pinned to one instant near
// the fixtures. Only `Date` is faked: the real timers that `waitFor` and `findBy*` use keep running.
const NOW = new Date(2026, 11, 17, 12, 0);

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  window.location.hash = "";
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  window.location.hash = "";
});

describe("getting there", () => {
  it("opens from a button on the Loomwright page, at its own address, and reads stored results only", async () => {
    const fake = kernel(view());
    window.location.hash = "#/loomwright";
    render(<LoomwrightScreen api={fake.bridge} registry={createCommandRegistry()} pollMs={10_000} />);
    fireEvent.click(await screen.findByRole("button", { name: "How Loomwright is doing" }));
    expect(window.location.hash).toBe("#/loomwright/doing");
    expect(await screen.findByRole("heading", { name: "How Loomwright is doing" })).toBeTruthy();
    await screen.findByTestId("doing-scorecard");
    expect(fake.requests.filter((r) => r.req.method !== "GET")).toEqual([]);
  });

  it("keeps the project in the address, and asks the kernel for that project", async () => {
    const fake = await open(view({ projects: [project(1), project(2)] }));
    fireEvent.change(screen.getByLabelText("Project"), { target: { value: "2" } });
    expect(window.location.hash).toBe("#/loomwright/doing?project=2");
    await waitFor(() => expect(fake.requests.some((r) => r.req.path === "/loomwright/doing" && (r.req.query as { workspace?: string } | undefined)?.workspace === "2")).toBe(true));
  });

  it("says a project is gone, with a way back to all of them", async () => {
    await open(() => refused(404, "not_found", "no saved workspace"), "#/loomwright/doing?project=9");
    expect((await screen.findByTestId("doing-gone")).textContent).toContain("no longer saved");
    expect(screen.getByRole("link", { name: "Show all projects" }).getAttribute("href")).toBe("#/loomwright/doing");
  });
});

describe("the top figures", () => {
  it("shows one project's figures with what isn't known", async () => {
    await open(view());
    expect(screen.getByTestId("doing-merged").textContent).toBe("Merged105 of 106 known140 runs in all, 34 not known");
    expect(screen.getByTestId("doing-clean").textContent).toContain("47 not known");
    expect(screen.getByTestId("doing-lasting").textContent).toContain("5 too new to say, 30 not known or not merged");
    expect(screen.getByTestId("doing-rounds").textContent).toBe("Review rounds1 or none, in 71 of 83 runsCost: not reported");
  });

  it("never adds two projects' figures: each has its own line", async () => {
    await open(view({ projects: [project(1), project(2)], totals: [totals(1), totals(2, { runs: 3, merged: { yes: 0, known: 0 } })] }));
    const table = screen.getByTestId("doing-totals-apart");
    expect(within(table).getAllByRole("row")).toHaveLength(3);
    expect(table.textContent).not.toContain("143");
    expect(within(table).getAllByRole("row")[2]?.textContent).toContain("p23Not known");
  });

  it("says there is no data, never 0, when the report found no runs", async () => {
    await open(view({ totals: [totals(1, { runs: 0, notes: ["no run files here"] })] }));
    expect(screen.getByTestId("doing-merged").textContent).toBe("MergedNo data yet");
    expect(screen.getByTestId("doing-totals-none").textContent).toContain("found no finished runs in this project's copy");
    expect(screen.getByText("no run files here")).toBeTruthy();
  });
});

describe("the feature scorecard", () => {
  it("shows a feature Studio has never heard of, by its id", async () => {
    await open(view({ features: [feature("brand_new_thing")] }));
    expect(rowOf("brand_new_thing").textContent).toContain("Brand new thing");
  });

  it("gives did not run, off, no data and not recorded their own words, never 0", async () => {
    const none = (id: string, activity: LoomwrightDoingFeaturePart["activity"], state: LoomwrightDoingFeaturePart["state"] = "on"): LoomwrightDoingFeature =>
      feature(id, { parts: [part(1, { activity, state, ran: null, caught: null, last_used: null, verdict: { value: "not_enough_data", runs: 0, caught: 0, reason: null } })], together: { activity, ran: null, caught: null, last_used: null } });
    await open(view({ features: [none("never", "never_ran"), none("off", "never_ran", "off"), none("empty", "no_data"), none("unwritten", "not_recorded"), none("broken", "unreadable")] }));
    const cells = (id: string): (string | null)[] => within(rowOf(id)).getAllByRole("cell").map((c) => c.textContent);
    expect(cells("never")[0]).toBe("Never ran");
    expect(cells("off")).toEqual(["Off", "Off", "Never", "Switched off"]);
    expect(cells("empty")[0]).toBe("No data yet");
    expect(cells("unwritten")[0]).toBe("Not recorded");
    expect(cells("broken")[0]).toBe("Can't be read");
    for (const r of screen.getAllByTestId("doing-feature")) expect(r.textContent).not.toMatch(/\b0\b/);
  });

  it("opens to its results by project and over time", async () => {
    await open(view());
    const button = screen.getByRole("button", { name: "Risk check" });
    expect(button.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(button);
    expect(button.getAttribute("aria-expanded")).toBe("true");
    const more = screen.getByTestId("doing-feature-more");
    expect(more.textContent).toContain("It caught something in 6 of 30 runs.");
    expect(more.textContent).toContain("30 of 40 on record");
    expect(more.textContent).toContain("Not reported");
    expect(within(more).getByRole("rowheader", { name: "December 2026" })).toBeTruthy();
  });

  it("keeps two projects' different verdicts apart, each with its project", async () => {
    const f = feature("x", { parts: [part(1), part(2, { verdict: { value: "not_helping", runs: 20, caught: 0, reason: null } })] });
    await open(view({ projects: [project(1), project(2)], features: [f] }));
    const cell = within(rowOf("x")).getAllByRole("cell")[3] as HTMLElement;
    expect(cell.textContent).toBe("Helpingp1Not helpingp2");
    expect(screen.getByTestId("doing-summary").textContent).toBe("1 different by project");
  });

  it("shows projects apart, and says why, when Loomwright names no runs", async () => {
    const f = feature("x", { together: null, apart: "no_run_ids", parts: [part(1), part(2, { ran: 4, caught: 1 })] });
    await open(view({ projects: [project(1), project(2)], features: [f] }));
    expect(screen.getAllByTestId("doing-part").map((r) => r.textContent)).toEqual([expect.stringContaining("p1306"), expect.stringContaining("p241")]);
    expect(screen.getByTestId("doing-apart").textContent).toContain("could count a run twice");
  });

  it("gives Loomwright's reason in the row of a feature it doesn't judge", async () => {
    const reason = "It sorts changes by risk, and marking one is not catching a problem.";
    const f = feature("risk_check");
    await open(view({ features: [{ ...f, parts: f.parts.map((p) => ({ ...p, verdict: { value: null, runs: 9, caught: 3, reason } })) }] }));
    expect(rowOf("risk_check").textContent).toContain(`No verdict${reason}`);
  });

  it("shows an older Loomwright's counts with no verdict, and names the version", async () => {
    const f = feature("ground_truth", { parts: [part(1, { state: null, verdict: null, months: null })] });
    await open(view({ projects: [project(1, { plain_verdicts: false, plugin_version: "19.3.0", reports: project(1).reports.map((r) => ({ ...r, plugin_version: "19.3.0" })) })], features: [f] }));
    expect(screen.getByTestId("doing-counts-only").textContent).toContain("Loomwright 19.3.0 gives counts but no verdicts");
    expect(within(rowOf("ground_truth")).getAllByRole("cell").map((c) => c.textContent)).toEqual(["30", "6", "5 Dec", "Not given"]);
  });

  it("does not call a count a catch when Loomwright doesn't judge the feature", () => {
    const f = feature("x", { parts: [part(1, { verdict: { value: null, runs: 30, caught: 6, reason: null } })] });
    expect(verdictsOf(f).map((v) => v.text)).toEqual(["No verdict"]);
    expect(summaryOf([f])).toBe("1 with no verdict");
  });

  it("says a cost in words, and never an estimate as a cost", () => {
    expect(costText(null)).toBe("Not reported");
    expect(costText("real:12000t")).toBe("12,000 tokens");
    expect(costText("proxy:900B")).toContain("Not reported");
  });
});

describe("what isn't there", () => {
  it("lists what isn't measured", async () => {
    await open(view());
    expect(within(screen.getByTestId("doing-not-measured")).getAllByRole("listitem")).toHaveLength(3);
  });

  it("names a report Loomwright has that this page can't show yet", async () => {
    await open(view({ projects: [project(1, { new_reports: ["lesson-results"] })] }));
    expect(screen.getByTestId("doing-new-reports").textContent).toContain("Lesson results");
  });

  it("keeps a failed project's own row, with the reason", async () => {
    const bad = project(2, { reports: project(2).reports.map((r) => ({ ...r, result: "failed" as const, reason: "python3 not found" })) });
    await open(view({ projects: [project(1), bad] }));
    expect(screen.getByTestId("doing-problems").textContent).toContain("p2 Feature scorecard failed: python3 not found.");
  });
});

describe("Refresh", () => {
  it("runs the page's reports for the shown projects that have them, and nothing else", async () => {
    const lacks = project(2, { reports: project(2).reports.map((r) => (r.report === "loop-evidence" ? { ...r, declared: false } : r)) });
    const fake = await open(view({ projects: [project(1), lacks, project(3, { problem: "workspace_unavailable" })] }));
    await act(async () => {
      fireEvent.click(screen.getByTestId("doing-refresh"));
    });
    const posts = fake.requests.filter((r) => r.req.method === "POST");
    expect(posts.map((r) => [String(r.req.params?.id), (r.req.body as { reports?: string[] }).reports])).toEqual([
      ["1", ["feature-scorecard", "loop-evidence"]],
      ["2", ["feature-scorecard"]],
    ]);
  });
});

describe("when the kernel stops answering", () => {
  it("turns the palette's Refresh off too, though this page has its own read", async () => {
    window.location.hash = "#/loomwright/doing";
    const fake = fakeBridge();
    fake.route("GET /loomwright/doing", () => ({ ok: false, status: 0, connection: { state: "unreachable", reason: "timeout" } }) as never);
    const registry = createCommandRegistry();
    render(<LoomwrightScreen api={fake.bridge} registry={registry} pollMs={10_000} />);
    await screen.findByTestId("doing-unreadable");
    // It is turned off just after the page says so, which a busy machine shows.
    await waitFor(() => expect(registry.list().find((c) => c.title === "Refresh Loomwright reports")?.enabled?.()).toBe(false));
  });
});
