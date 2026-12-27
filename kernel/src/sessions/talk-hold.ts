// What Wright may use in a talk, and the hold on every change until the owner says yes (D232, amending D216).
//
// A talk has the tools Wright has when typing, in three kinds; the gate (`manager.ts`) asks `talkVerdict` about each call
// the policy, the rail and every narrower rule already allowed:
//
// - it only reads: it runs. The kernel's own closed lists say what reads (`isDryRunReadOnly`, `LOOK_TOOLS`).
// - it only files a card for the owner: it goes on to that card, as when typing. The click is the yes.
// - it changes something: it is held. The kernel writes the sentence that says what it would do (`DESCRIBE`), Wright says
//   it, and the call runs once if the owner's next words are a plain yes. A change with no sentence here, or one that
//   can't be read out whole, needs typing. Everything unknown is refused.
//
// The hold is in memory only, one for each session, and every later message of the owner's clears them all. So a kernel that
// stops between the read-back and the yes forgets the change: it can't run later, and it can't run twice.
import { canonicalJson } from "../approvals/store.js";
import type { Store } from "../store/store.js";
import { isDryRunReadOnly } from "./dry-run.js";
import { ALWAYS_HELD_TOOLS, EMAIL_DRAFT_TOOL, EMAIL_SEND_TOOL } from "./policy.js";
import type { ToolCallClass } from "./policy.js";
import type { TalkPolicy, TalkYes } from "./types.js";

const K = "mcp__kernel__kernel_";

/** Reads (and opening a screen, D219) that `isDryRunReadOnly` doesn't name. */
const LOOK_TOOLS: readonly string[] = Object.freeze([`${K}loomwright_state`, `${K}budget_usage`, `${K}live_work`, `${K}open_screen`]);

/** Whether `tool` only looks. */
export function talkReads(tool: string): boolean {
  return tool !== "Bash" && (LOOK_TOOLS.includes(tool) || isDryRunReadOnly(tool, {}));
}

/** The connectors' writes: the rail holds every one as a card. */
const CONNECTOR_WRITE = `${K}mcp_w_`;
const ASKS_FOR_CARD = `${K}approval_request`;

/** Whether all `tool` does is file a card the owner answers with a click. A question that keeps the session waiting is left out. */
function filesCard(tool: string): boolean {
  return tool === ASKS_FOR_CARD || tool === EMAIL_SEND_TOOL || tool.startsWith(CONNECTOR_WRITE) || (tool !== "AskUserQuestion" && ALWAYS_HELD_TOOLS.includes(tool));
}

// ---- the kernel's words for a change --------------------------------------------------------------

type Input = Readonly<Record<string, unknown>>;
/** What the change would do, in words that follow "This is what I understood:". Undefined: it can't be read out whole. */
type Describe = (input: Input, store: Store) => string | undefined;

/** Marks the voice leaves out or changes (`app/src/shell/spoken.ts`), addresses of pages, and characters nobody can hear. */
const UNSAYABLE = /[`|<>[\]{}*~_#\\“”"]|https?:|www\.|\p{C}/iu;
const oneLine = (text: string): string => text.replace(/\s+/g, " ").trim();

/** `value` as it can be read out, whole; undefined when it can't. */
function whole(value: unknown, max: number): string | undefined {
  if (typeof value !== "string") return undefined;
  const text = oneLine(value);
  return text === "" || text.length > max || UNSAYABLE.test(text) ? undefined : text;
}

/** A name from Studio's own records, to say which one is meant: what can't be said of it is left out. */
const named = (text: string): string => oneLine(text.replace(new RegExp(UNSAYABLE, "giu"), " ")).slice(0, 80);

/** An address, one sign at a time: names are what is misheard most. */
function address(value: unknown): string | undefined {
  if (typeof value !== "string" || !/^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+$/.test(value) || value.length > 80) return undefined;
  const signs: Readonly<Record<string, string>> = { "@": "at", ".": "dot", _: "underscore", "-": "dash", "+": "plus", "%": "percent" };
  return value.replace(/[@._+%-]/g, (c) => ` ${signs[c]} `).replace(/\s+/g, " ").trim();
}

/** "Monday 4 January 2027 at 18:00", on this Mac's clock. */
function moment(value: unknown): string | undefined {
  if (typeof value !== "string" || !/(?:Z|[+-]\d\d:?\d\d)$/i.test(value)) return undefined;
  const at = new Date(value);
  if (Number.isNaN(at.getTime())) return undefined;
  const parts = new Intl.DateTimeFormat("en-GB", { weekday: "long", day: "numeric", month: "long", year: "numeric", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(at);
  const part = (type: string): string => parts.find((p) => p.type === type)?.value ?? "";
  return `${part("weekday")} ${part("day")} ${part("month")} ${part("year")} at ${part("hour")}:${part("minute")}`;
}

/** Whether `input` has no field but `keys`: a field nobody would hear about is never run. */
const only = (input: Input, keys: readonly string[]): boolean => Object.keys(input).every((k) => k === "idempotency_key" || keys.includes(k));
/** `parts` joined, or undefined when one of them couldn't be said. */
const all = (parts: readonly (string | undefined)[]): string | undefined => (parts.includes(undefined) ? undefined : parts.join(""));
/** `value` when it is given, said as `as`; nothing when it isn't. */
const given = (value: unknown, as: (value: unknown) => string | undefined): string | undefined => (value === undefined ? "" : as(value));
const quoted = (before: string, max: number) => (value: unknown): string | undefined => {
  const text = whole(value, max);
  return text === undefined ? undefined : `${before}“${text}”`;
};

const taskCreate: Describe = (i) => (only(i, ["title", "state"]) ? all([quoted("add a task called ", 200)(i.title), quoted(", with the state ", 60)(i.state)]) : undefined);

const taskUpdate: Describe = (i, store) => {
  if (!only(i, ["id", "title", "state"]) || typeof i.id !== "number") return undefined;
  const title = store.prepare<[number], string>("SELECT title FROM tasks WHERE id = ?").pluck().get(i.id);
  const changes = [given(i.title, quoted("call it ", 200)), given(i.state, quoted("set its state to ", 60))];
  if (title === undefined || changes.includes(undefined) || changes.every((c) => c === "")) return undefined;
  return `change task ${i.id}, “${named(title)}”: ${changes.filter((c) => c !== "").join(" and ")}`;
};

/** A reminder to the owner, once. One that wakes an agent starts work later, and a repeating one is written in a code nobody can hear. */
const reminder: Describe = (i) => {
  if (!only(i, ["kind", "spec", "tz", "action", "text"]) || i.kind !== "once" || i.action !== "notify" || i.tz !== undefined) return undefined;
  const at = moment(i.spec);
  return at === undefined ? undefined : all([`remind you on ${at}: `, quoted("", 200)(i.text)]);
};

const playbookOff: Describe = (i, store) => {
  if (!only(i, ["id"]) || typeof i.id !== "number") return undefined;
  const name = store.prepare<[number], string>("SELECT name FROM playbooks WHERE id = ?").pluck().get(i.id);
  return name === undefined ? undefined : `turn off the playbook “${named(name)}”`;
};

const MAX_PEOPLE = 3;
/** The body is the one text not always read out whole: a draft reaches nobody, and the card that sends it shows all of it (D220). */
const BODY_SAID = 160;
const draft: Describe = (i) => {
  if (!only(i, ["draft_id", "reply_to_message_id", "to", "cc", "bcc", "subject", "body"])) return undefined;
  const people = (before: string) => (value: unknown): string | undefined => {
    if (!Array.isArray(value) || value.length === 0 || value.length > MAX_PEOPLE) return undefined;
    const said = value.map(address);
    return said.includes(undefined) ? undefined : `${before}${said.join(", and ")}`;
  };
  const body = (value: unknown): string | undefined => {
    if (typeof value !== "string") return undefined;
    const text = oneLine(value.replace(new RegExp(UNSAYABLE, "giu"), " "));
    return text === oneLine(value) && text.length <= BODY_SAID ? `. It says: “${text}”` : `. It has ${text.split(" ").length} words and begins: “${text.slice(0, text.lastIndexOf(" ", BODY_SAID) + 1).trim() || text.slice(0, BODY_SAID)}”`;
  };
  const what = i.draft_id !== undefined ? "change the saved email draft" : i.reply_to_message_id !== undefined ? "save a draft reply to that email" : "save an email draft";
  return all([what, given(i.to, people(" to ")), given(i.cc, people(", with a copy to ")), given(i.bcc, people(", with a hidden copy to ")), given(i.subject, quoted(", with the subject ", 160)), given(i.body, body), i.body === undefined ? ". Nothing is sent" : " Nothing is sent"]);
};

/** Every change a talk can make, with the kernel's sentence for it. A tool that isn't here needs typing. */
const DESCRIBE: Readonly<Record<string, Describe>> = Object.freeze({
  [`${K}task_create`]: taskCreate,
  [`${K}task_update`]: taskUpdate,
  [`${K}trigger_register`]: reminder,
  [`${K}playbook_disable`]: playbookOff,
  [EMAIL_DRAFT_TOOL]: draft,
});

/** Whether a talk's session is offered `tool`, one Wright already has. */
export function talkMayUse(tool: string): boolean {
  return talkReads(tool) || filesCard(tool) || Object.hasOwn(DESCRIBE, tool);
}

// ---- the yes --------------------------------------------------------------------------------------

/** The question every read-back ends with. The app shows "Say yes" beside it (`ASKS_YES` in `app/src/shell/spoken.ts`; a test compares them). */
export const ASKS_YES = "Shall I go ahead?";
/** A yes counts this long after the read-back's answer ended; and the change it allows starts this long after the yes. */
export const TALK_YES_MS = 2 * 60_000;

const YES = /\b(?:yes|yeah|yep|yup|go ahead|do it)\b/;
/** All a plain yes may hold. Any other word, "no" and "not" among them, makes it something else. */
const YES_WORDS = new Set("yes yeah yep yup please go ahead do it that thats right correct ok okay sure wright thanks thank you".split(" "));
const wordsOf = (text: string): string[] => text.toLowerCase().replace(/['’]/g, "").match(/[\p{L}\p{N}]+/gu) ?? [];

/** Whether `text`, what the owner said, is a yes and nothing more. */
export function isPlainYes(text: string): boolean {
  const words = wordsOf(text);
  return !text.includes("?") && YES.test(words.join(" ")) && words.every((w) => YES_WORDS.has(w));
}

interface Held {
  readonly tool: string;
  readonly key: string;
  /** The input as Wright gave it, for the turn that repeats it. */
  readonly input: string;
  readonly says: string;
}
interface Hub {
  /** Each session's one change waiting for a yes. */
  readonly held: Map<number, Held>;
  /** The yes that may still be used. */
  open: { readonly id: number; readonly until: number } | undefined;
  next: number;
}
const HUBS = new WeakMap<Store, Hub>();
function hubOf(store: Store): Hub {
  let hub = HUBS.get(store);
  if (hub === undefined) {
    hub = { held: new Map(), open: undefined, next: 1 };
    HUBS.set(store, hub);
  }
  return hub;
}

/** The action and its arguments. The idempotency key names an attempt, not the change. */
function keyOf(tool: string, input: unknown): string {
  const { idempotency_key: _, ...rest } = input as Record<string, unknown>;
  return canonicalJson({ tool, input: rest });
}

/** What the owner's message answers: the session that read a change back, the whole answer it ended with, and when. */
export interface TalkAnswered {
  readonly sessionId: number;
  readonly reply: string;
  readonly at: number;
}

/**
 * A new message of the owner's: every change that waited and any unused yes is forgotten. The one change `answered` read
 * back is returned as a yes when `said` is a plain yes, in time, and Wright's answer ended with the kernel's sentence.
 */
export function settleTalkHolds(store: Store, now: Date, said?: string, answered?: TalkAnswered): TalkYes | undefined {
  const hub = hubOf(store);
  const held = answered === undefined ? undefined : hub.held.get(answered.sessionId);
  hub.held.clear();
  hub.open = undefined;
  if (held === undefined || answered === undefined || said === undefined || !isPlainYes(said) || now.getTime() - answered.at > TALK_YES_MS) return undefined;
  if (!` ${wordsOf(answered.reply).join(" ")}`.endsWith(` ${wordsOf(held.says).join(" ")}`)) return undefined;
  const id = hub.next++;
  hub.open = { id, until: now.getTime() + TALK_YES_MS };
  return { id, tool: held.tool, key: held.key, input: held.input };
}

// ---- the gate's question --------------------------------------------------------------------------

/** The longest input a talk holds, and the longest sentence it reads back. */
const MAX_INPUT = 4_000;
const MAX_SAID = 600;

export type TalkVerdict = { readonly kind: "as_typed" } | { readonly kind: "yes" } | { readonly kind: "talk_read_back" | "talk_needs_typing"; readonly text: string };

const NEEDS_TYPING = "talk_needs_typing: this did not run, and a talk can't do it. Tell the owner in plain words that this one needs typing, and why:";

/** What the gate does in a talk with a call everything before it allowed. */
export function talkVerdict(store: Store, sessionId: number, talk: TalkPolicy, tool: string, input: unknown, rail: ToolCallClass, now: Date): TalkVerdict {
  if (talkReads(tool) && rail.kind === "ordinary") return { kind: "as_typed" };
  if (filesCard(tool) && (rail.kind === "outward" || tool === ASKS_FOR_CARD)) return { kind: "as_typed" };
  const describe = Object.hasOwn(DESCRIBE, tool) ? DESCRIBE[tool] : undefined;
  if (describe === undefined || typeof input !== "object" || input === null || Array.isArray(input)) return { kind: "talk_needs_typing", text: `${NEEDS_TYPING} it can't be read back.` };
  const hub = hubOf(store);
  const key = keyOf(tool, input);
  if (talk.yes !== undefined && talk.yes.key === key && hub.open?.id === talk.yes.id) {
    const inTime = now.getTime() <= hub.open.until;
    hub.open = undefined;
    if (inTime) return { kind: "yes" };
  }
  const does = describe(input as Input, store);
  const says = `This is what I understood: ${does}. ${ASKS_YES}`;
  const given = JSON.stringify(input);
  if (does === undefined || says.length > MAX_SAID || given.length > MAX_INPUT) {
    hub.held.delete(sessionId);
    return { kind: "talk_needs_typing", text: `${NEEDS_TYPING} it is too long to read out, names something Studio doesn't have, or holds a detail a voice can't say.` };
  }
  hub.held.set(sessionId, { tool, key, input: given, says });
  return {
    kind: "talk_read_back",
    text:
      `talk_read_back: this did not run. Say exactly the words between « and », as the whole of your answer, then end your turn: «${says}» ` +
      "It runs only if the owner's next words are a plain yes. One change waits at a time: this one replaced any before it.",
  };
}
