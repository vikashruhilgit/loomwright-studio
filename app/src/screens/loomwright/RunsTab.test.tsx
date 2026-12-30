// @vitest-environment jsdom
// D188: the one Runs tab. Its cards, plans and finished runs, the quick filter and its counts, links to one run, and
// what a run opens to: its items with their check-off or reason, their PRs (opened only through the bridge) and the job
// each stamp records.
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Approval, LaneRunView, LoomwrightAutomateRun, LoomwrightAutomateRunsResponse, LoomwrightBacklogPlan, LoomwrightWorkspaceResponse, PausedRunView, RequirementFacts, RequirementFile } from "../../api/contract";
import { fakeBridge, ok } from "../../store/fake-bridge";
import { RunsTab } from "./RunsTab";
import { AUTOMATE_RUNS_PAGE, laneNames, laneSummaryText, metaWords, placePlans, planName, restWords, runCards, runName, runTimes, stepAnswerer } from "./runs-model";
import type { PlanRowView } from "./runs-model";
import { IDLE_POLL_MS } from "./cockpit-api";
import { boardStates, planView } from "./model";
import { planRunState } from "./planRun";
import type { PlanRunReads } from "./planRun";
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

const OLDER: LoomwrightAutomateRun = { ...(DONE as Extract<LoomwrightAutomateRun, { kind: "run" }>), run_id: "automate-2026-10-01-080000", title: "older work" };

const PROBLEM: LoomwrightAutomateRun = { kind: "problem", origin: "checkout", run_id: "automate-2026-11-01-000000", error: "run_file_too_large", message: "this run file is larger than 1048576 bytes" };

function page(runs: readonly LoomwrightAutomateRun[], over: Partial<LoomwrightAutomateRunsResponse> = {}): LoomwrightAutomateRunsResponse {
  return { workspace_id: 5, total: runs.length, offset: 0, limit: AUTOMATE_RUNS_PAGE, runs, meta: null, plans: [], ...over };
}

function mount(answer: (offset: number) => LoomwrightAutomateRunsResponse, args: Record<string, string> = {}, data: LoomwrightWorkspaceResponse = workspace(5)) {
  const fake = fakeBridge();
  fake.route("GET /loomwright/workspaces/:id/automate-runs", (req) => ok(answer(Number(req.query?.offset ?? "0"))));
  const openExternal = vi.fn(async () => true);
  const api = { ...fake.bridge, openExternal };
  render(<RunsTab api={api} workspace={5} data={data} reload={() => undefined} action={null} args={args} pollMs={10} />);
  return { fake, openExternal };
}

afterEach(() => {
  cleanup();
});

describe("RunsTab", () => {
  it("shows an unfinished run as a card and the rest as finished rows, with a problem row for a file it can't show; runs start closed", async () => {
    mount(() => page([PAUSED, DONE, PROBLEM]));
    const card = await screen.findByTestId("loomwright-run-card");
    expect(card.getAttribute("data-run")).toBe("automate-2026-11-30-080000");
    expect(within(card).getByTestId("loomwright-automate-facts").textContent).toMatch(/^1 of 2 items done · started /);
    const [done] = screen.getAllByTestId("loomwright-automate-run");
    expect(screen.getAllByTestId("loomwright-automate-run")).toHaveLength(1);
    expect([done?.getAttribute("data-run"), done?.getAttribute("data-status")]).toEqual(["automate-2026-12-03-162227", "done"]);
    expect(within(done as HTMLElement).getByTestId("loomwright-automate-facts").textContent).toMatch(/^2 of 2 items done · /);
    expect(screen.getByTestId("loomwright-automate-problem").textContent).toContain("Can't be shown: this run file is larger than 1048576 bytes");
    expect(screen.queryAllByTestId("loomwright-automate-item")).toHaveLength(0);
    expect(within(done as HTMLElement).queryByText(/automate-2026-12-03-162227/)).toBeNull();
    fireEvent.click(within(done as HTMLElement).getByRole("button", { name: "backlog the cockpit" }));
    expect(within(done as HTMLElement).getByTestId("loomwright-automate-source").textContent).toBe("From backlog .supervisor/requirements/lw-cockpit/_BACKLOG.md");
    expect(within(done as HTMLElement).getByText("automate-2026-12-03-162227")).toBeTruthy();
  });

  it("opens a run to its items: check-off or reason, the live item, PRs and the job its stamp records, never a guess", async () => {
    const { openExternal } = mount(() => page([PAUSED, DONE]));
    const paused = await screen.findByTestId("loomwright-run-card");
    const done = screen.getByTestId("loomwright-automate-run");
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
    const root = screen.getByTestId("loomwright-runs").cloneNode(true) as HTMLElement;
    for (const brief of root.querySelectorAll('[data-testid="loomwright-automate-brief"]')) brief.remove();
    expect(root.textContent).not.toMatch(/job/i);
  });

  it("opens the run a deep link's ?run= names", async () => {
    mount(() => page([PAUSED, DONE]), { run: "automate-2026-11-30-080000" });
    const paused = await screen.findByTestId("loomwright-run-card");
    const done = screen.getByTestId("loomwright-automate-run");
    expect(within(done as HTMLElement).queryAllByTestId("loomwright-automate-item")).toHaveLength(0);
    expect(within(paused as HTMLElement).getAllByTestId("loomwright-automate-item")).toHaveLength(2);
  });

  it("pages to older and newer runs by offset", async () => {
    const { fake } = mount((offset) => page([offset === 0 ? DONE : OLDER], { total: AUTOMATE_RUNS_PAGE + 1, offset }));
    await screen.findByText("backlog the cockpit");
    expect(screen.queryByTestId("loomwright-automate-newer")).toBeNull();
    fireEvent.click(screen.getByTestId("loomwright-automate-older"));
    await screen.findByText("older work");
    expect(screen.queryByText("backlog the cockpit")).toBeNull();
    expect(fake.requestsTo("GET /loomwright/workspaces/:id/automate-runs").map((r) => r.req.query?.offset)).toContain(String(AUTOMATE_RUNS_PAGE));
    expect(screen.queryByTestId("loomwright-automate-older")).toBeNull();
    fireEvent.click(screen.getByTestId("loomwright-automate-newer"));
    await screen.findByText("backlog the cockpit");
  });

  it("while the runs are read, says so with a skeleton and never that none is live; a refused read doesn't say it either", async () => {
    let answer: (r: ReturnType<typeof ok>) => void = () => undefined;
    const fake = fakeBridge();
    fake.route("GET /loomwright/workspaces/:id/automate-runs", () => new Promise((resolve) => (answer = resolve as typeof answer)));
    render(<RunsTab api={fake.bridge} workspace={5} data={workspace(5)} reload={() => undefined} action={null} args={{}} pollMs={10_000} />);
    const state = screen.getByTestId("loomwright-automate-runs-state");
    expect(state.querySelectorAll(".ld-bar[data-move]")).toHaveLength(4);
    expect(screen.queryByTestId("loomwright-runs-idle")).toBeNull();
    await act(async () => answer({ ok: false, status: 500, body: { error: "store_unreadable" } } as never));
    expect(screen.getByTestId("loomwright-automate-runs-state").textContent).toContain("can't be read right now");
    expect(screen.queryByTestId("loomwright-runs-idle")).toBeNull();
  });

  it("D192, D193: one skeleton at a time; the items' own loader stands in Ready to start until they are read, with no count and no claim", async () => {
    let runs: (r: unknown) => void = () => undefined;
    let files: (r: unknown) => void = () => undefined;
    const fake = fakeBridge();
    fake.route("GET /loomwright/workspaces/:id/automate-runs", () => new Promise((resolve) => (runs = resolve)) as never);
    fake.route("GET /loomwright/workspaces/:id/requirements", () => new Promise((resolve) => (files = resolve)) as never);
    render(<RunsTab api={fake.bridge} workspace={5} data={workspace(5)} reload={() => undefined} action={null} args={{}} pollMs={10_000} />);
    expect(document.querySelectorAll(".ld-area")).toHaveLength(1);
    expect(screen.queryByTestId("loomwright-runs-ready")).toBeNull();
    await act(async () => runs(ok(page([PAUSED]))));
    const ready = await screen.findByTestId("loomwright-runs-ready");
    expect(document.querySelectorAll(".ld-area")).toHaveLength(1);
    expect(within(ready).getByTestId("loomwright-runs-items-state")).toBeTruthy();
    expect(ready.querySelector(".lw-runs-count")).toBeNull();
    expect(ready.textContent).not.toContain("Every open item");
    expect(screen.getByTestId("loomwright-runs-filter-ready").textContent).toBe("Ready to start");
    await act(async () => files({ ok: false, status: 503, body: { error: "cockpit_unavailable" } }));
    await waitFor(() => expect(ready.textContent).toContain("The requirement files can't be read"));
    expect(document.querySelectorAll(".ld-area")).toHaveLength(0);
  });

  it("says when there are no runs, and why when the read is refused", async () => {
    mount(() => page([]));
    expect((await screen.findByTestId("loomwright-runs-done-none")).textContent).toBe("No run has finished in this project yet.");
    expect(screen.getByTestId("loomwright-runs-idle").textContent).toBe("No run is live or parked in this project.");
    cleanup();
    const fake = fakeBridge();
    fake.route("GET /loomwright/workspaces/:id/automate-runs", () => ({ ok: false, status: 409, body: { error: "workspace_unavailable", message: "/x reads missing" } }));
    render(<RunsTab api={fake.bridge} workspace={5} data={workspace(5)} reload={() => undefined} action={null} args={{}} pollMs={10} />);
    await waitFor(() => expect(screen.getByTestId("loomwright-automate-runs-state").textContent).toContain("This project's runs can't be read right now. "));
    expect(screen.getByTestId("loomwright-automate-runs-state").textContent).toContain("/x reads missing");
    expect(screen.queryByTestId("loomwright-runs-filter")).toBeNull();
    // Try again reads once more, and the page comes back.
    fake.route("GET /loomwright/workspaces/:id/automate-runs", () => ok(page([DONE])));
    fireEvent.click(screen.getByTestId("loomwright-runs-retry"));
    await screen.findByTestId("loomwright-automate-run");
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
    render(<RunsTab api={fake.bridge} workspace={5} data={workspace(5)} reload={() => undefined} action={null} args={{}} pollMs={10} />);
    const lanes = await screen.findAllByTestId("loomwright-automate-lane");
    expect(lanes.map((l) => [l.getAttribute("data-lane"), l.getAttribute("data-state")])).toEqual([
      ["L1", "awaiting_input"],
      ["L2", "scope_hold"],
    ]);
    expect(within(lanes[0] as HTMLElement).getByTestId("loomwright-automate-lane-question").getAttribute("href")).toBe("#/loomwright/5/queue");
    expect(lanes[0]?.textContent).toBe("L1aasks you a questionAnswer in Queue");
    expect(lanes[1]?.textContent).toBe("L2No item yetscope hold");
    // A finished run has no lane rows until it is opened.
    expect(within(screen.getByTestId("loomwright-automate-run")).queryByTestId("loomwright-automate-lane")).toBeNull();
  });

  it("shows nothing when the kernel links no lanes to the run", async () => {
    const fake = fakeBridge();
    fake.route("GET /loomwright/workspaces/:id/automate-runs", () => ok(page([RUNNING])));
    fake.route("GET /loomwright/workspaces/:id/lanes", () => ok({ workspace_id: 5, runs: [laneRun("automate-other", [lane({})])] }));
    render(<RunsTab api={fake.bridge} workspace={5} data={workspace(5)} reload={() => undefined} action={null} args={{}} pollMs={10} />);
    await screen.findByTestId("loomwright-run-card");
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

describe("RunsTab, lc-7", () => {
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
    expect(within(row).getByTestId("loomwright-automate-facts").textContent).toMatch(/ · read from loomwright-meta$/);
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
    const plans = await screen.findAllByTestId("loomwright-plan");
    expect(within(screen.getByTestId("loomwright-backlogs")).getByRole("heading", { level: 3 }).textContent).toBe("Plans 1");
    expect(plans.map((p) => [p.getAttribute("data-plan"), p.getAttribute("data-never-run")])).toEqual([[P28L.path, "true"]]);
    expect(within(plans[0] as HTMLElement).getByTestId("loomwright-plan-facts").textContent).toBe("phase-8-28 · Never run · 1 to start · read from the meta branch");
    fireEvent.click(screen.getByTestId("loomwright-backlogs-all"));
    const all = screen.getAllByTestId("loomwright-plan");
    expect(all.map((p) => p.getAttribute("data-pending"))).toEqual(["1", "0", "0"]);
    expect(within(all[1] as HTMLElement).getByTestId("loomwright-plan-facts").textContent).toBe("auth-switch · 1 done · 1 abandoned · 1 run · read from the meta branch");
    expect(within(all[2] as HTMLElement).getByTestId("loomwright-plan-facts").textContent).toBe("wright-aware · 1 done · read from the meta branch");
  });

  it("marks an index-stamped plan with open items and no run as never run: the stamp is the doc's, not its items'", async () => {
    const indexed = { ...P28L, index: true, status: "done (index document — nothing to implement)" };
    mount(() => page([DONE], { plans: [indexed] }), {}, withBoard([["phase-8-28/2026-12-04-090000-28l-x", "open"]]));
    expect((await screen.findByTestId("loomwright-plan")).getAttribute("data-never-run")).toBe("true");
  });

  it("opens a plan to its items with board states, and links each run that worked on it to that run", async () => {
    mount(() => page([DONE], { plans: [PAUTH] }), {}, withBoard([["auth-switch/a", "open"]]));
    const row = await screen.findByTestId("loomwright-plan");
    fireEvent.click(within(row).getByTitle(PAUTH.path));
    expect(within(row).getAllByTestId("loomwright-plan-item").map((i) => i.getAttribute("data-state"))).toEqual(["open", "none"]);
    expect(within(row).getAllByTestId("loomwright-plan-item")[1]?.textContent).toContain("Not on the board");
    expect(within(within(row).getByTestId("loomwright-plan-runs")).getByRole("link").getAttribute("href")).toBe("#/loomwright/5/runs?run=automate-2026-11-28-074140");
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

describe("RunsTab, lc-9", () => {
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
    render(<RunsTab api={fake.bridge} workspace={5} data={workspace(5)} reload={() => undefined} action={null} args={{}} pollMs={10} />);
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
    expect(row.textContent).toContain("archive-approvedFolder");
    expect(row.textContent).toContain("Start takes a plan doc");
    expect(within(row).queryByTestId("loomwright-plan-start-button")).toBeNull();
    expect(row.getAttribute("data-never-run")).toBe("true");
    expect(within(row).getByTestId("loomwright-plan-facts").textContent).toBe("Never run · 2 to start · 1 done · read from the meta branch");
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
    expect(within(row).getByTestId("loomwright-plan-facts").textContent).toBe("Never run · 1 to start (1 brief shipped) · 2 parked · 1 proposed · 1 follow up · read from the meta branch");
  });

  it("counts parked work in a folder with nothing left to run, never as settled", async () => {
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
    fireEvent.click(await screen.findByTestId("loomwright-backlogs-all"));
    const row = screen.getByTestId("loomwright-plan");
    expect(row.getAttribute("data-pending")).toBe("0");
    expect(row.textContent).toContain("Folder");
    expect(within(row).getByTestId("loomwright-plan-facts").textContent).toBe("1 done · 1 parked · 1 run · read from the meta branch");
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
    fireEvent.click(within(row).getByRole("button", { expanded: false }));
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
    render(<RunsTab api={fake.bridge} workspace={5} data={workspace(5)} reload={() => undefined} action={null} args={{}} pollMs={10} />);
    const row = await screen.findByTestId("loomwright-automate-run");
    fireEvent.click(within(row).getByRole("button", { expanded: false }));
    const details = await within(row).findByTestId("loomwright-run-details");
    expect(within(details).getAllByTestId("loomwright-run-step-answerer").map((s) => s.textContent?.trim())).toEqual([
      "Answered by you.",
      'Answered by Manager (auto mode), lw-manager. Not you: the run file says "owner answered" for every answer.',
    ]);
  });
});

describe("RunsTab, lq5", () => {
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
    render(<RunsTab api={fake.bridge} workspace={5} data={workspace(5, { bodies: {}, actions: [entry("automate", { mode: "auto" })] })} reload={() => undefined} action={null} args={{}} pollMs={10_000} />);
    const plans = await screen.findAllByTestId("loomwright-plan");
    const buttons = plans.map((p) => within(p).getByTestId("loomwright-plan-start-button") as HTMLButtonElement);
    await waitFor(() => expect(buttons.map((b) => b.disabled)).toEqual([false, false]));
    expect(within(plans[1] as HTMLElement).getByTestId("loomwright-plan-start-options")).toBeTruthy();
    expect(within(plans[1] as HTMLElement).getByTestId("loomwright-plan-start").textContent).not.toMatch(/can't start it/);
    expect(screen.getByTestId("loomwright-backlogs-legend").textContent).toMatch(/Settled: every item is done or closed/);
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
    render(<RunsTab api={fake.bridge} workspace={5} data={workspace(5)} reload={() => undefined} action={null} args={{}} pollMs={10_000} />);
    const row = await screen.findByTestId("loomwright-automate-run");
    fireEvent.click(within(row).getByRole("button", { expanded: false }));
    const answers = await within(row).findByTestId("loomwright-run-answers");
    expect(within(answers).getAllByTestId("loomwright-answer").map((a) => a.getAttribute("data-answer"))).toEqual(["2"]);
    expect(answers.textContent).toMatch(/lw-manager answered a run's question/);
  });
});

// 2026-12-11: the Manager's answers on an opened run were read once (`busy` was `() => false`), so a new auto-mode
// answer or waiver never showed until the tab was remounted.
describe("RunsTab, live answers", () => {
  const answer = (id: number, run_id: string) => ({ id, at: "2026-12-06T10:00:00.000Z", by: "lw-manager", kind: "run_stop_question", workspace_id: 5, run_id, session: 1, question: `Q${id}`, answer: "Yes", citations: [{ file: "a.md", quote: "q" }] });

  function mountOpened(run: LoomwrightAutomateRun, pollMs: number) {
    const fake = fakeBridge();
    let answers: ReturnType<typeof answer>[] = [];
    fake.route("GET /loomwright/workspaces/:id/automate-runs", () => ok(page([run])));
    fake.route("GET /loomwright/workspaces/:id/automate-runs/:run_id", () => ok({ workspace_id: 5, run, meta: null, config: [], current: [], progress: [], progress_cut: 0 }));
    fake.route("GET /loomwright/workspaces/:id/manager/answers", () => ok({ workspace_id: 5, answers }));
    render(<RunsTab api={fake.bridge} workspace={5} data={workspace(5)} reload={() => undefined} action={null} args={{ run: run.kind === "run" ? run.run_id : "" }} pollMs={pollMs} />);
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

describe("RunsTab, 28r: the meta branch's source and freshness", () => {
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
    const view = render(<RunsTab {...props} data={workspace(5)} />);
    await screen.findByTestId("loomwright-automate-meta");
    expect(reads).toBe(1);
    view.rerender(<RunsTab {...props} data={workspace(5)} />);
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

  const NO_RUNS: PlanRunReads = { paused: [], lanes: [], running: null, known: true };
  const rowsOf = (plans: readonly LoomwrightBacklogPlan[], reads: PlanRunReads = NO_RUNS): readonly PlanRowView[] => {
    const states = boardStates(withBoard(BOARD).bodies.backlog);
    return plans.map((p) => ({ plan: p, view: planView(p, states), state: planRunState(p, reads) }));
  };

  it("splits by kind and by the board's pending count, and names what the control hides", () => {
    const placed = placePlans(rowsOf([CONFLICTED, FOLDER, SETTLED, P28L]), new Set());
    expect(placed.ready.map((v) => v.plan.path)).toEqual([CONFLICTED.path, P28L.path]);
    expect(placed.rest.map((v) => v.plan.path)).toEqual([SETTLED.path, FOLDER.path]);
    expect(restWords(placed.rest)).toBe("1 settled, 1 folder");
    expect(restWords([])).toBe("");
  });

  it("puts a plan whose own run is on a card there, never in the list; with no card for it, it waits with no Start", () => {
    const live = plan(`${RQ}/c/_BACKLOG-all.md`, [[`${RQ}/c/1.md`, false]], [{ run_id: "automate-2026-12-17-202218", status: "running", origin: "checkout", own: true }]);
    const rows = rowsOf([P28L, live]);
    const onCard = placePlans(rows, new Set(["automate-2026-12-17-202218"]));
    expect([onCard.ready, onCard.onCard, onCard.rest].map((l) => l.map((v) => v.plan.path))).toEqual([[P28L.path], [live.path], []]);
    const none = placePlans(rows, new Set());
    expect([none.ready, none.onCard, none.rest].map((l) => l.map((v) => v.plan.path))).toEqual([[P28L.path], [], [live.path]]);
    // Before the paused-runs read lands the plan is still not ready: a click must never start a second run.
    expect(placePlans(rowsOf([live], { ...NO_RUNS, known: false }), new Set()).ready).toEqual([]);
  });

  it("shows only plans with something to start; the control reveals settled plans and folders, without Start, and hides them again", async () => {
    mount(() => page([DONE], { plans: [FOLDER, SETTLED, CONFLICTED, P28L] }), {}, withBoard(BOARD));
    const toggle = await screen.findByTestId("loomwright-backlogs-all");
    expect(shownPaths()).toEqual([CONFLICTED.path, P28L.path]);
    expect(screen.queryByTestId("loomwright-backlogs-none")).toBeNull();
    expect(toggle.textContent).toBe("Show 2 with nothing to start: 1 settled, 1 folder");
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(toggle);
    expect(shownPaths()).toEqual([CONFLICTED.path, P28L.path, SETTLED.path, FOLDER.path]);
    expect(screen.getAllByTestId("loomwright-plan-start-button")).toHaveLength(2);
    expect(toggle.textContent).toBe("Hide 2 with nothing to start: 1 settled, 1 folder");
    fireEvent.click(toggle);
    expect(shownPaths()).toEqual([CONFLICTED.path, P28L.path]);
  });

  it("says so when no plan has anything to start, and still offers the hidden ones", async () => {
    mount(() => page([DONE], { plans: [FOLDER, SETTLED] }), {}, withBoard(BOARD));
    expect((await screen.findByTestId("loomwright-backlogs-none")).textContent).toBe("No plan has anything to start. Add work in Requirements");
    expect(shownPaths()).toEqual([]);
    fireEvent.click(screen.getByTestId("loomwright-backlogs-all"));
    expect(shownPaths()).toEqual([SETTLED.path, FOLDER.path]);
  });

  it("offers no control when nothing is hidden, and a search reaches a hidden folder without it", async () => {
    mount(() => page([DONE], { plans: [CONFLICTED] }), {}, withBoard(BOARD));
    await screen.findByTestId("loomwright-plan");
    expect(screen.queryByTestId("loomwright-backlogs-all")).toBeNull();
    cleanup();
    const fake = fakeBridge();
    fake.route("GET /loomwright/workspaces/:id/automate-runs", () => ok(page([DONE], { plans: [FOLDER, CONFLICTED] })));
    render(<RunsTab api={fake.bridge} workspace={5} data={withBoard(BOARD)} reload={() => undefined} action={null} args={{}} pollMs={IDLE_POLL_MS} query="archive" />);
    await waitFor(() => expect(shownPaths()).toEqual([FOLDER.path]));
    expect(screen.getByTestId("loomwright-backlogs-rest-state").textContent).toBe("Matching, with nothing to start (1 folder)");
    expect(screen.queryByTestId("loomwright-backlogs-all")).toBeNull();
  });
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


// ---- D188: the cards, what needs the owner, and the quick filter ----------------------------------------------------

type Run = Extract<LoomwrightAutomateRun, { kind: "run" }>;
const LIVE_ID = "automate-2026-12-17-202218";
const LIVE: Run = { ...(DONE as Run), run_id: LIVE_ID, title: `${LIVE_ID} \u2014 all open items`, status: "running", parallel: 5, checked: 1, waves: { current: null, built: [], closed_out: 1, mode: "off" } };
const SOLO = PAUSED as Run;
const parkedView = (over: Partial<PausedRunView> = {}): PausedRunView => ({ agent: "lw-manager", checkout: "/w/5", repo: null, run_id: SOLO.run_id, title: "", pause_reason: "awaiting_merge", item: null, pr: PR(31), stranded: false, blocked: null, resume_at: null, ...over });
const laneView = (lane: string, state: string, over: Partial<LaneRunView["lanes"][number]> = {}): LaneRunView["lanes"][number] => ({ lane, item: `${RQ}/x/${lane}.md`, state, reason: null, pr: null, questions: 0, counted_tokens: 0, partial: false, ...over });
const liveLanes = (lanes: LaneRunView["lanes"]): LaneRunView => ({ lane_run: 1, parent_run_id: LIVE_ID, coordinator_session: 88, agent: "lw-manager", settled: false, coordinator_tokens: 0, lane_tokens: 0, lanes, questions: [], read_error: null, not_cli_login: [], last_stop: null });
const readsOf = (over: Partial<PlanRunReads> = {}): PlanRunReads => ({ paused: [], lanes: [], running: null, known: true, ...over });
const needsOf = (run: Run, reads: PlanRunReads, approvals: readonly Approval[] = []) => runCards([run], reads, approvals)[0]?.needs;

describe("D188: what a card needs from the owner", () => {
  it("a lane's question and a per-PR lane's merge; a lane that works, waits for a retry or is done needs nothing", () => {
    const lanes = liveLanes([laneView("L1", "removed"), laneView("L2", "running"), laneView("L3", "awaiting_merge", { pr: PR(7) }), laneView("L4", "awaiting_input", { questions: 1 }), laneView("L5", "awaiting_merge", { put_off: { item: "waiting", retried_as: null, reason: "x" } as never })]);
    expect(needsOf(LIVE, readsOf({ lanes: [lanes] }))).toEqual([
      { kind: "merge", lane: "L3", pr: PR(7) },
      { kind: "question", lane: "L4", approval: null },
    ]);
  });

  it("in a wave run the lanes wait for the wave's one PR, which is the owner's only merge", () => {
    const wave: Run = { ...LIVE, waves: { current: 2, built: [{ wave: 1, pr: 90, merged: false } as never], closed_out: 0 } as never };
    expect(needsOf(wave, readsOf({ lanes: [liveLanes([laneView("L3", "awaiting_merge", { pr: PR(7) })])] }))).toEqual([{ kind: "merge", lane: null, pr: "#90", wave: true }]);
  });

  it("a run parked on its PR, a parked or stranded run, and a question card of the run's own session", () => {
    expect(needsOf(SOLO, readsOf({ paused: [parkedView()] }))).toEqual([{ kind: "merge", lane: null, pr: PR(31) }]);
    expect(needsOf({ ...SOLO, pause_reason: "budget" }, readsOf({ paused: [parkedView({ pause_reason: "budget" })] }))).toEqual([{ kind: "parked", reason: "budget", stranded: false }]);
    const held_elsewhere = { items: [], more: 0, state: "going" } as const;
    expect(needsOf({ ...SOLO, pause_reason: "claimed_elsewhere" }, readsOf({ paused: [parkedView({ pause_reason: "claimed_elsewhere", held_elsewhere })] }))).toEqual([{ kind: "parked", reason: "claimed_elsewhere", stranded: false, held: held_elsewhere }]);
    expect(needsOf(LIVE, readsOf({ paused: [parkedView({ run_id: LIVE_ID, pause_reason: null, stranded: true })] }))).toEqual([{ kind: "parked", reason: null, stranded: true }]);
    const card = { id: 9, status: "pending", requesting_session: 88, requesting_agent: "lw-manager", payload: { kind: "owner_question", tool: "AskUserQuestion", questions: [{ question: "Q?", header: "H", multiSelect: false, options: [{ label: "A", description: "" }, { label: "B", description: "" }] }] } } as unknown as Approval;
    expect(needsOf(LIVE, readsOf({ lanes: [liveLanes([laneView("L2", "running")])] }), [card, { ...card, id: 10, requesting_session: 5 }])).toEqual([{ kind: "question", lane: null, approval: 9 }]);
  });

  it("a card that needs the owner leads, then the running one; a run the kernel no longer lists is no card", () => {
    const reads = readsOf({ paused: [parkedView()] });
    expect(runCards([LIVE, SOLO, DONE], reads, []).map((c) => c.run.run_id)).toEqual([SOLO.run_id, LIVE_ID]);
    expect(runCards([SOLO], readsOf(), [])).toEqual([]);
  });
});

describe("D188: names and times say each thing once", () => {
  it("drops the run id a title repeats, and Loomwright's own ending on a plan doc's heading", () => {
    expect(runName(LIVE)).toBe("all open items");
    expect(runName({ run_id: LIVE_ID, title: "" })).toBe("Automate run");
    expect(planName({ path: "a/_B.md", title: "Archive gaps \u2014 plan doc (index document, not an implementable item)" })).toBe("Archive gaps");
    expect(planName({ path: "a/_B.md", title: "Writers of files (plan doc, not an implementable item)" })).toBe("Writers of files");
    expect(planName({ path: "a/_B.md", title: "Fix the plan doc (parser)" })).toBe("Fix the plan doc (parser)");
    expect(planName({ path: "a/_B.md", title: "" })).toBe("_B.md");
  });

  it("names a day once when a run started and ended on it", () => {
    const day = new Date(2026, 11, 3, 9, 0).toISOString();
    expect(runTimes({ first_at: day, last_at: new Date(2026, 11, 3, 11, 30).toISOString() })).toBe("09:00 to 11:30, 3 Dec");
    expect(runTimes({ first_at: day, last_at: new Date(2026, 11, 4, 11, 30).toISOString() })).toBe("09:00, 3 Dec to 11:30, 4 Dec");
    expect(runTimes({ first_at: null, last_at: null })).toBeNull();
  });
});

describe("D188: the quick filter", () => {
  const LIVE_PLAN = plan(`${RQ}/_BACKLOG-all.md`, [[`${RQ}/x/L2.md`, false]], [{ run_id: LIVE_ID, status: "running", origin: "checkout", own: true }], { title: "All open items" });
  const TOTAL = 60;

  function mountAll(over: { readonly args?: Record<string, string>; readonly query?: string; readonly pausedFails?: boolean; readonly filterRuns?: boolean } = {}) {
    const fake = fakeBridge();
    const done = Array.from({ length: TOTAL - 1 }, (_, i): Run => ({ ...(DONE as Run), run_id: `automate-2026-09-01-0000${String(i).padStart(2, "0")}`, title: `finished ${i}` }));
    fake.route("GET /loomwright/workspaces/:id/automate-runs", (req) => {
      const q = req.query?.q;
      const rows = [LIVE, ...done].filter((r) => q === undefined || `${r.run_id} ${r.title}`.includes(String(q)));
      const offset = Number(req.query?.offset ?? "0");
      return ok(page(rows.slice(offset, offset + AUTOMATE_RUNS_PAGE), { total: rows.length, offset, plans: [P28L, LIVE_PLAN] }));
    });
    if (over.pausedFails !== true) fake.route("GET /automate/paused-runs", () => ok({ runs: [], unreadable: [] }));
    fake.route("GET /loomwright/workspaces/:id/lanes", () => ok({ workspace_id: 5, runs: [liveLanes([laneView("L1", "removed"), laneView("L2", "running"), laneView("L3", "awaiting_merge", { pr: PR(7) })])] }));
    // D193: the project's files, the same read Requirements makes. L2 and one more are still in the live run.
    const req = (name: string, facts: Partial<RequirementFacts> = {}): RequirementFile => ({ path: `${RQ}/${name}.md`, title: name, place: "checkout", local: null, size: 1, board: null, facts: { run_check: null, run_checked_in: null, status: "open", queued_in: null, note: false, lacks: [], built_by: null, draft: null, ...facts } });
    fake.route("GET /loomwright/workspaces/:id/requirements", () => ok({ workspace_id: 5, meta: null, requirements: [req("x/L2", { queued_in: LIVE_ID }), req("x/later", { queued_in: LIVE_ID }), req("y/one", { built_by: { number: 1258, title: "t" } }), req("y/two"), req("z/vague", { lacks: ["touches"] })], plans: [], proposed: [], drafts: [], checkout_error: null, truncated: false, board_read: false, threads: [] }));
    const props = { api: fake.bridge, workspace: 5, data: workspace(5, { bodies: {} }), reload: () => undefined, action: null, pollMs: 10_000 };
    const view = render(<RunsTab {...props} args={over.args ?? {}} query={over.query ?? ""} />);
    return { fake, show: (next: { readonly args?: Record<string, string>; readonly query?: string }) => view.rerender(<RunsTab {...props} args={next.args ?? {}} query={next.query ?? ""} />) };
  }
  const chips = (): (string | null)[] => ["all", "needs", "running", "ready", "blocked", "done"].map((f) => screen.getByTestId(`loomwright-runs-filter-${f}`).textContent);
  const pick = (f: string): void => void fireEvent.click(screen.getByTestId(`loomwright-runs-filter-${f}`));

  it("counts what each filter lists, and shows only that", async () => {
    mountAll();
    await waitFor(() => expect(chips()).toEqual(["All", "Needs you 1", "Running 1", "Ready to start 2", "Can't start yet 1", "Done 59"]));
    const shown = () => ({ cards: screen.queryAllByTestId("loomwright-run-card").length, plans: screen.queryAllByTestId("loomwright-plan").length, done: screen.queryAllByTestId("loomwright-automate-run").length });
    // The live run and its plan show once: on the card.
    expect(shown()).toEqual({ cards: 1, plans: 1, done: 49 });
    expect(screen.getByTestId("loomwright-run-plan").textContent).toBe("Plan: All open items \u00b7 1 of its items isn't in this run");
    pick("needs");
    expect(shown()).toEqual({ cards: 1, plans: 0, done: 0 });
    pick("running");
    expect(shown()).toEqual({ cards: 1, plans: 0, done: 0 });
    pick("ready");
    expect(shown()).toEqual({ cards: 0, plans: 1, done: 0 });
    pick("done");
    expect(shown()).toEqual({ cards: 0, plans: 0, done: 49 });
    expect(screen.getByTestId("loomwright-runs-filter-done").getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByTestId("loomwright-automate-range").textContent).toBe("1 to 49 of 59");
    fireEvent.click(screen.getByTestId("loomwright-automate-older"));
    await waitFor(() => expect(screen.getByTestId("loomwright-automate-range").textContent).toBe("50 to 59 of 59"));
    expect(shown().done).toBe(10);
  });

  it("D193: shows the items of Requirements: a run's own on its card, the rest by folder with a link to choose them", async () => {
    mountAll();
    const card = await screen.findByTestId("loomwright-run-card");
    await waitFor(() => expect(within(card).getByTestId("loomwright-run-items-left").textContent).toBe("2 items left: 1 in the lanes above, 1 more here"));
    expect(within(card).getAllByTestId("lw-req-file").map((r) => r.getAttribute("data-path"))).toEqual([`${RQ}/x/later.md`]);
    const ready = screen.getByTestId("loomwright-runs-ready");
    expect(within(ready).getAllByTestId("loomwright-runs-folder").map((f) => [f.getAttribute("data-folder"), f.getAttribute("data-items")])).toEqual([["y", "2"]]);
    expect(ready.textContent).toContain("1 looks already built");
    expect(within(ready).getByRole("link", { name: "Choose items in y" }).getAttribute("href")).toBe("#/loomwright/5/requirements?folder=y");
    expect(screen.getByTestId("loomwright-runs-blocked").textContent).toContain("Doesn't say which files it changes");
    pick("blocked");
    expect(screen.queryByTestId("loomwright-run-card")).toBeNull();
    expect(screen.getAllByTestId("loomwright-runs-folder")).toHaveLength(1);
  });

  it("works with the search: the counts are the matches, and the filter stays", async () => {
    const { show } = mountAll();
    await screen.findByTestId("loomwright-run-card");
    pick("done");
    show({ query: "finished 1" });
    // The earlier answer stays on show while the new one is read, then the counts follow.
    expect(screen.getAllByTestId("loomwright-automate-run").length).toBeGreaterThan(0);
    await waitFor(() => expect(chips()).toEqual(["All", "Needs you 0", "Running 0", "Ready to start 0", "Can't start yet 0", "Done 11"]));
    expect(screen.getAllByTestId("loomwright-automate-run")).toHaveLength(11);
    show({ query: "zebra" });
    expect((await screen.findByTestId("loomwright-search-none")).textContent).toContain("zebra");
  });

  it("a lane that waits on the owner leads the card's lanes and links to its PR; done lanes are one count", async () => {
    mountAll();
    const card = await screen.findByTestId("loomwright-run-card");
    const lanes = await within(card).findAllByTestId("loomwright-automate-lane");
    expect(lanes.map((l) => [l.getAttribute("data-lane"), l.getAttribute("data-needs")])).toEqual([["L3", "true"], ["L2", null]]);
    expect(lanes[0]?.textContent).toBe("L3x/L3waits for your mergePR #7");
    expect(within(card).getByTestId("loomwright-automate-lanes-rest").textContent).toBe("Other lanes: 1 done.");
    expect(within(card).getByRole("link", { name: "Lanes" }).getAttribute("href")).toBe(`#/loomwright/5/lanes?run=${LIVE_ID}`);
    expect(card.textContent).toContain("1 thing needs you");
  });

  it("a link to a finished run on a later page finds it by its id, opens it and clears the filter", async () => {
    const { show, fake } = mountAll();
    await screen.findByTestId("loomwright-run-card");
    pick("ready");
    show({ args: { run: "automate-2026-09-01-000055" } });
    const linked = await screen.findByTestId("loomwright-runs-linked");
    expect(within(linked).getByTestId("loomwright-automate-run").getAttribute("data-run")).toBe("automate-2026-09-01-000055");
    expect(within(linked).getAllByTestId("loomwright-automate-item").length).toBeGreaterThan(0);
    expect(screen.getByTestId("loomwright-runs-filter-all").getAttribute("aria-pressed")).toBe("true");
    expect(fake.requestsTo("GET /loomwright/workspaces/:id/automate-runs").map((r) => r.req.query?.q)).toContain("automate-2026-09-01-000055");
    show({ args: { run: "automate-gone" } });
    await waitFor(() => expect(screen.getByTestId("loomwright-runs-linked-state").textContent).toBe("Run automate-gone isn't among this project's runs."));
  });

  it("a plan= link narrows the plans to that one, and offers every plan again", async () => {
    mountAll({ args: { plan: P28L.path } });
    await waitFor(() => expect(screen.getAllByTestId("loomwright-plan").map((p) => p.getAttribute("data-plan"))).toEqual([P28L.path]));
    expect(screen.getByTestId("loomwright-backlogs-every").getAttribute("href")).toBe("#/loomwright/5/runs");
    cleanup();
    mountAll({ args: { plan: LIVE_PLAN.path } });
    expect((await screen.findByTestId("loomwright-backlogs-none")).textContent).toContain("it is on the run's card above");
  });

  it("says when it can't read which runs are parked, and never offers the live plan's Start meanwhile", async () => {
    mountAll({ pausedFails: true });
    expect((await screen.findByTestId("loomwright-runs-reads-problem")).textContent).toContain("can't read which runs are parked");
    expect(screen.getByTestId("loomwright-run-card").getAttribute("data-state")).toBe("reading");
    expect(screen.getAllByTestId("loomwright-plan").map((p) => p.getAttribute("data-plan"))).toEqual([P28L.path]);
  });
});

describe("D222: a run the Mac's sleep slowed", () => {
  const slowed = { asleep_ms: 437 * 60_000, of_ms: 465 * 60_000 };
  const run = { ...(PAUSED as Extract<LoomwrightAutomateRun, { kind: "run" }>), slowed };

  it("a run at work says so on its card; a parked one does not", async () => {
    mount(() => page([{ ...run, status: "running", pause_reason: null }]));
    expect((await screen.findByTestId("loomwright-slowed")).textContent).toBe("Slowed: the Mac was asleep for 7 h 17 min of the last 7 h 45 min.");
    cleanup();
    mount(() => page([run]));
    await screen.findByTestId("loomwright-run-card");
    expect(screen.queryByTestId("loomwright-slowed")).toBeNull();
  });
});
