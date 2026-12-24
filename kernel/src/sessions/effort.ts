// D197: an agent's saved effort, applied to its sessions. The Agent SDK's `effort` option, probed on 0.3.284
// (docs/evidence/p24-effort-option.md): the level reaches the request on a start and on a resume (a resume given none
// goes back to the model's default); a level the model doesn't take is lowered or dropped by the CLI without a word; a
// word that is no level is ignored with a line on stderr; and an inherited CLAUDE_CODE_EFFORT_LEVEL beats the option.
// So the kernel decides here what to send, and says what it did not send in the session's `session_effort` event.
// No SDK value import: the `studio` CLI and the feature modules read `EFFORT_LEVELS` from here.
import type { EffortLevel } from "@anthropic-ai/claude-agent-sdk";

/** The levels the SDK's `effort` option takes, lowest first. */
export const EFFORT_LEVELS = Object.freeze(["low", "medium", "high", "xhigh", "max"] as const satisfies readonly EffortLevel[]);

/** The CLI's own override, dropped from a launch for an agent with a level saved, sent or not: it would win over both. */
export const EFFORT_ENV = "CLAUDE_CODE_EFFORT_LEVEL";

/**
 * Recorded once per start or resume of a session whose agent has an effort saved: `{saved, sent, model, reason,
 * checked}`. `checked: false`: no model list named the model, so a level the model does not take may still have been
 * sent, and the CLI then lowers or drops it. */
export const SESSION_EFFORT_EVENT = "session_effort";

/** Why a saved level was not sent; the session then runs on its model's own default. */
export type EffortUnsentReason = "not_a_level" | "model_takes_none" | "level_not_offered";

export interface EffortDecision {
  readonly sent: EffortLevel | undefined;
  readonly reason: EffortUnsentReason | null;
}

export function isEffortLevel(value: unknown): value is EffortLevel {
  return (EFFORT_LEVELS as readonly unknown[]).includes(value);
}

/**
 * What to send for a `saved` level. `offered` is what the provider's model list says the session's model takes;
 * `undefined` when the list was not read or does not name the model. The level is then sent: the CLI knows its models
 * and never fails a session over it.
 */
export function decideEffort(saved: string, offered: readonly string[] | undefined): EffortDecision {
  if (!isEffortLevel(saved)) return { sent: undefined, reason: "not_a_level" };
  if (offered === undefined || offered.includes(saved)) return { sent: saved, reason: null };
  return { sent: undefined, reason: offered.length === 0 ? "model_takes_none" : "level_not_offered" };
}
