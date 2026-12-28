// Settings' side of approving by voice (D243): the switch, and picking a phrase by saying it. The microphone is open only while the
// owner tries their phrase, never during a talk, and closes by itself after the last try, `QUIET_MS` without a word, or `LONGEST_MS`. What
// was tried stays in this process until it is saved or the owner leaves the page.
import { VOICE_TRIES } from "../src/api/contract";
import type { ApiResult, MicrophoneState, PhraseHeard, PhraseTry, PhraseWeakness, VoiceApprovalState } from "../src/api/contract";
import { isClose, phraseWeakness, phraseWords } from "./approval-phrase";
import type { PhraseStore } from "./approval-phrase";
import { READY_LIMIT_MS, parseLine } from "./talk";
import type { Ears } from "./talk";
import { STILL_MS } from "./voice-approval";

export const QUIET_MS = 20_000;
/** The longest the microphone is open for one phrase, whatever it hears. */
export const LONGEST_MS = 90_000;

export interface VoiceApprovalSetup {
  get(): Promise<VoiceApprovalState>;
  /** `on` is untrusted. */
  set(on: unknown): Promise<VoiceApprovalState>;
  weakness(text: unknown): PhraseWeakness | null;
  /** `text` is untrusted: the phrase to try, or `null` to pick one by saying it. */
  listen(text: unknown): Promise<PhraseHeard>;
  /** Closes the microphone before it returns. */
  cancel(): void;
  save(): Promise<VoiceApprovalState>;
}

const matches = (words: string, phrase: string): boolean => isClose(words, phrase) && phraseWeakness(words) === null;

/** `text` as the times the phrase was said in it: said three times with short pauses, it can come as one turn. */
function timesOf(text: string, phrase: string): string[] {
  const words = phraseWords(text);
  for (let times = VOICE_TRIES; times > 1; times -= 1) {
    const each = words.length / times;
    const parts = Array.from({ length: times }, (_, i) => words.slice(i * each, (i + 1) * each).join(" "));
    if (Number.isInteger(each) && parts.every((p) => isClose(p, phrase))) return parts;
  }
  return [words.join(" ")];
}

export function createVoiceApprovalSetup(parts: {
  readonly store: PhraseStore;
  readonly ears: Ears;
  readonly microphone: () => Promise<MicrophoneState>;
  readonly talking: () => boolean;
  readonly kernel: (method: "GET" | "PUT", body?: { readonly on: boolean }) => Promise<ApiResult<unknown>>;
  readonly tell: (heard: PhraseTry) => void;
  /** A talk that is on compares with this phrase from now on. */
  readonly use: (spellings: readonly string[]) => void;
}): VoiceApprovalSetup {
  let listening: ((how: PhraseHeard) => void) | undefined;
  /** Bumped by `cancel`, so a `listen` that still asks macOS opens nothing. */
  let cancels = 0;
  /** What was said, once it works. */
  let tried: readonly string[] | undefined;

  const read = async (answer?: ApiResult<unknown>): Promise<VoiceApprovalState> => {
    const got = answer ?? (await parts.kernel("GET").catch(() => undefined));
    const on = got?.ok === true ? (got.body as { on?: unknown }).on : undefined;
    const since = await parts.store.since();
    return { on: typeof on === "boolean" ? on : null, since, unreadable: (await parts.store.broken()) || (on === true && since === null) };
  };
  const turn = async (on: boolean): Promise<VoiceApprovalState> => {
    const answer = await parts.kernel("PUT", { on });
    if (!answer.ok) throw new Error("not_changed");
    return read(answer);
  };

  return {
    get: () => read(),
    async set(on) {
      if (typeof on !== "boolean") throw new Error("invalid");
      // Without a phrase that can be read, on would be a switch that does nothing.
      const phrase = on ? await parts.store.read() : [];
      if (typeof phrase === "string") throw new Error("no_phrase");
      if (on) parts.use(phrase);
      return turn(on);
    },
    weakness: (text) => (typeof text === "string" ? phraseWeakness(text) : "short"),
    async listen(text) {
      if (listening !== undefined) return "stopped";
      if (text !== null && (typeof text !== "string" || phraseWeakness(text) !== null)) return "differs";
      tried = undefined;
      const mine = (cancels += 1);
      if (parts.talking()) return "talking";
      const problem = parts.ears.problem();
      if (problem !== null) return problem;
      const allowed = await parts.microphone();
      if (allowed !== "allowed") return allowed;
      if (mine !== cancels) return "stopped";
      if (parts.talking()) return "talking";
      return new Promise((done) => {
        const said: string[] = [];
        /** How many of the words being said now were counted while they were said. */
        let counted = 0;
        let still: ReturnType<typeof setTimeout> | undefined;
        const longest = setTimeout(() => end("quiet"), LONGEST_MS);
        let quiet = setTimeout(() => end("sound"), READY_LIMIT_MS);
        const helper: { close?: () => void } = {};
        let over = false;
        const end = (how: PhraseHeard): void => {
          if (over) return;
          over = true;
          for (const timer of [quiet, longest, still]) clearTimeout(timer);
          listening = undefined;
          helper.close?.();
          done(how);
        };
        const wait = (): void => {
          clearTimeout(quiet);
          quiet = setTimeout(() => end("quiet"), QUIET_MS);
        };
        /** Takes `times`, what was said so far, less what was counted already. */
        const take = (times: readonly string[], text: string): void => {
          for (const words of times.slice(counted)) {
            if (over) return;
            counted += 1;
            said.push(words);
            parts.tell({ n: said.length, words, same: matches(words, text) });
            if (said.length < VOICE_TRIES) continue;
            const works = said.every((s) => matches(s, text));
            if (works) tried = [...new Set(said)];
            end(works ? "works" : "differs");
          }
        };
        listening = end;
        helper.close = parts.ears.open({
          line(line) {
            const event = over ? null : parseLine(line);
            if (event === null) return;
            if (event.t === "live" && text !== null) {
              // The Mac often waits for more words after a phrase like this, so it counts once it hasn't changed for a moment.
              clearTimeout(still);
              const times = timesOf(event.text, text);
              if (times.every((t) => matches(t, text))) still = setTimeout(() => take(times, text), STILL_MS);
            }
            if (event.t === "ready" || event.t === "live") return wait();
            if (event.t === "ended") return end(event.why);
            if (event.t !== "turn" || phraseWords(event.text).length === 0) return;
            clearTimeout(still);
            if (text === null) {
              parts.tell({ n: 1, words: phraseWords(event.text).join(" "), same: true });
              return end("heard");
            }
            wait();
            take(timesOf(event.text, text), text);
            counted = 0;
          },
          gone: () => end("broken"),
        }).close;
        // It can end inside `open`, before there was anything to close.
        if (over) helper.close();
      });
    },
    cancel() {
      cancels += 1;
      tried = undefined;
      listening?.("stopped");
    },
    async save() {
      if (tried === undefined) throw new Error("nothing_tried");
      const spellings = tried;
      const mine = cancels;
      const undo = await parts.store.save(spellings, new Date());
      try {
        if (mine !== cancels) throw new Error("stopped");
        const now = await turn(true);
        parts.use(spellings);
        tried = undefined;
        return now;
      } catch (err) {
        await undo();
        throw err;
      }
    },
  };
}
