// @vitest-environment jsdom
// 2026-12-11 (owner): "the queue itself should resume instead of start. The current automate which is running still
// shows Start." Each Queue tab plan row now says what its run is doing: running (wave, lanes by state, the coordinator
// session, no Start), parked or stranded (Resume and the reply box in the row, the wave progress, the card under
// Details, no separate card below), done (Start returns). A second run sits behind Options with a warning.
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { LaneRunView, LoomwrightAutomateRunsResponse, LoomwrightBacklogPlan, PausedRunView, RunQueueResponse } from "../../api/contract";
import { type FakeBridge, fakeBridge, ok } from "../../store/fake-bridge";
import { AUTOMATE_RUNS_PAGE } from "./AutomateRunsTab";
import { RunQueueTab } from "./RunQueue";
import { entry, workspace } from "./test-fixtures";

afterEach(cleanup);

const CHECKOUT = "/Users/owner/studio-work/loomwright";
const RUN = "automate-2026-12-09-005520";
const PLAN = ".supervisor/requirements/_BACKLOG-2026-12-05-153000-all-open-items.md";
const WAVES = { current: 2, built: [{ wave: 1, round: 2, pr: 1148, merged: true }], closed_out: 3 };

const items = Array.from({ length: 43 }, (_, i) => ({ path: `.supervisor/requirements/item-${i}.md`, checked: i === 0 }));
const plan = (runs: LoomwrightBacklogPlan["runs"]): LoomwrightBacklogPlan => ({ kind: "plan", path: PLAN, origin: "checkout", title: "All open items", status: null, index: false, items, runs });
const page = (plans: LoomwrightBacklogPlan[]): LoomwrightAutomateRunsResponse => ({ workspace_id: 5, total: 0, offset: 0, limit: AUTOMATE_RUNS_PAGE, runs: [], meta: null, plans });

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
    { lane: "L5", item: "b", state: "awaiting_merge", reason: null, pr: null, questions: 0, counted_tokens: 0, partial: false },
    { lane: "L6", item: "c", state: "running", reason: null, pr: null, questions: 0, counted_tokens: 0, partial: false },
  ],
  questions: [],
  read_error: null,
  not_cli_login: [],
  last_stop: null,
};

interface Kernel {
  plans: LoomwrightBacklogPlan[];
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
  fake.route("GET /loomwright/workspaces/:id/automate-runs", () => ok(page(state.plans)));
  fake.route("GET /loomwright/workspaces/:id/lanes", () => ok({ workspace_id: 5, runs: state.lanes }));
  return fake;
}

function mount(fake: FakeBridge) {
  const data = workspace(5, { path: CHECKOUT, actions: [entry("automate", { mode: "auto" })], bodies: {} });
  return render(<RunQueueTab api={fake.bridge} workspace={5} data={data} reload={() => undefined} action={null} args={{}} pollMs={10_000} />);
}

async function row(): Promise<HTMLElement> {
  const section = await screen.findByTestId("loomwright-queue-start");
  return within(section).findByText((_, el) => el?.getAttribute("data-testid") === "loomwright-plan" && el.getAttribute("data-plan") === PLAN) as Promise<HTMLElement>;
}

describe("a Queue tab plan row with an unfinished run", () => {
  it("running: no Start; the run, its wave progress, its lanes by state and the coordinator session", async () => {
    mount(kernel({ plans: [plan([{ run_id: RUN, status: "running", origin: "checkout", parallel: 3, waves: WAVES }])], parked: [], queue: queue({ session_id: 457, agent: "lw-manager" }), lanes: [laneRun] }));
    const r = await row();
    await waitFor(() => expect(within(r).getByTestId("loomwright-plan-run").getAttribute("data-state")).toBe("running"));
    expect(within(r).queryByTestId("loomwright-plan-start-button")).toBeNull();
    expect(within(r).getByTestId("loomwright-plan-run").textContent).toContain(RUN);
    expect(within(r).getByTestId("loomwright-plan-run-progress").textContent).toBe("Wave 1 done (PR #1148 merged, 3 lanes closed out) · wave 2 under way");
    await waitFor(() => expect(within(r).getByTestId("loomwright-plan-run-lanes").textContent).toMatch(/^Lanes: 2 running, 1 awaiting merge\./));
    expect(within(r).getByTestId("loomwright-plan-run-session").textContent).toBe("session 457 in Sessions");
    expect(within(r).queryByTestId("loomwright-plan-run-resume")).toBeNull();
  });

  it("a second run is behind Options, with the warning, and sends the same --backlog start", async () => {
    const fake = kernel({ plans: [plan([{ run_id: RUN, status: "running", origin: "checkout", parallel: 3, waves: WAVES }])], parked: [], queue: queue({ session_id: 457, agent: "lw-manager" }), lanes: [laneRun] });
    fake.route("POST /loomwright/workspaces/:id/actions/:action/start", (req) => {
      expect(req.body).toEqual({ args: ["--backlog", PLAN] });
      return ok({ mode: "auto", run: { id: 9, action: "automate", status: "done", outcome: "queued: run queue 500, lw-manager's run", approval_id: null }, step: null, deduped: false });
    });
    mount(fake);
    const r = await row();
    await waitFor(() => expect(within(r).getByTestId("loomwright-plan-run").getAttribute("data-state")).toBe("running"));
    expect(within(r).queryByTestId("loomwright-plan-run-another-warning")).toBeNull();
    fireEvent.click(within(r).getByTestId("loomwright-plan-run-another"));
    expect(within(r).getByTestId("loomwright-plan-run-another-warning").textContent).toMatch(/^This plan's run automate-2026-12-09-005520 isn't finished\. The kernel runs one run per checkout, so a new Start waits in the queue/);
    const start = within(r).getByTestId("loomwright-plan-start-button") as HTMLButtonElement;
    expect(start.textContent).toBe("Start another run");
    await waitFor(() => expect(start.disabled).toBe(false));
    fireEvent.click(start);
    await waitFor(() => expect(fake.requestsTo("POST /loomwright/workspaces/:id/actions/:action/start")).toHaveLength(1));
  });

  it("stranded: Resume and the reply box are in the row with the progress and last message; the separate card is gone, and it sits under Details", async () => {
    const fake = kernel({ plans: [plan([{ run_id: RUN, status: "running", origin: "checkout", parallel: 3, waves: WAVES }])], parked: [stranded()], queue: queue(), lanes: [] });
    fake.route("POST /automate/paused-runs/:run_id/resume", (req) => {
      expect(req.params).toEqual({ run_id: RUN });
      expect(req.body).toEqual({ agent: "lw-manager", checkout: CHECKOUT });
      return ok({ queue_id: 77 });
    });
    mount(fake);
    const r = await row();
    await waitFor(() => expect(within(r).getByTestId("loomwright-plan-run").getAttribute("data-state")).toBe("stranded"));
    expect(within(r).getByTestId("loomwright-plan-run").textContent).toContain("Stranded");
    expect(within(r).queryByTestId("loomwright-plan-start-button")).toBeNull();
    expect(within(r).getByTestId("loomwright-plan-run-progress").textContent).toBe("Wave 1 done (PR #1148 merged, 3 lanes closed out) · wave 2 under way");
    expect(within(r).getByTestId("loomwright-plan-run-last").textContent).toBe("Last message from session 456: The lane helpers were refused; I stopped.");
    expect(within(r).getByTestId("parked-run-reply")).toBeTruthy();
    await waitFor(() => expect(screen.queryByTestId("loomwright-queue-parked")).toBeNull());
    fireEvent.click(within(r).getByTestId("loomwright-plan-run-details"));
    expect(within(r).getByTestId(`parked-run-${RUN}`)).toBeTruthy();
    expect(within(r).getByTestId("parked-run-retire")).toBeTruthy();
    fireEvent.click(within(r).getByTestId("loomwright-plan-run-resume"));
    await waitFor(() => expect(fake.requestsTo("POST /automate/paused-runs/:run_id/resume")).toHaveLength(1));
  });

  it("parked: the pause reason in the row, and Resume off with why while it is blocked", async () => {
    mount(kernel({ plans: [plan([{ run_id: RUN, status: "paused", origin: "checkout", parallel: 3, waves: WAVES }])], parked: [stranded({ stranded: false, pause_reason: "awaiting_owner", blocked: "resume_queued" })], queue: queue(), lanes: [] }));
    const r = await row();
    await waitFor(() => expect(within(r).getByTestId("loomwright-plan-run").getAttribute("data-state")).toBe("parked"));
    expect(within(r).getByTestId("loomwright-plan-run-reason").textContent).toBe("Paused: awaiting_owner");
    expect((within(r).getByTestId("loomwright-plan-run-resume") as HTMLButtonElement).disabled).toBe(true);
    expect(within(r).getByTestId("loomwright-plan-run-blocked").textContent).toBe("Resume queued");
  });

  it("done: Start returns", async () => {
    mount(kernel({ plans: [plan([{ run_id: RUN, status: "done", origin: "checkout", parallel: 3, waves: WAVES }])], parked: [], queue: queue(), lanes: [] }));
    const r = await row();
    await waitFor(() => expect((within(r).getByTestId("loomwright-plan-start-button") as HTMLButtonElement).textContent).toBe("Start"));
    expect(within(r).queryByTestId("loomwright-plan-run")).toBeNull();
  });

  it("a parked run whose plan row is not on show keeps its card below", async () => {
    // Every item is checked, so the plan is not "open" and its row is hidden until Show all.
    const settled = { ...plan([{ run_id: RUN, status: "paused", origin: "checkout", parallel: 3, waves: WAVES }]), items: [{ path: "x.md", checked: true }] };
    mount(kernel({ plans: [settled], parked: [stranded({ stranded: false, pause_reason: "awaiting_owner" })], queue: queue(), lanes: [] }));
    await waitFor(() => expect(screen.getByTestId("loomwright-queue-parked")).toBeTruthy());
    expect(screen.getByTestId(`parked-run-${RUN}`)).toBeTruthy();
  });
});
