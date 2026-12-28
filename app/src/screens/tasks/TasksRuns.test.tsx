// @vitest-environment jsdom
// The Loomwright runs' own part of the Tasks board (D196): what it says before they are read, when a read fails, when the
// kernel can't read one project, and how a run that was missed comes back. The live case is 2026-12-24 about 21:00 IST:
// two lanes of `automate-2026-12-17-202218` were working while the board said "69 cards · 0 working", "Nothing is running.".
import type { ComponentType } from "react";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ApiResult, EventFrame, PausedRunView, StudioBridge, TaskBoardItem } from "../../api/contract";
import { createCommandRegistry } from "../../commands/registry";
import { fakeBridge, ok } from "../../store/fake-bridge";
import type { FakeBridge, Responder } from "../../store/fake-bridge";
import { screen as tasksScreen } from "./index";
import { resetLastBoards } from "./lastKnown";
import { TasksScreen } from "./TasksScreen";

const RUNS = "GET /automate/paused-runs";
const RUN_CARD = "parked-run-automate-2026-12-17-202218";

const RUN: PausedRunView = {
  agent: "mason",
  checkout: "/work/loomwright",
  repo: "o/loomwright",
  run_id: "automate-2026-12-17-202218",
  title: "all open items backlog (2026-12-05)",
  pause_reason: null,
  item: null,
  pr: null,
  stranded: false,
  lanes: ["L31", "L32"].map((lane) => ({ lane, state: "running" as const })),
  lane_counts: { total: 2, running: 2, waiting: 0, done: 0, abandoned: 0, stopped: 0 },
  lane_runs: [],
  parked_lanes: [],
  workspace_id: null,
  blocked: "lanes_running",
  resume_at: null,
  last_session: null,
  reply_blocked: null,
  board_column: "working",
};

const listed = (runs: readonly PausedRunView[] = [RUN]): ApiResult<unknown> => ok({ runs, unreadable: [] });
const never = (): Promise<ApiResult<unknown>> => new Promise(() => undefined);

const DONE: TaskBoardItem = { kind: "task", id: 1, title: "Title 1", state: "done", agent: "mason", playbook: null, item_ref: null, session: null, tokens: null, started: new Date().toISOString(), ended: null, updated: new Date().toISOString(), creator_agent: null, creator_session: null, ticket_pr: null, auth_recovered_by: null, settled: null };

function kernel(runs: Responder, items: readonly TaskBoardItem[] = [DONE]): FakeBridge {
  const fake = fakeBridge();
  fake.route("GET /tasks", () => ok({ groups: items.length === 0 ? [] : [{ state: "done", items }], next_before: null, skipped: null }));
  fake.route("GET /agents", () => ok({ agents: [] }));
  fake.route("GET /status", () => ok({}));
  fake.route("GET /sessions", () => ok({ sessions: [] }));
  fake.route(RUNS, runs);
  (window as unknown as { api?: StudioBridge }).api = fake.bridge;
  return fake;
}

function show(fake: FakeBridge): { unmount: () => void } {
  const Subtitle = tasksScreen.Subtitle as ComponentType;
  return render(
    <>
      <Subtitle />
      <TasksScreen api={fake.bridge} registry={createCommandRegistry()} />
    </>,
  );
}

const pass = (ms: number): Promise<void> =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
/** The mount's reads: the first render's, then the one when the feed has settled as connected (2 s). None comes after. */
const settle = (): Promise<void> => pass(5_000);
const text = (id: string): string => screen.getByTestId(id).textContent ?? "";
const boardDrawn = (): Promise<unknown> => waitFor(() => expect(screen.getByTestId("tasks-board")).toBeTruthy());

/** The field's short list, as read. */
function offers(): (string | null)[] {
  fireEvent.click(screen.getByTestId("tasks-search-input"));
  return screen.queryAllByRole("option").map((o) => o.textContent);
}

/** Nothing on the board states zero runs as a fact. */
function claimsNoZero(): void {
  expect(document.body.textContent).not.toContain("Nothing is running.");
  expect(document.body.textContent).not.toContain("Nothing is parked.");
  expect(document.body.textContent).not.toContain("Nothing waits on you.");
  expect(text("tasks-subtitle")).not.toContain("0 working");
  for (const count of document.querySelectorAll(".tasks-head-count")) expect(count.textContent).not.toMatch(/^0/);
  expect(offers()).toContain("Loomwright runs – not known yet");
}

let eventId = 0;
const event = (): EventFrame => ({ type: "event", id: (eventId += 1), at: new Date().toISOString(), kind: "task_updated", session_id: null, task_id: 1, payload: {} });

beforeEach(() => vi.useFakeTimers({ shouldAdvanceTime: true }));
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  resetLastBoards();
  delete (window as unknown as { api?: StudioBridge }).api;
});

describe("the runs before they are known", () => {
  it("a remount over a remembered board never says nothing is running while the runs are still being read (the live case)", async () => {
    let answer: Responder = () => listed([]);
    const fake = kernel((req) => answer(req));
    const first = show(fake);
    await boardDrawn();
    await waitFor(() => expect(text("tasks-head-work")).toContain("Nothing is running."));
    first.unmount();
    answer = never;
    show(fake);
    await boardDrawn();
    await pass(500);
    claimsNoZero();
  });

  it("a first read that is slow keeps the cards on screen and says the runs are being read", async () => {
    const fake = kernel(never);
    show(fake);
    await boardDrawn();
    await pass(500);
    expect(screen.getByTestId("task-card-task:1")).toBeTruthy();
    claimsNoZero();
  });

  it("an empty board is not called empty while the runs are unknown", async () => {
    show(kernel(never, []));
    await pass(500);
    expect(screen.queryByTestId("tasks-empty")).toBeNull();
  });

  it.each([
    ["refused", { ok: false, status: 500, body: { error: "internal" } }],
    ["timed out", { ok: false, status: 0, connection: { state: "unreachable", reason: "timeout" } }],
  ] as const)("a first read that %s is not zero runs", async (_, failed) => {
    show(kernel(() => failed as ApiResult<unknown>));
    await boardDrawn();
    await pass(500);
    claimsNoZero();
  });

  it("a project the kernel could not read is not zero runs, and its run stays on the board", async () => {
    let answer = listed();
    const fake = kernel(() => answer);
    show(fake);
    await waitFor(() => expect(screen.getByTestId(RUN_CARD)).toBeTruthy());
    answer = ok({ runs: [], unreadable: [{ agent: "mason", checkout: RUN.checkout, reason: "lane_table_unreadable" }] });
    await pass(11_000);
    expect(screen.getByTestId(RUN_CARD)).toBeTruthy();
    cleanup();
    resetLastBoards();
    show(fake);
    await boardDrawn();
    await pass(500);
    claimsNoZero();
  });
});

describe("a run that was missed comes back by itself", () => {
  it("after a failed first read, with no kernel event", async () => {
    let answer: ApiResult<unknown> = { ok: false, status: 500, body: { error: "internal" } };
    show(kernel(() => answer));
    await settle();
    answer = listed();
    await pass(31_000);
    expect(within(screen.getByTestId("tasks-col-work")).getByTestId(RUN_CARD)).toBeTruthy();
  });

  it("after a read that listed none, with no kernel event", async () => {
    let answer = listed([]);
    show(kernel(() => answer));
    await boardDrawn();
    await settle();
    expect(text("tasks-head-work")).toContain("Nothing is running.");
    answer = listed();
    await pass(31_000);
    expect(screen.getByTestId(RUN_CARD)).toBeTruthy();
  });

  it("while events arrive faster than the read answers", async () => {
    const fake = kernel(async () => {
      await new Promise((done) => setTimeout(done, 3_000));
      return listed();
    });
    show(fake);
    await pass(100);
    for (let i = 0; i < 10; i += 1) {
      act(() => fake.emit(event()));
      await pass(1_000);
    }
    expect(screen.getByTestId(RUN_CARD)).toBeTruthy();
  });
});

describe("what the board says while the runs are unknown", () => {
  it("says what is being read where the card will land, and counts nothing as zero", async () => {
    show(kernel(never));
    await boardDrawn();
    await pass(500);
    expect(within(screen.getByTestId("tasks-col-work")).getByTestId("tasks-runs-reading").textContent).toContain("Reading the Loomwright runs");
    expect(text("tasks-subtitle")).toBe("1+ cards · runs not known yet");
    // The columns a run could be in stay open and say so; their counts are not zeros.
    for (const id of ["wait", "work", "park"]) expect(within(screen.getByTestId(`tasks-col-${id}`)).getByText("–").textContent).toBe("– not known yet");
    expect(offers()).toEqual(["Tasks 1", "Loomwright runs – not known yet"]);
    act(() => fireEvent.click(screen.getByTestId("tasks-pick-loomwright_run")));
    expect(text("tasks-subtitle")).toBe("none yet of 1+ cards");
    expect(screen.queryByTestId("tasks-no-match")).toBeNull();
    expect(screen.getByTestId("tasks-runs-reading")).toBeTruthy();
  });

  it("a failed read says so, and Try again reads at once", async () => {
    let answer: ApiResult<unknown> = { ok: false, status: 500, body: { error: "internal" } };
    show(kernel(() => answer));
    await settle();
    expect(text("tasks-runs-failed")).toBe("The Loomwright runs couldn't be read. Something failed inside the kernel.");
    expect(text("tasks-col-work")).toContain("Not known: the Loomwright runs couldn't be read.");
    answer = listed([]);
    await act(async () => fireEvent.click(screen.getByTestId("tasks-runs-retry")));
    await pass(10);
    expect(screen.queryByTestId("tasks-runs-failed")).toBeNull();
    expect(text("tasks-subtitle")).toBe("1 card · 0 working");
    expect(text("tasks-head-work")).toContain("Nothing is running.");
  });

  it("coming back shows the runs as last read, with when, until the new answer", async () => {
    let answer: Responder = () => listed();
    const fake = kernel((req) => answer(req));
    const first = show(fake);
    await waitFor(() => expect(screen.getByTestId(RUN_CARD)).toBeTruthy());
    first.unmount();
    answer = never;
    show(fake);
    await boardDrawn();
    expect(screen.getByTestId(RUN_CARD)).toBeTruthy();
    expect(text("tasks-runs-again")).toMatch(/Showing them as read at \d/);
    expect(text("tasks-subtitle")).toBe("2 cards · 1 working");
  });

  it("an earlier reading that held only a parked run does not say nothing is running", async () => {
    let answer: Responder = () => listed([{ ...RUN, board_column: "parked" }]);
    const fake = kernel((req) => answer(req));
    const first = show(fake);
    await waitFor(() => expect(within(screen.getByTestId("tasks-col-park")).getByTestId(RUN_CARD)).toBeTruthy());
    first.unmount();
    answer = never;
    show(fake);
    await boardDrawn();
    expect(within(screen.getByTestId("tasks-col-park")).getByTestId(RUN_CARD)).toBeTruthy();
    // Working held nothing at the earlier reading: its heading stays beside the field and claims nothing.
    expect(text("tasks-head-work")).toContain("– not known yet");
    expect(text("tasks-head-work")).toContain("Not known until the Loomwright runs are read.");
  });

  it("names the project the kernel could not read", async () => {
    show(kernel(() => ok({ runs: [], unreadable: [{ agent: "mason", checkout: "/work/loomwright", reason: "lane_table_unreadable" }] })));
    await settle();
    expect(text("tasks-runs-failed")).toBe("The kernel couldn't read the Loomwright runs in loomwright.");
  });

  it("a run whose coordinator is working now is a Working card with nothing to press", async () => {
    show(kernel(() => ok({ runs: [], going: [{ ...RUN, lanes: [], blocked: "run_live", reply_blocked: "run_live" }], unreadable: [] })));
    await boardDrawn();
    const card = await waitFor(() => within(screen.getByTestId("tasks-col-work")).getByTestId(RUN_CARD));
    for (const dead of ["parked-run-resume", "parked-run-retire", "discard-attempt-open", "parked-run-reply-send"]) expect(within(card).queryByTestId(dead)).toBeNull();
    expect(offers()).toContain("Loomwright runs 1");
  });
});

describe("the load of reading again", () => {
  it("is one read every 30 s while no run is listed, every 10 s while one is, never two at once, and none while the window is hidden", async () => {
    let answer: Responder = () => listed([]);
    const fake = kernel((req) => answer(req));
    show(fake);
    await settle();
    const during = async (ms: number): Promise<number> => {
      const before = fake.requestsTo(RUNS).length;
      await pass(ms);
      return fake.requestsTo(RUNS).length - before;
    };
    expect(await during(90_000)).toBe(3);
    answer = () => listed();
    await pass(30_000);
    expect(await during(30_000)).toBe(3);

    const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(true);
    expect(await during(60_000)).toBe(0);
    hidden.mockRestore();
    act(() => void document.dispatchEvent(new Event("visibilitychange")));
    expect(await during(1)).toBe(0); // read at once, before the wait
    answer = never;
    expect(await during(60_000)).toBe(1);
  });
});
