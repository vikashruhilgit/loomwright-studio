// Approving a card by voice during a talk (D243): Studio reads the card aloud, listens for the owner's phrase, waits while they
// can still stop it, and tells the kernel. The kernel decides everything that matters (`kernel/src/approvals/voice.ts`): which
// card may be, what is read, whether it still counts. This file compares the words, and keeps them here:
//
// - Every spoken turn passes `hears` before the window sees it. While a card is on, none is passed on. At any other time a turn
//   with the phrase in it is dropped, and the window is told only that.
// - Studio is silent while it listens, and begins `HUSH_MS` after its own last word. What was begun to be said before that
//   doesn't count, so nothing it reads out can answer it. A card with the phrase in its text isn't read at all.
// - An email goes out only after the listening helper says that it heard everything in the 5 seconds.
// - Nothing happens by itself: whatever ends a talk, or goes wrong, leaves the card waiting.
import { randomUUID } from "node:crypto";
import type { ApiResult, TalkCard, TalkCards, TalkEvent } from "../src/api/contract";
import { isEnd, isHold, isStop } from "../src/shell/said";
import { hasPhrase, isPhrase, isPiece, maskPhrase, near, phraseWords } from "./approval-phrase";
import type { PhraseRead } from "./approval-phrase";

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
/** How long what the owner says is still written down after the 5 seconds, and how long somebody still speaking may go on. The kernel takes the end for 5 s more. */
export const AFTER_MS = 1_500;
const SPEAKING_MS = 4_000;
/** The helper is asked whether it heard everything this long before that is over. */
const ASK_MS = 500;
/** Studio's own line, coming back, is heard while it is said. A turn that begins this long after it is somebody else's, whatever the Mac wrote. */
const ECHO_MS = 500;
/** The phrase alone, unchanged for this long, counts though the Mac still waits for more words. */
export const STILL_MS = 1_000;
/** Turns this close together may be one phrase, said with a pause in it. */
const TOGETHER_MS = 10_000;
/** The Keychain answers at once unless macOS asks the owner. When the window says so, and when the wait is over. */
export const KEYCHAIN_SAY_MS = 1_500;
export const KEYCHAIN_MS = 120_000;
/** Longest wait for the phrase while approving by voice is off: then it is only kept back if it can be. */
const OFF_WAIT_MS = 2_000;
/** Longest wait for somebody who is speaking before a card is read. */
const POLITE_MS = 8_000;

/** Begins like a no. None of these words can be in a phrase. */
const NO = /^(?:no|nope|wait|stop|dont|do not|cancel|not now|leave it|never mind|nevermind)\b/;
/** Anywhere in what is said while an approved card can still be stopped, these stop it at once. */
const OBJECTS = /\b(?:no|nope|nah|stop|dont|do not|not|wait|cancel|abort|wrong|never)\b/;
const YES = /^(?:(?:ok|okay|and|yes|yeah|yep|yup|sure|go ahead|do it|send it|send|please|right|correct) ?)+$/;
const says = (text: string, what: RegExp): boolean => what.test(phraseWords(text).join(" "));

/** Said once the phrase matched, and after a try that wasn't it. */
const GOT_IT = "Got it. Five seconds.";
const AGAIN = { yes: "Yes isn't enough. Say your approval phrase. One more try.", wrong: "That wasn't your phrase. One more try." } as const;

/** `text` in sentences, with every word in its place. */
export function linesOf(text: string): string[] {
  return text.split(/(?<=[.!?…]["'”’)\]]*)\s+|\n+/u).map((s) => s.trim()).filter((s) => s !== "");
}

type Kernel = (method: "GET" | "POST", path: string, body?: Readonly<Record<string, string>>) => Promise<ApiResult<unknown>>;

export interface VoiceApprovalParts {
  readonly kernel: Kernel;
  /** The owner's phrase. It may wait for the owner, whom macOS asks for the Keychain. */
  readonly phrase: () => Promise<PhraseRead>;
  /** Says `lines` in Wright's voice, and answers the number the voice tells about it by; `undefined` without a talk. */
  readonly say: (lines: readonly string[]) => number | undefined;
  readonly hush: (n: number) => void;
  /** Asks the helper to notice, and then to tell, whether it hears everything. */
  readonly watch: (t: "watch" | "watched", n: number) => void;
  readonly tell: (event: TalkEvent) => void;
}

export interface VoiceApproval {
  /**
   * Before a talk's microphone opens: reads the phrase, so no word is passed on before it is known. `fresh`: not one that was
   * on hold. `"phrase"`: approving by voice is on and the phrase can't be read, so the talk may not begin: it could be said
   * aloud, and Studio couldn't keep it from Wright.
   */
  begin(fresh: boolean): Promise<"phrase" | null>;
  /** The owner picked this phrase, or turned approving by voice on with it. */
  use(spellings: readonly string[]): void;
  /** What the window is told of `event`, or `null` for nothing. */
  hears(event: TalkEvent): TalkEvent | null;
  /** How Studio's own words (`say`) are getting on. */
  voiced(event: { readonly s: "on"; readonly n: number; readonly i: number } | { readonly s: "done" | "cut" | "failed"; readonly n: number }): void;
  /** The helper heard everything since it was asked to notice, or didn't. */
  watched(answer: { readonly n: number; readonly ok: boolean }): void;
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

type Heard = { readonly t: "live" | "turn"; readonly text: string } | { readonly t: "voice"; readonly s: "on" | "done" | "cut" | "failed"; readonly n: number; readonly i?: number } | { readonly t: "watched"; readonly n: number; readonly ok: boolean } | { readonly t: "cancel" | "end" | "quiet" | "early" };

export function createVoiceApproval(parts: VoiceApprovalParts): VoiceApproval {
  let spellings: readonly string[] = [];
  /** A name for this talk that says nothing: the kernel counts wrong tries by it. */
  let talk = randomUUID();
  interface Run {
    readonly take: (what: Heard) => void;
    pass: string | undefined;
    id: number | undefined;
    /** The owner's yes is with the kernel, or may be: from here on Studio never says that nothing was done. */
    approved: boolean;
    /** It only waits to hear how an email went, so the owner's words go where they always do. */
    waits: boolean;
    /** The talk ended under it. */
    ended: boolean;
  }
  let running: Run | undefined;
  /** The owner is in the middle of saying something, and it began before Studio listened. */
  let speaking = false;
  let early = false;
  /** What is still being said belongs to the card that is over. */
  let tail = false;
  /** Goes up with every turn that is passed on. */
  let turns = 0;
  /** The last of those, for a phrase said in two of them. */
  let recent: { readonly at: number; readonly text: string }[] = [];
  let begins = 0;
  let watches = 0;

  const over = (id: number | null, how: Extract<TalkCard, { s: "over" }>["how"], text?: string): void => parts.tell({ t: "card", s: "over", id, how, ...(text === undefined ? {} : { text }) });

  /** One call, or the end of this card. */
  const ask = async <T>(mine: Run, path: string, body: Readonly<Record<string, string>>): Promise<T> => {
    const answer = await parts.kernel("POST", path, body);
    if (mine.ended) throw new Over("ended");
    if (answer.ok) return answer.body as T;
    throw refused(answer);
  };
  const refused = (answer: Extract<ApiResult<unknown>, { ok: false }>): Over => {
    const { error, message } = ("body" in answer ? answer.body : {}) as { error?: unknown; message?: unknown };
    if (error === "needs_press" || error === "too_many_tries") return new Over("press", typeof message === "string" ? message : undefined);
    if (error === "not_waiting") return new Over("pressed");
    if (error === "changed") return new Over("changed");
    if (error === "off" || error === "stopped") return new Over("off");
    return new Over("failed");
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
    if ((what?.t === "turn" || what?.t === "live") && isStop(what.text)) throw new Over("kept");
    if (what?.t === "turn" && isHold(what.text)) throw new Over("hold");
    if (what?.t === "turn" && isEnd(what.text)) throw new Over("end-talk");
  };

  /** Says `lines` to the end. Only "stop", "hold on" and the owner's hands end it; anything else said over it, and it goes on. */
  const read = async (q: Queue, mine: Run, lines: readonly string[], show?: (at: number) => void): Promise<void> => {
    let from = 0;
    for (let cuts = 0; ; cuts += 1) {
      const n = mine.ended ? undefined : parts.say(lines.slice(from));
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

  /** What was said after the phrase, less Studio's own line coming back and the phrase itself. */
  const objection = (text: string, echo: boolean): string => {
    const own = echo ? phraseWords(`${GOT_IT} 5`) : [];
    const left = phraseWords(text).filter((w) => !own.some((o) => near(o, w)));
    const same = spellings.some((s) => {
      const phrase = phraseWords(s).filter((w) => !own.some((o) => near(o, w))).join("");
      let rest = left.join("");
      while (phrase !== "" && rest.startsWith(phrase)) rest = rest.slice(phrase.length);
      return phrase.startsWith(rest);
    });
    return same ? "" : left.join(" ");
  };

  /**
   * The time to stop it. Any word counts, also one that is still being said: a noise then costs an approval, never an email
   * the owner didn't want. What was begun in time is written down a moment later, so that moment is waited for. Hearing nothing
   * isn't enough: the helper must say that it heard everything, or the card stays.
   */
  const stoppable = async (q: Queue, until: number, line: number | undefined): Promise<void> => {
    let [open, echo] = [speaking, true];
    let over: number | undefined;
    const watch = (watches += 1);
    parts.watch("watch", watch);
    let [asked, sure] = [false, false];
    for (let doubt = false; ; ) {
      const now = Date.now();
      if (!asked && now >= until + AFTER_MS - ASK_MS) {
        asked = true;
        parts.watch("watched", watch);
      }
      if (now >= until + SPEAKING_MS) throw new Over(doubt ? "kept" : "deaf");
      if (now >= until + AFTER_MS && !speaking && sure) {
        if (doubt) throw new Over("kept");
        return;
      }
      const what = await q.next(Math.min(until + SPEAKING_MS - now, 100));
      mind(what);
      if (what?.t === "watched" && what.n === watch) {
        if (!what.ok) throw new Over("deaf");
        sure = true;
      }
      if (what?.t === "voice" && what.n === line && what.s === "failed") throw new Over("voice");
      if (what?.t === "voice" && what.n === line && what.s !== "on") over = Date.now();
      if (what?.t === "quiet") open = doubt = false;
      if (what?.t !== "live" && what?.t !== "turn") continue;
      if (what.text === "") continue;
      if (!open) echo = over === undefined || Date.now() - over < ECHO_MS;
      open = what.t === "live";
      const said = objection(what.text, echo);
      doubt = said !== "";
      if (OBJECTS.test(said) || (doubt && what.t === "turn")) throw new Over("kept");
    }
  };

  /** One card, from its first word to the owner's answer. Answers whether the kernel said that it is approved; `false`: it may be. */
  const one = async (q: Queue, id: number, mine: Run, lead: string | undefined): Promise<boolean> => {
    const card = await ask<{ read: readonly string[]; ask: string; pass: string }>(mine, `/voice-approval/${id}/read`, { talk });
    mine.pass = card.pass;
    if (hasPhrase([...card.read, card.ask].join(" "), spellings)) throw new Over("press", "Studio can't take a spoken answer for this one, so it needs your press.");
    const lines = [...(lead === undefined ? [] : [lead]), ...card.read.flatMap(linesOf), card.ask];
    const own = new Set(phraseWords([...lines, ...Object.values(AGAIN)].join(" ")));
    await read(q, mine, lines, (at) => parts.tell({ t: "card", s: "reading", id, now: lines[at] ?? "", rest: lines.slice(at + 1).join(" ") }));
    for (let again: "yes" | "wrong" | undefined; ; ) {
      const { heard, yes } = await answer(q, mine, id, card, own, again);
      const next = await ask<{ next: "stopping"; stop_ms: number } | { next: "again" | "waiting" }>(mine, `/voice-approval/${id}/heard`, { pass: card.pass, heard });
      if (next.next === "stopping") {
        const until = Date.now() + next.stop_ms;
        parts.tell({ t: "card", s: "stopping", id, until });
        const n = parts.say([GOT_IT]);
        try {
          await stoppable(q, until, n);
        } catch (err) {
          if (n !== undefined) parts.hush(n);
          throw err;
        }
        mine.approved = true;
        const done = await parts.kernel("POST", `/voice-approval/${id}/finish`, { pass: card.pass }).catch(() => undefined);
        // Only the kernel's own no means that nothing was done. Without an answer, it may have been.
        if (done?.ok === false && done.status >= 400 && done.status < 500) {
          mine.approved = false;
          throw refused(done);
        }
        return done?.ok === true;
      }
      if (heard === "none") throw new Over("quiet");
      if (next.next === "waiting") throw new Over("wrong");
      again = yes ? "yes" : "wrong";
      parts.tell({ t: "card", s: "again", id, why: again });
      await read(q, mine, [AGAIN[again]]);
    }
  };

  /** Listens for the phrase. */
  const answer = async (q: Queue, mine: Run, id: number, card: { readonly ask: string; readonly pass: string }, own: ReadonlySet<string>, again: "yes" | "wrong" | "early" | undefined): Promise<{ readonly heard: "matched" | "not_matched" | "none"; readonly yes: boolean }> => {
    for (const from = Date.now() + HUSH_MS; from > Date.now(); ) mind(await q.next(from - Date.now()));
    const { listen_ms } = await ask<{ listen_ms: number }>(mine, `/voice-approval/${id}/listen`, { pass: card.pass });
    q.clear();
    early = speaking;
    const until = Date.now() + listen_ms;
    const show = (why = again): void => parts.tell({ t: "card", s: "listening", id, ask: card.ask, until, ...(why === undefined ? {} : { again: why }) });
    show();
    // The phrase as it is being said, and since when it hasn't changed.
    let still: { readonly words: string; readonly since: number } | undefined;
    for (;;) {
      const now = Date.now();
      // Somebody who began in time may finish.
      const last = speaking && !early ? until + LATE_MS : until;
      if (still !== undefined && now - still.since >= STILL_MS) return { heard: "matched", yes: false };
      if (now >= last) return { heard: "none", yes: false };
      const what = await q.next(Math.min(last - now, 250));
      mind(what);
      if (what?.t === "early") show("early");
      if (what?.t === "live" && !early) {
        const words = phraseWords(what.text).join(" ");
        if (words !== still?.words) still = isPhrase(what.text, spellings) ? { words, since: Date.now() } : undefined;
      }
      if (what?.t !== "turn" || phraseWords(what.text).length === 0) continue;
      if (isPhrase(what.text, spellings)) return { heard: "matched", yes: false };
      if (says(what.text, NO)) throw new Over("no");
      const yes = says(what.text, YES);
      // What Studio has just said, coming back late. It never holds the phrase.
      if (!yes && phraseWords(what.text).every((w) => own.has(w))) continue;
      return { heard: "not_matched", yes };
    }
  };

  /**
   * What became of a card after the owner's yes: sent, or the card that carries on from it, which is Gmail's own question.
   * `sure`: the kernel said that it is approved. From here on Studio never says that nothing was done, unless the kernel does.
   */
  const sent = async (q: Queue, id: number, mine: Run, sure: boolean): Promise<number | null> => {
    const ends = (how: Extract<TalkCard, { s: "over" }>["how"], aloud?: string): null => {
      if (!mine.ended) over(id, how);
      if (!mine.ended && aloud !== undefined) parts.say([aloud]);
      return null;
    };
    if (mine.ended) return null;
    parts.tell({ t: "card", s: "sending", id });
    mine.waits = true;
    try {
      for (const until = Date.now() + SENT_MS; Date.now() < until; ) {
        const got = await parts.kernel("GET", `/voice-approval/${id}/result`).catch(() => undefined);
        if (got?.ok === true) {
          sure = true;
          const { email, outcome, next } = got.body as { email: boolean; outcome: string | null; next: number | null };
          if (!email) return ends("approved", "Approved.");
          if (outcome === "service_asks" && next !== null) return mine.ended ? null : next;
          if (outcome !== null) return outcome === "sent" ? ends("sent", "Sent.") : ends("unsent", "It wasn't confirmed. The card says why.");
        } else if (got?.status === 404 && !sure) {
          // The yes never reached the kernel, and the pass is given back below.
          mine.approved = false;
          throw new Over("failed");
        }
        for (const look = Date.now() + SENT_LOOK_MS; Date.now() < look; ) {
          const what = await q.next(look - Date.now());
          // The owner goes on to something else, or ends the talk. The card has the rest.
          if (what?.t === "end" || what?.t === "turn") return ends(sure ? "approved" : "unclear");
        }
      }
      return sure ? ends("approved", "Approved, but it isn't sent yet. Look at the card.") : ends("unclear", "I can't tell if it was approved. Look at the card.");
    } finally {
      mine.waits = false;
    }
  };

  /** What Studio says when a card is left waiting. */
  const LEFT: Partial<Record<Over["how"], string>> = {
    kept: "OK. The card stays in Approvals.",
    no: "OK. The card stays in Approvals.",
    quiet: "Nobody answered, so nothing was done. The card stays in Approvals.",
    wrong: "Not approved. The card needs your press.",
    changed: "The card changed while I read it, so nothing was done.",
    deaf: "I couldn't hear well enough to know if you said stop, so nothing was done. The card stays in Approvals.",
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
        if (mine.ended) return;
        mine.approved = false;
        mine.id = id;
        try {
          const sure = await one(q, id, mine, lead);
          id = await sent(q, id, mine, sure);
          lead = undefined;
          mine.pass = undefined;
        } catch (err) {
          const why: Over = err instanceof Over ? err : new Over("failed");
          const pass = mine.pass;
          mine.pass = undefined;
          if (pass !== undefined) void parts.kernel("POST", `/voice-approval/${id}/stop`, { pass }).catch(() => undefined);
          if (mine.ended) return;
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
      recent = [];
      const mine = (begins += 1);
      const answer = await parts.kernel("GET", "/voice-approval").catch(() => undefined);
      const on = answer?.ok === true ? (answer.body as { on?: unknown }).on === true : undefined;
      const says = on === false ? undefined : setTimeout(() => mine === begins && parts.tell({ t: "keychain" }), KEYCHAIN_SAY_MS);
      let limit: ReturnType<typeof setTimeout> | undefined;
      const found = await Promise.race([
        parts.phrase().catch(() => "unreadable" as const),
        new Promise<"unreadable">((done) => (limit = setTimeout(() => done("unreadable"), on === false ? OFF_WAIT_MS : KEYCHAIN_MS))),
      ]);
      clearTimeout(says);
      clearTimeout(limit);
      if (mine !== begins) return null;
      spellings = typeof found === "string" ? [] : found;
      // Unknown whether it is on: with a phrase kept it may be.
      return on !== false && (found === "unreadable" || (found === "none" && on === true)) ? "phrase" : null;
    },
    use: (chosen) => void (spellings = chosen),
    hears(event) {
      switch (event.t) {
        case "live":
          speaking = event.text !== "";
          if (tail) return null;
          if (running === undefined || running.waits) return spellings.length === 0 ? event : { t: "live", text: maskPhrase(event.text, spellings) };
          running.take({ t: "live", text: event.text });
          return null;
        case "noise":
        case "turn": {
          const [late, rest] = [early, tail];
          speaking = early = tail = false;
          if (rest) return null;
          const text = "text" in event ? event.text : undefined;
          if (running === undefined || running.waits) {
            if (text === undefined) return event;
            running?.take({ t: "turn", text });
            const now = Date.now();
            recent = [...recent.filter((r) => now - r.at < TOGETHER_MS), { at: now, text }];
            if (hasPhrase(text, spellings) || isPiece(text, spellings) || hasPhrase(recent.map((r) => r.text).join(" "), spellings)) {
              recent = [];
              return { t: "kept-back" };
            }
            turns += 1;
            return event;
          }
          running.take(text === undefined ? { t: "quiet" } : late && !isStop(text) ? { t: "early" } : { t: "turn", text });
          return null;
        }
        case "about":
        case "thinking":
          return (running === undefined || running.waits) && !tail ? event : null;
        default:
          return event;
      }
    },
    voiced: (event) => running?.take({ t: "voice", ...event }),
    watched: (answer) => running?.take({ t: "watched", ...answer }),
    async cards(ask) {
      if (running !== undefined) return true;
      if (spellings.length === 0) return false;
      const q = queue();
      const before = turns;
      const mine: Run = { take: q.take, pass: undefined, id: undefined, approved: false, waits: false, ended: false };
      const talking = begins;
      const query = "message" in ask ? `?message=${ask.message}` : "";
      const list = await parts.kernel("GET", `/voice-approval/cards${query}`).catch(() => null);
      if (list?.ok !== true) return false;
      // The owner said something else meanwhile, and that goes first. A cough or their phrase isn't that.
      for (const until = Date.now() + POLITE_MS; speaking && Date.now() < until; ) await new Promise((done) => setTimeout(done, 100));
      if (running !== undefined || speaking || turns !== before || talking !== begins) return true;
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
        if (running === mine) {
          running = undefined;
          tail = speaking;
        }
      }
      return true;
    },
    cancel: () => running?.take({ t: "cancel" }),
    end() {
      const mine = running;
      if (mine !== undefined) {
        // Told now: later, it would end a card of the next talk.
        mine.ended = true;
        if (mine.id !== undefined) over(mine.id, mine.approved ? "approved" : "ended");
        mine.take({ t: "end" });
      }
      running = undefined;
      speaking = early = tail = false;
      begins += 1;
    },
    busy: () => running !== undefined,
  };
}
