// lq8 (D60): a parallel run's lane usage, counted from the lanes' own stream logs. Loomwright's ledger counts only what
// SubagentStop saw, so the kernel reads each lane and lane-phase `claude -p` session's stream-json output instead:
//
// - each `result` line's own share, `model_usage_since_last_result` (per model, subagents included; CLI 2.1.333), or,
//   on a CLI that does not write it, `modelUsage` less what the same process's earlier results counted. Keyed by the
//   result's `uuid`, so the live log and Loomwright's salvage copy of it count once;
// - a process that ended with no `result` (killed, died): the usage its `assistant` lines carried since the last
//   result, the largest seen per message (streamed output counts only grow), marked `partial`. Flushed when the same log
//   starts another process (`startsProcess`) or the session's `.died` marker exists. A lower bound, never more. A
//   `system/init` alone is not a new process: the CLI writes one per turn, and a finished background subagent starts a
//   turn with no `result` before it, whose usage the process's next `result` still covers;
// - each `system/init`'s `apiKeySource`, for D60's billing check.
//
// Counted tokens are D26's: input + output + cache writes (cache reads recorded, never counted). The rows go to the
// `budget` ledger against the run's crew member with the coordinator's session, so `tokens_per_day` and the usage
// screen include them (D24). Like every budget row, they count at admission: a lane already running is not stopped by
// them (Loomwright's `--max-tokens` is the in-run ceiling).

import { localDay } from "../budget/internal.js";
import type { Store } from "../store/store.js";

/** One model's usage in a counted share. */
export interface ModelShare {
  readonly input: number;
  readonly output: number;
  readonly cacheWrite: number;
  readonly cacheRead: number;
  readonly thinking: number;
  readonly costUsd: number | null;
}

/** One counted share: a result (exact), or a process's partial turn. */
export interface UsageShare {
  readonly key: string;
  readonly session: string | null;
  readonly partial: boolean;
  readonly models: Readonly<Record<string, ModelShare>>;
}

/** What a read of new stream text found. */
export interface StreamRead {
  readonly shares: readonly UsageShare[];
  readonly inits: readonly { readonly session: string; readonly apiKeySource: string | null }[];
  /** The carry-over for the next read (assistant usage since the last result, and the process's totals so far). */
  readonly pending: PendingState;
}

/** The parser's state between reads (stored as JSON beside the read offset). */
export interface PendingState {
  readonly session: string | null;
  /** Per assistant message id: model and the largest usage seen. */
  readonly messages: Readonly<Record<string, { readonly model: string; readonly input: number; readonly output: number; readonly cacheWrite: number; readonly cacheRead: number }>>;
  /** The current process's `modelUsage` totals at its last result (for a CLI without `model_usage_since_last_result`). */
  readonly totals: Readonly<Record<string, ModelShare>>;
}

export const EMPTY_PENDING: PendingState = Object.freeze({ session: null, messages: Object.freeze({}), totals: Object.freeze({}) });

const num = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? Math.trunc(v) : 0);
const cost = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : null);

/** A `ModelUsage`-shaped object as a share. */
function shareOf(v: unknown): ModelShare {
  const r = (typeof v === "object" && v !== null ? v : {}) as Record<string, unknown>;
  return {
    input: num(r.inputTokens),
    output: num(r.outputTokens),
    cacheWrite: num(r.cacheCreationInputTokens),
    cacheRead: num(r.cacheReadInputTokens),
    thinking: num(r.thinkingTokens),
    costUsd: cost(r.costUSD),
  };
}

/** A per-model map from an object, null-prototype (model names come from the stream). */
function modelsOf(v: unknown): Record<string, ModelShare> {
  const out = Object.create(null) as Record<string, ModelShare>;
  if (typeof v !== "object" || v === null || Array.isArray(v)) return out;
  for (const [model, usage] of Object.entries(v as Record<string, unknown>)) {
    if (model === "" || model.length > 120) continue;
    out[model] = shareOf(usage);
  }
  return out;
}

const isZero = (s: ModelShare): boolean => s.input + s.output + s.cacheWrite + s.cacheRead === 0;

/** `next - prev` per field, floored at 0 (a CLI's totals only grow within one process). */
function minus(next: ModelShare, prev: ModelShare | undefined): ModelShare {
  if (prev === undefined) return next;
  const d = (a: number, b: number): number => Math.max(0, a - b);
  return {
    input: d(next.input, prev.input),
    output: d(next.output, prev.output),
    cacheWrite: d(next.cacheWrite, prev.cacheWrite),
    cacheRead: d(next.cacheRead, prev.cacheRead),
    thinking: d(next.thinking, prev.thinking),
    costUsd: next.costUsd === null ? null : Math.max(0, next.costUsd - (prev.costUsd ?? 0)),
  };
}

/**
 * Whether stream line `m` shows a new CLI process in a log whose current process is `session`'s: its `SessionStart` hook
 * as it starts or resumes (Loomwright's plugin always has one; `compact` and `clear` run inside a process), or an `init`
 * of another session. A restart that shows neither is read as the same process, so its lost turn is left out, never
 * counted twice. Evidence: `docs/OPEN_QUESTIONS.md`, "SessionStart fires on a resume too".
 */
function startsProcess(m: Record<string, unknown>, session: string | null, current: string | null): boolean {
  if (m.type !== "system") return false;
  if (m.subtype === "hook_started") return m.hook_name === "SessionStart:startup" || m.hook_name === "SessionStart:resume";
  return m.subtype === "init" && session !== null && current !== null && session !== current;
}

/** The partial share for `pending`'s assistant messages, or `undefined` when it holds none. */
function partialOf(pending: PendingState): UsageShare | undefined {
  const ids = Object.keys(pending.messages);
  if (ids.length === 0) return undefined;
  const models = Object.create(null) as Record<string, ModelShare>;
  for (const id of ids) {
    const m = pending.messages[id];
    if (m === undefined) continue;
    const prev = models[m.model];
    models[m.model] = {
      input: (prev?.input ?? 0) + m.input,
      output: (prev?.output ?? 0) + m.output,
      cacheWrite: (prev?.cacheWrite ?? 0) + m.cacheWrite,
      cacheRead: (prev?.cacheRead ?? 0) + m.cacheRead,
      thinking: 0,
      costUsd: null,
    };
  }
  return { key: `partial:${pending.session ?? "unknown"}:${ids.sort().at(-1) as string}`, session: pending.session, partial: true, models };
}

/**
 * Reads complete stream-json lines (`text` ends at a newline; the caller keeps the rest for the next read). `ended`:
 * the session's process is known to have ended (its `.died` marker), so a turn with no result is flushed as partial.
 * Lines that are not JSON objects (Loomwright's launch notes) are skipped. Pure.
 */
export function readStream(text: string, pending: PendingState, ended: boolean): StreamRead {
  const shares: UsageShare[] = [];
  const inits: { session: string; apiKeySource: string | null }[] = [];
  let state: PendingState = pending;
  for (const line of text.split("\n")) {
    if (!line.startsWith("{")) continue;
    let m: Record<string, unknown>;
    try {
      const parsed: unknown = JSON.parse(line);
      if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) continue;
      m = parsed as Record<string, unknown>;
    } catch {
      continue;
    }
    const session = typeof m.session_id === "string" && m.session_id !== "" ? m.session_id.slice(0, 80) : null;
    if (startsProcess(m, session, state.session)) {
      // The last process's unflushed turn ended with no result.
      const p = partialOf(state);
      if (p !== undefined) shares.push(p);
      state = { session, messages: {}, totals: {} };
    }
    if (m.type === "system" && m.subtype === "init") {
      state = { ...state, session: session ?? state.session };
      if (session !== null) inits.push({ session, apiKeySource: typeof m.apiKeySource === "string" ? m.apiKeySource.slice(0, 60) : null });
      continue;
    }
    if (m.type === "assistant") {
      const msg = (typeof m.message === "object" && m.message !== null ? m.message : {}) as Record<string, unknown>;
      const id = typeof msg.id === "string" ? msg.id.slice(0, 120) : undefined;
      const model = typeof msg.model === "string" && msg.model !== "" ? msg.model.slice(0, 120) : undefined;
      if (id === undefined || model === undefined) continue;
      const u = (typeof msg.usage === "object" && msg.usage !== null ? msg.usage : {}) as Record<string, unknown>;
      const prev = state.messages[id];
      const next = {
        model,
        input: Math.max(prev?.input ?? 0, num(u.input_tokens)),
        output: Math.max(prev?.output ?? 0, num(u.output_tokens)),
        cacheWrite: Math.max(prev?.cacheWrite ?? 0, num(u.cache_creation_input_tokens)),
        cacheRead: Math.max(prev?.cacheRead ?? 0, num(u.cache_read_input_tokens)),
      };
      state = { ...state, session: state.session ?? session, messages: { ...state.messages, [id]: next } };
      continue;
    }
    if (m.type === "result") {
      const uuid = typeof m.uuid === "string" && m.uuid !== "" ? m.uuid.slice(0, 80) : undefined;
      const cumulative = modelsOf(m.modelUsage);
      let models: Record<string, ModelShare>;
      if (typeof m.model_usage_since_last_result === "object" && m.model_usage_since_last_result !== null) models = modelsOf(m.model_usage_since_last_result);
      else {
        models = Object.create(null) as Record<string, ModelShare>;
        for (const [model, total] of Object.entries(cumulative)) models[model] = minus(total, state.totals[model]);
      }
      for (const model of Object.keys(models)) if (isZero(models[model] as ModelShare)) delete models[model];
      if (uuid !== undefined && Object.keys(models).length > 0) shares.push({ key: uuid, session: session ?? state.session, partial: false, models });
      state = { session: state.session ?? session, messages: {}, totals: Object.keys(cumulative).length > 0 ? cumulative : state.totals };
    }
  }
  if (ended) {
    const p = partialOf(state);
    if (p !== undefined) shares.push(p);
    state = { ...state, messages: {} };
  }
  return { shares, inits, pending: state };
}

/** A stored `pending_json`, or the empty state for anything that does not read. */
export function pendingOf(json: string | null): PendingState {
  if (json === null) return EMPTY_PENDING;
  try {
    const v = JSON.parse(json) as Partial<PendingState>;
    if (typeof v !== "object" || v === null) return EMPTY_PENDING;
    return {
      session: typeof v.session === "string" ? v.session : null,
      messages: typeof v.messages === "object" && v.messages !== null ? v.messages : {},
      totals: typeof v.totals === "object" && v.totals !== null ? v.totals : {},
    };
  } catch {
    return EMPTY_PENDING;
  }
}

/** Where a share came from. */
export interface ShareSource {
  readonly laneRun: number;
  readonly lane: string;
  /** `lane`, or `phase:<launch-pad|supervisor|drain>`. */
  readonly source: string;
  readonly coordinatorSession: number;
  readonly agent: string;
}

/**
 * Records `shares` once each (per model: `lane_usage` keyed `<share key>:<model>`), and for each newly recorded one a
 * `budget` row (day, the coordinator's session, the agent, no playbook, the model, tokens, the CLI's list-price
 * estimate). Inside one transaction. Answers the counted tokens newly recorded.
 */
export function recordShares(store: Store, from: ShareSource, shares: readonly UsageShare[], at: Date): number {
  const iso = at.toISOString();
  const day = localDay(at);
  let counted = 0;
  store.transaction(() => {
    const claim = store.prepare(
      "INSERT OR IGNORE INTO lane_usage (key, lane_run, lane, source, claude_session, model, counted_tokens, partial, recorded_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
    );
    const budget = store.prepare(
      `INSERT INTO budget (day, session_id, agent, playbook, model, input_tokens, output_tokens, cache_write_tokens, cache_read_tokens, thinking_tokens, cost_usd, recorded_at)
       VALUES (?, ?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    const link = store.prepare("UPDATE lane_usage SET budget_id = ? WHERE key = ?");
    for (const share of shares) {
      for (const [model, s] of Object.entries(share.models)) {
        const key = `${share.key}:${model}`;
        const tokens = s.input + s.output + s.cacheWrite;
        if (claim.run(key, from.laneRun, from.lane, from.source, share.session, model, tokens, share.partial ? 1 : 0, iso).changes === 0) continue;
        const id = budget.run(day, from.coordinatorSession, from.agent, model, s.input, s.output, s.cacheWrite, s.cacheRead, s.thinking, s.costUsd, iso).lastInsertRowid;
        link.run(Number(id), key);
        counted += tokens;
      }
    }
  });
  return counted;
}

/** A run's lane usage, per lane: counted tokens and whether any of it is partial. */
export function laneUsageOf(store: Store, laneRun: number): { readonly lane: string; readonly counted_tokens: number; readonly partial: boolean }[] {
  return store
    .prepare<[number], { lane: string; counted_tokens: number; partial: number }>(
      "SELECT lane, SUM(counted_tokens) AS counted_tokens, MAX(partial) AS partial FROM lane_usage WHERE lane_run = ? GROUP BY lane ORDER BY CAST(substr(lane, 2) AS INTEGER)",
    )
    .all(laneRun)
    .map((r) => ({ lane: r.lane, counted_tokens: r.counted_tokens, partial: r.partial === 1 }));
}
