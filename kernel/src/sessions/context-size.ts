// A session's context size: how many tokens its conversation holds, as the model saw it on its newest main-loop call.
//
// Why not `sessions.model_usage_json`: that is the SDK's `result.modelUsage`, a cumulative total across every API call
// of the SDK session, kept across resumes for the budget (D26). A resumed chat thread's total grows with every call, so
// it is billing, not context: live session 311 (Wright, 190 tool calls) reads ~17.97M input-side tokens, far past any
// model's window. At each result the session manager records two `session_context` readings, the newest winning:
//   - `source: "last_call"`, at once: the newest top-level assistant message's `usage` (input + cache-read +
//     cache-write + output of that one call), with the window from the result's `modelUsage[<model>].contextWindow`.
//     Its input side is exact, but a streamed message under-reports its own output, so after a long reply it is short
//     by about that reply (probe p19: 1,702 tokens short after a 60-item list, exact again at the next call);
//   - `source: "cli"`, when the CLI answers `getContextUsage()` (asked at the result, before the input may close; p19
//     found it still answered): the CLI's own count, exact.
// A compaction the CLI does on its own (`system/compact_boundary`) is recorded as `session_compacted`.
//
// Mechanism only: this reads and records sizes; what size is too big is the owner's (`thread_rollover_tokens`,
// `../brain/rollover.ts`). Imports nothing that loads the Agent SDK.
import type { Store } from "../store/store.js";

/** The event the session manager appends at each result with the context size (`{tokens, window, model}`). */
export const SESSION_CONTEXT_EVENT = "session_context";
/** The event the session manager appends when the CLI compacted the conversation (`{trigger, pre_tokens, post_tokens}`). */
export const SESSION_COMPACTED_EVENT = "session_compacted";

const count = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : 0);

/**
 * The context size of one API call from its `usage` (the Messages API shape): input + cache-read + cache-write +
 * output tokens, since the call's output is in the conversation the next call reads. `undefined` when `usage` carries
 * no token count at all. Pure.
 */
export function contextTokensOf(usage: unknown): number | undefined {
  if (typeof usage !== "object" || usage === null) return undefined;
  const u = usage as Record<string, unknown>;
  let fields: unknown[];
  try {
    fields = [u.input_tokens, u.cache_read_input_tokens, u.cache_creation_input_tokens, u.output_tokens];
  } catch {
    return undefined;
  }
  if (!fields.some((f) => typeof f === "number")) return undefined;
  return fields.reduce<number>((sum, f) => sum + count(f), 0);
}

/** The context window of `model` in a result's `modelUsage` (`{<model>: {contextWindow}}`), or null when it carries none. Pure. */
export function contextWindowOf(modelUsage: unknown, model: string): number | null {
  if (typeof modelUsage !== "object" || modelUsage === null) return null;
  let window: unknown;
  try {
    const entry = (modelUsage as Record<string, unknown>)[model];
    window = typeof entry === "object" && entry !== null ? (entry as { contextWindow?: unknown }).contextWindow : undefined;
  } catch {
    // A getter that throws (never in the SDK's JSON, but a result is never trusted to read): no window.
    return null;
  }
  return typeof window === "number" && Number.isFinite(window) && window > 0 ? window : null;
}

/** One recorded context size. */
export interface SessionContext {
  readonly tokens: number;
  /** The model's context window, when the result carried it. */
  readonly window: number | null;
  readonly at: string;
}

/** Session `sessionId`'s newest recorded context size, or `undefined` when it has none (it ran before this was recorded). */
export function latestSessionContext(store: Store, sessionId: number): SessionContext | undefined {
  const row = store
    .prepare<[number, string], { payload_json: string; at: string }>("SELECT payload_json, at FROM events WHERE session_id = ? AND kind = ? ORDER BY id DESC LIMIT 1")
    .get(sessionId, SESSION_CONTEXT_EVENT);
  if (row === undefined) return undefined;
  let payload: unknown;
  try {
    payload = JSON.parse(row.payload_json);
  } catch {
    return undefined;
  }
  const p = typeof payload === "object" && payload !== null ? (payload as { tokens?: unknown; window?: unknown }) : {};
  if (typeof p.tokens !== "number" || !Number.isFinite(p.tokens) || p.tokens < 0) return undefined;
  return { tokens: p.tokens, window: typeof p.window === "number" && p.window > 0 ? p.window : null, at: row.at };
}
