// The question which model reads the pages of a browser task (D230, D319): its shape and its words. Pure.
import type { Approval, BrowserModelQuestion } from "../../api/contract";
import { printable } from "./printable";

/** The card approval `a` is, or `undefined`. Only the kernel files one, so a session's card is none. */
export function modelQuestionOf(a: Pick<Approval, "payload" | "requesting_session">): BrowserModelQuestion | undefined {
  const p = a.payload as Partial<BrowserModelQuestion> | null;
  return a.requesting_session === null && typeof p === "object" && p !== null && p.source === "browser-model" && typeof p.task === "string" && Array.isArray(p.models) && p.models.length > 0 ? (p as BrowserModelQuestion) : undefined;
}

export type OfferedModel = BrowserModelQuestion["models"][number];

/** "wright" is a file name; the owner reads "Wright". */
export const memberName = (agent: string): string => {
  const name = printable(agent);
  return name.charAt(0).toUpperCase() + name.slice(1);
};

export const modelQuestionTitle = (q: BrowserModelQuestion): string => (q.why === "each_time" ? "Which model should read the pages?" : `Use ${printable(q.models[0]?.name ?? "another model")} for this task?`);

const COSTS = "costs about twice as much as Sonnet";
const isOpus = (m: OfferedModel): boolean => /^opus\b/i.test(m.name);

/** The line under one model. */
export function modelNote(m: OfferedModel, agent: string): string {
  const from = m.as === "suggested" ? `Suggested by ${memberName(agent)}.` : m.as === "member" ? `Same as ${memberName(agent)}.` : "";
  const about = m.haiku ? "The easiest to fool: a page that hides instructions is likelier to trick it." : isOpus(m) ? `${COSTS.charAt(0).toUpperCase()}${COSTS.slice(1)}.` : "";
  return [from, about].filter((s) => s !== "").join(" ");
}

/** The sentence of the card for an agent that wants another model than the owner saved. */
export function otherSentence(q: BrowserModelQuestion): string {
  const [wish, saved] = q.models;
  if (wish === undefined || saved === undefined) return "";
  const about = wish.haiku ? ". It is the easiest to fool: a page that hides instructions is likelier to trick it" : isOpus(wish) ? `, which ${COSTS}` : "";
  return `You chose ${printable(saved.name)} for ${memberName(q.agent)}'s web pages. ${memberName(q.agent)} asks for ${printable(wish.name)}${about}. Your setting stays as it is.`;
}

/** What became of a settled card, in a word for the list and in a sentence. */
export function modelOutcome(a: Pick<Approval, "status" | "model_picked" | "withdrawn_question">): { readonly word: string; readonly text: string } {
  if (a.status === "approved") return { word: "started", text: `The task started with ${a.model_picked === undefined ? "the model you picked" : printable(a.model_picked)}. The report comes in the chat.` };
  if (a.withdrawn_question !== undefined) return { word: "closed", text: "Studio restarted before you answered, so nothing started. Ask again in the chat if you still want it." };
  return { word: "not started", text: "You chose not to start it. Nothing was opened." };
}
