// @vitest-environment jsdom
// D118: the Lanes page of a per-PR run (`wave: off`, a rolling lane pool) and of a wave run. A per-PR run says its lane
// PRs merge on their own and shows no wave line; Loomwright's last fill reads "Running K of N lanes" with one line per
// slot that runs no lane; each lane says who acts next. A run Loomwright reports no fill for shows no count or reason.
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { LaneDetail, LaneFill, LaneFillSlot, LanePageView, LanePool, LoomwrightWorkspaceResponse } from "../../api/contract";
import { fakeBridge, ok } from "../../store/fake-bridge";
import { LanesTab, fillHead, fillSlotText, planHead, poolHead, poolQueueText } from "./LanesTab";

/** The lane blocks by lane number (L1, L2, …): the page lists them in its own sort (Working first by default). */
const byLaneNumber = (blocks: HTMLElement[]): HTMLElement[] => [...blocks].sort((a, b) => Number((a.dataset.lane ?? "").slice(1)) - Number((b.dataset.lane ?? "").slice(1)));


afterEach(cleanup);

const RUN = "automate-2026-12-08-223227";

function lane(over: Partial<LaneDetail> = {}): LaneDetail {
  return {
    lane: "L1",
    kernel_state: "running",
    state: "running",
    reason: null,
    item: ".supervisor/requirements/a.md",
    branch: "lw/item-a",
    pr: "https://github.com/o/r/pull/41",
    pr_state: "open",
    ci: "pending",
    ci_slot: { state: "none", position: null },
    started_at: "2026-12-08T17:05:00Z",
    ended_at: null,
    steps: [
      { id: "pick", name: "Pick", state: "done", started_at: null, ended_at: null },
      { id: "plan", name: "Plan", state: "active", started_at: "2026-12-08T17:06:00Z", ended_at: null },
      { id: "build", name: "Build", state: "pending", started_at: null, ended_at: null },
    ],
    wave: { wave: 1, state: "open", pr: "https://github.com/o/r/pull/40", branch: "lw/automate/w1" },
    counted_tokens: 1500,
    partial: false,
    holds: null,
    progress: [
      { kind: "text", at: "2026-12-08T17:10:00Z", tool: null, text: "Reading the requirement.", session: "s-1" },
      { kind: "tool", at: null, tool: "Bash", text: "Check the tree", session: "s-1" },
    ],
    questions: [],
    tell: "working",
    ...over,
  };
}

function page(over: Partial<LanePageView> = {}): LanePageView {
  return {
    lane_run: 1,
    parent_run_id: RUN,
    coordinator_session: 339,
    agent: "lw-manager",
    settled: false,
    counts: { total: 3, running: 1, waiting: 1, done: 1, abandoned: 0, stopped: 0 },
    generated_at: null,
    run_started_at: null,
    lanes: [
      lane(),
      lane({
        lane: "L2",
        kernel_state: "awaiting_input",
        state: "awaiting_input",
        pr: null,
        ci: null,
        branch: null,
        ci_slot: { state: "waiting", position: 2 },
        steps: [],
        wave: { wave: 2, state: "working", pr: null, branch: null },
        progress: [],
        questions: [{ lane: "L2", tool_use_id: "toolu_2", question: "Save it?", header: "LP-SAVE-NOTE", options: ["Save and exit", "Discard"], asked_at: null }],
        tell: "waiting_question",
      }),
      lane({ lane: "L3", kernel_state: "done", state: null, steps: [], wave: null, progress: [], counted_tokens: 0, tell: "closed" }),
    ],
    read_error: null,
    lane_states_read: true,
    ...over,
  };
}

const data = {} as LoomwrightWorkspaceResponse;
const props = (api: ReturnType<typeof fakeBridge>["bridge"], args: Record<string, string>) => ({ api, workspace: 5, data, reload: () => undefined, action: null, args, pollMs: 60_000 });


const FILL: LaneFill = {
  at: "2026-12-17T09:00:00Z",
  running: 1,
  max: 3,
  slots: [
    { slot: 2, kind: "owner_card", text: "L2 waits on your answer to toolu_2", fixable: true, fix: "answer it", item: ".supervisor/requirements/b.md", lane: "L2" },
    { slot: 3, kind: "same_files", text: "03-archive shares kernel/src/x.ts with L1", fixable: false, fix: "L1 merges", item: "reqs/03.md", lane: null },
  ],
};

/** A per-PR run: L1 working, L2 asking, L3 merged waiting for its close-out; no wave on any lane. */
function perPrPage(over: Partial<LanePageView> = {}): LanePageView {
  const base = page();
  return {
    ...base,
    mode: "per_pr",
    fill: FILL,
    lanes: [
      { ...(base.lanes[0] as LaneDetail), wave: null, next: { who: "loomwright", words: "The lane: it is working" } },
      { ...(base.lanes[1] as LaneDetail), wave: null, next: { who: "owner", words: "You: answer its question" } },
      { ...(base.lanes[2] as LaneDetail), kernel_state: "awaiting_input", state: "merged", wave: null, next: { who: "coordinator", words: "Loomwright's coordinator: it closes the lane out and fills the free slot" } },
    ],
    ...over,
  };
}

const listed = (id: string) => ({ lane_run: 1, parent_run_id: id, coordinator_session: 339, agent: "lw-manager", settled: false, coordinator_tokens: 0, lane_tokens: 0, lanes: [], questions: [], read_error: null, not_cli_login: [], last_stop: null });

describe("a per-PR run's Lanes page (D118)", () => {
  it("says the lane PRs merge on their own, running K of N with each free slot's reason, and who acts next per lane, with no wave line", async () => {
    const fake = fakeBridge();
    fake.route("GET /loomwright/workspaces/:id/lanes/:run_id", () => ok({ workspace_id: 5, run: perPrPage() }));
    render(<LanesTab {...props(fake.bridge, { run: RUN })} />);
    const pool = await screen.findByTestId("lanes-pool");
    expect(within(pool).getByTestId("lanes-mode").textContent).toBe("Each lane's PR merges on its own: this run builds no wave PR.");
    expect(within(pool).getByTestId("lanes-fill").textContent).toMatch(/^Running 1 of 3 lanes at Loomwright's last fill, /);
    expect(within(pool).getAllByTestId("lanes-fill-slot").map((s) => s.textContent)).toEqual([
      "Slot 2: L2 waits on your answer to toolu_2 (you can free it: answer it)",
      "Slot 3: 03-archive shares kernel/src/x.ts with L1 (clears when: L1 merges)",
    ]);
    const blocks = byLaneNumber(await screen.findAllByTestId("lanes-lane"));
    expect(blocks.map((b) => within(b).queryByTestId("lanes-wave"))).toEqual([null, null, null]);
    const [l1, l2] = blocks as [HTMLElement, HTMLElement];
    expect(within(l1).getByTestId("lanes-next").textContent).toBe("The lane: it is working");
    expect(within(l2).getByTestId("lanes-next").getAttribute("data-who")).toBe("owner");
  });

  it("Running now counts Loomwright's K of N and gives each working lane its next step", async () => {
    const fake = fakeBridge();
    fake.route("GET /loomwright/workspaces/:id/lanes", () => ok({ workspace_id: 5, runs: [listed(RUN)] }));
    fake.route("GET /loomwright/workspaces/:id/lanes/:run_id", () => ok({ workspace_id: 5, run: perPrPage() }));
    render(<LanesTab {...props(fake.bridge, {})} />);
    const now = await screen.findByTestId("lanes-now");
    await waitFor(() => expect(within(now).getByTestId("lanes-now-count").textContent).toMatch(/^Running 1 of 3 lanes/));
    expect(within(now).getAllByTestId("lanes-now-next").map((n) => n.textContent)[0]).toBe("Next: The lane: it is working");
  });

  it("a run Loomwright reports no fill for shows no count and no reason, only what Loomwright said", async () => {
    const fake = fakeBridge();
    fake.route("GET /loomwright/workspaces/:id/lanes/:run_id", () => ok({ workspace_id: 5, run: perPrPage({ fill: null }) }));
    render(<LanesTab {...props(fake.bridge, { run: RUN })} />);
    const pool = await screen.findByTestId("lanes-pool");
    expect(within(pool).queryByTestId("lanes-fill")).toBeNull();
    expect(within(pool).getByTestId("lanes-mode")).toBeTruthy();
  });
});

describe("a wave run's Lanes page stays readable (D118: the live run is a wave run)", () => {
  it("keeps each lane's wave line, drops 'being worked now', and shows no pool block without a fill", async () => {
    const fake = fakeBridge();
    fake.route("GET /loomwright/workspaces/:id/lanes/:run_id", () => ok({ workspace_id: 5, run: page({ mode: "wave", fill: null }) }));
    render(<LanesTab {...props(fake.bridge, { run: RUN })} />);
    const blocks = byLaneNumber(await screen.findAllByTestId("lanes-lane"));
    expect(screen.queryByTestId("lanes-pool")).toBeNull();
    expect(within(blocks[1] as HTMLElement).getByTestId("lanes-wave").textContent).toBe("Wave 2, whose PR is not built yet");
    expect(screen.queryByText(/being worked now/)).toBeNull();
  });

  it("a wave run with a fill shows its count too (a fill is Loomwright's either way)", async () => {
    const fake = fakeBridge();
    fake.route("GET /loomwright/workspaces/:id/lanes/:run_id", () => ok({ workspace_id: 5, run: page({ mode: "wave", fill: { ...FILL, slots: [] } }) }));
    render(<LanesTab {...props(fake.bridge, { run: RUN })} />);
    const pool = await screen.findByTestId("lanes-pool");
    expect(within(pool).queryByTestId("lanes-mode")).toBeNull();
    expect(within(pool).getByTestId("lanes-fill").textContent).toMatch(/^Running 1 of 3 lanes/);
  });
});

describe("the fill's words", () => {
  it("reads K of N in the owner's words and names who can free a slot", () => {
    expect(fillHead({ ...FILL, max: 1, running: 0 })).toBe("Running 0 of 1 lane");
    expect(fillSlotText({ slot: 1, kind: "hold", text: "held for load", fixable: false, fix: null, item: null, lane: null })).toBe("Slot 1: held for load");
  });
});

// D173, the live case (run automate-2026-12-17-202218, 2026-12-22 09:10): Loomwright's fill record from 02:13 read
// "running 1 of 5" and held L11 and L12 for load; lane-status read both running. The kernel's `pool` leads now.
const STALE_FILL: LaneFill = {
  at: "2026-12-22T02:13:05Z",
  running: 1,
  max: 5,
  slots: [
    { slot: 1, kind: "hold", text: "L11 (claim.md) is held: load overloaded", fixable: false, fix: "it starts itself once the load drops", item: "claim.md", lane: "L11" },
    { slot: 3, kind: "waiting_on_item", text: "budget.md: waiting on claim.md (L11)", fixable: false, fix: "it starts once claim.md merges", item: "budget.md", lane: "L11" },
  ],
};
const LIVE_POOL: LanePool = {
  running: 3,
  max: 5,
  plan_at: "2026-12-22T02:13:05Z",
  slots: [STALE_FILL.slots[1] as LaneFillSlot],
  dropped: 1,
  queue: {
    left: 17,
    groups: [
      { key: "running", words: "running", count: 3 },
      { key: "same_files:L11", words: "waiting on files L11 is changing", count: 7 },
      { key: "waiting_on_item", words: "waiting on an item that hasn't merged", count: 6 },
      { key: "no_reason", words: "with no reason from Loomwright yet", count: 1 },
    ],
  },
};

describe("D173: the pool is led by the live lane states, not Loomwright's last fill record", () => {
  it("reads the live count and the whole queue, and shows the record as Loomwright's plan at its time without the stale slot", async () => {
    const fake = fakeBridge();
    fake.route("GET /loomwright/workspaces/:id/lanes/:run_id", () => ok({ workspace_id: 5, run: perPrPage({ fill: STALE_FILL, pool: LIVE_POOL }) }));
    render(<LanesTab {...props(fake.bridge, { run: RUN })} />);
    const pool = await screen.findByTestId("lanes-pool");
    expect(within(pool).getByTestId("lanes-fill").textContent).toBe("Running 3 of 5 lanes now");
    expect(within(pool).getByTestId("lanes-queue").textContent).toBe("17 items left: 3 running, 7 waiting on files L11 is changing, 6 waiting on an item that hasn't merged, 1 with no reason from Loomwright yet.");
    expect(within(pool).getByTestId("lanes-plan-head").textContent).toMatch(/^Loomwright's plan at .+, for the slots it found free then \(1 of its slots left out: their items run or started since\):$/);
    expect(within(pool).getAllByTestId("lanes-fill-slot").map((s) => s.textContent)).toEqual(["Slot 3: budget.md: waiting on claim.md (L11) (clears when: it starts once claim.md merges)"]);
    // Neither the record's K nor a held running lane shows anywhere.
    expect(pool.textContent).not.toMatch(/Running 1 of 5|last fill|held: load overloaded/);
  });

  it("Running now uses the live count too", async () => {
    const fake = fakeBridge();
    fake.route("GET /loomwright/workspaces/:id/lanes", () => ok({ workspace_id: 5, runs: [listed(RUN)] }));
    fake.route("GET /loomwright/workspaces/:id/lanes/:run_id", () => ok({ workspace_id: 5, run: perPrPage({ fill: STALE_FILL, pool: LIVE_POOL }) }));
    render(<LanesTab {...props(fake.bridge, {})} />);
    const now = await screen.findByTestId("lanes-now");
    await waitFor(() => expect(within(now).getByTestId("lanes-now-count").textContent).toMatch(/^Running 3 of 5 lanes/));
  });

  it("the words: no limit reads lanes running; an empty queue says so; a plan with nothing dropped names no left-out slots", () => {
    expect(poolHead({ ...LIVE_POOL, max: null, running: 1 })).toBe("1 lane running");
    expect(poolQueueText({ left: 0, groups: [] })).toBe("No item is left in the queue.");
    expect(poolQueueText({ left: 1, groups: [{ key: "running", words: "running", count: 1 }] })).toBe("1 item left: 1 running.");
    expect(planHead({ ...LIVE_POOL, dropped: 0, plan_at: null })).toBe("Loomwright's plan, for the slots it found free then:");
  });
});
