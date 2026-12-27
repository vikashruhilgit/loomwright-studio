// D190: what an answered lane question's kept answer says, wherever the question shows: who answered, what, and that it
// waits for its lane. Loomwright keeps an answer it can't hand over (the Mac is too busy to start the lane again) and
// delivers it later; meanwhile nobody is asked anything. The kernel records where it stands (`Approval.lane_delivery`,
// `LaneQuestion.held_answer`); these are only its words. Labels and names are untrusted and go through `printable`.
import type { AnsweredBy, Approval, LaneDelivery } from "../../api/contract";
import { printable } from "./printable";
import { WORDS } from "../../platform/words";

/** "You answered", "Your Manager answered", …: who chose the kept answer, as the subject of a sentence. */
export function whoAnswered(by: AnsweredBy | undefined): string {
  switch (by?.role) {
    case "owner":
      return by.standing === undefined ? "You answered" : `Your standing answer (#${by.standing}) answered`;
    case "manager":
      return "Your Manager answered";
    case "agent":
      return `${by.agent === null ? "A crew member" : printable(by.agent)} answered`;
    case "loomwright_policy":
      return "Loomwright's policy answered";
    default:
      return "Answered outside Studio";
  }
}

/** A kept answer still on its way: who answered, what, and when the lane gets it. */
export function waitingSentence(lane: string, answer: Pick<LaneDelivery, "label" | "answered_by">): string {
  return `${whoAnswered(answer.answered_by)}: ${printable(answer.label)}. It reaches lane ${printable(lane)} when Loomwright can start the lane again, usually once the ${WORDS.computer} is less busy.`;
}

/** Where the kept answer of a lane question's card stands, or `undefined` for a card without one. */
export function deliverySentence(a: Approval): string | undefined {
  const d = a.lane_delivery;
  if (d === undefined) return undefined;
  const p = a.payload;
  const named = typeof p === "object" && p !== null ? (p as { lane?: unknown }).lane : undefined;
  const lane = typeof named === "string" ? named : "";
  const answered = `${whoAnswered(d.answered_by)}: ${printable(d.label)}.`;
  switch (d.state) {
    case "waiting":
      return waitingSentence(lane, d);
    case "delivered":
      return `${answered} Lane ${printable(lane)} has it.`;
    case "lost":
      return `${answered} It never reached lane ${printable(lane)}, which still asks${d.returned_as === undefined ? "" : `: card #${d.returned_as} asks you again`}.`;
    case "gone":
      return `${answered} Lane ${printable(lane)} stopped asking before it arrived.`;
    default:
      return `${answered} The run closed before it reached lane ${printable(lane)}.`;
  }
}
