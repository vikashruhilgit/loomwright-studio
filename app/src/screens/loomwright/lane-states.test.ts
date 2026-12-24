// The finished lanes of a run's card, on the real mix of run automate-2026-12-17-202218 (seen live 2026-12-24): 21 lanes
// `removed`, 7 `abandoned` (six put off, their items tried again), 1 `done` and 2 `running`, as Loomwright's `lane-status` wrote them.
import { describe, expect, it } from "vitest";
import type { LanePutOff, LaneView } from "../../api/contract";
import { laneSettled, laneStanding, laneWords, standingLanes } from "./lane-states";
import { itemPlaceWords } from "./planRun";
import { splitLanes } from "./runs-model";
import type { CardLane } from "./runs-model";

const RUN = "automate-2026-12-17-202218";
const lane = (n: number, state: string, over: Partial<LaneView> = {}): LaneView => ({ lane: `L${n}`, item: `.supervisor/requirements/item-${n}.md`, state, reason: null, pr: null, questions: 0, counted_tokens: 0, partial: false, ...over });
const card = (n: number, state: string, over: Partial<CardLane> = {}): CardLane => ({ lane: `L${n}`, item: null, state, reason: null, pr: null, questions: 0, ...over });

/** Each put-off lane and the lane that has its item now, as D184 reads them; L27 is left without one, so it counts as abandoned. */
const RETRIED: Readonly<Record<number, string>> = { 16: "L17", 18: "L26", 19: "L26", 20: "L26", 21: "L26", 25: "L31" };
const putOff = (retried_as: string): LanePutOff => ({ item: "retried", retried_as, reason: "It changes the same file as another lane." });
const LANES: readonly LaneView[] = Array.from({ length: 31 }, (_, i) => {
  const n = i + 1;
  if (RETRIED[n] !== undefined) return lane(n, "abandoned", { put_off: putOff(RETRIED[n]) });
  return lane(n, n === 27 ? "abandoned" : n === 29 ? "done" : n >= 30 ? "running" : "removed");
});

describe("a card's lanes on the run's real mix of states", () => {
  it("is the mix that was seen", () => {
    const count = (s: string): number => LANES.filter((l) => l.state === s).length;
    expect([count("removed"), count("abandoned"), count("done"), count("running")]).toEqual([21, 7, 1, 2]);
  });

  it("lists only the two running lanes, and counts the finished ones in the Lanes tab's words", () => {
    const { active, rest } = splitLanes(standingLanes(LANES), true);
    expect(active.map((r) => [r.lane.lane, r.tries.map((t) => t.lane)])).toEqual([["L30", []], ["L31", ["L25"]]]);
    expect(rest).toBe("21 done, 1 abandoned, 1 closing out");
  });

  it("counts the same from the paused-runs read, where the kernel already calls a removed lane done", () => {
    expect(splitLanes([card(1, "done"), card(2, "done"), card(3, "running")], true)).toMatchObject({ active: [{ lane: { lane: "L3" } }], rest: "2 done" });
  });
});

describe("the order of a card's rows", () => {
  const order = (lanes: readonly CardLane[], alone = true): string[] => splitLanes(lanes, alone).active.map((r) => r.lane.state);

  it("the owner's first, then the running lanes, then the rest; a state Studio doesn't know stays listed, below them", () => {
    const states = ["a_new_state", "escalated", "held_for_load", "running", "stalled", "awaiting_merge", "awaiting_input"];
    expect(order(states.map((s, i) => card(i + 1, s)))).toEqual(["awaiting_input", "awaiting_merge", "stalled", "running", "a_new_state", "escalated", "held_for_load"]);
  });

  it("in a wave run a lane that waits for the wave's merge asks nothing of the owner, so it follows the running ones", () => {
    expect(order([card(1, "awaiting_merge"), card(2, "running")], false)).toEqual(["running", "awaiting_merge"]);
  });

  it("a lane put off with none after it stays listed, below the running ones", () => {
    const waiting = card(1, "abandoned", { put_off: { item: "waiting", retried_as: null, reason: "No PR." } });
    expect(order([waiting, card(2, "running")])).toEqual(["running", "abandoned"]);
  });
});

describe("lane states in words", () => {
  it("reads Loomwright's lane-status word as the Lanes tab does, and leaves the others", () => {
    expect(["removed", "done", "merged", "running", "a_new_state"].map(laneStanding)).toEqual(["done", "closing", "closing", "running", "a_new_state"]);
    expect(["closing", "done", "awaiting_merge"].map(laneWords)).toEqual(["closing out", "done", "awaiting merge"]);
    expect(["done", "closing", "abandoned", "merged", "running", "gone", "no_pr_stop", "a_new_state"].filter(laneSettled)).toEqual(["done", "closing", "abandoned", "merged"]);
  });

  it("a plan item's place never says its lane was removed", () => {
    expect(itemPlaceWords(LANES[0]!.item as string, RUN, [{ parent_run_id: RUN, lanes: LANES, fill: null }])).toBe(`L1 in run ${RUN}: done`);
  });
});
