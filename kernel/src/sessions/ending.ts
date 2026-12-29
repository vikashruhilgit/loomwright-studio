// How a session that the CLI calls a success can still have done less than it says (D266): it ended **silent** (no
// words in its final text), or it was **cut short** (the model stopped at its length limit, or declined to go on).
//
// - Cut short is the session manager's to judge: the session ends `failed`, reason `result_cut_short`, with the
//   result's `stop_reason` in its `session_status` event. The Agent SDK's docs say to read `stop_reason` on a `success`
//   result to see whether the task was finished; any value not listed here, or none, reads as before.
// - Silent is each reader's to judge, since only it knows whether words were owed: the session itself ends `completed`.
//
// A leaf: nothing here imports the Agent SDK or the session manager, so the `studio` CLI's modules may load it.
import type { Store } from "../store/store.js";

/** The `session_status` reason of a session whose deciding result was cut short. */
export const CUT_SHORT_REASON = "result_cut_short";

/** The `stop_reason`s that mean the answer was cut short, each in plain words. */
const CUT_SHORT_WORDS = Object.freeze({
  max_tokens: "the answer was cut off at the model's length limit",
  refusal: "the model declined to go on, so the answer stopped early",
});

export type CutShort = keyof typeof CUT_SHORT_WORDS;

/** `stopReason` when it means that the answer was cut short, else `undefined`. */
export function cutShortOf(stopReason: unknown): CutShort | undefined {
  return typeof stopReason === "string" && Object.hasOwn(CUT_SHORT_WORDS, stopReason) ? (stopReason as CutShort) : undefined;
}

/** Whether a completed session's text says nothing: none, empty, or only white space. */
export function isSilent(text: string | null): boolean {
  return text === null || text.trim() === "";
}

/** In plain words, how session `id` was cut short, by its last `session_status` event; `undefined` when it was not. */
export function cutShortWords(store: Store, id: number): string | undefined {
  const raw = store.prepare<[number], string>("SELECT payload_json FROM events WHERE kind = 'session_status' AND session_id = ? ORDER BY id DESC LIMIT 1").pluck().get(id);
  if (raw === undefined) return undefined;
  try {
    const p = JSON.parse(raw) as { reason?: unknown; stop_reason?: unknown } | null;
    const cut = p?.reason === CUT_SHORT_REASON ? cutShortOf(p.stop_reason) : undefined;
    return cut === undefined ? undefined : CUT_SHORT_WORDS[cut];
  } catch {
    return undefined;
  }
}
