// What Wright says aloud of an answer (D216): plain sentences, one at a time, as soon as each is whole. Code, tables, addresses
// and the rest of a long list stay in Chat, and one sentence says so. No React, and nothing here plays sound.
//
// The same text gives the same sentences however far it has been written, so a caller speaks only what is new.

/** Wright's whole answer when the words weren't for it: `NOT_FOR_WRIGHT` in `kernel/src/brain/spoken.ts` (a test compares them). */
export const NOT_FOR_WRIGHT = "[not for me]";
/** The question that ends every change Studio reads back: `ASKS_YES` in `kernel/src/sessions/talk-hold.ts` (a test compares them). */
export const ASKS_YES = "Shall I go ahead?";
/** How the product owner asks whether it may write the requirement: `IS_THAT_ALL` in `kernel/src/loomwright/requirement-talk.ts` (a test compares them). */
export const IS_THAT_ALL = "Is that everything?";
export const IN_CHAT = "The details are in Chat.";
/** More of a list than this is read, not listened to. */
const LIST_ITEMS = 3;

const FENCE = /^\s*(?:```|~~~)/;
const TABLE = /^\s*\|/;
const ITEM = /^\s*(?:[-*+]|\d+[.)])\s+/;
/** The end of a sentence inside a line: its mark, what closes after it, and a space. Not after "e.g." and the like. */
const SENTENCE = /(?<!\b(?:e\.g|i\.e|vs|dr|mr|ms|mrs|no|etc|approx))[.!?…]+["'”’)\]*_`]*(?=\s)/giu;
/** Inline code that reads as a word or a name. */
const WORDLIKE = /^[\p{L}\p{N}][\p{L}\p{N} '-]{0,39}$/u;
/** A file or a folder: said by its own name, so the sentence around it stays whole. */
const PATH = /^[\w@~.-]*(?:\/[\w@.-]+)*\/?$/;
const nameOf = (path: string): string => path.split("/").findLast((part) => part !== "") ?? "";

/** A piece without its marks, and whether something was left out of it. */
function plain(text: string): { readonly said: string; readonly left: boolean } {
  let left = false;
  const drop = (): string => ((left = true), " ");
  const said = text
    .replaceAll(NOT_FOR_WRIGHT, " ")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, drop)
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/`+([^`]+)`+/g, (_, code: string) => (WORDLIKE.test(code.trim()) ? code : PATH.test(code) && code.length <= 120 && nameOf(code).length <= 40 ? nameOf(code) : drop()))
    .replace(/<?\b(?:https?:\/\/|www\.)[^\s>)]+>?/gi, drop)
    .replace(/<\/?[a-z][^>]*>/gi, " ")
    .replace(/^\s*(?:#{1,6}|>)+\s*/, "")
    .replace(/[*_~`|[\]]+/g, (marks, at: number, all: string) => (/[\p{L}\p{N}]/u.test(all[at - 1] ?? "") && /[\p{L}\p{N}]/u.test(all[at + marks.length] ?? "") ? " " : ""))
    .replace(/\s+/g, " ")
    .replace(/\s+([.,!?;:])/g, "$1")
    .trim();
  return /[\p{L}\p{N}]/u.test(said) ? { said, left } : { said: "", left };
}

/** The whole sentences of `text` so far. `done`: nothing more is coming, so its last words are a sentence too. */
export function sentencesOf(text: string, done: boolean): string[] {
  // Its mark is never spoken, also while it arrives.
  if (NOT_FOR_WRIGHT.startsWith(text.trim())) return [];
  const out: string[] = [];
  let left = false;
  let code = false;
  let items = 0;
  const say = (piece: string): void => {
    const p = plain(piece);
    left ||= p.left;
    if (p.said !== "") out.push(p.said);
  };
  const lines = text.split("\n");
  lines.forEach((line, at) => {
    const open = at === lines.length - 1 && !done;
    if (FENCE.test(line)) {
      code = !code;
      left = true;
      return;
    }
    if (code || TABLE.test(line)) return void (left ||= !open);
    // A line still being written may turn out to be a list or the start of code.
    if (open && /^\s*(?:[-*+`~|]|\d+[.)]?)*\s*$/.test(line)) return;
    if (ITEM.test(line)) items += 1;
    else if (line.trim() !== "") items = 0;
    if (items > LIST_ITEMS) return void (left = true);
    const rest = line.replace(ITEM, "");
    let from = 0;
    for (const end of rest.matchAll(SENTENCE)) {
      say(rest.slice(from, end.index + end[0].length));
      from = end.index + end[0].length;
    }
    if (!open) say(rest.slice(from));
  });
  if (done && left) out.push(IN_CHAT);
  return out;
}
