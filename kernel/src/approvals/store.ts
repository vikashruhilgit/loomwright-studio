// The `approvals` table's record (migration 11): one row per action waiting
// for the owner, with the exact payload. Created by the kernel's PreToolUse
// rail (a call in the fixed outward set, `source: "rail"`) or by an agent's
// `kernel_approval_request` (`source: "tool"`), or held by the kernel itself
// with no requesting session (lc-2: a Loomwright cockpit action in Ask mode,
// agent `wright`, `source: "tool"`, read back and started by
// `../loomwright/actions.ts`, never applied here); decided by the owner over the
// API (`by: "owner"`). Mechanism only (invariant 1): the payload is stored as
// given and never interpreted (invariant 3). The value sets are closed here,
// in code (migration 11 has no SQL CHECK).
//
// A decision reaches the requesting agent as one queued `message` event
// (`sourceRef: approval:<id>`, so a retried decision never queues twice). An
// approved rail approval is a one-shot grant: the rail lets exactly that
// payload through once, for the same agent (or, for a session with no agent,
// the same session), and records its one use as an `approval_used` event in
// the same transaction as the allow (no new column, no new migration).
//
// A rail approval held from a playbook session (phase 3) may instead be
// approved `always`: the approved/always row IS the standing grant (grant id =
// approval id, no separate store). It lets exactly that payload through for
// the same named agent, from sessions of the same playbook at the same
// version, while that version is still the playbook's current one, until the
// owner revokes it. Each use is an `approval_grant_used` event and a revoke an
// `approval_grant_revoked` event (again no new column, no new migration). It
// never covers a tool in `ALWAYS_HELD_TOOLS`.
//
// A held call to a tool in `KERNEL_APPLIED_ACTIONS` (a kernel tool with a
// kernel-side effect) is applied by the kernel itself when the owner approves
// it `once`: the decision runs the tool's registered applier in its own
// transaction and records the grant as used by the kernel, so the agent never
// has to repeat the call (invariant 2: the kernel owns that transition).
//
// The `studio` CLI loads this feature, so this module imports only kernel
// modules that never load the Agent SDK.
import { setupStateOf } from "./setup-state.js";
import type { SetupState } from "./setup-state.js";
import { emailCardAccount, isMcpKind, mailRow, mcpRow, sendPermissionNeed, storedToolsOf } from "../integrations/mcp/rows.js";
import type { McpKind, SendPermissionNeed } from "../integrations/mcp/rows.js";
import { appendEvent, clip, errorMessage } from "../loop/internal.js";
import { AUTOMATE_RUN_KEY, continuePayloadOf, runContinuationPrompt, runLaunchOf } from "../automate/run-sessions.js";
import { enqueueEvent } from "../loop/queue.js";
import { recordNotification } from "../notifications/record.js";
import { ALWAYS_HELD_TOOLS } from "../sessions/policy.js";
import type { Store } from "../store/store.js";
import { laneAnsweredElsewhereOf, laneTwinOfOf, withdrawReplaced } from "./replace.js";
import type { LaneAnsweredElsewhere, LaneTwinOf } from "./replace.js";
import { answeredByName, answeredByOf } from "./provenance.js";
import type { AnsweredBy } from "./provenance.js";
import { checkOwnerAnswers, ownerQuestionsOf } from "../sessions/owner-question.js";
import { laneDeliveryOf, lostAnswerBehind } from "./lane-delivery.js";
import type { LaneDelivery } from "./lane-delivery.js";
import { shownAdviceOf } from "./advice.js";
import type { CardAdvice } from "./advice.js";
import { mirroredPartsOf } from "../loomwright/lane-mirror.js";
import type { LaneQuestionPart } from "../loomwright/lane-mirror.js";
import { SCOPE_HOLD_ID } from "../loomwright/lanes.js";
import type { OwnerAnswers } from "../sessions/owner-question.js";

/** `approvals.status`. */
export const APPROVAL_STATUSES = ["pending", "approved", "denied"] as const;
export type ApprovalStatus = (typeof APPROVAL_STATUSES)[number];

/** `approvals.decision`. `always` is written only for a rail approval held from a playbook session (a standing grant). */
export const APPROVAL_DECISIONS = ["once", "always", "deny"] as const;
export type ApprovalDecision = (typeof APPROVAL_DECISIONS)[number];

/** Where an approval came from: the kernel's rail (a held tool call) or an agent's `kernel_approval_request`. */
export type ApprovalSource = "rail" | "tool";

/** The audit `events.kind` values this feature writes. */
export const APPROVAL_AUDIT_KINDS = ["approval_requested", "approval_decided", "approval_used", "approval_grant_used", "approval_grant_revoked"] as const;

/**
 * The held actions the kernel applies itself on the owner's `once` approval
 * (full SDK tool names, what a rail payload's `tool` holds). A closed set in
 * code: adding one is a code change with its own review. Every member must
 * also be in `ALWAYS_HELD_TOOLS`, so `always` never reaches one; the
 * composition enforces that at start (`approvalApplierOf` refuses a member
 * missing from it), not only a test. A tool that registers an applier outside
 * this set also refuses the composition.
 *
 * The two charter tools (`kernel_agent_create`, `kernel_agent_update`) are
 * applied by the agents feature's `charter-tools` part (phase 4 item 07): the
 * kernel creates or changes the crew member on the owner's `once`. A
 * composition without their applier records `apply_refused: no_applier` and
 * does nothing.
 *
 * `kernel_memory_propose` is applied by the brain feature (wa-f,
 * `../brain/memory-propose.ts`): the kernel appends the agent's proposed entry,
 * dated, to its own memory file on the owner's `once`.
 *
 * `kernel_skill_propose` is applied by the brain feature too (D52,
 * `../brain/skill-propose.ts`): the kernel writes the agent's proposed skill to
 * `memory/<agent>/skills/<name>.md` on the owner's `once`.
 *
 * `kernel_health_propose` is applied by the automate feature (D70,
 * `../automate/health-propose.ts`): on the owner's `once` the kernel carries the
 * machine watcher's proposal out through the existing guarded path.
 *
 * `kernel_access_request` is applied by the brain feature (D217, `../brain/access.ts`): on the owner's `once` the
 * kernel records that Wright has the access it asked for.
 */
export const KERNEL_APPLIED_ACTIONS = [
  "mcp__kernel__kernel_playbook_enable",
  "mcp__kernel__kernel_agent_create",
  "mcp__kernel__kernel_agent_update",
  "mcp__kernel__kernel_memory_propose",
  "mcp__kernel__kernel_skill_propose",
  "mcp__kernel__kernel_health_propose",
  "mcp__kernel__kernel_access_request",
] as const;

/**
 * The held actions an owner may grant a tracker's tools with (phase 8 item 21b): the crew member's creation
 * and its update. A subset of `KERNEL_APPLIED_ACTIONS`: the grant is applied by the same kernel applier, in the
 * decision's transaction, as the owner's own (`by: "owner"`), never as part of Wright's draft.
 */
export const OWNER_GRANT_ACTIONS = ["mcp__kernel__kernel_agent_create", "mcp__kernel__kernel_agent_update"] as const;

/**
 * The tracker tools the owner ticked on a held create or update, sent with their `once` approval: one MCP kind
 * (`jira`, `clickup`) and server tool names its connection lists (`decideApproval` checks both before it decides
 * anything). Wright's draft can never carry one: only the owner's approve route reads it.
 */
export interface OwnerGrant {
  readonly kind: McpKind;
  readonly tools: readonly string[];
}

/**
 * The held action an owner may approve with a mode (phase 8 item 23c, D50): the playbook enable. The owner's
 * Draft / Live choice on the enable card rides on the `once` approval and is applied by the enable's own applier,
 * in the decision's transaction, as the owner's (`mode_set_by = 'owner'`), never as part of Wright's request (the
 * tool's shape has no `mode`). A subset of `KERNEL_APPLIED_ACTIONS`.
 */
export const OWNER_MODE_ACTIONS = ["mcp__kernel__kernel_playbook_enable"] as const;

/** The modes the owner may approve an enable with: `draft` (no mode change, as before D50) or `live`. */
export const OWNER_MODES = ["draft", "live"] as const;
export type OwnerMode = (typeof OWNER_MODES)[number];

/** Whether `value` is one of `OWNER_MODES`. */
export function isOwnerMode(value: unknown): value is OwnerMode {
  return (OWNER_MODES as readonly unknown[]).includes(value);
}

/** The approval a kernel applier runs on. */
export interface AppliedApproval {
  readonly id: number;
  /** The requesting session (`approvals.requesting_session`). */
  readonly sessionId: number | null;
  /** The `approval_requested` event's `agent`: null when absent, never the stored `unknown`. */
  readonly agent: string | null;
  /** The `approval_requested` event's `subject_version`, null when absent. */
  readonly subjectVersion: number | null;
  /** The `approval_requested` event's id. */
  readonly requestedEventId: number;
  /** The owner's own tracker grant, checked against the connection's stored tool list; present only on a `kernel_agent_create` / `kernel_agent_update` the owner approved with ticks. */
  readonly ownerGrant?: OwnerGrant;
  /**
   * The owner's Draft / Live choice on a held `kernel_playbook_enable` (D50), checked by `decideApproval` before
   * any write; present only when the owner's approve body carried one. Never read from the held input.
   */
  readonly ownerMode?: OwnerMode;
}

/**
 * `applied`: one sentence for the agent ("The kernel enabled …"); `after` runs
 * once the decision committed (a throw is ignored). `refused`: a reason token
 * and one sentence ("The kernel did not enable …: …").
 */
export type ApprovalApplyOutcome = { readonly applied: string; readonly after?: () => void } | { readonly refused: string; readonly text: string };

/** By full tool name: `undefined` when no applier is registered for that tool. Synchronous; runs inside the decision's transaction. */
export type ApprovalApplier = (tool: string, input: unknown, approval: AppliedApproval, store: Store, now: Date) => ApprovalApplyOutcome | undefined;

/** Whether `tool` is one the kernel applies itself. */
function isKernelApplied(tool: string): boolean {
  return (KERNEL_APPLIED_ACTIONS as readonly string[]).includes(tool);
}

/** `requesting_agent` for a session with no agent (migration 11: `NOT NULL`). */
export const UNKNOWN_AGENT = "unknown";

/** The one decider in phase 2 (the CLI and API are the owner's). */
export const OWNER = "owner";

/**
 * Why `always` is refused, in general (ARCHITECTURE: "Always allow" is stored
 * per playbook, never globally). Each refusal's own `message` says which
 * condition failed; this is the CLI's text when an answer carries none.
 */
export const ALWAYS_REFUSED = "always needs an approval the rail held from a playbook session";

export const MAX_APPROVAL_ACTION = 200;
/**
 * The most of a held call's display text (the pre-hold check's, phase 3 item
 * 07) that `studio approvals` prints before its "more characters not shown"
 * mark (phase 8 item 18d), and so the part of a charter display whose head
 * must fit. The display itself is stored whole, up to `MAX_REQUEST_PAYLOAD_JSON`.
 */
export const MAX_APPROVAL_DISPLAY = 4_000;
/**
 * `kernel_approval_request`'s payload, as JSON, at most this many characters,
 * and the most of a held call's display text that is stored (a longer one is
 * cut to it, never refused). The rail stores a held call's payload whole.
 */
export const MAX_REQUEST_PAYLOAD_JSON = 64_000;
/** A held call's subject (`HeldToolVerdict.subject`, e.g. `agent:<member id>`): 1 to this many characters. */
export const MAX_APPROVAL_SUBJECT = 200;
/** `listApprovals` with `all`: at most this many decided approvals (newest first), after every pending one. */
export const MAX_DECIDED_LIST = 500;

/** A refusal: nothing was written. */
export class ApprovalError extends Error {
  readonly code: "no_such_approval" | "approval_not_pending" | "always_not_supported" | "invalid_approval" | "no_such_grant" | "grant_revoked" | "not_a_question";

  constructor(code: ApprovalError["code"], message: string) {
    super(message);
    this.name = "ApprovalError";
    this.code = code;
  }
}

/** One `approvals` row as stored. */
export interface ApprovalRow {
  readonly id: number;
  readonly requesting_agent: string;
  readonly requesting_session: number | null;
  readonly action: string;
  readonly payload_json: string;
  readonly requested_at: string;
  readonly status: ApprovalStatus;
  readonly decision: ApprovalDecision | null;
  readonly decided_by: string | null;
  readonly decided_at: string | null;
  /** The requesting session's playbook (`playbooks.id`, migration 13) when it had one, else null. */
  readonly playbook: number | null;
}

/**
 * The playbook an approval came from: its id, its slug (`playbooks.slug`) and
 * the version the requesting session ran (the `approval_requested` event's
 * `playbook_version`; null when the session recorded none).
 */
export interface ApprovalPlaybook {
  readonly id: number;
  readonly slug: string | null;
  readonly version: number | null;
}

/** An approval as the API and CLI show it: the row with its payload parsed (the stored text when it is not JSON) and its playbook (null for none). */
export interface ApprovalView {
  readonly id: number;
  readonly requesting_agent: string;
  readonly requesting_session: number | null;
  readonly action: string;
  readonly payload: unknown;
  readonly requested_at: string;
  readonly status: ApprovalStatus;
  readonly decision: ApprovalDecision | null;
  readonly decided_by: string | null;
  readonly decided_at: string | null;
  readonly playbook: ApprovalPlaybook | null;
  /** D304: on a setup card, when it was left for later, how it ended and what its runs did. Never in a session's copy. */
  readonly setup?: SetupState;
  /**
   * What the owner is shown about the held call besides its payload: the
   * `approval_requested` event's `display` (a pre-hold check's text, e.g. a
   * playbook enable's values and dry run). Untrusted text: the CLI escapes it.
   * Present only when the event has one.
   */
  readonly display?: string;
  /** For a kernel-applied approval the kernel applied: its sentence (the `approval_decided` event's `applied`). Present only then. */
  readonly applied?: string;
  /** For a kernel-applied approval the kernel refused to apply: the reason token. Present only then, with `apply_detail`. */
  readonly apply_refused?: string;
  /** The refusal's sentence. Untrusted text (it names a playbook): the CLI escapes it. */
  readonly apply_detail?: string;
  /**
   * For an approval the kernel withdrew because a newer held call named the
   * same subject (`withdrawReplaced`): the newer approval's id (the
   * `approval_decided` event's `replaced_by`). Present only then.
   */
  readonly replaced_by?: number;
  /**
   * For an approval the kernel withdrew because the owner discarded its run's
   * attempt (`withdrawForDiscard`, phase 8 item 23s): that run's id (the
   * `approval_decided` event's `withdrawn_for_discard`). Present only then.
   */
  readonly withdrawn_for_discard?: string;
  /** For an answered owner question (28o): the owner's answers, question text to the chosen option(s). Present only then. */
  readonly answers?: Readonly<Record<string, string>>;
  /** The owner's notes on those answers, by question text. Present only when the owner wrote one. */
  readonly notes?: Readonly<Record<string, string>>;
  /** C5: the questions the owner answered by typing instead of picking, with the typed text (also in `answers`). Present only then. */
  readonly other?: Readonly<Record<string, string>>;
  /**
   * C5 (D85): on a pending owner question that takes no typed answer (a lane question's own card, or a coordinator's
   * card that mirrors one, `otherRefusal`), why; a card or channel then offers no Other. Absent when Other is offered.
   */
  readonly other_refused?: string;
  /** For an owner question the kernel withdrew (28o): why (`session_ended`, `kernel_start`). Present only then. */
  readonly withdrawn_question?: string;
  /**
   * Item 11: a lane question's card the kernel closed because the lane was answered without it (`withdrawn_question`
   * `lane_question_answered`): the answer's label, Loomwright's `source` and `via`, and who answered it in Studio (or
   * `null`: outside Studio). Present only then.
   */
  readonly answered_elsewhere?: LaneAnsweredElsewhere;
  /**
   * For a coordinator's question card the kernel closed as answered because the lane question it restated had its answer
   * (`closeAnsweredLaneCard`'s `twinOf`): that lane question. Present only then.
   */
  readonly lane_twin_of?: LaneTwinOf;
  /**
   * D90: on a pending question card held for the owner, when it was held: by the owner ("Leave for me"), or by the
   * kernel when the Manager picked an option Loomwright marks owner-only (D92). No automatic answer path answers it
   * (`./hold.ts`). Present only then.
   */
  readonly owner_hold?: { readonly held_at: string };
  /**
   * D190: on a lane question's card, where an answer Loomwright kept stands (`./lane-delivery.ts`): waiting to be handed
   * to the lane, delivered, lost (`returned_as` asks the question again), or over with the lane or run. The card is
   * decided while it waits, except one the owner held for themselves. Absent when Loomwright took the answer at once.
   */
  readonly lane_delivery?: LaneDelivery;
  /** D190: on the card that asks a lane question again because its kept answer was lost: the earlier card and that answer. */
  readonly asks_again?: { readonly card: number; readonly label: string };
  /**
   * D90: on a decided question card, who chose the answer, as Studio recorded it on the `approval_decided` event
   * (`./provenance.ts`): the owner, the project Manager (with its mode), another crew member, Loomwright's policy, or
   * nothing Studio saw. Present only when the event records it (a card decided before D90 has none).
   */
  readonly answered_by?: AnsweredBy;
  /**
   * D107: on a pending kernel-held action card, its two answers, as every surface draws them (`KERNEL_HELD_CHOICES`):
   * the first approves once, the second denies, and no Always. Absent on every other approval.
   */
  readonly choices?: readonly HeldCardChoice[];
  /** D257: on Gmail's own question, its lasting answer for the email's recipients, in its words. Present only when Gmail offered it. */
  readonly gmail_always?: { readonly label: string };
  /**
   * D169: on a question card, the advice it carries (`./advice.ts`): the Manager's plain summary, a line per option, the
   * recommended option and whether it may be taken in one click; or only Loomwright's own "(Recommended)" mark. Present
   * only when there is some.
   */
  readonly advice?: CardAdvice;
  /**
   * D171: on a Loomwright cockpit action's Ask card (`KERNEL_HELD_CARD_SOURCE`), who started the run it holds, read
   * from that run row's `started_by` (`loomwright_action_runs`), never from the card's agent: the owner, Wright or a
   * report signal. Absent when no run row names the card.
   */
  readonly started_by?: CockpitStarter;
  /** D243: the owner approved it with their phrase, not a press. Present only then. */
  readonly by_voice?: true;
  /** D319: on the question which model reads the pages, the name of the one the owner picked. */
  readonly model_picked?: string;
  /** D220: on a decided email card, what became of it. Absent while Studio is sending. */
  readonly email_send?: EmailSendView;
  /** D251: on a pending card to send an email, what Google hasn't allowed yet, as the connection is now. Absent when a yes can send. */
  readonly email_needs?: SendPermissionNeed;
  /** D226: on a pending email card, the row of the connection it is for. Absent when that account isn't connected any more. */
  readonly email_account?: number;
}

/** Who may start a cockpit run (`../loomwright/actions.ts` `LOOMWRIGHT_ACTION_STARTERS`, read here as stored). */
export type CockpitStarter = "owner" | "wright" | "signal";

/** D171: the starter of the cockpit run whose Ask card is `row`, from the run row; `undefined` for any other card. */
function cockpitStarterOf(store: Store, row: ApprovalRow, payload: unknown): CockpitStarter | undefined {
  if (row.requesting_session !== null || typeof payload !== "object" || payload === null || (payload as { source?: unknown }).source !== KERNEL_HELD_CARD_SOURCE) return undefined;
  const by = store.prepare<[number], string>("SELECT started_by FROM loomwright_action_runs WHERE approval_id = ? ORDER BY id LIMIT 1").pluck().get(row.id);
  return by === "owner" || by === "wright" || by === "signal" ? by : undefined;
}

const COLUMNS = "id, requesting_agent, requesting_session, action, payload_json, requested_at, status, decision, decided_by, decided_at, playbook";

/** The `approval_requested` event's payload text for approval `id`, as SQL over the approvals alias `a`. */
const REQUESTED_EVENT = "SELECT r.payload_json FROM events r WHERE r.kind = 'approval_requested' AND json_extract(r.payload_json, '$.id') = a.id ORDER BY r.id LIMIT 1";

/**
 * `value` as JSON with every object's keys sorted, so the same payload always
 * has the same text (a grant matches it exactly, whatever key order the model
 * sent). Every own key is kept, `__proto__` included. Throws `TypeError` for a
 * value JSON cannot represent.
 */
export function canonicalJson(value: unknown): string {
  const text = JSON.stringify(value, (_key, v: unknown) => {
    if (typeof v !== "object" || v === null || Array.isArray(v)) return v;
    // A null-prototype accumulator: an untrusted `__proto__` key (an own
    // property after `JSON.parse`) is copied as data, never through
    // `Object.prototype`'s setter, so it is kept and still tells payloads apart.
    const sorted: Record<string, unknown> = Object.create(null) as Record<string, unknown>;
    for (const k of Object.keys(v).sort()) sorted[k] = (v as Record<string, unknown>)[k];
    return sorted;
  });
  if (typeof text !== "string") throw new TypeError("an approval payload must be JSON");
  return text;
}

export interface ApprovalRequest {
  /** The requesting session's agent; `null` (or empty) is stored as `unknown`. */
  readonly agent: string | null;
  /**
   * The requesting session, or `null` for a card the kernel itself holds with no session behind it (lc-2: a
   * Loomwright cockpit action in Ask mode, `../loomwright/actions.ts`, which reads the decided card and starts the
   * run itself). A null-session card records no playbook and links its events and notification to no session. Its
   * decision queues a message to the card's `agent` (`messageAgent`), except a kernel-held card
   * (`isKernelHeldCard`: null session and payload `source` `KERNEL_HELD_CARD_SOURCE`), whose decision queues none,
   * since the kernel starts the run and no agent turn should follow. A session's request is unchanged.
   */
  readonly sessionId: number | null;
  readonly action: string;
  readonly payload: unknown;
  readonly source: ApprovalSource;
  /** Shown to the owner beside the payload, on the `approval_requested` event only (never in `payload_json`); kept whole up to `MAX_REQUEST_PAYLOAD_JSON`. */
  readonly display?: string;
  /** The version of the thing the held call is about (a playbook enable's), on the `approval_requested` event as `subject_version`. */
  readonly subjectVersion?: number;
  /**
   * What the held call is about (a charter call's `agent:<member id>`), on the
   * `approval_requested` event as `subject` (never in `payload_json`): a new
   * approval with a subject withdraws every older pending one with the same
   * subject (`withdrawReplaced`). 1 to `MAX_APPROVAL_SUBJECT` characters.
   */
  readonly subject?: string;
  /**
   * `false`: record no `kernel:approval` notification (S5: a lane question's card, whose caller records the lane
   * question's own notification once, in the same transaction). Absent: the notification, as before.
   */
  readonly notify?: false;
  /**
   * D100: the lane question card this new card folds into, read once the row exists (the caller passes
   * `../automate/lane-twin.ts` `laneCardOfTwin`, which this module may not import). A number: no `kernel:approval`
   * notification, and `folded_into` on its `approval_requested` event; the owner's lists hide it while that card is pending.
   */
  readonly fold?: (id: number) => number | undefined;
  /**
   * D140: hold the `kernel:approval` notification until this time (a run session's question the project Manager answers in
   * auto mode): `notice_after` on the `approval_requested` event, and no notification now. `releaseDeferredNotices` sends
   * it then if the card is still pending. Ignored with `notify: false` or a fold, which notify nothing anyway.
   */
  readonly noticeAfter?: Date;
}

/** The session's agent, or `null` when it has none. */
function namedAgent(agent: string | null): string | null {
  return typeof agent === "string" && agent !== "" ? agent : null;
}

function agentOf(agent: string | null): string {
  return namedAgent(agent) ?? UNKNOWN_AGENT;
}

/**
 * Record one `pending` approval: the row, one `approval_requested` event
 * (`{id, action, source, agent}`, linked to the session) and one
 * `kernel:approval` notification, in one transaction (nested in a caller's,
 * it joins it). When the requesting session's row has a `playbook`, the row
 * records it (`approvals.playbook`) and the event adds `playbook` and
 * `playbook_version` (the session's, null when it recorded none); a session
 * with no playbook writes neither. A given `display` is added to the event
 * (kept whole up to `MAX_REQUEST_PAYLOAD_JSON`), a given `subjectVersion` as
 * `subject_version` and a given `subject` as `subject`; none of them ever
 * enters `payload_json`, so grant matching on the canonical payload is
 * unchanged. With a `subject`, every older pending approval with the same
 * subject is withdrawn in the same transaction (`withdrawReplaced`: denied by
 * the kernel, `replaced_by` this one, no message). Returns the row (the
 * withdrawn ids stay with `insertApproval`, which `holdOrUseGrant` calls). Throws `ApprovalError` (`invalid_approval`)
 * before writing when the action is empty, longer than 200 characters or
 * holds a NUL, the agent's name holds a NUL (both go into the
 * notification's text, which `recordNotification` refuses with a NUL), or a
 * given subject is not a 1-`MAX_APPROVAL_SUBJECT`-character string.
 */
export function requestApproval(store: Store, request: ApprovalRequest, now: Date): ApprovalRow {
  return insertApproval(store, request, now).row;
}

/**
 * `requestApproval`'s work: the new row, and the ids its hold withdrew
 * (`withdrawReplaced`'s, oldest first; `[]` with no subject or nothing
 * pending to withdraw), so the rail can name them in the held call's reason
 * (phase 8 item 19b) without a second store read. Same checks, same writes,
 * same one transaction.
 */
function insertApproval(store: Store, request: ApprovalRequest, now: Date): { row: ApprovalRow; withdrawn: number[] } {
  const { action, sessionId, source } = request;
  if (typeof action !== "string" || action.length === 0 || action.length > MAX_APPROVAL_ACTION) {
    throw new ApprovalError("invalid_approval", `the action must be 1-${MAX_APPROVAL_ACTION} characters`);
  }
  if (action.includes("\u0000")) throw new ApprovalError("invalid_approval", "the action must not contain a NUL character");
  if (typeof request.agent === "string" && request.agent.includes("\u0000")) {
    throw new ApprovalError("invalid_approval", "the agent must not contain a NUL character");
  }
  const { subject } = request;
  if (subject !== undefined && (typeof subject !== "string" || subject.length === 0 || subject.length > MAX_APPROVAL_SUBJECT)) {
    throw new ApprovalError("invalid_approval", `the subject must be 1-${MAX_APPROVAL_SUBJECT} characters`);
  }
  const payloadJson = canonicalJson(request.payload);
  const agent = agentOf(request.agent);
  const at = now.toISOString();
  return store.transaction(() => {
    const session =
      sessionId === null
        ? undefined
        : store.prepare<[number], { playbook: number | null; playbook_version: number | null }>("SELECT playbook, playbook_version FROM sessions WHERE id = ?").get(sessionId);
    const playbook = session?.playbook ?? null;
    const id = Number(
      store
        .prepare("INSERT INTO approvals (requesting_agent, requesting_session, action, payload_json, requested_at, status, playbook) VALUES (?, ?, ?, ?, ?, 'pending', ?)")
        .run(agent, sessionId, action, payloadJson, at, playbook).lastInsertRowid,
    );
    const requested: Record<string, unknown> = { id, action, source, agent: namedAgent(request.agent) };
    if (playbook !== null) {
      requested.playbook = playbook;
      requested.playbook_version = session?.playbook_version ?? null;
    }
    if (typeof request.display === "string") requested.display = request.display.slice(0, MAX_REQUEST_PAYLOAD_JSON);
    if (typeof request.subjectVersion === "number") requested.subject_version = request.subjectVersion;
    if (subject !== undefined) requested.subject = subject;
    const foldedInto = request.fold?.(id);
    if (foldedInto !== undefined) requested.folded_into = foldedInto;
    const deferred = request.notify !== false && foldedInto === undefined && request.noticeAfter !== undefined && request.noticeAfter.getTime() > now.getTime();
    if (deferred) requested.notice_after = (request.noticeAfter as Date).toISOString();
    appendEvent(store, "approval_requested", { sessionId, taskId: null }, requested, at);
    // The owner's 2026-11-11 decision 1: a newer version withdraws the older pending one (a deny, never an approval).
    const withdrawn = subject !== undefined ? withdrawReplaced(store, subject, id, at) : [];
    if (request.notify === false || foldedInto !== undefined || deferred) return { row: getApproval(store, id) as ApprovalRow, withdrawn };
    recordApprovalNotice(store, id, agent, sessionId, action, now);
    return { row: getApproval(store, id) as ApprovalRow, withdrawn };
  });
}

/** The `kernel:approval` notification of a new card. */
function recordApprovalNotice(store: Store, id: number, agent: string, sessionId: number | null, action: string, now: Date): void {
  recordNotification(
    store,
    {
      source: "kernel:approval",
      about: { card: id },
      title: clip(`Approval ${id}: ${action}`, 199),
      body: `${agent} (${sessionId === null ? "held by the kernel, no session" : `session ${sessionId}`}) asks to: ${action}\nThe exact payload: studio approvals. Decide: studio approve ${id} once, or studio deny ${id}.`,
      sessionId,
    },
    now,
  );
}

/** D140: the event that records a deferred notice's release (`releaseDeferredNotices`), once per card. */
export const APPROVAL_NOTICE_RELEASED_EVENT = "approval_notice_released";

/** Whether a pending card's notice is deferred and not yet released, due or not: with none, `releaseDeferredNotices` has nothing to look for. */
export function anyDeferredNotice(store: Store): boolean {
  return (
    store
      .prepare<[string], number>(
        `SELECT 1 FROM events e JOIN approvals a ON a.id = json_extract(e.payload_json, '$.id')
          WHERE e.kind = 'approval_requested' AND json_valid(e.payload_json) AND json_extract(e.payload_json, '$.notice_after') IS NOT NULL
            AND a.status = 'pending'
            AND NOT EXISTS (SELECT 1 FROM events r WHERE r.kind = ? AND json_extract(r.payload_json, '$.id') = a.id) LIMIT 1`,
      )
      .pluck()
      .get(APPROVAL_NOTICE_RELEASED_EVENT) !== undefined
  );
}

/**
 * D140: send every deferred `kernel:approval` notification whose time has come (`ApprovalRequest.noticeAfter`): a card
 * still pending gets the notification it would have had when it was held, with `approval_notice_released`; a card the
 * Manager escalated meanwhile (`run_question_escalated`, which notified the owner itself) gets the release record and no
 * second notice; a card decided or withdrawn meanwhile gets nothing. Once per card: the release event is the record. A
 * kernel that was stopped past a card's time sends it at its first pass. Returns how many it notified; throws only on a
 * store error.
 */
export function releaseDeferredNotices(store: Store, now: Date): number {
  const due = store
    .prepare<[string, string], { id: number; agent: string; requesting_session: number | null; action: string }>(
      `SELECT a.id, a.requesting_agent AS agent, a.requesting_session, a.action FROM events e JOIN approvals a ON a.id = json_extract(e.payload_json, '$.id')
        WHERE e.kind = 'approval_requested' AND json_valid(e.payload_json) AND json_extract(e.payload_json, '$.notice_after') <= ?
          AND a.status = 'pending'
          AND NOT EXISTS (SELECT 1 FROM events r WHERE r.kind = ? AND json_extract(r.payload_json, '$.id') = a.id)
        ORDER BY a.id`,
    )
    .all(now.toISOString(), APPROVAL_NOTICE_RELEASED_EVENT);
  let sent = 0;
  for (const row of due) {
    store.transaction(() => {
      const escalated =
        store.prepare<[number], number>("SELECT 1 FROM events WHERE kind = 'run_question_escalated' AND json_extract(payload_json, '$.approval_id') = ? LIMIT 1").pluck().get(row.id) !== undefined;
      appendEvent(store, APPROVAL_NOTICE_RELEASED_EVENT, { sessionId: row.requesting_session, taskId: null }, { id: row.id, ...(escalated ? { skipped: "escalated" } : {}) }, now.toISOString());
      if (escalated) return;
      recordApprovalNotice(store, row.id, row.agent, row.requesting_session, row.action, now);
      sent += 1;
    });
  }
  return sent;
}

/** Approval `id`, or `undefined`. */
export function getApproval(store: Store, id: number): ApprovalRow | undefined {
  return store.prepare<[number], ApprovalRow>(`SELECT ${COLUMNS} FROM approvals WHERE id = ?`).get(id);
}

/** Stored JSON text parsed, or the text itself when it is not JSON. */
function parsed(json: string): unknown {
  try {
    return JSON.parse(json) as unknown;
  } catch {
    return json;
  }
}

/** Approval `id`'s playbook: its slug and the version its `approval_requested` event recorded. */
function approvalPlaybook(store: Store, row: ApprovalRow): ApprovalPlaybook | null {
  if (row.playbook === null) return null;
  const found = store
    .prepare<[number, number], { slug: string | null; version: number | null }>(
      `SELECT (SELECT slug FROM playbooks WHERE id = ?) AS slug,
              json_extract((${REQUESTED_EVENT}), '$.playbook_version') AS version
         FROM approvals a WHERE a.id = ?`,
    )
    .get(row.playbook, row.id);
  return { id: row.playbook, slug: found?.slug ?? null, version: typeof found?.version === "number" ? found.version : null };
}

/** Approval `id`'s display text: its `approval_requested` event's `display`, or null when it has none. */
function approvalDisplay(store: Store, id: number): string | null {
  const display = store
    .prepare<[number], unknown>(`SELECT json_extract((${REQUESTED_EVENT}), '$.display') FROM approvals a WHERE a.id = ?`)
    .pluck()
    .get(id);
  return typeof display === "string" ? display : null;
}

/**
 * D90/D117: who chose a decided card's answer: the `answered_by` its `approval_decided` event recorded, else, for a
 * question card a crew member decided before D90 recorded one (live: #155, #183 by `lw-manager`), who its `by` names
 * (a project's Manager reads as the Manager, mode unknown). The owner's and the kernel's own decisions add nothing.
 */
function answeredOf(store: Store, decided: { readonly answered_by?: unknown; readonly answers?: unknown; readonly by?: unknown } | null): AnsweredBy | undefined {
  const recorded = answeredByOf(decided?.answered_by);
  if (recorded !== undefined) return recorded;
  if (stringRecord(decided?.answers) === undefined || typeof decided?.by !== "string" || decided.by === "owner") return undefined;
  return answeredByName(store, decided.by);
}

/**
 * What the kernel did with decided approval `id`, from its `approval_decided`
 * event: only the fields that event has (`applied`, or `apply_refused` /
 * `apply_detail`; and `replaced_by` or `withdrawn_for_discard` for one the kernel withdrew).
 */
function approvalApply(
  store: Store,
  id: number,
): Pick<ApprovalView, "applied" | "apply_refused" | "apply_detail" | "replaced_by" | "withdrawn_for_discard" | "answers" | "notes" | "other" | "withdrawn_question" | "answered_elsewhere" | "lane_twin_of" | "answered_by" | "by_voice" | "model_picked"> {
  const json = store
    .prepare<[number], string>("SELECT payload_json FROM events WHERE kind = 'approval_decided' AND json_extract(payload_json, '$.id') = ? ORDER BY id LIMIT 1")
    .pluck()
    .get(id);
  const decided =
    typeof json === "string"
      ? (parsed(json) as {
          applied?: unknown;
          apply_refused?: unknown;
          apply_detail?: unknown;
          replaced_by?: unknown;
          withdrawn_for_discard?: unknown;
          answers?: unknown;
          notes?: unknown;
          other?: unknown;
          withdrawn_question?: unknown;
          answered_elsewhere?: unknown;
          lane_twin_of?: unknown;
          answered_by?: unknown;
          by?: unknown;
          via?: unknown;
          model_picked?: unknown;
        } | null)
      : null;
  const replaced = typeof decided?.replaced_by === "number" ? { replaced_by: decided.replaced_by } : {};
  const discarded = typeof decided?.withdrawn_for_discard === "string" ? { withdrawn_for_discard: decided.withdrawn_for_discard } : {};
  // 28o: an owner question's answers (and notes), or why the kernel withdrew it.
  const answered = {
    ...(stringRecord(decided?.answers) === undefined ? {} : { answers: stringRecord(decided?.answers) as Record<string, string> }),
    ...(stringRecord(decided?.notes) === undefined ? {} : { notes: stringRecord(decided?.notes) as Record<string, string> }),
    ...(stringRecord(decided?.other) === undefined ? {} : { other: stringRecord(decided?.other) as Record<string, string> }),
    ...(typeof decided?.withdrawn_question === "string" ? { withdrawn_question: decided.withdrawn_question } : {}),
    ...(laneAnsweredElsewhereOf(decided?.answered_elsewhere) === undefined ? {} : { answered_elsewhere: laneAnsweredElsewhereOf(decided?.answered_elsewhere) as LaneAnsweredElsewhere }),
    ...(laneTwinOfOf(decided?.lane_twin_of) === undefined ? {} : { lane_twin_of: laneTwinOfOf(decided?.lane_twin_of) as LaneTwinOf }),
    ...(answeredOf(store, decided) === undefined ? {} : { answered_by: answeredOf(store, decided) as AnsweredBy }),
    ...(decided?.via === "voice" ? { by_voice: true as const } : {}),
    ...(typeof decided?.model_picked === "string" ? { model_picked: decided.model_picked } : {}),
  };
  if (typeof decided?.applied === "string") return { applied: decided.applied, ...replaced, ...discarded, ...answered };
  if (typeof decided?.apply_refused === "string") {
    return { apply_refused: decided.apply_refused, ...(typeof decided.apply_detail === "string" ? { apply_detail: decided.apply_detail } : {}), ...replaced, ...discarded, ...answered };
  }
  return { ...replaced, ...discarded, ...answered };
}

/** `v` when it is an object whose values are all strings (a stored answers or notes map), else `undefined`. */
function stringRecord(v: unknown): Record<string, string> | undefined {
  if (typeof v !== "object" || v === null || Array.isArray(v)) return undefined;
  return Object.values(v).every((x) => typeof x === "string") ? (v as Record<string, string>) : undefined;
}

/** The owner's answers to owner-question approval `id` (28o), from its `approval_decided` event, or `undefined` when it has none. */
export function ownerAnswersOf(store: Store, id: number): OwnerAnswers | undefined {
  const decided = approvalApply(store, id);
  if (decided.answers === undefined) return undefined;
  return { answers: decided.answers, ...(decided.notes === undefined ? {} : { notes: decided.notes }), ...(decided.other === undefined ? {} : { other: decided.other }) };
}

/**
 * `row` with its payload parsed, its playbook (`{id, slug, version}`, or
 * null) and, only when its `approval_requested` event has one, its `display`,
 * read from the store; for a decided approval the kernel applied (or refused
 * to apply), its `applied` or `apply_refused` / `apply_detail`; for one the
 * kernel withdrew on replace, its `replaced_by`; for one it withdrew on a
 * discard, its `withdrawn_for_discard`.
 */
export function approvalView(store: Store, row: ApprovalRow): ApprovalView {
  const { payload_json: raw, playbook: _id, ...rest } = row;
  const display = approvalDisplay(store, row.id);
  const apply = row.status === "pending" ? {} : approvalApply(store, row.id);
  const refused = row.status === "pending" ? otherRefusal(store, row) : undefined;
  // D90: the owner's hold (`./hold.ts`), read here directly (hold.ts imports this module).
  const heldAt = row.status === "pending" ? store.prepare<[number], string | null>("SELECT owner_hold_at FROM approvals WHERE id = ?").pluck().get(row.id) : null;
  const choices = row.status === "pending" ? heldChoicesOf(row) : undefined;
  const advice = shownAdviceOf(store, row.id);
  const payload = parsed(raw);
  const gmailAlways = row.status === "pending" && row.requesting_session === null ? gmailAlwaysOf(payload) : undefined;
  const startedBy = cockpitStarterOf(store, row, payload);
  const emailSend = row.status !== "pending" && isEmailSendPayload(payload) ? emailSendOf(store, row.id) : undefined;
  const emailNeeds = row.status === "pending" && isEmailSendPayload(payload) ? emailNeedsOf(store, payload) : undefined;
  const emailAccount = row.status === "pending" && isEmailSendPayload(payload) ? emailAccountOf(store, payload) : undefined;
  const delivery = row.requesting_session === null ? laneDeliveryOf(store, row.id) : undefined;
  const asksAgain = row.requesting_session === null ? lostAnswerBehind(store, row.id) : undefined;
  return {
    ...rest, payload, playbook: approvalPlaybook(store, row), ...(display === null ? {} : { display }), ...apply, ...(refused === undefined ? {} : { other_refused: refused }),
    ...(typeof heldAt === "string" ? { owner_hold: { held_at: heldAt } } : {}),
    ...(choices === undefined ? {} : { choices }),
    ...(gmailAlways === undefined ? {} : { gmail_always: gmailAlways }),
    ...(advice === undefined ? {} : { advice }),
    ...(startedBy === undefined ? {} : { started_by: startedBy }),
    ...(emailSend === undefined ? {} : { email_send: emailSend }),
    ...(emailNeeds === undefined ? {} : { email_needs: emailNeeds }),
    ...(emailAccount === undefined ? {} : { email_account: emailAccount }),
    ...(delivery === undefined ? {} : { lane_delivery: delivery }),
    ...(asksAgain === undefined ? {} : { asks_again: asksAgain }),
    ...(isSetupCard(row.requesting_session, payload) ? { setup: setupStateOf(store, row.id) } : {}),
  };
}

/** A setup card for a session (D304): it learns that a setup change waits, and nothing of what changed or where. */
export function forSession(view: ApprovalView): ApprovalView {
  if (!isSetupCard(view.requesting_session, view.payload)) return withoutEmail(view);
  const { setup: _, ...rest } = view;
  return { ...rest, payload: { source: SETUP_APPROVAL_CARD_SOURCE, note: "a setup change waits for the owner; only they can see it and answer it" } };
}

/** What a waiting email card needs from the owner at Google first, for the mailbox it is for (D226). "Was this sent?" needs nothing, and a mailbox that is gone has its cards withdrawn. */
function emailNeedsOf(store: Store, payload: unknown): SendPermissionNeed | undefined {
  const { stage, account, mailbox } = payload as { stage?: unknown; account?: unknown; mailbox?: unknown };
  if (stage === "unknown" || typeof mailbox !== "string") return undefined;
  const own = emailCardAccount(store, { account, mailbox });
  return typeof own === "string" ? undefined : own.kind === "yahoo" ? undefined : sendPermissionNeed(mailRow(store, own)?.granted_tools ?? null);
}

/** The connection a waiting email card is for, so the card can link to it (D226). */
function emailAccountOf(store: Store, payload: unknown): number | undefined {
  const { account, mailbox } = payload as { account?: unknown; mailbox?: unknown };
  if (typeof mailbox !== "string") return undefined;
  const own = emailCardAccount(store, { account, mailbox });
  return typeof own === "string" ? undefined : mailRow(store, own)?.id;
}

/** An email card without its email, for a session (D220): the text is the owner's to read, not a member's who holds no mailbox tick, and no session's log keeps it. */
export function withoutEmail(view: ApprovalView): ApprovalView {
  if (!isEmailSendPayload(view.payload)) return view;
  const { gmail_always: _, email_account: __, ...rest } = view;
  return { ...rest, payload: { source: EMAIL_SEND_CARD_SOURCE, draft_id: (view.payload as { draft_id?: unknown }).draft_id ?? null, note: "the email is shown to the owner only" } };
}

/** Every pending approval (oldest first); with `all`, then the decided ones (newest first, at most `MAX_DECIDED_LIST`). */
export function listApprovals(store: Store, opts: { readonly all?: boolean } = {}): ApprovalView[] {
  const pending = store.prepare<[], ApprovalRow>(`SELECT ${COLUMNS} FROM approvals WHERE status = 'pending' ORDER BY id`).all();
  const decided =
    opts.all === true
      ? store.prepare<[number], ApprovalRow>(`SELECT ${COLUMNS} FROM approvals WHERE status <> 'pending' ORDER BY id DESC LIMIT ?`).all(MAX_DECIDED_LIST)
      : [];
  return [...pending, ...decided].map((row) => approvalView(store, row));
}

export interface DecisionInput {
  readonly id: number;
  readonly decision: ApprovalDecision;
  /** Phase 2: always `owner`. */
  readonly by: string;
  /** The tracker tools the owner ticked (item 21b): only a `once` approval of a held crew create or update takes one, else the decision is refused `invalid_approval` and nothing is written. */
  readonly ownerGrant?: OwnerGrant;
  /**
   * The owner's Draft / Live choice (D50): only a `once` approval of a held `kernel_playbook_enable` with a kernel
   * applier takes one, else the decision is refused `invalid_approval` (checked before `always`'s own refusal)
   * and nothing is written.
   */
  readonly ownerMode?: OwnerMode;
  /**
   * 28o: the owner's answers to an owner-question approval (question text to the chosen option label, or labels for
   * a multi-select question), and optional notes by question text. Unchecked here: `decideApproval` checks them
   * against the card's own questions (`checkOwnerAnswers`). Only a `once` approval of an owner question takes them,
   * and it must: an owner question approved without answers, or answers on any other approval, is refused
   * `invalid_approval` and nothing is written.
   */
  readonly answers?: unknown;
  readonly notes?: unknown;
  /**
   * C5: the owner's typed answers ("Other"), question text to the text, for questions with no pick in `answers`.
   * Checked with the answers (`checkOwnerAnswers`), and taken by the same approvals only. A lane question's own card
   * (`LANE_QUESTION_CARD_SOURCE`) refuses it `invalid_approval`: Loomwright's `lane-answer` takes only the question's
   * own option labels (18.17.0, `_lanes_validate_answers`), so a typed answer could never reach the lane.
   */
  readonly other?: unknown;
  /**
   * D152: per question text, the draft numbers an AUT-DISMISS "Fix selected on this PR" pick fixes. Checked with the
   * answers (`checkOwnerAnswers`), which make that question's note those numbers (Loomwright reads them there).
   */
  readonly findings?: unknown;
  /** D65: the channel an owner's decision came in on (`app` or `cli`), recorded on `approval_decided`. Absent for the kernel's and the Manager's. */
  readonly client?: string;
  /**
   * D90: who chose the answer, recorded on `approval_decided` as `answered_by` (`./provenance.ts`): the Manager's
   * answer tool passes the Manager and its mode. Absent: none is recorded (the owner's route records `by: owner`).
   */
  readonly answeredBy?: AnsweredBy;
  /**
   * Recorded on `approval_decided`. D169 `recommended`: the owner took the card's recommendation in one click
   * (`../automate/card-advice.ts`, checked by the route). D243 `voice`: they said their approval phrase (`./voice.ts`, which checks the card first).
   */
  readonly via?: "recommended" | "voice";
  /**
   * D257: the owner pressed Gmail's own "Always allow for this recipient" on its question. Only a `once` in the app, by a press,
   * on a card where Gmail offered it; anything else is refused `invalid_approval` and nothing is decided. Recorded on `approval_decided`.
   */
  readonly gmailAlways?: true;
  /**
   * D304: Loomwright has recorded the setup the owner approved by pressing Approve on this card in the app. Only
   * `../loomwright/setup-card.ts` passes it, after that record. A setup card takes no other answer, whoever gives it.
   */
  readonly setupRecorded?: true;
  /** D319: the name of the model the owner picked. Only `../browser/model-question.ts` passes it, as the task starts. That card takes no other yes. */
  readonly modelPicked?: string;
}

/** The agent the decision's message is addressed to: the requesting session's agent (`null` for a session with none). */
function messageAgent(store: Store, row: ApprovalRow): string | null {
  if (row.requesting_session !== null) {
    const session = store.prepare<[number], { agent: string | null }>("SELECT agent FROM sessions WHERE id = ?").get(row.requesting_session);
    if (session !== undefined) return session.agent === "" ? null : session.agent;
  }
  return row.requesting_agent === UNKNOWN_AGENT ? null : row.requesting_agent;
}

/**
 * Why `always` cannot be given on pending approval `row`, or `undefined` when
 * it can: the rail held it (`approval_requested.source = "rail"`), from a
 * session of a playbook (`approvals.playbook`) at a recorded version (the
 * event's `playbook_version`) that is still the playbook's current
 * `playbooks.version`, that ran a named agent (`sessions.agent`) equal to the
 * recorded `requesting_agent`, and its payload's `tool` is not in
 * `ALWAYS_HELD_TOOLS`. Each is a condition `STANDING_GRANT` matches on, so an
 * accepted `always` is a grant that can match.
 */
export function alwaysRefusal(store: Store, row: ApprovalRow): string | undefined {
  if (isSetupCard(row.requesting_session, parsed(row.payload_json))) return SETUP_PRESS_ONLY;
  if (isEmailSendPayload(parsed(row.payload_json))) return "always never covers sending an email: the owner decides every one; approve it once";
  const requested = store
    .prepare<[number], string>(`SELECT (${REQUESTED_EVENT}) FROM approvals a WHERE a.id = ?`)
    .pluck()
    .get(row.id);
  const event = typeof requested === "string" ? (parsed(requested) as { source?: unknown; playbook_version?: unknown } | null) : null;
  if (event?.source !== "rail") {
    return `always needs an approval the rail held: approval ${row.id} was asked for by its agent (kernel_approval_request); approve it once`;
  }
  if (row.playbook === null) return `always needs a playbook: approval ${row.id} did not come from a playbook session; approve it once`;
  if (typeof event.playbook_version !== "number") {
    return `always needs a playbook version: approval ${row.id}'s playbook session recorded none; approve it once`;
  }
  // The match joins the playbook row and needs the recorded version to be its current one (STANDING_GRANT).
  const current = store.prepare<[number], number>("SELECT version FROM playbooks WHERE id = ?").pluck().get(row.playbook);
  if (current === undefined) return `always needs the playbook: approval ${row.id}'s playbook no longer exists; approve it once`;
  if (current !== event.playbook_version) {
    return `always needs the playbook's current version: approval ${row.id} came from v${event.playbook_version}, the playbook is now v${current}; approve it once`;
  }
  const agent =
    row.requesting_session === null
      ? undefined
      : store.prepare<[number], string | null>("SELECT agent FROM sessions WHERE id = ?").pluck().get(row.requesting_session);
  const named = namedAgent(agent ?? null);
  if (named === null) return `always needs a named agent: approval ${row.id}'s session ran none; approve it once`;
  // The match needs the recorded requester and the requesting session's agent to be the same name (STANDING_GRANT).
  if (named !== row.requesting_agent) {
    return `always needs the agent it was held for: approval ${row.id} was held for ${row.requesting_agent}, its session now runs ${named}; approve it once`;
  }
  const tool = (parsed(row.payload_json) as { tool?: unknown } | null)?.tool;
  const held = ALWAYS_HELD_TOOLS.find((t) => t === tool);
  if (held !== undefined) return `always never covers ${held}: the owner decides every call to it; approve it once`;
  return undefined;
}

/** Approval `id`'s `approval_requested` event: its id and payload (an object), or null when there is none. */
function requestedEvent(store: Store, id: number): { readonly eventId: number; readonly payload: Record<string, unknown> } | null {
  const row = store
    .prepare<[number], { id: number; payload_json: string }>(
      "SELECT id, payload_json FROM events WHERE kind = 'approval_requested' AND json_extract(payload_json, '$.id') = ? ORDER BY id LIMIT 1",
    )
    .get(id);
  const payload = row === undefined ? null : parsed(row.payload_json);
  return row !== undefined && typeof payload === "object" && payload !== null ? { eventId: row.id, payload: payload as Record<string, unknown> } : null;
}

/** A rail payload's `tool` and its parsed object, or `undefined` when the payload is not an object with a string `tool`. */
function railCallOf(payload: unknown): { readonly tool: string; readonly call: Record<string, unknown> } | undefined {
  if (typeof payload !== "object" || payload === null || Array.isArray(payload)) return undefined;
  const tool = (payload as { tool?: unknown }).tool;
  return typeof tool === "string" ? { tool, call: payload as Record<string, unknown> } : undefined;
}

/**
 * The input an agent repeats for a held rail call: its `input` (any tool but
 * Bash), or, for a Bash payload (`{tool, command, cwd}`, which has none), the
 * `{command}` the rail matched on; null when it has neither.
 */
function retryInputOf(call: Record<string, unknown>): unknown {
  if (Object.prototype.hasOwnProperty.call(call, "input")) return call.input ?? null;
  return typeof call.command === "string" ? { command: call.command } : null;
}

/** What the kernel did with a kernel-applied approval, as the `approval_decided` event records it. */
type ApplyRecord = { readonly applied: string } | { readonly apply_refused: string; readonly apply_detail: string };

/** Whether an applier's answer is one of the two outcomes. */
function isApplyOutcome(value: unknown): value is ApprovalApplyOutcome {
  if (typeof value !== "object" || value === null) return false;
  const o = value as { applied?: unknown; refused?: unknown; text?: unknown; after?: unknown };
  if (typeof o.applied === "string") return o.after === undefined || typeof o.after === "function";
  return typeof o.refused === "string" && typeof o.text === "string";
}

/**
 * Run `applier` for held call `tool` in a nested transaction (a savepoint): a
 * throw, or an answer that is neither outcome, rolls back only its writes and
 * is `apply_error`; no applier for a tool in the set is `no_applier` (fail
 * closed: the action is never handed back to the agent).
 */
function applyHeld(store: Store, applier: ApprovalApplier, tool: string, input: unknown, approval: AppliedApproval, now: Date): ApprovalApplyOutcome {
  try {
    const outcome = store.transaction(() => {
      const answer = applier(tool, input, approval, store, now);
      if (answer !== undefined && !isApplyOutcome(answer)) throw new Error("the applier answered neither applied nor refused");
      return answer;
    });
    return outcome ?? { refused: "no_applier", text: `the kernel has no applier for ${tool}; nothing was done` };
  } catch (err) {
    return { refused: "apply_error", text: `the kernel could not apply it: ${clip(errorMessage(err), 300)}` };
  }
}

/**
 * Why `grant` can't ride on this decision, or `undefined` when it can (item 21b): it needs a `once` approval of a
 * held crew create or update that the kernel applies (an applier is given), an MCP kind, and a non-empty list
 * of tool names that kind's connection lists (its stored tool list: the server's own names, read at connect).
 * A tool the connection does not list is never granted: the names are data, checked here, not trusted.
 */
function ownerGrantProblem(store: Store, decision: ApprovalDecision, tool: string | undefined, applier: ApprovalApplier | undefined, grant: OwnerGrant): string | undefined {
  if (decision !== "once") return "an owner_grant goes only with a once approval";
  if (tool === undefined || !(OWNER_GRANT_ACTIONS as readonly string[]).includes(tool)) return "an owner_grant is only for the approval of a crew member's creation or update";
  if (applier === undefined) return "an owner_grant needs the kernel's applier, which this decision has none of";
  if (!isMcpKind(grant.kind)) return "owner_grant.kind must be jira, clickup, slack, gmail or google_calendar";
  if (!Array.isArray(grant.tools) || grant.tools.length === 0 || grant.tools.some((t) => typeof t !== "string" || t === "")) return "owner_grant.tools must be a non-empty list of tool names";
  const listed = new Set(storedToolsOf(mcpRow(store, grant.kind)?.granted_tools ?? null).map((t) => t.name));
  const unlisted = grant.tools.filter((t) => !listed.has(t));
  if (unlisted.length === 0) return undefined;
  return `the ${grant.kind} connection does not list ${unlisted.length === 1 ? `the tool ${JSON.stringify(clip(unlisted[0] as string, 64))}` : `${unlisted.length} of the tools named`}, so it can't be granted`;
}

/**
 * Why the owner's `mode` can't ride on this decision, or `undefined` when it can (D50): it is `draft` or `live`,
 * the decision is `once`, the held call is the rail's `mcp__kernel__kernel_playbook_enable` (`OWNER_MODE_ACTIONS`)
 * and the kernel gave an applier (otherwise nothing would apply the choice and it would be silently dropped).
 */
function ownerModeProblem(decision: ApprovalDecision, tool: string | undefined, applier: ApprovalApplier | undefined, mode: unknown): string | undefined {
  if (!isOwnerMode(mode)) return 'mode must be "draft" or "live"';
  if (decision !== "once") return "a mode goes only with a once approval";
  if (tool === undefined || !(OWNER_MODE_ACTIONS as readonly string[]).includes(tool)) return "a mode is only for the approval of a held playbook enable";
  if (applier === undefined) return "a mode needs the kernel's applier, which this decision has none of";
  return undefined;
}

/**
 * The payload `source` of a card the kernel holds itself (lc-2: a Loomwright cockpit Ask card, whose run
 * `../loomwright/actions.ts` starts from the decided card; that module's `COCKPIT_RUN_SOURCE` is this value).
 */
export const KERNEL_HELD_CARD_SOURCE = "cockpit" as const;

/**
 * The payload `source` of a card the kernel holds for a lane's question (S5: held by `../loomwright/lane-view.ts`, delivered by `../loomwright/lane-card.ts`): no session
 * waits on it; the kernel delivers its answer to the lane through Loomwright's `lane-answer`.
 */
export const LANE_QUESTION_CARD_SOURCE = "lane-question" as const;

/** Why a lane question's own card takes no typed answer (D85). */
export const LANE_CARD_OTHER_REFUSED = "a lane's question takes one of its own options: Loomwright's lane-answer refuses a typed answer";
/** Why a coordinator's card that mirrors a lane question takes no typed answer (D85). */
export const MIRROR_CARD_OTHER_REFUSED =
  "this card asks a lane's question, which takes one of its own options: Loomwright's lane-answer refuses a typed answer";

/** One notified lane question of linked run `laneRun` (`lane_question_notified`, written by `../loomwright/lane-view.ts`), its parts included. */
function notifiedLaneQuestions(store: Store, laneRun: number): (LaneQuestionPart & { readonly lane: string; readonly parts?: readonly LaneQuestionPart[] })[] {
  const rows = store
    .prepare<[number], string>("SELECT payload_json FROM events WHERE kind = 'lane_question_notified' AND json_extract(payload_json, '$.lane_run') = ? ORDER BY id")
    .pluck()
    .all(laneRun);
  const partOf = (e: Record<string, unknown>): LaneQuestionPart => ({
    header: typeof e.header === "string" ? e.header : null,
    question: typeof e.question === "string" ? e.question : null,
    options: Array.isArray(e.options) ? e.options.filter((o): o is string => typeof o === "string") : [],
  });
  // The lane is kept: a card that only names the lane (D78) mirrors it, as at delivery (`mirroredOf`).
  const out: (LaneQuestionPart & { lane: string; parts?: LaneQuestionPart[] })[] = [];
  for (const json of rows) {
    const e = parsed(json);
    if (typeof e !== "object" || e === null) continue;
    const r = e as Record<string, unknown>;
    if (typeof r.lane !== "string" || typeof r.tool_use_id !== "string" || r.tool_use_id.startsWith(SCOPE_HOLD_ID)) continue;
    const parts = Array.isArray(r.parts) ? r.parts.filter((x): x is Record<string, unknown> => typeof x === "object" && x !== null).map(partOf) : undefined;
    out.push({ lane: r.lane, ...partOf(r), ...(parts === undefined ? {} : { parts }) });
  }
  return out;
}

/**
 * C5 (D85): why the owner may not answer owner-question card `row` by typing, or `undefined` when they may. A lane
 * question's own card (`LANE_QUESTION_CARD_SOURCE`) never takes one, and nor does a coordinator's card that mirrors a
 * lane question the kernel has notified: the card's session coordinates an open linked run, and its single-select
 * questions mirror one of that run's notified lane questions (`mirroredPartsOf`, S1's rule). Loomwright's `lane-answer`
 * takes only a question's own option labels (18.17.0, `_lanes_validate_answers`), so a typed answer could never reach
 * the lane. A mirror the kernel has not notified yet is caught at delivery (`../loomwright/lane-card.ts`). The same rule
 * decides the answer (`decideApproval`) and what a card offers (`ApprovalView.other_refused`).
 */
export function otherRefusal(store: Store, row: Pick<ApprovalRow, "payload_json" | "requesting_session">): string | undefined {
  const payload = parsed(row.payload_json);
  const questions = ownerQuestionsOf(payload);
  if (questions === undefined) return undefined;
  if ((payload as { source?: unknown }).source === LANE_QUESTION_CARD_SOURCE) return LANE_CARD_OTHER_REFUSED;
  if (row.requesting_session === null || questions.some((q) => q.multiSelect)) return undefined;
  const runs = store.prepare<[number], number>("SELECT id FROM lane_runs WHERE coordinator_session = ? AND settled_at IS NULL").pluck().all(row.requesting_session);
  for (const run of runs) if (mirroredPartsOf(questions, notifiedLaneQuestions(store, run)).length > 0) return MIRROR_CARD_OTHER_REFUSED;
  return undefined;
}

/**
 * The payload `source` of a kill card the owner asked for from System health (D70, `../health/kill.ts`): no session
 * waits on it; on the owner's yes the kernel re-checks the pid's identity and signals it itself.
 */
export const HEALTH_KILL_CARD_SOURCE = "health-kill" as const;

/**
 * The payload `source` of a disk cleanup card the owner asked for from the disk page (D133, `../health/disk/clean.ts`):
 * no session waits on it; on the owner's yes the kernel re-checks the cleanup and runs its one fixed command itself.
 */
export const DISK_CLEAN_CARD_SOURCE = "disk-clean" as const;

/**
 * The payload `source` of the lane watchdog's card (D87, `../loomwright/lane-watchdog.ts`): no session waits on it; on
 * the owner's yes the kernel queues one wake of the stuck lane's coordinator itself.
 */
export const LANE_WATCHDOG_CARD_SOURCE = "lane-watchdog" as const;

/**
 * The payload `source` of the run stall net's card (D91, `../loomwright/run-stall.ts`): no session waits on it; on the
 * owner's yes the kernel queues one resume of the stalled run's coordinator itself.
 */
export const RUN_STALL_CARD_SOURCE = "run-stall" as const;

/**
 * The payload `source` of a Manager escalation's card (D96, `../automate/escalation-card.ts`): no session waits on it; on
 * the owner's yes the kernel sends the Manager's recommendation as the owner's reply itself.
 */
export const MANAGER_ESCALATION_CARD_SOURCE = "manager-escalation" as const;

/**
 * The payload `source` of the step-loop card (D98, `../sessions/step-loop.ts`): no session waits on it; on the owner's
 * yes the kernel queues one resume of the run's coordinator itself, after it stopped waking it for a step that kept failing.
 */
export const STEP_LOOP_CARD_SOURCE = "run-step-loop" as const;

/**
 * The payload `source` of the run-login card (D102, `../sessions/run-login.ts`): no session waits on it; on the owner's
 * yes (Retry, once they have signed in to Claude again in Terminal) the kernel queues one resume of each run it held.
 */
export const RUN_LOGIN_CARD_SOURCE = "run-login" as const;

/**
 * The payload `source` of a card about sending an email (D220, `../integrations/email/send.ts`): no session waits on it,
 * and on the owner's yes the kernel sends that email itself. Its payload holds the whole email.
 */
export const EMAIL_SEND_CARD_SOURCE = "email-send" as const;
/** How a decided email card ended (`email_send_settled`, by `approval_id`). */
export const EMAIL_SEND_SETTLED = "email_send_settled";
/**
 * `sent`: Gmail confirmed it. `service_asks`, `unknown`, `changed`, `not_reached` and `asked_again` each filed a new card
 * for the owner. `refused`, `denied` and `withdrawn`: it was not sent. `replaced`: a newer card for the same draft came.
 */
export type EmailSendOutcome = "sent" | "service_asks" | "unknown" | "changed" | "not_reached" | "asked_again" | "refused" | "denied" | "withdrawn" | "replaced" | "owner_says_sent";
/** What became of a decided email card, as the owner is shown it. */
export interface EmailSendView {
  readonly outcome: EmailSendOutcome;
  readonly text: string;
  readonly at: string;
  /** The card that carries on from this one. */
  readonly next?: number;
  /** The sent email's page in Gmail. */
  readonly url?: string;
  /** Why it wasn't confirmed (`EmailSendReason`, `../integrations/email/gmail.ts`): a case, codes and field names, never a word of Gmail's. */
  readonly reason?: Readonly<Record<string, unknown>>;
}

/**
 * The payload `source` of the card about a changed setup (D225, D304, `../loomwright/setup-card.ts`): no session waits on
 * it. Its payload holds counts and Loomwright's fingerprint, never a changed file's name or lines.
 */
export const SETUP_APPROVAL_CARD_SOURCE = "setup-approval" as const;
export const isSetupCard = (requestingSession: number | null, payload: unknown): boolean => requestingSession === null && typeof payload === "object" && payload !== null && (payload as { source?: unknown }).source === SETUP_APPROVAL_CARD_SOURCE;
/** Why every ordinary answer to that card is refused. */
export const SETUP_PRESS_ONLY = "only the owner's press on Approve on this card in the Studio app approves a setup change";

/**
 * The payload `source` of the card for a token limit's stop at five times its number (D327, `../budget/token-limits.ts`):
 * the work waits where it is. The kernel acts on the owner's yes or no itself.
 */
export const LIMIT_STOP_CARD_SOURCE = "limit-stop" as const;
const isLimitStopCard = (row: Pick<ApprovalRow, "payload_json" | "requesting_session">): boolean => row.requesting_session === null && (parsed(row.payload_json) as { source?: unknown } | null)?.source === LIMIT_STOP_CARD_SOURCE;

/** The payload `source` of the question which model reads the pages of a browser task (D319, `../browser/model-question.ts`). */
export const BROWSER_MODEL_CARD_SOURCE = "browser-model" as const;
/** Whether a card asks to stop a process that looks stuck (D318). Its older neighbour, the Kill… of a leftover, may be answered elsewhere too. */
const isStuckStop = (row: Pick<ApprovalRow, "payload_json">): boolean => {
  const payload = parsed(row.payload_json) as { source?: unknown; stuck?: unknown } | null;
  return payload?.source === HEALTH_KILL_CARD_SOURCE && payload.stuck === true;
};

const isModelQuestion = (row: Pick<ApprovalRow, "requesting_session" | "payload_json">): boolean => row.requesting_session === null && (parsed(row.payload_json) as { source?: unknown } | null)?.source === BROWSER_MODEL_CARD_SOURCE;

/** Whether a payload is an email card's. */
export const isEmailSendPayload = (payload: unknown): boolean => typeof payload === "object" && payload !== null && (payload as { source?: unknown }).source === EMAIL_SEND_CARD_SOURCE;

/** The two answers of an email card at `stage`. Gmail's own question carries Gmail's own words for them. */
function emailChoicesOf(payload: unknown): readonly HeldCardChoice[] {
  const { stage, question } = payload as EmailQuestionPayload;
  if (stage === "unknown") return [{ label: "It was sent", decision: "once" }, { label: "It wasn't. Ask me again", decision: "deny" }];
  if (stage !== "service") return KERNEL_HELD_CHOICES[EMAIL_SEND_CARD_SOURCE] ?? [];
  return [{ label: gmailOnceWords(question?.allow), decision: "once" }, { label: gmailWords(question?.deny, "Don't allow"), decision: "deny" }];
}

interface EmailQuestionPayload {
  readonly stage?: unknown;
  readonly question?: { readonly allow?: unknown; readonly deny?: unknown; readonly always?: unknown };
}

/** Gmail's words for a button, when they are ones a button can show; else Studio's. */
const gmailWords = (v: unknown, or: string): string => (typeof v === "string" && /^[\p{L}\p{N}\p{P} ]{1,40}$/u.test(v) ? v : or);

/** Gmail's words for its one-time answer; Studio's when they are missing or sound lasting. */
export const gmailOnceWords = (v: unknown): string => (typeof v === "string" && /always/i.test(v) ? "Allow once" : gmailWords(v, "Allow once"));

/**
 * D257: Gmail's third answer on its own question, "Always allow for this recipient", when Gmail offered it there. Kept apart
 * from `choices`, so only a surface that knows it draws it: the app does, no phone, terminal or voice.
 */
function gmailAlwaysOf(payload: unknown): { readonly label: string } | undefined {
  if (!isEmailSendPayload(payload)) return undefined;
  const { stage, question } = payload as EmailQuestionPayload;
  if (stage !== "service" || typeof question?.always !== "string") return undefined;
  // Only the words Google's guide documents: any others might not say what the button does.
  return { label: /^Always allow for (?:this recipient|these recipients)$/.test(question.always) ? question.always : "Always allow for this email's recipients" };
}

/** Why the owner's "always" for Gmail (`DecisionInput.gmailAlways`) can't be taken, or nothing. */
function gmailAlwaysProblem(row: ApprovalRow, input: DecisionInput): string | undefined {
  if (row.requesting_session !== null || gmailAlwaysOf(parsed(row.payload_json)) === undefined) return "Gmail didn't offer a lasting answer on this card";
  if (input.gmailAlways !== true || input.decision !== "once") return "a lasting answer to Gmail is a yes";
  if (input.by !== OWNER || input.client !== "app" || input.via !== undefined || input.answeredBy !== undefined) return "a lasting answer to Gmail takes the owner's press in the app";
  return undefined;
}

function emailSendOf(store: Store, id: number): EmailSendView | undefined {
  const row = store.prepare<[string, number], { at: string; payload_json: string }>("SELECT at, payload_json FROM events WHERE kind = ? AND json_extract(payload_json, '$.approval_id') = ? ORDER BY id DESC LIMIT 1").get(EMAIL_SEND_SETTLED, id);
  if (row === undefined) return undefined;
  const { outcome, text, next, url, reason } = JSON.parse(row.payload_json) as Omit<EmailSendView, "at">;
  return { outcome, text, at: row.at, ...(next === undefined ? {} : { next }), ...(url === undefined ? {} : { url }), ...(reason === undefined ? {} : { reason }) };
}

/** One answer a kernel-held card takes (D107): the button's words and the decision it makes. */
export interface HeldCardChoice {
  readonly label: string;
  readonly decision: "once" | "deny";
}

/**
 * D107: the two answers of each kernel-held action card, by its payload `source`. This is the one table every surface
 * draws a held card's buttons from: the gateway's cards (`../gateway/cards.ts`) and the app, through
 * `ApprovalView.choices`. Before it the app drew Allow once / Always / Deny on every card, so the run-login card
 * (card 202, 2026-12-16) said "sign in again in Terminal, then Retry" over buttons that never said Retry. A held card
 * never takes Always: no session or playbook asked for it.
 */
export const KERNEL_HELD_CHOICES: Readonly<Record<string, readonly [HeldCardChoice, HeldCardChoice]>> = Object.freeze({
  [HEALTH_KILL_CARD_SOURCE]: [{ label: "Kill", decision: "once" }, { label: "Don't kill", decision: "deny" }],
  // D133: Clean runs the card's one command after a re-check; Don't clean removes nothing.
  [DISK_CLEAN_CARD_SOURCE]: [{ label: "Clean", decision: "once" }, { label: "Don't clean", decision: "deny" }],
  [KERNEL_HELD_CARD_SOURCE]: [{ label: "Run", decision: "once" }, { label: "Don't run", decision: "deny" }],
  [LANE_WATCHDOG_CARD_SOURCE]: [{ label: "Wake it", decision: "once" }, { label: "Leave it", decision: "deny" }],
  [RUN_STALL_CARD_SOURCE]: [{ label: "Resume it", decision: "once" }, { label: "Leave it", decision: "deny" }],
  // D98: Resume it wakes the coordinator once; Leave it keeps the run on the Tasks page, whose card has Retire.
  [STEP_LOOP_CARD_SOURCE]: [{ label: "Resume it", decision: "once" }, { label: "Leave it", decision: "deny" }],
  // D102: Retry resumes each run the expired run login held, once the owner has signed in again in Terminal.
  [RUN_LOGIN_CARD_SOURCE]: [{ label: "Retry", decision: "once" }, { label: "Leave it", decision: "deny" }],
  // D220: the yes sends exactly the email on the card, once. The other email cards' answers are `emailChoicesOf`'s.
  [EMAIL_SEND_CARD_SOURCE]: [{ label: "Send", decision: "once" }, { label: "Don't send", decision: "deny" }],
  // D304: drawn by the card itself. These two words answer nothing: `decideApproval` refuses both.
  [SETUP_APPROVAL_CARD_SOURCE]: [{ label: "Approve", decision: "once" }, { label: "Not now", decision: "deny" }],
  // D327: Go on gives the work as much again; Stop it ends what waits, and nothing of it starts again today.
  [LIMIT_STOP_CARD_SOURCE]: [{ label: "Go on", decision: "once" }, { label: "Stop it", decision: "deny" }],
  // D319: drawn by the card itself, with the models as its choices. Only the no is an ordinary answer.
  [BROWSER_MODEL_CARD_SOURCE]: [{ label: "Start", decision: "once" }, { label: "Don't start", decision: "deny" }],
  // D96: the yes sends the Manager's recommendation as the owner's reply; the no leaves the question to the owner.
  [MANAGER_ESCALATION_CARD_SOURCE]: [{ label: "Send its recommendation", decision: "once" }, { label: "I'll answer it", decision: "deny" }],
} satisfies Record<string, readonly [HeldCardChoice, HeldCardChoice]>);

/** D217: the two answers of Wright's access card, held from its session: a plain yes, or a no that is never asked again. */
const ACCESS_CHOICES: readonly [HeldCardChoice, HeldCardChoice] = Object.freeze([{ label: "Allow", decision: "once" }, { label: "Not now", decision: "deny" }]) as readonly [HeldCardChoice, HeldCardChoice];

/**
 * The answers of approval `row` when it is a kernel-held action card (no requesting session, no questions, a source in
 * `KERNEL_HELD_CHOICES`) or Wright's access card (D217), else `undefined`: the card takes the ordinary Allow once / Always / Deny, or its questions.
 */
export function heldChoicesOf(row: Pick<ApprovalRow, "payload_json" | "requesting_session">): readonly HeldCardChoice[] | undefined {
  const payload = parsed(row.payload_json);
  if (row.requesting_session !== null) {
    return typeof payload === "object" && payload !== null && (payload as { tool?: unknown }).tool === "mcp__kernel__kernel_access_request" ? ACCESS_CHOICES : undefined;
  }
  if (ownerQuestionsOf(payload) !== undefined) return undefined;
  if (isEmailSendPayload(payload)) return emailChoicesOf(payload);
  const source = typeof payload === "object" && payload !== null ? (payload as { source?: unknown }).source : undefined;
  return typeof source === "string" && Object.hasOwn(KERNEL_HELD_CHOICES, source) ? KERNEL_HELD_CHOICES[source] : undefined;
}

/**
 * Whether `row` is a card the kernel holds itself: no requesting session (only the kernel can request one) and the
 * payload marked `source: KERNEL_HELD_CARD_SOURCE`, `LANE_QUESTION_CARD_SOURCE`, `HEALTH_KILL_CARD_SOURCE`, `DISK_CLEAN_CARD_SOURCE`,
 * `LANE_WATCHDOG_CARD_SOURCE`, `RUN_STALL_CARD_SOURCE`, `MANAGER_ESCALATION_CARD_SOURCE`, `STEP_LOOP_CARD_SOURCE`, `RUN_LOGIN_CARD_SOURCE`, `EMAIL_SEND_CARD_SOURCE` or `LIMIT_STOP_CARD_SOURCE`. Its decision queues no message: the kernel acts on it, so no
 * agent turn follows (and none could read it as leave to act itself).
 */
function isKernelHeldCard(row: ApprovalRow): boolean {
  if (row.requesting_session !== null) return false;
  const payload = parsed(row.payload_json);
  const source = typeof payload === "object" && payload !== null ? (payload as { source?: unknown }).source : undefined;
  return source === KERNEL_HELD_CARD_SOURCE || source === LANE_QUESTION_CARD_SOURCE || source === HEALTH_KILL_CARD_SOURCE || source === DISK_CLEAN_CARD_SOURCE || source === LANE_WATCHDOG_CARD_SOURCE || source === RUN_STALL_CARD_SOURCE || source === MANAGER_ESCALATION_CARD_SOURCE || source === STEP_LOOP_CARD_SOURCE || source === RUN_LOGIN_CARD_SOURCE || source === EMAIL_SEND_CARD_SOURCE || source === SETUP_APPROVAL_CARD_SOURCE || source === LIMIT_STOP_CARD_SOURCE;
}

/** The decision's message text (Design 2's table): what happened, and whether the agent repeats the call. */
function decisionText(row: ApprovalRow, decision: ApprovalDecision, source: unknown, record: ApplyRecord | undefined): string {
  if (isModelQuestion(row)) return `The owner chose not to start the browser task, so nothing was opened. The task was: ${String((parsed(row.payload_json) as { task?: unknown }).task)}\nDon't start it again unless they ask for it.`;
  const head = `${decision === "deny" ? "denied" : "approved"} approval ${row.id}: ${row.action}`;
  if (decision === "deny") return `${head}. Nothing was done; do not repeat the call.`;
  if (record !== undefined) return "applied" in record ? `${head}. ${record.applied} Nothing to repeat.` : `${head}. ${record.apply_detail} Do not repeat the call.`;
  const rail = source === "rail" ? railCallOf(parsed(row.payload_json)) : undefined;
  if (rail === undefined) return head;
  return `${head}. Repeat exactly this call once, unchanged: tool ${rail.tool}, input ${canonicalJson(retryInputOf(rail.call))}.`;
}

/**
 * The owner's decision on a pending approval: `once` or `always` (approved)
 * or `deny` (denied). In one transaction: the row (`decided_by`,
 * `decided_at`), one `approval_decided` event (`{id, decision, by, action}`)
 * and one queued `message` event `{text, agent, approval_id}`
 * (`sourceRef: approval:<id>`); a kernel-held card (`isKernelHeldCard`) gets
 * no message. Returns the decided row. An `always` row is a standing grant
 * (`holdOrUseGrant`).
 *
 * A `once` on a rail approval whose payload's `tool` is in
 * `KERNEL_APPLIED_ACTIONS`, with an `applier` given, is applied by the kernel
 * in the same transaction (`applyHeld`, a savepoint) and its grant recorded as
 * used: one `approval_used` event `{id, tool, by: "kernel"}` linked to the
 * requesting session, whatever the outcome. The `approval_decided` event then
 * adds `applied` (the applier's sentence) or `apply_refused` and
 * `apply_detail`. An applied outcome's `after` runs once the transaction
 * committed; its throw is ignored. With no `applier`, nothing is applied and
 * the grant is left for the agent's retry.
 *
 * The message text: `approved approval <id>: <action>.` then the applied
 * sentence and `Nothing to repeat.`, the refusal and `Do not repeat the
 * call.`, or (another approved rail approval) the exact call to repeat once;
 * an approval an agent asked for (`source: "tool"`) or a payload with no
 * string `tool` gets `approved approval <id>: <action>` alone; a deny,
 * `denied approval <id>: <action>. Nothing was done; do not repeat the call.`
 *
 * The owner's `ownerMode` (D50) rides to the enable's applier on
 * `AppliedApproval.ownerMode`; the `approval_decided` event adds `mode: "live"`
 * only when the owner chose Live and the enable was applied.
 *
 * Throws `ApprovalError`, writing nothing: `no_such_approval`,
 * `approval_not_pending`, then `invalid_approval` for an `ownerMode` that is not
 * a `once` on a held enable with an applier (`ownerModeProblem`), then, for
 * `always`, `always_not_supported` (its message says which condition
 * `alwaysRefusal` found failing), then `invalid_approval` for an `ownerGrant`
 * the kernel refuses (`ownerGrantProblem`).
 */
export function decideApproval(store: Store, input: DecisionInput, now: Date, applier?: ApprovalApplier): ApprovalRow {
  const { id, decision, by } = input;
  if (decision !== "once" && decision !== "always" && decision !== "deny") {
    throw new ApprovalError("invalid_approval", `decision ${JSON.stringify(decision)} must be once, always or deny`);
  }
  const at = now.toISOString();
  let after: (() => void) | undefined;
  const decided = store.transaction(() => {
    const row = getApproval(store, id);
    if (row === undefined) throw new ApprovalError("no_such_approval", `no approval ${id}`);
    if (row.status !== "pending") throw new ApprovalError("approval_not_pending", `approval ${id} is not pending (it is ${row.status})`);
    if (isSetupCard(row.requesting_session, parsed(row.payload_json)) ? input.setupRecorded !== true || decision !== "once" || by !== OWNER || input.client !== "app" || input.via !== undefined || input.answeredBy !== undefined : input.setupRecorded !== undefined) {
      throw new ApprovalError("invalid_approval", SETUP_PRESS_ONLY);
    }
    if (isLimitStopCard(row) && (by !== OWNER || input.answeredBy !== undefined)) throw new ApprovalError("invalid_approval", "only the owner decides whether work goes on past five times its number");
    if (isModelQuestion(row) ? decision !== "deny" && (input.modelPicked === undefined || decision !== "once" || by !== OWNER || input.client !== "app") : input.modelPicked !== undefined) {
      throw new ApprovalError("invalid_approval", "the owner picks the model on this card in the Studio app; a plain yes doesn't say which");
    }
    if (isStuckStop(row) && decision !== "deny" && (by !== OWNER || input.client !== "app" || input.via !== undefined || input.answeredBy !== undefined)) {
      throw new ApprovalError("invalid_approval", "only the owner's press on this card in the Studio app stops the process");
    }
    // Read only: the held call, so the owner's mode and owner_grant are checked before a single write (a refusal decides nothing).
    const requested = requestedEvent(store, id);
    const source = requested?.payload.source;
    const rail = source === "rail" ? railCallOf(parsed(row.payload_json)) : undefined;
    // D50: the owner's mode is checked before `always`'s own refusal, so a mode with `always` is invalid_approval, never always_not_supported.
    const ownerMode = input.ownerMode;
    if (ownerMode !== undefined) {
      const problem = ownerModeProblem(decision, rail?.tool, applier, ownerMode);
      if (problem !== undefined) throw new ApprovalError("invalid_approval", problem);
    }
    if (input.gmailAlways !== undefined) {
      const problem = gmailAlwaysProblem(row, input);
      if (problem !== undefined) throw new ApprovalError("invalid_approval", problem);
    }
    // 28o: read first, so a question's `always` gets its own reason (the generic refusal below would refuse it too).
    const questions = ownerQuestionsOf(parsed(row.payload_json));
    if (questions !== undefined && decision === "always") throw new ApprovalError("always_not_supported", "a question is answered once; no standing grant answers it");
    if (decision === "always") {
      const refused = alwaysRefusal(store, row);
      if (refused !== undefined) throw new ApprovalError("always_not_supported", refused);
    }
    const ownerGrant = input.ownerGrant === undefined ? undefined : ({ kind: input.ownerGrant.kind, tools: [...new Set(input.ownerGrant.tools)] } satisfies OwnerGrant);
    if (ownerGrant !== undefined) {
      const problem = ownerGrantProblem(store, decision, rail?.tool, applier, ownerGrant);
      if (problem !== undefined) throw new ApprovalError("invalid_approval", problem);
    }
    // 28o: an owner question is answered once, with answers that match its own options; nothing else takes answers.
    let answered: OwnerAnswers | undefined;
    if (questions !== undefined && decision === "once") {
      if (input.answers === undefined) throw new ApprovalError("invalid_approval", "a question needs the owner's answer: approve it with answers");
      const refused = input.other === undefined ? undefined : otherRefusal(store, row);
      if (refused !== undefined) throw new ApprovalError("invalid_approval", refused);
      const checked = checkOwnerAnswers(questions, input.answers, input.notes, input.other, input.findings);
      if ("error" in checked) throw new ApprovalError("invalid_approval", checked.error);
      answered = checked;
    } else if (input.answers !== undefined || input.notes !== undefined || input.other !== undefined || input.findings !== undefined) {
      throw new ApprovalError("invalid_approval", "only an approved question takes answers");
    }
    const status: ApprovalStatus = decision === "deny" ? "denied" : "approved";
    const changed = store
      .prepare("UPDATE approvals SET status = ?, decision = ?, decided_by = ?, decided_at = ? WHERE id = ? AND status = 'pending'")
      .run(status, decision, by, at, id).changes;
    if (changed !== 1) throw new ApprovalError("approval_not_pending", `approval ${id} is not pending`);
    let record: ApplyRecord | undefined;
    if (decision === "once" && requested !== null && rail !== undefined && isKernelApplied(rail.tool) && applier !== undefined) {
      const event = requested.payload;
      const approval: AppliedApproval = {
        id,
        sessionId: row.requesting_session,
        agent: typeof event.agent === "string" ? namedAgent(event.agent) : null,
        subjectVersion: typeof event.subject_version === "number" ? event.subject_version : null,
        requestedEventId: requested.eventId,
        ...(ownerGrant === undefined ? {} : { ownerGrant }),
        ...(ownerMode === undefined ? {} : { ownerMode }),
      };
      const outcome = applyHeld(store, applier, rail.tool, rail.call.input, approval, now);
      // The grant is spent by the kernel on every attempt, so no later agent call can use it.
      appendEvent(store, "approval_used", { sessionId: row.requesting_session, taskId: null }, { id, tool: rail.tool, by: "kernel" }, at);
      if ("applied" in outcome) {
        record = { applied: outcome.applied };
        after = outcome.after;
      } else {
        record = { apply_refused: outcome.refused, apply_detail: outcome.text };
      }
    }
    // The owner's tick is recorded only when the applier applied the decision (a refused apply wrote nothing, grant included).
    const granted = ownerGrant !== undefined && record !== undefined && "applied" in record ? { owner_grant: { kind: ownerGrant.kind, tools: ownerGrant.tools } } : {};
    // D50: the owner's Live is recorded only when the enable was applied; Draft (no mode change) records nothing, as before.
    const live = ownerMode === "live" && record !== undefined && "applied" in record ? { mode: "live" } : {};
    const answers =
      answered === undefined
        ? {}
        : { answers: answered.answers, ...(answered.notes === undefined ? {} : { notes: answered.notes }), ...(answered.other === undefined ? {} : { other: answered.other }) };
    appendEvent(store, "approval_decided", { sessionId: row.requesting_session, taskId: null }, { id, decision, by, ...(input.client === undefined ? {} : { client: input.client }), ...(input.via === undefined ? {} : { via: input.via }), ...(input.gmailAlways === true ? { gmail_always: true } : {}), ...(input.modelPicked === undefined ? {} : { model_picked: input.modelPicked }), ...(input.answeredBy === undefined ? {} : { answered_by: input.answeredBy }), action: row.action, ...record, ...granted, ...live, ...answers }, at);
    // 23o: a decision on a kernel run session's held call continues THAT session (`../automate/launch.ts`, kind
    // `continue`), so its Supervisor carries on from the held step; it never wakes the crew member's own thread, whose
    // session would try the run's call itself. lc-2: a kernel-held card (no session) queues nothing: the kernel reads
    // the decided card and starts the run itself. Any other requester gets the decision as a message, as before.
    // D319: the yes started the task, whose report is the message. The no is told as every other no is.
    if (isKernelHeldCard(row) || (isModelQuestion(row) && decision === "once")) return getApproval(store, id) as ApprovalRow;
    // 28o: an owner question's session is waiting on this decision in `canUseTool`, which reads it from the store and
    // gives the answer (or the decline) to the call itself, so no message and no continuation is queued.
    if (questions !== undefined) return getApproval(store, id) as ApprovalRow;
    const text = decisionText(row, decision, source, record);
    const launch = row.requesting_session === null ? undefined : runLaunchOf(store, row.requesting_session);
    const payload =
      launch !== undefined && row.requesting_session !== null
        ? { agent: launch.agent, approval_id: id, [AUTOMATE_RUN_KEY]: continuePayloadOf(launch, row.requesting_session, runContinuationPrompt(text, decision === "deny")) }
        : { text, agent: messageAgent(store, row), approval_id: id };
    enqueueEvent(store, { kind: "message", payload, sourceRef: `approval:${id}` }, now);
    return getApproval(store, id) as ApprovalRow;
  });
  if (after !== undefined) {
    try {
      after();
    } catch {
      // The decision is committed; a failed follow-up (the mirror rewrite) never fails it.
    }
  }
  return decided;
}

export interface RailCall {
  /** The session's agent (`null` for none). */
  readonly agent: string | null;
  readonly sessionId: number;
  readonly action: string;
  /** The exact payload (`classifyToolCall`'s). */
  readonly payload: unknown;
  /** The tool name, for the `approval_used` / `approval_grant_used` event (and the `ALWAYS_HELD_TOOLS` check). */
  readonly tool: string;
  /** The pre-hold check's text, stored on a NEW approval's `approval_requested` event only (`requestApproval`); never matched on. */
  readonly display?: string;
  /** The pre-hold check's subject version, likewise (`subject_version`). */
  readonly subjectVersion?: number;
  /** The pre-hold check's subject, likewise (`subject`); a NEW approval with one withdraws older pending ones with the same subject. */
  readonly subject?: string;
}

/**
 * What the rail does with an outward call: run it on grant `id` (a one-shot one is consumed now), or hold it as new
 * approval `id`, which withdrew the older pending approvals `withdrawn` (oldest first; `[]` when it withdrew none).
 */
export type RailOutcome =
  | { readonly kind: "granted"; readonly id: number }
  | { readonly kind: "held"; readonly id: number; readonly withdrawn: readonly number[] };

/**
 * The calling session `?`'s standing grant for this call, as SQL over the
 * approvals alias `a` (parameters: calling session, action, payload, agent,
 * agent). The approved/always row has this call's action and exact canonical
 * payload; the same requester rule as a one-shot grant for a named agent; the
 * calling session's playbook; a recorded version equal to both the calling
 * session's and the playbook's current one; the rail as source; and no
 * `approval_grant_revoked` event.
 */
const STANDING_GRANT = `SELECT a.id FROM approvals a
    JOIN sessions c ON c.id = ?
    JOIN playbooks p ON p.id = a.playbook
   WHERE a.status = 'approved' AND a.decision = 'always' AND a.action = ? AND a.payload_json = ?
     AND a.requesting_agent = ? AND EXISTS (SELECT 1 FROM sessions s WHERE s.id = a.requesting_session AND s.agent = ?)
     AND a.playbook = c.playbook
     AND json_extract((${REQUESTED_EVENT}), '$.source') = 'rail'
     AND json_extract((${REQUESTED_EVENT}), '$.playbook_version') = c.playbook_version
     AND json_extract((${REQUESTED_EVENT}), '$.playbook_version') = p.version
     AND NOT EXISTS (SELECT 1 FROM events v WHERE v.kind = 'approval_grant_revoked' AND json_extract(v.payload_json, '$.id') = a.id)
   ORDER BY a.id LIMIT 1`;

/**
 * The rail's check-and-consume for one outward call, in one transaction.
 * An unused one-shot grant matches when it is `approved`/`once`, came from
 * the rail (`approval_requested` with `source: "rail"`; an agent's own
 * `kernel_approval_request` never grants a tool call), its payload is exactly
 * this call's (canonical JSON), and it is the same requester: for a named
 * agent, the same agent name AND a requesting session that ran that agent;
 * for a session with no agent, the same session. The oldest match is consumed
 * with one `approval_used` event (`{id, tool}`, linked to this session).
 *
 * With no one-shot match, a standing grant (`STANDING_GRANT`) matches only a
 * calling session with a named agent and a playbook at a version, and never
 * a tool in `ALWAYS_HELD_TOOLS`. Its use is one `approval_grant_used` event
 * (`{id, tool}`, linked to this session); it is not consumed. With no match,
 * the call is held: `insertApproval` (`requestApproval`'s work) with
 * `source: "rail"` (and the call's `display` / `subjectVersion` / `subject`,
 * when given), and the outcome carries the ids that hold withdrew. None of
 * those takes part in matching a grant; a grant used here withdraws nothing.
 */
export function holdOrUseGrant(store: Store, call: RailCall, now: Date): RailOutcome {
  const payloadJson = canonicalJson(call.payload);
  const agent = namedAgent(call.agent);
  return store.transaction((): RailOutcome => {
    const requester =
      agent !== null
        ? "a.requesting_agent = ? AND EXISTS (SELECT 1 FROM sessions s WHERE s.id = a.requesting_session AND s.agent = ?)"
        : "a.requesting_agent = ? AND a.requesting_session = ?";
    const grant = store
      .prepare<[string, string, string | number], number>(
        `SELECT a.id FROM approvals a
          WHERE a.status = 'approved' AND a.decision = 'once' AND a.payload_json = ? AND ${requester}
            AND EXISTS (SELECT 1 FROM events r WHERE r.kind = 'approval_requested'
                         AND json_extract(r.payload_json, '$.id') = a.id AND json_extract(r.payload_json, '$.source') = 'rail')
            AND NOT EXISTS (SELECT 1 FROM events u WHERE u.kind = 'approval_used' AND json_extract(u.payload_json, '$.id') = a.id)
          ORDER BY a.id LIMIT 1`,
      )
      .pluck()
      .get(payloadJson, agent ?? UNKNOWN_AGENT, agent ?? call.sessionId);
    if (grant !== undefined) {
      appendEvent(store, "approval_used", { sessionId: call.sessionId, taskId: null }, { id: grant, tool: call.tool }, now.toISOString());
      return { kind: "granted", id: grant };
    }
    if (agent !== null && !ALWAYS_HELD_TOOLS.includes(call.tool)) {
      const standing = store
        .prepare<[number, string, string, string, string], number>(STANDING_GRANT)
        .pluck()
        .get(call.sessionId, call.action, payloadJson, agent, agent);
      if (standing !== undefined) {
        appendEvent(store, "approval_grant_used", { sessionId: call.sessionId, taskId: null }, { id: standing, tool: call.tool }, now.toISOString());
        return { kind: "granted", id: standing };
      }
    }
    const { row, withdrawn } = insertApproval(
      store,
      {
        agent: call.agent,
        sessionId: call.sessionId,
        action: call.action,
        payload: call.payload,
        source: "rail",
        ...(call.display === undefined ? {} : { display: call.display }),
        ...(call.subjectVersion === undefined ? {} : { subjectVersion: call.subjectVersion }),
        ...(call.subject === undefined ? {} : { subject: call.subject }),
      },
      now,
    );
    return { kind: "held", id: row.id, withdrawn };
  });
}

/** A standing grant as the API and CLI show it. */
export interface GrantView {
  /** The grant's id: the approval's. */
  readonly id: number;
  /** The playbook and the version the grant was given on. */
  readonly playbook: ApprovalPlaybook;
  readonly action: string;
  /** The exact payload it lets through, parsed (the stored text when it is not JSON). */
  readonly payload: unknown;
  readonly requesting_agent: string;
  /** When the owner answered `always` (`approvals.decided_at`). */
  readonly granted_at: string | null;
  /** Whether its version is still the playbook's current one: a grant that is not current never matches. */
  readonly current: boolean;
}

interface GrantRow {
  readonly id: number;
  readonly playbook: number;
  readonly slug: string;
  readonly version: number | null;
  readonly current_version: number;
  readonly action: string;
  readonly payload_json: string;
  readonly requesting_agent: string;
  readonly decided_at: string | null;
  readonly revoked: number;
}

/** Every approved/always row with a playbook (oldest first), with whether it was revoked; `id` narrows to one. */
function grantRows(store: Store, id?: number): GrantRow[] {
  const sql = `SELECT a.id, a.playbook, p.slug, json_extract((${REQUESTED_EVENT}), '$.playbook_version') AS version, p.version AS current_version,
                      a.action, a.payload_json, a.requesting_agent, a.decided_at,
                      EXISTS (SELECT 1 FROM events v WHERE v.kind = 'approval_grant_revoked' AND json_extract(v.payload_json, '$.id') = a.id) AS revoked
                 FROM approvals a JOIN playbooks p ON p.id = a.playbook
                WHERE a.status = 'approved' AND a.decision = 'always'${id === undefined ? "" : " AND a.id = ?"}
                ORDER BY a.id`;
  const stmt = store.prepare<number[], GrantRow>(sql);
  return id === undefined ? stmt.all() : stmt.all(id);
}

function grantView(row: GrantRow): GrantView {
  const version = typeof row.version === "number" ? row.version : null;
  return {
    id: row.id,
    playbook: { id: row.playbook, slug: row.slug, version },
    action: row.action,
    payload: parsed(row.payload_json),
    requesting_agent: row.requesting_agent,
    granted_at: row.decided_at,
    current: version !== null && version === row.current_version,
  };
}

/** Every standing grant the owner has not revoked (oldest first), current or not. */
export function listGrants(store: Store): GrantView[] {
  return grantRows(store)
    .filter((r) => r.revoked === 0)
    .map(grantView);
}

export interface RevokeInput {
  readonly id: number;
  /** Phase 3: always `owner`. */
  readonly by: string;
}

/**
 * The owner revokes standing grant `id`: one `approval_grant_revoked` event
 * (`{id, by}`) in one transaction; the grant never matches again and is no
 * longer listed. Returns the grant as it was. Throws `ApprovalError`, writing
 * nothing: `no_such_grant` (no approved/always approval with a playbook has
 * that id), `grant_revoked` (it is already revoked).
 */
export function revokeGrant(store: Store, input: RevokeInput, now: Date): GrantView {
  const { id, by } = input;
  return store.transaction(() => {
    const row = grantRows(store, id)[0];
    if (row === undefined) throw new ApprovalError("no_such_grant", `no grant ${id}`);
    if (row.revoked !== 0) throw new ApprovalError("grant_revoked", `grant ${id} is already revoked`);
    appendEvent(store, "approval_grant_revoked", { sessionId: null, taskId: null }, { id, by }, now.toISOString());
    return grantView(row);
  });
}
