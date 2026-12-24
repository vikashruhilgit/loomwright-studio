// @vitest-environment jsdom
// D186 (2026-12-24, owner; amends D170): seen live in workspace 3. The three items of "Archive gaps: the market P1s"
// were all rows of the running run automate-2026-12-17-202218. The run checked the first one off (its PR merged), and
// the saved backlog board, built 29 hours earlier, still read all three open. The row then said "1 still to do · 2 in a
// running run · 1 open" with an active Start, and the owner's Start answered `already:`, which the row never showed.
// Now a run's finished check-off beats a board that says only open or unknown, the page says how old the board is, and
// a Start that waited on an approval card shows what it answered.
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { LoomwrightActionRun, LoomwrightBacklogPlan, LoomwrightReportState } from "../../api/contract";
import { fakeBridge, ok } from "../../store/fake-bridge";
import { PlanRow } from "./PlanRows";
import { RunsTab } from "./RunsTab";
import { AUTOMATE_RUNS_PAGE, placePlans, settledWords } from "./runs-model";
import { workspace } from "./test-fixtures";
import { StartButton, forgetStarts, parallelOffered } from "./PageStart";
import type { StartContext } from "./PageStart";
import { boardAgeWords, boardKey, boardRuns, boardStates, planView } from "./model";
import { planRunState } from "./planRun";
import type { PlanRunReads } from "./planRun";

beforeEach(forgetStarts);
afterEach(cleanup);

const RUN = "automate-2026-12-17-202218";
const DIR = ".supervisor/requirements/archive-gaps-2026-12-21";
const P = [`${DIR}/2026-12-21-231601-risk.md`, `${DIR}/2026-12-21-231602-pins.md`, `${DIR}/2026-12-21-231603-diff.md`] as const;
type Item = LoomwrightBacklogPlan["items"][number];

const item = (path: string, over: Partial<Item> = {}): Item => ({ path, checked: false, run_check: null, status: "open", queued_in: null, ...over });
const queued = (path: string): Item => item(path, { run_check: "open", queued_in: RUN });

function plan(items: readonly Item[]): LoomwrightBacklogPlan {
  return {
    kind: "plan",
    path: `${DIR}/_BACKLOG-2026-12-21-231606-archive-gaps-market-p1s.md`,
    origin: "checkout",
    title: "Archive gaps: the market P1s",
    status: "pending",
    index: false,
    items,
    runs: [{ run_id: RUN, status: "running", origin: "checkout", parallel: 5, waves: null, own: false, shared_items: 3 }],
  };
}

/** The live plan at 09:31Z: the first item checked off in the run, the other two still in its Queue. */
const LIVE = plan([item(P[0], { run_check: "done", status: "done" }), queued(P[1]), queued(P[2])]);

const board = (state: string): unknown => ({ totals: { [state]: 3 }, items: P.map((p) => ({ item: p.slice(".supervisor/requirements/".length, -3), state, evidence: "## Status: pending" })) });
const OPEN = board("open");
const viewOf = (items: readonly Item[], body: unknown = OPEN) => planView(plan(items), boardStates(body));
const reads: PlanRunReads = { paused: [], lanes: [], running: null, known: true };

describe("a run's finished check-off beats a saved board that still says open (planView)", () => {
  it("the live case: one done in the run, two in its Queue, nothing still to do", () => {
    const view = planView(LIVE, boardStates(OPEN));
    expect(view.pending).toBe(0);
    expect(view.inRun).toBe(2);
    expect(view.items.map((i) => [i.state, i.place, i.settled_by])).toEqual([
      ["done", null, "run"],
      ["open", "in_run", null],
      ["open", "in_run", null],
    ]);
  });

  it("also over unknown, and with the check-off alone (the item's file not stamped yet)", () => {
    expect(viewOf([item(P[0], { run_check: "done" })], board("unknown")).items[0]).toMatchObject({ state: "done", pending: false, board: "unknown" });
  });

  it("an item stamped done or abandoned in its own file since the board was built is settled too", () => {
    expect(viewOf([item(P[0], { status: "done" })]).items[0]).toMatchObject({ state: "done", pending: false, settled_by: "file" });
    expect(viewOf([item(P[0], { status: "abandoned" })]).items[0]).toMatchObject({ state: "abandoned", pending: false, settled_by: "file" });
  });

  it("a board state that says more than open still wins", () => {
    for (const state of ["parked", "conflict", "merged_unstamped", "abandoned"]) {
      expect(viewOf([item(P[0], { run_check: "done", status: "done" })], board(state)).items[0]).toMatchObject({ state, settled_by: null });
    }
  });

  it("D193: a board that saw it still being built was read before the check-off too", () => {
    for (const state of ["in_flight", "pr_open", "brief_shipped"]) {
      expect(viewOf([item(P[0], { run_check: "done", status: "open" })], board(state)).items[0]).toMatchObject({ state: "done", settled_by: "run", board: state, pending: false });
      expect(viewOf([item(P[0], { run_check: "open", status: "open" })], board(state)).items[0]).toMatchObject({ state, settled_by: null, pending: true });
    }
  });

  it("D193: a board's conflict is settled only by a done check-off from another run than the one it names", () => {
    const body = { totals: { conflict: 1 }, items: [{ item: boardKey(P[0]), state: "conflict", evidence: "", run: `.supervisor/automate/${RUN}.md` }] };
    const read = (over: Partial<Item>, runs = boardRuns(body)) => planView(plan([item(P[0], over)]), boardStates(body), runs).items[0];
    expect(read({ run_check: "done", run_checked_in: "automate-2026-12-20-090000" })).toMatchObject({ board: "conflict", state: "done", settled_by: "run" });
    // The run the board blames, a run nobody names, and an unfinished check-off are no news to it.
    expect(read({ run_check: "done", run_checked_in: RUN })).toMatchObject({ state: "conflict", settled_by: null });
    expect(read({ run_check: "done", run_checked_in: null })).toMatchObject({ state: "conflict", settled_by: null });
    expect(read({ run_check: "open", run_checked_in: "automate-2026-12-20-090000" })).toMatchObject({ state: "conflict", settled_by: null });
    // A board that names no run can't be compared, so its word stands.
    expect(read({ run_check: "done", run_checked_in: "automate-2026-12-20-090000" }, new Map())).toMatchObject({ state: "conflict", settled_by: null });
  });

  it("queued again: the run that holds it now wins over any older check-off", () => {
    expect(viewOf([item(P[0], { run_check: "done", status: "open", queued_in: RUN })]).items[0]).toMatchObject({ place: "in_run", pending: false, queued_in: RUN });
  });

  it("the newest run left it unfinished, or skipped it: still to do", () => {
    for (const run_check of ["open", "skipped"] as const) expect(viewOf([item(P[0], { run_check })]).pending).toBe(1);
  });

  it("abandoned in a run but its own file says pending (the owner kept it open): still to do; stamped abandoned: settled", () => {
    expect(viewOf([item(P[0], { run_check: "abandoned", status: "open" })]).pending).toBe(1);
    expect(viewOf([item(P[0], { run_check: "abandoned", status: "abandoned" })]).items[0]).toMatchObject({ state: "abandoned", pending: false });
    expect(viewOf([item(P[0], { run_check: "abandoned", status: null })]).items[0]).toMatchObject({ state: "abandoned", pending: false });
  });
});

const REPORT = { report: "backlog", status: "ok", finished_at: "2026-12-23T04:34:23.044Z", age_seconds: 104_000, stale: false, has_result: true } as LoomwrightReportState;

/** The row as the Runs tab lists it: with Start only when the plan is ready to start. */
function showPlan(p: LoomwrightBacklogPlan, board: unknown, start: StartContext, reads: PlanRunReads) {
  const row = { plan: p, view: planView(p, boardStates(board)), state: planRunState(p, reads) };
  const { ready } = placePlans([row], new Set());
  return render(<ul><PlanRow workspace={3} row={row} lanes={reads.lanes} start={ready.length === 1 ? start : undefined} /></ul>);
}

describe("the plan row, live case", () => {
  const start = (): StartContext => ({ api: fakeBridge().bridge, workspace: 3, blocked: null, mode: "auto", pollMs: 5 });

  it("reads as in a running run, with no Start and a link to that run", async () => {
    showPlan(LIVE, OPEN, start(), reads);
    const row = screen.getByTestId("loomwright-plan");
    expect(within(row).getByText("In a run")).toBeTruthy();
    expect(within(row).getByTestId("loomwright-plan-facts").textContent).toBe("archive-gaps-2026-12-21 · 2 in a running run · 1 done · 1 run");
    expect(within(row).queryByTestId("loomwright-plan-start-button")).toBeNull();
    expect(within(row).getByTestId("loomwright-plan-all-in-run-link").getAttribute("href")).toBe(`#/loomwright/3/runs?run=${RUN}`);
    fireEvent.click(within(row).getByRole("button", { expanded: false }));
    expect((await within(row).findAllByTestId("loomwright-plan-item-place"))[0]?.textContent).toBe("Done in a run (the saved board still says open)");
  });

  it("the page says how old the board is, behind its About line", async () => {
    const fake = fakeBridge();
    fake.route("GET /loomwright/workspaces/:id/automate-runs", () => ok({ workspace_id: 3, total: 0, offset: 0, limit: AUTOMATE_RUNS_PAGE, runs: [], meta: null, plans: [LIVE] }));
    render(<RunsTab api={fake.bridge} workspace={3} data={workspace(3, { bodies: { backlog: OPEN }, reports: [REPORT] })} reload={() => undefined} action={null} args={{}} pollMs={10_000} />);
    expect((await screen.findByTestId("loomwright-backlogs-board-age")).textContent).toMatch(/^Item states: the backlog board read at \d\d:\d\d, 23 Dec \(1 d ago\), plus what runs and the items' own files have finished since\. Refresh reads the board again\.$/);
  });

  it("never calls a failed refresh's time the board's age", () => {
    expect(boardAgeWords({ ...REPORT, stale: true, age_seconds: 120 })).toBe("Item states: an earlier backlog board (the last refresh failed 2 min ago), plus what runs and the items' own files have finished since. Refresh reads the board again.");
    expect(boardAgeWords(undefined)).toBeNull();
    expect(boardAgeWords({ ...REPORT, finished_at: null, age_seconds: null })).toBeNull();
  });

  it("words for an item settled since the board", () => {
    expect(settledWords("abandoned", "run", "unknown")).toBe("Abandoned in a run (the saved board still says unknown)");
    expect(settledWords("done", "file", "open")).toBe("Done, its own file says (the saved board still says open)");
  });

  it("Parallel counts only items really still to do", () => {
    expect(parallelOffered([item(P[0], { status: "done" }), item(P[1])])).toBe(false);
    expect(parallelOffered([item(P[0], { run_check: "done", status: "done" }), item(P[1]), item(P[2])])).toBe(true);
  });
});

describe("a Start that waited on an approval card shows its answer", () => {
  const ALREADY = `All 3 of its open items are already in the running run ${RUN}; nothing new was started.`;
  const runRow = (over: Partial<LoomwrightActionRun>): LoomwrightActionRun => ({
    id: 22, workspace_id: 3, action: "automate", args: null, started_by: "owner", mode_at_start: "ask", approval_id: 345, session_id: null,
    status: "awaiting_approval", outcome: null, started_at: "2026-12-24T09:31:52.925Z", finished_at: null, ...over,
  });

  function setup() {
    const fake = fakeBridge();
    const state = { run: runRow({}) };
    fake.route("POST /loomwright/workspaces/:id/actions/:action/start", () => ok({ mode: "ask", run: state.run, step: null, deduped: false }));
    fake.route("GET /loomwright/action-runs/:id", () => ok({ run: state.run }));
    const ctx: StartContext = { api: fake.bridge, workspace: 3, blocked: null, mode: "ask", pollMs: 5 };
    return { state, ctx, fake };
  }
  const outcome = (): HTMLElement => screen.getByTestId("loomwright-plan-start-outcome");

  it("while the row stays open: the card's link, then the answer", async () => {
    const { state, ctx } = setup();
    render(<StartButton ctx={ctx} plan={LIVE} />);
    fireEvent.click(screen.getByTestId("loomwright-plan-start-button"));
    expect((await screen.findByTestId("loomwright-plan-start-approval")).getAttribute("href")).toBe("#/approvals/345");
    state.run = runRow({ status: "done", outcome: `already: ${ALREADY}` });
    await waitFor(() => expect(outcome().textContent).toBe(ALREADY));
    expect(outcome().getAttribute("data-kind")).toBe("already");
  });

  it("after leaving the page to approve the card and coming back", async () => {
    const { state, ctx } = setup();
    const page = render(<StartButton ctx={ctx} plan={LIVE} />);
    fireEvent.click(screen.getByTestId("loomwright-plan-start-button"));
    await screen.findByTestId("loomwright-plan-start-approval");
    page.unmount();
    state.run = runRow({ status: "done", outcome: `already: ${ALREADY}` });
    render(<StartButton ctx={ctx} plan={LIVE} />);
    await waitFor(() => expect(outcome().textContent).toBe(ALREADY));
  });

  it("another project's row, or another plan's, never shows it; a denied card says so", async () => {
    const { state, ctx } = setup();
    const page = render(<StartButton ctx={ctx} plan={LIVE} />);
    fireEvent.click(screen.getByTestId("loomwright-plan-start-button"));
    await screen.findByTestId("loomwright-plan-start-approval");
    page.unmount();
    const other = render(<StartButton ctx={{ ...ctx, workspace: 4 }} plan={LIVE} />);
    await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
    expect(screen.queryByTestId("loomwright-plan-start-outcome")).toBeNull();
    other.unmount();
    state.run = runRow({ status: "denied", outcome: null });
    render(<StartButton ctx={ctx} plan={LIVE} />);
    await waitFor(() => expect(outcome().textContent).toBe("You declined the approval card, so nothing started."));
  });
});
