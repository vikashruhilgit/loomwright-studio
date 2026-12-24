// @vitest-environment jsdom
// lc-6: the Automate runs tab: every /automate run, newest first, a page at a time; a run opens to its items with
// their check-off or reason, the live item, their PRs (opened only through the bridge) and the job each stamp records.
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { LaneRunView, LoomwrightAutomateRun, LoomwrightAutomateRunsResponse, LoomwrightBacklogPlan, LoomwrightWorkspaceResponse } from "../../api/contract";
import { fakeBridge, ok } from "../../store/fake-bridge";
import { AUTOMATE_RUNS_PAGE, AutomateRunsTab, hiddenWords, laneNames, laneSummaryText, metaWords, runSections, runningPlansFirst, splitBacklogs, stepAnswerer } from "./AutomateRunsTab";
import { IDLE_POLL_MS } from "./cockpit-api";
import { boardStates, planView } from "./model";
import { entry, workspace } from "./test-fixtures";

const PR = (n: number): string => `https://github.com/acme/widgets/pull/${n}`;

const DONE: LoomwrightAutomateRun = {
  kind: "run",
  origin: "checkout",
  run_id: "automate-2026-12-03-162227",
  title: "backlog the cockpit",
  status: "done",
  pause_reason: null,
  source: { kind: "backlog", value: ".supervisor/requirements/lw-cockpit/_BACKLOG.md" },
  parallel: 2,
  items: [
    { path: ".supervisor/requirements/lw-cockpit/lc-1.md", check: "done", reason: null, current: false, current_status: null, branch: null, prs: [{ url: PR(348), number: 348, kind: "item" }, { url: PR(351), number: 351, kind: "wave" }], brief: ".supervisor/jobs/done/lc-1.md" },
    { path: ".supervisor/requirements/lw-cockpit/lc-2.md", check: "done", reason: null, current: false, current_status: null, branch: null, prs: [], brief: null },
  ],
  checked: 2,
  first_at: "2026-12-03T10:52:27Z",
  last_at: "2026-12-04T04:19:47Z",
};

const PAUSED: LoomwrightAutomateRun = {
  kind: "run",
  origin: "checkout",
  run_id: "automate-2026-11-30-080000",
  title: "folder work",
  status: "paused",
  pause_reason: "awaiting_merge",
  source: { kind: "folder", value: ".supervisor/requirements/work" },
  parallel: null,
  items: [
    { path: "work/01-skip.md", check: "skipped", reason: "moved to a separate session", current: false, current_status: null, branch: null, prs: [], brief: null },
    { path: "work/03-live.md", check: "open", reason: null, current: true, current_status: "awaiting_merge", branch: "feature/03-live", prs: [{ url: PR(31), number: 31, kind: "item" }], brief: null },
  ],
  checked: 1,
  first_at: "2026-11-30T08:00:00Z",
  last_at: "2026-11-30T09:15:00Z",
};

const PROBLEM: LoomwrightAutomateRun = { kind: "problem", origin: "checkout", run_id: "automate-2026-11-01-000000", error: "run_file_too_large", message: "this run file is larger than 1048576 bytes" };

function page(runs: readonly LoomwrightAutomateRun[], over: Partial<LoomwrightAutomateRunsResponse> = {}): LoomwrightAutomateRunsResponse {
  return { workspace_id: 5, total: runs.length, offset: 0, limit: AUTOMATE_RUNS_PAGE, runs, meta: null, plans: [], ...over };
}

function mount(answer: (offset: number) => LoomwrightAutomateRunsResponse, args: Record<string, string> = {}, data: LoomwrightWorkspaceResponse = workspace(5)) {
  const fake = fakeBridge();
  fake.route("GET /loomwright/workspaces/:id/automate-runs", (req) => ok(answer(Number(req.query?.offset ?? "0"))));
  const openExternal = vi.fn(async () => true);
  const api = { ...fake.bridge, openExternal };
  render(<AutomateRunsTab api={api} workspace={5} data={data} reload={() => undefined} action={null} args={args} pollMs={10} />);
  return { fake, openExternal };
}

afterEach(() => {
  cleanup();
});

describe("AutomateRunsTab", () => {
  it("lists runs in progress, then done ones, with their status, facts and a problem row for a file it can't show; runs start closed", async () => {
    // The kernel orders a page in progress first; the tab splits it into two sections.
    mount(() => page([PAUSED, DONE, PROBLEM]));
    const runs = await screen.findAllByTestId("loomwright-automate-run");
    expect(runs.map((r) => [r.getAttribute("data-run"), r.getAttribute("data-status")])).toEqual([
      ["automate-2026-11-30-080000", "paused"],
      ["automate-2026-12-03-162227", "done"],
    ]);
    expect(screen.getAllByTestId("loomwright-automate-section").map((s) => s.querySelector("h4")?.textContent)).toEqual(["In progress (1)", "Done (2)"]);
    expect(screen.getByTestId("loomwright-automate-runs-state").textContent).toBe("3 runs · showing 1 to 3, in progress first, then newest first");
    expect(within(runs[1] as HTMLElement).getByTestId("loomwright-automate-facts").textContent).toContain("From backlog .supervisor/requirements/lw-cockpit/_BACKLOG.md · 2 lanes at once · 2 of 2 items checked off");
    expect(within(runs[0] as HTMLElement).getByText("Paused: awaiting_merge")).toBeTruthy();
    expect(screen.getByTestId("loomwright-automate-problem").textContent).toContain("Can't be shown: this run file is larger than 1048576 bytes");
    expect(screen.queryAllByTestId("loomwright-automate-item")).toHaveLength(0);
  });

  it("opens a run to its items: check-off or reason, the live item, PRs and the job its stamp records, never a guess", async () => {
    const { openExternal } = mount(() => page([PAUSED, DONE]));
    const [paused, done] = await screen.findAllByTestId("loomwright-automate-run");
    fireEvent.click(within(done as HTMLElement).getByRole("button", { expanded: false }));
    const items = within(done as HTMLElement).getAllByTestId("loomwright-automate-item");
    expect(within(items[0] as HTMLElement).getAllByTestId("loomwright-automate-pr").map((b) => b.textContent)).toEqual(["PR #348", "Wave PR #351"]);
    expect(items.map((i) => within(i).getByTestId("loomwright-automate-brief").textContent)).toEqual(["Job: .supervisor/jobs/done/lc-1.md", "No job recorded"]);
    fireEvent.click(within(items[0] as HTMLElement).getByText("Wave PR #351"));
    await waitFor(() => expect(openExternal).toHaveBeenCalledWith(PR(351)));

    fireEvent.click(within(paused as HTMLElement).getByRole("button", { expanded: false }));
    const live = within(paused as HTMLElement).getAllByTestId("loomwright-automate-item");
    expect(live[0]?.textContent).toContain("Skipped: moved to a separate session");
    expect(live[1]?.getAttribute("data-current")).toBe("true");
    expect(within(live[1] as HTMLElement).getByTestId("loomwright-automate-current").textContent).toBe("Now: awaiting_merge on feature/03-live");
    // The word "job" is only ever the brief line: outside those lines, nothing on the tab says it.
    const root = screen.getByTestId("loomwright-automate-runs").cloneNode(true) as HTMLElement;
    for (const brief of root.querySelectorAll('[data-testid="loomwright-automate-brief"]')) brief.remove();
    expect(root.textContent).not.toMatch(/job/i);
  });

  it("opens the run a deep link's ?run= names", async () => {
    mount(() => page([PAUSED, DONE]), { run: "automate-2026-11-30-080000" });
    const [paused, done] = await screen.findAllByTestId("loomwright-automate-run");
    expect(within(done as HTMLElement).queryAllByTestId("loomwright-automate-item")).toHaveLength(0);
    expect(within(paused as HTMLElement).getAllByTestId("loomwright-automate-item")).toHaveLength(2);
  });

  it("pages to older and newer runs by offset", async () => {
    const { fake } = mount((offset) => page(offset === 0 ? [DONE] : [PAUSED], { total: AUTOMATE_RUNS_PAGE + 1, offset }));
    await screen.findByText("automate-2026-12-03-162227", { exact: false });
    expect(screen.queryByTestId("loomwright-automate-newer")).toBeNull();
    fireEvent.click(screen.getByTestId("loomwright-automate-older"));
    await screen.findByText("automate-2026-11-30-080000", { exact: false });
    expect(fake.requestsTo("GET /loomwright/workspaces/:id/automate-runs").map((r) => r.req.query?.offset)).toContain(String(AUTOMATE_RUNS_PAGE));
    expect(screen.queryByTestId("loomwright-automate-older")).toBeNull();
    fireEvent.click(screen.getByTestId("loomwright-automate-newer"));
    await screen.findByText("automate-2026-12-03-162227", { exact: false });
  });

  it("says when there are no runs, and why when the read is refused", async () => {
    mount(() => page([]));
    await waitFor(() => expect(screen.getByTestId("loomwright-automate-runs-state").textContent).toBe("No /automate run has run in this workspace yet."));
    cleanup();
    const fake = fakeBridge();
    fake.route("GET /loomwright/workspaces/:id/automate-runs", () => ({ ok: false, status: 409, body: { error: "workspace_unavailable", message: "/x reads missing" } }));
    render(<AutomateRunsTab api={fake.bridge} workspace={5} data={workspace(5)} reload={() => undefined} action={null} args={{}} pollMs={10} />);
    await waitFor(() => expect(screen.getByTestId("loomwright-automate-runs-state").textContent).toContain("The runs can't be read"));
  });
});

// ---- a parallel run's lanes on its row ------------------------------------------------------------------------------

describe("a parallel run's lanes", () => {
  const RUNNING: LoomwrightAutomateRun = { ...DONE, run_id: "automate-2026-12-08-223227", status: "running", parallel: 3, items: [], checked: 0 };
  const lane = (over: Partial<LaneRunView["lanes"][number]>): LaneRunView["lanes"][number] => ({ lane: "L1", item: ".supervisor/requirements/a.md", state: "running", reason: null, pr: null, questions: 0, counted_tokens: 0, partial: false, ...over });
  const laneRun = (runId: string, lanes: LaneRunView["lanes"]): LaneRunView => ({
    lane_run: 1,
    parent_run_id: runId,
    coordinator_session: 339,
    agent: "lw-manager",
    settled: false,
    coordinator_tokens: 0,
    lane_tokens: 0,
    lanes,
    questions: [],
    read_error: null,
    not_cli_login: [],
    last_stop: null,
  });

  it("lists each lane of a running parallel run under its row, with its state, item, reason and a waiting question", async () => {
    const fake = fakeBridge();
    fake.route("GET /loomwright/workspaces/:id/automate-runs", () => ok(page([RUNNING, DONE])));
    fake.route("GET /loomwright/workspaces/:id/lanes", () =>
      ok({ workspace_id: 5, runs: [laneRun(RUNNING.run_id, [lane({ state: "awaiting_input", reason: "question toolu_1", questions: 1 }), lane({ lane: "L2", item: null, state: "scope_hold" })])] }),
    );
    render(<AutomateRunsTab api={fake.bridge} workspace={5} data={workspace(5)} reload={() => undefined} action={null} args={{}} pollMs={10} />);
    const lanes = await screen.findAllByTestId("loomwright-automate-lane");
    expect(lanes.map((l) => [l.getAttribute("data-lane"), l.getAttribute("data-state")])).toEqual([
      ["L1", "awaiting_input"],
      ["L2", "scope_hold"],
    ]);
    expect(lanes[0]?.textContent).toBe("L1 awaiting input .supervisor/requirements/a.md (question toolu_1)A question waits for your answer on the Queue tab.");
    expect(lanes[1]?.textContent).toBe("L2 scope hold");
    // A finished run reads no lanes.
    const [, done] = screen.getAllByTestId("loomwright-automate-run");
    expect(within(done as HTMLElement).queryByTestId("loomwright-automate-lanes")).toBeNull();
  });

  it("shows nothing when the kernel links no lanes to the run", async () => {
    const fake = fakeBridge();
    fake.route("GET /loomwright/workspaces/:id/automate-runs", () => ok(page([RUNNING])));
    fake.route("GET /loomwright/workspaces/:id/lanes", () => ok({ workspace_id: 5, runs: [laneRun("automate-other", [lane({})])] }));
    render(<AutomateRunsTab api={fake.bridge} workspace={5} data={workspace(5)} reload={() => undefined} action={null} args={{}} pollMs={10} />);
    await screen.findByTestId("loomwright-automate-run");
    await waitFor(() => expect(fake.requestsTo("GET /loomwright/workspaces/:id/lanes").length).toBeGreaterThan(0));
    expect(screen.queryByTestId("loomwright-automate-lanes")).toBeNull();
  });
});

// ---- lc-7: meta-branch runs and the Backlogs section ----------------------------------------------------------------

const RQ = ".supervisor/requirements";
const plan = (path: string, items: readonly [string, boolean][], runs: LoomwrightBacklogPlan["runs"] = [], over: Partial<LoomwrightBacklogPlan> = {}): LoomwrightBacklogPlan => ({
  kind: "plan",
  path,
  origin: "meta",
  title: path.slice(path.lastIndexOf("/") + 1),
  status: null,
  index: false,
  items: items.map(([p, checked]) => ({ path: p, checked })),
  runs,
  ...over,
});
const P28L = plan(`${RQ}/phase-8-28/_BACKLOG-2026-12-04-090000-28l-generic-claim.md`, [[`${RQ}/phase-8-28/2026-12-04-090000-28l-x.md`, false]], [], { title: "28l: generic claim" });
const PAUTH = plan(`${RQ}/auth-switch/_BACKLOG-2026-11-08-133104-switch-auth.md`, [[`${RQ}/auth-switch/a.md`, false], [`${RQ}/auth-switch/b.md`, false]], [{ run_id: "automate-2026-11-28-074140", status: "done", origin: "meta" }], { title: "Switch auth" });
const PINDEX = plan(`${RQ}/wright-aware/_BACKLOG-2026-11-21-230600-wa.md`, [[`${RQ}/wright-aware/c.md`, true]], [], { title: "Wright aware", index: true, status: "done (index document)" });

/** A workspace read whose backlog report body gives `items` their states. */
function withBoard(items: readonly [string, string][]): LoomwrightWorkspaceResponse {
  const totals: Record<string, number> = {};
  for (const [, st] of items) totals[st] = (totals[st] ?? 0) + 1;
  return workspace(5, { bodies: { backlog: { schema_version: 1, item_count: items.length, totals, items: items.map(([item, state]) => ({ item, state, evidence: "" })), stale_runs: [] } } });
}

describe("AutomateRunsTab, lc-7", () => {
  it("says which meta branch it read, and a meta run reading `running` is never shown as live", async () => {
    const stale: LoomwrightAutomateRun = { ...(DONE as Extract<LoomwrightAutomateRun, { kind: "run" }>), origin: "meta", run_id: "automate-2026-10-20-112616-L2", status: "running" };
    mount(() => page([stale], { meta: { branch: "loomwright-meta", commit: "60ab8b4b1dae817f3e0970e4eb0f01ca039afffb" } }));
    expect((await screen.findByTestId("loomwright-automate-meta")).textContent).toBe("Includes runs read from loomwright-meta at 60ab8b4b (as last fetched).");
    // The line shows 8 characters of the commit; its Copy control copies the whole sha.
    const written: string[] = [];
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: async (text: string) => void written.push(text) } });
    await act(async () => {
      fireEvent.click(screen.getByTestId("loomwright-automate-meta-copy"));
    });
    expect(written).toEqual(["60ab8b4b1dae817f3e0970e4eb0f01ca039afffb"]);
    Reflect.deleteProperty(navigator, "clipboard");
    const row = screen.getByTestId("loomwright-automate-run");
    expect(row.textContent).toContain("Running (not live here)");
    expect(within(row).getByTestId("loomwright-automate-facts").textContent).toMatch(/^Read from loomwright-meta · /);
  });

  it("says why when the meta branch can't be read", async () => {
    mount(() => page([DONE], { meta: { branch: "loomwright-meta", error: "no_ref" } }));
    expect((await screen.findByTestId("loomwright-automate-meta")).textContent).toContain("Run history on loomwright-meta can't be read (no_ref)");
    expect(screen.queryByTestId("loomwright-automate-meta-copy")).toBeNull();
  });

  it("lists backlogs with work to do first, a never-run one marked, joined to the board's item states", async () => {
    mount(() => page([DONE], { plans: [P28L, PAUTH, PINDEX] }), {}, withBoard([
      ["phase-8-28/2026-12-04-090000-28l-x", "open"],
      ["auth-switch/a", "done"],
      ["auth-switch/b", "abandoned"],
      ["wright-aware/c", "done"],
    ]));
    expect((await screen.findByTestId("loomwright-backlogs-state")).textContent).toBe("Backlogs: 1 plan doc with work still to do · 1 never run");
    const plans = screen.getAllByTestId("loomwright-plan");
    expect(plans.map((p) => [p.getAttribute("data-plan"), p.getAttribute("data-never-run")])).toEqual([[P28L.path, "true"]]);
    expect(within(plans[0] as HTMLElement).getByTestId("loomwright-plan-facts").textContent).toBe("phase-8-28 · Never run · 1 still to do · 1 open · read from the meta branch");
    fireEvent.click(screen.getByTestId("loomwright-backlogs-all"));
    const all = screen.getAllByTestId("loomwright-plan");
    expect(all.map((p) => p.getAttribute("data-pending"))).toEqual(["1", "0", "0"]);
    expect(within(all[1] as HTMLElement).getByTestId("loomwright-plan-facts").textContent).toBe("auth-switch · Nothing left to do · 1 done · 1 abandoned · 1 run · read from the meta branch");
    expect(within(all[2] as HTMLElement).getByTestId("loomwright-plan-facts").textContent).toBe("wright-aware · Nothing left to do · 1 done · no run · read from the meta branch");
  });

  it("marks an index-stamped plan with open items and no run as never run: the stamp is the doc's, not its items'", async () => {
    const indexed = { ...P28L, index: true, status: "done (index document — nothing to implement)" };
    mount(() => page([DONE], { plans: [indexed] }), {}, withBoard([["phase-8-28/2026-12-04-090000-28l-x", "open"]]));
    expect((await screen.findByTestId("loomwright-plan")).getAttribute("data-never-run")).toBe("true");
  });

  it("opens a plan to its items with board states, and links each run that worked on it to that run", async () => {
    mount(() => page([DONE], { plans: [PAUTH] }), {}, withBoard([["auth-switch/a", "open"]]));
    const row = await screen.findByTestId("loomwright-plan");
    fireEvent.click(within(row).getByRole("button", { name: "Items" }));
    expect(within(row).getAllByTestId("loomwright-plan-item").map((i) => i.getAttribute("data-state"))).toEqual(["open", "none"]);
    expect(within(row).getAllByTestId("loomwright-plan-item")[1]?.textContent).toContain("Not on the board");
    expect(within(row).getByRole("link").getAttribute("href")).toBe("#/loomwright/5/automate-runs?run=automate-2026-11-28-074140");
  });

  it("counts an item the board has no row for as settled when a run checked it off", async () => {
    const moved = { ...PAUTH, items: [{ path: `${RQ}/github-app/gone.md`, checked: false, run_check: "abandoned" as const }, { path: `${RQ}/github-app/left.md`, checked: false, run_check: null }] };
    mount(() => page([DONE], { plans: [moved] }), {}, withBoard([]));
    expect((await screen.findByTestId("loomwright-plan")).getAttribute("data-pending")).toBe("1");
  });

  it("falls back to each plan's own check marks, and says so, when the backlog report hasn't been read", async () => {
    mount(() => page([DONE], { plans: [PAUTH] }), {}, workspace(5, { bodies: {} }));
    expect(await screen.findByTestId("loomwright-backlogs-no-board")).toBeTruthy();
    expect(screen.getByTestId("loomwright-plan").getAttribute("data-pending")).toBe("2");
  });

  it("polls while this checkout's run is running, never for a meta copy that reads running", async () => {
    const stale: LoomwrightAutomateRun = { ...(DONE as Extract<LoomwrightAutomateRun, { kind: "run" }>), origin: "meta", status: "running" };
    const { fake } = mount(() => page([stale], { meta: { branch: "m", commit: "a".repeat(40) } }));
    await screen.findByTestId("loomwright-automate-run");
    await new Promise((r) => setTimeout(r, 60));
    expect(fake.requestsTo("GET /loomwright/workspaces/:id/automate-runs")).toHaveLength(1);
  });
});

// ---- lc-9: folder backlogs and a run's details on click ------------------------------------------------------------

describe("AutomateRunsTab, lc-9", () => {
  it("opening a run reads its details: where from, run config, current block and its whole timeline", async () => {
    const fake = fakeBridge();
    fake.route("GET /loomwright/workspaces/:id/automate-runs", () => ok(page([DONE])));
    fake.route("GET /loomwright/workspaces/:id/automate-runs/:run_id", (req) =>
      ok({
        workspace_id: 5,
        run: DONE,
        meta: { branch: "loomwright-meta", commit: "60ab8b4b1dae817f3e0970e4eb0f01ca039afffb" },
        config: ["mode: safe | limit: 5", "parallel: 2"],
        current: [],
        progress: [
          { at: "2026-12-03T10:52:27Z", text: "run created from backlog x (--parallel 2)" },
          { at: null, text: `fleet closeout: L1 ${String(req.params?.run_id)} done` },
        ],
        progress_cut: 3,
      }),
    );
    render(<AutomateRunsTab api={fake.bridge} workspace={5} data={workspace(5)} reload={() => undefined} action={null} args={{}} pollMs={10} />);
    const row = await screen.findByTestId("loomwright-automate-run");
    expect(fake.requestsTo("GET /loomwright/workspaces/:id/automate-runs/:run_id")).toHaveLength(0);
    fireEvent.click(within(row).getByRole("button", { expanded: false }));
    const details = await within(row).findByTestId("loomwright-run-details");
    expect(fake.requestsTo("GET /loomwright/workspaces/:id/automate-runs/:run_id")[0]?.req.params).toEqual({ id: 5, run_id: "automate-2026-12-03-162227" });
    expect(details.textContent).toContain("loomwright-meta at 60ab8b4b");
    expect(within(details).getByTestId("loomwright-run-config").textContent).toBe("mode: safe | limit: 5 · parallel: 2");
    expect(within(details).getAllByTestId("loomwright-run-step").map((s) => s.textContent?.trim())).toEqual([
      expect.stringContaining("run created from backlog x (--parallel 2)"),
      "fleet closeout: L1 automate-2026-12-03-162227 done",
    ]);
    expect(within(details).getByTestId("loomwright-run-progress-cut").textContent).toBe("The 3 oldest steps are not shown; the newest 2 are.");
    expect(within(row).getAllByTestId("loomwright-automate-item")).toHaveLength(2);
  });

  it("shows a folder backlog as Folder: <name>, never run, settled by each item's own stamp", async () => {
    const folder: LoomwrightBacklogPlan = {
      kind: "folder",
      path: `${RQ}/archive-approved`,
      origin: "meta",
      title: "archive-approved",
      status: null,
      index: false,
      items: [
        { path: `${RQ}/archive-approved/01-a.md`, checked: false, run_check: null, status: "open" },
        { path: `${RQ}/archive-approved/02-b.md`, checked: false, run_check: null, status: "done" },
        { path: `${RQ}/archive-approved/03-c.md`, checked: false, run_check: "skipped", status: "open" },
      ],
      runs: [],
    };
    mount(() => page([DONE], { plans: [folder] }), {}, withBoard([]));
    // A folder backlog waits behind Show all, even with work in it: Start can't take a folder.
    fireEvent.click(await screen.findByTestId("loomwright-backlogs-all"));
    const row = await screen.findByTestId("loomwright-plan");
    expect(row.textContent).toContain("Folder: archive-approved");
    expect(row.getAttribute("data-never-run")).toBe("true");
    expect(within(row).getByTestId("loomwright-plan-facts").textContent).toBe("Never run · 2 still to do · 2 open · 1 done · read from the meta branch");
  });

  it("counts parked, proposed and follow-up items by name, never as still to do, from the board or the item's own stamp", async () => {
    const folder: LoomwrightBacklogPlan = {
      kind: "folder",
      path: `${RQ}/meta-sync-followups`,
      origin: "meta",
      title: "meta-sync-followups",
      status: null,
      index: false,
      items: [
        { path: `${RQ}/meta-sync-followups/01-a.md`, checked: false, run_check: null, status: "parked" },
        { path: `${RQ}/meta-sync-followups/02-b.md`, checked: false, run_check: null, status: "proposed" },
        { path: `${RQ}/meta-sync-followups/03-c.md`, checked: false, run_check: null, status: "open" },
        { path: `${RQ}/meta-sync-followups/04-d.md`, checked: false, run_check: null, status: "brief_shipped" },
        { path: `${RQ}/meta-sync-followups/05-e.md`, checked: false, run_check: null, status: "open" },
      ],
      runs: [],
    };
    // A board `follow_up` (a dismissed-finding draft the owner marked follow-up) is not runnable until bundled: waiting too.
    mount(() => page([DONE], { plans: [folder] }), {}, withBoard([["meta-sync-followups/03-c", "parked"], ["meta-sync-followups/05-e", "follow_up"]]));
    // A folder backlog waits behind Show all, even with work in it: Start can't take a folder.
    fireEvent.click(await screen.findByTestId("loomwright-backlogs-all"));
    const row = await screen.findByTestId("loomwright-plan");
    expect(row.getAttribute("data-pending")).toBe("1");
    expect(within(row).getByTestId("loomwright-plan-facts").textContent).toBe("Never run · 1 still to do · 1 proposed · 2 parked · 1 follow up · 1 brief shipped · read from the meta branch");
  });

  it("badges a plan Waiting, not Settled, when nothing is left to run but parked work remains", async () => {
    const folder: LoomwrightBacklogPlan = {
      kind: "folder",
      path: `${RQ}/provider-routing`,
      origin: "meta",
      title: "provider-routing",
      status: null,
      index: false,
      items: [
        { path: `${RQ}/provider-routing/01-a.md`, checked: false, run_check: null, status: "done" },
        { path: `${RQ}/provider-routing/02-b.md`, checked: false, run_check: null, status: "parked" },
      ],
      runs: [{ run_id: "automate-2026-11-28-074140", status: "done", origin: "meta" }],
    };
    mount(() => page([DONE], { plans: [folder] }), {}, withBoard([]));
    // Nothing to run, so it is hidden with the settled plans until the owner shows all.
    expect((await screen.findByTestId("loomwright-backlogs-state")).textContent).toBe("Backlogs: 0 plan docs with work still to do");
    fireEvent.click(screen.getByTestId("loomwright-backlogs-all"));
    const row = screen.getByTestId("loomwright-plan");
    expect(row.getAttribute("data-pending")).toBe("0");
    expect(row.textContent).toContain("Waiting");
    expect(within(row).getByTestId("loomwright-plan-facts").textContent).toBe("Nothing left to do · 1 parked · 1 done · 1 run · read from the meta branch");
  });

  it("takes a run's done check-off or the item's own stamp over a board that has no row or says only open", async () => {
    const p: LoomwrightBacklogPlan = {
      ...PAUTH,
      items: [
        { path: `${RQ}/auth-switch/a.md`, checked: false, run_check: "done", status: "open" },
        { path: `${RQ}/auth-switch/b.md`, checked: false, run_check: null, status: "abandoned" },
        { path: `${RQ}/auth-switch/c.md`, checked: true, run_check: "done", status: "done" },
      ],
    };
    mount(() => page([DONE], { plans: [p] }), {}, withBoard([["auth-switch/c", "open"]]));
    // Nothing is left to do (D186: the run finished c), so the plan waits behind Show all.
    fireEvent.click(await screen.findByTestId("loomwright-backlogs-all"));
    const row = (await screen.findAllByTestId("loomwright-plan"))[0] as HTMLElement;
    fireEvent.click(within(row).getByRole("button", { name: "Items" }));
    expect(within(row).getAllByTestId("loomwright-plan-item").map((i) => i.getAttribute("data-state"))).toEqual(["done", "abandoned", "done"]);
    // D186 (2026-12-24): a run finished c while the saved board reads it open: done, and its line says both. (Before, by
    // D170, only the plan's tick settled it, so it read "done in this plan"; unticked, it was still to do.)
    expect(row.getAttribute("data-pending")).toBe("0");
    expect(within(row).getAllByTestId("loomwright-plan-item-place")[2]?.textContent).toBe("Done in a run (the saved board still says open)");
  });
});

// ---- lq5: Start from a plan, and the Manager's answers on a run -----------------------------------------------------

describe("D117: who answered a Timeline step", () => {
  // The live run file's lines (automate-2026-12-09-005520, lines 135 and 146): both read "owner answered".
  const L19 = "scope re-gate: L19 owner answered LP-SCOPE: Extend Touches (via studio)";
  const L22 = "scope re-gate: L22 owner answered LP-SCOPE: Extend Touches (via studio-manager)";

  it("the owner's own answer reads as yours", () => {
    expect(stepAnswerer({ at: null, text: L19, answered_by: { role: "owner", agent: null, mode: null }, answered_by_source: "studio" })).toBe("Answered by you.");
  });

  it("the Manager's answer says so, and that the line's \"owner answered\" is not you", () => {
    expect(stepAnswerer({ at: null, text: L22, answered_by: { role: "manager", agent: "lw-manager", mode: "auto" }, answered_by_source: "studio" })).toBe(
      'Answered by Manager (auto mode), lw-manager. Not you: the run file says "owner answered" for every answer.',
    );
  });

  it("a line Studio never saw says it is the run file's word, and a step that is no answer has none", () => {
    expect(stepAnswerer({ at: null, text: "scope re-gate: L13 owner answered LP-SCOPE: Extend Touches (via claude-code)", answered_by: { role: "owner", agent: null, mode: null }, answered_by_source: "run_file" })).toBe(
      "Answered by you (as the run file records it).",
    );
    expect(stepAnswerer({ at: null, text: "picked x.md" })).toBeNull();
  });

  it("the Timeline shows it beside the step", async () => {
    const fake = fakeBridge();
    fake.route("GET /loomwright/workspaces/:id/automate-runs", () => ok(page([DONE])));
    fake.route("GET /loomwright/workspaces/:id/automate-runs/:run_id", () =>
      ok({
        workspace_id: 5, run: DONE, meta: null, config: [], current: [], progress_cut: 0,
        progress: [
          { at: "2026-12-15T16:49:22Z", text: L19, answered_by: { role: "owner", agent: null, mode: null }, answered_by_source: "studio" },
          { at: "2026-12-16T19:48:47Z", text: L22, answered_by: { role: "manager", agent: "lw-manager", mode: "auto" }, answered_by_source: "studio" },
        ],
      }),
    );
    render(<AutomateRunsTab api={fake.bridge} workspace={5} data={workspace(5)} reload={() => undefined} action={null} args={{}} pollMs={10} />);
    const row = await screen.findByTestId("loomwright-automate-run");
    fireEvent.click(within(row).getByRole("button", { expanded: false }));
    const details = await within(row).findByTestId("loomwright-run-details");
    expect(within(details).getAllByTestId("loomwright-run-step-answerer").map((s) => s.textContent?.trim())).toEqual([
      "Answered by you.",
      'Answered by Manager (auto mode), lw-manager. Not you: the run file says "owner answered" for every answer.',
    ]);
  });
});

describe("AutomateRunsTab, lq5", () => {
  const CHECKOUT_PLAN: LoomwrightBacklogPlan = {
    kind: "plan",
    path: ".supervisor/requirements/lw-queue/_BACKLOG-lq.md",
    origin: "checkout",
    title: "Queue work",
    status: null,
    index: false,
    items: [{ path: "lw-queue/a", checked: false }],
    runs: [],
  };

  it("every plan row has Start: a checkout plan and a meta-branch plan both start, and Options is on each", async () => {
    const metaPath = ".supervisor/requirements/m/_BACKLOG-m.md";
    const fake = fakeBridge();
    fake.route("GET /loomwright/workspaces/:id/automate-runs", () => ok(page([DONE], { plans: [CHECKOUT_PLAN, { ...CHECKOUT_PLAN, path: metaPath, origin: "meta", items: [{ path: "m/a", checked: false }, { path: "m/b", checked: false }] }] })));
    fake.route("GET /loomwright/workspaces/:id/manager", () => ok({ workspace_id: 5, manager: "lw-manager", set_at: null }));
    fake.route("POST /loomwright/workspaces/:id/actions/:action/start", (req) => {
      expect(req.body).toEqual({ args: ["--backlog", CHECKOUT_PLAN.path] });
      return ok({ mode: "auto", run: { id: 1, workspace_id: 5, action: "automate", args: null, started_by: "owner", mode_at_start: "auto", approval_id: null, session_id: null, status: "done", outcome: "queued: run queue 7, lw-manager's run", started_at: "t", finished_at: "t" }, step: null, deduped: false });
    });
    render(<AutomateRunsTab api={fake.bridge} workspace={5} data={workspace(5, { bodies: {}, actions: [entry("automate", { mode: "auto" })] })} reload={() => undefined} action={null} args={{}} pollMs={10_000} />);
    const plans = await screen.findAllByTestId("loomwright-plan");
    const buttons = plans.map((p) => within(p).getByTestId("loomwright-plan-start-button") as HTMLButtonElement);
    await waitFor(() => expect(buttons.map((b) => b.disabled)).toEqual([false, false]));
    expect(within(plans[1] as HTMLElement).getByTestId("loomwright-plan-start-options")).toBeTruthy();
    expect(within(plans[1] as HTMLElement).getByTestId("loomwright-plan-start").textContent).not.toMatch(/can't start it/);
    expect(screen.getByTestId("loomwright-backlogs-legend").textContent).toMatch(/Open: a run has worked on it and items are still to do/);
    fireEvent.click(buttons[0] as HTMLButtonElement);
    // Off the Queue tab the queue isn't read, so the row points there for the place.
    expect((await within(plans[0] as HTMLElement).findByTestId("loomwright-plan-start-outcome")).textContent).toBe("Queued. See the Queue tab for its place.");
  });

  it("an opened run lists only its own Manager answers", async () => {
    const fake = fakeBridge();
    fake.route("GET /loomwright/workspaces/:id/automate-runs", () => ok(page([DONE])));
    fake.route("GET /loomwright/workspaces/:id/automate-runs/:run_id", () => ok({ workspace_id: 5, run: DONE, meta: null, config: [], current: [], progress: [], progress_cut: 0 }));
    const answer = (id: number, run_id: string) => ({ id, at: "2026-12-06T10:00:00.000Z", by: "lw-manager", kind: "run_stop_question", workspace_id: 5, run_id, session: 1, question: `Q${id}`, answer: "Yes", citations: [{ file: "a.md", quote: "q" }] });
    fake.route("GET /loomwright/workspaces/:id/manager/answers", () => ok({ workspace_id: 5, answers: [answer(2, DONE.run_id), answer(1, "other-run")] }));
    render(<AutomateRunsTab api={fake.bridge} workspace={5} data={workspace(5)} reload={() => undefined} action={null} args={{}} pollMs={10_000} />);
    const row = await screen.findByTestId("loomwright-automate-run");
    fireEvent.click(within(row).getByRole("button", { expanded: false }));
    const answers = await within(row).findByTestId("loomwright-run-answers");
    expect(within(answers).getAllByTestId("loomwright-answer").map((a) => a.getAttribute("data-answer"))).toEqual(["2"]);
    expect(answers.textContent).toMatch(/lw-manager answered a run's question/);
  });
});

// 2026-12-11: the Manager's answers on an opened run were read once (`busy` was `() => false`), so a new auto-mode
// answer or waiver never showed until the tab was remounted.
describe("AutomateRunsTab, live answers", () => {
  const answer = (id: number, run_id: string) => ({ id, at: "2026-12-06T10:00:00.000Z", by: "lw-manager", kind: "run_stop_question", workspace_id: 5, run_id, session: 1, question: `Q${id}`, answer: "Yes", citations: [{ file: "a.md", quote: "q" }] });

  function mountOpened(run: LoomwrightAutomateRun, pollMs: number) {
    const fake = fakeBridge();
    let answers: ReturnType<typeof answer>[] = [];
    fake.route("GET /loomwright/workspaces/:id/automate-runs", () => ok(page([run])));
    fake.route("GET /loomwright/workspaces/:id/automate-runs/:run_id", () => ok({ workspace_id: 5, run, meta: null, config: [], current: [], progress: [], progress_cut: 0 }));
    fake.route("GET /loomwright/workspaces/:id/manager/answers", () => ok({ workspace_id: 5, answers }));
    render(<AutomateRunsTab api={fake.bridge} workspace={5} data={workspace(5)} reload={() => undefined} action={null} args={{ run: run.kind === "run" ? run.run_id : "" }} pollMs={pollMs} />);
    return { fake, answer: (a: ReturnType<typeof answer>) => (answers = [a, ...answers]) };
  }

  afterEach(() => {
    vi.useRealTimers();
  });

  it("an unfinished (paused) run in this checkout reads its answers again, so a new answer shows", async () => {
    const { fake, answer: give } = mountOpened(PAUSED, 10);
    await screen.findByTestId("loomwright-run-details");
    give(answer(9, PAUSED.kind === "run" ? PAUSED.run_id : ""));
    expect((await screen.findByTestId("loomwright-run-answers")).textContent).toMatch(/lw-manager answered/);
    // The paused run is unfinished: the list and its details keep reading too.
    await waitFor(() => expect(fake.requestsTo("GET /loomwright/workspaces/:id/automate-runs").length).toBeGreaterThan(1));
    await waitFor(() => expect(fake.requestsTo("GET /loomwright/workspaces/:id/automate-runs/:run_id").length).toBeGreaterThan(1));
  });

  it("a done run's answers are read again at the idle interval, not never", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const { fake, answer: give } = mountOpened(DONE, 10);
    await screen.findByTestId("loomwright-run-details");
    // The details show before the answers' first read is sent; count from that read, never from mount.
    await waitFor(() => expect(fake.requestsTo("GET /loomwright/workspaces/:id/manager/answers").length).toBeGreaterThan(0));
    const before = fake.requestsTo("GET /loomwright/workspaces/:id/manager/answers").length;
    await new Promise((r) => setTimeout(r, 200));
    expect(fake.requestsTo("GET /loomwright/workspaces/:id/manager/answers")).toHaveLength(before);
    give(answer(3, DONE.kind === "run" ? DONE.run_id : ""));
    await vi.advanceTimersByTimeAsync(IDLE_POLL_MS);
    await waitFor(() => expect(fake.requestsTo("GET /loomwright/workspaces/:id/manager/answers").length).toBeGreaterThan(before), { timeout: 3000 });
    expect((await screen.findByTestId("loomwright-run-answers", {}, { timeout: 3000 })).textContent).toMatch(/lw-manager answered/);
  });
});

describe("AutomateRunsTab, 28r: the meta branch's source and freshness", () => {
  const META = { branch: "loomwright-meta", commit: "4c994eb7aa00000000000000000000000000000a" };
  const NOW = Date.parse("2026-12-06T12:12:00.000Z");

  it("names the mirror and when it was fetched", () => {
    const words = metaWords(META, { source: "mirror", fetched_at: "2026-12-06T12:00:00.000Z", last_failure: null }, NOW);
    expect(words).toMatch(/^Includes runs read from loomwright-meta at 4c994eb7, fetched \d\d:\d\d, 6 Dec \(12 min ago\)\. Refresh fetches it again\.$/);
  });

  it("says a checkout read is as the checkout last fetched it, and that Refresh fetches", () => {
    expect(metaWords(META, { source: "checkout", fetched_at: null, last_failure: null }, NOW)).toBe(
      "Includes runs read from loomwright-meta at 4c994eb7, as this checkout last fetched it. Refresh to fetch the latest.",
    );
  });

  it("says when the last fetch failed, and why", () => {
    const words = metaWords(META, { source: "mirror", fetched_at: "2026-12-06T12:00:00.000Z", last_failure: { at: "2026-12-06T12:10:00.000Z", reason: "fetch_failed: could not resolve host" } }, NOW);
    expect(words).toMatch(/ The last fetch failed at \d\d:\d\d, 6 Dec \(2 min ago\): fetch_failed: could not resolve host\.$/);
  });

  it("reads as before with no freshness (an older kernel)", () => {
    expect(metaWords(META, undefined, NOW)).toBe("Includes runs read from loomwright-meta at 4c994eb7 (as last fetched).");
    expect(metaWords(null, { source: "mirror", fetched_at: null, last_failure: null }, NOW)).toBeNull();
  });

  it("reads the runs again when the workspace read changes (a Refresh landed)", async () => {
    let reads = 0;
    const fake = fakeBridge();
    fake.route("GET /loomwright/workspaces/:id/automate-runs", () => {
      reads += 1;
      return ok(page([], { meta: META, meta_freshness: { source: "checkout", fetched_at: null, last_failure: null } }));
    });
    const props = { api: fake.bridge, workspace: 5, reload: () => undefined, action: null, args: {}, pollMs: 10_000 };
    const view = render(<AutomateRunsTab {...props} data={workspace(5)} />);
    await screen.findByTestId("loomwright-automate-meta");
    expect(reads).toBe(1);
    view.rerender(<AutomateRunsTab {...props} data={workspace(5)} />);
    await waitFor(() => expect(reads).toBe(2));
  });
});

describe("the default backlog list: plan docs with work, the rest behind Show all", () => {
  const FOLDER: LoomwrightBacklogPlan = { kind: "folder", path: `${RQ}/archive-approved`, origin: "checkout", title: "archive-approved", status: null, index: false, items: [{ path: `${RQ}/archive-approved/01-a.md`, checked: false }], runs: [] };
  const SETTLED = plan(`${RQ}/done-work/_BACKLOG-2026-11-01-000000-done.md`, [[`${RQ}/done-work/d.md`, false]], [], { title: "Done work" });
  const CONFLICTED = plan(`${RQ}/_BACKLOG-2026-12-05-153000-all-open-items.md`, [[`${RQ}/x/one.md`, false], [`${RQ}/x/two.md`, false]], [], { title: "All open items" });
  const BOARD: readonly [string, string][] = [
    ["archive-approved/01-a", "conflict"],
    ["done-work/d", "done"],
    // A conflict is work the board says is unsettled: it shows, never hidden as noise.
    ["x/one", "conflict"],
    ["x/two", "conflict"],
    ["phase-8-28/2026-12-04-090000-28l-x", "open"],
  ];
  const shownPaths = (): (string | null)[] => screen.queryAllByTestId("loomwright-plan").map((p) => p.getAttribute("data-plan"));

  it("splits by kind and by the board's pending count, and names what Show all adds", () => {
    const states = boardStates(withBoard(BOARD).bodies.backlog);
    const views = [CONFLICTED, FOLDER, SETTLED, P28L].map((p) => ({ plan: p, view: planView(p, states) }));
    const split = splitBacklogs(views);
    expect(split.open.map((v) => v.plan.path)).toEqual([CONFLICTED.path, P28L.path]);
    expect([split.folders, split.settled]).toEqual([1, 1]);
    expect(hiddenWords(1, 1)).toBe("1 folder and 1 settled plan doc");
    expect(hiddenWords(38, 0)).toBe("38 folders");
    expect(hiddenWords(0, 23)).toBe("23 settled plan docs");
    expect(hiddenWords(0, 0)).toBe("");
  });

  it("shows only plan docs with work by default; Show all reveals folders and settled plans after them, and hides them again", async () => {
    mount(() => page([DONE], { plans: [FOLDER, SETTLED, CONFLICTED, P28L] }), {}, withBoard(BOARD));
    expect((await screen.findByTestId("loomwright-backlogs-state")).textContent).toBe("Backlogs: 2 plan docs with work still to do · 2 never run");
    expect(shownPaths()).toEqual([CONFLICTED.path, P28L.path]);
    expect(screen.queryByTestId("loomwright-backlogs-none")).toBeNull();
    const toggle = screen.getByTestId("loomwright-backlogs-all");
    expect(toggle.textContent).toBe("Show all 4 backlogs (2 hidden: 1 folder and 1 settled plan doc)");
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(toggle);
    expect(shownPaths()).toEqual([CONFLICTED.path, P28L.path, FOLDER.path, SETTLED.path]);
    expect(toggle.textContent).toBe("Show only plan docs with work to do");
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    fireEvent.click(toggle);
    expect(shownPaths()).toEqual([CONFLICTED.path, P28L.path]);
  });

  it("says so when no plan doc has work, and still offers the hidden backlogs", async () => {
    mount(() => page([DONE], { plans: [FOLDER, SETTLED] }), {}, withBoard(BOARD));
    expect((await screen.findByTestId("loomwright-backlogs-state")).textContent).toBe("Backlogs: 0 plan docs with work still to do");
    expect(screen.getByTestId("loomwright-backlogs-none").textContent).toBe("No plan doc has work still to do.");
    expect(shownPaths()).toEqual([]);
    fireEvent.click(screen.getByTestId("loomwright-backlogs-all"));
    expect(screen.queryByTestId("loomwright-backlogs-none")).toBeNull();
    expect(shownPaths()).toEqual([FOLDER.path, SETTLED.path]);
  });

  it("offers no toggle when nothing is hidden, and a search reaches a hidden folder without it", async () => {
    mount(() => page([DONE], { plans: [CONFLICTED] }), {}, withBoard(BOARD));
    await screen.findByTestId("loomwright-plan");
    expect(screen.queryByTestId("loomwright-backlogs-all")).toBeNull();
    cleanup();
    tabsWith([FOLDER, CONFLICTED], "archive");
    await waitFor(() => expect(shownPaths()).toEqual([FOLDER.path]));
    expect(screen.getByTestId("loomwright-backlogs-state").textContent).toBe("Backlogs: 1 of 1 matching with work still to do");
    expect(screen.queryByTestId("loomwright-backlogs-all")).toBeNull();
  });

  /** The tab with `query` already typed (the screen's search box passes it down). */
  function tabsWith(plans: readonly LoomwrightBacklogPlan[], query: string): void {
    const fake = fakeBridge();
    fake.route("GET /loomwright/workspaces/:id/automate-runs", () => ok(page([DONE], { plans })));
    render(<AutomateRunsTab api={fake.bridge} workspace={5} data={withBoard(BOARD)} reload={() => undefined} action={null} args={{}} pollMs={IDLE_POLL_MS} query={query} />);
  }
});

describe("lane words (2026-12-11)", () => {
  it("joins three or more lanes in a row, lists the rest", () => {
    expect(laneNames(["L1", "L2", "L3"])).toBe("L1–L3");
    expect(laneNames(["L4", "L5"])).toBe("L4, L5");
    expect(laneNames(["L1", "L3", "L4", "L5", "L6", "L9"])).toBe("L1, L3–L6, L9");
  });

  it("sums a parent's lanes by state in lane order", () => {
    const l = (lane: string, status: string, pause_reason: string | null = null) => ({ lane, status, pause_reason });
    expect(laneSummaryText([l("L1", "done"), l("L2", "done"), l("L3", "done"), l("L4", "paused", "awaiting_merge"), l("L5", "paused", "awaiting_merge")])).toBe("L1–L3 done · L4, L5 waiting for merge");
    expect(laneSummaryText([l("L1", "running"), l("L2", "paused", "awaiting_owner"), l("L3", "paused")])).toBe("L1 running · L2 paused (awaiting owner) · L3 paused");
  });
});


// 2026-12-23 (owner): the running run leads, on the Runs list and among the backlog plans.
describe("running first (2026-12-23)", () => {
  it("runSections lists a running run before a paused one inside In progress", () => {
    const RUNNING: LoomwrightAutomateRun = { ...(PAUSED as Extract<LoomwrightAutomateRun, { kind: "run" }>), run_id: "automate-2026-12-17-202218", status: "running", pause_reason: null };
    const sections = runSections([PAUSED, RUNNING, DONE]);
    expect(sections.map((s) => [s.key, s.runs.map((r) => r.run_id)])).toEqual([
      ["in_progress", ["automate-2026-12-17-202218", "automate-2026-11-30-080000"]],
      ["done", ["automate-2026-12-03-162227"]],
    ]);
  });

  it("runningPlansFirst moves a plan whose run is running ahead of Never run and Open plans, keeping the rest in order", () => {
    const never = plan(`${RQ}/a/_BACKLOG-never.md`, [[`${RQ}/a/1.md`, false]]);
    const open = plan(`${RQ}/b/_BACKLOG-open.md`, [[`${RQ}/b/1.md`, false]], [{ run_id: "automate-2026-12-01-000000", status: "done", origin: "meta" }]);
    const live = plan(`${RQ}/c/_BACKLOG-all.md`, [[`${RQ}/c/1.md`, false]], [{ run_id: "automate-2026-12-17-202218", status: "running", origin: "checkout", own: true }], { title: "All open items, one parallel run" });
    const reads = { paused: [], lanes: [], running: null, known: true };
    const order = runningPlansFirst([never, open, live].map((p) => ({ plan: p })), reads).map((v) => v.plan.title);
    expect(order).toEqual(["All open items, one parallel run", "_BACKLOG-never.md", "_BACKLOG-open.md"]);
    // Before the paused-runs read lands (the row reads "Reading its run"), the plan's own run already ranks it first.
    expect(runningPlansFirst([never, open, live].map((p) => ({ plan: p })), { ...reads, known: false }).map((v) => v.plan.title)[0]).toBe("All open items, one parallel run");
  });
});
