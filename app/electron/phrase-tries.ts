// Trying a phrase in Settings: the approval phrase (D243), and those that hold or end a talk (D277). The microphone is open only
// while the owner says it, never during a talk, and closes by itself after the last try, `QUIET_MS` without a word, or
// `LONGEST_MS`. Nothing said here is written down, logged or sent anywhere.
import { VOICE_TRIES } from "../src/api/contract";
import type { MicrophoneState, PhraseHeard, PhraseTry } from "../src/api/contract";
import { isClose, phraseWords } from "./approval-phrase";
import { READY_LIMIT_MS, parseLine } from "./talk";
import type { Ears } from "./talk";
import { STILL_MS } from "./voice-approval";

export const QUIET_MS = 20_000;
/** The longest the microphone is open for one phrase, whatever it hears. */
export const LONGEST_MS = 90_000;

/** What is tried. `null` instead: the first thing said is the answer. */
export interface Tried {
  readonly text: string;
  /** What the Mac wrote is what was asked for: said so in the window. */
  same(words: string): boolean;
  /** Good enough to count before the Mac is done with the turn. Only for a phrase that counts that early in a talk as well. */
  readonly near?: (words: string) => boolean;
  /** What all tries came to. */
  after(said: readonly string[]): PhraseHeard;
}

export interface PhraseTries {
  listen(what: Tried | null): Promise<PhraseHeard>;
  /** Closes the microphone before it returns. */
  cancel(): void;
  /** Whether it has the microphone. */
  on(): boolean;
}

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

export function createPhraseTries(parts: {
  readonly ears: Ears;
  readonly microphone: () => Promise<MicrophoneState>;
  /** Something else has the microphone. */
  readonly talking: () => boolean;
  readonly tell: (heard: PhraseTry) => void;
}): PhraseTries {
  let listening: ((how: PhraseHeard) => void) | undefined;
  /** Bumped by `cancel`, so a `listen` that still asks macOS opens nothing. */
  let cancels = 0;

  return {
    on: () => listening !== undefined,
    async listen(what) {
      if (listening !== undefined) return "stopped";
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
        const take = (times: readonly string[], phrase: Tried): void => {
          for (const words of times.slice(counted)) {
            if (over) return;
            counted += 1;
            said.push(words);
            parts.tell({ n: said.length, words, same: phrase.same(words) });
            if (said.length === VOICE_TRIES) end(phrase.after(said));
          }
        };
        listening = end;
        helper.close = parts.ears.open({
          line(line) {
            const event = over ? null : parseLine(line);
            if (event === null) return;
            if (event.t === "live" && what?.near !== undefined) {
              // The Mac often waits for more words after a phrase like this, so it counts once it hasn't changed for a moment.
              clearTimeout(still);
              const times = timesOf(event.text, what.text);
              if (times.every(what.near)) still = setTimeout(() => take(times, what), STILL_MS);
            }
            if (event.t === "ready" || event.t === "live") return wait();
            if (event.t === "ended") return end(event.why);
            if (event.t !== "turn" || phraseWords(event.text).length === 0) return;
            clearTimeout(still);
            if (what === null) {
              parts.tell({ n: 1, words: phraseWords(event.text).join(" "), same: true });
              return end("heard");
            }
            wait();
            take(timesOf(event.text, what.text), what);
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
      listening?.("stopped");
    },
  };
}
