// D90: who chose a question's answer, as Studio records it.
//
// Loomwright's lane answer file says `source: "human"` for every `lane-answer` (18.18.0's `_lanes_answer_file_write`
// hard-codes it; only `via`, a free word, varies), so it can't tell the owner from the project Manager. Seen live
// 2026-12-13 (run automate-2026-12-09-005520, card #164): the Manager in auto mode chose "Re-plan now", and Studio's
// `approval_decided` event read `{"source":"human","via":"lw-manager","studio_by":null}`, which audit reads as the
// owner's own choice. So Studio writes its own provenance, `answered_by`, on the events it appends (`approval_decided`,
// `lane_answered`, `lane_answer_relayed`), from what the kernel itself knows: which route decided (the owner's API
// route, the Manager's answer tool, a kernel session's `lane-answer` call) and the project's mode at that moment.
// Loomwright's own `source` and `via` are kept beside it as Loomwright's data, never read as Studio's attribution.

import type { Store } from "../store/store.js";

/** Who chose an answer. `loomwright_policy`: Loomwright's lane relay hook; `outside`: nothing Studio ran or saw. */
export type AnswerRole = "owner" | "manager" | "agent" | "loomwright_policy" | "outside";
export const ANSWER_ROLES: readonly AnswerRole[] = Object.freeze(["owner", "manager", "agent", "loomwright_policy", "outside"]);

/** The Manager's mode when it chose: auto mode (D65) or the owner's allowed kinds (D57/D64). */
export type ManagerMode = "auto" | "allowed_kinds";

/** Studio's record of who chose an answer. */
export interface AnsweredBy {
  readonly role: AnswerRole;
  /** The crew member's name for `manager` and `agent`; `null` otherwise. */
  readonly agent: string | null;
  /** For `manager`: its mode when it answered; `null` otherwise or when not recorded. */
  readonly mode: ManagerMode | null;
  /** The kernel session that ran Loomwright's `lane-answer` itself (a run session relaying an answer), when one did. */
  readonly session?: number;
  /** D120: for `owner`, the owner's standing answer (`standing_answers.id`) that chose it, not a click on the card. */
  readonly standing?: number;
}

/** The Manager's own answer (D57, D64, D65). Pure. */
export function managerAnsweredBy(agent: string, auto: boolean): AnsweredBy {
  return { role: "manager", agent, mode: auto ? "auto" : "allowed_kinds" };
}

/** The owner's own answer (the API route, the CLI, a channel the owner paired). */
export const OWNER_ANSWERED_BY: AnsweredBy = Object.freeze({ role: "owner", agent: null, mode: null });

/** Whether `agent` is any saved project's Manager. */
export function isProjectManager(store: Store, agent: string): boolean {
  return store.prepare<[string], number>("SELECT 1 FROM loomwright_project_crew c JOIN saved_workspaces w ON w.id = c.workspace_id WHERE c.manager = ? LIMIT 1").pluck().get(agent) !== undefined;
}

/** Whether the project whose Manager is `agent` has auto mode on now (D65). */
export function managerAutoMode(store: Store, agent: string): boolean {
  return (
    store
      .prepare<[string], number>(
        `SELECT 1 FROM loomwright_project_crew c JOIN saved_workspaces w ON w.id = c.workspace_id JOIN project_question_settings s ON s.workspace_id = c.workspace_id WHERE c.manager = ? AND s.auto_mode = 1 LIMIT 1`,
      )
      .pluck()
      .get(agent) !== undefined
  );
}

/**
 * Who `by` is, as a `lane_answered` or `approval_decided` event names it: `owner`, the kernel (`null`), or a crew
 * member, read as the Manager when it is a project's Manager. `mode` is the one recorded with it, if any.
 */
export function answeredByName(store: Store, by: string | null, mode: ManagerMode | null = null, session?: number): AnsweredBy | undefined {
  if (by === null || by === "kernel") return undefined;
  if (by === "owner") return OWNER_ANSWERED_BY;
  const manager = isProjectManager(store, by);
  return { role: manager ? "manager" : "agent", agent: by, mode: manager ? mode : null, ...(session === undefined ? {} : { session }) };
}

/** `v` as an `AnsweredBy` when it reads as one (a stored event field), else `undefined`. Pure. */
export function answeredByOf(v: unknown): AnsweredBy | undefined {
  if (typeof v !== "object" || v === null || Array.isArray(v)) return undefined;
  const o = v as Record<string, unknown>;
  if (!(ANSWER_ROLES as readonly unknown[]).includes(o.role)) return undefined;
  const mode = o.mode === "auto" || o.mode === "allowed_kinds" ? o.mode : null;
  return {
    role: o.role as AnswerRole,
    agent: typeof o.agent === "string" ? o.agent : null,
    mode,
    ...(typeof o.session === "number" && Number.isSafeInteger(o.session) ? { session: o.session } : {}),
    ...(o.role === "owner" && typeof o.standing === "number" && Number.isSafeInteger(o.standing) && o.standing > 0 ? { standing: o.standing } : {}),
  };
}

/** `mode` as a `ManagerMode`, else `null`. Pure. */
export function managerModeOf(v: unknown): ManagerMode | null {
  return v === "auto" || v === "allowed_kinds" ? v : null;
}

/**
 * D117: Loomwright's `--answered-by` words for an answer someone other than the owner chose (`manager, auto mode`), so
 * its run-file line reads `<lane> answered <gate>: <label> (by <who>, via <client>)`, never `owner answered`; `undefined`
 * for the owner's own answer (Loomwright's default before 19.5.3; D330's `answeredByFlag` names the owner from there). Only letters, digits, space and `_.,-`, at most 48 (Loomwright
 * refuses anything else). Pure.
 */
export function answeredByWords(by: AnsweredBy | undefined): string | undefined {
  if (by === undefined || by.role === "owner") return undefined;
  if (by.role === "manager") return by.mode === "auto" ? "manager, auto mode" : by.mode === "allowed_kinds" ? "manager, allowed kinds" : "manager";
  const name = (by.agent ?? "").replace(/[^A-Za-z0-9 _.,-]/g, "").slice(0, 40);
  return name === "" ? by.role.replace(/_/g, " ") : `agent ${name}`;
}

/** Loomwright's `--via` word for an answer Studio sends: `studio` for the owner's, `studio-manager` for the Manager's. */
export function viaFor(by: string | undefined): string {
  return by === undefined || by === "owner" ? "studio" : "studio-manager";
}
