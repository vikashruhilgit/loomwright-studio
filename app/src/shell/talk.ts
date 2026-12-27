// A talk with Wright (D216, D221): what happens to the words the Mac heard. The main process holds the microphone
// (`electron/talk.ts`); this file decides what is sent, when, and when a talk ends. No React here.
//
// - Words go to Wright as a normal message in its chat, marked `spoken`, so the kernel lets its answer only look and open
//   screens. The first one starts a fresh conversation; the rest of the talk continues it.
// - One question at a time: what is said while Wright works waits, joined together, and goes when the answer is in.
// - "Stop" is Studio's own word. It acts on the words as they are heard, stops the answer, and is never sent on. After it
//   Studio does nothing until the owner speaks again.
// - Words approve nothing: there is no path from here to a card.
// - Words that couldn't be sent wait in Chat's message box. Nothing heard is written to disk here.
import type { AskPlace, AskResponse, BrainMessage, StudioBridge, TalkEnd, TalkEvent, TalkStart } from "../api/contract";
import { askBodyOf } from "../screens/chat/continuity";
import { WRIGHT, write } from "../screens/chat/model";

/** A talk nobody speaks in ends after this long. Time while Wright works doesn't count. */
export const QUIET_MS = 2 * 60_000;
const RETRY_MS = [2_000, 5_000] as const;
const POLL_MS = 700;
/** How long a "stop" said before Wright's session began keeps trying to stop it. */
const STOP_TRIES = 40;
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

/** What Wright answers when the words weren't for it: `NOT_FOR_WRIGHT` in `kernel/src/brain/spoken.ts` (a test compares them). */
export const NOT_FOR_WRIGHT = "[not for me]";
export const isNotForWright = (reply: string | null): boolean => reply?.trim() === NOT_FOR_WRIGHT;

/** Why there is no talk: it couldn't start, or it ended without the owner's press. */
export type TalkProblem = Exclude<TalkStart, "started" | "ask"> | Exclude<TalkEnd, "stopped"> | "quiet" | "killed" | "unsent" | "waits";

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

const OFF: TalkState = Object.freeze({ phase: "off", level: 0, live: "", thinking: false, working: null, waiting: "", retrying: false, last: null, problem: null, asking: false });

export interface TalkParts {
  readonly api: StudioBridge;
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
  /** Bumped by "stop": the question it stopped is no longer waited for. */
  #question = 0;
  /** The last message of this talk that Wright answered. */
  #continues: number | undefined;
  /** Questions "stop" ended before the kernel had answered with their id. */
  readonly #stopped = new Set<number>();
  /** A question is on its way to the kernel, so it isn't known yet whether it arrived. */
  #sending = false;
  /** This turn already stopped Wright. */
  #stoppedThisTurn = false;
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
    if (this.#state.phase === "on" && this.#state.working === null) this.#quiet = setTimeout(() => this.end("quiet"), QUIET_MS);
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
        const rest = afterStop(event.text);
        const stopped = rest !== event.text.trim();
        if (stopped && !this.#stoppedThisTurn) this.#halt();
        this.#stoppedThisTurn = false;
        this.#change({ live: "", thinking: false, waiting: [this.#state.waiting, rest].filter((w) => w !== "").join(" ") });
        this.#next();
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
    if (working !== null && working.id === null) this.#stopped.add(this.#question);
    this.#question += 1;
    this.#change({ working: null, waiting: "", retrying: false, last: { kind: "stopped" } });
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
    this.#change({ working: { text, id: null }, waiting: "", last: null });
    const talk = this.#talk;
    const mine = (this.#question += 1);
    const current = (): boolean => talk === this.#talk && mine === this.#question;
    void this.#ask(text, talk, mine, current).catch(() => {
      if (current()) this.#done({ kind: "failed", text: "" });
    });
  }

  async #ask(text: string, talk: number, mine: number, current: () => boolean): Promise<void> {
    const place = this.#parts.place();
    let id: number | undefined;
    for (let attempt = 0; id === undefined; attempt += 1) {
      const body = askBodyOf({ text: text.slice(0, MAX_ASK), agent: WRIGHT, spoken: true, ...(this.#continues === undefined ? {} : { continues: this.#continues }), ...(place === undefined ? {} : { place }) });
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
    while (current()) {
      const row = await this.#read(id);
      if (!current()) return;
      if (row?.status === "replied") {
        this.#continues = id;
        return this.#done(isNotForWright(row.reply_text) ? { kind: "not-for-wright", text } : { kind: "answer", text: row.reply_text ?? "" });
      }
      if (row?.status === "failed") return this.#done({ kind: "failed", text: "" });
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
