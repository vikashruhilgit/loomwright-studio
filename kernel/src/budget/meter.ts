import type { SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import type { Store } from "../store/store.js";
import {
  agentCountedTokens,
  appendEvent,
  clockOf,
  fallbackOptedIn,
  finiteNonNegative,
  noteAgentLimitReached,
  noteApiKeyCeilingReached,
  notePlaybookLimitReached,
  parseApiKeyFallbackPolicy,
  playbookApiKeySpendUsd,
  playbookCountedTokens,
  playbookKey,
  playbookTokenLimit,
  resolveAgentLimits,
} from "./internal.js";
import type { Clock, EventRef } from "./internal.js";
import { DEFAULT_BUDGET_CONFIG, validateBudgetConfig } from "./types.js";
import type { AgentLimitsLookup, BudgetAuth, BudgetConfig, BudgetDeps, BudgetOptions, UsageTotals } from "./types.js";
import { allowedFrom, goesOn, liveMetered, noteReached } from "./token-limits.js";
import { usageChecksOnMeter } from "./usage-checks.js";

/** The token components compared to tell a running total from a fresh baseline. */
const MONOTONIC_KEYS = ["inputTokens", "outputTokens", "cacheCreationInputTokens", "cacheReadInputTokens"] as const;

const ZERO: UsageTotals = {
  inputTokens: 0,
  outputTokens: 0,
  cacheCreationInputTokens: 0,
  cacheReadInputTokens: 0,
  thinkingTokens: 0,
  costUSD: 0,
};

type Totals = Record<string, UsageTotals>;

/** Normalise one `ModelUsage` (or a stored total): unknown or bad numbers read as 0, tokens as integers. */
function readTotals(value: unknown): UsageTotals {
  const v = (typeof value === "object" && value !== null ? value : {}) as Record<string, unknown>;
  const tokens = (key: string): number => Math.trunc(finiteNonNegative(v[key]));
  return {
    inputTokens: tokens("inputTokens"),
    outputTokens: tokens("outputTokens"),
    cacheCreationInputTokens: tokens("cacheCreationInputTokens"),
    cacheReadInputTokens: tokens("cacheReadInputTokens"),
    thinkingTokens: tokens("thinkingTokens"),
    costUSD: finiteNonNegative(v.costUSD),
  };
}

/**
 * A null-prototype totals map: model names come from the stream, so a model
 * named `constructor` or `__proto__` is an ordinary own key, never an
 * inherited member read back as a stored total (or a prototype written).
 */
function emptyTotals(): Totals {
  return Object.create(null) as Totals;
}

function readTotalsMap(value: unknown): Totals {
  const out = emptyTotals();
  if (typeof value !== "object" || value === null || Array.isArray(value)) return out;
  for (const [model, usage] of Object.entries(value)) out[model] = readTotals(usage);
  return out;
}

function isZero(t: UsageTotals): boolean {
  return (
    t.inputTokens === 0 &&
    t.outputTokens === 0 &&
    t.cacheCreationInputTokens === 0 &&
    t.cacheReadInputTokens === 0 &&
    t.thinkingTokens === 0 &&
    t.costUSD === 0
  );
}

function minus(a: UsageTotals, b: UsageTotals): UsageTotals {
  return {
    inputTokens: a.inputTokens - b.inputTokens,
    outputTokens: a.outputTokens - b.outputTokens,
    cacheCreationInputTokens: a.cacheCreationInputTokens - b.cacheCreationInputTokens,
    cacheReadInputTokens: a.cacheReadInputTokens - b.cacheReadInputTokens,
    // Not compared for the baseline: `thinkingTokens` can be absent on a
    // resumed session that began on an older CLI (sdk.d.ts), and the cost is
    // a float estimate. Neither may go negative.
    thinkingTokens: Math.max(0, a.thinkingTokens - b.thinkingTokens),
    costUSD: Math.max(0, a.costUSD - b.costUSD),
  };
}

interface SessionUsageRow {
  readonly sdk_session_id: string | null;
  readonly agent: string | null;
  readonly task_id: number | null;
  /** `sessions.playbook` (migration 13): the playbook the session runs for, or null. */
  readonly playbook: number | null;
  readonly model_usage_json: string | null;
}

interface PlaybookLimitRow {
  readonly slug: string;
  readonly token_limit_per_day: unknown;
  readonly api_key_fallback_json: string | null;
}

/**
 * Meters every session's token use from `result.modelUsage` (D24, D26, Q3).
 *
 * `modelUsage` is per model and cumulative for the SDK session, across
 * resumes (OPEN_QUESTIONS Q3/p7), so each result carries the running total.
 * The meter keeps the last totals per session in `sessions.model_usage_json`
 * and writes only the delta to `budget`, attributed to the budget day the
 * result arrived on. Per-message usage is never read (it under-reports).
 *
 * - A model whose new total is lower than the stored one in any token
 *   component is a fresh baseline (for example a mid-session `/clear`): the
 *   new total is added in full and a `budget_baseline_reset` event recorded.
 * - A result whose `modelUsage` is empty or all zero is ignored with a
 *   `budget_usage_ignored` event. `@anthropic-ai/claude-agent-sdk` 0.3.284
 *   `sdk.d.ts` (the `modelUsage` and `total_cost_usd` docs on `SDKResultSuccess`
 *   / `SDKResultError`) says crash/startup-error results may carry zeroed
 *   values; that is not probed live yet, and ignoring a zeroed result is the
 *   safe choice either way: taking 0 as the baseline would count the next real
 *   total twice.
 * - A model missing from a new result keeps its stored total.
 * - A row with no stored totals yet starts from the latest earlier row on the
 *   same SDK session (`#inheritedTotals`): a thread continuation is a new row
 *   resuming that SDK session, whose totals already include the earlier rows'.
 *
 * Limit of the design (`kill -9`): tokens spent after the last `result` the
 * kernel recorded (a kernel killed mid-stream, or before this transaction
 * committed) are not in `budget` yet. A resume of the same SDK session
 * reports them inside its first result's cumulative total, so the delta
 * catches up then (p7); a session that is never resumed loses them.
 *
 * After recording, when the session's agent has a daily limit and its counted
 * tokens for the day reach it, one `budget_limit_reached` event and one
 * `notify` are appended, once per agent-day. The limit is read the way
 * admission reads it (`resolveAgentLimits`: the `agentLimits` lookup, else
 * the static config), at every result; an agent whose limits cannot be read
 * (a lookup refusal or throw) records nothing here, because a broken settings
 * file must never fail a metered result (admission refuses the agent's next
 * start on it). The running session is not touched: it finishes its current
 * turn, and admission refuses the agent's next start (AC2). When the owner
 * chose to be told instead (D327, `./token-limits.ts`), neither is written: a
 * quiet notice is, and nothing is refused.
 *
 * A playbook's session (`sessions.playbook` set) writes that playbook's id to
 * every `budget` row it records, so its usage counts toward its agent, its
 * playbook and the day alike. When the playbook's `token_limit_per_day` is set
 * and its counted tokens for the day reach it, one `playbook_limit_reached`
 * event and one `notify` are appended, once per playbook-day; the playbook
 * gate refuses its next start. A damaged stored limit is skipped here (the
 * gate refuses on it).
 *
 * When the playbook opts in to the D28 API-key fallback and its spend
 * (`playbookApiKeySpendUsd`) reaches the policy's dollar ceiling, one
 * `api_key_ceiling_reached` event and one `notify` are appended, once per
 * playbook and ceiling (spend never resets, so the crossing is final). This
 * is a record only: a session running on the API key is not stopped here,
 * and the gate admits no new one on it.
 */
export class BudgetMeter {
  readonly #store: Store;
  readonly #auth: BudgetAuth;
  readonly #config: BudgetConfig;
  readonly #agentLimits: ((agent: string) => AgentLimitsLookup) | undefined;
  readonly #clock: Clock;

  constructor(options: BudgetOptions, deps: BudgetDeps = {}) {
    this.#store = options.store;
    this.#auth = options.authProvider;
    this.#config = validateBudgetConfig(options.config ?? DEFAULT_BUDGET_CONFIG);
    this.#agentLimits = options.agentLimits;
    this.#clock = clockOf(deps);
  }

  /** Record a `result` message's usage for session `sessionId`. Every other message is ignored. */
  observe(sessionId: number, message: SDKMessage): void {
    if (message.type !== "result") return;
    const now = this.#clock.now();
    const at = now.toISOString();
    const day = this.#clock.dayOf(now);
    const raw = (message as { modelUsage?: unknown }).modelUsage;

    this.#store.transaction(() => {
      const row = this.#store
        .prepare<[number], SessionUsageRow>(
          "SELECT sdk_session_id, agent, task_id, playbook, model_usage_json FROM sessions WHERE id = ?",
        )
        .get(sessionId);
      const ref: EventRef = { sessionId, taskId: row?.task_id ?? null };
      if (row === undefined) {
        appendEvent(this.#store, "budget_usage_ignored", ref, { reason: "unknown_session", subtype: message.subtype }, at);
        return;
      }

      const incoming = readTotalsMap(raw);
      const models = Object.keys(incoming);
      if (models.length === 0 || models.every((m) => isZero(incoming[m] ?? ZERO))) {
        appendEvent(
          this.#store,
          "budget_usage_ignored",
          ref,
          { reason: models.length === 0 ? "empty_model_usage" : "zeroed_model_usage", subtype: message.subtype },
          at,
        );
        return;
      }

      const stored = this.#readStored(row.model_usage_json ?? this.#inheritedTotals(sessionId, row.sdk_session_id), ref, at);
      const merged: Totals = Object.assign(emptyTotals(), stored);
      const insert = this.#store.prepare(
        `INSERT INTO budget (day, session_id, agent, playbook, model, input_tokens, output_tokens, cache_write_tokens,
                             cache_read_tokens, thinking_tokens, cost_usd, recorded_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      );
      const playbook = row.playbook === null ? null : playbookKey(row.playbook);
      for (const model of models) {
        const next = incoming[model] ?? ZERO;
        // A zeroed entry beside real ones carries no information: keep the stored total.
        if (isZero(next)) continue;
        const prev = stored[model];
        let delta: UsageTotals;
        if (prev === undefined) delta = next;
        else if (MONOTONIC_KEYS.every((k) => next[k] >= prev[k])) delta = minus(next, prev);
        else {
          delta = next;
          appendEvent(this.#store, "budget_baseline_reset", ref, { model, previous: prev, current: next }, at);
        }
        merged[model] = next;
        if (isZero(delta)) continue;
        insert.run(
          day,
          sessionId,
          row.agent,
          playbook,
          model,
          delta.inputTokens,
          delta.outputTokens,
          delta.cacheCreationInputTokens,
          delta.cacheReadInputTokens,
          delta.thinkingTokens,
          delta.costUSD,
          at,
        );
      }
      this.#store
        .prepare("UPDATE sessions SET model_usage_json = ?, updated_at = ? WHERE id = ?")
        .run(JSON.stringify(merged), at, sessionId);
      // D327: what was counted while the session worked is in these rows now.
      liveMetered(this.#store, sessionId);

      if (row.agent !== null) this.#checkLimit(row.agent, day, now, ref, at);
      if (row.playbook !== null) this.#checkPlaybookLimit(row.playbook, day, now, ref, at);
    });
    // D161: the owner's usage checks, live on the meter for a running session (throttled; never fails the result).
    usageChecksOnMeter(this.#store, now);
  }

  /**
   * The baseline of a row with no totals of its own: the totals of the latest
   * EARLIER row on the same SDK session that has some, else null. `modelUsage`
   * is cumulative per SDK session, not per row (p7), and a thread continuation
   * is a new row resuming an earlier row's SDK session, so its first result
   * carries every earlier row's usage; without this it would be recorded again
   * (seen live 2026-11-16: recorded API-key spend $6.42 against $4.21 billed).
   * A row with no SDK session id never inherits.
   */
  #inheritedTotals(sessionId: number, sdkSessionId: string | null): string | null {
    if (sdkSessionId === null) return null;
    return (
      this.#store
        .prepare<[string, number], string>(
          `SELECT model_usage_json FROM sessions
            WHERE sdk_session_id = ? AND id < ? AND model_usage_json IS NOT NULL
            ORDER BY id DESC LIMIT 1`,
        )
        .pluck()
        .get(sdkSessionId, sessionId) ?? null
    );
  }

  /** The stored totals; an unreadable value is a fresh baseline, recorded as such. */
  #readStored(json: string | null, ref: EventRef, at: string): Totals {
    if (json === null) return emptyTotals();
    try {
      return readTotalsMap(JSON.parse(json));
    } catch {
      appendEvent(this.#store, "budget_baseline_reset", ref, { reason: "stored_totals_unreadable" }, at);
      return emptyTotals();
    }
  }

  #checkLimit(agent: string, day: string, now: Date, ref: EventRef, at: string): void {
    let limit: number | undefined;
    try {
      const limits = resolveAgentLimits(this.#config, this.#agentLimits, agent);
      // A settings refusal is admission's to act on: skipped here, never thrown (see the class doc).
      limit = limits.ok ? limits.tokensPerDay : undefined;
    } catch {
      limit = undefined;
    }
    if (limit === undefined) return;
    const counted = agentCountedTokens(this.#store, agent, day);
    const of = { scope: "agent", key: agent } as const;
    if (counted < allowedFrom(this.#store, of, day) + limit) return;
    const choice = goesOn(this.#store, of) ? "tell" : "wait";
    noteReached(this.#store, { of, day, limit, used: counted, choice, session: ref.sessionId }, at);
    if (choice === "tell") return;
    noteAgentLimitReached(
      this.#store,
      this.#auth,
      { agent, day, countedTokens: counted, limit, retryAt: this.#clock.startOfNextDay(now).toISOString(), ref },
      at,
    );
  }

  #checkPlaybookLimit(id: number, day: string, now: Date, ref: EventRef, at: string): void {
    const playbook = this.#store
      .prepare<[number], PlaybookLimitRow>(
        "SELECT slug, token_limit_per_day, api_key_fallback_json FROM playbooks WHERE id = ?",
      )
      .get(id);
    if (playbook === undefined) return;
    // The two checks are independent: no daily limit (or a damaged one) never skips the ceiling.
    const limit = playbookTokenLimit(playbook.token_limit_per_day);
    if (limit !== null && limit !== undefined) {
      const counted = playbookCountedTokens(this.#store, id, day);
      const of = { scope: "playbook", key: String(id) } as const;
      const reached = counted >= allowedFrom(this.#store, of, day) + limit;
      const choice = goesOn(this.#store, of) ? "tell" : "wait";
      if (reached) noteReached(this.#store, { of, day, limit, used: counted, choice, session: ref.sessionId }, at);
      if (reached && choice === "wait") {
        notePlaybookLimitReached(
          this.#store,
          this.#auth,
          {
            playbook: id,
            slug: playbook.slug,
            day,
            countedTokens: counted,
            limit,
            retryAt: this.#clock.startOfNextDay(now).toISOString(),
            ref,
          },
          at,
        );
      }
    }
    const policy = parseApiKeyFallbackPolicy(playbook.api_key_fallback_json);
    if (!fallbackOptedIn(policy)) return;
    const spendUsd = playbookApiKeySpendUsd(this.#store, id);
    if (spendUsd < policy.dollarCeilingUsd) return;
    noteApiKeyCeilingReached(
      this.#store,
      this.#auth,
      { playbook: id, slug: playbook.slug, spendUsd, ceilingUsd: policy.dollarCeilingUsd, ref },
      at,
    );
  }
}
