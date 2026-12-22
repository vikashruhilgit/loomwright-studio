// @vitest-environment jsdom
// lq5: Start is a picker of this checkout's listed plan docs (never free text), on the Automate runs tab since
// 2026-12-11, and is off, with the reason, while no Manager is assigned; each start's answer (Manual step, Ask card,
// queued at position N, refused) shows in words. The Queue tab's queue view keeps this checkout's rows: a parked run that holds the checkout comes first and is
// marked as blocking, then the running session, then the queued runs with Move up / Move down / Run next / Remove
// (each the owner's route) and the Manager's suggestion. Pause all toggles the owner's pause routes.
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type {
  LoomwrightAutomateRunsResponse,
  LoomwrightBacklogPlan,
  ManagerAnswersResponse,
  PausedRunView,
  ProjectManagerResponse,
  QueuedRunView,
  RunQueueResponse,
} from "../../api/contract";
import { type FakeBridge, fakeBridge, ok } from "../../store/fake-bridge";
import { AUTOMATE_RUNS_PAGE, AutomateRunsTab } from "./AutomateRunsTab";
import { MODE_WORDS, planStartBlock, queuedIdOf, startRefusalText, waitingWords } from "./PageStart";
import { RunQueueTab } from "./RunQueue";
import { entry, refused, run, workspace } from "./test-fixtures";

afterEach(cleanup);

const CHECKOUT = "/Users/owner/code/repo-5";

/** A plan with one unchecked item (open, never run) unless `over` says otherwise. */
const plan = (path: string, over: Partial<LoomwrightBacklogPlan> = {}): LoomwrightBacklogPlan => ({ kind: "plan", path, origin: "checkout", title: "", status: null, index: false, items: [{ path: `${path}/item`, checked: false }], runs: [], ...over });

const PLANS = [
  plan(".supervisor/requirements/lw-queue/_BACKLOG-a.md", { title: "Queue work" }),
  plan(".supervisor/requirements/x/_BACKLOG-b.md"),
  plan(".supervisor/requirements/m/_BACKLOG-meta.md", { origin: "meta" }),
  { ...plan(".supervisor/requirements/f"), kind: "folder" as const },
  plan(".supervisor/requirements/s/_BACKLOG-settled.md", { title: "Settled work", items: [{ path: "s/a", checked: true }] }),
];

const runsPage = (): LoomwrightAutomateRunsResponse => ({ workspace_id: 5, total: 0, offset: 0, limit: AUTOMATE_RUNS_PAGE, runs: [], meta: null, plans: PLANS });

const queued = (queue_id: number, position: number, over: Partial<QueuedRunView> = {}): QueuedRunView => ({
  queue_id,
  position,
  sort: position,
  agent: "lw-manager",
  kind: "backlog",
  checkout: CHECKOUT,
  repo: "owner/repo-5",
  backlog: `${CHECKOUT}/.supervisor/requirements/lw-queue/_BACKLOG-${queue_id}.md`,
  run_id: null,
  source: "manual",
  enqueued_at: "2026-12-06T10:00:00.000Z",
  not_before: null,
  waiting: null,
  ...over,
});

const queue = (over: Partial<RunQueueResponse> = {}): RunQueueResponse => ({ limit: { state: "unset", runs_at_once: null, effective: 1 }, running: [], queued: [], checkouts: [], ...over });

const parked = (run_id: string, over: Partial<PausedRunView> = {}): PausedRunView => ({
  agent: "lw-manager",
  checkout: CHECKOUT,
  repo: "owner/repo-5",
  run_id,
  title: "Queue work",
  pause_reason: "awaiting_owner",
  item: null,
  pr: null,
  stranded: false,
  blocked: null,
  resume_at: null,
  last_session: { id: 40, status: "completed", message: "Which plan first?" },
  ...over,
});

const manager = (agent: string | null): ProjectManagerResponse => ({ workspace_id: 5, manager: agent, set_at: null, status: agent === null ? { state: "none", last_offer: null } : { state: "assigned", manager: agent, set_at: "t" } });

interface Kernel {
  queue: RunQueueResponse;
  parked: PausedRunView[];
  paused: boolean;
  manager: string | null;
  suggestions: ManagerAnswersResponse["suggestions"];
}

function kernel(state: Kernel): FakeBridge {
  const fake = fakeBridge();
  fake.route("GET /automate/run-queue", () => ok(state.queue));
  fake.route("GET /automate/paused-runs", () => ok({ runs: state.parked, unreadable: [] }));
  fake.route("GET /status", () => ok({ paused: state.paused }));
  fake.route("GET /agents", () => ok({ agents: [] }));
  fake.route("GET /loomwright/workspaces/:id/manager/answers", () => ok({ workspace_id: 5, answers: [], suggestions: state.suggestions }));
  fake.route("GET /loomwright/workspaces/:id/manager", () => ok(manager(state.manager)));
  fake.route("GET /loomwright/workspaces/:id/automate-runs", () => ok(runsPage()));
  fake.route("GET /loomwright/workspaces/:id/lanes", () => ok({ workspace_id: 5, runs: [] }));
  return fake;
}

const base = (over: Partial<Kernel> = {}): Kernel => ({ queue: queue(), parked: [], paused: false, manager: "lw-manager", suggestions: [], ...over });

function mount(fake: FakeBridge, args: Record<string, string> = {}, mode: "manual" | "ask" | "auto" = "auto") {
  const data = workspace(5, { actions: [entry("automate", { mode })], bodies: {} });
  return render(<RunQueueTab api={fake.bridge} workspace={5} data={data} reload={() => undefined} action={null} args={args} pollMs={10_000} />);
}

/** The Automate runs tab, where Start lives. */
function mountRuns(fake: FakeBridge, args: Record<string, string> = {}, mode: "manual" | "ask" | "auto" = "auto") {
  const data = workspace(5, { path: CHECKOUT, actions: [entry("automate", { mode })], bodies: {} });
  return render(<AutomateRunsTab api={fake.bridge} workspace={5} data={data} reload={() => undefined} action={null} args={args} pollMs={10_000} />);
}

/** The Start list's plan row for `path`. */
const planRow = async (path: string): Promise<HTMLElement> => {
  const section = await screen.findByTestId("loomwright-backlogs");
  return within(section).findByText((_, el) => el?.getAttribute("data-testid") === "loomwright-plan" && el.getAttribute("data-plan") === path) as Promise<HTMLElement>;
};

const startOf = (row: HTMLElement): HTMLButtonElement => within(row).getByTestId("loomwright-plan-start-button") as HTMLButtonElement;

describe("words", () => {
  it("a plan doc can start from the checkout or the meta branch; a folder backlog says why not", () => {
    expect(planStartBlock({ kind: "plan", origin: "checkout" })).toBeNull();
    expect(planStartBlock({ kind: "plan", origin: "meta" })).toBeNull();
    expect(planStartBlock({ kind: "folder", origin: "checkout" })).toMatch(/folder backlog/);
    expect(planStartBlock({ kind: "folder", origin: "meta" })).toMatch(/folder backlog/);
  });

  it("reads the queue id from the start's outcome, the wait reason without its code, each refusal and each mode in words", () => {
    expect(queuedIdOf("queued: run queue 412, lw-manager's run")).toBe(412);
    expect(queuedIdOf(null)).toBeNull();
    expect(waitingWords("run_queued: checkout busy: run 20261206 holds the lock")).toBe("Waiting: checkout busy: run 20261206 holds the lock");
    expect(waitingWords(null)).toBe("Waiting its turn.");
    expect(startRefusalText("no_manager_assigned", "x")).toMatch(/no Manager yet/);
    expect(startRefusalText("something_new", "a <b>")).toBe("The kernel refused the start (something_new): a <b>.");
    expect(MODE_WORDS.manual).toMatch(/your own Start queues the Manager.s run at once/);
    expect(MODE_WORDS.manual).not.toMatch(/yourself/);
  });
});

describe("Start, on the Automate runs tab", () => {
  it("lists the plan docs with work (folders and settled ones behind Show all), and a row's Start sends exactly --backlog <path>", async () => {
    const state = base();
    const fake = kernel(state);
    fake.route("POST /loomwright/workspaces/:id/actions/:action/start", (req) => {
      expect(req.params).toEqual({ id: 5, action: "automate" });
      expect(req.body).toEqual({ args: ["--backlog", ".supervisor/requirements/x/_BACKLOG-b.md"] });
      state.queue = queue({ queued: [queued(9, 1, { checkout: "/elsewhere" }), queued(412, 2)] });
      return ok({ mode: "auto", run: run(7, { action: "automate", status: "done", outcome: "queued: run queue 412, lw-manager's run" }), step: null, deduped: false });
    });
    mountRuns(fake);
    const section = await screen.findByTestId("loomwright-backlogs");
    await waitFor(() => expect(within(section).getAllByTestId("loomwright-plan")).toHaveLength(3));
    expect(within(section).getByTestId("loomwright-backlogs-state").textContent).toBe("Backlogs: 3 plan docs with work still to do · 3 never run");
    expect(within(section).getByTestId("loomwright-backlogs-all").textContent).toBe("Show all 5 backlogs (2 hidden: 1 folder and 1 settled plan doc)");
    expect(within(section).getByTestId("loomwright-backlogs-legend").textContent).toMatch(/^Never run: it has items to do/);
    expect(within(section).getByTestId("loomwright-start-mode").textContent).toMatch(/Automate is set to Auto/);
    const meta = await planRow(".supervisor/requirements/m/_BACKLOG-meta.md");
    expect(startOf(meta).disabled).toBe(false);
    expect(within(meta).getByTestId("loomwright-plan-start-options")).toBeTruthy();
    expect(within(section).queryAllByTestId("loomwright-plan").map((p) => p.getAttribute("data-plan"))).not.toContain(".supervisor/requirements/f");
    fireEvent.click(within(section).getByTestId("loomwright-backlogs-all"));
    await waitFor(() => expect(within(section).getAllByTestId("loomwright-plan")).toHaveLength(5));
    expect(startOf(await planRow(".supervisor/requirements/f")).disabled).toBe(true);
    const row = await planRow(".supervisor/requirements/x/_BACKLOG-b.md");
    await waitFor(() => expect(startOf(row).disabled).toBe(false));
    fireEvent.click(startOf(row));
    await waitFor(() => expect(within(row).getByTestId("loomwright-plan-start-outcome").textContent).toBe("Queued at position 2."));
    expect(fake.requestsTo("POST /loomwright/workspaces/:id/actions/:action/start")).toHaveLength(1);
  });

  it("?plan= opens the list searched for that plan", async () => {
    mountRuns(kernel(base()), { plan: "_BACKLOG-b" });
    const section = await screen.findByTestId("loomwright-backlogs");
    await waitFor(() => expect(within(section).getAllByTestId("loomwright-plan").map((p) => p.getAttribute("data-plan"))).toEqual([".supervisor/requirements/x/_BACKLOG-b.md"]));
  });

  it("is off with the reason while the project has no Manager, and nothing is sent", async () => {
    const fake = kernel(base({ manager: null }));
    mountRuns(fake);
    await waitFor(() => expect(screen.getByTestId("loomwright-start-why").textContent).toMatch(/Start needs a Manager/));
    expect(startOf(await planRow(".supervisor/requirements/x/_BACKLOG-b.md")).disabled).toBe(true);
    expect(fake.requestsTo("POST /loomwright/workspaces/:id/actions/:action/start")).toHaveLength(0);
  });

  it("shows Ask's approval link, a forced-Manual step, and a refusal in plain words", async () => {
    const fake = kernel(base());
    let answer: unknown = ok({ mode: "ask", run: run(8, { action: "automate", status: "awaiting_approval", approval_id: 91 }), step: null, deduped: false });
    fake.route("POST /loomwright/workspaces/:id/actions/:action/start", () => answer as never);
    mountRuns(fake, {}, "ask");
    const row = await planRow(".supervisor/requirements/x/_BACKLOG-b.md");
    await waitFor(() => expect(startOf(row).disabled).toBe(false));
    fireEvent.click(startOf(row));
    expect((await within(row).findByTestId("loomwright-plan-start-approval")).getAttribute("href")).toBe("#/approvals/91");
    // D171: since D170 an approved owner start may join the live run, so the note never says only "queued".
    expect(within(row).getByTestId("loomwright-plan-start-approval").textContent).toBe("Waiting on your approval (#91); once approved it starts, joins the running run, or waits its turn behind it.");
    // D73: an owner's Start answers a step only when the action is forced Manual (never for a plain Manual mode).
    answer = ok({ mode: "manual", run: null, step: "automate needs a script the safety kernel never admits.", inputs: [], forced_manual: "policy_blocked" });
    fireEvent.click(startOf(row));
    await waitFor(() => expect(within(row).getByTestId("loomwright-plan-start-outcome").textContent).toBe("Nothing ran: automate needs a script the safety kernel never admits."));
    answer = refused(409, "workspace_no_repo", "no repo");
    fireEvent.click(startOf(row));
    await waitFor(() => expect(within(row).getByTestId("loomwright-plan-start-outcome").textContent).toMatch(/no GitHub repo/));
  });
});


describe("Start in Manual (D73): the owner's press is the consent", () => {
  it("says so, and the owner's Start queues the Manager's run at once with no card", async () => {
    const state = base();
    const fake = kernel(state);
    fake.route("POST /loomwright/workspaces/:id/actions/:action/start", (req) => {
      expect(req.body).toEqual({ args: ["--backlog", ".supervisor/requirements/x/_BACKLOG-b.md"] });
      state.queue = queue({ queued: [queued(412, 1)] });
      // The kernel runs an owner's start of a Manual action as Auto (`startCockpitAction`'s ownerStart).
      return ok({ mode: "auto", run: run(7, { action: "automate", status: "done", outcome: "queued: run queue 412, lw-manager's run" }), step: null, deduped: false });
    });
    mountRuns(fake, {}, "manual");
    const section = await screen.findByTestId("loomwright-backlogs");
    expect(within(section).getByTestId("loomwright-start-mode").textContent).toMatch(/^Automate is set to Manual for this project: your own Start queues the Manager's run at once, and Wright or a signal never starts one\./);
    const row = await planRow(".supervisor/requirements/x/_BACKLOG-b.md");
    await waitFor(() => expect(startOf(row).disabled).toBe(false));
    fireEvent.click(startOf(row));
    await waitFor(() => expect(within(row).getByTestId("loomwright-plan-start-outcome").textContent).toBe("Queued at position 1."));
    expect(within(row).queryByTestId("loomwright-plan-start-approval")).toBeNull();
    expect(fake.requestsTo("POST /loomwright/workspaces/:id/actions/:action/start")).toHaveLength(1);
  });
});

describe("the queue view", () => {
  it("keeps this checkout's queued runs in order, with why each waits and the Manager's suggestion, and counts the others", async () => {
    const fake = kernel(
      base({
        queue: queue({ queued: [queued(1, 1, { checkout: "/elsewhere" }), queued(2, 2, { waiting: "run_queued: a run holds the lock" }), queued(3, 3)], checkouts: [{ checkout: CHECKOUT, running: null, queued: [2, 3], busy: "a run holds the lock", blocked_by: [] }] }),
        suggestions: [{ id: 1, at: "t", by: "lw-manager", workspace_id: 5, queue_id: 3, reason: "smaller change" }],
      }),
    );
    mount(fake);
    const rows = await screen.findAllByTestId("loomwright-queue-run");
    expect(rows.map((r) => r.getAttribute("data-position"))).toEqual(["2", "3"]);
    expect(within(rows[0] as HTMLElement).getByTestId("loomwright-queue-waiting").textContent).toBe("Waiting: a run holds the lock");
    expect(within(rows[1] as HTMLElement).getByTestId("loomwright-queue-suggestion").textContent).toMatch(/smaller change/);
    expect(within(rows[0] as HTMLElement).queryByTestId("loomwright-queue-suggestion")).toBeNull();
    expect((within(rows[1] as HTMLElement).getByTestId("loomwright-queue-down") as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByTestId("loomwright-queue-others").textContent).toMatch(/1 more run is queued in other projects/);
    // The run limit is read-only here, with a link to its one control on the Loomwright overview (2026-12-13).
    const limit = screen.getByTestId("loomwright-queue-limit");
    expect(limit.textContent).toBe("Not set: one run at a time, across every project. Change it on the Loomwright page");
    expect(within(limit).getByTestId("loomwright-queue-limit-link").getAttribute("href")).toBe("#/loomwright");
    expect(within(limit).queryByRole("textbox")).toBeNull();
    expect(within(limit).queryByRole("button")).toBeNull();
  });

  it("Move up, Run next and Remove send the owner's queue routes, and a refused removal says why", async () => {
    const fake = kernel(base({ queue: queue({ queued: [queued(2, 1), queued(3, 2), queued(4, 3)] }) }));
    const moves: unknown[] = [];
    fake.route("POST /automate/run-queue/:queue_id/move", (req) => {
      moves.push([req.params?.queue_id, req.body]);
      return ok({ queued: [] });
    });
    fake.route("POST /automate/run-queue/:queue_id/remove", () => refused(409, "starting", "it is starting"));
    mount(fake);
    const rows = await screen.findAllByTestId("loomwright-queue-run");
    expect((within(rows[0] as HTMLElement).getByTestId("loomwright-queue-up") as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(within(rows[2] as HTMLElement).getByTestId("loomwright-queue-up"));
    await waitFor(() => expect(moves).toHaveLength(1));
    fireEvent.click(within(rows[2] as HTMLElement).getByTestId("loomwright-queue-next"));
    await waitFor(() => expect(moves).toEqual([[4, { position: 2 }], [4, { position: 1 }]]));
    fireEvent.click(within(rows[1] as HTMLElement).getByTestId("loomwright-queue-remove"));
    fireEvent.click(within(rows[1] as HTMLElement).getByTestId("loomwright-queue-remove-yes"));
    expect((await within(rows[1] as HTMLElement).findByTestId("loomwright-queue-problem")).textContent).toMatch(/starting now/);
    expect(fake.requestsTo("POST /automate/run-queue/:queue_id/remove")).toHaveLength(1);
  });

  it("puts a parked run that holds the checkout first, marked as blocking, with Resume and Reply from its card", async () => {
    const fake = kernel(
      base({
        queue: queue({ queued: [queued(5, 1)], checkouts: [{ checkout: CHECKOUT, running: null, queued: [5], busy: "run r-1 is parked holding the lock", blocked_by: [{ run_id: "r-1", reason: "awaiting_owner", stranded: false }] }] }),
        parked: [parked("r-0", { pause_reason: "awaiting_merge" }), parked("r-1"), parked("r-9", { checkout: "/elsewhere" })],
      }),
    );
    fake.route("POST /automate/paused-runs/:run_id/reply", (req) => {
      expect(req.body).toEqual({ agent: "lw-manager", checkout: CHECKOUT, text: "Plan a first" });
      return ok({ queue_id: 6, session: 40, run_id: "r-1", agent: "lw-manager", checkout: CHECKOUT });
    });
    mount(fake);
    expect((await screen.findByTestId("loomwright-queue-blocked")).textContent).toMatch(/holds this checkout/);
    const cards = screen.getAllByTestId("loomwright-queue-parked-run");
    expect(cards.map((c) => [c.getAttribute("data-run"), c.getAttribute("data-blocking")])).toEqual([
      ["r-1", "true"],
      ["r-0", null],
    ]);
    const first = cards[0] as HTMLElement;
    expect(within(first).getByText("Blocks the queue")).toBeTruthy();
    expect(within(first).getByRole("button", { name: /Resume/ })).toBeTruthy();
    fireEvent.change(within(first).getByRole("textbox"), { target: { value: "Plan a first" } });
    fireEvent.click(within(first).getByRole("button", { name: /Send/ }));
    await waitFor(() => expect(fake.requestsTo("POST /automate/paused-runs/:run_id/reply")).toHaveLength(1));
  });

  it("Pause all and Unpause send the owner's pause routes", async () => {
    const state = base();
    const fake = kernel(state);
    fake.route("POST /pause", () => {
      state.paused = true;
      return ok({ paused: true });
    });
    mount(fake);
    const button = await screen.findByTestId("loomwright-queue-pause");
    expect(button.textContent).toBe("Pause all");
    fireEvent.click(button);
    await waitFor(() => expect(screen.getByTestId("loomwright-queue-pause").textContent).toBe("Unpause"));
    expect(screen.getByTestId("loomwright-queue-paused").textContent).toMatch(/keep their place/);
  });

  it("says when the queue can't be read, and that nothing is queued here", async () => {
    const fake = kernel(base());
    fake.route("GET /automate/run-queue", () => refused(500, "boom", "db locked"));
    const { unmount } = mount(fake);
    await waitFor(() => expect(screen.getByTestId("loomwright-queue-state").textContent).toMatch(/can't be read/));
    unmount();
    mount(kernel(base()));
    expect((await screen.findByTestId("loomwright-queue-empty")).textContent).toBe("Nothing is queued in this project.");
  });
});
