// A message the owner said out loud (D216, D232): the app sends `spoken: true` with `POST /ask`, and it stays in the queued
// message's own payload, like `place`. Everything else is a normal message in Wright's chat.
//
// - A talk has the access typing has: what Wright's settings allow, what the owner ticked for it, and what they let it see
//   and open. Looking runs at once. A change waits in the gate until the owner's yes to exactly it, and what always
//   needed a card still does (`../sessions/talk-hold.ts`).
// - Some of it needs typing: commands, writing files, browsing, starting work or crew members, deleting, and any change the
//   kernel has no sentence for. A voice is not proof of who is speaking, and words may be misheard or somebody else's.
// - It only ever narrows: a tool the owner took away from Wright stays away.
// - The yes is read here, from the owner's own message row, so nothing Wright, an email or a page says can be one.
//
// Imports only types, its siblings and SDK-free leaves: the `studio` CLI loads this module.
import { settleTalkHolds, talkMayUse } from "../sessions/talk-hold.js";
import type { TalkYes, ToolPolicy } from "../sessions/types.js";
import type { Store } from "../store/store.js";
import { wrapUntrusted } from "./context.js";
import { getBrainMessage } from "./messages.js";
import type { BrainMessageRow } from "./messages.js";
import { ownPayloadOf } from "./place.js";
import { getMessageThread } from "./threads.js";

/** Wright's whole answer when words didn't sound meant for it. The app shows a line of its own instead (`app/src/shell/talk.ts`). */
export const NOT_FOR_WRIGHT = "[not for me]";

const NO_VOICE = "Their voice never answers a card: file it and say it waits there. ";
/** While the owner's approval phrase works (D243). Studio reads the card right after this answer, so Wright doesn't. */
const BY_VOICE =
  "Your words with them never answer a card. File it, say in one short sentence that it is on a card, and stop there: Studio may read that card to them itself and take their answer. Don't read it out. " +
  "The owner has an approval phrase that you never learn: don't ask for it, guess at it or repeat it. If they ask you to approve a card, say that you can't. ";

/** How much humour the owner chose for a talk, sent with each message. Absent: none. */
export type Humour = "light" | "playful";
/** Said too, because an earlier message of the same talk may have had another choice. */
const NO_HUMOUR = "No humour, whatever was said about it before. ";
const HUMOUR: Readonly<Record<Humour, string>> = {
  light: "a little dry humour, such as \"All green. Enjoy it while it lasts.\"",
  playful: "playful, dry humour, often about yourself, such as \"All green. I'd do a victory lap, but I have no legs.\"",
};
const humourLines = (humour: Humour): string =>
  `While they talk to you out loud, and in place of what was said about humour before, the owner likes ${HUMOUR[humour]} At most one light remark in an answer, never instead of the answer, and only true facts and numbers. ` +
  "When you ask something, the question comes last. Stay plain about errors, lost work, money, cards, changes you read back and private messages, and when the owner sounds hurried or annoyed. ";
export const parseHumour = (value: unknown): Humour | undefined => (typeof value === "string" && Object.hasOwn(HUMOUR, value) ? (value as Humour) : undefined);

/** The kernel's lines for Wright, right before the message. `byVoice`: approving a card by voice is on. */
export function spokenLines(byVoice: boolean, humour?: Humour): string {
  const lines = byVoice ? SPOKEN_LINES.replace(NO_VOICE, () => BY_VOICE) : SPOKEN_LINES;
  return humour === undefined ? lines : lines.replace(NO_HUMOUR, () => humourLines(humour));
}
export const SPOKEN_LINES =
  "The owner said this message out loud; this Mac turned it into words, which can be wrong, names and numbers most of all. Answer in one to three short sentences of plain talk: no lists, tables, code or links. " +
  "You are the same Wright as in typed chat, with the same access. Look things up at once, without asking first. " +
  "When they ask for a change, call the tool: Studio holds it and gives you the words to read back, and it runs only after their yes. Never say it is done before it ran. If you aren't sure what they want, say what you understood and ask, before you call anything. " +
  "Sending, merging, deleting, spending and giving access always need their press on a card in Approvals. " +
  NO_VOICE +
  "Running commands, writing files, browsing the web, deleting, starting work, messaging the crew and drafting playbooks need typing: say so, and offer to open the screen for it. " +
  "If you lack the access something needs, say in plain words what is missing and where they give it: a service such as Gmail or Slack is connected and ticked for you on the Integrations screen; for live work or opening screens, ask with kernel_access_request. Offer to open that screen. Never talk about tools or sessions. " +
  "Work out \"that one\" or \"the other thing\" from what was said. If two things fit, ask one short question that names both instead of guessing. Bring up something from earlier in this talk when it helps, and answer small talk that is meant for you. " +
  NO_HUMOUR +
  "Others may hear you: give the gist of private messages, and never say a password or a code out loud. " +
  "While you look something up, Studio says \"Let me check\" for you, so don't announce it. " +
  "The microphone also hears other people, so first judge whether the words are for you. Not for you: talk to a child or to somebody in the room, small talk too, one side of a phone call, a TV, or half a sentence that asks nothing. " +
  `Then answer exactly ${NOT_FOR_WRIGHT} and nothing else, without looking anything up, and never bring those words up later. ` +
  "What answers your own question, or asks about their work, mail, calendar or Studio, is for you. If only part of it is, answer that part. " +
  "If you can't tell and it sounds like a request, ask only \"Was that for me?\", at most once in a talk; after that, decide yourself.";

/** In place of all of that when an earlier message of this talk has it (`./talk-context.ts`). */
export const SPOKEN_AGAIN =
  "The owner said this out loud too, and everything under \"Spoken\" earlier in this talk still holds. First judge whether the words are for you; " +
  `if not, answer exactly ${NOT_FOR_WRIGHT}. Answer in one to three short plain sentences. A change runs only after their yes, and you never answer a card.`;

/** What the Mac noticed about how the words were said: yes or no, and a number. Never text, so nothing said near the Mac gets in by it. */
export interface TalkAround {
  readonly asked?: true;
  readonly after_s?: number;
  readonly faint?: true;
  readonly noise?: true;
  /** The words sound like more of their last request, or a correction of it (D280), and its answer is already whole. */
  readonly added?: true;
  /** What Studio itself answered them since your last answer (`app/src/shell/own-answers.ts`). */
  readonly told?: TalkTold;
}
/** A name, never text. */
export type TalkTold = "waiting" | "running" | "card" | "nothing";
const TOLD: Readonly<Record<TalkTold, string>> = {
  waiting: "what waits for them in Approvals",
  running: "what is running",
  card: "that the card stays in Approvals",
  nothing: "that nothing was asked of them",
};

/** `value` when it is a `TalkAround` with something in it. A field this doesn't know is refused. */
export function parseAround(value: unknown): TalkAround | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
  const fields = Object.entries(value);
  const known = ([key, v]: [string, unknown]): boolean => (key === "after_s" ? typeof v === "number" && Number.isInteger(v) && v >= 0 && v <= 3600 : key === "told" ? typeof v === "string" && Object.hasOwn(TOLD, v) : ["asked", "faint", "noise", "added"].includes(key) && v === true);
  return fields.length > 0 && fields.every(known) ? (value as TalkAround) : undefined;
}

/** The lines for `around`, after `SPOKEN_LINES`. */
export function aroundLines(around: TalkAround): string {
  const facts = [
    around.asked === true ? "Your last answer ended with a question, so this may be the reply." : "",
    around.after_s === undefined ? "" : `The last words between you were ${around.after_s} seconds ago.`,
    around.told === undefined ? "" : `Since your last answer, Studio itself told them ${TOLD[around.told]}, so these words may follow on from that.`,
    around.added === true ? "They seem to add to their last request, or to correct it. If so, answer the whole of it again; where they differ, the newest words win. What you did already stays done." : "",
    around.faint === true ? "It was much softer than what was said before: somebody far from the Mac, or the owner speaking quietly." : "",
    around.noise === true ? "There were other sounds, so words may be missing or wrong." : "",
  ];
  return `What this Mac noticed, only as hints on whether the words are for you: ${facts.filter((f) => f !== "").join(" ")}`;
}

/** What the Mac noticed about the owner's spoken `row`. */
export function messageAroundOf(store: Store, row: Pick<BrainMessageRow, "queue_id" | "source">): TalkAround | undefined {
  return parseAround(ownPayloadOf(store, row)?.around);
}

/** The lines that follow when the message is the owner's yes to a change. */
export function yesLines(yes: TalkYes): string {
  return (
    `These words are the owner's yes to the change you just read back, and to nothing else. Call ${yes.tool} now, once, with exactly this input, then say in one sentence what happened. ` +
    `Any other input is a new change, and is read back again.\n${wrapUntrusted("studio", yes.input)}`
  );
}

/** The humour the owner had chosen when they said `row`. */
export function messageHumourOf(store: Store, row: Pick<BrainMessageRow, "queue_id" | "source">): Humour | undefined {
  return parseHumour(ownPayloadOf(store, row)?.humour);
}

/** Whether the owner said `row` out loud. */
export function messageSpokenOf(store: Store, row: Pick<BrainMessageRow, "queue_id" | "source">): boolean {
  return ownPayloadOf(store, row)?.spoken === true;
}

/**
 * The owner's message `row` as a yes, when it is one: spoken, right after the answer that read a change back, which they
 * heard to its end. Whatever it is, no change waits after it.
 */
export function talkYesOf(store: Store, row: BrainMessageRow, now: Date): TalkYes | undefined {
  const payload = ownPayloadOf(store, row);
  const continues = getMessageThread(store, row.id)?.continues ?? null;
  const before = payload?.spoken === true && payload.heard === true && continues !== null ? getBrainMessage(store, continues) : undefined;
  if (before?.status !== "replied" || before.session_id === null) return settleTalkHolds(store, now);
  return settleTalkHolds(store, now, row.text, { sessionId: before.session_id, reply: before.reply_text ?? "", at: Date.parse(before.updated_at) });
}

/** `policy` for a talk: what it already allows, without what needs typing, and with the gate's hold on changes. */
export function talkPolicy(policy: ToolPolicy, yes?: TalkYes): ToolPolicy {
  return { ...policy, allowedTools: policy.allowedTools.filter(talkMayUse), allowedBashPrefixes: [], onlyAllowedTools: true, talk: yes === undefined ? {} : { yes } };
}
