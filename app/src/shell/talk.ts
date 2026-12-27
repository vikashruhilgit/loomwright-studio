// A talk with Wright (D216, D221): what happens to the words the Mac heard. The main process holds the microphone
// (`electron/talk.ts`); this file decides what is sent, when, and when a talk ends. No React here.
//
// - Words go to Wright as a normal message in its chat, marked `spoken`, so the kernel holds each change its answer
//   tries until the owner's yes (D232). The first one starts a fresh conversation; the rest of the talk continues it.
// - One question at a time: what is said while Wright works waits, joined together, and goes when the answer is in.
// - An answer is spoken a sentence at a time, as soon as each is whole (`spoken.ts`), while Wright still writes the rest. The
//   helper that listens makes the sound (`electron/talk.ts`), and ends it by itself when the owner speaks over it.
// - "Stop" is Studio's own word. It acts on the words as they are heard, stops the answer and the voice, and is never sent on.
//   After it Studio does nothing until the owner speaks again.
// - Words approve nothing: there is no path from here to a card. A yes to a change Wright read back is a message like any
//   other; this file only adds `heard`, that the voice had come to the end of that answer. The kernel decides the rest.
// - Words that couldn't be sent wait in Chat's message box. Nothing heard is written to disk here.
import type { AskPlace, AskResponse, BrainMessage, StudioBridge, TalkEnd, TalkEvent, TalkSpeak, TalkStart } from "../api/contract";
import { askBodyOf } from "../screens/chat/continuity";
import { WRIGHT, write } from "../screens/chat/model";
import { NOT_FOR_WRIGHT, sentencesOf } from "./spoken";

export { NOT_FOR_WRIGHT };

/** A talk nobody speaks in ends after this long. Time while Wright works or speaks doesn't count. */
export const QUIET_MS = 2 * 60_000;
const RETRY_MS = [2_000, 5_000] as const;
/** How often a message's row is read: the kernel is on this Mac. */
const POLL_MS = 250;
/** How long a "stop" said before Wright's session began keeps trying to stop it. */
const STOP_TRIES = 120;
const MAX_ASK = 8_000;

// ---- "stop" --------------------------------------------------------------------------------------

/** What can stand around "stop" without making it anything else. */
const AROUND = new Set("stop stopp please okay ok wright right now it that this talking speaking there no wait enough hey just can you could dont do not thanks thank".split(" "));
const wordsOf = (text: string): string[] => text.toLowerCase().replace(/['’]/g, "").match(/[\p{L}\p{N}]+/gu) ?? [];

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

// ---- the talk -------------------------------------------------------------------------------------

export const isNotForWright = (reply: string | null): boolean => reply?.trim() === NOT_FOR_WRIGHT;

/** Why there is no talk: it couldn't start, or it ended without the owner's press. */
export type TalkProblem = Exclude<TalkStart, "started" | "ask"> | Exclude<TalkEnd, "stopped"> | "quiet" | "killed" | "unsent" | "waits";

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
  readonly phase: "off" | "starting" | "on";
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
  /** What the last turn came to. */
  readonly last: { readonly kind: "answer" | "not-for-wright" | "failed"; readonly text: string } | { readonly kind: "stopped" } | null;
  readonly problem: TalkProblem | null;
  /** The first-use panel is up: macOS hasn't been asked yet. */
  readonly asking: boolean;
}

const OFF: TalkState = Object.freeze({ phase: "off", level: 0, live: "", thinking: false, working: null, answer: null, waiting: "", retrying: false, last: null, problem: null, asking: false });

export interface TalkParts {
  readonly api: StudioBridge;
  /** What Wright has written so far of its answer to a message (the live store). */
  readonly reply: { text(id: number): string | undefined; whole(id: number): boolean; subscribe(listener: () => void): () => void };
  /** What the owner has open now. */
  readonly place: () => AskPlace | undefined;
  /** Puts words that couldn't be sent in Wright's message box, after what is already there. */
  readonly keep: (words: string) => void;
}

export class Talk {
  #state: TalkState = OFF;
  readonly #listeners = new Set<() => void>();
  readonly #parts: TalkParts;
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
  /** This turn already stopped Wright. */
  #stoppedThisTurn = false;
  /** The last sentence of the newest answer that the voice has begun. */
  #reached = -1;
  /** How many sentences that answer had when the owner, having heard them all, said what waits now. */
  #heardAll: number | undefined;
  /** The sentences of the block of text being written that the voice has been given. */
  #given: readonly string[] = [];
  #quiet: ReturnType<typeof setTimeout> | undefined;
  #off: (() => void) | undefined;

  constructor(parts: TalkParts) {
    this.#parts = parts;
  }

  readonly snapshot = (): TalkState => this.#state;
  readonly subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => void this.#listeners.delete(listener);
  };

  /** The owner pressed Start talk. Before macOS was ever asked, the first-use panel comes first. */
  async start(): Promise<void> {
    const bridge = this.#parts.api.talk;
    if (this.#state.phase !== "off" || bridge === undefined) return;
    const mine = (this.#talk += 1);
    this.#set({ ...OFF, phase: "starting" });
    this.#off ??= bridge.onEvent((event) => this.#heard(event));
    const answer = await bridge.start().catch(() => "unknown" as const);
    if (mine !== this.#talk || answer === "started") return;
    this.#talk += 1;
    this.#set(answer === "ask" ? { ...OFF, asking: true } : { ...OFF, problem: answer });
  }

  /** Continue in the first-use panel: macOS asks, and a yes starts the talk. */
  async allow(): Promise<void> {
    this.#set(OFF);
    const answer = await this.#parts.api.microphone?.ask().catch(() => "unknown" as const);
    // Not answered: nothing changed, and the next press shows the panel again.
    if (answer !== "ask") await this.start();
  }

  /** ⌘J, the title bar's button and Wright: one press starts, the next ends. */
  toggle(): void {
    if (this.#state.phase === "off") void this.start();
    else this.stop();
  }

  /** The owner pressed End talk. The microphone closes at once; an answer being written goes on in Chat. */
  stop(): void {
    this.#end(null);
  }

  /** Ends the talk without the owner's press. */
  end(why: TalkProblem): void {
    if (this.#state.phase !== "off") this.#end(why);
  }

  dismiss(): void {
    if (this.#state.problem !== null || this.#state.asking) this.#set({ ...this.#state, problem: null, asking: false });
  }

  #end(problem: TalkProblem | null): void {
    if (this.#state.phase === "off") return;
    void this.#parts.api.talk?.stop().catch(() => undefined);
    const { waiting, working } = this.#state;
    // A question the kernel never took is kept too; one still on its way is settled where it was sent.
    const unsent = [working !== null && working.id === null && !this.#sending ? working.text : "", waiting].filter((w) => w !== "").join(" ");
    this.#talk += 1;
    this.#question += 1;
    this.#continues = undefined;
    this.#heardAll = undefined;
    this.#stoppedThisTurn = false;
    this.#sending = false;
    clearTimeout(this.#quiet);
    this.#set({ ...OFF, problem });
    if (unsent !== "") this.#parts.keep(unsent);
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
    if (this.#state.phase === "on" && this.#state.working === null && !this.#speaking()) this.#quiet = setTimeout(() => this.end("quiet"), QUIET_MS);
  }

  #speaking(): boolean {
    const { answer } = this.#state;
    return answer !== null && answer.at !== null && answer.over === null;
  }

  #voice(part: TalkSpeak): void {
    void this.#parts.api.talk?.speak(part).catch(() => undefined);
  }

  /** Gives the voice what is new and whole in `text`, the answer to question `mine` so far. `whole`: no more of this text comes. */
  #say(mine: number, text: string, whole: boolean): void {
    const answer = this.#state.answer ?? { says: [], at: null, over: null };
    const sentences = sentencesOf(text, whole);
    // After a tool call Wright starts a new text, and what it said before it has been said.
    if (this.#given.some((s, i) => s !== sentences[i])) this.#given = [];
    const fresh = sentences.slice(this.#given.length);
    if (fresh.length === 0) return;
    this.#given = sentences;
    fresh.forEach((text, k) => this.#voice({ t: "say", n: mine, i: answer.says.length + k, text }));
    this.#change({ answer: { ...answer, says: [...answer.says, ...fresh] } });
  }

  #heard(event: TalkEvent): void {
    if (this.#state.phase === "off") return;
    switch (event.t) {
      case "ready":
        this.#change({ phase: "on" });
        break;
      case "level":
        this.#change({ level: event.n });
        return;
      case "thinking":
        this.#change({ thinking: true });
        return;
      case "live":
        // "Stop" is acted on, not shown as words on their way to Wright.
        this.#change({ live: isStop(event.text) ? "" : event.text, thinking: false });
        if (!this.#stoppedThisTurn && isStop(event.text)) {
          this.#stoppedThisTurn = true;
          this.#halt();
        }
        break;
      case "noise":
        this.#stoppedThisTurn = false;
        this.#change({ live: "", thinking: false });
        return;
      case "turn": {
        const said = afterStop(event.text);
        // Heard as "stop" at first and settled as another word or two ("Top."): still only "stop".
        const rest = this.#stoppedThisTurn && wordsOf(said).length < 3 && !wordsOf(event.text).includes("stop") ? "" : said;
        const stopped = rest !== event.text.trim();
        if (stopped && !this.#stoppedThisTurn) this.#halt();
        const { answer, waiting } = this.#state;
        const whole = answer !== null && answer.says.length > 0 && (answer.over === "done" || (answer.over !== "failed" && this.#reached === answer.says.length - 1));
        this.#heardAll = rest !== "" && waiting === "" && !stopped && whole ? answer.says.length : undefined;
        // It speaks over nobody: whatever is still to be said of an earlier answer is in Chat.
        if (rest !== "") this.#voice({ t: "hush", n: this.#question });
        this.#stoppedThisTurn = false;
        this.#change({ live: "", thinking: false, waiting: [this.#state.waiting, rest].filter((w) => w !== "").join(" ") });
        this.#next();
        break;
      }
      case "voice": {
        const { answer } = this.#state;
        if (event.n !== this.#question || answer === null) return;
        if (event.s === "on") this.#reached = event.i;
        this.#change({ answer: event.s === "on" ? { ...answer, at: event.i, over: null } : { ...answer, at: null, over: event.s } });
        break;
      }
      case "ended":
        // The main process has closed the microphone already.
        this.#end(event.why === "stopped" ? null : event.why);
        return;
    }
    this.#waitQuiet();
  }

  /** "Stop": the answer ends, what was waiting is dropped, and nothing is sent. */
  #halt(): void {
    const { working } = this.#state;
    // The sound first. The helper has usually ended it already.
    this.#voice({ t: "hush", n: this.#question });
    if (working !== null && working.id === null) this.#stopped.add(this.#question);
    this.#question += 1;
    this.#heardAll = undefined;
    this.#change({ working: null, answer: null, waiting: "", retrying: false, last: { kind: "stopped" } });
    if (working !== null && working.id !== null) void this.#stopAnswer(working.id);
  }

  async #stopAnswer(id: number): Promise<void> {
    for (let i = 0; i < STOP_TRIES; i += 1) {
      const row = await this.#read(id);
      if (row !== undefined && row.status !== "queued" && row.status !== "running" && row.status !== "parked") return;
      if (row?.session_id != null) {
        const done = await write(this.#parts.api, "/sessions/:id/stop", { id: row.session_id }, undefined, [`thread:${WRIGHT}`]);
        if (done.ok) return;
      }
      await wait(POLL_MS);
    }
  }

  async #read(id: number): Promise<BrainMessage | undefined> {
    const got = await this.#parts.api.request<BrainMessage>({ method: "GET", path: "/messages/:id", params: { id } }).catch(() => undefined);
    return got?.ok === true ? got.body : undefined;
  }

  /** Sends what waits, unless Wright is still answering. */
  #next(): void {
    const text = this.#state.waiting;
    if (this.#state.phase !== "on" || this.#state.working !== null || text === "") return;
    const { answer, last } = this.#state;
    const heard = last?.kind === "answer" && this.#heardAll !== undefined && answer?.says.length === this.#heardAll;
    this.#heardAll = undefined;
    this.#reached = -1;
    this.#given = [];
    this.#change({ working: { text, id: null }, answer: null, waiting: "", last: null });
    const talk = this.#talk;
    const mine = (this.#question += 1);
    const current = (): boolean => talk === this.#talk && mine === this.#question;
    void this.#ask(text, heard, talk, mine, current).catch(() => {
      if (current()) this.#done({ kind: "failed", text: "" });
    });
  }

  async #ask(text: string, heard: boolean, talk: number, mine: number, current: () => boolean): Promise<void> {
    const place = this.#parts.place();
    let id: number | undefined;
    for (let attempt = 0; id === undefined; attempt += 1) {
      const body = askBodyOf({ text: text.slice(0, MAX_ASK), agent: WRIGHT, spoken: true, ...(this.#continues === undefined ? {} : { continues: this.#continues, ...(heard ? { heard: true as const } : {}) }), ...(place === undefined ? {} : { place }) });
      this.#sending = true;
      const sent = await write<AskResponse>(this.#parts.api, "/ask", undefined, body, [`thread:${WRIGHT}`, "messages"]);
      if (current()) this.#sending = false;
      if (sent.ok) {
        id = sent.body.message_id;
        if (current()) break;
        // "Stop", or the end of the talk, came while it was on its way. Only "stop" ends the answer.
        if (this.#stopped.delete(mine)) void this.#stopAnswer(id);
        return;
      }
      if (!current()) {
        if (!this.#stopped.delete(mine) && talk !== this.#talk) this.#parts.keep(text);
        return;
      }
      const why = (sent.body as { readonly error?: unknown } | undefined)?.error;
      if ((why === "continues_invalid" || why === "history_too_large") && this.#continues !== undefined) {
        this.#continues = undefined;
        continue;
      }
      const pause = why === undefined ? RETRY_MS[attempt] : undefined;
      if (pause === undefined) return this.end(why === "kill_switch_engaged" ? "killed" : "unsent");
      this.#change({ retrying: true });
      await wait(pause);
      if (!current()) return;
    }
    this.#change({ working: { text, id }, retrying: false });
    const { reply } = this.#parts;
    const asked = id;
    const read = (): void => {
      const text = reply.text(asked);
      if (current() && text !== undefined) this.#say(mine, text, reply.whole(asked));
    };
    const off = reply.subscribe(read);
    read();
    await this.#settled(asked, text, mine, current).finally(off);
  }

  /** Waits until message `id` has its final state. The session ends a moment after the last word, so nothing said waits for this. */
  async #settled(id: number, text: string, mine: number, current: () => boolean): Promise<void> {
    while (current()) {
      const row = await this.#read(id);
      if (!current()) return;
      if (row?.status === "replied") {
        this.#continues = id;
        // All of it, also when no feed brought it as it was written.
        this.#say(mine, row.reply_text ?? "", true);
        this.#voice({ t: "end", n: mine });
        return this.#done(isNotForWright(row.reply_text) ? { kind: "not-for-wright", text } : { kind: "answer", text: row.reply_text ?? "" });
      }
      if (row?.status === "failed") {
        this.#voice({ t: "end", n: mine });
        return this.#done({ kind: "failed", text: "" });
      }
      // A limit: the message waits its turn in Chat, and the talk doesn't (D216).
      if (row?.status === "parked") return this.end("waits");
      await wait(POLL_MS);
    }
  }

  #done(last: TalkState["last"]): void {
    this.#change({ working: null, last });
    this.#next();
    this.#waitQuiet();
  }
}

const wait = (ms: number): Promise<void> => new Promise((done) => setTimeout(done, ms));
