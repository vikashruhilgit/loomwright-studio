// @vitest-environment jsdom
// 2026-12-11 (owner): the Queue tab is the live or parked run's own queue; Start and every run are on Automate runs.
// Each live or parked run is a card that keeps #429's run state and Resume in its head: running (wave, lanes by state,
// the coordinator session), parked or stranded (Resume and the reply box, the wave progress, the parked card under
// Details, no separate card below). Under it, the run's items as Done, In progress, Next and Parked, with lane and PR.
// A done run has no card. On Automate runs, a plan whose run isn't finished links to Queue in place of Start.
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { LaneRunView, LoomwrightAutomateRun, LoomwrightAutomateRunsResponse, LoomwrightBacklogPlan, LoomwrightRunItem, PausedRunView, RunQueueResponse } from "../../api/contract";
import { type FakeBridge, fakeBridge, ok } from "../../store/fake-bridge";
import { AUTOMATE_RUNS_PAGE, AutomateRunsTab } from "./AutomateRunsTab";
import { queueItems } from "./planRun";
import { RunQueueTab } from "./RunQueue";
import { entry, workspace } from "./test-fixtures";

afterEach(cleanup);

const CHECKOUT = "/Users/owner/studio-work/loomwright";
const RUN = "automate-2026-12-09-005520";
const PLAN = ".supervisor/requirements/_BACKLOG-2026-12-05-153000-all-open-items.md";
const WAVES = { current: 2, built: [{ wave: 1, round: 2, pr: 1148, merged: true }], closed_out: 3 };

const items = Array.from({ length: 43 }, (_, i) => ({ path: `.supervisor/requirements/item-${i}.md`, checked: i === 0 }));
const plan = (runs: LoomwrightBacklogPlan["runs"]): LoomwrightBacklogPlan => ({ kind: "plan", path: PLAN, origin: "checkout", title: "All open items", status: null, index: false, items, runs });
const item = (path: string, over: Partial<LoomwrightRunItem> = {}): LoomwrightRunItem => ({ path: `.supervisor/requirements/${path}.md`, check: "open", reason: null, current: false, current_status: null, branch: null, prs: [], brief: null, ...over });
const RUN_ITEMS = [
  item("one", { check: "done", prs: [{ url: "https://github.com/owner/loomwright/pull/1140", number: 1140, kind: "item" }] }),
  item("a", { prs: [{ url: "https://github.com/owner/loomwright/pull/1162", number: 1162, kind: "item" }] }),
  item("b"),
  item("c", { check: "skipped", reason: "needs the owner's ruling" }),
  item("d"),
];
const automateRun = (status: string): Extract<LoomwrightAutomateRun, { kind: "run" }> => ({
  kind: "run",
  origin: "checkout",
  run_id: RUN,
  title: "all open backlog items (parallel 3)",
  status,
  pause_reason: null,
  source: { kind: "backlog", value: PLAN },
  parallel: 3,
  items: RUN_ITEMS,
  checked: 1,
  first_at: null,
  last_at: null,
  waves: WAVES,
});
const page = (plans: LoomwrightBacklogPlan[], runs: LoomwrightAutomateRun[] = []): LoomwrightAutomateRunsResponse => ({ workspace_id: 5, total: runs.length, offset: 0, limit: AUTOMATE_RUNS_PAGE, runs, meta: null, plans });

const stranded = (over: Partial<PausedRunView> = {}): PausedRunView => ({
  agent: "lw-manager",
  checkout: CHECKOUT,
  repo: "owner/loomwright",
  run_id: RUN,
  title: "all open backlog items (parallel 3)",
  pause_reason: null,
  item: null,
  pr: null,
  stranded: true,
  lanes: [],
  lane_counts: { total: 6, running: 0, waiting: 0, done: 3, abandoned: 0, stopped: 3 },
  lane_runs: [],
  workspace_id: 5,
  blocked: null,
  resume_at: null,
  last_session: { id: 456, status: "completed", message: "The lane helpers were refused; I stopped." },
  reply_blocked: null,
  ...over,
});

const laneRun: LaneRunView = {
  lane_run: 7,
  parent_run_id: RUN,
  coordinator_session: 429,
  agent: "lw-manager",
  settled: false,
  coordinator_tokens: 0,
  lane_tokens: 0,
  lanes: [
    { lane: "L4", item: "a", state: "running", reason: null, pr: null, questions: 0, counted_tokens: 0, partial: false },
    { lane: "L5", item: "b", state: "awaiting_merge", reason: null, pr: null, questions: 1, counted_tokens: 0, partial: false },
    { lane: "L6", item: "c", state: "running", reason: null, pr: null, questions: 0, counted_tokens: 0, partial: false },
  ],
  questions: [],
  read_error: null,
  not_cli_login: [],
  last_stop: null,
};

interface Kernel {
  plans: LoomwrightBacklogPlan[];
  runs: LoomwrightAutomateRun[];
  parked: PausedRunView[];
  queue: RunQueueResponse;
  lanes: LaneRunView[];
}

const queue = (running: RunQueueResponse["checkouts"][number]["running"] = null): RunQueueResponse => ({
  limit: { state: "unset", runs_at_once: null, effective: 1 },
  running: running === null ? [] : [{ ...running, checkout: CHECKOUT }],
  queued: [],
  checkouts: [{ checkout: CHECKOUT, running, queued: [], busy: null, blocked_by: [] }],
});

function kernel(state: Kernel): FakeBridge {
  const fake = fakeBridge();
  fake.route("GET /automate/run-queue", () => ok(state.queue));
  fake.route("GET /automate/paused-runs", () => ok({ runs: state.parked, unreadable: [] }));
  fake.route("GET /status", () => ok({ paused: false }));
  fake.route("GET /agents", () => ok({ agents: [] }));
  fake.route("GET /loomwright/workspaces/:id/manager/answers", () => ok({ workspace_id: 5, answers: [], suggestions: [] }));
  fake.route("GET /loomwright/workspaces/:id/manager", () => ok({ workspace_id: 5, manager: "lw-manager", set_at: null, status: { state: "assigned", manager: "lw-manager", set_at: "t" } }));
  fake.route("GET /loomwright/workspaces/:id/automate-runs", () => ok(page(state.plans, state.runs)));
  fake.route("GET /loomwright/workspaces/:id/lanes", () => ok({ workspace_id: 5, runs: state.lanes }));
  return fake;
}

function mount(fake: FakeBridge) {
  const data = workspace(5, { path: CHECKOUT, actions: [entry("automate", { mode: "auto" })], bodies: {} });
  return render(<RunQueueTab api={fake.bridge} workspace={5} data={data} reload={() => undefined} action={null} args={{}} pollMs={10_000} />);
}

async function card(): Promise<HTMLElement> {
  const section = await screen.findByTestId("loomwright-queue-runs");
  return within(section).findByText((_, el) => el?.getAttribute("data-testid") === "loomwright-queue-run-card" && el.getAttribute("data-run") === RUN) as Promise<HTMLElement>;
}

const RUNS = (status: string) => ({ plans: [plan([{ run_id: RUN, status, origin: "checkout" as const, parallel: 3, waves: WAVES }])], runs: [automateRun(status)] });

describe("the Queue tab's live or parked run", () => {
  it("running: the run, its wave progress, lanes by state and coordinator session; then its items by group with lane and PR", async () => {
    mount(kernel({ ...RUNS("running"), parked: [], queue: queue({ session_id: 457, agent: "lw-manager" }), lanes: [laneRun] }));
    const c = await card();
    await waitFor(() => expect(within(c).getByTestId("loomwright-plan-run").getAttribute("data-state")).toBe("running"));
    expect(within(c).queryByTestId("loomwright-plan-start-button")).toBeNull();
    expect(within(c).queryByTestId("loomwright-plan-run-another")).toBeNull();
    expect(within(c).getByTestId("loomwright-plan-run-progress").textContent).toBe("Wave 1 done (PR #1148 merged, 3 lanes closed out) · wave 2 under way");
    await waitFor(() => expect(within(c).getByTestId("loomwright-plan-run-lanes").textContent).toMatch(/^Lanes: 2 running, 1 awaiting merge\./));
    expect(within(c).getByTestId("loomwright-plan-run-session").textContent).toBe("session 457 in Sessions");
    const groups = within(c).getAllByTestId("loomwright-queue-group");
    expect(groups.map((g) => g.getAttribute("data-group"))).toEqual(["done", "in_progress", "next", "parked"]);
    // Done starts folded, with its count.
    expect(within(groups[0] as HTMLElement).queryAllByTestId("loomwright-queue-item")).toHaveLength(0);
    fireEvent.click(within(groups[0] as HTMLElement).getByRole("button"));
    expect(within(groups[0] as HTMLElement).getByTestId("loomwright-queue-item-prs").textContent).toBe("PR #1140Copy PR link"); // the link, then its Copy control's tooltip
    const working = within(groups[1] as HTMLElement).getAllByTestId("loomwright-queue-item");
    expect(working.map((i) => i.querySelector(".loomwright-mono")?.textContent)).toEqual([".supervisor/requirements/a.md", ".supervisor/requirements/b.md"]);
    const lane = within(working[1] as HTMLElement).getByTestId("loomwright-queue-item-lane");
    expect(lane.textContent).toBe("Lane L5 awaiting merge, a question waits");
    expect(within(lane).getByRole("link").getAttribute("href")).toBe(`#/loomwright/5/lanes?run=${RUN}&lane=L5`);
    expect(within(groups[2] as HTMLElement).getAllByTestId("loomwright-queue-item").map((i) => i.querySelector(".loomwright-mono")?.textContent)).toEqual([".supervisor/requirements/d.md"]);
    expect(within(groups[3] as HTMLElement).getByTestId("loomwright-queue-item").textContent).toContain("needs the owner's ruling");
  });

  it("stranded: Resume and the reply box are in the card with the progress and last message; the separate card is gone, and it sits under Details", async () => {
    const fake = kernel({ ...RUNS("running"), parked: [stranded()], queue: queue(), lanes: [] });
    fake.route("POST /automate/paused-runs/:run_id/resume", (req) => {
      expect(req.params).toEqual({ run_id: RUN });
      expect(req.body).toEqual({ agent: "lw-manager", checkout: CHECKOUT });
      return ok({ queue_id: 77 });
    });
    mount(fake);
    const c = await card();
    await waitFor(() => expect(within(c).getByTestId("loomwright-plan-run").getAttribute("data-state")).toBe("stranded"));
    expect(within(c).getByTestId("loomwright-plan-run").textContent).toContain("Stranded");
    expect(within(c).getByTestId("loomwright-plan-run-last").textContent).toBe("Last message from session 456: The lane helpers were refused; I stopped.");
    expect(within(c).getByTestId("parked-run-reply")).toBeTruthy();
    await waitFor(() => expect(screen.queryByTestId("loomwright-queue-parked")).toBeNull());
    fireEvent.click(within(c).getByTestId("loomwright-plan-run-details"));
    expect(within(c).getByTestId("parked-run-retire")).toBeTruthy();
    fireEvent.click(within(c).getByTestId("loomwright-plan-run-resume"));
    await waitFor(() => expect(fake.requestsTo("POST /automate/paused-runs/:run_id/resume")).toHaveLength(1));
  });

  it("parked: the pause reason in the card, and Resume off with why while it is blocked", async () => {
    mount(kernel({ ...RUNS("paused"), parked: [stranded({ stranded: false, pause_reason: "awaiting_owner", blocked: "resume_queued" })], queue: queue(), lanes: [] }));
    const c = await card();
    await waitFor(() => expect(within(c).getByTestId("loomwright-plan-run").getAttribute("data-state")).toBe("parked"));
    expect(within(c).getByTestId("loomwright-plan-run-reason").textContent).toBe("Paused: awaiting_owner");
    expect((within(c).getByTestId("loomwright-plan-run-resume") as HTMLButtonElement).disabled).toBe(true);
    expect(within(c).getByTestId("loomwright-plan-run-blocked").textContent).toBe("Resume queued");
  });

  it("a done run has no card, and the tab points to Automate runs to start one", async () => {
    mount(kernel({ ...RUNS("done"), parked: [], queue: queue(), lanes: [] }));
    const none = await screen.findByTestId("loomwright-queue-runs-none");
    expect(none.textContent).toBe("No run is live or parked in this project. Start one on Automate runs");
    expect(within(none).getByRole("link").getAttribute("href")).toBe("#/loomwright/5/automate-runs");
    expect(screen.queryByTestId("loomwright-queue-run-card")).toBeNull();
    expect(screen.queryByTestId("loomwright-queue-start")).toBeNull();
  });

  it("a parked run with no card (its run file isn't read here) keeps its card below", async () => {
    mount(kernel({ plans: [], runs: [], parked: [stranded({ stranded: false, pause_reason: "awaiting_owner" })], queue: queue(), lanes: [] }));
    await waitFor(() => expect(screen.getByTestId("loomwright-queue-parked")).toBeTruthy());
    expect(screen.getByTestId(`parked-run-${RUN}`)).toBeTruthy();
  });
});

describe("the item groups", () => {
  it("done or abandoned is Done; skipped or a waiting lane is Parked; the current item or a lane's is In progress; the rest Next", () => {
    const lanes = [
      { lane: "L1", item: ".supervisor/requirements/w.md", state: "running", reason: null, pr: null, questions: 0, counted_tokens: 0, partial: false },
      { lane: "L2", item: "p", state: "parked", reason: null, pr: null, questions: 0, counted_tokens: 0, partial: false },
    ];
    const rows = queueItems({ items: [item("x", { check: "abandoned" }), item("w"), item("p"), item("cur", { current: true }), item("n")] }, lanes);
    expect(rows.map((r) => [r.item.path.replace(".supervisor/requirements/", ""), r.group, r.lane?.lane ?? null])).toEqual([
      ["x.md", "done", null],
      ["w.md", "in_progress", "L1"],
      ["p.md", "parked", "L2"],
      ["cur.md", "in_progress", null],
      ["n.md", "next", null],
    ]);
  });
});

describe("the Automate runs tab's plan rows", () => {
  function mountRuns(fake: FakeBridge) {
    const data = workspace(5, { path: CHECKOUT, actions: [entry("automate", { mode: "auto" })], bodies: {} });
    return render(<AutomateRunsTab api={fake.bridge} workspace={5} data={data} reload={() => undefined} action={null} args={{}} pollMs={10_000} />);
  }
  const planRow = async (): Promise<HTMLElement> => {
    const section = await screen.findByTestId("loomwright-backlogs");
    return within(section).findByText((_, el) => el?.getAttribute("data-testid") === "loomwright-plan" && el.getAttribute("data-plan") === PLAN) as Promise<HTMLElement>;
  };

  it("a plan whose run isn't finished links to Queue in place of Start; a done one offers Start", async () => {
    mountRuns(kernel({ ...RUNS("paused"), parked: [stranded({ stranded: false, pause_reason: "awaiting_owner" })], queue: queue(), lanes: [] }));
    const r = await planRow();
    await waitFor(() => expect(within(r).getByTestId("loomwright-plan-run").getAttribute("data-state")).toBe("parked"));
    expect(within(r).getByTestId("loomwright-plan-run-queue").getAttribute("href")).toBe("#/loomwright/5/queue");
    expect(within(r).queryByTestId("loomwright-plan-start-button")).toBeNull();
    expect(within(r).queryByTestId("loomwright-plan-run-resume")).toBeNull();
    expect(screen.getByTestId("loomwright-automate-queue").getAttribute("href")).toBe("#/loomwright/5/queue");
    cleanup();
    mountRuns(kernel({ ...RUNS("done"), parked: [], queue: queue(), lanes: [] }));
    const done = await planRow();
    await waitFor(() => expect((within(done).getByTestId("loomwright-plan-start-button") as HTMLButtonElement).textContent).toBe("Start"));
    expect(screen.queryByTestId("loomwright-automate-queue")).toBeNull();
  });
});
