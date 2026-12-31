// D77 build 2: the renderer. A pure function of a card, the message's role and view, the owner's draft and the
// message's nonce: no store, no clock, no channel. It returns the literal text and buttons, and the action each button
// stands for, which the ledger keeps with the message so a press resolves to exactly what was on screen (§5).
//
// Rules (§4):
// - Text is literal. Nothing here builds markup; an adapter sends the text with no parse mode, or escaped (§4.1).
// - The decision id never appears: not in a button (it carries `g1:<nonce>:<n>`), not in the text, not in the link.
// - Fail closed (§4.6): no buttons unless the message shows everything the app would. A message longer than
//   `MESSAGE_LIMIT`, a text-only card (a form, an unknown kind) and brief mode (C8) get text and "Open in Studio" only.
// - Two taps for every answer (C3): the first tap picks, and only Send decides. A typed note or Other answer only fills
//   the draft; it never decides anything by itself.
import { waiverNeedsNote } from "../loomwright/answer-picks.js";
import type { Card, ChoiceCard, QuestionCard } from "./cards.js";
import type { RenderedButton, RenderedMessage } from "./types.js";
import { words } from "../host/words.js";

/** The longest message the gateway sends: the smaller of Telegram's 4,096 and Slack's 4,000 (§4.6). */
export const MESSAGE_LIMIT = 4_000;
/** A button label is cut to this many characters (the label is still in the message text in full). */
export const MAX_BUTTON_LABEL = 60;
/** The link back to the Mac. It names no decision id. */
export const OPEN_IN_STUDIO = "Open in Studio: loomwright-studio://approvals";

/** The owner's picks on one card in one channel, before Send. Question keys are the question's index. */
export interface Draft {
  /** Bumped on every change: a Send rendered for an older draft is refused, so a stale button never sends new picks. */
  readonly v: number;
  /** A choice card's pick (index into `choices`). */
  readonly choice?: number;
  readonly picks: Readonly<Record<string, readonly string[]>>;
  readonly other: Readonly<Record<string, string>>;
  readonly notes: Readonly<Record<string, string>>;
  readonly declined?: true;
}

export const EMPTY_DRAFT: Draft = Object.freeze({ v: 0, picks: {}, other: {}, notes: {} });

/** What a button does. Stored with the message; the index in the list is the `<n>` in its data. */
export type GatewayAction =
  | { readonly t: "choose"; readonly c: number }
  | { readonly t: "send"; readonly v: number }
  | { readonly t: "back" }
  | { readonly t: "pick"; readonly q: number; readonly o: number }
  | { readonly t: "toggle"; readonly q: number; readonly o: number }
  | { readonly t: "done"; readonly q: number }
  | { readonly t: "other"; readonly q: number }
  | { readonly t: "note"; readonly q: number }
  | { readonly t: "change"; readonly q: number }
  | { readonly t: "decline" };

export interface Rendered {
  readonly message: RenderedMessage;
  readonly actions: readonly GatewayAction[];
}

export interface RenderOptions {
  /** C8: brief sends the header and a link, never buttons. */
  readonly brief?: boolean;
}

/** The messages a card is sent as, in order: one for a choice or text card, one per question plus a summary for 2-4 questions (§4.3). */
export function rolesOf(card: Card): readonly string[] {
  if (card.shape === "line") return ["line"];
  if (card.shape !== "questions") return ["card"];
  return card.questions.length === 1 ? ["q:0"] : [...card.questions.map((_q, i) => `q:${i}`), "summary"];
}

/** The role a card's message opens in. */
export function initialView(role: string): string {
  if (role === "line") return "line";
  if (role.startsWith("note:") || role.startsWith("other:")) return "prompt";
  return "pick";
}

const clip = (text: string, max: number): string => (text.length > max ? `${text.slice(0, max - 1)}…` : text);

function header(card: Card, full: boolean): string[] {
  return [`[Studio] ${card.context.title}`, ...(full ? card.context.lines : card.context.lines.slice(0, 1))];
}

/** A question's answer in the draft, as words: the pick(s), the typed answer, or nothing yet. */
export function answerText(card: QuestionCard, draft: Draft, q: number): string | undefined {
  const typed = draft.other[String(q)];
  if (typed !== undefined) return `You typed: ${typed}`;
  const picks = draft.picks[String(q)];
  return picks === undefined || picks.length === 0 ? undefined : picks.join(", ");
}

/** D215: whether question `q`'s pick is a waiver with no note yet (the kernel refuses it, and Loomwright asks again). */
export function waiverNoteMissing(card: QuestionCard, draft: Draft, q: number): boolean {
  if (draft.other[String(q)] !== undefined) return false;
  return (draft.picks[String(q)] ?? []).some((label) => waiverNeedsNote(card.questions[q]?.header ?? null, label, draft.notes[String(q)]));
}

/** Whether every question has an answer (a pick, or a typed one), and a waiver its note. */
export function draftComplete(card: QuestionCard, draft: Draft): boolean {
  return card.questions.every((_q, i) => answerText(card, draft, i) !== undefined && !waiverNoteMissing(card, draft, i));
}

const WAIVER_NOTE_LINE = "This needs a note saying why, in words. Loomwright records it as the reason for the waiver, and asks again without one.";

function questionBlock(card: QuestionCard, q: number, draft: Draft): string[] {
  const question = card.questions[q];
  if (question === undefined) return [];
  const n = card.questions.length;
  const picked = new Set(draft.picks[String(q)] ?? []);
  const lines = [n > 1 ? `Question ${q + 1} of ${n} · ${question.header}` : question.header, question.question];
  question.options.forEach((o, i) => {
    const mark = question.multiSelect ? (picked.has(o.label) ? "☑ " : "☐ ") : "";
    lines.push(`${i + 1}. ${mark}${o.label}${o.description === "" ? "" : ` — ${o.description}`}`);
  });
  if (question.multiSelect) lines.push("Pick one or more, then Done.");
  return lines;
}

function buttonsFor(nonce: string, labels: readonly string[]): RenderedButton[][] {
  return labels.map((label, i) => [{ label: clip(label, MAX_BUTTON_LABEL), data: `g1:${nonce}:${i}` }]);
}

function choiceMessage(card: ChoiceCard, view: string, draft: Draft): { text: string[]; labels: string[]; actions: GatewayAction[] } {
  const text = [...header(card, true), "", ...card.body];
  const chosen = draft.choice === undefined ? undefined : card.choices[draft.choice];
  if (view === "confirm" && chosen !== undefined) {
    return { text: [...text, "", `You picked: ${chosen.label}. Send it?`], labels: ["Send", "Back"], actions: [{ t: "send", v: draft.v }, { t: "back" }] };
  }
  const lead = card.choices.length === 1 && card.choices[0]?.keep === true ? "One tap keeps scheduled work running." : "Pick an answer, then confirm it.";
  return { text: [...text, "", lead], labels: card.choices.map((c) => c.label), actions: card.choices.map((_c, i) => ({ t: "choose" as const, c: i })) };
}

function questionMessage(card: QuestionCard, q: number, view: string, draft: Draft): { text: string[]; labels: string[]; actions: GatewayAction[] } {
  const question = card.questions[q];
  if (question === undefined) return { text: header(card, true), labels: [], actions: [] };
  const single = card.questions.length === 1;
  const text = [...header(card, q === 0), "", ...questionBlock(card, q, draft), ...(q === 0 && card.extras.length > 0 ? ["", ...card.extras] : [])];
  const answer = answerText(card, draft, q);
  // A lane's scope hold takes no note (D79: `lane-view.ts` refuses one, and the app hides it): no "Add a note" there.
  const noteOffered = card.kind !== "scope_hold";
  const note = noteOffered ? draft.notes[String(q)] : undefined;
  const noteLine = note === undefined ? [] : [`Your note: ${note}`];
  if (single && view === "confirm" && (answer !== undefined || draft.declined === true)) {
    const what = draft.declined === true ? "You decline to answer: the run stops at this step." : `Your answer: ${answer as string}`;
    if (draft.declined !== true && waiverNoteMissing(card, draft, q)) {
      return { text: [...text, "", what, ...noteLine, WAIVER_NOTE_LINE], labels: ["Add a note", "Back"], actions: [{ t: "note", q }, { t: "back" }] };
    }
    const bare = draft.declined === true || !noteOffered;
    const labels = bare ? ["Send", "Back"] : ["Send", "Add a note", "Back"];
    const actions: GatewayAction[] = bare ? [{ t: "send", v: draft.v }, { t: "back" }] : [{ t: "send", v: draft.v }, { t: "note", q }, { t: "back" }];
    return { text: [...text, "", what, ...noteLine, "Send it?"], labels, actions };
  }
  if (!single && view === "picked" && answer !== undefined) {
    return { text: [...text, "", `Your answer: ${answer}`, ...noteLine, waiverNoteMissing(card, draft, q) ? WAIVER_NOTE_LINE : "Send everything from the summary message."], labels: noteOffered ? ["Add a note", "Change"] : ["Change"], actions: noteOffered ? [{ t: "note", q }, { t: "change", q }] : [{ t: "change", q }] };
  }
  const labels: string[] = [];
  const actions: GatewayAction[] = [];
  const picked = new Set(draft.picks[String(q)] ?? []);
  question.options.forEach((o, i) => {
    labels.push(question.multiSelect ? `${picked.has(o.label) ? "☑" : "☐"} ${o.label}` : o.label);
    actions.push(question.multiSelect ? { t: "toggle", q, o: i } : { t: "pick", q, o: i });
  });
  if (question.multiSelect && picked.size > 0) {
    labels.push("Done");
    actions.push({ t: "done", q });
  }
  if (card.otherOffered) {
    labels.push("Other…");
    actions.push({ t: "other", q });
  }
  if (single) {
    labels.push("Decline");
    actions.push({ t: "decline" });
  }
  return { text, labels, actions };
}

function summaryMessage(card: QuestionCard, view: string, draft: Draft): { text: string[]; labels: string[]; actions: GatewayAction[] } {
  const text = [...header(card, false), "", "Your answers:"];
  card.questions.forEach((q, i) => {
    const note = draft.notes[String(i)];
    text.push(`${q.header}: ${answerText(card, draft, i) ?? "(not answered yet)"}${note === undefined ? "" : ` · note: ${note}`}`);
  });
  if (view === "confirm" && draft.declined === true) {
    return { text: [...text, "", "You decline every question on this card: the run stops at this step. Send it?"], labels: ["Send", "Back"], actions: [{ t: "send", v: draft.v }, { t: "back" }] };
  }
  const complete = draftComplete(card, draft);
  text.push("", complete ? "Every question has an answer. Send them?" : card.questions.some((_q, i) => waiverNoteMissing(card, draft, i)) ? "Answer every question above and add the waiver's note, then Send here." : "Answer every question above, then Send here.");
  return complete
    ? { text, labels: ["Send", "Decline"], actions: [{ t: "send", v: draft.v }, { t: "decline" }] }
    : { text, labels: ["Decline"], actions: [{ t: "decline" }] };
}

function promptMessage(card: QuestionCard, role: string): string[] {
  const [what, index] = role.split(":");
  const q = card.questions[Number(index)];
  const name = q === undefined ? "this question" : `"${q.header}"`;
  return what === "other"
    ? [`[Studio] ${card.context.title}`, `Type your own answer to ${name} as a reply to this message, up to 2,000 characters. It is used in place of a pick, and nothing is sent until you press Send.`]
    : [`[Studio] ${card.context.title}`, `Type your note for ${name} as a reply to this message, up to 2,000 characters. Nothing is sent until you press Send.`];
}

/** A message with no buttons: the text, then the link back. */
function textOnly(lines: readonly string[]): Rendered {
  return { message: { text: [...lines, "", OPEN_IN_STUDIO].join("\n"), buttons: [] }, actions: [] };
}

/**
 * Message `role` of `card` in `view` with `draft`, its buttons carrying `nonce`. Pure. Text-only (no buttons) when
 * the card is text-only, the channel is brief (C8), or the full text would not fit in `MESSAGE_LIMIT` (§4.6).
 */
export function renderMessage(card: Card, role: string, view: string, draft: Draft, nonce: string, options: RenderOptions = {}): Rendered {
  if (card.shape === "line") return { message: { text: `[Studio] ${card.line}`, buttons: [] }, actions: [] };
  if (options.brief === true) return textOnly([...header(card, false), "", "This channel is set to brief: open the card in Studio to see it and answer."]);
  if (card.shape === "text") {
    const why = card.reason === "form" ? "This card needs a form (the tools you grant), which only Studio shows." : card.reason === "email" ? "Read the whole email and answer in Studio." : card.reason === "setup" || card.reason === "pick" ? `Answer it in Studio on your ${words().computer}.` : "Studio can't show this kind of card here yet.";
    const lines = [...header(card, true), "", ...card.body, "", why];
    const text = lines.join("\n");
    return text.length + OPEN_IN_STUDIO.length + 2 > MESSAGE_LIMIT ? textOnly([...header(card, false), "", why]) : textOnly(lines);
  }
  if (card.shape === "questions" && view === "prompt") return { message: { text: promptMessage(card, role).join("\n"), buttons: [], forceReply: true }, actions: [] };
  let built: { text: string[]; labels: string[]; actions: GatewayAction[] };
  if (card.shape === "choices") built = choiceMessage(card, view, draft);
  else if (role === "summary") built = summaryMessage(card, view, draft);
  else built = questionMessage(card, Number(role.slice(2)), view, draft);
  const text = [...built.text, "", OPEN_IN_STUDIO].join("\n");
  if (text.length > MESSAGE_LIMIT) {
    return textOnly([...header(card, false), "", `This card is too long to show here in full (${text.length} characters). Open it in Studio to see all of it and answer.`]);
  }
  return { message: { text, buttons: buttonsFor(nonce, built.labels) }, actions: built.actions };
}

/** A closed message: the card's title and what became of it, no buttons. Pure. */
export function renderClosed(title: string, outcome: string): RenderedMessage {
  return { text: `[Studio] ${title}\n\n${outcome}`, buttons: [] };
}
