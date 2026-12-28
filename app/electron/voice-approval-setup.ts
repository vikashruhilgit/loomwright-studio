// Settings' side of approving by voice (D243): the switch, and picking a phrase by saying it. The microphone is open only while the
// owner tries their phrase, never during a talk, and closes by itself after the last try or `QUIET_MS` without a word. What
// was tried stays in this process until it is saved or the owner leaves the page.
import { VOICE_TRIES } from "../src/api/contract";
import type { ApiResult, MicrophoneState, PhraseHeard, PhraseTry, PhraseWeakness, VoiceApprovalState } from "../src/api/contract";
import { isClose, phraseWeakness, phraseWords } from "./approval-phrase";
import type { PhraseStore } from "./approval-phrase";
import { READY_LIMIT_MS, parseLine } from "./talk";
import type { Ears } from "./talk";

export const QUIET_MS = 20_000;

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

export function createVoiceApprovalSetup(parts: {
  readonly store: PhraseStore;
  readonly ears: Ears;
  readonly microphone: () => Promise<MicrophoneState>;
  readonly talking: () => boolean;
  readonly kernel: (method: "GET" | "PUT", body?: { readonly on: boolean }) => Promise<ApiResult<unknown>>;
  readonly tell: (heard: PhraseTry) => void;
}): VoiceApprovalSetup {
  let listening: ((how: PhraseHeard) => void) | undefined;
  /** Bumped by `cancel`, so a `listen` that still asks macOS opens nothing. */
  let cancels = 0;
  /** What was said, once it works. */
  let tried: readonly string[] | undefined;

  const read = async (answer?: ApiResult<unknown>): Promise<VoiceApprovalState> => {
    const got = answer ?? (await parts.kernel("GET").catch(() => undefined));
    const on = got?.ok === true ? (got.body as { on?: unknown }).on : undefined;
    return { on: typeof on === "boolean" ? on : null, since: await parts.store.since() };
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
      if (on && (await parts.store.read()) === null) throw new Error("no_phrase");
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
        let quiet = setTimeout(() => end("sound"), READY_LIMIT_MS);
        const helper: { close?: () => void } = {};
        let over = false;
        const end = (how: PhraseHeard): void => {
          if (over) return;
          over = true;
          clearTimeout(quiet);
          listening = undefined;
          helper.close?.();
          done(how);
        };
        const wait = (): void => {
          clearTimeout(quiet);
          quiet = setTimeout(() => end("quiet"), QUIET_MS);
        };
        listening = end;
        helper.close = parts.ears.open({
          line(line) {
            const event = over ? null : parseLine(line);
            if (event === null) return;
            if (event.t === "ready" || event.t === "live") return wait();
            if (event.t === "ended") return end(event.why);
            if (event.t !== "turn" || phraseWords(event.text).length === 0) return;
            const words = phraseWords(event.text).join(" ");
            said.push(words);
            parts.tell({ n: said.length, words, same: text === null || isClose(words, text) });
            if (text === null) return end("heard");
            wait();
            if (said.length < VOICE_TRIES) return;
            const works = said.every((s) => isClose(s, text) && phraseWeakness(s) === null);
            if (works) tried = [...new Set(said)];
            end(works ? "works" : "differs");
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
      await parts.store.save(spellings, new Date());
      tried = undefined;
      return turn(true);
    },
  };
}
