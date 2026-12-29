// Settings' side of approving by voice (D243): the switch, and picking a phrase by saying it. The microphone is
// `phrase-tries.ts`'s. What was tried stays in this process until it is saved or the owner leaves the page.
import type { ApiResult, PhraseHeard, PhraseWeakness, VoiceApprovalState } from "../src/api/contract";
import { isClose, phraseWeakness } from "./approval-phrase";
import type { PhraseStore } from "./approval-phrase";
import type { PhraseTries } from "./phrase-tries";

export interface VoiceApprovalSetup {
  get(): Promise<VoiceApprovalState>;
  /** `on` is untrusted. */
  set(on: unknown): Promise<VoiceApprovalState>;
  weakness(text: unknown): Promise<PhraseWeakness | null>;
  /** `text` is untrusted: the phrase to try, or `null` to pick one by saying it. */
  listen(text: unknown): Promise<PhraseHeard>;
  /** Closes the microphone before it returns. */
  cancel(): void;
  save(): Promise<VoiceApprovalState>;
}

const matches = (words: string, phrase: string): boolean => isClose(words, phrase) && phraseWeakness(words) === null;

export function createVoiceApprovalSetup(parts: {
  readonly store: PhraseStore;
  readonly tries: PhraseTries;
  /** Whether words that hold or end a talk are too close to these. */
  readonly clashes: (spellings: readonly string[]) => Promise<boolean>;
  readonly kernel: (method: "GET" | "PUT", body?: { readonly on: boolean }) => Promise<ApiResult<unknown>>;
  /** A talk that is on compares with this phrase from now on. */
  readonly use: (spellings: readonly string[]) => void;
}): VoiceApprovalSetup {
  const { tries } = parts;
  /** Goes up with every `cancel`, so a save that is on its way keeps nothing. */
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
    weakness: async (text) => (typeof text === "string" ? (phraseWeakness(text) ?? ((await parts.clashes([text])) ? "taken" : null)) : "short"),
    async listen(text) {
      if (tries.on()) return "stopped";
      if (text !== null && (typeof text !== "string" || phraseWeakness(text) !== null)) return "differs";
      tried = undefined;
      if (text === null) return tries.listen(null);
      const same = (words: string): boolean => matches(words, text);
      return tries.listen({
        text,
        same,
        near: same,
        after: (said) => {
          if (!said.every(same)) return "differs";
          tried = [...new Set(said)];
          return "works";
        },
      });
    },
    cancel() {
      cancels += 1;
      tried = undefined;
      tries.cancel();
    },
    async save() {
      if (tried === undefined) throw new Error("nothing_tried");
      const spellings = tried;
      const mine = cancels;
      if (await parts.clashes(spellings)) throw new Error("taken");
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
