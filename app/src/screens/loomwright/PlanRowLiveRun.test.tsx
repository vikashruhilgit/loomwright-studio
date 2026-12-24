// @vitest-environment jsdom
// D170 (2026-12-22, owner): seen live in workspace 3. The owner's Start added five items of "Backlog: routed write seats"
// to run automate-2026-12-17-202218, and one of them ran as lane L12. The plan row still said "Open", kept an active
// Start, listed every item as "open", and counted "7 still to do · 6 open · 1 unknown". The owner read that as "not
// added". Now:
// - each item the run holds says where it is: in a lane with its PR, waiting in a fill slot with Loomwright's reason,
//   or in the run's Queue;
// - an item the plan ticks done while the board still reads it open is "done in this plan";
// - the badge and counts say "In a running run" and "5 in a running run · 2 done in this plan";
// - Start is disabled and links to the run when every item left is already in it.
// Before this change, every expectation below that names a place, a tick or "In a running run" failed.
import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { LaneRunView, LoomwrightBacklogPlan } from "../../api/contract";
import { fakeBridge } from "../../store/fake-bridge";
import { PlanRow } from "./PlanRows";
import { placePlans, tickedWords } from "./runs-model";
import { runOutcomeWords } from "./ActionCard";
import { boardStates, planCountWords, planView } from "./model";
import { startShownOf } from "./PageStart";
import { auditSentence } from "../budget/audit-sentences";
import type { StartContext } from "./PageStart";
import { allInRunWords, itemPlaceWords, planRunState, prWords } from "./planRun";
import type { PlanRunReads } from "./planRun";

afterEach(cleanup);

const RUN = "automate-2026-12-17-202218";
const R = (stamp: string): string => `.supervisor/requirements/2026-12-06-${stamp}-item.md`;
const TICKED = [R("203000"), R("073000")];
const ADDED = [R("090001"), R("090002"), R("203001"), R("090003"), R("090004")];

/** The live plan: two items ticked in the doc, five unticked and held by the running run's Queue. */
function plan(queued = true): LoomwrightBacklogPlan {
  return {
    kind: "plan",
    path: ".supervisor/requirements/_BACKLOG-2026-12-06-090000-routing-and-ab-findings.md",
    origin: "checkout",
    title: "Backlog: routed write seats, and what the Claude-vs-Grok A/B found",
    status: "pending",
    index: false,
    items: [
      ...TICKED.map((path) => ({ path, checked: true, run_check: null, status: "done" as const, queued_in: null })),
      ...ADDED.map((path) => ({ path, checked: false, run_check: "open" as const, status: "open" as const, queued_in: queued ? RUN : null })),
    ],
    runs: [{ run_id: RUN, status: "running", origin: "checkout", parallel: 5, waves: null, own: false, shared_items: 5 }],
  };
}

/** The board as it read: open for the pending ones, unknown for the off-enum `approved` one. */
const BOARD = {
  totals: { open: 6, unknown: 1 },
  items: [
    { item: TICKED[0]!.slice(".supervisor/requirements/".length, -3), state: "open", evidence: "## Status: pending" },
    { item: TICKED[1]!.slice(".supervisor/requirements/".length, -3), state: "unknown", evidence: "off-enum status line" },
    ...ADDED.map((p) => ({ item: p.slice(".supervisor/requirements/".length, -3), state: "open", evidence: "## Status: pending" })),
  ],
};

/** The lanes read: L12 runs 090004 with its PR; the last fill names 090001 in a slot that waits for a lane to merge. */
const LANES: LaneRunView = {
  lane_run: 7,
  parent_run_id: RUN,
  coordinator_session: 900,
  agent: "lwm",
  settled: false,
  coordinator_tokens: 0,
  lane_tokens: 0,
  lanes: [{ lane: "L12", item: R("090004"), state: "running", reason: null, pr: "https://github.com/o/r/pull/1271", questions: 0, counted_tokens: 0, partial: false }],
  questions: [],
  read_error: null,
  not_cli_login: [],
  last_stop: null,
  fill: { at: "2026-12-22T02:13:05Z", running: 1, max: 5, slots: [{ slot: 3, kind: "same_files", text: "same files as L11: docs/X.md (clears when: it frees once L11 merges)", fixable: false, fix: null, item: R("090001"), lane: null }] },
};

const reads = (lanes: readonly LaneRunView[] = [LANES]): PlanRunReads => ({ paused: [], lanes, running: null, known: true });

/** The row as the Runs tab lists it: with Start only when the plan is ready to start. */
function showPlan(p: LoomwrightBacklogPlan, board: unknown, start: StartContext, reads: PlanRunReads) {
  const row = { plan: p, view: planView(p, boardStates(board)), state: planRunState(p, reads) };
  const { ready } = placePlans([row], new Set());
  return render(<ul><PlanRow workspace={3} row={row} lanes={reads.lanes} start={ready.length === 1 ? start : undefined} /></ul>);
}

describe("the plan's view of a running run's items (planView)", () => {
  it("counts the run's items and the plan's ticks apart from open work", () => {
    const view = planView(plan(), new Map(BOARD.items.map((i) => [i.item, i.state])));
    expect(view.pending).toBe(0);
    expect(view.inRun).toBe(5);
    expect(view.inRunIds).toEqual([RUN]);
    expect(view.counts).toEqual([
      ["place:in_run", 5],
      ["place:ticked", 2],
    ]);
    expect(view.counts.map(([k, n]) => `${n} ${planCountWords(k)}`).join(" · ")).toBe("5 in a running run · 2 done in this plan");
    expect(view.items.filter((i) => i.place === "in_run").every((i) => i.queued_in === RUN)).toBe(true);
  });

  it("without a run holding them, the unticked items are still to do as before; a settled board state is never overridden", () => {
    const view = planView(plan(false), new Map(BOARD.items.map((i) => [i.item, i.state])));
    expect(view.pending).toBe(5);
    expect(view.inRun).toBe(0);
    // A ticked item the board calls done is just done; one in flight keeps its board state.
    const done = planView(plan(false), new Map([[TICKED[0]!.slice(".supervisor/requirements/".length, -3), "done"], [TICKED[1]!.slice(".supervisor/requirements/".length, -3), "in_flight"]]));
    expect(done.items.slice(0, 2).map((i) => [i.state, i.place])).toEqual([
      ["done", null],
      ["in_flight", null],
    ]);
  });

  it("a plan whose items a running run holds is not ready to start", () => {
    const view = planView(plan(), new Map(BOARD.items.map((i) => [i.item, i.state])));
    const placed = placePlans([{ plan: plan(), view, state: planRunState(plan(), reads()) }], new Set());
    expect([placed.ready.length, placed.rest.length]).toEqual([0, 1]);
  });
});

describe("where each item is, in words", () => {
  it("names the lane and its PR, the fill slot's reason, or the Queue row", () => {
    expect(itemPlaceWords(R("090004"), RUN, [LANES])).toBe("Running in L12 (PR #1271)");
    expect(itemPlaceWords(R("090001"), RUN, [LANES])).toBe(`Queued in run ${RUN}, waiting: same files as L11: docs/X.md (clears when: it frees once L11 merges)`);
    expect(itemPlaceWords(R("090002"), RUN, [LANES])).toBe(`In run ${RUN}'s Queue; it starts as a lane frees up`);
    expect(itemPlaceWords(R("090002"), RUN, [])).toBe(`In run ${RUN}'s Queue; it starts as a lane frees up`);
    const held = { ...LANES, lanes: [{ ...LANES.lanes[0]!, state: "held_for_load", reason: "load overloaded" }] };
    expect(itemPlaceWords(R("090004"), RUN, [held])).toBe(`L12 in run ${RUN}: held for load (load overloaded) (PR #1271)`);
    expect(prWords("#1271")).toBe("PR #1271");
    expect(prWords("not a pr")).toBeNull();
  });

  it("says why Start adds nothing only when every item left is in a run", () => {
    expect(allInRunWords({ pending: 0, inRun: 5, inRunIds: [RUN] })).toBe(`All its items are already in run ${RUN}; Start adds nothing new.`);
    expect(allInRunWords({ pending: 1, inRun: 5, inRunIds: [RUN] })).toBeNull();
    expect(allInRunWords({ pending: 0, inRun: 0, inRunIds: [] })).toBeNull();
    expect(tickedWords("unknown")).toBe("Done in this plan (ticked), but the board can't read its file's status line");
    expect(tickedWords("open")).toBe("Done in this plan (ticked), but the board still reads it open");
  });
});

describe("the plan row, live case", () => {
  const start = (): StartContext => ({ api: fakeBridge().bridge, workspace: 3, blocked: null, mode: "auto", pollMs: 5 });

  it("says its items are in the run, counts them, and offers no Start but the run's link (D188)", () => {
    showPlan(plan(), BOARD, start(), reads());
    const row = screen.getByTestId("loomwright-plan");
    expect(within(row).getByText("In a run")).toBeTruthy();
    expect(within(row).getByTestId("loomwright-plan-facts").textContent).toBe("5 in a running run · 2 done in this plan · 1 run");
    expect(within(row).queryByText(/still to do/)).toBeNull();
    expect(within(row).queryByTestId("loomwright-plan-start-button")).toBeNull();
    expect(within(row).getByTestId("loomwright-plan-all-in-run").textContent).toBe(`All 5 items left are in run ${RUN}`);
    expect(within(row).getByTestId("loomwright-plan-all-in-run-link").getAttribute("href")).toBe(`#/loomwright/3/runs?run=${encodeURIComponent(RUN)}`);
  });

  it("lists each item's place once opened", async () => {
    showPlan(plan(), BOARD, start(), reads());
    screen.getByRole("button", { expanded: false }).click();
    const lines = (await screen.findAllByTestId("loomwright-plan-item-place")).map((e) => e.textContent);
    expect(lines).toEqual([
      "Done in this plan (ticked), but the board still reads it open",
      "Done in this plan (ticked), but the board can't read its file's status line",
      `Queued in run ${RUN}, waiting: same files as L11: docs/X.md (clears when: it frees once L11 merges)`,
      `In run ${RUN}'s Queue; it starts as a lane frees up`,
      `In run ${RUN}'s Queue; it starts as a lane frees up`,
      `In run ${RUN}'s Queue; it starts as a lane frees up`,
      "Running in L12 (PR #1271)",
    ]);
  });

  it("an item not in the run keeps Start live and is still to do", () => {
    const p = plan();
    const mixed: LoomwrightBacklogPlan = { ...p, items: [...p.items, { path: R("999999"), checked: false, run_check: null, status: "open", queued_in: null }] };
    showPlan(mixed, BOARD, start(), reads());
    const row = screen.getByTestId("loomwright-plan");
    expect(within(row).getByTestId("loomwright-plan-facts").textContent).toBe("1 to start · 5 in a running run · 2 done in this plan · 1 run");
    expect((within(row).getByTestId("loomwright-plan-start-button") as HTMLButtonElement).disabled).toBe(false);
    expect(within(row).queryByTestId("loomwright-plan-all-in-run")).toBeNull();
  });
});

describe("a Start whose items are all in the run already (kernel outcome `already:`)", () => {
  const ALREADY = `already: All 5 of its open items are already in the running run ${RUN}; nothing new was started.`;
  it("reads as its words on the row, the action card and the audit log", () => {
    expect(startShownOf({ status: "done", outcome: ALREADY })).toEqual({ kind: "already", text: ALREADY.slice("already: ".length) });
    expect(runOutcomeWords(ALREADY)).toBe(ALREADY.slice("already: ".length));
    expect(auditSentence("automate_run_join", { run_id: RUN, joined: false, already: true }, { taskId: null, sessionId: null, playbook: () => undefined, agent: (id) => id, time: (iso) => iso })).toBe(
      `Your /automate start added nothing: all its open items were already in the running run ${RUN}.`,
    );
  });
});
