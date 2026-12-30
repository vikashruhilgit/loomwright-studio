// D160: why the kernel started a session. Every caller that starts one says why (`StartSessionParams.startReason`), and
// the session manager writes it on the row in the insert that creates it (`sessions.start_reason`,
// `sessions.start_detail_json`, migration 45). A row from before migration 45 reads null, which the API reports as
// `unknown`; nothing is backfilled.
//
// Mechanism only (invariant 1): this names where a session came from. It never decides what is too much; the owner's
// usage checks (D161) do, on thresholds the owner sets.
//
// The kinds, and where each comes from:
// - `owner_chat`: the owner's own message to Wright or a crew member (chat, console, the `studio ask` CLI), the owner's
//   decision on a card continuing its conversation, what came of a browser task they asked for (D230), or a Requirements
//   conversation turn.
// - `playbook_trigger`: a playbook's run, from its trigger or a manual run (`../playbooks/runs.ts`), or its dry run.
// - `coordinator_wake`: a kernel wake of a parallel run's coordinator (`../loomwright/coordinator-wake.ts`), with its
//   keys and the owners that asked for it (`lane_watch`, `watchdog`, `run_step`, `refill`, …).
// - `manager_check`: a project Manager's wake (`lw-manager-*`, `../automate/run-events.ts`): the stop judge after a run
//   session ends, or a wake for a lane question, a card or a run state.
// - `run_work`: a Loomwright run session the kernel launched that no wake started: a backlog start, a PR drain
//   (`review_pr`), a merge of a parked item, the owner's Resume or Continue, a cockpit command run.
// - `message`: a message from another session or crew member (`from_agent`, `../agents/delegate.ts`).
// - `owner_help`: a check of a question card the owner asked for with "Help me decide" (`../loomwright/card-check.ts`, D199).
// - `owner_ask`: a model's view of "How Loomwright is doing", which the owner pressed for (`../loomwright/doing-ask.ts`, D287).
// - `other`: anything else the kernel queues (a machine-watch wake, a version note), and any start that named no reason.
//
// Overhead is the kernel's own coordination, not the owner's work: `coordinator_wake`, `manager_check` and `message`.

import { SessionError } from "./types.js";

/** Every start reason, in the order the Budget & audit page lists them. */
export const START_REASON_KINDS = Object.freeze(["owner_chat", "playbook_trigger", "run_work", "coordinator_wake", "manager_check", "message", "owner_help", "owner_ask", "other"] as const);

export type StartReasonKind = (typeof START_REASON_KINDS)[number];

/** What a row from before migration 45 reads as (never written). */
export const UNKNOWN_START_REASON = "unknown";

/** The reasons that are the kernel's coordination rather than work the owner asked for. */
export const OVERHEAD_START_REASONS: readonly StartReasonKind[] = Object.freeze(["coordinator_wake", "manager_check", "message"]);

/** A detail value: a short string, a number, a boolean, null, or a short list of short strings. */
export type StartDetailValue = string | number | boolean | null | readonly string[];

export interface StartReason {
  readonly kind: StartReasonKind;
  /** At most `MAX_DETAIL_KEYS` keys; read only by the API and the usage checks, never by a session. */
  readonly detail?: Readonly<Record<string, StartDetailValue>>;
}

const MAX_DETAIL_KEYS = 12;
const MAX_STRING = 300;
const MAX_LIST = 20;
const DETAIL_KEY = /^[a-z][a-z0-9_]{0,39}$/;

export function isStartReasonKind(value: unknown): value is StartReasonKind {
  return typeof value === "string" && (START_REASON_KINDS as readonly string[]).includes(value);
}

export function isOverheadReason(kind: string): boolean {
  return (OVERHEAD_START_REASONS as readonly string[]).includes(kind);
}

/**
 * The reason as the manager stores it: `{kind, detail_json}`. Absent reads `other` with no detail. A malformed one
 * (an unknown kind, a detail that is not a small flat object of the allowed values) is `invalid_params`, before any row.
 * Strings are clipped to `MAX_STRING` and lists to `MAX_LIST`, so a caller passing untrusted text (a wake reason) can't
 * grow the row.
 */
export function storedStartReason(reason: unknown): { readonly kind: StartReasonKind; readonly detail_json: string | null } {
  if (reason === undefined) return { kind: "other", detail_json: null };
  if (typeof reason !== "object" || reason === null || Array.isArray(reason)) throw new SessionError("invalid_params", "startReason must be an object");
  const r = reason as Record<string, unknown>;
  if (!isStartReasonKind(r.kind)) throw new SessionError("invalid_params", `startReason.kind must be one of ${START_REASON_KINDS.join(", ")}`);
  if (r.detail === undefined) return { kind: r.kind, detail_json: null };
  if (typeof r.detail !== "object" || r.detail === null || Array.isArray(r.detail)) throw new SessionError("invalid_params", "startReason.detail must be an object");
  const entries = Object.entries(r.detail as Record<string, unknown>);
  if (entries.length > MAX_DETAIL_KEYS) throw new SessionError("invalid_params", `startReason.detail has more than ${MAX_DETAIL_KEYS} keys`);
  const out: Record<string, StartDetailValue> = {};
  for (const [k, v] of entries) {
    if (!DETAIL_KEY.test(k)) throw new SessionError("invalid_params", `startReason.detail key ${JSON.stringify(k.slice(0, 40))} is not a lower-case name`);
    if (v === undefined) continue;
    if (v === null || typeof v === "boolean") out[k] = v;
    else if (typeof v === "number" && Number.isFinite(v)) out[k] = v;
    else if (typeof v === "string") out[k] = v.slice(0, MAX_STRING);
    else if (Array.isArray(v) && v.every((x) => typeof x === "string")) out[k] = (v as string[]).slice(0, MAX_LIST).map((x) => x.slice(0, MAX_STRING));
    else throw new SessionError("invalid_params", `startReason.detail.${k} must be a string, number, boolean, null or list of strings`);
  }
  return { kind: r.kind, detail_json: Object.keys(out).length === 0 ? null : JSON.stringify(out) };
}

/** A stored row's reason, read back: an unknown or null kind reads `unknown`, a damaged detail reads none. Never throws. */
export function readStartReason(kind: unknown, detailJson: unknown): { readonly kind: StartReasonKind | typeof UNKNOWN_START_REASON; readonly detail: Readonly<Record<string, unknown>> | null } {
  const k = isStartReasonKind(kind) ? kind : UNKNOWN_START_REASON;
  if (typeof detailJson !== "string") return { kind: k, detail: null };
  try {
    const parsed: unknown = JSON.parse(detailJson);
    return { kind: k, detail: typeof parsed === "object" && parsed !== null && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : null };
  } catch {
    return { kind: k, detail: null };
  }
}

/** The `source_ref` prefix of a queued message (`lw-manager-stop:918` → `lw-manager-stop`), or null. */
export function refPrefixOf(sourceRef: string | null | undefined): string | null {
  if (typeof sourceRef !== "string" || sourceRef === "") return null;
  const i = sourceRef.indexOf(":");
  return (i < 0 ? sourceRef : sourceRef.slice(0, i)).slice(0, 60);
}

/** The Manager's stop judge: the wake `../automate/run-events.ts` queues when a run session ends. */
const MANAGER_STOP_PREFIX = "lw-manager-stop";

/**
 * The reason of a brain message's session (`../brain/handler.ts`), from the kernel-written queue `source_ref` and the
 * message row's `source` (`messageSourceOf`, or `ask` for the CLI). A Manager wake is told by its ref (D78's prefixes,
 * passed in as `managerWake` so this module imports nothing of the automate tree), a crew member's message by its
 * `agent:` source, a playbook trigger's by `trigger:`, an approval's decision by `approval:`, a browser
 * task's by `browser:`. Any other kernel-queued
 * message (it carries a ref) is `other`, named by its ref prefix; a message with no ref is the owner's.
 */
export function brainStartReason(input: { readonly sourceRef: string | null; readonly source: string; readonly managerWake: boolean; readonly agent: string }): StartReason {
  const prefix = refPrefixOf(input.sourceRef);
  if (input.managerWake || prefix === "lw-manager-reply") {
    return { kind: "manager_check", detail: { judge: prefix === MANAGER_STOP_PREFIX ? "stop" : prefix === "lw-manager-advise" ? "advise" : "wake", ref: prefix, ...stopSessionOf(input.sourceRef) } };
  }
  if (input.source.startsWith("agent:")) return { kind: "message", detail: { from: input.source.slice("agent:".length) } };
  if (input.source.startsWith("trigger:")) return { kind: "playbook_trigger", detail: { trigger: input.source.slice("trigger:".length) } };
  if (input.source.startsWith("approval:")) return { kind: "owner_chat", detail: { via: "approval", approval: input.source.slice("approval:".length) } };
  if (input.source.startsWith("browser:")) return { kind: "owner_chat", detail: { via: "browser", task: input.source.slice("browser:".length) } };
  if (prefix !== null && prefix !== "approval") return { kind: "other", detail: { ref: prefix } };
  return { kind: "owner_chat", detail: { via: input.source === "ask" ? "cli" : "chat" } };
}

/** The ended session a stop judge's ref names (`lw-manager-stop:<session>`). */
function stopSessionOf(sourceRef: string | null): { readonly of_session?: number } {
  const m = /^lw-manager-stop:([1-9]\d*)/.exec(sourceRef ?? "");
  return m === null ? {} : { of_session: Number(m[1]) };
}

/** A playbook run's reason (`../playbooks/runs.ts`, `../playbooks/dry-run.ts`). */
export function playbookStartReason(playbook: number, extra: Readonly<Record<string, StartDetailValue>> = {}): StartReason {
  return { kind: "playbook_trigger", detail: { playbook, ...extra } };
}
