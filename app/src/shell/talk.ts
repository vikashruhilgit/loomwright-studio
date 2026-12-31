// A talk with Wright (D216, D221): what happens to the words the Mac heard. The main process holds the microphone
// (`electron/talk.ts`); this file decides what is sent, when, and when a talk ends. No React here.
//
// - Words go to Wright as a normal message in its chat, marked `spoken`, so the kernel holds each change its answer
//   tries until the owner's yes (D232). The first one starts a fresh conversation; the rest of the talk continues it.
// - One question at a time: what is said while Wright works waits, joined together, and goes when the answer is in.
// - An answer is spoken a sentence at a time, as soon as each is whole (`spoken.ts`), while Wright still writes the rest. The
//   helper that listens makes the sound (`electron/talk.ts`), and ends it by itself when the owner speaks over it.
// - Words that belong to the request Wright is still on join it (D280): the kernel stops that turn and answers all of it in one
//   go. Until the answer begins that is everything said; after that only a plain correction or addition (`addsTo`). The kernel
//   refuses once the turn did something, and then they wait like any others.
// - "Stop" is Studio's own word. It acts on the words as they are heard, stops the answer and the voice, and is never sent on.
//   After it Studio does nothing until the owner speaks again.
// - No words approve anything here: there is no path from this file to a card. A yes to a change Wright read back is a message like any
//   other; this file only adds `heard`, that the voice had come to the end of that answer. The kernel decides the rest.
// - A card that the owner's own words made is read to them once Wright has said its answer, when approving by voice is on (D243). The
//   main process does all of it and keeps the words; this file only shows how far it is, and sends nothing until it is over.
// - Studio itself says "Let me check." when an answer takes a moment (D236): at once when the words plainly ask Wright for something,
//   else once Wright has begun to look something up, so never to somebody else's chat. It is no part of the answer: not shown,
//   saved or counted as heard, and it has a number of its own for the voice.
// - Studio answers a few whole sentences itself, from its own records (`own-answers.ts`, D262): what waits, what is running, and a plain
//   yes or no that answers nothing. Hesitations and half sentences are left out, and the strip says so. Whatever isn't plainly one of
//   these goes to Wright. None of it approves, denies or sends anything.
// - Words Wright finds weren't for it leave no trace: an answer they cut off goes on.
// - On hold (D221) the microphone is off, and nothing is heard, said or sent. An answer being written goes on being written, and what was
//   not said of it yet is said when the owner carries on. "Hold on", a quiet minute, a click, a lock and sleep all hold a talk.
// - Muted (D310) the microphone is off as well, but only the owner is silent: Wright works and speaks on. Nothing the owner said after
//   the press exists, and words they were in the middle of are dropped, and shown as dropped. A muted talk doesn't go on hold for quiet.
// - When a card or a question begins to wait for the owner during a talk, Studio says so once, in one fixed sentence, in a gap.
// - A talk can be with the product owner in one requirement chat instead (D281, `talk-with.ts`). Then nothing said can answer a
//   card or say yes to a change, and Studio answers nothing itself: "that's all" and "yes" are words for the product owner.
// - Words that couldn't be sent wait in Chat's message box. Nothing heard is written to disk here.
import { TALK_LIMITS, TALK_PHRASES } from "../api/contract";
import type { AskAround, AskPlace, StudioBridge, TalkCard, TalkCards, TalkEnd, TalkEvent, TalkLimits, TalkPhrases, TalkSpeak, TalkStart, TalkTone, TalkTold } from "../api/contract";
import type { Failure } from "../components/Failure/failure-model";
import { askBodyOf } from "../screens/chat/continuity";
import { WRIGHT, write } from "../screens/chat/model";
import { CARD_PRESS, CHECKING, STILL_AT_IT, STILL_CHECKING, TAKING_IN, addsTo, isFiller, isHalf, isNicety, isReply, plainlyAsks, saysDone } from "./meant";
import { ANY_TIME, CARD_MS, CARD_STAYS, NOTHING_ASKED, YES_ISNT, asksRecords, cardWaits, fromRecords, isClosing } from "./own-answers";
import { afterStop, isAllCards, isBare, isCardAgain, isEnd, isHold, isMute, isNo, isStop, isYes, wordsOf } from "./said";
import { ASKS_YES, NOT_FOR_WRIGHT, sentencesOf } from "./spoken";
import { withProductOwner, withWright } from "./talk-with";
import type { RequirementChat, TalkReply, TalkRow, TalkWith } from "./talk-with";

export { NOT_FOR_WRIGHT, afterStop, isEnd, isHold, isStop };

/** A quiet talk says that it goes on hold this long before it does. */
export const SOON_MS = 10_000;
/** How often a talk on hold looks at the clock: a timer stands still while the Mac sleeps. */
const HELD_LOOK_MS = 30_000;
const RETRY_MS = [2_000, 5_000] as const;
/** How often a message's row is read: the kernel is on this Mac. */
const POLL_MS = 250;
/** With no sentence of the answer by then, Studio says that Wright is looking; and once more this long after that. */
export const CHECKING_MS = 1_200;
export const STILL_MS = 8_000;
/** The answer waits for that line to end, but no longer than this. */
const LINE_MS = 4_000;
/** How long the end of a half sentence may take to come. */
export const HALF_MS = 6_000;
/** After these a card still waits for the owner. */
const LEFT_WAITING: ReadonlySet<string> = new Set(["kept", "no", "quiet", "wrong", "press", "changed", "noise", "deaf", "voice", "failed"] satisfies Extract<TalkCard, { s: "over" }>["how"][]);
/** An answer with one of these may wait for a yes or a no without a question mark. */
const OFFERS = /\?|\b(?:if you|want|shall|should|would|let me know|tell me|say|yes|no)\b/i;
/** How long a "stop" said before Wright's session began keeps trying to stop it. */
const STOP_TRIES = 120;
/** The same in a requirement chat, whose turns can take a minute or more: after its first line, and between the next ones. */
export const SLOW_MS = [20_000, 30_000] as const;
/** How often the kernel is asked to add words to a request whose session hasn't begun. */
const JOIN_TRIES = 40;
const MAX_ASK = 8_000;
/** Said when something new waits for the owner, however many there are. */
export const NEEDS_YOU = "Something needs you. It waits in Approvals.";
/** How often Studio looks for a gap to say it in. It must find one twice in a row. */
export const GAP_MS = 500;
/** How long that sentence may take, with a slow voice. */
const NEEDS_MS = 8_000;
/** After a question of Wright's the owner gets this long to answer it first. */
export const ANSWER_MS = 15_000;
/** The cards of an answer are read right after it, so the sentence waits this long for them. */
const OWN_CARDS_MS = 5_000;
/** How long the words that mute cut short are shown. */
export const CUT_SHORT_MS = 10_000;

// ---- the talk -------------------------------------------------------------------------------------

/** Whether the answer asked something, also when a sentence came after the question. */
const asksIn = (answer: TalkAnswer | null): boolean => answer?.says.some((s) => s.endsWith("?")) === true;

export const isNotForWright = (reply: string | null): boolean => reply?.trim() === NOT_FOR_WRIGHT;

type HeldByMac = "locked" | "asleep" | "dark";
/** Why a talk is on hold: the owner's words or click, nobody spoke, or the Mac. `again`: carrying on didn't work, so it still is. */
export type HeldWhy = "asked" | "quiet" | "again" | HeldByMac;

/** Why there is no talk: it couldn't start, or it ended without the owner's press. */
export type TalkProblem = Exclude<TalkStart, "started" | "ask"> | Exclude<TalkEnd, "stopped" | HeldByMac> | "held" | "muted" | "killed" | "unsent" | "waits" | "queued";

/** The kernel's reasons for a message that waits which are limits (`kernel/src/budget`); any other is not called one. */
const AT_A_LIMIT = /^admission_refused: (?:cap_parked|limit_stop|limit_stop_ended|agent_daily_limit|agent_sessions_at_once);/;

/** The newest answer as it is said aloud. */
export interface TalkAnswer {
  /** Its sentences so far. */
  readonly says: readonly string[];
  /** The one being said, `null` before the first and once it is over. */
  readonly at: number | null;
  /** How it ended: all of it was said, the owner spoke over it, or this Mac couldn't make the sound. */
  readonly over: "done" | "cut" | "failed" | null;
}

export interface TalkState {
  readonly phase: "off" | "starting" | "on" | "hold";
  /** The requirement chat it is in; null with Wright. */
  readonly chat: RequirementChat | null;
  /** That chat is open, and its message box shows the talk. */
  readonly boxed: boolean;
  readonly held: HeldWhy | null;
  /** The owner's microphone is off and the talk goes on (D310). It stays true while a muted talk is on hold, and until an unmuted one hears. */
  readonly muted: boolean;
  /** Words the owner was in the middle of when they muted. They were not sent. */
  readonly cutShort: string;
  /** What Studio itself says now, about something that waits. */
  readonly notice: string | null;
  /** When a quiet talk goes on hold, once that is near. */
  readonly holdsAt: number | null;
  /** The longest talk is less than a minute away. */
  readonly lastMinute: boolean;
  /** How loud it is, 0 to 5. */
  readonly level: number;
  /** The words of this turn so far. */
  readonly live: string;
  /** The sentence sounds unfinished, so Studio waits a little longer. */
  readonly thinking: boolean;
  /** What Wright is answering, and the message's id once the kernel has it. */
  readonly working: { readonly text: string; readonly id: number | null } | null;
  readonly answer: TalkAnswer | null;
  /** Said while Wright works: goes next. */
  readonly waiting: string;
  /** Sending failed, and Studio is trying again. */
  readonly retrying: boolean;
  /** The talk waits to start: macOS asks the owner about the Keychain (D243). */
  readonly keychain: boolean;
  /** Settings has the microphone open, to try a phrase (D243, D277). */
  readonly trying: boolean;
  /** The card that is read to the owner, or waits for their phrase. */
  readonly card: Exclude<TalkCard, { readonly s: "over" }> | null;
  /** What the last turn came to. */
  readonly last: { readonly kind: "card"; readonly how: Extract<TalkCard, { readonly s: "over" }>["how"]; readonly text: string | undefined } | { readonly kind: "kept-back" } | { readonly kind: "answer" | "failed" | "studio" | "left-out"; readonly text: string } | { readonly kind: "not-for-wright"; readonly text: string; /** A change waited for the owner's yes, and the kernel let it go. */ readonly dropped: boolean } | { readonly kind: "stopped" | "dropped" } | null;
  readonly problem: TalkProblem | null;
  /** Why the words that ended the talk (`unsent`) weren't taken. */
  readonly failure: Failure | null;
  /** The first-use panel is up: macOS hasn't been asked yet. */
  readonly asking: boolean;
}

const OFF: TalkState = Object.freeze({ phase: "off", chat: null, boxed: false, held: null, muted: false, cutShort: "", notice: null, holdsAt: null, lastMinute: false, level: 0, live: "", thinking: false, working: null, answer: null, waiting: "", retrying: false, keychain: false, trying: false, card: null, last: null, problem: null, failure: null, asking: false });

/** A card that waits for the owner. */
export interface WaitingCard {
  readonly id: number;
  /** The session that asked. */
  readonly session: number | null;
  /** The answer of Wright's that it came with. */
  readonly answer: number | null;
}

export interface TalkParts {
  readonly api: StudioBridge;
  /** What Wright has written so far of its answer to a message (the live store). */
  readonly reply: TalkReply;
  /** Whether this session has begun to look something up. */
  readonly looking: (session: number) => boolean;
  /** What the owner has open now. */
  readonly place: () => AskPlace | undefined;
  /** Puts words that couldn't be sent in Wright's message box, after what is already there. */
  readonly keep: (words: string) => void;
  /** The same for a requirement chat. */
  readonly keepIn?: (chat: RequirementChat, words: string) => void;
  /** Opens a card on the Approvals screen. */
  readonly show: (card: number) => void;
}

export class Talk {
  #state: TalkState = OFF;
  readonly #listeners = new Set<() => void>();
  readonly #parts: TalkParts;
  /** Who this talk is with. */
  #with: TalkWith;
  readonly #wright: TalkWith;
  /** The open requirement chat whose box can show its talk. */
  #box: number | null = null;
  /** The owner was told that a card waits, for this request. */
  #saidCard = false;
  /** Bumped when a talk starts or ends: an answer that belongs to an earlier talk changes nothing. */
  #talk = 0;
  /** Bumped by "stop" and by each question: an answer to an earlier one is no longer waited for, nor spoken. */
  #question = 0;
  /** The last message of this talk that Wright answered. */
  #continues: number | undefined;
  /** Questions "stop" ended before the kernel had answered with their id. */
  readonly #stopped = new Set<number>();
  /** A question is on its way to the kernel, so it isn't known yet whether it arrived. */
  #sending = false;
  /** The words of a join on its way to the kernel: it isn't known yet whether they arrived. */
  #joining: string | undefined;
  /** What waits belongs to the request Wright is on. */
  #joins = false;
  /** The owner began to speak before the answer did. */
  #beganFirst: boolean | undefined;
  /** What a stopped turn had written: it is no part of the answer that takes its place. */
  #stale: string | undefined;
  /** This turn already stopped Wright. */
  #stoppedThisTurn = false;
  /** The last sentence of the newest answer that the voice has begun. */
  #reached = -1;
  /** How many sentences that answer had when the owner, having heard them all, said what waits now. */
  #heardAll: number | undefined;
  /** The sentences of the block of text being written that the voice has been given. */
  #given: readonly string[] = [];
  /** The number the voice knows the newest answer by. A line of Studio's own takes the number before it. */
  #n = 0;
  /** When this question was sent, and what Studio has said while Wright works on it. */
  #sentAt = 0;
  #lines = { said: 0, at: 0 };
  /** Which of its ways to say so comes next. */
  #turn = 0;
  /** Studio's own line, while it is said, and the start of the answer that waits for it. */
  #line: { readonly n: number; begun: boolean; readonly parts: TalkSpeak[]; readonly limit: ReturnType<typeof setTimeout>; /** The cards it is about, when it says that something waits. */ readonly news?: readonly WaitingCard[] } | undefined;
  /** An answer the owner's last words cut off, from the sentence it was in. It goes on if they weren't for Wright. */
  #cutOff: { readonly says: readonly string[]; readonly from: number; readonly text: string } | undefined;
  /** This answer goes on after words that weren't for Wright, so no yes can be to it. */
  #again = false;
  /** A change was read out before the words Wright judges now. */
  #readBack = false;
  /** What the Mac noticed about the words that wait. */
  #about = { faint: false, noise: false };
  #around: { faint: boolean; noise: boolean } | undefined;
  /** When Wright or the owner last spoke. */
  #spokeAt: number | undefined;
  #quiet: ReturnType<typeof setTimeout> | undefined;
  /** Read as a talk starts, and kept until it ends. */
  #limits: TalkLimits = TALK_LIMITS;
  /** Tries in Settings that haven't ended. An older one can end after a newer one began. */
  #tries = 0;
  /** The owner's words for hold and end (D277). Read each time the microphone opens, as the main process does. */
  #phrases: TalkPhrases = TALK_PHRASES;
  /** The talk's clock on hold, and when that began. */
  #holding: ReturnType<typeof setInterval> | undefined;
  #heldAt = 0;
  /** Bumped by every press that opens the microphone, and by hold: an earlier opening's answer changes nothing. */
  #opening = 0;
  /** The owner's own "hold on" put it on hold, so that is what cut its answer off. */
  #heldByWords = false;
  /** The next `ready` goes on with a talk that was on hold, or muted. */
  #carriesOn: "hold" | "mute" | undefined;
  /** When it was muted, and the clock that ends a talk forgotten on mute. */
  #mutedAt = 0;
  #forgotten: ReturnType<typeof setInterval> | undefined;
  #cutShown: ReturnType<typeof setTimeout> | undefined;
  /** Every card that has been seen waiting; undefined until the first look. */
  #seen: Set<number> | undefined;
  /** Those that began to wait during this talk and that the owner hasn't been told about, by id. */
  #news = new Map<number, WaitingCard>();
  /** Sessions whose card was announced as part of their answer. */
  readonly #toldOf = new Set<number>();
  #gap: ReturnType<typeof setInterval> | undefined;
  /** The gap was there at the last look, too. */
  #isGap = false;
  /** Studio's own sentence came after Wright's answer, so a yes can't be to that. */
  #between = false;
  /** The main process still reads the cards of the newest answer. */
  #reading = false;
  /** The answer whose cards were asked for, and the last card that was read. */
  #cardsOf: number | undefined;
  #lastCard: number | undefined;
  /** The card whose turn ended last and left it waiting, and when. */
  #leftCard: { readonly id: number; readonly at: number } | undefined;
  /** The session of Wright's newest answer: its cards are the ones a no can be about. */
  #answeredBy: number | null = null;
  /** Wright's newest answer. Studio's own, and what wasn't for Wright, leave it as it is. */
  #newest = "";
  /** Words Studio looks up the answer to itself. */
  #looking: string | undefined;
  /** What Studio answered since Wright's last answer. */
  #told: TalkTold | undefined;
  /** Said once a talk: other people's noes are in the room too. */
  #saidNothingAsked = false;
  /** The start of a sentence whose end may still come. */
  #half: { readonly text: string; timer: ReturnType<typeof setTimeout> } | undefined;
  #off: (() => void) | undefined;

  constructor(parts: TalkParts) {
    this.#parts = parts;
    this.#with = this.#wright = withWright(parts.api, parts.reply, parts.keep);
  }

  readonly snapshot = (): TalkState => this.#state;
  readonly subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => void this.#listeners.delete(listener);
  };

  /** What the strip tells the owner to say to hold the talk. */
  get holdPhrase(): string {
    return this.#phrases.hold[0]?.text ?? "hold on";
  }
  async #readPhrases(): Promise<void> {
    this.#phrases = (await this.#parts.api.talkPhrases?.get().catch(() => undefined)) ?? this.#phrases;
  }

  /** The box of requirement chat `thread` is on the screen, or (null) no longer. */
  box(thread: number | null): void {
    this.#box = thread;
    this.#boxes();
  }
  #boxes(): void {
    const boxed = this.#state.chat !== null && this.#state.chat.thread === this.#box;
    if (boxed !== this.#state.boxed) this.#change({ boxed });
  }

  /** The owner pressed Start talk, or Talk in a requirement chat. Before macOS was ever asked, the first-use panel comes first. */
  async start(chat: RequirementChat | null = null): Promise<void> {
    const bridge = this.#parts.api.talk;
    if (this.#state.phase !== "off" || bridge === undefined) return;
    const mine = (this.#talk += 1);
    const { keepIn } = this.#parts;
    this.#with = chat === null ? this.#wright : withProductOwner(this.#parts.api, chat, (words) => keepIn?.(chat, words));
    this.#set({ ...OFF, phase: "starting", chat });
    this.#boxes();
    this.#off ??= bridge.onEvent((event) => this.#heard(event));
    this.#limits = await bridge.limits().catch(() => TALK_LIMITS);
    await this.#readPhrases();
    if (mine !== this.#talk) return;
    const answer = await bridge.start().catch(() => "unknown" as const);
    if (mine !== this.#talk || answer === "started") return;
    this.#talk += 1;
    this.#set(answer === "ask" ? { ...OFF, chat, asking: true } : { ...OFF, chat, problem: answer });
  }

  /** Continue in the first-use panel: macOS asks, and a yes starts the talk. */
  async allow(): Promise<void> {
    const { chat } = this.#state;
    this.#set(OFF);
    const answer = await this.#parts.api.microphone?.ask().catch(() => "unknown" as const);
    // Not answered: nothing changed, and the next press shows the panel again.
    if (answer !== "ask") await this.start(chat);
  }

  /** ⌘J and the title bar's button: one press starts, the next ends, and on hold it carries on. */
  toggle(): void {
    if (this.#state.phase === "off") void this.start();
    else if (this.#state.phase === "hold") void this.carryOn();
    else this.stop();
  }

  /** The owner's click on Wright, "hold on", or a quiet minute: the microphone and the voice go off at once, and the talk keeps its place. */
  hold(why: HeldWhy = "asked"): void {
    if (this.#state.phase !== "on" && this.#state.phase !== "starting") return;
    void this.#parts.api.talk?.hold().catch(() => undefined);
    this.#opening += 1;
    this.#dropLine();
    // What Studio was looking up goes to Wright when the talk carries on.
    const waiting = [this.#looking ?? "", this.#state.waiting].filter((w) => w !== "").join(" ");
    this.#forget();
    clearTimeout(this.#quiet);
    this.#stoppedThisTurn = this.#reading = false;
    this.#about = { faint: false, noise: false };
    clearInterval(this.#forgotten);
    if (why !== "again") this.#heldByWords = why === "asked";
    this.#heldAt = Date.now();
    clearInterval(this.#holding);
    this.#holding = setInterval(() => this.#heldTooLong(), HELD_LOOK_MS);
    this.#change({ phase: "hold", held: why, holdsAt: null, lastMinute: false, level: 0, live: "", thinking: false, keychain: false, card: null, waiting });
  }

  /** Ends a talk that has been on hold for its longest, and says whether it did. */
  #heldTooLong(): boolean {
    const { held } = this.#limits;
    if (this.#state.phase !== "hold" || held === null || Date.now() - this.#heldAt < held * 60_000) return false;
    this.#end("held");
    return true;
  }

  /** The button with the microphone: muted, and back. On hold it carries on, muted if it was. */
  mic(): void {
    const { phase, muted } = this.#state;
    if (phase === "hold") void this.carryOn();
    else if (phase === "on" && muted) void this.#open("mute");
    else this.mute();
  }

  /**
   * D310: the microphone closes at once, and the talk goes on. Pressed while it is being opened again, it stays closed.
   * `byWords`: the owner said so, maybe over Wright, who then says the rest.
   */
  mute(byWords = false): void {
    const { phase, muted, live } = this.#state;
    // Before a talk's first `ready` there is nothing to go on with. End talk is there.
    if (this.#parts.api.talk === undefined || (phase === "on" ? muted : phase !== "starting" || this.#carriesOn === undefined)) return;
    const from = this.#carriesOn ?? "mute";
    const cutShort = [this.#half?.text ?? "", live === this.#half?.text ? "" : live].filter((w) => w !== "").join(" ");
    clearTimeout(this.#half?.timer);
    this.#half = this.#beganFirst = undefined;
    this.#stoppedThisTurn = false;
    this.#about = { faint: false, noise: false };
    // First, so nothing that is on its way counts.
    this.#change({ muted: true, level: 0, live: "", thinking: false, keychain: false, card: null, cutShort });
    clearTimeout(this.#cutShown);
    if (cutShort !== "") this.#cutShown = setTimeout(() => this.#change({ cutShort: "" }), CUT_SHORT_MS);
    this.#muted(from, byWords || live !== "");
  }

  /** The microphone is closed, and Wright goes on. `cutToo`: what the owner cut off with what they said last is said, too. */
  #muted(from: "hold" | "mute", cutToo: boolean): void {
    const talk = this.#talk;
    this.#opening += 1;
    this.#reading = false;
    clearTimeout(this.#quiet);
    clearInterval(this.#holding);
    this.#mutedAt = Date.now();
    clearInterval(this.#forgotten);
    this.#forgotten = setInterval(() => this.#mutedTooLong(), HELD_LOOK_MS);
    // It couldn't: nobody may think that they are muted when they aren't.
    void this.#parts.api.talk?.mute().catch(() => false).then((done) => {
      if (!done && talk === this.#talk && this.#state.muted && this.#state.phase !== "hold") this.stop();
    });
    this.#change({ phase: "on", holdsAt: null });
    this.#goOn(from, cutToo);
    this.#next();
  }

  /** Ends a muted talk in which nothing has happened for as long as a talk may be on hold. */
  #mutedTooLong(): void {
    const { held } = this.#limits;
    const { phase, muted, working } = this.#state;
    if (phase !== "on" || !muted || held === null || working !== null || this.#speaking()) return;
    if (Date.now() - Math.max(this.#mutedAt, this.#spokeAt ?? 0) >= held * 60_000) this.#end("muted");
  }

  /** The owner's press on a talk that is on hold: Wright goes on where it was, and the microphone opens again unless it was muted. */
  async carryOn(heard = !this.#state.muted): Promise<void> {
    const bridge = this.#parts.api.talk;
    if (this.#state.phase !== "hold" || bridge === undefined) return;
    // Too long ago, though no timer has noticed yet (the Mac slept): this press starts a new talk.
    const { chat } = this.#state;
    if (this.#heldTooLong()) return this.start(chat);
    if (!heard) return this.#muted("hold", this.#heldByWords);
    await this.#open("hold");
  }

  /** Opens the microphone again, after a hold or a mute. */
  async #open(from: "hold" | "mute"): Promise<void> {
    const bridge = this.#parts.api.talk;
    if (bridge === undefined) return;
    const { chat } = this.#state;
    const mine = (this.#opening += 1);
    clearInterval(this.#holding);
    this.#carriesOn = from;
    this.#change({ phase: "starting" });
    await this.#readPhrases();
    if (mine !== this.#opening) return;
    const answer = await bridge.start().catch(() => "unknown" as const);
    if (mine !== this.#opening || answer === "started") return;
    // Nothing is wrong that another press can't settle: the Mac was locked in between, or couldn't say.
    if (answer === "unknown") return from === "hold" ? this.hold("again") : this.#muted("mute", false);
    this.#end(answer === "ask" ? null : answer);
    if (answer === "ask") this.#change({ chat, asking: true });
  }

  /** The voice is another one after a hold or a mute: what was not said yet of the newest answer is said, from the start of its sentence. */
  #goOn(from: "hold" | "mute", cutToo: boolean): void {
    const { answer, working, waiting } = this.#state;
    this.#carriesOn = undefined;
    this.#dropLine();
    this.#change({ held: null });
    void this.#join();
    // What the owner said after it goes first, as it does without a hold. The new voice has to know.
    if (waiting !== "") return void (from === "mute" && this.#voice({ t: "hush", n: this.#n }));
    if (answer === null || answer.says.length === 0) return;
    // Other people may have been there meanwhile, so no yes counts for what was read out before. One that came during the hold
    // is read out now, all of it. Muted, it was said to its end aloud, and the owner opened the microphone to answer it.
    if (from === "hold" && this.#reached >= 0 && answer.says.at(-1) === ASKS_YES) return this.#change({ answer: null, last: { kind: "dropped" } });
    // The owner's "hold on" or "mute" is what cut it off. One they cut off before that stays cut off.
    if (answer.over !== null && !(answer.over === "cut" && cutToo)) return void (answer.over === "cut" && this.#voice({ t: "hush", n: this.#n }));
    const at = Math.max(0, this.#reached);
    this.#n += 1;
    this.#change({ answer: { ...answer, at: null, over: null } });
    answer.says.slice(at).forEach((text, k) => this.#voice({ t: "say", n: this.#n, i: at + k, text }));
    if (working === null) this.#voice({ t: "end", n: this.#n });
  }

  /** The owner pressed End talk. The microphone closes at once; an answer being written goes on in Chat. */
  stop(): void {
    this.#end(null);
  }

  /** Ends the talk without the owner's press. */
  end(why: TalkProblem): void {
    if (this.#state.phase !== "off") this.#end(why);
  }

  /** The talk ends over words that were not taken, or may not have been. */
  #unsent(failure: Failure): void {
    this.end("unsent");
    this.#change({ failure });
  }

  dismiss(): void {
    if (this.#state.problem !== null || this.#state.asking) this.#set({ ...this.#state, problem: null, failure: null, asking: false });
  }

  #end(problem: TalkProblem | null): void {
    if (this.#state.phase === "off") return;
    void this.#parts.api.talk?.stop().catch(() => undefined);
    const { working, chat } = this.#state;
    // Words on their way to join a request are settled where they were sent.
    const waiting = this.#joining === undefined ? this.#state.waiting : this.#state.waiting.slice(this.#joining.length).trim();
    // A question the kernel never took is kept too; one still on its way is settled where it was sent.
    const unsent = [working !== null && working.id === null && !this.#sending ? working.text : "", this.#looking ?? "", waiting].filter((w) => w !== "").join(" ");
    this.#talk += 1;
    this.#question += 1;
    this.#opening += 1;
    this.#carriesOn = undefined;
    clearInterval(this.#holding);
    clearInterval(this.#forgotten);
    clearTimeout(this.#cutShown);
    this.#between = this.#reading = this.#isGap = false;
    this.#forget();
    this.#leftCard = this.#told = undefined;
    this.#answeredBy = null;
    this.#newest = "";
    this.#saidNothingAsked = false;
    this.#continues = this.#cardsOf = this.#lastCard = undefined;
    this.#heardAll = undefined;
    this.#stoppedThisTurn = false;
    this.#sending = this.#joins = false;
    this.#joining = this.#stale = undefined;
    this.#n += 1;
    this.#dropLine();
    this.#news.clear();
    this.#toldOf.clear();
    clearInterval(this.#gap);
    this.#gap = undefined;
    this.#cutOff = undefined;
    this.#again = this.#readBack = false;
    this.#around = this.#spokeAt = undefined;
    clearTimeout(this.#quiet);
    this.#set({ ...OFF, trying: this.#state.trying, problem, chat: problem === null ? null : chat });
    if (unsent !== "") this.#with.keep(unsent);
  }

  #set(state: TalkState): void {
    this.#state = state;
    for (const listener of [...this.#listeners]) listener();
  }
  #change(part: Partial<TalkState>): void {
    this.#set({ ...this.#state, ...part });
  }

  #waitQuiet(): void {
    clearTimeout(this.#quiet);
    if (this.#state.holdsAt !== null) this.#change({ holdsAt: null });
    const { quiet } = this.#limits;
    // Muted, the owner can't speak, so it isn't quiet.
    if (quiet === null || this.#state.muted || this.#state.phase !== "on" || this.#state.working !== null || this.#state.card !== null || this.#speaking()) return;
    this.#quiet = setTimeout(() => {
      this.#change({ holdsAt: Date.now() + SOON_MS });
      this.#quiet = setTimeout(() => this.hold("quiet"), SOON_MS);
    }, quiet * 1000 - SOON_MS);
  }

  #speaking(): boolean {
    const { answer } = this.#state;
    return answer !== null && answer.at !== null && answer.over === null;
  }

  #voice(part: TalkSpeak): void {
    // On hold nothing is said. `#goOn` says it.
    if (this.#state.phase === "hold" || this.#carriesOn !== undefined) return;
    if (part.t === "hush") this.#dropLine();
    else if (this.#line !== undefined) {
      // It hasn't been heard yet, and the answer is here.
      if (!this.#line.begun) this.#voice({ t: "hush", n: this.#line.n });
      else return void this.#line.parts.push(part);
    }
    void this.#parts.api.talk?.speak(part).catch(() => undefined);
  }

  #dropLine(): void {
    const line = this.#line;
    clearTimeout(line?.limit);
    this.#line = undefined;
    // Nobody heard it, so it is still to be said.
    if (line?.begun === false) for (const card of line.news ?? []) this.#tells(card);
    if (this.#state.notice !== null) this.#change({ notice: null });
  }

  /**
   * The cards that wait for the owner now, each time that is read. One that wasn't there before, during a talk, is announced.
   * Between talks they only become known: nobody is told at the start of a talk what waited already.
   */
  waits(cards: readonly WaitingCard[]): void {
    const before = this.#seen;
    this.#seen = new Set([...(before ?? []), ...cards.map((c) => c.id)]);
    // Decided meanwhile.
    for (const id of this.#news.keys()) if (!cards.some((c) => c.id === id)) this.#news.delete(id);
    if (before === undefined || this.#state.phase === "off") return;
    for (const card of cards) if (!before.has(card.id) && (card.session === null || !this.#toldOf.has(card.session))) this.#tells(card);
  }
  #tells(card: WaitingCard): void {
    this.#news.set(card.id, card);
    this.#gap ??= setInterval(() => this.#announce(), GAP_MS);
  }

  /** Whether nobody speaks, and nothing is about to be said. */
  #quietNow(): boolean {
    const { phase, live, waiting, working, card, answer, holdsAt, last, chat } = this.#state;
    if (phase !== "on" || live !== "" || waiting !== "" || working !== null || card !== null || this.#line !== undefined || this.#half !== undefined || this.#looking !== undefined || this.#reading) return false;
    if (answer !== null && answer.says.length > 0 && answer.over === null) return false;
    // It would be cut off by the hold.
    if (holdsAt !== null && holdsAt - Date.now() < NEEDS_MS) return false;
    const since = Date.now() - (this.#spokeAt ?? 0);
    if (last?.kind === "answer" && asksIn(answer) && since < ANSWER_MS) return false;
    // The answer's own cards are read right after it, and need no announcing.
    return chat !== null || last?.kind !== "answer" || this.#state.muted || this.#cardsOf === this.#continues || since >= OWN_CARDS_MS;
  }

  #announce(): void {
    if (this.#news.size === 0) {
      clearInterval(this.#gap);
      this.#gap = undefined;
      this.#isGap = false;
      return;
    }
    const before = this.#isGap;
    this.#isGap = this.#quietNow();
    if (!before || !this.#isGap) return;
    this.#isGap = false;
    const news = [...this.#news.values()];
    this.#news.clear();
    const n = this.#n;
    this.#voice({ t: "say", n: n + 1, i: 0, text: NEEDS_YOU });
    this.#voice({ t: "end", n: n + 1 });
    this.#n += 2;
    this.#between = true;
    // "Read the card" is about this one now, if it came with Wright's newest answer.
    const own = this.#state.chat === null ? news.find((c) => c.answer !== null && c.answer === this.#answeredBy) : undefined;
    if (own !== undefined) this.#lastCard = own.id;
    this.#line = { n: n + 1, begun: false, parts: [], limit: setTimeout(() => this.#lineOver(), NEEDS_MS), news };
    this.#change({ notice: NEEDS_YOU });
  }

  /** Studio's line is over: what waited for it is said. */
  #lineOver(): void {
    const parts = this.#line?.parts ?? [];
    if (this.#line !== undefined) this.#line.begun = true;
    this.#dropLine();
    for (const part of parts) this.#voice(part);
  }

  /** Says that Wright is looking, when it is time to. `session`: the one that answers. */
  #saysChecking(text: string, { session_id: session, card = false }: TalkRow): void {
    const { answer, waiting, live, phase } = this.#state;
    if (phase !== "on") return;
    // Somebody is talking, or the answer has begun.
    if (answer !== null || waiting !== "" || live !== "" || this.#line !== undefined) return;
    const { said, at } = this.#lines;
    const now = Date.now();
    const slow = this.#state.chat !== null;
    const tells = card && !this.#saidCard;
    const due = tells || (slow ? now - (said === 0 ? this.#sentAt : at) >= (said === 0 ? CHECKING_MS : SLOW_MS[said === 1 ? 0 : 1]) : said === 0 ? now - this.#sentAt >= CHECKING_MS && (plainlyAsks(text) || (session !== null && this.#parts.looking(session))) : said === 1 && now - at >= STILL_MS);
    if (!due) return;
    if (tells) this.#tellsCard(session);
    const ways = tells ? ([CARD_PRESS] as const) : slow ? (said === 0 ? TAKING_IN : STILL_AT_IT) : said === 0 ? CHECKING : STILL_CHECKING;
    const n = this.#n;
    if (said === 0) this.#turn += 1;
    // A long wait says them in turn.
    const way = this.#turn - 1 + Math.max(0, said - 1);
    this.#voice({ t: "say", n, i: 0, text: ways[way % ways.length] ?? ways[0] });
    this.#voice({ t: "end", n });
    this.#lines = { said: said + 1, at: now };
    this.#n += 1;
    this.#line = { n, begun: false, parts: [], limit: setTimeout(() => this.#lineOver(), LINE_MS) };
  }

  /** The owner is told of this session's card with its answer, so it isn't announced as well. */
  #tellsCard(session: number | null): void {
    this.#saidCard = true;
    if (session === null) return;
    this.#toldOf.add(session);
    for (const card of this.#news.values()) if (card.session === session) this.#news.delete(card.id);
  }

  /** Gives the voice what is new and whole in `text`, the answer so far. `whole`: no more of this text comes. */
  #say(text: string, whole: boolean, also: readonly string[] = []): void {
    const answer = this.#state.answer ?? { says: [], at: null, over: null };
    const sentences = [...this.#with.aloud(text, whole), ...also];
    // After a tool call Wright starts a new text, and what it said before it has been said.
    if (this.#given.some((s, i) => s !== sentences[i])) this.#given = [];
    const fresh = sentences.slice(this.#given.length);
    if (fresh.length === 0) return;
    this.#given = sentences;
    fresh.forEach((text, k) => this.#voice({ t: "say", n: this.#n, i: answer.says.length + k, text }));
    this.#change({ answer: { ...answer, says: [...answer.says, ...fresh] } });
  }

  #heard(event: TalkEvent): void {
    // A line that was on its way when the microphone closed is nothing.
    if (this.#state.phase === "off" || this.#state.phase === "hold") return;
    // Muted, nothing is heard, whatever was on its way. Only the voice, a card's end and the talk's own end count.
    if (this.#state.muted && event.t !== "voice" && event.t !== "ended" && event.t !== "last-minute" && !(event.t === "card" && event.s === "over") && !(this.#state.phase === "starting" && (event.t === "ready" || event.t === "keychain"))) return;
    switch (event.t) {
      case "keychain":
        if (this.#state.phase === "starting") this.#change({ keychain: true });
        return;
      case "ready":
        clearInterval(this.#forgotten);
        this.#change({ phase: "on", keychain: false, muted: false });
        if (this.#carriesOn !== undefined) this.#goOn(this.#carriesOn, this.#carriesOn === "hold" && this.#heldByWords);
        this.#next();
        break;
      case "last-minute":
        this.#change({ lastMinute: true });
        return;
      case "level":
        this.#change({ level: event.n });
        return;
      case "thinking":
        this.#change({ thinking: true });
        return;
      case "live":
        if (event.text !== "") this.#beganFirst ??= this.#state.answer === null;
        // "Stop" is acted on, not shown as words on their way to Wright.
        this.#change({ live: isStop(event.text) ? "" : event.text, thinking: false, cutShort: "" });
        if (!this.#stoppedThisTurn && isStop(event.text)) {
          this.#stoppedThisTurn = true;
          this.#halt();
        }
        break;
      case "noise":
        this.#stoppedThisTurn = false;
        this.#beganFirst = undefined;
        this.#change({ live: "", thinking: false });
        this.#readCards(true);
        return;
      case "about":
        this.#about = event;
        return;
      case "kept-back":
        this.#stoppedThisTurn = false;
        this.#beganFirst = undefined;
        this.#about = { faint: false, noise: false };
        this.#change({ live: "", thinking: false, last: { kind: "kept-back" } });
        break;
      case "card":
        this.#card(event);
        break;
      case "turn": {
        if (isEnd(event.text, this.#phrases)) return this.stop();
        if (isHold(afterStop(event.text), this.#phrases)) {
          // "Stop. Hold on.": the answer ends too.
          if (afterStop(event.text) !== event.text.trim() && !this.#stoppedThisTurn) this.#halt();
          return this.hold();
        }
        if (isMute(afterStop(event.text))) {
          if (afterStop(event.text) !== event.text.trim() && !this.#stoppedThisTurn) this.#halt();
          this.#change({ live: "" });
          return this.mute(true);
        }
        // Off, or no card was read yet: they are words like any other.
        const cards: TalkCards | undefined = isAllCards(event.text) ? { all: true } : isCardAgain(event.text) && this.#lastCard !== undefined ? { card: this.#lastCard } : undefined;
        if (cards !== undefined && this.#state.chat === null && this.#state.working === null && this.#state.waiting === "") {
          this.#voice({ t: "hush", n: this.#n });
          this.#change({ live: "", thinking: false });
          const talk = this.#talk;
          void this.#parts.api.talk?.cards(cards).catch(() => false).then((took) => {
            if (!took && talk === this.#talk && this.#state.phase === "on") this.#words(event.text);
          });
          break;
        }
        this.#words(event.text);
        break;
      }
      case "voice": {
        const { answer } = this.#state;
        if (event.n === this.#line?.n) {
          if (event.s === "on") this.#line.begun = true;
          // This Mac couldn't say it, so the screen does, for as long.
          else if (event.s === "failed" && this.#line.news !== undefined) this.#line.begun = true;
          else this.#lineOver();
          return;
        }
        if (event.n !== this.#n || answer === null) return;
        this.#spokeAt = Date.now();
        if (event.s === "on") this.#reached = event.i;
        this.#change({ answer: event.s === "on" ? { ...answer, at: event.i, over: null } : { ...answer, at: null, over: event.s } });
        break;
      }
      case "ended":
        // The main process has closed the microphone already.
        if (event.why === "locked" || event.why === "asleep" || event.why === "dark") return this.hold(event.why);
        this.#end(event.why === "stopped" ? null : event.why);
        return;
    }
    this.#readCards(event.t === "turn" || event.t === "kept-back");
    this.#waitQuiet();
  }

  /** Words for Wright, less the "stop" in them: they go as soon as it has answered. */
  #words(text: string): void {
    const { faint, noise } = this.#about;
    this.#about = { faint: false, noise: false };
    const beganFirst = this.#beganFirst ?? this.#state.answer === null;
    const before = [this.#half?.text, this.#looking].filter((w) => w !== undefined).join(" ");
    this.#forget();
    const own = afterStop(text);
    // A "stop" also drops what Studio still held.
    const said = own === text.trim() && before !== "" ? `${before} ${own}` : own;
    // Heard as "stop" at first and settled as another word or two ("Top."): still only "stop".
    const rest = this.#stoppedThisTurn && wordsOf(said).length < 3 && !wordsOf(text).includes("stop") ? "" : said;
    const stopped = own !== text.trim() || rest !== said;
    if (stopped && !this.#stoppedThisTurn) this.#halt();
    const { answer, waiting } = this.#state;
    // It asks nothing and answers nothing, so it isn't worth a session.
    if (rest !== "" && (isNicety(rest) || (isClosing(rest) && this.#state.chat === null)) && !asksIn(answer)) {
      this.#stoppedThisTurn = false;
      this.#change({ live: "", thinking: false });
      if (isClosing(rest) && !faint) void this.#anyTime();
      return;
    }
    if (rest !== "" && !stopped && waiting === "" && this.#itself(rest)) return;
    const whole = answer !== null && answer.says.length > 0 && (answer.over === "done" || (answer.over !== "failed" && this.#reached === answer.says.length - 1));
    this.#heardAll = rest !== "" && waiting === "" && !stopped && whole ? answer.says.length : undefined;
    // It speaks over nobody: whatever is still to be said of an earlier answer is in Chat.
    if (rest !== "") {
      this.#voice({ t: "hush", n: this.#n });
      this.#around = { faint: faint && this.#around?.faint !== false, noise: noise || this.#around?.noise === true };
    }
    this.#stoppedThisTurn = false;
    this.#change({ live: "", thinking: false, waiting: [this.#state.waiting, rest].filter((w) => w !== "").join(" ") });
    if (rest !== "") this.#joins = this.#belongs(this.#state.waiting, beganFirst) && !faint;
    this.#next();
    void this.#join();
  }

  /** Whether `text`, all that waits, belongs to the request Wright is on (D280). In doubt it doesn't, and waits as it always did. */
  #belongs(text: string, beganFirst: boolean): boolean {
    const { working, answer } = this.#state;
    // After a question of Wright's the words may be its answer.
    if (working === null || isReply(text) || isNicety(text) || isHalf(text) || asksIn(answer) || (this.#state.chat !== null && saysDone(text))) return false;
    return beganFirst || addsTo(text);
  }

  /** Asks the kernel to add what waits to the request Wright is on. It says no once that turn did something, or its answer is whole. */
  async #join(): Promise<void> {
    const who = this.#with;
    const talk = this.#talk;
    const mine = this.#question;
    const current = (): boolean => mine === this.#question;
    for (let i = 0; i < JOIN_TRIES && this.#joining === undefined; i += 1) {
      const { working, waiting: text, phase } = this.#state;
      if (!current() || !this.#joins || phase !== "on" || working === null || text === "") return;
      const { id } = working;
      if (id !== null) {
        this.#joining = text;
        const whole = await this.#add(who, id, working.text, text);
        // The talk ended, or "stop" was said, while they were on their way.
        if (!current()) {
          if (talk !== this.#talk) return typeof whole === "string" ? undefined : who.keep(text);
          return typeof whole === "string" ? void this.#stopAnswer(who, id) : undefined;
        }
        this.#joining = undefined;
        if (typeof whole === "string") {
          this.#restarted(id, whole, text);
          // What was said meanwhile is looked at anew.
          this.#joins &&= this.#belongs(this.#state.waiting, true);
        } else if (whole === null) this.#joins = false;
        // The answer came in meanwhile: what still waits goes now.
        if (this.#state.working === null) return this.#next();
        if (whole !== undefined) continue;
      }
      await wait(POLL_MS);
    }
    if (current() && this.#joining === undefined) this.#joins = false;
  }

  /** The request's whole text once `text` is in it; null when it can't join, undefined when it may later. */
  async #add(who: TalkWith, id: number, before: string, text: string): Promise<string | null | undefined> {
    const sent = await who.add(id, text);
    if (sent?.ok === true) return sent.body.text;
    const why = sent !== undefined && "body" in sent ? (sent.body as { readonly error?: unknown } | null | undefined)?.error : undefined;
    if (why === "not_started") return undefined;
    if (why !== undefined) return null;
    // The answer was lost, so the message itself says whether they are in it: nothing is said twice.
    const row = await who.read(id);
    return row?.text !== undefined && row.text !== before && row.text.endsWith(`\n${text}`) ? row.text : null;
  }

  /** Request `id` starts again as `whole`, with `text` in it. What was heard of its answer so far doesn't count. */
  #restarted(id: number, whole: string, text: string): void {
    const waiting = this.#state.waiting.slice(text.length).trim();
    // Answered already, all of it.
    if (this.#state.working === null) return this.#change({ waiting });
    this.#voice({ t: "hush", n: this.#n });
    this.#n += 1;
    this.#stale = this.#with.reply.text(id);
    this.#saidCard = false;
    this.#given = [];
    this.#reached = -1;
    this.#heardAll = this.#around = undefined;
    this.#spokeAt = this.#sentAt = Date.now();
    this.#lines = { said: 0, at: 0 };
    this.#change({ working: { text: whole, id }, answer: null, waiting });
  }

  /** Whether Wright's newest answer may wait for a yes or a no. */
  #asked(): boolean {
    const { answer, working } = this.#state;
    return OFFERS.test(this.#newest) || (working !== null && OFFERS.test(answer?.says.join(" ") ?? ""));
  }

  /** The last word of a talk that went well: only right after an answer that was said to its end, with nothing else to come. */
  async #anyTime(): Promise<void> {
    const over = (): boolean => {
      const { phase, working, waiting, live, card, last, answer } = this.#state;
      return phase === "on" && working === null && waiting === "" && live === "" && card === null && (last?.kind === "answer" || last?.kind === "studio") && answer?.over === "done";
    };
    // Cards of the answer may still be read, and they go first.
    if (!over() || this.#cardsOf !== this.#continues || this.#spokeAt === undefined || Date.now() - this.#spokeAt >= CARD_MS) return;
    const { answer } = this.#state;
    const text = ANY_TIME[await this.#tone()];
    if (over() && this.#state.answer === answer) this.#says(text);
  }

  /** Read each time, so a change in Settings counts from the next thing the owner says. */
  async #tone(): Promise<TalkTone> {
    return (await this.#parts.api.talk?.tone().catch(() => undefined)) ?? "off";
  }

  /** What Studio settles without Wright; `false` for everything that isn't plainly that. */
  #itself(text: string): boolean {
    const { working, last } = this.#state;
    const settled = (part: Partial<TalkState> = {}): true => {
      this.#stoppedThisTurn = false;
      this.#change({ live: "", thinking: false, ...part });
      return true;
    };
    // A card's own ending says yes and no in its sentences, but asks nothing any more.
    const card = this.#leftCard !== undefined && last?.kind === "card" && Date.now() - this.#leftCard.at < CARD_MS ? this.#leftCard.id : undefined;
    // An email that was approved, or a card from more than a minute ago: a no may still ask Wright for something.
    const over = card === undefined && last?.kind === "card";
    const asked = card === undefined && this.#asked();
    if (!asked && isFiller(text)) {
      if (working === null) this.#leaveOut(text);
      return settled();
    }
    if (working !== null) return false;
    if (!asked && isHalf(text)) {
      this.#half = { text, timer: setTimeout(() => this.#halfOver(), HALF_MS) };
      this.#stoppedThisTurn = false;
      this.#change({ live: text, thinking: true });
      return true;
    }
    // Everything else is the product owner's, a yes, a no and "that's all" among them.
    if (this.#state.chat !== null) return false;
    const records = asksRecords(text);
    const no = isNo(text);
    if (records === null && (asked || over || last?.kind === "not-for-wright" || !(no || isYes(text)))) return false;
    // Nothing else may begin meanwhile: not the cards of the answer before it either.
    this.#cardsOf = this.#continues;
    this.#voice({ t: "hush", n: this.#n });
    this.#looking = text;
    settled();
    const talk = this.#talk;
    void (records === null ? this.#aboutCard(card, text) : fromRecords(this.#parts.api, records)).catch(() => undefined).then((found) => {
      if (talk !== this.#talk || this.#looking !== text) return;
      this.#looking = undefined;
      if (found === undefined) {
        this.#change({ waiting: text });
        this.#next();
        return this.#waitQuiet();
      }
      this.#told = found.told;
      // The answer named what waits.
      if (found.told === "waiting") this.#news.clear();
      if (found.text === null) return void (this.#change({ last: { kind: "left-out", text } }), this.#waitQuiet());
      this.#says(found.text);
    });
    return true;
  }

  /** What a plain yes or no comes to when Wright asked nothing: it is about a card that still waits, or about nothing. */
  async #aboutCard(card: number | undefined, text: string): Promise<{ readonly told: TalkTold; readonly text: string | null } | undefined> {
    const by = this.#answeredBy;
    const recent = this.#spokeAt !== undefined && Date.now() - this.#spokeAt < CARD_MS;
    const waits = await cardWaits(this.#parts.api, (c) => (card !== undefined ? c.id === card : recent && by !== null && (c.payload as { asked_session?: unknown } | null)?.asked_session === by));
    if (waits === undefined || (!waits && card !== undefined)) return undefined;
    if (waits) return { told: "card", text: isNo(text) ? CARD_STAYS : YES_ISNT };
    // "Don't send it" with no such card is about something else, and only Wright knows what.
    if (!isBare(text)) return undefined;
    if (this.#saidNothingAsked) return { told: "nothing", text: null };
    this.#saidNothingAsked = true;
    return { told: "nothing", text: NOTHING_ASKED };
  }

  /** Studio's own answer, said and shown like one of Wright's. */
  #says(text: string): void {
    const says = sentencesOf(text, true);
    this.#n += 1;
    this.#reached = -1;
    this.#cutOff = undefined;
    this.#change({ answer: { says, at: null, over: null }, last: { kind: "studio", text } });
    says.forEach((sentence, i) => this.#voice({ t: "say", n: this.#n, i, text: sentence }));
    this.#voice({ t: "end", n: this.#n });
  }

  /** `text` asked nothing. An answer of Wright's that it cut off goes on. */
  #leaveOut(text: string): void {
    const { answer, last } = this.#state;
    if (last?.kind === "answer" && answer?.over === "cut" && answer.says.length > 0) {
      const from = Math.max(0, this.#reached);
      this.#n += 1;
      this.#change({ answer: { ...answer, at: null, over: null } });
      answer.says.slice(from).forEach((said, k) => this.#voice({ t: "say", n: this.#n, i: from + k, text: said }));
      return this.#voice({ t: "end", n: this.#n });
    }
    // A card that waits to be read, or is about to be, stays the last thing.
    if (last?.kind !== "answer" || this.#cardsOf === this.#continues) this.#change({ last: { kind: "left-out", text } });
  }

  /** Nobody finished the sentence. */
  #halfOver(): void {
    const half = this.#half;
    if (half === undefined) return;
    // Somebody is speaking: this may be its end.
    if (this.#state.live !== half.text && this.#state.live !== "") return void (half.timer = setTimeout(() => this.#halfOver(), 500));
    this.#half = undefined;
    this.#change({ live: "", thinking: false });
    this.#leaveOut(half.text);
    this.#readCards(true);
    this.#waitQuiet();
  }

  #forget(): void {
    clearTimeout(this.#half?.timer);
    this.#half = this.#looking = undefined;
    this.#beganFirst = undefined;
  }

  /** Settings opened the microphone to try a phrase, or closed it. */
  trying(on: boolean): void {
    this.#tries += on ? 1 : -1;
    this.#change({ trying: this.#tries > 0 });
  }

  /** How far the card is that the main process reads to the owner (D243). */
  #card(event: TalkCard): void {
    this.#beganFirst = undefined;
    this.#about = { faint: false, noise: false };
    // The owner hears of it here.
    if (event.id !== null) {
      (this.#seen ??= new Set()).add(event.id);
      this.#news.delete(event.id);
    }
    if (event.s !== "over") {
      if (event.s === "reading" && this.#state.card?.id !== event.id) this.#parts.show(event.id);
      this.#lastCard = event.id;
      return this.#change({ card: event, live: "", thinking: false });
    }
    if (event.how === "press" && event.id !== null && this.#state.card === null) this.#parts.show(event.id);
    this.#leftCard = event.id !== null && LEFT_WAITING.has(event.how) ? { id: event.id, at: Date.now() } : undefined;
    this.#change({ card: null, live: "", thinking: false, last: { kind: "card", how: event.how, text: event.text } });
    if (event.how === "hold") return this.hold();
    if (event.how === "mute") return this.mute(true);
    if (event.how === "end-talk") return this.stop();
    this.#next();
  }

  /**
   * The answer is over: the cards it made are read out. Nobody is talking, and nothing waits to be sent. `settled`: what the owner
   * said is over too, so an answer that they cut off with a thank you, or with their phrase, counts as well.
   */
  #readCards(settled = false): void {
    const { answer, working, waiting, live, last, phase, card, chat } = this.#state;
    const id = this.#continues;
    if (chat !== null || phase !== "on" || card !== null || working !== null || waiting !== "" || live !== "" || id === undefined || this.#cardsOf === id) return;
    if ((last?.kind !== "answer" && last?.kind !== "kept-back") || this.#again || answer === null || answer.over === null || (answer.over === "cut" && !settled)) return;
    this.#cardsOf = id;
    // Muted, nobody could answer: it is only announced, and "read the card" reads it once they are heard again.
    if (this.#state.muted) return;
    this.#reading = true;
    void this.#parts.api.talk?.cards({ message: id }).catch(() => undefined).then(() => {
      if (this.#cardsOf === id) this.#reading = false;
    });
  }

  /** The Stop button in a requirement chat's box: as "stop", said. */
  interrupt(): void {
    this.#halt();
  }

  /** "Stop": the answer ends, what was waiting is dropped, and nothing is sent. */
  #halt(): void {
    const { working } = this.#state;
    // The sound first. The helper has usually ended it already.
    this.#voice({ t: "hush", n: this.#n });
    if (working !== null && working.id === null) this.#stopped.add(this.#question);
    this.#question += 1;
    this.#n += 1;
    this.#heardAll = undefined;
    this.#cutOff = this.#around = this.#joining = this.#stale = undefined;
    this.#joins = false;
    this.#newest = "";
    this.#forget();
    this.#readBack = false;
    this.#change({ working: null, answer: null, waiting: "", retrying: false, last: { kind: "stopped" } });
    if (working !== null && working.id !== null) void this.#stopAnswer(this.#with, working.id);
  }

  async #stopAnswer(who: TalkWith, id: number): Promise<void> {
    for (let i = 0; i < STOP_TRIES; i += 1) {
      const row = await who.read(id);
      if (row !== undefined && row.status !== "queued" && row.status !== "running" && row.status !== "parked") return;
      if (row?.session_id != null) {
        const done = await write(this.#parts.api, "/sessions/:id/stop", { id: row.session_id }, undefined, [`thread:${WRIGHT}`]);
        if (done.ok) return;
      }
      await wait(POLL_MS);
    }
  }

  /** Sends what waits, unless Wright is still answering. */
  #next(): void {
    const text = this.#state.waiting;
    if (this.#state.phase !== "on" || this.#state.working !== null || this.#state.card !== null || text === "" || this.#joining !== undefined) return;
    const { answer, last } = this.#state;
    const heard = last?.kind === "answer" && !this.#again && !this.#between && this.#heardAll !== undefined && answer?.says.length === this.#heardAll;
    // What they cut off, or, after words that weren't for Wright either, still the one before those.
    if (last?.kind !== "not-for-wright") {
      this.#cutOff = undefined;
      this.#readBack = false;
    }
    if (last?.kind === "answer" && answer !== null) {
      this.#readBack = answer.says.at(-1) === ASKS_YES && !this.#again;
      if (answer.over !== "done" && answer.over !== "failed" && answer.says.length > 0 && !this.#readBack) this.#cutOff = { says: answer.says, from: Math.max(0, this.#reached), text: last.text };
    }
    const now = Date.now();
    const around: AskAround = {
      ...(asksIn(answer) ? { asked: true } : {}),
      ...(this.#spokeAt === undefined ? {} : { after_s: Math.min(3600, Math.round((now - this.#spokeAt) / 1000)) }),
      ...(this.#around?.faint === true ? { faint: true } : {}),
      ...(this.#around?.noise === true ? { noise: true } : {}),
      ...(last?.kind === "answer" && !asksIn(answer) && addsTo(text) ? { added: true } : {}),
      ...(this.#told === undefined ? {} : { told: this.#told }),
    };
    this.#told = undefined;
    this.#around = this.#stale = undefined;
    this.#joins = this.#saidCard = false;
    this.#spokeAt = this.#sentAt = now;
    this.#lines = { said: 0, at: 0 };
    this.#again = this.#between = false;
    this.#heardAll = undefined;
    this.#reached = -1;
    this.#given = [];
    this.#change({ working: { text, id: null }, answer: null, waiting: "", last: null });
    const talk = this.#talk;
    const mine = (this.#question += 1);
    this.#n += 1;
    const current = (): boolean => talk === this.#talk && mine === this.#question;
    void this.#ask(text, heard, around, talk, mine, current).catch(() => {
      if (current()) this.#done({ kind: "failed", text: "" });
    });
  }

  async #ask(text: string, heard: boolean, around: AskAround, talk: number, mine: number, current: () => boolean): Promise<void> {
    const who = this.#with;
    const place = this.#parts.place();
    const tone = await this.#tone();
    if (!current()) {
      // "Stop", or the end of the talk, came before it was sent. The end has kept the words already.
      this.#stopped.delete(mine);
      return;
    }
    let id: number | undefined;
    // A try with no usable answer may have arrived: a later one that surely didn't doesn't change that.
    let unsure: Failure | undefined;
    for (let attempt = 0; id === undefined; attempt += 1) {
      const body = askBodyOf({ text: text.slice(0, MAX_ASK), agent: WRIGHT, spoken: true, ...(this.#continues === undefined ? {} : { continues: this.#continues, ...(heard ? { heard: true as const } : {}) }), ...(place === undefined ? {} : { place }), ...(Object.keys(around).length === 0 ? {} : { around }), ...(tone === "off" ? {} : { humour: tone }) });
      this.#sending = true;
      const sent = await who.send(body, current);
      if (current()) this.#sending = false;
      if (sent?.ok === true) {
        id = sent.body.message_id;
        if (current()) break;
        // "Stop", or the end of the talk, came while it was on its way. Only "stop" ends the answer.
        if (this.#stopped.delete(mine)) void this.#stopAnswer(who, id);
        return;
      }
      if (!current()) {
        if (!this.#stopped.delete(mine) && talk !== this.#talk) who.keep(text);
        return;
      }
      if (sent === undefined) return;
      const why = (sent.body as { readonly error?: unknown } | undefined)?.error;
      if ((why === "continues_invalid" || why === "history_too_large") && this.#continues !== undefined) {
        this.#continues = undefined;
        continue;
      }
      const pause = why === undefined ? RETRY_MS[attempt] : undefined;
      if (sent.failure.report.happened === "unknown") unsure ??= sent.failure;
      if (pause === undefined) return why === "kill_switch_engaged" || why === "kill_switch" ? this.end("killed") : this.#unsent(unsure ?? sent.failure);
      this.#change({ retrying: true });
      await wait(pause);
      if (!current()) return;
    }
    this.#change({ working: { text, id }, retrying: false });
    const { reply } = who;
    const asked = id;
    const read = (): void => {
      const text = reply.text(asked);
      if (text !== this.#stale) this.#stale = undefined;
      if (current() && text !== undefined && this.#stale === undefined) this.#say(text, reply.whole(asked));
    };
    const off = reply.subscribe(read);
    read();
    await this.#settled(asked, text, mine, current).finally(off);
  }

  /** Waits until message `id` has its final state. The session ends a moment after the last word, so nothing said waits for this. */
  async #settled(id: number, text: string, mine: number, current: () => boolean): Promise<void> {
    while (current()) {
      const said = this.#state.working?.text ?? text;
      const row = await this.#with.read(id);
      if (!current()) return;
      // Read before words joined it.
      if (said !== (this.#state.working?.text ?? text)) continue;
      if (row?.status === "replied") {
        this.#continues = id;
        const notForWright = this.#state.chat === null && isNotForWright(row.reply_text);
        if (!notForWright) [this.#answeredBy, this.#newest] = [row.session_id, row.reply_text ?? ""];
        const tells = row.card === true && !this.#saidCard;
        if (tells) this.#tellsCard(row.session_id);
        // All of it, also when no feed brought it as it was written.
        this.#say(row.reply_text ?? "", true, tells ? [CARD_PRESS] : []);
        if (notForWright) return this.#notForWright(said);
        this.#voice({ t: "end", n: this.#n });
        return this.#done({ kind: "answer", text: row.reply_text ?? "" });
      }
      if (row?.status === "failed") {
        this.#voice({ t: "end", n: this.#n });
        return this.#done({ kind: "failed", text: "" });
      }
      // The message waits its turn in Chat, and the talk doesn't (D216).
      if (row?.status === "parked") return this.end(AT_A_LIMIT.test(row.detail ?? "") ? "waits" : "queued");
      if (row !== undefined) this.#saysChecking(said, row);
      await wait(this.#with.pollMs);
    }
  }

  /** Wright found that `text` wasn't meant for it. What those words cut off goes on, from the start of its sentence. */
  #notForWright(text: string): void {
    const cutOff = this.#cutOff;
    if (this.#state.waiting !== "" || cutOff === undefined) return this.#done({ kind: "not-for-wright", text, dropped: this.#readBack });
    this.#cutOff = undefined;
    this.#again = true;
    this.#reached = -1;
    this.#change({ answer: { says: cutOff.says, at: null, over: null } });
    cutOff.says.slice(cutOff.from).forEach((said, k) => this.#voice({ t: "say", n: this.#n, i: cutOff.from + k, text: said }));
    this.#voice({ t: "end", n: this.#n });
    this.#done({ kind: "answer", text: cutOff.text });
  }

  #done(last: TalkState["last"]): void {
    this.#change({ working: null, last });
    this.#next();
    this.#readCards();
    this.#waitQuiet();
  }
}

const wait = (ms: number): Promise<void> => new Promise((done) => setTimeout(done, ms));
