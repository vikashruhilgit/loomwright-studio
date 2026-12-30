// The words that are Studio's own in a talk (D216, D221): "stop", "mute", "hold on" and "end the talk". They are acted on, never sent
// on. The words that hold and end a talk are the owner's own choice (D277). The window (`talk.ts`) and the main process, while a card is read out (`electron/voice-approval.ts`), read them alike.
import type { TalkPhrase, TalkPhrases } from "../api/contract";

// ---- "stop" --------------------------------------------------------------------------------------

/** What can stand around "stop" without making it anything else. */
const AROUND = new Set("stop stopp please okay ok wright right now it that this talking speaking there no wait enough hey just can you could dont do not thanks thank".split(" "));
export const wordsOf = (text: string): string[] => text.toLowerCase().replace(/['’]/g, "").match(/[\p{L}\p{N}]+/gu) ?? [];

/** Whether `text` is "stop" and nothing more: "Stop.", "okay, stop stop", "please stop talking". Not "stop lane 34", nor "don't stop". */
export function isStop(text: string): boolean {
  const words = wordsOf(text);
  return words.includes("stop") && words.every((w) => AROUND.has(w)) && !/\b(dont|not|do) stop\b/.test(words.join(" "));
}

/** What was said after the last "stop", or all of it when there was none. Empty when only "stop" was said. */
export function afterStop(text: string): string {
  const parts = text.match(/[^.!?,;:…]+[.!?,;:…]*/gu) ?? [];
  const last = parts.findLastIndex(isStop);
  if (last < 0) return isStop(text) ? "" : text.trim();
  const rest = parts.slice(last + 1).join("").trim();
  return wordsOf(rest).every((w) => AROUND.has(w)) ? "" : rest;
}

// ---- "hold on" and "end the talk" ------------------------------------------------------------------

/** What can stand before or after a phrase. */
const BESIDE: ReadonlySet<string> = new Set(["ok", "okay", "please", "wait", "wright"]);
/** Nobody says a phrase in more words than this. */
const MOST_WORDS = 30;

/** Whether `text` is one of these phrases and nothing more, also said twice. */
function isOnly(phrases: ReadonlySet<string>, text: string): boolean {
  const parts = text.split(/[.!?,;:…]+/u).map((part) => {
    const words = wordsOf(part);
    while (BESIDE.has(words[0] ?? "")) words.shift();
    while (BESIDE.has(words.at(-1) ?? "")) words.pop();
    return words.join(" ");
  }).filter((part) => part !== "");
  return parts.length > 0 && parts.every((part) => phrases.has(part));
}

/** The words of a phrase, without accents: the Mac writes "café" for "cafe". Trying, keeping and matching all use this. */
export const plainWords = (text: string): string[] => wordsOf(text.normalize("NFKD").replace(/\p{M}/gu, ""));

/** Whether `text` is one of the owner's `phrases` (D277) and nothing more, also said twice. A comma the Mac puts inside one doesn't matter. */
function isOneOf(phrases: readonly TalkPhrase[], text: string): boolean {
  const ways = phrases.flatMap((p) => [p.text, ...p.heard]).map((way) => way.split(" "));
  const words = plainWords(text);
  /** `said`: whether the words up to `at` have a phrase in them. */
  const rest = (at: number, said: boolean): boolean =>
    at === words.length ? said : ways.some((way) => way.every((w, k) => words[at + k] === w) && rest(at + way.length, true)) || (BESIDE.has(words[at] ?? "") && rest(at + 1, said));
  return words.length <= MOST_WORDS && rest(0, false);
}
export const isHold = (text: string, phrases: TalkPhrases): boolean => isOneOf(phrases.hold, text);
export const isEnd = (text: string, phrases: TalkPhrases): boolean => isOneOf(phrases.end, text);
/** Turns the microphone off (D310). Studio's own word, never one of the owner's. A saved phrase that is the same goes first. */
export const MUTE = "mute";
const MUTES: ReadonlySet<string> = new Set([MUTE]);
export const isMute = (text: string): boolean => isOnly(MUTES, text) && !text.includes("?");

// ---- a plain no or yes (D262) ----------------------------------------------------------------------

const NO_PHRASES: ReadonlySet<string> = new Set(["no", "nope", "no thanks", "no thank you", "not now", "no not now", "dont send it", "do not send it", "no dont", "no dont send it", "no do not send it", "leave it", "no leave it"]);
const YES_PHRASES: ReadonlySet<string> = new Set(["yes", "yep", "yeah", "yup"]);
export const isNo = (text: string): boolean => isOnly(NO_PHRASES, text) && !text.includes("?");
/** Only the word. "Don't send it" also says what not to do. */
export const isBare = (text: string): boolean => isOnly(new Set(["no", "nope", ...YES_PHRASES]), text);
export const isYes = (text: string): boolean => isOnly(YES_PHRASES, text) && !text.includes("?");

// ---- cards (D243) --------------------------------------------------------------------------------

const ALL_CARDS: ReadonlySet<string> = new Set(["go through my cards", "go through the cards", "read my cards", "read me my cards", "lets go through my cards"]);
const CARD_AGAIN: ReadonlySet<string> = new Set(["read the card again", "read the card", "read it again", "read that card again", "read me the card", "read me the card again"]);
/** Whether the owner asks to hear their cards, or the last one again. They count only while approving by voice is on. */
export const isAllCards = (text: string): boolean => isOnly(ALL_CARDS, text);
export const isCardAgain = (text: string): boolean => isOnly(CARD_AGAIN, text);
