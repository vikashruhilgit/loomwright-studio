// @vitest-environment jsdom
// A workspace's five project tabs (lc-3, AC2 and AC7) on the workspace read (`GET /loomwright/workspaces/:id`):
// Backlog grouped by state with totals, follow-up and unknown counts and stale runs, Done and Abandoned collapsed;
// Runs with live runs, lanes, sessions and recent cockpit runs; Cleanup's janitor rows, each with its own Run or its
// reason (a `none` row, a `force-unlock` fixed exception); Setup's checks in order with progress and fixes; Insights'
// other reports or one line. A report the install does not declare says so in one line, never an empty table.
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { LoomwrightWorkspaceResponse } from "../../api/contract";
import { fakeBridge, ok } from "../../store/fake-bridge";
import type { FakeBridge } from "../../store/fake-bridge";
import { ProjectTabs } from "./ProjectTabs";
import type { LoomwrightTab } from "./route";
import { JANITOR_ACT, check, entry, report, run, workspace } from "./test-fixtures";

afterEach(() => {
  cleanup();
});

function show(tab: LoomwrightTab, data: LoomwrightWorkspaceResponse, fake: FakeBridge = fakeBridge()): HTMLElement {
  render(<ProjectTabs api={fake.bridge} workspace={1} tab={tab} data={data} state="" reload={() => undefined} action={null} args={{}} pollMs={10} />);
  return screen.getByTestId(`loomwright-panel-${tab}`);
}

describe("Backlog", () => {
  it("one row per item with its state, run, PR and lane; done and abandoned hidden until the filter shows them; no _BACKLOG doc", () => {
    const opened: string[] = [];
    const fake = fakeBridge();
    const api = { ...fake, bridge: { ...fake.bridge, openExternal: async (url: string) => (opened.push(url), true) } } as FakeBridge;
    const panel = within(show("backlog", workspace(1, { repo: "owner/repo-1" } as never), api));
    expect(panel.getByTestId("loomwright-backlog-totals").textContent).toBe("6 items · 1 follow up · 0 unknown · 1 stale run");
    const names = (): (string | null | undefined)[] => panel.getAllByTestId("loomwright-backlog-item").map((r) => r.querySelector(".loomwright-backlog-name")?.textContent);
    // Default: everything but done and abandoned; the run-level `_BACKLOG` plan doc is never a row.
    expect(names()).toEqual(["a/one", "a/two", "a/six"]);
    const two = panel.getAllByTestId("loomwright-backlog-item")[1] as HTMLElement;
    expect(two.getAttribute("data-state")).toBe("open");
    expect(within(two).getByTestId("loomwright-backlog-run").querySelector("a")?.getAttribute("href")).toBe("#/loomwright/1/automate-runs?run=automate-1");
    expect(within(two).getByTestId("loomwright-backlog-lane").textContent).toBe("automate-1-L2");
    expect(within(two).getByTestId("loomwright-backlog-pr").textContent).toBe("None");
    const filter = panel.getByTestId("loomwright-backlog-filter") as HTMLSelectElement;
    expect([...filter.options].map((o) => o.textContent)).toEqual(["Not done or abandoned (3)", "Every item (6)", "open (2)", "follow up (1)", "done (2)", "abandoned (1)"]);
    fireEvent.change(filter, { target: { value: "done" } });
    expect(names()).toEqual(["a/three", "a/four"]);
    const three = panel.getAllByTestId("loomwright-backlog-item")[0] as HTMLElement;
    expect(within(three).getByTestId("loomwright-backlog-pr").textContent).toBe("#12 merged");
    fireEvent.click(within(three).getByRole("button", { name: "#12" }));
    expect(opened).toEqual(["https://github.com/owner/repo-1/pull/12"]);
    expect(panel.getByTestId("loomwright-stale-run").textContent).toBe(".supervisor/automate/automate-1-L2.mdits item reads done");
    fireEvent.change(filter, { target: { value: "all" } });
    expect(names()).toHaveLength(6);
  });

  it("a long board shows 200 rows, then more on request", () => {
    const items = Array.from({ length: 250 }, (_, i) => ({ item: `x/${i}`, state: "open", evidence: "", pr: null }));
    const panel = within(show("backlog", workspace(1, { bodies: { backlog: { totals: { open: 250 }, item_count: 250, items, stale_runs: [] } } })));
    expect(panel.getAllByTestId("loomwright-backlog-item")).toHaveLength(200);
    fireEvent.click(panel.getByTestId("loomwright-backlog-more"));
    expect(panel.getAllByTestId("loomwright-backlog-item")).toHaveLength(250);
  });

  it("for a Loomwright version Studio has not checked, says so plainly, on Backlog, Cleanup and Insights", () => {
    const unpinned = { loomwright: { plugin_version: "18.16.0" }, catch_up: { plugin_version: "18.16.0", from_version: null, pending: [], withheld: [], effects: "unread" }, reports: [], bodies: {} } as never;
    expect(within(show("backlog", workspace(1, unpinned))).getByTestId("loomwright-backlog-absent").textContent).toBe("Studio hasn't checked Loomwright 18.16.0 yet, so it doesn't read its backlog report.");
    cleanup();
    expect(within(show("cleanup", workspace(1, unpinned))).getByText("Studio hasn't checked Loomwright 18.16.0 yet, so it doesn't read its janitor report.")).toBeTruthy();
    cleanup();
    expect(within(show("insights", workspace(1, unpinned))).getByTestId("loomwright-insights-none").textContent).toBe("Studio hasn't checked Loomwright 18.16.0 yet, so it doesn't read this project's other reports.");
  });

  it("a backlog report the install does not declare, or with no body, says so in one line", () => {
    const undeclared = within(show("backlog", workspace(1, { reports: [report("janitor")], bodies: {} })));
    expect(undeclared.getByTestId("loomwright-backlog-absent").textContent).toBe("This Loomwright does not declare a backlog report.");
    expect(undeclared.queryByRole("list")).toBeNull();
    cleanup();
    const failed = within(show("backlog", workspace(1, { reports: [report("backlog", { status: "failed", reason: "exit 1", has_result: false })], bodies: {} })));
    expect(failed.getByTestId("loomwright-backlog-absent").textContent).toBe("No backlog result: backlog failed: exit 1.");
    cleanup();
    const odd = within(show("backlog", workspace(1, { bodies: { backlog: { totally: "else" } } })));
    expect(odd.getByTestId("loomwright-backlog-absent").textContent).toBe("This backlog report's shape is not understood, so nothing is shown from it.");
  });

  it("a stale backlog body is labelled with the failed refresh's age, never as the body's age", () => {
    const panel = within(show("backlog", workspace(1, { reports: [report("backlog", { stale: true, status: "failed", age_seconds: 3600 })], stale_bodies: { backlog: true } })));
    expect(panel.getByTestId("loomwright-backlog-stale").textContent).toBe("Stale: the last refresh failed 1 h ago; this is an earlier good result.");
  });
});

describe("Runs", () => {
  it("shows the live runs, lanes and sessions, and recent cockpit runs newest first", () => {
    const data = workspace(1, {
      running: { loomwright: { state: "live", run_ids: ["automate-1", "automate-1-L2"] }, sessions: [{ id: 3, agent: "wright", status: "running" }] },
      actions: [
        { ...workspace(1).actions[0], last_run: run(1, { started_at: "2026-12-03T10:00:00Z", status: "done", outcome: "ok" }) } as LoomwrightWorkspaceResponse["actions"][number],
        JANITOR_ACT({ last_run: run(2, { action: "janitor-act", started_at: "2026-12-03T11:00:00Z", status: "failed", outcome: "failed: row_still_listed" }) }),
      ],
    });
    const panel = within(show("runs", data));
    expect(panel.getByTestId("loomwright-runs-state").textContent).toBe("A Loomwright run is live.");
    const liveRun = panel.getByTestId("loomwright-live-run");
    expect(within(liveRun).getByRole("link", { name: "Open run automate-1" }).textContent).toBe("Run automate-1");
    expect(within(liveRun).getByRole("link", { name: "Open run automate-1" }).getAttribute("href")).toBe("#/loomwright/1/automate-runs?run=automate-1");
    expect(within(liveRun).getByRole("link", { name: "Open the lanes of automate-1" }).getAttribute("href")).toBe("#/loomwright/1/lanes?run=automate-1");
    const liveLane = panel.getByTestId("loomwright-live-lane");
    expect(liveLane.textContent).toBe("Lane automate-1-L2");
    expect(within(liveLane).getByRole("link", { name: "Open lane automate-1-L2" }).getAttribute("href")).toBe("#/loomwright/1/lanes?run=automate-1&lane=L2");
    const session = panel.getByTestId("loomwright-live-session");
    expect(session.textContent).toContain("session 3 (wright, running)");
    expect(within(session).getByRole("link", { name: "Open in Sessions" }).getAttribute("href")).toBe("#/sessions");
    expect(panel.getAllByTestId("loomwright-recent-run").map((r) => r.textContent?.split(" · ")[0])).toEqual(["janitor-act", "backlog"]);
  });
});

describe("Runs, live row links", () => {
  it("opens a live run's page with its id encoded, and gives a run with no live lane no Lanes link", () => {
    const id = "automate 2026&x=<b>";
    const data = workspace(3, { running: { loomwright: { state: "live", run_ids: [id] }, sessions: [] } });
    const row = within(within(show("runs", data)).getByTestId("loomwright-live-run"));
    const link = row.getByRole("link", { name: `Open run ${id}` });
    expect(link.getAttribute("href")).toBe("#/loomwright/1/automate-runs?run=automate%202026%26x%3D%3Cb%3E");
    expect(link.textContent).toBe(`Run ${id}`);
    expect(link.querySelector("b")).toBeNull();
    expect(row.queryByRole("link", { name: /lanes/ })).toBeNull();
  });

  it("opens a live lane's block on its parent run's Lanes page", () => {
    const data = workspace(3, { running: { loomwright: { state: "live", run_ids: ["automate-2026-12-17-202218-L3"] }, sessions: [] } });
    const lane = within(within(show("runs", data)).getByTestId("loomwright-live-lane"));
    expect(lane.getByRole("link", { name: "Open lane automate-2026-12-17-202218-L3" }).getAttribute("href")).toBe("#/loomwright/1/lanes?run=automate-2026-12-17-202218&lane=L3");
  });
});

describe("Cleanup", () => {
  it("shows janitor rows by group with each row's action and reason; a row with an action has its own Run, 'none' and force-unlock rows their reason", () => {
    const panel = within(show("cleanup", workspace(1)));
    expect(panel.getAllByTestId("loomwright-janitor-group").map((g) => g.getAttribute("data-group"))).toEqual(["processes", "locks", "empty"]);
    const rows = panel.getAllByTestId("loomwright-janitor-row");
    expect(rows.map((r) => [r.getAttribute("data-id"), r.getAttribute("data-action"), within(r).queryByTestId("loomwright-row-run") !== null])).toEqual([
      ["reg-1", "reap", true],
      ["reg-2", "none", false],
      ["lock-1", "force-unlock", false],
    ]);
    expect(within(rows[1] as HTMLElement).getByTestId("loomwright-row-reason").textContent).toBe("running within its cap");
    expect(within(rows[2] as HTMLElement).getByTestId("loomwright-row-reason").textContent).toContain("never breaks the run lock");
    expect(within(rows[0] as HTMLElement).getByTestId("loomwright-row-changes").textContent).toContain("On row reg-1: lane process pid 10 (reap).");
  });

  it("a row's Run starts the guarded action with that row's id; the owner's start of a manual_only action runs at once, its progress and outcome under the row", async () => {
    const fake = fakeBridge();
    // What the kernel answers the owner's start of `janitor-act` (manual_only): it runs now, no step and no card.
    const run = (status: "running" | "done", outcome: string | null): Record<string, unknown> => ({
      id: 7,
      workspace_id: 1,
      action: "janitor-act",
      args: null,
      started_by: "owner",
      mode_at_start: "auto",
      approval_id: null,
      session_id: null,
      status,
      outcome,
      started_at: "2026-12-08T12:47:35.371Z",
      finished_at: status === "done" ? "2026-12-08T12:47:42.017Z" : null,
    });
    fake.route("POST /loomwright/workspaces/:id/actions/:action/start", () => ok({ mode: "auto", run: run("running", null), step: null, deduped: false }));
    let reads = 0;
    fake.route("GET /loomwright/action-runs/:id", () => {
      reads += 1;
      return ok({ run: reads < 2 ? run("running", null) : run("done", "done 1 of 1 rows") });
    });
    const panel = within(show("cleanup", workspace(1), fake));
    await act(async () => {
      fireEvent.click(panel.getByRole("button", { name: "Run janitor-act on reg-1" }));
    });
    await waitFor(() => expect(fake.requestsTo("POST /loomwright/workspaces/:id/actions/:action/start")).toHaveLength(1));
    const sent = fake.requestsTo("POST /loomwright/workspaces/:id/actions/:action/start")[0]?.req;
    expect(sent?.params).toEqual({ id: 1, action: "janitor-act" });
    expect(sent?.body).toEqual({ input: { ids: "reg-1" } });
    expect((await panel.findByTestId("loomwright-run-status")).textContent).toBe("Run 7: Running");
    await waitFor(() => expect(panel.getByTestId("loomwright-outcome").textContent).toBe("Run 7: Done · done 1 of 1 rows"));
    expect(panel.queryByTestId("loomwright-step")).toBeNull();
    expect(panel.queryByTestId("loomwright-approval-link")).toBeNull();
  });

  it("with no action that acts on janitor rows, no row has a Run", () => {
    const panel = within(show("cleanup", workspace(1, { actions: [] })));
    expect(panel.getByTestId("loomwright-cleanup-no-action")).toBeTruthy();
    expect(panel.queryAllByTestId("loomwright-row-run")).toHaveLength(0);
  });

  it("Refresh runs the janitor report again", async () => {
    const fake = fakeBridge();
    fake.route("POST /loomwright/workspaces/:id/refresh", (req) => ok({ workspace_id: Number(req.params?.id), started: ["janitor"], joined: [], skipped: [] }));
    const panel = within(show("cleanup", workspace(1), fake));
    await act(async () => {
      fireEvent.click(panel.getByTestId("loomwright-refresh-cleanup"));
    });
    await waitFor(() => expect(fake.requestsTo("POST /loomwright/workspaces/:id/refresh").map((r) => r.req.body)).toEqual([{ reports: ["janitor"] }]));
  });

  it("Refresh stays available when janitor has no result yet, and is absent when this Loomwright does not declare it", () => {
    const empty = within(show("cleanup", workspace(1, { reports: [report("janitor", { has_result: false, status: null, finished_at: null })], bodies: {} })));
    expect(empty.getByTestId("loomwright-refresh-cleanup").textContent).toBe("Refresh");
    cleanup();
    const undeclared = within(show("cleanup", workspace(1, { reports: [report("janitor", { declared: false })], bodies: {} })));
    expect(undeclared.queryByTestId("loomwright-refresh-cleanup")).toBeNull();
  });
});

describe("Setup", () => {
  it("shows the checks in order with progress; an action fix links to its card, a manual fix shows its step", () => {
    const base = workspace(1);
    const data = workspace(1, {
      readiness: {
        running: false,
        result: {
          ...(base.readiness.result as NonNullable<LoomwrightWorkspaceResponse["readiness"]["result"]>),
          checks: [
            check("install", "ok"),
            check("base_branch", "missing", { evidence: "no .supervisor/config.json", fix: { kind: "action", action: "setup", args: ["base-branch"], step: "Run Loomwright's setup for base-branch in this project." } }),
            check("github_remote", "partial", { fix: { kind: "manual", step: "Add a GitHub remote." } }),
          ],
        },
      },
    });
    const panel = within(show("setup", data));
    expect(panel.getByTestId("loomwright-setup-progress").textContent).toBe("1 of 3 ready");
    expect(panel.getAllByTestId("loomwright-check").map((c) => c.getAttribute("data-check"))).toEqual(["install", "base_branch", "github_remote"]);
    expect(panel.getByTestId("loomwright-fix-link").getAttribute("href")).toBe("#/loomwright/1/actions?action=setup&args=base-branch");
    expect(panel.getByTestId("loomwright-fix-step").textContent).toBe("Add a GitHub remote.");
  });

  it("a studio fix is a button: the repo's policy opens Integrations (even while unknown), and the report refresh runs here", async () => {
    const fake = fakeBridge();
    fake.route("POST /loomwright/workspaces/:id/refresh", () => ok({ workspace_id: 1, reports: [] }));
    const base = workspace(1);
    let reloads = 0;
    const data = workspace(1, {
      readiness: {
        running: false,
        result: {
          ...(base.readiness.result as NonNullable<LoomwrightWorkspaceResponse["readiness"]["result"]>),
          checks: [
            check("required_checks", "unknown", { fix: { kind: "studio", place: "repo_policy", step: "Detect the repo's policy on Integrations, so Studio reads the default branch's protection." } }),
            check("reports_first_run", "missing", { fix: { kind: "studio", place: "refresh_reports", step: "Refresh this workspace's reports; a report that fails says why on its row." } }),
          ],
        },
      },
    });
    render(<ProjectTabs api={fake.bridge} workspace={1} tab="setup" data={data} state="" reload={() => (reloads += 1)} action={null} args={{}} pollMs={10} />);
    const fixes = screen.getAllByTestId("loomwright-fix-studio");
    expect(fixes.map((f) => [f.getAttribute("data-place"), f.textContent])).toEqual([
      ["repo_policy", "Open Integrations"],
      ["refresh_reports", "Refresh reports"],
    ]);
    expect(fixes[0]?.getAttribute("href")).toBe("#/integrations");
    await act(async () => {
      fireEvent.click(fixes[1] as HTMLElement);
    });
    await waitFor(() => expect(reloads).toBe(1));
    expect(fake.requests.filter((r) => r.req.method !== "GET").map((r) => `${r.req.method} ${r.req.path}`)).toEqual(["POST /loomwright/workspaces/:id/refresh"]);
  });

  it("says so in one line when readiness has no result, and Check setup starts the check", async () => {
    const fake = fakeBridge();
    fake.route("POST /loomwright/workspaces/:id/readiness", (req) => ok({ workspace_id: Number(req.params?.id), joined: false, readiness: { running: true, result: null } }));
    const panel = within(show("setup", workspace(1, { readiness: { running: false, result: null } }), fake));
    expect(panel.getByTestId("loomwright-setup-none").textContent).toBe("Readiness has not been checked since the kernel started.");
    expect(panel.getByTestId("loomwright-check-setup").textContent).toBe("Check setup");
    await act(async () => {
      fireEvent.click(panel.getByTestId("loomwright-check-setup"));
    });
    await waitFor(() => expect(fake.requestsTo("POST /loomwright/workspaces/:id/readiness").map((r) => r.req.params)).toEqual([{ id: 1 }]));
  });

  it("Check again is on a finished result", () => {
    const panel = within(show("setup", workspace(1)));
    expect(panel.getByTestId("loomwright-check-setup").textContent).toBe("Check again");
  });
});

describe("Insights", () => {
  it("shows each other declared project report (scope project, or unspecified) with its body as text, or one line when this Loomwright has none", () => {
    const data = workspace(1, {
      reports: [
        report("backlog", { scope: "project" }),
        report("janitor"),
        report("feature-scorecard"),
        report("loop-evidence", { scope: "project" }),
        report("machine-load", { scope: "machine" }),
        report("curation-status", { declared: false }),
      ],
      bodies: { ...workspace(1).bodies, "feature-scorecard": { status: "ok", features: ["<b>x</b>"] } },
    });
    const panel = within(show("insights", data));
    const sections = panel.getAllByTestId("loomwright-insight");
    // null scope (the pinned 18.3.0 reports) is unspecified and kept; a non-project scope is not this project's.
    expect(sections.map((s) => s.getAttribute("data-report"))).toEqual(["feature-scorecard", "loop-evidence"]);
    expect(sections[0]?.textContent).toContain("Which checks earn their cost");
    expect(sections[0]?.querySelector("pre")?.textContent).toContain('"<b>x</b>"');
    expect(sections[0]?.querySelector("b")).toBeNull();
    expect(panel.getByText(/Not on this tab: machine-load/)).toBeTruthy();
    cleanup();
    const readEl = show("insights", workspace(1, {
      reports: [report("feature-scorecard")],
      bodies: {
        "feature-scorecard": {
          features: [{ id: "<b>gate</b>", verdict: "keep", ran: 2, caught: 1, runs_available: 2 }],
        },
      },
    }));
    const read = within(readEl);
    expect(read.getByTestId("loomwright-scorecard-summary").textContent).toBe("1 to keep.");
    expect(read.getByTestId("loomwright-figure-keep").textContent).toContain("1");
    expect(read.getByTestId("loomwright-chart-caught").textContent).toContain("<b>gate</b>");
    expect(read.getByTestId("loomwright-chart-checks").querySelector(".loomwright-chart-fill")).not.toBeNull();
    expect(read.getByTestId("loomwright-scorecard-feature").textContent).toContain("<b>gate</b>");
    expect(readEl.querySelector("b")).toBeNull();
    cleanup();
    const none = within(show("insights", workspace(1)));
    expect(none.getByTestId("loomwright-insights-none").textContent).toContain("no other project reports");
    expect(none.queryByTestId("loomwright-insights-full")).toBeNull();
  });

  it("runs /dreaming and /pr-postmortem through their action cards, in the mode the kernel answers; a command this Loomwright lacks says so", async () => {
    const fake = fakeBridge();
    fake.route("POST /loomwright/workspaces/:id/actions/:action/start", () => ok({ mode: "ask", run: run(5, { action: "dreaming", mode_at_start: "ask", status: "awaiting_approval", approval_id: 77 }), step: null, deduped: false }));
    fake.route("GET /loomwright/action-runs/:id", () => ok({ run: run(5, { action: "dreaming", mode_at_start: "ask", status: "awaiting_approval", approval_id: 77 }) }));
    const data = workspace(1, { actions: [entry("dreaming", { mode: "ask", effect: "outward" }), entry("backlog")] });
    const panel = within(show("insights", data, fake));
    const area = within(panel.getByTestId("loomwright-insight-actions"));
    // Shown even when this Loomwright declares no other report.
    expect(panel.getByTestId("loomwright-insights-none")).toBeTruthy();
    const cards = area.getAllByTestId("loomwright-card");
    expect(cards.map((c) => c.getAttribute("data-action"))).toEqual(["dreaming"]);
    expect(area.getByTestId("loomwright-insight-action-missing").textContent).toBe(
      "This Loomwright lists no pr-postmortem command, so Studio can't run it here. Reads one merged PR's review rounds and says what caused each; give the PR's number or URL as its args.",
    );
    fireEvent.click(within(cards[0] as HTMLElement).getByTestId("loomwright-run"));
    // Ask: the cockpit's one start path, which opens the approval card; no other write.
    expect(await area.findByTestId("loomwright-approval-link")).toBeTruthy();
    expect(fake.requests.filter((r) => r.req.method !== "GET").map((r) => `${r.req.method} ${r.req.path} ${JSON.stringify(r.req.params)}`)).toEqual([
      'POST /loomwright/workspaces/:id/actions/:action/start {"id":1,"action":"dreaming"}',
    ]);
  });

  it("lays the readings out as a dashboard and opens them full screen, leaving with Escape", () => {
    const panel = within(show("insights", workspace(1, { reports: [report("feature-scorecard"), report("curation-status")], bodies: { "feature-scorecard": { features: [] } } })));
    expect(panel.getByTestId("loomwright-insights").querySelector(".loomwright-dashboard")).not.toBeNull();
    fireEvent.click(panel.getByTestId("loomwright-insights-full"));
    const full = screen.getByTestId("loomwright-insights-fullscreen");
    expect(full.getAttribute("role")).toBe("region");
    expect(full.textContent).toContain("Which checks earn their cost");
    expect(full.textContent).toContain("When reflection last ran");
    expect(panel.queryByTestId("loomwright-insight")).toBeNull();
    fireEvent.keyDown(screen.getByTestId("loomwright-insights-exit"), { key: "Escape" });
    expect(screen.queryByTestId("loomwright-insights-fullscreen")).toBeNull();
    expect(panel.getAllByTestId("loomwright-insight")).toHaveLength(2);
  });

  it("shows what a reading is, and search matches only the words still on the card", () => {
    const decline = `UNVALIDATED ${"x".repeat(130)}`;
    const panel = within(show("insights", workspace(1, {
      reports: [report("feature-scorecard"), report("curation-status")],
      bodies: {
        "feature-scorecard": { features: [] },
        "curation-status": { commands: { dreaming: { last_run: "never", pending: 0, ready: "no", decline_message: decline } } },
      },
    })));
    const scorecard = panel.getAllByTestId("loomwright-insight").find((section) => section.getAttribute("data-report") === "feature-scorecard");
    expect(scorecard?.textContent).toContain("Each optional check Loomwright records");
    const dreaming = panel.getByTestId("loomwright-curation-command");
    expect(dreaming.textContent).toContain("Reflects on session logs and writes memory.");
    expect(dreaming.textContent).not.toContain("UNVALIDATED");
    fireEvent.change(screen.getByTestId("loomwright-search-input"), { target: { value: "UNVALIDATED" } });
    expect(panel.queryByTestId("loomwright-insight")).toBeNull();
    fireEvent.change(screen.getByTestId("loomwright-search-input"), { target: { value: "Reflects on session" } });
    expect(panel.getAllByTestId("loomwright-insight")).toHaveLength(1);
    expect(panel.getByTestId("loomwright-curation-command").textContent).toContain("Reflects on session logs and writes memory.");
  });

  it("finds the This Mac card by the words it shows", () => {
    const panel = within(show("insights", workspace(1, {
      reports: [report("machine-load"), report("feature-scorecard")],
      bodies: {
        "machine-load": { state: "overloaded", load1: 9.1, cpus: 8, load_per_cpu: 1.14, mem_pressure: "overloaded", overloaded_at: 8 },
        "feature-scorecard": { features: [] },
      },
    })));
    expect(panel.getByTestId("loomwright-machine-state").textContent).toBe("Overloaded");
    fireEvent.change(screen.getByTestId("loomwright-search-input"), { target: { value: "Overloaded" } });
    expect(panel.getAllByTestId("loomwright-insight")).toHaveLength(1);
    expect(panel.getByTestId("loomwright-machine-state").textContent).toBe("Overloaded");
    fireEvent.change(screen.getByTestId("loomwright-search-input"), { target: { value: "9.1" } });
    expect(panel.getByTestId("loomwright-chart-load").textContent).toContain("9.1");
  });
});

describe("the panel before a read lands", () => {
  it("shows the read's state in one line", () => {
    render(<ProjectTabs api={fakeBridge().bridge} workspace={1} tab="runs" data={undefined} state="Reading this workspace…" reload={() => undefined} action={null} args={{}} pollMs={10} />);
    expect(screen.getByTestId("loomwright-panel-state").textContent).toBe("Reading this workspace…");
  });
});
