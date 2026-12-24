import { describe, expect, it } from "vitest";
import type { AnsweredBy, Approval, LaneDelivery, LaneQuestion } from "../../api/contract";
import { asksOwner } from "../loomwright/LaneRuns";
import { deliverySentence } from "./delivery";

const card = (lane_delivery?: LaneDelivery): Approval =>
  ({ id: 356, status: "approved", payload: { source: "lane-question", lane: "L31" }, ...(lane_delivery === undefined ? {} : { lane_delivery }) }) as unknown as Approval;
const says = (state: LaneDelivery["state"], by?: AnsweredBy, over: Partial<LaneDelivery> = {}): string | undefined =>
  deliverySentence(card({ state, label: "Push and open PR", held_at: "2026-12-24T12:22:15Z", ...(by === undefined ? {} : { answered_by: by }), ...over }));
const owner: AnsweredBy = { role: "owner", agent: null, mode: null };
const manager: AnsweredBy = { role: "manager", agent: "lw-manager", mode: "auto" };

describe("D190: where a kept answer stands, in words", () => {
  it("names who answered, the answer, and that it waits for the lane", () => {
    const rest = ": Push and open PR. It reaches lane L31 when Loomwright can start the lane again, usually once the Mac is less busy.";
    expect(says("waiting", manager)).toBe(`Your Manager answered${rest}`);
    expect(says("waiting", owner)).toBe(`You answered${rest}`);
    expect(says("waiting", { ...owner, standing: 3 })).toBe(`Your standing answer (#3) answered${rest}`);
    expect(says("waiting")).toBe(`Answered outside Studio${rest}`);
    expect(deliverySentence(card())).toBeUndefined();
  });

  it("says what became of it, and which card asks again when it was lost", () => {
    expect(says("delivered", owner)).toBe("You answered: Push and open PR. Lane L31 has it.");
    expect(says("lost", manager, { returned_as: 361 })).toBe("Your Manager answered: Push and open PR. It never reached lane L31, which still asks: card #361 asks you again.");
    expect(says("gone", manager)).toContain("Lane L31 stopped asking before it arrived.");
    expect(says("run_closed", manager)).toContain("The run closed before it reached lane L31.");
  });

  it("escapes the answer: a lane wrote it", () => {
    expect(says("waiting", manager, { label: "a\u202Eb" })).not.toContain("\u202E");
  });

  it("a lane question with a kept answer asks the owner nothing", () => {
    const q: LaneQuestion = { lane: "L31", tool_use_id: "toolu_1", question: "Push?", header: "SUP-PUBLISH", options: ["Push and open PR"], asked_at: null };
    expect(asksOwner(q)).toBe(true);
    expect(asksOwner({ ...q, held_answer: { label: "Push and open PR", held_at: "2026-12-24T12:22:15Z" } })).toBe(false);
  });
});
