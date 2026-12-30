// The choices an answer already offers the owner, read from its text: no model call and no guess.
//
// What Loomwright guarantees (its plain-language rule, 19.3.0 `skills/plain-language/SKILL.md`, which `/product-owner`
// must follow): a report opens with a short summary whose last part is `Your decision:`, at the start of its own line and
// `none` when nothing waits on the owner; then a heading named `Details`. How the choices under it are written is NOT
// guaranteed: Studio asks for it with each typed message (`CHOICES_NOTE` in `kernel/src/loomwright/requirement-threads.ts`, and
// `CHOICES_LINES` in `kernel/src/brain/choices.ts` for Wright's own chat),
// and only the one clear shape is read: a single list right after that line, or after a heading of the same words, each
// item led by its words in bold. Anything else offers nothing.
//
// The answer is untrusted text. It only ever becomes words in the owner's own box, which the owner sees and sends.
import { BIDI_AND_SEPARATORS, CONTROLS } from "../../screens/approvals/printable";

export interface Choices {
  /** Each choice's own words, in the answer's order. */
  readonly all: readonly string[];
  /** The one the answer recommends; `undefined` when it recommends none, or more than one. */
  readonly recommended: string | undefined;
}

const MAX_CHOICES = 6;
const MAX_CHOICE_CHARS = 160;

/** The line the choices stand under: the label Loomwright guarantees, or a heading of just these words, with or without its question. */
const LABEL = /^(?:\*\*)?Your decision:(?:\*\*)?(?:\s+(.*))?$/;
const TITLE = /^#{1,6}\s+(?:\*\*)?Your [Dd]ecision(?::(?:\*\*)?\s+(.*)|:?(?:\*\*)?:?\s*#*\s*)$/;
const HEADING = /^#{1,6}\s/;
/** Whether `line` is where an answer says what the owner must decide. */
export const isDecisionLine = (line: string): boolean => LABEL.test(line) || TITLE.test(line);
const DETAILS = /^#{1,6}\s+Details\s*#*\s*$/;
const FENCE = /^\s*(?:```|~~~)/;
const ITEM = /^(?:[-*+]|\d{1,2}[.)])\s+(.*)$/;
const BOLD = /^\*\*([^*]+)\*\*(.*)$/;
const RECOMMENDED = /\s*\((?:my recommendation|my pick|recommended|recommendation|i recommend (?:this|it))\)/i;
/** A choice, or a question, that a card's own buttons answer. */
const CARD_CHOICE = /^(?:approve|allow|allow once|always|deny|decline)(?:\s+(?:it|this|that|the)?\s*(?:card|approval|request|step)?\s*#?\d*)?$/i;
const CARD_QUESTION = /\b(?:[Aa]pproval|[Cc]ard)\s+#?\d+|\bin (?:Studio's )?Approvals\b/;

/** A choice's words with the inline marks off. */
const plain = (text: string): string =>
  text
    .replace(/`([^`]*)`/g, "$1")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/[\s:.,;]+$/, "");

export function choicesOf(answer: string): Choices | undefined {
  const lines = answer.replace(/\r\n?/g, "\n").split("\n");
  const end = lines.findIndex((l) => DETAILS.test(l));
  const summary = end === -1 ? lines : lines.slice(0, end);
  const at = summary.findIndex(isDecisionLine);
  // A fence could hold a quoted report, and two decisions can't both be answered by one press.
  if (at === -1 || summary.some((l) => FENCE.test(l)) || summary.slice(at + 1).some(isDecisionLine)) return undefined;

  let i = at + 1;
  const line = summary[at] as string;
  const question = [(LABEL.exec(line) ?? TITLE.exec(line))?.[1] ?? ""];
  // Under a heading, its question is the next paragraph.
  if (HEADING.test(line)) while (i < summary.length && (summary[i] as string).trim() === "") i += 1;
  while (i < summary.length && (summary[i] as string).trim() !== "" && !ITEM.test(summary[i] as string)) question.push(summary[i++] as string);
  while (i < summary.length && (summary[i] as string).trim() === "") i += 1;
  // Another heading before the list: the list is that one's.
  if (CARD_QUESTION.test(question.join(" ")) || question.some((l) => HEADING.test(l))) return undefined;

  const items: string[] = [];
  for (; i < summary.length; i += 1) {
    const line = summary[i] as string;
    const item = ITEM.exec(line);
    if (item !== null) items.push((item[1] as string).trim());
    // An item's own next line or sub-item. A blank line between items is allowed; anything at the margin ends the list.
    else if (line.trim() !== "" && (!/^\s{2,}\S/.test(line) || items.length === 0)) break;
  }
  // A second list means the answer asks about more than this one.
  if (summary.slice(i).some((l) => ITEM.test(l))) return undefined;
  if (items.length < 2 || items.length > MAX_CHOICES) return undefined;

  const all: string[] = [];
  const recommended: string[] = [];
  for (const item of items) {
    const bold = BOLD.exec(item);
    if (bold === null) return undefined;
    const [, lead, tail] = bold as unknown as [string, string, string];
    const words = plain(lead.replace(RECOMMENDED, ""));
    if (words === "" || words.length > MAX_CHOICE_CHARS || words.search(CONTROLS) !== -1 || words.search(BIDI_AND_SEPARATORS) !== -1 || all.includes(words) || CARD_CHOICE.test(words)) return undefined;
    all.push(words);
    const mark = RECOMMENDED.exec(tail);
    if (RECOMMENDED.test(lead) || (mark !== null && /^[\s:.,;]*$/.test(tail.slice(0, mark.index)))) recommended.push(words);
  }
  return { all, recommended: recommended.length === 1 ? recommended[0] : undefined };
}

/** A choice as the owner's own message. */
export const replyText = (choice: string): string => (/[.!?…]$/.test(choice) ? choice : `${choice}.`);
