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
import { entry, laneQuestionCard, workspace } from "./test-fixtures";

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

/** Session 602's last words in the live run, verbatim. */
const SESSION_602 = [
  "Wave 6 is converted and `wave-build` is running in the background. I'll relay its result when it finishes.",
  "",
  "**Where the run stands**",
  "- **L16** (PR #1193) and **L17** (PR #1195) are converted and waiting to be merged through the wave PR.",
  "",
  "The wave PR is yours to merge, as always. After you merge it, run `/automate --resume automate-2026-12-09-005520` to close the wave out and plan the next one.",
].join("\n");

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

const RUNS = (status: string) => ({ plans: [plan([{ run_id: RUN, status, origin: "checkout" as const, parallel: 3, waves: WAVES, own: true, shared_items: 43 }])], runs: [automateRun(status)] });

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

  it("2026-12-12: a lane question waiting on the owner is answered on the run card with the Approvals form, once", async () => {
    const fake = kernel({ ...RUNS("running"), parked: [], queue: queue({ session_id: 457, agent: "lw-manager" }), lanes: [laneRun] });
    let decided = false;
    const posted: unknown[] = [];
    fake.route("GET /approvals", () => ok({ approvals: [laneQuestionCard(130, "L5", RUN, "Save it?", decided ? { status: "approved" } : {}), laneQuestionCard(131, "L1", "automate-other")] }));
    fake.route("POST /approvals/:id/approve", (req) => {
      posted.push({ id: req.params?.id, body: req.body });
      decided = true;
      return ok({ approval: laneQuestionCard(130, "L5", RUN, "Save it?", { status: "approved" }) });
    });
    mount(fake);
    const c = await card();
    const waiting = await within(c).findByTestId("loomwright-queue-run-questions");
    expect(within(waiting).getByRole("heading", { level: 4 }).textContent).toBe("Waiting on you (1)");
    const form = within(waiting).getByTestId("lane-question-answer");
    expect(form.getAttribute("data-approval")).toBe("130");
    fireEvent.click(within(form).getByRole("radio", { name: /Save and exit/ }));
    fireEvent.click(within(form).getByTestId("lane-question-answer-send"));
    await waitFor(() => expect(within(c).queryByTestId("loomwright-queue-run-questions")).toBeNull());
    expect(posted).toEqual([{ id: 130, body: { decision: "once", answers: { "Save it?": "Save and exit" } } }]);
  });

  it("2026-12-12: a lane question with a card is answered only on the run card; Parallel lanes points there, and a question with no card keeps its row", async () => {
    const asks = (lane: string, id: string) => ({ lane, tool_use_id: id, question: "Save it?", header: "LP-SAVE-NOTE", options: ["Save and exit", "Discard"], asked_at: null });
    const run: LaneRunView = { ...laneRun, questions: [asks("L5", "toolu_130"), asks("L6", "toolu_9")] };
    const fake = kernel({ ...RUNS("running"), parked: [], queue: queue({ session_id: 457, agent: "lw-manager" }), lanes: [run] });
    fake.route("GET /approvals", () => ok({ approvals: [laneQuestionCard(130, "L5", RUN, "Save it?")] }));
    mount(fake);
    const c = await card();
    const waiting = await within(c).findByTestId("loomwright-queue-run-questions");
    expect(within(waiting).getAllByTestId("lane-question-answer")).toHaveLength(1);
    const lanes = await screen.findByTestId("loomwright-lane-runs");
    const pointer = await within(lanes).findByTestId("loomwright-lane-question-on-card");
    expect(pointer.getAttribute("data-lane")).toBe("L5");
    expect(pointer.textContent).toBe('L5 asks: answer it under "Waiting on you" on the run\'s card above.');
    const rows = within(lanes).getAllByTestId("loomwright-lane-question");
    expect(rows.map((r) => r.getAttribute("data-lane"))).toEqual(["L6"]);
  });

  it("2026-12-12: a card still reading its run state has no question form, so the lane's question keeps its one row", async () => {
    const asks = { lane: "L5", tool_use_id: "toolu_130", question: "Save it?", header: "LP-SAVE-NOTE", options: ["Save and exit", "Discard"], asked_at: null };
    const fake = kernel({ ...RUNS("running"), parked: [], queue: queue({ session_id: 457, agent: "lw-manager" }), lanes: [{ ...laneRun, questions: [asks] }] });
    // The parked-runs read fails, so the run's state is not known yet: the card reads "reading", and `onShown` omits it.
    fake.route("GET /automate/paused-runs", () => ({ ok: false, status: 500, body: { error: "read_failed", message: "no" } }));
    fake.route("GET /approvals", () => ok({ approvals: [laneQuestionCard(130, "L5", RUN, "Save it?")] }));
    mount(fake);
    const c = await card();
    await waitFor(() => expect(within(c).getByTestId("loomwright-plan-run").getAttribute("data-state")).toBe("reading"));
    const lanes = await screen.findByTestId("loomwright-lane-runs");
    const rows = await within(lanes).findAllByTestId("loomwright-lane-question");
    expect(rows.map((r) => r.getAttribute("data-lane"))).toEqual(["L5"]);
    expect(within(c).queryByTestId("loomwright-queue-run-questions")).toBeNull();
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
    expect(within(c).getByTestId("loomwright-plan-run-last").textContent).toBe("Session 456's report, in its own words (Studio hasn't checked it): The lane helpers were refused; I stopped.");
    expect(within(c).getByTestId("parked-run-reply")).toBeTruthy();
    await waitFor(() => expect(screen.queryByTestId("loomwright-queue-parked")).toBeNull());
    fireEvent.click(within(c).getByTestId("loomwright-plan-run-details"));
    expect(within(c).getByTestId("parked-run-retire")).toBeTruthy();
    fireEvent.click(within(c).getByTestId("loomwright-plan-run-resume"));
    await waitFor(() => expect(fake.requestsTo("POST /automate/paused-runs/:run_id/resume")).toHaveLength(1));
  });

  // Live, 2026-12-15 (`automate-2026-12-09-005520`, read-only): wave 6's L16 and L17 converted and parked at
  // `awaiting_merge` with their PRs, L18 abandoned, L1-L15 done, no lane process. The card read "Stranded", labelled
  // the reply "Reply to the run", and relayed session 602's last words as the run's state, including a command for the
  // owner to type, while no wave PR existed (D97).
  it("2026-12-15 live: a run whose lanes are parked keeps the parallel framing, and the session's words read as its report with Resume in place of its command", async () => {
    const parked = stranded({
      stranded: false,
      lane_counts: { total: 18, running: 0, waiting: 0, done: 15, abandoned: 1, stopped: 2 },
      lane_runs: [
        { lane: "L15", run_id: `${RUN}-L15`, item: "l15.md", state: "done", pr: "https://github.com/vikashruhilgit/loomwright/pull/1189" },
        { lane: "L16", run_id: `${RUN}-L16`, item: "l16.md", state: "awaiting_merge", pr: "https://github.com/vikashruhilgit/loomwright/pull/1193" },
        { lane: "L17", run_id: `${RUN}-L17`, item: "l17.md", state: "awaiting_merge", pr: "https://github.com/vikashruhilgit/loomwright/pull/1195" },
        { lane: "L18", run_id: `${RUN}-L18`, item: "l18.md", state: "abandoned", pr: null },
      ],
      parked_lanes: [
        { lane: "L16", state: "awaiting_merge" },
        { lane: "L17", state: "awaiting_merge" },
      ],
      last_session: { id: 602, status: "completed", message: SESSION_602 },
    });
    mount(kernel({ ...RUNS("running"), parked: [parked], queue: queue(), lanes: [] }));
    const c = await card();
    await waitFor(() => expect(within(c).getByTestId("loomwright-plan-run").getAttribute("data-state")).toBe("parked"));
    expect(within(c).getByTestId("loomwright-plan-run").textContent).not.toContain("Stranded");
    expect(within(c).getByTestId("loomwright-plan-run-reason").textContent).toBe("Its coordinator ended while its lanes wait for it: L16 awaiting merge, L17 awaiting merge. Resume wakes the coordinator.");
    expect(within(c).getByTestId("parked-run-reply").textContent).toContain("Reply to the run's coordinator");
    expect(within(c).getByTestId("parked-run-reply-lanes").textContent).toBe("Its lanes are parked, waiting for it. Your reply goes to the session that runs them, which carries on from it.");
    const last = within(c).getByTestId("loomwright-plan-run-last");
    expect(last.textContent).toContain("Session 602's report, in its own words (Studio hasn't checked it):");
    expect(last.textContent).not.toContain("Last message from");
    expect(within(c).getByTestId("session-report-command").textContent).toBe(
      `It asks you to run /automate --resume ${RUN}. You don't type commands in Studio: Resume does exactly that.`,
    );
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

// 2026-12-11 (owner, live on automate-2026-12-09-005520): the all-open-items run's 42 items span many plans, and its lanes
// keep run files of their own (`<run>-L<n>`). Only the plan that started it carries its state; the kernel says which
// (`own`) and never lists a lane file under a plan.
describe("a parallel run whose items span several plans, with lane run files", () => {
  const HOST = ".supervisor/requirements/_BACKLOG-2026-12-03-190500-host-contract.md";
  const PLAIN = ".supervisor/requirements/_BACKLOG-2026-11-13-220000-plain-language.md";
  const other = (path: string, title: string, shared: number): LoomwrightBacklogPlan => ({
    kind: "plan",
    path,
    origin: "checkout",
    title,
    status: null,
    index: false,
    items: items.slice(1, 1 + shared).map((i) => ({ ...i, checked: false })),
    runs: [{ run_id: RUN, status: "running", origin: "checkout", parallel: 3, waves: WAVES, own: false, shared_items: shared }],
  });
  const lanes = [
    { run_id: `${RUN}-L1`, lane: "L1", status: "done", pause_reason: null, item: ".supervisor/requirements/item-0.md", check: "done" as const, current_status: null, prs: [] },
    { run_id: `${RUN}-L2`, lane: "L2", status: "done", pause_reason: null, item: ".supervisor/requirements/item-1.md", check: "done" as const, current_status: null, prs: [] },
    { run_id: `${RUN}-L3`, lane: "L3", status: "done", pause_reason: null, item: ".supervisor/requirements/item-2.md", check: "done" as const, current_status: null, prs: [] },
    { run_id: `${RUN}-L4`, lane: "L4", status: "paused", pause_reason: "awaiting_merge", item: ".supervisor/requirements/item-3.md", check: "open" as const, current_status: "awaiting_merge", prs: [{ url: "https://github.com/owner/loomwright/pull/1151", number: 1151, kind: "item" as const }] },
    { run_id: `${RUN}-L5`, lane: "L5", status: "paused", pause_reason: "awaiting_merge", item: ".supervisor/requirements/item-4.md", check: "open" as const, current_status: "awaiting_merge", prs: [{ url: "https://github.com/owner/loomwright/pull/1152", number: 1152, kind: "item" as const }] },
  ];
  const DONE_RUN: LoomwrightAutomateRun = { ...automateRun("done"), run_id: "automate-2026-12-08-120000", title: "an earlier run", waves: null, parallel: null, lane_runs: [] };
  const state = (): Kernel => ({
    plans: [plan([{ run_id: RUN, status: "running", origin: "checkout", parallel: 3, waves: WAVES, own: true, shared_items: 42 }]), other(HOST, "Host contract", 3), other(PLAIN, "Plain language to the owner", 2)],
    runs: [{ ...automateRun("running"), lane_runs: lanes }, DONE_RUN],
    parked: [stranded()],
    queue: queue(),
    lanes: [],
  });
  function mountRuns(fake: FakeBridge) {
    const data = workspace(5, { path: CHECKOUT, actions: [entry("automate", { mode: "auto" })], bodies: {} });
    return render(<AutomateRunsTab api={fake.bridge} workspace={5} data={data} reload={() => undefined} action={null} args={{}} pollMs={10_000} />);
  }
  const row = async (path: string): Promise<HTMLElement> => {
    const section = await screen.findByTestId("loomwright-backlogs");
    return within(section).findByText((_, el) => el?.getAttribute("data-testid") === "loomwright-plan" && el.getAttribute("data-plan") === path) as Promise<HTMLElement>;
  };

  it("only the plan that started the run shows it stranded, with its wave progress; the others say they share items and keep Start", async () => {
    mountRuns(kernel(state()));
    const all = await row(PLAN);
    await waitFor(() => expect(within(all).getByTestId("loomwright-plan-run").getAttribute("data-state")).toBe("stranded"));
    expect(within(all).getByTestId("loomwright-plan-run").getAttribute("data-run")).toBe(RUN);
    expect(within(all).getByTestId("loomwright-plan-run-progress").textContent).toBe("Wave 1 done (PR #1148 merged, 3 lanes closed out) · wave 2 under way");
    expect(within(all).queryByTestId("loomwright-plan-shared-run")).toBeNull();
    for (const [path, n] of [[HOST, 3], [PLAIN, 2]] as const) {
      const r = await row(path);
      expect(within(r).queryByTestId("loomwright-plan-run")).toBeNull();
      expect(within(r).queryByTestId("loomwright-plan-run-resume")).toBeNull();
      expect(within(r).queryByTestId("loomwright-plan-run-progress")).toBeNull();
      expect(within(r).getByTestId("loomwright-plan-shared-run").textContent).toBe(`${n} of its items are in run ${RUN}, which another plan started. See that run`);
      expect(within(within(r).getByTestId("loomwright-plan-shared-run")).getByRole("link").getAttribute("href")).toBe(`#/loomwright/5/automate-runs?run=${RUN}`);
      expect(within(r).getByTestId("loomwright-plan-start-button")).toBeTruthy();
    }
    // No row anywhere names a lane run file.
    for (const el of screen.getAllByTestId("loomwright-plan-run")) expect(el.getAttribute("data-run")).toBe(RUN);
  });

  it("the runs list puts the run under In progress with its lanes nested as one summary, then Done", async () => {
    mountRuns(kernel(state()));
    const sections = await screen.findAllByTestId("loomwright-automate-section");
    expect(sections.map((s) => [s.getAttribute("data-section"), within(s).getAllByTestId("loomwright-automate-run").map((r) => r.getAttribute("data-run"))])).toEqual([
      ["in_progress", [RUN]],
      ["done", ["automate-2026-12-08-120000"]],
    ]);
    const summary = within(sections[0] as HTMLElement).getByTestId("loomwright-automate-lane-summary");
    expect(summary.textContent).toBe("Lanes: L1–L3 done · L4, L5 waiting for merge");
    expect(screen.queryAllByTestId("loomwright-automate-lane-run")).toHaveLength(0);
    fireEvent.click(summary);
    const laneRows = screen.getAllByTestId("loomwright-automate-lane-run");
    expect(laneRows.map((l) => [l.getAttribute("data-lane"), l.getAttribute("data-status")])).toEqual([
      ["L1", "done"],
      ["L2", "done"],
      ["L3", "done"],
      ["L4", "paused"],
      ["L5", "paused"],
    ]);
    expect(laneRows[4]?.textContent).toBe("L5 waiting for merge .supervisor/requirements/item-4.mdPR #1152");
    expect(within(sections[1] as HTMLElement).queryByTestId("loomwright-automate-lane-summary")).toBeNull();
  });

  it("the Queue tab never makes a card of a lane's run file, even one the kernel could not nest", async () => {
    const orphan: LoomwrightAutomateRun = { ...automateRun("paused"), run_id: `${RUN}-L5`, title: "item-4", lane: { parent_run_id: RUN, lane: "L5" }, waves: null, parallel: null };
    mount(kernel({ ...state(), runs: [{ ...automateRun("running"), lane_runs: lanes }, orphan], parked: [stranded()] }));
    await card();
    expect(screen.getAllByTestId("loomwright-queue-run-card").map((c) => c.getAttribute("data-run"))).toEqual([RUN]);
  });
});

