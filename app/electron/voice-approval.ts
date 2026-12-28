// Approving a card by voice during a talk (D243): Studio reads the card aloud, listens for the owner's phrase, waits while they
// can still stop it, and tells the kernel. The kernel decides everything that matters (`kernel/src/approvals/voice.ts`): which
// card may be, what is read, whether it still counts. This file compares the words, and keeps them here:
//
// - Every spoken turn passes `hears` before the window sees it. While a card is on, none is passed on. At any other time a turn
//   with the phrase in it is dropped, and the window is told only that.
// - Studio is silent while it listens, and begins `HUSH_MS` after its own last word. What was begun to be said before that
//   doesn't count, so nothing it reads out can answer it. A card with the phrase in its text isn't read at all.
// - Nothing happens by itself: whatever ends a talk, or goes wrong, leaves the card waiting.
import { randomUUID } from "node:crypto";
import type { ApiResult, TalkCard, TalkCards, TalkEvent } from "../src/api/contract";
import { isEnd, isHold, isStop } from "../src/shell/said";
import { hasPhrase, isPhrase, maskPhrase, phraseWords } from "./approval-phrase";

/** Between Studio's own last word and listening. */
export const HUSH_MS = 500;
/** How much longer a sentence that began in time may go on. The kernel takes the answer for 3 s more. */
const LATE_MS = 2_000;
/** How often a reading goes on after something was said over it, before Studio gives up. */
const CUTS = 3;
/** How long a sentence may take to begin or to go on, before the voice counts as broken. */
const VOICE_MS = 60_000;
/** After a voice was cut off, how long the words that did it may take. */
const CUT_MS = 6_000;
/** Longest wait for how a sent email ended, and how often it is asked. */
export const SENT_MS = 20_000;
const SENT_LOOK_MS = 500;

/** Begins like a no. None of these words can be in a phrase. */
const NO = /^(?:no|nope|wait|stop|dont|do not|cancel|not now|leave it|never mind|nevermind)\b/;
const YES = /^(?:(?:ok|okay|and|yes|yeah|yep|yup|sure|go ahead|do it|send it|send|please|right|correct) ?)+$/;
const says = (text: string, what: RegExp): boolean => what.test(phraseWords(text).join(" "));

/** `text` in sentences, with every word in its place. */
export function linesOf(text: string): string[] {
  return text.split(/(?<=[.!?…]["'”’)\]]*)\s+|\n+/u).map((s) => s.trim()).filter((s) => s !== "");
}

type Kernel = (method: "GET" | "POST", path: string, body?: Readonly<Record<string, string>>) => Promise<ApiResult<unknown>>;

export interface VoiceApprovalParts {
  readonly kernel: Kernel;
  /** The owner's phrase in its spellings, `null` for none. */
  readonly phrase: () => Promise<readonly string[] | null>;
  /** Says `lines` in Wright's voice, and answers the number the voice tells about it by; `undefined` without a talk. */
  readonly say: (lines: readonly string[]) => number | undefined;
  readonly hush: (n: number) => void;
  readonly tell: (event: TalkEvent) => void;
}

export interface VoiceApproval {
  /** Before a talk's microphone opens: reads the phrase, so no word is passed on before it is known. `fresh`: not one that was on hold. */
  begin(fresh: boolean): Promise<void>;
  /** What the window is told of `event`, or `null` for nothing. */
  hears(event: TalkEvent): TalkEvent | null;
  /** How Studio's own words (`say`) are getting on. */
  voiced(event: { readonly s: "on"; readonly n: number; readonly i: number } | { readonly s: "done" | "cut" | "failed"; readonly n: number }): void;
  /** Reads the cards the owner asked for: one card, those of one message, or all that wait. Answers when it is over; `false` when this is off. */
  cards(ask: TalkCards): Promise<boolean>;
  /** The owner's Cancel or Esc. */
  cancel(): void;
  /** The microphone closed. */
  end(): void;
  /** A card is being read, answered or sent: the window's voice waits. */
  busy(): boolean;
}

/** Why a card's turn ended early. */
class Over extends Error {
  constructor(readonly how: Extract<TalkCard, { s: "over" }>["how"], readonly text?: string) {
    super(how);
  }
}

type Heard = { readonly t: "turn"; readonly text: string } | { readonly t: "voice"; readonly s: "on" | "done" | "cut" | "failed"; readonly n: number; readonly i?: number } | { readonly t: "cancel" | "end" | "quiet" | "early" };

export function createVoiceApproval(parts: VoiceApprovalParts): VoiceApproval {
  let spellings: readonly string[] = [];
  /** A name for this talk that says nothing: the kernel counts wrong tries by it. */
  let talk = randomUUID();
  interface Run {
    readonly take: (what: Heard) => void;
    pass: string | undefined;
  }
  let running: Run | undefined;
  /** The owner is in the middle of saying something, and it began before Studio listened. */
  let speaking = false;
  let early = false;
  /** What is still being said belongs to the card that is over. */
  let tail = false;
  /** Goes up with every turn. */
  let turns = 0;

  const over = (id: number | null, how: Extract<TalkCard, { s: "over" }>["how"], text?: string): void => parts.tell({ t: "card", s: "over", id, how, ...(text === undefined ? {} : { text }) });

  /** One call, or the end of this card. */
  const ask = async <T>(method: "GET" | "POST", path: string, body?: Readonly<Record<string, string>>): Promise<T> => {
    const answer = await parts.kernel(method, path, body);
    if (answer.ok) return answer.body as T;
    const { error, message } = ("body" in answer ? answer.body : {}) as { error?: unknown; message?: unknown };
    if (error === "needs_press" || error === "too_many_tries") throw new Over("press", typeof message === "string" ? message : undefined);
    if (error === "not_waiting") throw new Over("pressed");
    if (error === "changed") throw new Over("changed");
    if (error === "off" || error === "stopped") throw new Over("off");
    throw new Over("failed");
  };

  /** What happens next, in order; `null` when nothing did for `ms`. */
  const queue = (): { take: (what: Heard) => void; next: (ms: number) => Promise<Heard | null>; clear: () => void } => {
    const waiting: Heard[] = [];
    let wake: ((what: Heard | null) => void) | undefined;
    return {
      take: (what) => (wake === undefined ? void waiting.push(what) : wake(what)),
      clear: () => void waiting.splice(0, waiting.length, ...waiting.filter((w) => w.t === "cancel" || w.t === "end")),
      next: (ms) => {
        const first = waiting.shift();
        if (first !== undefined) return Promise.resolve(first);
        return new Promise((done) => {
          const timer = setTimeout(() => wake?.(null), Math.max(0, ms));
          wake = (what) => {
            wake = undefined;
            clearTimeout(timer);
            done(what);
          };
        });
      },
    };
  };
  type Queue = ReturnType<typeof queue>;

  /** What always counts, whatever Studio is doing. */
  const mind = (what: Heard | null): void => {
    if (what?.t === "end") throw new Over("ended");
    if (what?.t === "cancel") throw new Over("kept");
    if (what?.t === "turn" && isStop(what.text)) throw new Over("kept");
    if (what?.t === "turn" && isHold(what.text)) throw new Over("hold");
    if (what?.t === "turn" && isEnd(what.text)) throw new Over("end-talk");
  };

  /** Says `lines` to the end. Only "stop", "hold on" and the owner's hands end it; anything else said over it, and it goes on. */
  const read = async (q: Queue, lines: readonly string[], show?: (at: number) => void): Promise<void> => {
    let from = 0;
    for (let cuts = 0; ; cuts += 1) {
      const n = parts.say(lines.slice(from));
      if (n === undefined) throw new Over("ended");
      show?.(from);
      const start = from;
      let cut = false;
      while (!cut) {
        const what = await q.next(VOICE_MS);
        try {
          mind(what);
        } catch (err) {
          parts.hush(n);
          throw err;
        }
        if (what === null) throw new Over("voice");
        if (what.t !== "voice" || what.n !== n) continue;
        if (what.s === "failed") throw new Over("voice");
        if (what.s === "done") return;
        if (what.s === "on") show?.((from = start + (what.i ?? 0)));
        else cut = true;
      }
      if (cuts >= CUTS) throw new Over("noise");
      // The words that cut it off come a moment later.
      for (const until = Date.now() + CUT_MS; ; ) {
        const what = await q.next(until - Date.now());
        mind(what);
        if (what === null || what.t === "turn" || what.t === "quiet" || what.t === "early") break;
      }
    }
  };

  /** One card, from its first word to the owner's answer. Answers whether it was approved. */
  const one = async (q: Queue, id: number, mine: Run, lead: string | undefined): Promise<boolean> => {
    const card = await ask<{ read: readonly string[]; ask: string; pass: string }>("POST", `/voice-approval/${id}/read`, { talk });
    mine.pass = card.pass;
    if (hasPhrase([...card.read, card.ask].join(" "), spellings)) throw new Over("press", "Your phrase is in its text, so it needs your press.");
    const lines = [...(lead === undefined ? [] : [lead]), ...card.read.flatMap(linesOf), card.ask];
    const own = new Set(phraseWords(lines.join(" ")));
    await read(q, lines, (at) => parts.tell({ t: "card", s: "reading", id, now: lines[at] ?? "", rest: lines.slice(at + 1).join(" ") }));
    for (let again: "yes" | "wrong" | undefined; ; ) {
      const { heard, yes } = await answer(q, id, card, own, again);
      const next = await ask<{ next: "stopping"; stop_ms: number } | { next: "again" | "waiting" }>("POST", `/voice-approval/${id}/heard`, { pass: card.pass, heard });
      if (next.next === "stopping") {
        const until = Date.now() + next.stop_ms + 100;
        parts.tell({ t: "card", s: "stopping", id, until: until - 100 });
        const n = parts.say(["Got it. Five seconds."]);
        try {
          for (;;) {
            const left = until - Date.now();
            if (left <= 0) break;
            const what = await q.next(left);
            mind(what);
            if (what?.t === "turn" && says(what.text, NO)) throw new Over("kept");
          }
        } catch (err) {
          if (n !== undefined) parts.hush(n);
          throw err;
        }
        await ask("POST", `/voice-approval/${id}/finish`, { pass: card.pass });
        mine.pass = undefined;
        return true;
      }
      if (heard === "none") throw new Over("quiet");
      if (next.next === "waiting") throw new Over("wrong");
      again = yes ? "yes" : "wrong";
      parts.tell({ t: "card", s: "again", id, why: again });
      await read(q, [again === "yes" ? "Yes isn't enough. Say your approval phrase. One more try." : "That wasn't your phrase. One more try."]);
    }
  };

  /** Listens for the phrase. */
  const answer = async (q: Queue, id: number, card: { readonly ask: string; readonly pass: string }, own: ReadonlySet<string>, again: "yes" | "wrong" | "early" | undefined): Promise<{ readonly heard: "matched" | "not_matched" | "none"; readonly yes: boolean }> => {
    for (const from = Date.now() + HUSH_MS; from > Date.now(); ) mind(await q.next(from - Date.now()));
    const { listen_ms } = await ask<{ listen_ms: number }>("POST", `/voice-approval/${id}/listen`, { pass: card.pass });
    q.clear();
    early = speaking;
    const until = Date.now() + listen_ms;
    const show = (why = again): void => parts.tell({ t: "card", s: "listening", id, ask: card.ask, until, ...(why === undefined ? {} : { again: why }) });
    show();
    for (;;) {
      const now = Date.now();
      // Somebody who began in time may finish.
      const last = speaking && !early ? until + LATE_MS : until;
      if (now >= last) return { heard: "none", yes: false };
      const what = await q.next(Math.min(last - now, 250));
      mind(what);
      if (what?.t === "early") show("early");
      if (what?.t !== "turn" || phraseWords(what.text).length === 0) continue;
      if (isPhrase(what.text, spellings)) return { heard: "matched", yes: false };
      if (says(what.text, NO)) throw new Over("no");
      // What Studio has just read, coming back late. It never holds the phrase.
      if (phraseWords(what.text).every((w) => own.has(w))) continue;
      return { heard: "not_matched", yes: says(what.text, YES) };
    }
  };

  /** What became of an approved email: sent, or the card that carries on from it, which is Gmail's own question. */
  const sent = async (q: Queue, id: number): Promise<number | null> => {
    parts.tell({ t: "card", s: "sending", id });
    for (const until = Date.now() + SENT_MS; Date.now() < until; ) {
      const { email, outcome, next } = await ask<{ email: boolean; outcome: string | null; next: number | null }>("GET", `/voice-approval/${id}/result`);
      if (!email) break;
      if (outcome === "service_asks" && next !== null) return next;
      if (outcome !== null) {
        over(id, outcome === "sent" ? "sent" : "unsent");
        parts.say([outcome === "sent" ? "Sent." : "It wasn't confirmed. The card says why."]);
        return null;
      }
      const what = await q.next(SENT_LOOK_MS);
      if (what?.t === "end") throw new Over("ended");
    }
    over(id, "approved");
    return null;
  };

  /** What Studio says when a card is left waiting. */
  const LEFT: Partial<Record<Over["how"], string>> = {
    kept: "OK. The card stays in Approvals.",
    no: "OK. The card stays in Approvals.",
    quiet: "Nobody answered, so nothing was done. The card stays in Approvals.",
    wrong: "Not approved. The card needs your press.",
    changed: "The card changed while I read it, so nothing was done.",
    noise: "Something keeps cutting in, so this one needs your press.",
    failed: "Something went wrong, so nothing was done. The card stays in Approvals.",
  };

  /** After these the next card is read: the owner has settled this one, or can't by voice. */
  const NEXT: ReadonlySet<string> = new Set(["no", "press", "pressed", "changed"] satisfies Over["how"][]);

  /** Goes through `ids`, and every card that carries on from one of them. */
  const through = async (q: Queue, ids: readonly number[], mine: Run): Promise<void> => {
    let lead: string | undefined;
    for (const [at, first] of ids.entries()) {
      for (let id: number | null = first; id !== null; ) {
        try {
          id = (await one(q, id, mine, lead)) ? await sent(q, id) : null;
          lead = undefined;
        } catch (err) {
          const why: Over = err instanceof Over ? err : new Over("failed");
          const pass = mine.pass;
          mine.pass = undefined;
          if (pass !== undefined) void parts.kernel("POST", `/voice-approval/${id}/stop`, { pass }).catch(() => undefined);
          over(id, why.how, why.text);
          const aloud = why.how === "press" ? why.text : LEFT[why.how];
          if (!NEXT.has(why.how) || at === ids.length - 1) return void (aloud === undefined || parts.say([aloud]));
          lead = aloud;
          id = null;
        }
      }
    }
  };

  return {
    async begin(fresh) {
      if (fresh) talk = randomUUID();
      speaking = early = tail = false;
      spellings = (await parts.phrase().catch(() => null)) ?? [];
    },
    hears(event) {
      switch (event.t) {
        case "live":
          speaking = event.text !== "";
          if (tail) return null;
          if (running === undefined) return spellings.length === 0 ? event : { t: "live", text: maskPhrase(event.text, spellings) };
          // Heard as it is said, so it counts at once.
          if (isStop(event.text)) running.take({ t: "turn", text: event.text });
          return null;
        case "noise":
        case "turn": {
          const [late, rest] = [early, tail];
          speaking = early = tail = false;
          turns += 1;
          if (rest) return null;
          const text = "text" in event ? event.text : undefined;
          if (running === undefined) return text !== undefined && hasPhrase(text, spellings) ? { t: "kept-back" } : event;
          running.take(text === undefined ? { t: "quiet" } : late && !isStop(text) ? { t: "early" } : { t: "turn", text });
          return null;
        }
        case "about":
        case "thinking":
          return running === undefined && !tail ? event : null;
        default:
          return event;
      }
    },
    voiced: (event) => running?.take({ t: "voice", ...event }),
    async cards(ask) {
      if (running !== undefined) return true;
      if (spellings.length === 0) return false;
      const q = queue();
      const before = turns;
      const mine: Run = { take: q.take, pass: undefined };
      const query = "message" in ask ? `?message=${ask.message}` : "";
      const list = await parts.kernel("GET", `/voice-approval/cards${query}`).catch(() => null);
      // The owner said something else meanwhile, and that goes first.
      if (list?.ok !== true) return false;
      if (running !== undefined || speaking || turns !== before) return true;
      const all = (list.body as { cards: readonly { id: number; voice: boolean; reason?: string; message?: string }[] }).cards;
      const wanted = "card" in ask ? all.filter((c) => c.id === ask.card) : all;
      if (all.some((c) => c.reason === "off" || c.reason === "stopped")) return false;
      const can = wanted.filter((c) => c.voice).map((c) => c.id);
      const asked = "message" in ask;
      const press = wanted.find((c) => !c.voice);
      if (can.length === 0) {
        // A card of the owner's own request: why voice can't answer it.
        if (asked && press !== undefined && press.reason === "needs_press") {
          over(press.id, "press", press.message);
          if (press.message !== undefined) parts.say([press.message]);
        } else if (!asked) {
          over(null, "none");
          parts.say(["No card can be approved by voice now."]);
        }
        return true;
      }
      running = mine;
      try {
        await through(q, can, mine);
      } finally {
        running = undefined;
        tail = speaking;
      }
      return true;
    },
    cancel: () => running?.take({ t: "cancel" }),
    end() {
      running?.take({ t: "end" });
      speaking = early = tail = false;
    },
    busy: () => running !== undefined,
  };
}
