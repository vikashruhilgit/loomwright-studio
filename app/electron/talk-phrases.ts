// The words that hold and end a talk (D221, D277): the owner's own, up to three for each, kept in `talk-phrases.json` beside
// `talk.json`. An ordinary setting, but nothing here logs them, and a talk acts on them before anything is sent to Claude.
//
// - A phrase is kept only after the owner said it three times and the Mac wrote it down at least once.
// - A plain yes, no or stop, Studio's own words and the owner's other phrases can't be one. Nor can one that is close to the
//   approval phrase (D243): that is compared here, in the main process, and only after the three tries.
import { mkdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { TALK_PHRASES, TALK_PHRASES_MOST } from "../src/api/contract";
import type { PhraseHeard, TalkPhrase, TalkPhraseKind, TalkPhraseProblem, TalkPhraseTried, TalkPhrases } from "../src/api/contract";
import { MUTE, isMute, isAllCards, isBare, isCardAgain, isNo, isStop, isYes, plainWords } from "../src/shell/said";
import { HEARD, TONE, hasPhrase, isClose, isEveryday, isPiece, phraseWords } from "./approval-phrase";
import type { PhraseRead } from "./approval-phrase";
import type { PhraseTries } from "./phrase-tries";
import { KEYCHAIN_MS } from "./voice-approval";
import { writeAtomically } from "./write-atomically";

export const TALK_PHRASES_FILENAME = "talk-phrases.json";
const KINDS: readonly TalkPhraseKind[] = ["hold", "end"];
const MAX_WORDS = 6;
const MAX_CHARS = 60;
/**
 * What a yes, a no and a stop are made of, for a card (`voice-approval.ts`) and for a change that was read out (`isPlainYes` in
 * `kernel/src/sessions/talk-hold.ts`). A phrase needs a word that isn't one of them.
 */
const JOBS: ReadonlySet<string> = new Set("yes yeah yep yup no nope nah not dont do it that thats this right correct sure go ahead ok okay and please thanks thank you way now never mind nevermind leave stop cancel wait wright approve approved send".split(" "));
/** Said all the time as well, beside what `isEveryday` knows. */
const OFTEN: ReadonlySet<string> = new Set("thats alright fine bye".split(" "));

const isKind = (kind: unknown): kind is TalkPhraseKind => KINDS.some((k) => k === kind);
/** As phrases are kept and compared. */
const plain = (text: string): string => plainWords(text).join(" ");
const waysOf = (phrase: TalkPhrase): string[] => [phrase.text, ...phrase.heard];

/** Why `text` can't be a phrase whatever the others are, or `null`. */
function wrongWith(text: string): TalkPhraseProblem | null {
  const words = plainWords(text);
  if (words.length === 0) return "empty";
  if (words.length > MAX_WORDS || text.length > MAX_CHARS) return "long";
  const job = words.every((w) => JOBS.has(w)) || [isStop, isNo, isYes, isBare, isAllCards, isCardAgain].some((is) => is(text));
  return job || ` ${plain(`${TONE} ${HEARD}`)} `.includes(` ${words.join(" ")} `) ? "taken" : null;
}

/** Whether people say `text` all the time, so it can come by accident. */
export function saidOften(text: string): boolean {
  const words = plainWords(text);
  return words.length < 2 || words.every((w) => OFTEN.has(w) || isEveryday(w));
}

/** Whether one of the owner's talk phrases has an approval phrase in it, or is a part of one. */
export const clashes = (talk: readonly string[], approval: readonly string[]): boolean => talk.some((t) => hasPhrase(t, approval) || isPiece(t, approval) || approval.some((a) => ` ${plain(a)} `.includes(` ${plain(t)} `)));
export const allWays = (phrases: TalkPhrases): string[] => KINDS.flatMap((kind) => phrases[kind].flatMap(waysOf));

/** What a file holds, less anything that couldn't have been saved. A kind with nothing left has what Studio begins with. */
export function validTalkPhrases(value: unknown): TalkPhrases {
  const read = (kind: TalkPhraseKind): readonly TalkPhrase[] => {
    const list = (value as Partial<Record<TalkPhraseKind, unknown>> | null)?.[kind];
    if (!Array.isArray(list)) return TALK_PHRASES[kind];
    const good = list.flatMap((one: unknown): TalkPhrase[] => {
      const { text, heard } = (one ?? {}) as { text?: unknown; heard?: unknown };
      const ways = Array.isArray(heard) ? heard : [];
      if (typeof text !== "string" || !ways.every((w) => typeof w === "string")) return [];
      return [text, ...(ways as string[])].some((w) => wrongWith(w) !== null) ? [] : [{ text: plain(text), heard: (ways as string[]).map(plain) }];
    });
    return good.length === 0 ? TALK_PHRASES[kind] : good.slice(0, TALK_PHRASES_MOST);
  };
  return { hold: read("hold"), end: read("end") };
}

export interface TalkPhrasesSetup {
  get(): Promise<TalkPhrases>;
  /** Everything from the window is untrusted. */
  check(kind: unknown, text: unknown): Promise<TalkPhraseProblem | null>;
  listen(kind: unknown, text: unknown): Promise<TalkPhraseTried>;
  /** Closes the microphone before it returns, and forgets what was tried. */
  cancel(): void;
  /** Keeps what was just tried. Rejects when nothing changed, as `remove` and `reset` do. */
  save(): Promise<TalkPhrases>;
  remove(kind: unknown, text: unknown): Promise<TalkPhrases>;
  reset(kind: unknown): Promise<TalkPhrases>;
}

export function createTalkPhrases(parts: { readonly dir: () => string; readonly tries: PhraseTries; /** The approval phrase. It never leaves this process. */ readonly approval: () => Promise<PhraseRead> }): TalkPhrasesSetup {
  let tail: Promise<unknown> = Promise.resolve();
  let tried: { readonly kind: TalkPhraseKind; readonly phrase: TalkPhrase } | undefined;
  /** Goes up with every try and every cancel, so an older one keeps nothing. */
  let asked = 0;

  const get = async (): Promise<TalkPhrases> => {
    try {
      return validTalkPhrases(JSON.parse(await readFile(join(parts.dir(), TALK_PHRASES_FILENAME), "utf8")));
    } catch {
      return TALK_PHRASES;
    }
  };
  const change = (make: (now: TalkPhrases) => TalkPhrases | Promise<TalkPhrases>): Promise<TalkPhrases> => {
    const run = tail.then(async () => {
      const next = await make(await get());
      await mkdir(parts.dir(), { recursive: true });
      await writeAtomically(join(parts.dir(), TALK_PHRASES_FILENAME), `${JSON.stringify(next)}\n`);
      return next;
    });
    tail = run.catch(() => undefined);
    return run;
  };
  /** Why `text` can't be added to `now`. */
  const problem = (text: string, now: TalkPhrases, kind: TalkPhraseKind): TalkPhraseProblem | null => {
    const wrong = wrongWith(text);
    if (wrong !== null) return wrong;
    // Checked here only: one saved before "mute" had a job stays, and keeps what the owner picked it for.
    if (isMute(text) || isClose(MUTE, text)) return "taken";
    if (allWays(now).some((way) => way === plain(text) || isClose(way, text))) return "mine";
    return now[kind].length >= TALK_PHRASES_MOST ? "full" : null;
  };
  /** macOS may ask the owner about the Keychain, once in a run of Studio. */
  const readApproval = async (): Promise<PhraseRead> => {
    let limit: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<PhraseRead>((done) => (limit = setTimeout(() => done("unreadable"), KEYCHAIN_MS)));
    return Promise.race([parts.approval().catch(() => "unreadable" as const), late]).finally(() => clearTimeout(limit));
  };
  /** One that can't be read can't be compared, so nothing is kept until it can, or a new one is picked. */
  const nearApproval = async (ways: readonly string[]): Promise<TalkPhraseProblem | null> => {
    const approval = await readApproval();
    return approval === "none" ? null : approval === "unreadable" ? "unread" : clashes(ways, approval) ? "taken" : null;
  };

  return {
    get,
    async check(kind, text) {
      const found = isKind(kind) && typeof text === "string" ? problem(text, await get(), kind) : "empty";
      // Read before the microphone opens, so macOS doesn't ask after the tries. What it says about `text` is told only then.
      if (found === null) await readApproval();
      return found;
    },
    async listen(kind, text) {
      const none = { heard: 0, ways: [], often: false, problem: null } as const;
      const mine = (asked += 1);
      tried = undefined;
      if (!isKind(kind)) return { how: "stopped", ...none };
      if (text === null) return { how: await parts.tries.listen(null), ...none };
      const now = await get();
      const wrong = typeof text === "string" ? problem(text, now, kind) : "empty";
      if (typeof text !== "string" || wrong !== null) return { how: "differs", ...none, problem: wrong };
      if (mine !== asked) return { how: "stopped", ...none };
      const phrase = plain(text);
      let all: readonly string[] = [];
      const how: PhraseHeard = await parts.tries.listen({
        text: phrase,
        same: (words) => words === phraseWords(phrase).join(" "),
        after: (said) => ((all = [...said]), "heard"),
      });
      if (mine !== asked) return { how: "stopped", ...none };
      if (how !== "heard") return { how, ...none };
      // What is nearly the phrase counts too when it came twice: "end the talk" often comes as "and the talk". Anything else
      // that was said is no try of it, so it can't be used to ask what the approval phrase is like.
      const typed = phraseWords(phrase).join(" ");
      const others = [...new Set(all)].filter((way) => {
        const times = all.filter((w) => w === way).length;
        return way !== typed && times > 1 && isClose(way, phrase) && problem(way, now, kind) === null;
      });
      const heard = all.filter((w) => w === typed || others.includes(w)).length;
      const ways = [phrase, ...others];
      if (heard === 0) return { how: "differs", ...none };
      const near = await nearApproval(ways);
      if (mine !== asked) return { how: "stopped", ...none };
      if (near !== null) return { how: "differs", ...none, problem: near };
      tried = { kind, phrase: { text: phrase, heard: others } };
      return { how: "works", heard, ways: others, often: ways.some(saidOften), problem: null };
    },
    cancel() {
      asked += 1;
      tried = undefined;
      parts.tries.cancel();
    },
    async save() {
      const [mine, keep] = [asked, tried];
      if (keep === undefined) throw new Error("nothing_tried");
      const next = await change(async (now) => {
        const ways = waysOf(keep.phrase);
        // Either may have changed since the tries.
        if (ways.some((way) => problem(way, now, keep.kind) !== null) || (await nearApproval(ways)) !== null || mine !== asked) throw new Error("not_kept");
        return { ...now, [keep.kind]: [...now[keep.kind], keep.phrase] };
      });
      tried = undefined;
      return next;
    },
    remove: (kind, text) =>
      change((now) => {
        if (!isKind(kind)) throw new Error("invalid");
        const left = now[kind].filter((p) => p.text !== text);
        // One always stays: without words for it, only a press would hold or end a talk.
        if (left.length === 0 || left.length === now[kind].length) throw new Error("not_removed");
        return { ...now, [kind]: left };
      }),
    reset: (kind) =>
      change(async (now) => {
        if (!isKind(kind)) throw new Error("invalid");
        const other = kind === "hold" ? "end" : "hold";
        // The first ones could be too close to a phrase the owner has for the other.
        const first = TALK_PHRASES[kind];
        if (first.flatMap(waysOf).some((way) => now[other].flatMap(waysOf).some((o) => o === way || isClose(o, way)))) throw new Error("mine");
        if ((await nearApproval(first.flatMap(waysOf))) !== null) throw new Error("taken");
        return { ...now, [kind]: first };
      }),
  };
}
