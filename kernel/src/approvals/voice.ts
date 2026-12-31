// Approving a card by voice (D243). The kernel decides which card may be, what is read out before it, and whether the
// answer still counts. The owner's phrase is never here: the app keeps it, compares it on the Mac, and says only
// "matched" or not. What the app says is believed as a press is.
//
//   readCard     the card's words to read aloud, and a pass: one at a time, for this card as it is now
//   listen       the reading ended: LISTEN_MS to answer
//   heard        matched: the app says so, and what the tone means. Anything else leaves the card waiting
//   toned        the tone has sounded: STOP_MS to stop it
//   finish       the owner's yes, recorded as said by voice
//   stop         the pass is void, the card waits
//
// Every step reads the switch, the kill switch and the card again, and the pass holds a fingerprint of the card. Nothing
// happens by itself: an app that goes quiet approves nothing. A pass lives in this process's memory, so a restart
// voids it. A wrong try is counted in the events, never what was heard.
import { createHash, randomUUID } from "node:crypto";
import { readFileSync, rmSync } from "node:fs";
import { basename, join } from "node:path";
import { cardKindOf } from "../gateway/cards.js";
import type { CardKind } from "../gateway/cards.js";
import type { EmailDraft } from "../integrations/email/gmail.js";
import type { EmailCard } from "../integrations/email/send.js";
import { LANE_OWNER_STOPPED_STATE, ownerStoppedLanes } from "../loomwright/lane-owner-stop.js";
import { mailRows, mailServiceName } from "../integrations/mcp/rows.js";
import { NO_REF, appendEvent } from "../loop/internal.js";
import { recordNotification } from "../notifications/record.js";
import type { Store } from "../store/store.js";
import { writeFileAtomic } from "../tools/handoff.js";
import { EMAIL_SEND_CARD_SOURCE, EMAIL_SEND_SETTLED, OWNER, approvalView, decideApproval, getApproval, gmailOnceWords } from "./store.js";
import type { ApprovalRow } from "./store.js";

/**
 * Which kinds of card the owner may approve by voice. Fixed here, never a setting. A new kind doesn't compile until it is
 * placed. Merging, deleting, money, setup files, more access and every question are a press, always.
 */
export const VOICE_CARDS: Readonly<Record<CardKind, "voice" | "press">> = Object.freeze({
  email_send: "voice",
  lane_watchdog: "voice",
  run_stall: "voice",
  run_step_loop: "voice",
  rail_call: "press",
  agent_request: "press",
  playbook_enable: "press",
  crew_grant: "press",
  owner_question: "press",
  lane_question: "press",
  scope_hold: "press",
  health_kill: "press",
  disk_clean: "press",
  cockpit_action: "press",
  run_login: "press",
  limit_stop: "press",
  setup_approval: "press",
  browser_model: "press",
  manager_escalation: "press",
  unknown: "press",
});

/** To say the phrase, from the end of the reading. */
export const LISTEN_MS = 10_000;
/** What the Mac may take to hand over the last words, after `LISTEN_MS`. */
const HEAR_MS = 3_000;
/** What the app may take to say that it heard the phrase, and to sound the tone. */
export const SAY_MS = 20_000;
/** To stop it, from the tone. */
export const STOP_MS = 5_000;
/** How long after `STOP_MS` the app may still finish. */
const FINISH_MS = 5_000;
/** The longest a reading may take. */
const READ_MS = 5 * 60_000;
export const TRIES_PER_CARD = 2;
export const TRIES_PER_TALK = 3;
export const MAX_WORDS = 150;
const MAX_CHARS = 1_500;
const MAX_ADDRESSES = 5;
/** Within this, Gmail's question follows without the whole text being read again. */
const JUST_HEARD_MS = 2 * 60_000;

const SETTING_FILE = join("config", "voice-approval.json");
const SET = "voice_approval_set";
const WRONG = "voice_approval_wrong";
const SOURCE = "kernel:voice-approval";

export type VoiceRefusal = "off" | "stopped" | "no_such_card" | "not_waiting" | "needs_press" | "too_many_tries" | "no_pass" | "too_early" | "too_late" | "changed";

export class VoiceError extends Error {
  readonly code: VoiceRefusal;
  constructor(code: VoiceRefusal, message: string) {
    super(message);
    this.name = "VoiceError";
    this.code = code;
  }
}

interface Pass {
  readonly token: string;
  readonly card: number;
  readonly fingerprint: string;
  readonly talk: string;
  step: "reading" | "listening" | "matched" | "stopping";
  /** When this step began. */
  since: number;
}

/** The one pass of each store's kernel. */
const passes = new WeakMap<Store, Pass>();

/** Off unless the file plainly says on. */
export function voiceApprovalOn(dataDir: string): boolean {
  try {
    return (JSON.parse(readFileSync(join(dataDir, SETTING_FILE), "utf8")) as { on?: unknown } | null)?.on === true;
  } catch {
    return false;
  }
}

/** The owner's switch. A change is recorded and, when it goes on, told to the owner, so nobody turns it on unseen. */
export function setVoiceApproval(store: Store, on: boolean, now: Date): boolean {
  const before = voiceApprovalOn(store.dataDir);
  passes.delete(store);
  if (on) writeFileAtomic(join(store.dataDir, SETTING_FILE), `${JSON.stringify({ on: true })}\n`);
  else rmSync(join(store.dataDir, SETTING_FILE), { force: true });
  if (before !== on) {
    appendEvent(store, SET, NO_REF, { on }, now.toISOString());
    if (on) recordNotification(store, { source: SOURCE, title: "Approval by voice is on", body: "Emails and \"wake it\" cards can now be approved with your phrase. If this wasn't you, turn it off in Settings, Talk." }, now);
  }
  return voiceApprovalOn(store.dataDir);
}

/** What Studio reads aloud: the card, then what the phrase does. */
export interface CardWords {
  readonly read: readonly string[];
  readonly ask: string;
}

type Readable = { readonly words: CardWords } | { readonly press: string };
const press = (why: string): { readonly press: string } => ({ press: why });

/** An address in plain letters, alone or after a name that holds no other address. */
const ADDRESS = /^(?:[^<>@,;:"\\]*|"[^<>@"\\]*"\s*)<([a-z0-9._%+-]+@[a-z0-9.-]+)>$|^([a-z0-9._%+-]+@[a-z0-9.-]+)$/i;

function addressOf(text: string): string | undefined {
  const m = ADDRESS.exec(text.trim());
  return (m?.[1] ?? m?.[2])?.toLowerCase();
}

const SIGNS: Readonly<Record<string, string>> = { "@": " at ", ".": " dot ", "-": " dash ", _: " underscore ", "+": " plus ", "%": " percent " };
const aloud = (address: string): string => address.replace(/[@.\-_+%]/g, (c) => SIGNS[c] ?? c);

/**
 * What the Mac's voice speaks, measured with `say` (docs/evidence/p27-spoken-signs.md). It drops the rest without a word: other scripts,
 * pictures, hidden characters, most Latin letters past U+017E, the thirteen before it that are left out here, and `*`, `#` and `_`.
 * A `/` it speaks only between numbers.
 */
const SPOKEN = /^[A-Za-z\u00c0-\u00d6\u00d8-\u00f6\u00f8-\u0113\u0116-\u012b\u012e-\u0131\u0134-\u013e\u0141-\u0148\u014a-\u014d\u0150-\u017e0-9 \n\r\t\u00a0\u202f.,;:!?'"()&/%+=@€$£₹‘’“”•–—…[\]-]*$/u;
/** A link or an address, with or without its "https://": nobody can judge one by ear. */
const LINK = /:\/\/|www\.|[\p{L}\p{N}-]\.\p{L}{2,}|\d\.\d+\.\d+\.\d/iu;

/** Whether all of `text` can be heard. `[[` begins a command to the voice itself. */
function hearable(text: string): boolean {
  return SPOKEN.test(text) && !/(?<!\d)\/|\/(?!\d)/.test(text) && !LINK.test(text) && !/\[\[|\]\]/.test(text) && !/\S{41}/u.test(text);
}

const words = (text: string): number => text.split(/\s+/).filter((w) => w !== "").length;
const squeezed = (text: string): string => text.replace(/[\s\u00a0]+/g, " ").trim();

/** The text of formatting that can hide nothing: bare paragraphs, line breaks, and spans, which part no words. Anything more is `undefined`. */
function plainHtml(html: string): string | undefined {
  const text = html
    .replace(/<\/?span(?: dir="(?:ltr|auto)")?>/gi, "")
    .replace(/<\/?(?:html|body|div|p|br)(?: dir="(?:ltr|auto)")?\s*\/?>/gi, " ")
    .replace(/&(nbsp|lt|gt|quot|#39);/g, (_m, name: string) => ({ nbsp: " ", lt: "<", gt: ">", quot: '"', "#39": "'" })[name] ?? "")
    .replace(/&amp;/g, "&");
  return /<\/?[a-z!]/i.test(text) ? undefined : squeezed(text);
}

/** The addresses the owner has sent an email to from `mailbox` through Studio, each on a card they approved. */
function knownAddresses(store: Store, mailbox: string): ReadonlySet<string> {
  const cards = store
    .prepare<[string, string, string], string>(
      `SELECT a.payload_json FROM events e JOIN approvals a ON a.id = json_extract(e.payload_json, '$.approval_id')
        WHERE e.kind = ? AND json_extract(e.payload_json, '$.outcome') IN ('sent', 'owner_says_sent')
          AND a.status = 'approved' AND a.decided_by = ? AND a.requesting_session IS NULL AND json_extract(a.payload_json, '$.source') = ?`,
    )
    .pluck()
    .all(EMAIL_SEND_SETTLED, OWNER, EMAIL_SEND_CARD_SOURCE)
    .map((json) => JSON.parse(json) as EmailCard);
  return new Set(cards.filter((c) => c.mailbox === mailbox).flatMap((c) => [...c.email.to, ...c.email.cc, ...c.email.bcc].flatMap((a) => addressOf(a) ?? [])));
}

/** Whether the address an email goes from is said: only when two or more email accounts are connected, so that one can be mixed up (D226). */
const saysFrom = (store: Store): boolean => mailRows(store).filter((r) => r.status !== "disconnected").length > 1;

/** Whether the owner heard this very email a moment ago, on the card that Gmail's question `id` follows, and approved it by voice. */
function justHeard(store: Store, id: number, now: Date): boolean {
  const before = store.prepare<[string, number], number>("SELECT json_extract(payload_json, '$.approval_id') FROM events WHERE kind = ? AND json_extract(payload_json, '$.next') = ? LIMIT 1").pluck().get(EMAIL_SEND_SETTLED, id);
  const row = before === undefined ? undefined : getApproval(store, before);
  if (row === undefined || row.decided_at === null || approvalView(store, row).by_voice !== true) return false;
  const ago = now.getTime() - Date.parse(row.decided_at);
  return ago >= 0 && ago <= JUST_HEARD_MS;
}

/** Said first on a card that asks about an email again: it isn't the one the owner just answered. */
const NOTES: Readonly<Record<NonNullable<EmailCard["note"]>, string>> = {
  changed: "Nothing was sent, because the email was changed after you last saw it. This is the email as it is now.",
  not_reached: "Nothing was sent, because Studio couldn't use {mail}. Here is the email again.",
  asked_again: "You said this one wasn't sent. Here is the email again.",
};

function emailWords(store: Store, id: number, card: EmailCard, now: Date): Readable {
  if (card.stage !== "send" && card.stage !== "service") return press(`You have to look in ${mailServiceName(card.account)} for this one, so it needs your press.`);
  // As it is spoken: a letter and its accent are one sign.
  const email = { ...card.email, subject: card.email.subject.normalize("NFC"), body: card.email.body.normalize("NFC"), html: card.email.html.normalize("NFC") };
  const groups = (["to", "cc", "bcc"] as const).map((k) => ({ k, all: email[k].map(addressOf) }));
  const addresses = groups.flatMap((g) => g.all);
  if (addresses.includes(undefined) || (email.from !== "" && addressOf(email.from) !== card.mailbox)) return press("Studio can't read every address on it out loud, so it needs your press.");
  if (addresses.length > MAX_ADDRESSES) return press("It goes to a lot of people, so it needs your press.");
  const from = saysFrom(store) ? addressOf(card.mailbox) : "";
  if (from === undefined) return press("Studio can't read the address it goes from out loud, so it needs your press.");
  const known = knownAddresses(store, card.mailbox);
  if (!addresses.every((a) => a !== undefined && known.has(a))) return press(`This is your first email to ${addresses.length === 1 ? "this address" : "one of these addresses"}, so it needs your press.`);
  if (words(email.subject) + words(email.body) > MAX_WORDS || email.subject.length + email.body.length > MAX_CHARS) return press("It's too long to read out, so it needs your press.");
  if (/^\s*>/m.test(email.body)) return press("It has the earlier email below it, so it needs your press.");
  if (!hearable(email.subject) || !hearable(email.body) || !sameText(email)) return press("Not all of it can be read out loud, so it needs your press.");
  const heads = { to: from === "" ? "An email to" : `An email from ${aloud(from)}, to`, cc: "With a copy to", bcc: "With a hidden copy to" };
  const read = groups.flatMap(({ k, all }) => (all.length === 0 ? [] : [`${heads[k]} ${all.map((a) => aloud(a as string)).join(", and ")}.`]));
  if (from !== "" && email.to.length === 0) read.unshift(`An email from ${aloud(from)}.`);
  if (card.note !== undefined) read.unshift(NOTES[card.note].replace("{mail}", mailServiceName(card.account)));
  if (card.stage === "send" || !justHeard(store, id, now)) {
    read.push(squeezed(email.subject) === "" ? "It has no subject." : `The subject is: ${squeezed(email.subject)}.`);
    read.push(...(squeezed(email.body) === "" ? ["It has no text."] : ["It says:", email.body.trim()]));
  }
  if (card.stage === "send") return { words: { read, ask: "To send it, say your approval phrase." } };
  // Gmail's own question, in its own words. Its marks for bold and around an address aren't for the ear.
  const question = squeezed(`${card.question?.title ?? ""} ${card.question?.message ?? ""}`.normalize("NFC").replace(/[*<>]/g, " ").replace(/[a-z0-9._%+-]+@[a-z0-9.-]*[a-z0-9]/gi, aloud));
  if (question === "" || !hearable(question) || words(question) > MAX_WORDS) return press("Gmail's question can't be read out loud, so it needs your press.");
  const yes = squeezed(gmailOnceWords(card.question?.allow));
  if (!hearable(yes)) return press("Gmail's question can't be read out loud, so it needs your press.");
  return { words: { read: [...read, `Before it goes out, Gmail asks: ${question}`], ask: `To answer "${yes}", say your approval phrase again.` } };
}

/** Whether the formatted version, if there is one, says just what the plain one says. */
const sameText = (email: EmailDraft): boolean => email.html === "" || plainHtml(email.html) === squeezed(email.body);

/**
 * Why nothing wakes a stuck lane, when a yes undoes no choice of the owner's. Any other reason needs a press, because the
 * card says something the owner has to know first: they stopped the run, or run it by hand.
 */
const WAKE_REASONS: ReadonlySet<unknown> = new Set(["the watchdog is set to ask, not wake", "a wake was already tried for this wait", "coordinator_failed", "coordinator_abandoned"]);

/** Whether a stalled run's lanes, each kept as "name state", all read plainly and none was stopped by the owner. */
const noLaneStopped = (lanes: unknown): boolean => Array.isArray(lanes) && lanes.every((l) => typeof l === "string" && /^\S+ \S+$/.test(l) && l.split(" ")[1] !== LANE_OWNER_STOPPED_STATE);

/** A stuck lane's or run's card. What a session wrote on it isn't read out, only that it is there: the yes does the same whatever it says. */
function wakeWords(kind: CardKind, p: Readonly<Record<string, unknown>>): Readable {
  const name = (v: unknown): string => (typeof v === "string" ? v.replace(/[-_]+/g, " ").trim() : "");
  const project = name(basename(typeof p["checkout"] === "string" ? p["checkout"] : ""));
  const where = project === "" ? "" : ` in ${project}`;
  const minutes = typeof p["quiet_minutes"] === "number" ? ` for ${p["quiet_minutes"]} minutes` : "";
  const lane = name(p["lane"]);
  if (kind === "lane_watchdog" && lane === "") return press("Studio can't tell which lane this is, so it needs your press.");
  if (kind === "lane_watchdog" && !WAKE_REASONS.has(p["no_wake"])) return press("The card says why nothing wakes this run. Read that first: it needs your press.");
  // The card may be older than the stop, and a step-loop card never says it, so the holds themselves are read too.
  if (kind !== "lane_watchdog" && typeof p["checkout"] === "string" && typeof p["parent_run_id"] === "string" && ownerStoppedLanes(p["checkout"], p["parent_run_id"]).length > 0) return press("You stopped one of this run's lanes, and a yes doesn't start it again. It needs your press.");
  if (kind === "run_stall" && !noLaneStopped(p["lanes"])) return press("The card says which lanes you stopped, or Studio can't tell. Read that first: it needs your press.");
  const read =
    kind === "lane_watchdog"
      ? [`Lane ${lane}${where} has been stuck${minutes}, and nothing is coming to wake its run.`]
      : kind === "run_stall"
        ? [`A run${where} has stood still${minutes}, and nothing is coming to wake it.`]
        : p["chain"] === "failed"
          ? [`A step of a run${where} keeps failing, so Studio stopped waking it.`]
          : [`A run${where} kept repeating the same step, so Studio stopped waking it.`];
  if (kind === "run_step_loop" || (p["message"] ?? p["coordinator_message"] ?? null) !== null) read.push(`The card also has the run's own report, which I haven't read to you.${kind === "run_step_loop" ? " It may name something to do first." : ""}`);
  if (words(read.join(" ")) > MAX_WORDS || !read.every(hearable)) return press("Not all of it can be read out loud, so it needs your press.");
  return { words: { read, ask: kind === "run_step_loop" ? "To let it go on, say your approval phrase." : "To wake the whole run, say your approval phrase." } };
}

function readable(store: Store, row: ApprovalRow, now: Date): Readable {
  const view = approvalView(store, row);
  // The four kinds are the kernel's own cards: `cardKindOf` gives them only to a card no session asked for.
  const kind = cardKindOf(view, undefined);
  if (VOICE_CARDS[kind] !== "voice") return press("This one always needs your press.");
  return kind === "email_send" ? emailWords(store, row.id, view.payload as EmailCard, now) : wakeWords(kind, view.payload as Record<string, unknown>);
}

/** What a card is about, as Studio says it beside the card's number. Never a word that somebody else wrote on it. */
const CALLED: Readonly<Record<CardKind, string>> = Object.freeze({
  email_send: "an email",
  lane_watchdog: "a stuck lane",
  run_stall: "a run that stands still",
  run_step_loop: "a run that keeps repeating a step",
  rail_call: "an action that needs your yes",
  agent_request: "an agent's request",
  playbook_enable: "a playbook to turn on",
  crew_grant: "a crew member's access",
  owner_question: "a question for you",
  lane_question: "a question from a run",
  scope_hold: "a change outside a run's own files",
  health_kill: "a program to end",
  disk_clean: "files to clean up",
  cockpit_action: "a Loomwright command",
  run_login: "a run that needs you to sign in",
  limit_stop: "work that used five times its number of tokens",
  setup_approval: "a change to your setup",
  browser_model: "which model reads some web pages",
  manager_escalation: "a question from the Manager",
  unknown: "a request",
});

/** The card's number and what it is for: "Card 7, your email to ana at example dot org". */
function nameOf(store: Store, row: ApprovalRow): string {
  const view = approvalView(store, row);
  const kind = cardKindOf(view, undefined);
  const to = kind === "email_send" ? (view.payload as Partial<EmailCard> | null)?.email?.to : undefined;
  const first = addressOf(String(to?.[0] ?? ""));
  const about = to === undefined || first === undefined ? CALLED[kind] : `your email to ${aloud(first)}${to.length === 1 ? "" : ` and ${to.length - 1} more`}`;
  return `Card ${row.id}, ${about}`;
}

/** What was read: the card, and whether the address it goes from was said, which another account connected or gone changes. */
const fingerprintOf = (store: Store, row: ApprovalRow): string => createHash("sha256").update(JSON.stringify([row.id, row.action, row.requesting_agent, row.payload_json, cardKindOf(approvalView(store, row), undefined) === "email_send" && saysFrom(store)])).digest("hex");

const wrongTries = (store: Store, field: "id" | "talk", value: number | string): number =>
  store.prepare<[string, number | string], number>(`SELECT count(*) FROM events WHERE kind = ? AND json_extract(payload_json, '$.${field}') = ?`).pluck().get(WRONG, value) ?? 0;

/** The card and its words, or a `VoiceError` saying why it can't be approved by voice now. */
function open(store: Store, id: number, killed: boolean, now: Date): { readonly row: ApprovalRow; readonly words: CardWords } {
  if (!voiceApprovalOn(store.dataDir)) throw new VoiceError("off", "approval by voice is off");
  if (killed) throw new VoiceError("stopped", "Studio is stopped, so nothing is approved by voice");
  const row = getApproval(store, id);
  if (row === undefined) throw new VoiceError("no_such_card", `no card ${id}`);
  if (row.status !== "pending") throw new VoiceError("not_waiting", "this card doesn't wait any more");
  const found = readable(store, row, now);
  if ("press" in found) throw new VoiceError("needs_press", `${nameOf(store, row)}. ${found.press}`);
  return { row, words: found.words };
}

function checkCard(store: Store, row: ApprovalRow): void {
  if (wrongTries(store, "id", row.id) >= TRIES_PER_CARD) throw new VoiceError("too_many_tries", `${nameOf(store, row)}. This card had two wrong tries, so it needs your press.`);
}

function checkTries(store: Store, row: ApprovalRow, talk: string): void {
  checkCard(store, row);
  if (wrongTries(store, "talk", talk) >= TRIES_PER_TALK) throw new VoiceError("too_many_tries", "There were three wrong tries in this talk, so cards need your press until the next one.");
}

/** Whether card `id` could be approved by voice now, or why not. Changes nothing. */
export function voiceCheck(store: Store, id: number, killed: boolean, now: Date): { readonly id: number; readonly voice: true } | { readonly id: number; readonly voice: false; readonly reason: VoiceRefusal; readonly message: string } {
  try {
    checkCard(store, open(store, id, killed, now).row);
    return { id, voice: true };
  } catch (err) {
    if (!(err instanceof VoiceError)) throw err;
    return { id, voice: false, reason: err.code, message: err.message };
  }
}

/** The waiting cards `ids` by number and what each is for, whether or not voice may answer them. */
export function cardNames(store: Store, ids: readonly number[]): readonly string[] {
  return ids.flatMap((id) => {
    const row = getApproval(store, id);
    return row === undefined ? [] : [nameOf(store, row)];
  });
}

/** Begin with card `id`: its words, and a pass that takes the place of any other. */
export function readCard(store: Store, id: number, talk: string, killed: boolean, now: Date): CardWords & { readonly pass: string } {
  passes.delete(store);
  const { row, words: say } = open(store, id, killed, now);
  checkTries(store, row, talk);
  const token = randomUUID();
  passes.set(store, { token, card: id, fingerprint: fingerprintOf(store, row), talk, step: "reading", since: now.getTime() });
  return { ...say, pass: token };
}

/** The pass `token` at `step`, with its card checked again, no later than `within` after the step began. Any failure voids it. */
function held(store: Store, id: number, token: string, step: Pass["step"], within: number, killed: boolean, now: Date): Pass {
  const pass = passes.get(store);
  // Somebody else's pass is left alone.
  if (pass === undefined || pass.token !== token || pass.card !== id) throw new VoiceError("no_pass", "this isn't the card being read");
  passes.delete(store);
  if (pass.step !== step) throw new VoiceError("no_pass", "this isn't the next step");
  const passed = now.getTime() - pass.since;
  // A clock that went back tells nothing about the time that passed.
  if (passed < 0 || passed > within) throw new VoiceError("too_late", "that took too long");
  const { row } = open(store, id, killed, now);
  if (fingerprintOf(store, row) !== pass.fingerprint) throw new VoiceError("changed", "the card isn't what was read out any more");
  return pass;
}

/** Studio has read the card to its end and listens now. */
export function listen(store: Store, id: number, token: string, killed: boolean, now: Date): { readonly listen_ms: number } {
  const pass = held(store, id, token, "reading", READ_MS, killed, now);
  passes.set(store, { ...pass, step: "listening", since: now.getTime() });
  return { listen_ms: LISTEN_MS };
}

export type Heard = "matched" | "not_matched" | "none";

/** What the app made of the words. Only `matched` goes on; after `not_matched` it may listen once more. */
export function heard(store: Store, id: number, token: string, what: Heard, killed: boolean, now: Date): { readonly next: "tone" | "again" | "waiting" } {
  const pass = held(store, id, token, "listening", LISTEN_MS + HEAR_MS, killed, now);
  if (what === "matched") {
    passes.set(store, { ...pass, step: "matched", since: now.getTime() });
    return { next: "tone" };
  }
  if (what === "none") return { next: "waiting" };
  appendEvent(store, WRONG, NO_REF, { id, talk: pass.talk }, now.toISOString());
  if (wrongTries(store, "id", id) >= TRIES_PER_CARD || wrongTries(store, "talk", pass.talk) >= TRIES_PER_TALK) return { next: "waiting" };
  // As if just read: the app says "one more try", then listens.
  passes.set(store, { ...pass, step: "reading", since: now.getTime() });
  return { next: "again" };
}

/** The tone after the match has sounded, so the time to stop it begins. */
export function toned(store: Store, id: number, token: string, killed: boolean, now: Date): { readonly stop_ms: number } {
  const pass = held(store, id, token, "matched", SAY_MS, killed, now);
  passes.set(store, { ...pass, step: "stopping", since: now.getTime() });
  return { stop_ms: STOP_MS };
}

/** Nobody stopped it in time: the owner's yes. */
export function finish(store: Store, id: number, token: string, killed: boolean, now: Date): ApprovalRow {
  const early = passes.get(store);
  if (early?.token === token && early.card === id && early.step === "stopping" && now.getTime() - early.since < STOP_MS && now.getTime() >= early.since) {
    throw new VoiceError("too_early", "there is still time to stop it");
  }
  return store.transaction(() => {
    held(store, id, token, "stopping", STOP_MS + FINISH_MS, killed, now);
    const email = cardKindOf(approvalView(store, getApproval(store, id) as ApprovalRow), undefined) === "email_send";
    const row = decideApproval(store, { id, decision: "once", by: OWNER, client: "app", via: "voice" }, now);
    recordNotification(store, { source: SOURCE, title: `Card ${id} was approved by voice`, body: `${email ? "It was about sending an email." : "It was about waking work that got stuck."} If this wasn't you, turn approval by voice off in Settings, Talk.` }, now);
    return row;
  });
}

/** Stop: the card waits, as before. */
export function stop(store: Store, id: number, token: string): boolean {
  const pass = passes.get(store);
  if (pass === undefined || pass.token !== token || pass.card !== id) return false;
  return passes.delete(store);
}
