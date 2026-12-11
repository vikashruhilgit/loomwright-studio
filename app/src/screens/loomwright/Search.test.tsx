// @vitest-environment jsdom
// lc-8: one search box above every Loomwright tab (and one on the overview). Each tab filters its own list by the same
// rule (every term, case-insensitive) and says when nothing matches; the Automate runs tab asks the kernel, after typing
// pauses, so it searches every run, not only the page in view.
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { LoomwrightAutomateRunsResponse } from "../../api/contract";
import { fakeBridge, ok } from "../../store/fake-bridge";
import { NOT_READ, nextRead } from "../schedules/model";
import { SEARCH_DEBOUNCE_MS } from "./AutomateRunsTab";
import { matchesSearch, searchTerms } from "./model";
import { Overview } from "./Overview";
import { ProjectTabs } from "./ProjectTabs";
import type { LoomwrightTab } from "./route";
import { JANITOR_ACT, check, entry, row, workspace } from "./test-fixtures";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

function tabs(tab: LoomwrightTab, data = workspace(5), api = fakeBridge().bridge) {
  const props = { api, workspace: 5, data, state: "", reload: () => undefined, action: null, args: {}, pollMs: 10 } as const;
  const view = render(<ProjectTabs {...props} tab={tab} />);
  return { ...view, show: (next: LoomwrightTab) => view.rerender(<ProjectTabs {...props} tab={next} />) };
}

const type = (text: string): void => {
  fireEvent.change(screen.getByTestId("loomwright-search-input"), { target: { value: text } });
};

describe("the match rule", () => {
  it("needs every space-separated term, in any of the texts, ignoring case; no terms matches everything", () => {
    expect(searchTerms("  Lane   PID ")).toEqual(["lane", "pid"]);
    expect(matchesSearch(searchTerms("lane pid"), "Lane process", "pid 10")).toBe(true);
    expect(matchesSearch(searchTerms("lane lock"), "Lane process", "pid 10")).toBe(false);
    expect(matchesSearch(searchTerms(""), "anything")).toBe(true);
    expect(matchesSearch(searchTerms("x"), null, undefined)).toBe(false);
  });
});

describe("the search box above the tabs", () => {
  it("filters the Backlog rows, done ones too once the filter shows them; Escape clears it", () => {
    tabs("backlog");
    // Done items are hidden by the default filter.
    expect(screen.queryByText("a/three")).toBeNull();
    type("merged");
    fireEvent.change(screen.getByTestId("loomwright-backlog-filter"), { target: { value: "all" } });
    const items = screen.getAllByTestId("loomwright-backlog-item");
    expect(items.map((i) => i.querySelector(".loomwright-backlog-name")?.textContent)).toEqual(["a/three", "a/four"]);
    expect([...(screen.getByTestId("loomwright-backlog-filter") as HTMLSelectElement).options].find((o) => o.value === "done")?.textContent).toBe("done (2)");
    fireEvent.keyDown(screen.getByTestId("loomwright-search-input"), { key: "Escape" });
    expect((screen.getByTestId("loomwright-search-input") as HTMLInputElement).value).toBe("");
  });

  it("keeps its text across tabs, and each tab says when nothing matches", () => {
    const { show } = tabs("backlog");
    type("zzz-nothing");
    expect(screen.getByTestId("loomwright-search-none").textContent).toBe('Nothing on this tab matches "zzz-nothing".');
    for (const t of ["runs", "cleanup", "setup", "actions"] as const) {
      show(t);
      expect((screen.getByTestId("loomwright-search-input") as HTMLInputElement).value, t).toBe("zzz-nothing");
      expect(screen.getByTestId("loomwright-search-none"), t).toBeTruthy();
    }
  });

  it("filters the Cleanup rows, the Setup checks and the Actions cards", () => {
    const data = workspace(5, {
      readiness: { running: false, result: { checked_at: "2026-12-04T10:00:00.000Z", checks: [check("base_branch", "missing"), check("gh_auth", "ok")] } } as never,
      actions: [entry("backlog", { description: "Board of every item" }), JANITOR_ACT(), entry("setup", { description: "Guided setup" })],
    });
    const { show } = tabs("cleanup", data);
    type("lock");
    expect(screen.getAllByTestId("loomwright-janitor-row").map((r) => r.getAttribute("data-id"))).toEqual(["lock-1"]);
    show("setup");
    type("base");
    expect(screen.getAllByTestId("loomwright-check").map((c) => c.getAttribute("data-check"))).toEqual(["base_branch"]);
    show("actions");
    type("guided");
    const cards = within(screen.getByTestId("loomwright-actions")).getAllByRole("heading");
    expect(cards.map((h) => h.textContent)).toEqual(["setup"]);
  });

  it("starts empty on another workspace", () => {
    const props = { api: fakeBridge().bridge, data: workspace(5), state: "", reload: () => undefined, action: null, args: {}, pollMs: 10, tab: "backlog" as const };
    const view = render(<ProjectTabs {...props} workspace={5} />);
    type("merged");
    view.rerender(<ProjectTabs {...props} workspace={6} data={workspace(6)} />);
    expect((screen.getByTestId("loomwright-search-input") as HTMLInputElement).value).toBe("");
  });
});

describe("the Automate runs search", () => {
  it("asks the kernel with q only after typing pauses, and says when no run matches", async () => {
    const fake = fakeBridge();
    const page = (q: string | undefined): LoomwrightAutomateRunsResponse => ({ workspace_id: 5, total: 0, offset: 0, limit: 50, runs: [], meta: null, plans: [], ...(q === undefined ? {} : {}) });
    fake.route("GET /loomwright/workspaces/:id/automate-runs", (req) => ok(page(req.query?.q)));
    tabs("automate-runs", workspace(5), fake.bridge);
    await waitFor(() => expect(fake.requestsTo("GET /loomwright/workspaces/:id/automate-runs")).toHaveLength(1));
    vi.useFakeTimers();
    type("lc");
    type("lc-3");
    act(() => {
      vi.advanceTimersByTime(SEARCH_DEBOUNCE_MS - 10);
    });
    expect(fake.requestsTo("GET /loomwright/workspaces/:id/automate-runs")).toHaveLength(1);
    act(() => {
      vi.advanceTimersByTime(20);
    });
    vi.useRealTimers();
    await waitFor(() => expect(fake.requestsTo("GET /loomwright/workspaces/:id/automate-runs").map((r) => r.req.query?.q)).toEqual([undefined, "lc-3"]));
    await waitFor(() => expect(screen.getByTestId("loomwright-automate-runs-state").textContent).toBe('No run matches "lc-3".'));
  });
});

describe("the overview search", () => {
  it("filters saved workspaces by repo or path, and says when none matches", () => {
    const read = nextRead(NOT_READ, { kind: "ok", status: 200, body: { workspaces: [row(1, { repo: "acme/alpha", path: "/w/alpha" }), row(2, { repo: "acme/beta", path: "/w/beta" })] } });
    render(<Overview read={read} refreshing={new Set()} catching={new Set()} offline={false} onRefresh={() => undefined} onCatchUp={() => undefined} onRefreshAll={() => undefined} />);
    expect(screen.getAllByTestId("loomwright-row")).toHaveLength(2);
    type("beta");
    expect(screen.getAllByTestId("loomwright-row").map((r) => r.getAttribute("data-id"))).toEqual(["2"]);
    type("gamma");
    expect(screen.getByTestId("loomwright-search-none")).toBeTruthy();
  });
});

describe("the Backlogs search (lc-9 review follow-up)", () => {
  it("shows a matching plan with nothing left to do, without Show all", async () => {
    const fake = fakeBridge();
    const settled = { kind: "plan" as const, path: ".supervisor/requirements/auth-switch/_BACKLOG-x.md", origin: "meta" as const, title: "Switch auth", status: null, index: false, items: [{ path: ".supervisor/requirements/auth-switch/a.md", checked: true, run_check: "done" as const, status: "done" as const }], runs: [] };
    fake.route("GET /loomwright/workspaces/:id/automate-runs", () => ok({ workspace_id: 5, total: 0, offset: 0, limit: 50, runs: [], meta: null, plans: [settled] }));
    tabs("automate-runs", workspace(5), fake.bridge);
    await screen.findByTestId("loomwright-backlogs");
    expect(screen.queryAllByTestId("loomwright-plan")).toHaveLength(0);
    type("auth");
    expect(screen.getAllByTestId("loomwright-plan").map((p) => p.getAttribute("data-pending"))).toEqual(["0"]);
    expect(screen.queryByTestId("loomwright-backlogs-all")).toBeNull();
  });
});
