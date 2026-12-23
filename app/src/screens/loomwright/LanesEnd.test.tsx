// @vitest-environment jsdom
// D179: a lane that left the run without landing shows how it ended and what became of its item (Loomwright's
// `lane-status --json` `end`, loomwright#1293), never a bare "abandoned". The ends below are the live run
// automate-2026-12-17-202218's, as the kernel's `laneEndOf` reads them (kernel/test/fixtures/lane-end/).
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { LaneDetail, LaneEnd, LanePageView, LoomwrightWorkspaceResponse } from "../../api/contract";
import { fakeBridge, ok } from "../../store/fake-bridge";
import { timeText } from "./model";
import { LanesTab, foldDefers, laneEndBadge, laneFateText, laneRetryable, sortLanes } from "./LanesTab";

afterEach(cleanup);

const RUN = "automate-2026-12-17-202218";
const PR_1284 = "https://github.com/vikashruhilgit/loomwright/pull/1284";
const PR_1286 = "https://github.com/vikashruhilgit/loomwright/pull/1286";
const ROUTING = ".supervisor/requirements/2026-12-06-090001-review-loop-honours-the-repos-routing.md";
const GUARD = ".supervisor/requirements/archive-approved/07-unattended-runs-refuse-to-continue-with-the-test-integrity-guard-unarmed.md";

const clash = (lanes: { lane: string; pr: string | null }[], cleared = true): LaneEnd["blocker"] => ({ lanes, paths: ["loomwright/scripts/test-dispatch-pr-review.sh"], paths_total: 1, cleared });
const DEFER_L15 = (retry: string | null): LaneEnd => ({
  outcome: "deferred",
  reason_code: "AUT-OVERLAP",
  reason: "Deferred to a later wave: it changes the same files as L15 (loomwright/scripts/test-dispatch-pr-review.sh)",
  blocker: clash([{ lane: "L15", pr: PR_1284 }]),
  item_fate: { state: "requeued", lane: retry, pr: null },
  clears_when: "it frees once L15 merges",
});
const L16_END: LaneEnd = {
  outcome: "deferred",
  reason_code: "no_pr_stop",
  reason: "Deferred to a later wave after its plan stopped with no PR",
  blocker: null,
  item_fate: { state: "done_by", lane: "L17", pr: PR_1286 },
  clears_when: "the owner refines the requirement; the next plan-waves plans it again",
};

function lane(name: string, over: Partial<LaneDetail> = {}): LaneDetail {
  const n = Number(name.slice(1));
  return {
    lane: name,
    kernel_state: "abandoned",
    state: "abandoned",
    reason: null,
    item: ROUTING,
    branch: null,
    pr: null,
    pr_state: null,
    ci: null,
    ci_slot: null,
    started_at: `2026-12-22T${String(n).padStart(2, "0")}:00:00Z`,
    ended_at: null,
    steps: [],
    wave: null,
    counted_tokens: 0,
    partial: false,
    holds: null,
    progress: [],
    questions: [],
    tell: "closed",
    end: null,
    ...over,
  };
}

const LIVE: LaneDetail[] = [
  lane("L15", { kernel_state: "done", state: "removed", item: ".supervisor/requirements/budget.md", pr: PR_1284, pr_state: "MERGED" }),
  lane("L16", { item: GUARD, end: L16_END }),
  lane("L17", { kernel_state: "done", state: "removed", item: GUARD, pr: PR_1286, pr_state: "MERGED" }),
  lane("L18", { end: { ...DEFER_L15("L21"), blocker: { lanes: [{ lane: "L15", pr: PR_1284 }, { lane: "L19", pr: null }], paths: ["a.sh", "b.sh"], paths_total: 6, cleared: true } } }),
  lane("L19", { end: DEFER_L15("L21") }),
  lane("L20", { end: DEFER_L15("L21") }),
  lane("L21", { end: DEFER_L15(null) }),
];

function page(lanes: LaneDetail[], over: Partial<LanePageView> = {}): LanePageView {
  return { lane_run: 1, parent_run_id: RUN, coordinator_session: 339, agent: "lw-manager", settled: false, counts: { total: lanes.length, running: 0, waiting: 0, done: 2, abandoned: 5, stopped: 0 }, generated_at: null, run_started_at: null, lanes, read_error: null, lane_states_read: true, ...over };
}
const data = {} as LoomwrightWorkspaceResponse;
async function mount(view: LanePageView, args: Record<string, string> = { run: RUN }) {
  const fake = fakeBridge();
  fake.route("GET /loomwright/workspaces/:id/lanes/:run_id", () => ok({ workspace_id: 5, run: view }));
  render(<LanesTab api={fake.bridge} workspace={5} data={data} reload={() => undefined} action={null} args={args} pollMs={60_000} />);
  return screen.findAllByTestId("lanes-lane");
}
/** A lane's start as the page writes it. */
const started = (name: string): string => timeText(LIVE.find((l) => l.lane === name)?.started_at as string);
const rowOf = (blocks: HTMLElement[], name: string) => within(blocks.find((b) => b.dataset.lane === name) as HTMLElement);

describe("the words (D179)", () => {
  it("badge: the outcome and the short why, with a count for repeated defers", () => {
    expect(laneEndBadge(DEFER_L15("L21"))).toEqual({ words: "deferred — clash with L15, cleared", tone: "neutral" });
    expect(laneEndBadge({ ...DEFER_L15(null), blocker: clash([{ lane: "L15", pr: null }], false) })).toEqual({ words: "deferred — clash with L15", tone: "neutral" });
    expect(laneEndBadge(DEFER_L15("L21"), 4).words).toBe("deferred 4 times — clash with L15, cleared");
    expect(laneEndBadge({ ...DEFER_L15(null), blocker: clash([{ lane: "L15", pr: null }, { lane: "L19", pr: null }, { lane: "L20", pr: null }]) }).words).toBe("deferred — clash with L15 and 2 more, cleared");
    expect(laneEndBadge(L16_END).words).toBe("deferred — no PR");
    expect(laneEndBadge({ ...L16_END, outcome: "stopped", reason_code: "owner_stop" })).toEqual({ words: "stopped — you stopped it", tone: "parked" });
    expect(laneEndBadge({ ...L16_END, outcome: "failed", reason_code: "escalated" }).words).toBe("failed");
    // An outcome Studio does not know reads "ended"; its reason is shown in the block.
    expect(laneEndBadge({ ...L16_END, outcome: null, reason_code: null }).words).toBe("ended");
  });

  it("fate: retried as, done by, queued again, dropped", () => {
    expect(laneFateText({ state: "requeued", lane: "L21", pr: null })).toBe("retried as L21");
    expect(laneFateText({ state: "requeued", lane: null, pr: null })).toBe("queued to run again");
    expect(laneFateText({ state: "done_by", lane: "L17", pr: PR_1286 })).toBe("done by L17");
    expect(laneFateText({ state: "done_by", lane: null, pr: null })).toBe("done");
    expect(laneFateText({ state: "dropped", lane: null, pr: null })).toBe("dropped");
  });

  it("Retry only for an item really given up on: stopped or failed, and dropped", () => {
    const dropped = { state: "dropped" as const, lane: null, pr: null };
    expect(laneRetryable({ end: { ...L16_END, outcome: "stopped", item_fate: dropped } })).toBe(true);
    expect(laneRetryable({ end: { ...L16_END, outcome: "failed", item_fate: dropped } })).toBe(true);
    expect(laneRetryable({ end: { ...L16_END, outcome: "deferred", item_fate: dropped } })).toBe(false);
    expect(laneRetryable({ end: { ...L16_END, outcome: "failed", item_fate: { state: "requeued", lane: null, pr: null } } })).toBe(false);
    expect(laneRetryable({ end: { ...L16_END, outcome: "stopped", item_fate: { state: "done_by", lane: "L43", pr: null } } })).toBe(false);
    expect(laneRetryable({ end: { ...L16_END, outcome: "superseded", item_fate: dropped } })).toBe(false);
    expect(laneRetryable({ end: null })).toBe(false);
    expect(laneRetryable({})).toBe(false);
  });

  it("folds repeated defers of one item into its newest lane, in the list's own order", () => {
    const groups = foldDefers(sortLanes(LIVE, "oldest"));
    expect(groups.map((g) => [g.lane.lane, g.repeats.map((r) => r.lane)])).toEqual([
      ["L15", []],
      ["L16", []],
      ["L17", []],
      ["L21", ["L20", "L19", "L18"]],
    ]);
    // The lane a link names stays its own row.
    expect(foldDefers(LIVE, "L19").map((g) => [g.lane.lane, g.repeats.map((r) => r.lane)]).slice(3)).toEqual([
      ["L19", []],
      ["L21", ["L20", "L18"]],
    ]);
    // One defer of an item, or a deferred lane with no item read, is not folded.
    expect(foldDefers([LIVE[4] as LaneDetail, lane("L30", { item: null, end: DEFER_L15(null) })]).map((g) => g.repeats.length)).toEqual([0, 0]);
  });
});

describe("the Lanes page on the live run (D179)", () => {
  it("shows L16 deferred, its item done by L17 in #1286, and L18 to L21 as one row deferred 4 times, retried", async () => {
    const blocks = await mount(page(LIVE));
    expect(blocks.map((b) => b.dataset.lane).sort()).toEqual(["L15", "L16", "L17", "L21"]);
    // No lane row says a bare "abandoned" (the head's counts are the kernel's lane-table states).
    expect(within(screen.getByTestId("lanes-list")).queryByText("abandoned")).toBeNull();
    const l16 = rowOf(blocks, "L16");
    expect(l16.getByText("deferred — no PR")).toBeTruthy();
    expect(l16.getByTestId("lanes-row-fate").textContent).toBe("done by L17");
    expect(within(l16.getByTestId("lanes-pr")).getByRole("link", { name: "PR #1286" })).toBeTruthy();
    const l21 = rowOf(blocks, "L21");
    expect(l21.getByText("deferred 4 times — clash with L15, cleared")).toBeTruthy();
    expect(l21.getByTestId("lanes-row-fate").textContent).toBe("queued to run again");
    // Open: the reason, the clash and that it cleared, the earlier defers, and no Retry.
    fireEvent.click(l21.getByTestId("lanes-lane-toggle"));
    expect(l21.getByTestId("lanes-end-reason").textContent).toBe("Deferred to a later wave: it changes the same files as L15 (loomwright/scripts/test-dispatch-pr-review.sh)");
    expect(l21.getByTestId("lanes-end-blocker").textContent).toContain("L15");
    expect(within(l21.getByTestId("lanes-end-blocker")).getByRole("link", { name: "PR #1284" })).toBeTruthy();
    expect(l21.getByTestId("lanes-end-cleared").textContent).toBe(" · cleared since");
    expect(l21.getAllByTestId("lanes-end-repeat").map((r) => r.textContent)).toEqual([
      `L20 deferred — clash with L15, cleared, started ${started("L20")}`,
      `L19 deferred — clash with L15, cleared, started ${started("L19")}`,
      `L18 deferred — clash with L15 and L19, cleared, started ${started("L18")}`,
    ]);
    expect(l21.queryByTestId("lanes-end-retry")).toBeNull();
    expect(l21.queryByTestId("lanes-end-clears")).toBeNull();
  });

  it("an open L16 says when it would have run again only while its item is not done; no Retry", async () => {
    const blocks = await mount(page(LIVE));
    const l16 = rowOf(blocks, "L16");
    fireEvent.click(l16.getByTestId("lanes-lane-toggle"));
    expect(l16.getByTestId("lanes-end-fate").textContent).toContain("done by L17 in PR #1286");
    expect(l16.queryByTestId("lanes-end-clears")).toBeNull();
    expect(l16.queryByTestId("lanes-end-retry")).toBeNull();
  });

  it("a requeued no-PR defer says the owner's step; a clash still holding says when it frees", async () => {
    const blocks = await mount(page([lane("L5", { item: GUARD, end: { ...L16_END, item_fate: { state: "requeued", lane: null, pr: null } } }), lane("L6", { end: { ...DEFER_L15(null), blocker: clash([{ lane: "L15", pr: PR_1284 }], false) } })]));
    const l5 = rowOf(blocks, "L5");
    fireEvent.click(l5.getByTestId("lanes-lane-toggle"));
    expect(l5.getByTestId("lanes-end-clears").textContent).toBe("the owner refines the requirement; the next plan-waves plans it again");
    const l6 = rowOf(blocks, "L6");
    fireEvent.click(l6.getByTestId("lanes-lane-toggle"));
    expect(l6.getByTestId("lanes-end-cleared").textContent).toBe(" · it frees once L15 merges");
    expect(l6.getByTestId("lanes-end-files").textContent).toContain("Shared 1 file");
  });

  it("offers Retry from Requirements for a dropped item, and not once the run is settled", async () => {
    const dropped = lane("L7", { kernel_state: "done", state: "removed", end: { outcome: "stopped", reason_code: "owner_stop", reason: "Stopped by the owner; its item was checked off as skipped", blocker: null, item_fate: { state: "dropped", lane: null, pr: null }, clears_when: null } });
    let blocks = await mount(page([dropped]));
    let l7 = rowOf(blocks, "L7");
    expect(l7.getByText("stopped — you stopped it")).toBeTruthy();
    expect(l7.getByTestId("lanes-row-fate").textContent).toBe("dropped");
    fireEvent.click(l7.getByTestId("lanes-lane-toggle"));
    expect(l7.getByTestId("lanes-end-retry-go").getAttribute("href")).toBe("#/loomwright/5/requirements");
    cleanup();
    blocks = await mount(page([dropped], { settled: true }));
    l7 = rowOf(blocks, "L7");
    fireEvent.click(l7.getByTestId("lanes-lane-toggle"));
    expect(l7.queryByTestId("lanes-end-retry")).toBeNull();
  });

  it("a lane with no end (an older Loomwright or kernel) keeps today's badge", async () => {
    const { end: _none, ...old } = lane("L8");
    const blocks = await mount(page([old as LaneDetail]));
    expect(rowOf(blocks, "L8").getByText("abandoned")).toBeTruthy();
    expect(rowOf(blocks, "L8").queryByTestId("lanes-row-fate")).toBeNull();
  });

  it("renders Loomwright's words as text, never markup", async () => {
    const blocks = await mount(page([lane("L9", { end: { ...DEFER_L15(null), reason: "<img src=x onerror=alert(1)>" } })]));
    const l9 = rowOf(blocks, "L9");
    fireEvent.click(l9.getByTestId("lanes-lane-toggle"));
    expect(l9.getByTestId("lanes-end-reason").textContent).toBe("<img src=x onerror=alert(1)>");
    expect(document.querySelector("img")).toBeNull();
  });
});
