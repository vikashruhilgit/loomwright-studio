// The playbooks feature's store: every read and write of `playbooks` and
// `playbook_versions` (migration 13). Wright's tools and the owner's routes
// (`./drafts.ts`) only call these functions. Mechanism only (invariant 1):
// every policy value an agent gives is a proposal (`*_set_by = 'wright'`), the
// owner sets any of them (`'owner'`), and an agent can never overwrite the
// owner's value or change a playbook the owner turned off.
//
// Every change runs in ONE transaction (a savepoint inside the caller's, such
// as a tool's work step) that writes the row, the version snapshot when it
// makes a version, the linked trigger (through the triggers feature's public
// index: `registerTrigger` / `updateTriggerSpec`, so a refused spec rolls the
// whole change back) and exactly one audit event of its own `playbook_*` kind
// (`PLAYBOOK_AUDIT_KINDS`), so all of it commits or rolls back together.
//
// Versions: a create is version 1 with its snapshot; every update or owner
// set that changes something makes the next version, with one
// `playbook_versions` row holding the full row after the change, and puts an
// `enabled` playbook back to `draft` (a `disabled` one stays `disabled`). A
// change that changes nothing writes nothing. Disabling makes no version.
//
// Who turned a playbook off is read from the append-only log (the newest
// `playbook_disabled` for it), as the triggers feature reads its toggles:
// there is no `disabled_by` column.
//
// The jobs a playbook names (`jobs`, migration 23's `jobs_json`) are a change
// field like `name` and `intent`, never a policy field: no `*_set_by`, and the
// owner's `set` does not take them (the owner changes them by asking Wright).
// So is the repository its work goes to (`target_repo`, migration 25): one
// `owner/name`, checked by `./target-repo.ts`, `none` on an update clears it.
//
// The `studio` CLI loads this module (through `./drafts.ts`): it imports only
// `../loop/internal.js`, the CLI-safe job vocabulary (`../features/catalogue.js`),
// the triggers feature's public index and this feature's types, never the
// Agent SDK, the session manager or `kernel.ts`.
import { numberSaved } from "../budget/token-limits.js";
import { TOOL_JOB_IDS, isToolJob } from "../features/catalogue.js";
import type { ToolJob } from "../features/catalogue.js";
import { appendEvent } from "../loop/internal.js";
import type { EventRef } from "../loop/internal.js";
import type { Store } from "../store/store.js";
import { TRIGGER_KINDS, TriggerError, listTriggers, registerTrigger, updateTriggerSpec } from "../triggers/index.js";
import type { TriggerView } from "../triggers/index.js";
import { checkTargetRepo } from "./target-repo.js";
import { DEDUPE_KEY_FIELDS, MERGE_REQUIREMENT_KINDS, PLAYBOOK_MODES, PLAYBOOK_PRIORITIES, PR_CLAIM_VALUES } from "./types.js";
import type { MergeRequirementKind, PlaybookPriority, PolicySetter } from "./types.js";

/**
 * The audit event kinds the playbooks feature appends (actor `kernel`), one
 * per change: this store's, then the dry run's (`./dry-run.ts`) and the
 * owner-approved enable's (`enablePlaybook`).
 */
export const PLAYBOOK_AUDIT_KINDS = ["playbook_created", "playbook_updated", "playbook_disabled", "playbook_dry_run", "playbook_enabled", "playbook_archived", "playbook_restored"] as const;

/** The policy fields a playbook change names (`playbook_updated.fields`) and the owner's `set` takes. */
export const PLAYBOOK_POLICY_FIELDS = ["dedupe_key", "priority", "model", "token_limit", "mode", "merge_requirement", "pr_claim"] as const;
export type PlaybookPolicyField = (typeof PLAYBOOK_POLICY_FIELDS)[number];

/**
 * Every field `updatePlaybook` takes, in the order a `playbook_updated` event
 * lists them. `jobs` and `target_repo` are change fields, not policy fields (no `*_set_by`).
 */
export const PLAYBOOK_CHANGE_FIELDS = ["name", "intent", "jobs", "target_repo", "trigger", ...PLAYBOOK_POLICY_FIELDS] as const;
export type PlaybookChangeField = (typeof PLAYBOOK_CHANGE_FIELDS)[number];

export const MAX_PLAYBOOK_NAME = 200;
export const MAX_PLAYBOOK_INTENT = 2_000;
export const MAX_PLAYBOOK_MODEL = 200;
/** A slug is cut to this many characters before a `-2`, `-3`, … suffix. */
export const MAX_SLUG_BASE = 48;

/** The owner's word, on the CLI and the `set` route, for clearing a nullable policy field. */
export const CLEAR_VALUE = "none";

/**
 * Why a playbook operation was refused; `message` starts with the field it is
 * about, or names the problem. `crew_cannot_draft`: a registered crew
 * member's session called a drafting tool (Wright drafts a crew member's
 * playbooks). `agent_off`: the crew member a playbook is for is `off`.
 * `live_mode_owner_only`: Wright or a crew member gave `mode` `live` on a
 * create or an update; only the owner makes a playbook live: Live on its
 * enable approval card (D50, `enablePlaybook`) or the owner's `set`.
 * `live_needs_enable`: the owner's `set` of `mode` `live` on a playbook that is
 * not `enabled` (an enable needs a done dry run at that version, so `enabled`
 * is the evidence of both).
 */
export type PlaybookErrorCode = "invalid_input" | "not_found" | "not_owner" | "owner_off" | "crew_cannot_draft" | "agent_off" | "live_mode_owner_only" | "live_needs_enable" | "archived" | "live_run";

export class PlaybookError extends Error {
  readonly code: PlaybookErrorCode;

  constructor(code: PlaybookErrorCode, message: string) {
    super(message);
    this.name = "PlaybookError";
    this.code = code;
  }
}

/** A `playbooks` row as stored (every column of migration 13, migration 17's `mode`, migration 21's `merge_requirement` and migration 37's `pr_claim`). */
export interface PlaybookRow {
  readonly id: number;
  readonly slug: string;
  readonly name: string;
  readonly owning_agent: string;
  readonly intent: string;
  readonly status: string;
  readonly version: number;
  /** A JSON array of `DEDUPE_KEY_FIELDS` values, or null. */
  readonly dedupe_key_spec: string | null;
  readonly dedupe_key_set_by: string | null;
  readonly priority: string;
  readonly priority_set_by: string | null;
  readonly model: string | null;
  readonly model_set_by: string | null;
  readonly effort: string | null;
  readonly effort_set_by: string | null;
  readonly token_limit_per_day: number | null;
  readonly token_limit_set_by: string | null;
  readonly api_key_fallback_json: string | null;
  readonly api_key_fallback_set_by: string | null;
  readonly created_at: string;
  readonly updated_at: string;
  /** One of `PLAYBOOK_MODES` (migration 17; `draft` until set). */
  readonly mode: string;
  readonly mode_set_by: string | null;
  /** `none`, `studio_approval` or `reviews:<N>` (`MERGE_REQUIREMENT_KINDS`; migration 21); null until set (no default). */
  readonly merge_requirement: string | null;
  readonly merge_requirement_set_by: string | null;
  /** `off` or `on` (`PR_CLAIM_VALUES`; migration 37, 28l); null until set, which reads `off` (`prClaimOf`). */
  readonly pr_claim: string | null;
  readonly pr_claim_set_by: string | null;
  /** A JSON array of job ids from `TOOL_JOBS` (migration 23), in `TOOL_JOBS` order; null: the playbook names no jobs. */
  readonly jobs_json: string | null;
  /** The `owner/name` repository its pull requests go to (migration 25); null: it names none. */
  readonly target_repo: string | null;
  /** When the owner archived it (migration 29, hk-1); null when it is not archived. */
  readonly archived_at: string | null;
}

/** A playbook as listed: its row, its linked trigger's id and next fire (null when it has none). */
export interface PlaybookListing extends PlaybookRow {
  readonly trigger_id: number | null;
  readonly next_fire_at: string | null;
}

/** What a change came to: the row after it, its linked trigger, and whether anything was written. */
export interface PlaybookChange {
  readonly playbook: PlaybookRow;
  readonly trigger: TriggerView | null;
  /** `false`: it already was so (nothing written, no version, no event). */
  readonly changed: boolean;
}

/**
 * `value` as the `jobs_json` column stores it: a non-empty list of distinct
 * job ids from `TOOL_JOBS`, stored in `TOOL_JOBS` order (so the same jobs in
 * another order change nothing). Throws `invalid_input` naming `jobs`.
 */
export function checkJobs(value: unknown): string {
  if (!Array.isArray(value) || value.length === 0) throw invalid(`jobs must be a non-empty list of distinct jobs from ${TOOL_JOB_IDS.join(", ")}`);
  const seen = new Set<ToolJob>();
  for (const job of value) {
    if (!isToolJob(job)) throw invalid(`jobs: unknown job ${shown(job)} (the jobs are ${TOOL_JOB_IDS.join(", ")})`);
    if (seen.has(job)) throw invalid(`jobs: job ${job} is listed twice`);
    seen.add(job);
  }
  return JSON.stringify(TOOL_JOB_IDS.filter((job) => seen.has(job)));
}

/** The jobs a stored `jobs_json` names, in `TOOL_JOBS` order: none for null, and none of an unreadable value or an unknown id (never a guessed job). */
export function playbookJobsOf(row: Pick<PlaybookRow, "jobs_json">): readonly ToolJob[] {
  if (row.jobs_json === null) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(row.jobs_json);
  } catch {
    return [];
  }
  return Array.isArray(parsed) ? TOOL_JOB_IDS.filter((job) => parsed.includes(job)) : [];
}

/** A playbook's trigger as an agent gives it: `once` with an instant, or `cron` with an expression and an IANA zone. */
export interface PlaybookTriggerInput {
  readonly kind: string;
  readonly spec: string;
  readonly tz?: string | undefined;
}

/** Each policy field's value column and who-set-it column. */
const POLICY_COLUMNS: Readonly<Record<PlaybookPolicyField, { readonly value: keyof PlaybookRow; readonly setBy: keyof PlaybookRow }>> = {
  dedupe_key: { value: "dedupe_key_spec", setBy: "dedupe_key_set_by" },
  priority: { value: "priority", setBy: "priority_set_by" },
  model: { value: "model", setBy: "model_set_by" },
  token_limit: { value: "token_limit_per_day", setBy: "token_limit_set_by" },
  mode: { value: "mode", setBy: "mode_set_by" },
  merge_requirement: { value: "merge_requirement", setBy: "merge_requirement_set_by" },
  pr_claim: { value: "pr_claim", setBy: "pr_claim_set_by" },
};

type ColumnValue = string | number | null;

/** The `by` an agent's (Wright's) change records; anything else counts as the owner's. */
export const WRIGHT: PolicySetter = "wright";
const OWNER: PolicySetter = "owner";

function invalid(message: string): PlaybookError {
  return new PlaybookError("invalid_input", message);
}

function isOneOf<T extends string>(set: readonly T[], value: unknown): value is T {
  return typeof value === "string" && (set as readonly string[]).includes(value);
}

/** A value from the input, short and quoted, for a refusal's message. */
export function shown(value: unknown): string {
  const s = JSON.stringify(typeof value === "string" ? value : (value ?? null)) ?? "undefined";
  return s.length > 66 ? `${s.slice(0, 64)}…` : s;
}

// ---- Validation (before any write) -------------------------------------------

function checkAgent(agent: unknown): string {
  if (typeof agent !== "string" || agent === "" || agent.includes("\u0000")) throw invalid("a playbook needs an owning agent");
  return agent;
}

function checkName(name: unknown): string {
  if (typeof name !== "string" || name.trim() === "" || name.length > MAX_PLAYBOOK_NAME) {
    throw invalid(`name must be 1-${MAX_PLAYBOOK_NAME} characters, not blank`);
  }
  if (/[\u0000-\u001f\u007f]/.test(name)) throw invalid("name must be one line, with no NUL or other control character");
  return name;
}

function checkIntent(intent: unknown): string {
  if (typeof intent !== "string" || intent.trim() === "") throw invalid("intent must not be empty");
  if (intent.length > MAX_PLAYBOOK_INTENT) throw invalid(`intent must be at most ${MAX_PLAYBOOK_INTENT} characters`);
  if (intent.includes("\u0000")) throw invalid("intent must not contain a NUL character");
  return intent;
}

function checkTriggerInput(trigger: unknown): PlaybookTriggerInput {
  const t = trigger as { kind?: unknown; spec?: unknown; tz?: unknown } | null;
  if (typeof t !== "object" || t === null || typeof t.kind !== "string" || typeof t.spec !== "string" || (t.tz !== undefined && typeof t.tz !== "string")) {
    throw invalid(`trigger must be {kind: once, spec} or {kind: cron, spec, tz}`);
  }
  return { kind: t.kind, spec: t.spec, ...(t.tz === undefined ? {} : { tz: t.tz }) };
}

/**
 * The policy fields never cleared, not even by the owner: `priority` and `mode` have a NOT NULL
 * column; `merge_requirement` has `none` as a value, so a set requirement is changed, never unset; `pr_claim` is
 * `off` or `on` (unset already reads `off`), so it is changed, never unset.
 */
const UNCLEARABLE: readonly PlaybookPolicyField[] = Object.freeze(["priority", "mode", "merge_requirement", "pr_claim"]);

/** A `merge_requirement` value as its parts: `reviews:<N>` carries its N, `none` and `studio_approval` have none. `null` for any other text. */
export function parseMergeRequirement(value: unknown): { readonly kind: MergeRequirementKind; readonly reviews: number | null } | null {
  if (isOneOf(MERGE_REQUIREMENT_KINDS, value) && value !== "reviews") return { kind: value, reviews: null };
  if (typeof value !== "string") return null;
  const m = /^reviews:([1-9]\d{0,8})$/.exec(value);
  return m === null ? null : { kind: "reviews", reviews: Number(m[1]) };
}

/**
 * `value` for policy field `field` as its column stores it, or a refusal
 * (`invalid_input`, message starting with the field name). `null` clears a
 * nullable field, and only when `allowClear` (the owner's `none`); `priority`
 * and `mode` cannot be cleared. `allowClear` is the owner's call (`set`, the
 * CLI's check); an agent's create or update passes `false`. `mode` `live` is
 * refused `live_mode_owner_only` when `allowClear` is false, on every agent
 * path: each one calls this check. The owner's `live` passes here and meets
 * `live_needs_enable` in `setPlaybookPolicy`, which reads the row.
 * `merge_requirement` is `none`, `studio_approval` or `reviews:<N>` (N >= 1, a
 * plain decimal), and cannot be cleared either. `pr_claim` is `off` or `on` (28l), and cannot be cleared.
 */
export function checkPolicyValue(field: PlaybookPolicyField, value: unknown, allowClear: boolean): ColumnValue {
  if (value === null && allowClear && !UNCLEARABLE.includes(field)) return null;
  switch (field) {
    case "dedupe_key": {
      if (!Array.isArray(value) || value.length === 0) {
        throw invalid(`dedupe_key must be a non-empty list of distinct fields from ${DEDUPE_KEY_FIELDS.join(", ")}`);
      }
      const seen = new Set<string>();
      for (const f of value) {
        if (!isOneOf(DEDUPE_KEY_FIELDS, f)) throw invalid(`dedupe_key: unknown field ${shown(f)} (the fields are ${DEDUPE_KEY_FIELDS.join(", ")})`);
        if (seen.has(f)) throw invalid(`dedupe_key: field ${f} is listed twice`);
        seen.add(f);
      }
      return JSON.stringify(value);
    }
    case "priority":
      if (!isOneOf(PLAYBOOK_PRIORITIES, value)) throw invalid(`priority must be one of ${PLAYBOOK_PRIORITIES.join(", ")} (got ${shown(value)})`);
      return value;
    case "model":
      if (typeof value !== "string" || !/^[^\s\u0000-\u001f\u007f]{1,200}$/.test(value)) {
        throw invalid(`model must be 1-${MAX_PLAYBOOK_MODEL} characters with no whitespace, NUL or other control character`);
      }
      return value;
    case "token_limit":
      if (typeof value !== "number" || !Number.isSafeInteger(value) || value <= 0) throw invalid("token_limit must be a positive whole number of tokens per day");
      return value;
    case "mode":
      if (!isOneOf(PLAYBOOK_MODES, value)) throw invalid(`mode must be one of ${PLAYBOOK_MODES.join(", ")} (got ${shown(value)})`);
      if (value === "live" && !allowClear) throw new PlaybookError("live_mode_owner_only", "live_mode_owner_only: only the owner can set mode live (the owner picks Live on the playbook's enable approval card, or with the Draft/Live control on its playbook page); an agent proposes draft");
      return value;
    case "merge_requirement":
      if (parseMergeRequirement(value) === null) {
        throw invalid(`merge_requirement must be none, studio_approval or reviews:<N> with N a whole number of at least 1 (got ${shown(value)})`);
      }
      return value as string;
    case "pr_claim":
      if (!isOneOf(PR_CLAIM_VALUES, value)) throw invalid(`pr_claim must be one of ${PR_CLAIM_VALUES.join(", ")} (got ${shown(value)})`);
      return value;
  }
}

/**
 * The owner's typed `<value>` for `<field>` (`studio playbooks set`, the
 * `set` route) as the value `setPlaybookPolicy` takes: `none` clears a
 * nullable field; a dedupe key is comma-separated fields; a token limit is a
 * decimal integer. Throws `invalid_input` naming the field (an unknown field
 * names `field`). Pure: the CLI checks with it before calling the API.
 */
export function parseOwnerPolicyValue(field: string, raw: string): { readonly field: PlaybookPolicyField; readonly value: unknown } {
  if (!isOneOf(PLAYBOOK_POLICY_FIELDS, field)) throw invalid(`field must be one of ${PLAYBOOK_POLICY_FIELDS.join(", ")} (got ${shown(field)})`);
  if (typeof raw !== "string") throw invalid(`${field}: the value must be a string`);
  let value: unknown = raw;
  // For merge_requirement `none` is a value (no requirement), not the clear word.
  if (raw === CLEAR_VALUE && field !== "merge_requirement") {
    if (field === "priority") throw invalid(`priority cannot be cleared: it is one of ${PLAYBOOK_PRIORITIES.join(", ")}`);
    if (field === "mode") throw invalid(`mode cannot be cleared: it is one of ${PLAYBOOK_MODES.join(", ")}`);
    if (field === "pr_claim") throw invalid(`pr_claim cannot be cleared: it is one of ${PR_CLAIM_VALUES.join(", ")}`);
    value = null;
  } else if (field === "dedupe_key") value = raw.split(",").map((f) => f.trim());
  else if (field === "token_limit") {
    if (!/^[1-9]\d{0,15}$/.test(raw)) throw invalid("token_limit must be a positive whole number of tokens per day");
    value = Number(raw);
  }
  checkPolicyValue(field, value, true);
  return { field, value };
}

/**
 * A given `target_repo` as its column stores it: `undefined` when not given, `null`
 * for the clear word `none`, else `checkTargetRepo`'s `owner/name` (`invalid_input`
 * naming `target_repo` otherwise).
 */
function targetRepoGiven(value: unknown): string | null | undefined {
  if (value === undefined) return undefined;
  return value === CLEAR_VALUE ? null : checkTargetRepo(value);
}

/** The policy values given among `values`, each checked, as column values (absent ⇒ not given). */
function checkGivenPolicy(values: Partial<Record<PlaybookPolicyField, unknown>>): Map<PlaybookPolicyField, ColumnValue> {
  const given = new Map<PlaybookPolicyField, ColumnValue>();
  for (const field of PLAYBOOK_POLICY_FIELDS) {
    if (values[field] !== undefined) given.set(field, checkPolicyValue(field, values[field], false));
  }
  return given;
}

// ---- Reads -----------------------------------------------------------------

function readRow(store: Store, id: number): PlaybookRow | undefined {
  return store.prepare<[number], PlaybookRow>("SELECT * FROM playbooks WHERE id = ?").get(id);
}

/** A playbook by id, or by slug (a decimal string is an id); `undefined` when there is none. */
export function getPlaybook(store: Store, ref: number | string): PlaybookRow | undefined {
  if (typeof ref === "number") return Number.isSafeInteger(ref) ? readRow(store, ref) : undefined;
  if (/^[1-9]\d{0,15}$/.test(ref)) return readRow(store, Number(ref));
  return store.prepare<[string], PlaybookRow>("SELECT * FROM playbooks WHERE slug = ?").get(ref);
}

/** The trigger linked to `row` (`triggers.playbook` = its slug, owned by its agent; the first by id), or `null`. */
export function linkedTriggerOf(store: Store, row: Pick<PlaybookRow, "slug" | "owning_agent">): TriggerView | null {
  return listTriggers(store, { all: true, agent: row.owning_agent }).find((t) => t.playbook === row.slug) ?? null;
}

export interface ListPlaybooksParams {
  /** Include `disabled` playbooks (default: `draft` and `enabled` only). */
  readonly all?: boolean;
  /** Include archived playbooks (hk-1; default: left out, `all` or not). */
  readonly archived?: boolean;
  /** Only this agent's playbooks (default: every agent's). */
  readonly agent?: string;
}

/** Playbooks in id order, each with its linked trigger's id and next fire. Archived ones only when `params.archived` (hk-1). */
export function listPlaybooks(store: Store, params: ListPlaybooksParams = {}): PlaybookListing[] {
  const where: string[] = [];
  const args: unknown[] = [];
  if (params.all !== true) where.push("status <> 'disabled'");
  if (params.archived !== true) where.push("archived_at IS NULL");
  if (params.agent !== undefined) {
    where.push("owning_agent = ?");
    args.push(params.agent);
  }
  const rows = store
    .prepare<unknown[], PlaybookRow>(`SELECT * FROM playbooks ${where.length === 0 ? "" : `WHERE ${where.join(" AND ")}`} ORDER BY id`)
    .all(...args);
  if (rows.length === 0) return [];
  const linked = new Map<string, TriggerView>();
  for (const t of listTriggers(store, { all: true })) {
    if (t.playbook !== null && !linked.has(`${t.owning_agent}\u0000${t.playbook}`)) linked.set(`${t.owning_agent}\u0000${t.playbook}`, t);
  }
  return rows.map((row) => {
    const t = linked.get(`${row.owning_agent}\u0000${row.slug}`);
    return { ...row, trigger_id: t?.id ?? null, next_fire_at: t?.next_fire_at ?? null };
  });
}

/** One stored version of a playbook. */
export interface PlaybookVersion {
  readonly version: number;
  /** The full row at that version. */
  readonly snapshot: unknown;
  readonly created_at: string;
}

/** Playbook `id`'s versions, oldest first. */
export function listPlaybookVersions(store: Store, id: number): PlaybookVersion[] {
  return store
    .prepare<[number], { version: number; snapshot_json: string; created_at: string }>(
      "SELECT version, snapshot_json, created_at FROM playbook_versions WHERE playbook = ? ORDER BY version",
    )
    .all(id)
    .map((v) => {
      let snapshot: unknown = null;
      try {
        snapshot = JSON.parse(v.snapshot_json) as unknown;
      } catch {
        // Unreadable: null.
      }
      return { version: v.version, snapshot, created_at: v.created_at };
    });
}

/**
 * The newest `playbook_disabled` event for playbook `id`: its `by` (null when
 * not a string) and its `at`, or `null` when there is none. Read only.
 */
export function lastDisabledEvent(store: Store, id: number): { readonly by: string | null; readonly at: string } | null {
  const last = store
    .prepare<[number], { by: unknown; at: string }>(
      `SELECT json_extract(payload_json, '$.by') AS by, at FROM events
        WHERE kind = 'playbook_disabled' AND json_valid(payload_json) AND json_extract(payload_json, '$.playbook_id') = ?
        ORDER BY id DESC LIMIT 1`,
    )
    .get(id);
  return last === undefined ? null : { by: typeof last.by === "string" ? last.by : null, at: last.at };
}

/**
 * Who last turned playbook `id` off: the `by` of the newest
 * `playbook_disabled` event for it, or `null` when there is none.
 */
function lastDisabledBy(store: Store, id: number): string | null {
  return lastDisabledEvent(store, id)?.by ?? null;
}

/**
 * Whether the owner turned this playbook off: it is `disabled` and the newest
 * `playbook_disabled` for it is not an agent's. Without an agent's event to
 * show otherwise, a `disabled` playbook counts as the owner's off (a gap in
 * the evidence never unlocks it).
 */
function ownerTurnedOff(store: Store, row: PlaybookRow): boolean {
  return row.status === "disabled" && lastDisabledBy(store, row.id) !== WRIGHT;
}

function ownerOff(id: number): PlaybookError {
  return new PlaybookError("owner_off", `playbook ${id} was turned off by the owner; an agent cannot change or disable it. To turn it back on, ask the owner with kernel_playbook_enable: only the owner's approval turns it on`);
}

/**
 * Throws `PlaybookError("owner_off")` when the owner turned playbook `id` off
 * (a missing playbook passes). Every agent path that changes, disables or
 * dry-runs a playbook calls it, including a repeated tool call whose stored
 * first result predates the owner's off. The enable request does not (item
 * 23g): it is always held, and the owner's approval is what turns an
 * owner-off playbook back on (`enable.ts`, `draftOf` and `enableApproved`).
 * An archived playbook (hk-1) throws `PlaybookError("archived")` first, so no
 * agent path changes, disables or dry-runs it.
 */
export function refuseIfOwnerTurnedOff(store: Store, id: number): void {
  const row = readRow(store, id);
  if (row !== undefined && row.archived_at !== null) throw archivedError(id);
  if (row !== undefined && ownerTurnedOff(store, row)) throw ownerOff(id);
}

/** The refusal for any change that would run or enable an archived playbook (hk-1). */
export function archivedError(id: number): PlaybookError {
  return new PlaybookError("archived", `archived: playbook ${id} is archived by the owner; it never runs. The owner restores it first (it comes back off)`);
}

// ---- Writes ----------------------------------------------------------------

/**
 * The slug `name` derives: lowercase, runs of non-`[a-z0-9]` as `-`, trimmed
 * of `-`, cut to `MAX_SLUG_BASE`; `playbook` when empty, and `playbook-<digits>`
 * when it is all digits (a ref of only digits is read as an id, so a slug must
 * never be one: `getPlaybook`).
 */
export function slugBase(name: string): string {
  const base = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, MAX_SLUG_BASE)
    .replace(/-+$/, "");
  if (base === "") return "playbook";
  return /^\d+$/.test(base) ? `playbook-${base}` : base;
}

/** `slugBase(name)`, or the first of `-2`, `-3`, … appended to it that no playbook has. */
function freeSlug(store: Store, name: string): string {
  const base = slugBase(name);
  const taken = store.prepare<[string], number>("SELECT 1 FROM playbooks WHERE slug = ?").pluck();
  for (let n = 1; ; n++) {
    const slug = n === 1 ? base : `${base}-${n}`;
    if (taken.get(slug) === undefined) return slug;
  }
}

/** A trigger refusal as the playbook's: `trigger: <message>`. Anything else is rethrown as it is. */
function asTriggerRefusal(err: unknown): unknown {
  return err instanceof TriggerError ? invalid(`trigger: ${err.message}`) : err;
}

/** Register `slug`'s linked trigger: `wake_agent` with text `Playbook <slug>` (what a fire does is item 08's). */
function registerLinked(store: Store, agent: string, slug: string, trigger: PlaybookTriggerInput, sessionId: number | null, now: Date): number {
  try {
    return registerTrigger(
      store,
      { agent, kind: trigger.kind as (typeof TRIGGER_KINDS)[number], spec: trigger.spec, tz: trigger.tz, action: "wake_agent", text: `Playbook ${slug}`, playbook: slug, sessionId },
      now,
    ).id;
  } catch (err) {
    throw asTriggerRefusal(err);
  }
}

/** Snapshot playbook `id` as it is now (every column) as version `version`. */
function writeSnapshot(store: Store, id: number, version: number, at: string): void {
  const row = readRow(store, id);
  store.prepare("INSERT INTO playbook_versions (playbook, version, snapshot_json, created_at) VALUES (?, ?, ?, ?)").run(id, version, JSON.stringify(row), at);
}

function refOf(sessionId: number | null | undefined): EventRef {
  return { sessionId: sessionId ?? null, taskId: null };
}

export interface CreatePlaybookParams {
  /** The owning agent: the calling session's `sessions.agent`. */
  readonly agent: string;
  readonly name: string;
  readonly intent: string;
  readonly trigger: PlaybookTriggerInput;
  readonly dedupe_key?: readonly string[] | undefined;
  readonly priority?: string | undefined;
  readonly model?: string | undefined;
  readonly token_limit?: number | undefined;
  readonly mode?: string | undefined;
  readonly merge_requirement?: string | undefined;
  readonly pr_claim?: string | undefined;
  /** The jobs it names (`checkJobs`): Wright's proposal from the owner's words. Absent: none named. */
  readonly jobs?: readonly string[] | undefined;
  /** The repository its work goes to (`checkTargetRepo`: `owner/name`; `none` is no repository). Absent: none named. */
  readonly target_repo?: string | undefined;
  /** The session that asked, for the audit rows. */
  readonly sessionId?: number | null;
  /** Who chose the given values: `owner` when they read them on a card and pressed its button (D326). Absent: Wright proposed them. */
  readonly by?: PolicySetter;
}

/**
 * Create a `draft` playbook at version 1 owned by `agent`, every given policy
 * value proposed (`*_set_by = 'wright'`, or `params.by`), its `jobs` (`checkJobs`) when given,
 * with its linked trigger, its version
 * 1 snapshot and `playbook_created`, in one transaction. The slug is derived
 * from the name once. Throws `PlaybookError("invalid_input")` naming the field
 * before anything is stored (`trigger: …` for a spec the triggers feature
 * refuses).
 */
export function createPlaybook(store: Store, params: CreatePlaybookParams, now: Date): PlaybookChange {
  const agent = checkAgent(params.agent);
  const name = checkName(params.name);
  const intent = checkIntent(params.intent);
  const trigger = checkTriggerInput(params.trigger);
  const jobs = params.jobs === undefined ? null : checkJobs(params.jobs);
  const targetRepo = targetRepoGiven(params.target_repo) ?? null;
  const policy = checkGivenPolicy(params);
  const at = now.toISOString();
  const sessionId = params.sessionId ?? null;
  const by = params.by ?? WRIGHT;
  const proposed = (field: PlaybookPolicyField): PolicySetter | null => (policy.has(field) ? by : null);
  return store.transaction((): PlaybookChange => {
    const slug = freeSlug(store, name);
    // The trigger first: its own validation refuses before the playbook is written.
    const triggerId = registerLinked(store, agent, slug, trigger, sessionId, now);
    const id = Number(
      store
        .prepare(
          `INSERT INTO playbooks (slug, name, owning_agent, intent, status, version,
             dedupe_key_spec, dedupe_key_set_by, priority, priority_set_by, model, model_set_by, token_limit_per_day, token_limit_set_by,
             mode, mode_set_by, merge_requirement, merge_requirement_set_by, pr_claim, pr_claim_set_by, jobs_json, target_repo, created_at, updated_at)
           VALUES (?, ?, ?, ?, 'draft', 1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          slug,
          name,
          agent,
          intent,
          policy.get("dedupe_key") ?? null,
          proposed("dedupe_key"),
          policy.get("priority") ?? "normal",
          proposed("priority"),
          policy.get("model") ?? null,
          proposed("model"),
          policy.get("token_limit") ?? null,
          proposed("token_limit"),
          policy.get("mode") ?? "draft",
          proposed("mode"),
          policy.get("merge_requirement") ?? null,
          proposed("merge_requirement"),
          policy.get("pr_claim") ?? null,
          proposed("pr_claim"),
          jobs,
          targetRepo,
          at,
          at,
        ).lastInsertRowid,
    );
    numberSaved(store, { scope: "playbook", key: String(id) }, null, (policy.get("token_limit") ?? null) as number | null, at);
    writeSnapshot(store, id, 1, at);
    appendEvent(store, "playbook_created", refOf(sessionId), { playbook_id: id, slug, owning_agent: agent, version: 1, by, trigger_id: triggerId }, at);
    const row = readRow(store, id) as PlaybookRow;
    return { playbook: row, trigger: linkedTriggerOf(store, row), changed: true };
  });
}

/**
 * The shared update path: write `sets` (column → value) to `row` as its next
 * version (`enabled` goes back to `draft`), snapshot it, and append one
 * `playbook_updated` naming `fields`. No field ⇒ nothing written,
 * `changed: false`. Column names come only from this module, never input.
 */
function writeVersion(
  store: Store,
  row: PlaybookRow,
  sets: ReadonlyMap<string, ColumnValue>,
  fields: readonly PlaybookChangeField[],
  by: PolicySetter,
  sessionId: number | null,
  at: string,
): PlaybookChange {
  if (fields.length === 0) return { playbook: row, trigger: linkedTriggerOf(store, row), changed: false };
  const version = row.version + 1;
  // A changed playbook is a draft again: the owner reviews it before it runs.
  const status = row.status === "enabled" ? "draft" : row.status;
  const columns = [...sets.keys()];
  store
    .prepare(`UPDATE playbooks SET ${[...columns.map((c) => `${c} = ?`), "status = ?", "version = ?", "updated_at = ?"].join(", ")} WHERE id = ?`)
    .run(...columns.map((c) => sets.get(c) ?? null), status, version, at, row.id);
  if (sets.has("token_limit_per_day")) numberSaved(store, { scope: "playbook", key: String(row.id) }, row.token_limit_per_day, (sets.get("token_limit_per_day") ?? null) as number | null, at);
  writeSnapshot(store, row.id, version, at);
  appendEvent(store, "playbook_updated", refOf(sessionId), { playbook_id: row.id, version, by, fields: [...fields] }, at);
  const after = readRow(store, row.id) as PlaybookRow;
  return { playbook: after, trigger: linkedTriggerOf(store, after), changed: true };
}

/** What `updatePlaybook` may change; every key optional, at least one given. */
export interface PlaybookChanges {
  readonly name?: string | undefined;
  readonly intent?: string | undefined;
  readonly jobs?: readonly string[] | undefined;
  /** `owner/name`, or `none` to clear it. */
  readonly target_repo?: string | undefined;
  readonly trigger?: PlaybookTriggerInput | undefined;
  readonly dedupe_key?: readonly string[] | undefined;
  readonly priority?: string | undefined;
  readonly model?: string | undefined;
  readonly token_limit?: number | undefined;
  readonly mode?: string | undefined;
  readonly merge_requirement?: string | undefined;
  readonly pr_claim?: string | undefined;
}

export interface UpdatePlaybookParams {
  readonly id: number;
  /** The calling agent: only its own playbooks. */
  readonly agent: string;
  readonly changes: PlaybookChanges;
  readonly sessionId?: number | null;
}

/** Whether `trigger` is exactly what `linked` stores (so re-scheduling would change nothing). */
function sameTrigger(linked: TriggerView, trigger: PlaybookTriggerInput): boolean {
  const spec = (linked.spec ?? {}) as { at?: unknown; cron?: unknown; tz?: unknown };
  if (linked.kind !== trigger.kind) return false;
  return trigger.kind === "once" ? trigger.tz === undefined && spec.at === trigger.spec : spec.cron === trigger.spec && spec.tz === trigger.tz;
}

/**
 * An agent's change to its own playbook: each given value that differs is
 * written as the next version (policy values proposed: `*_set_by =
 * 'wright'`; `jobs` and `target_repo` have no setter, like `name` and `intent`), a trigger
 * change re-schedules the SAME linked trigger
 * (`updateTriggerSpec`), all in one transaction. Throws `PlaybookError`:
 * `invalid_input` (empty `changes`; a refused value, naming the field; a
 * policy field the owner set); `not_found`; `not_owner`; `owner_off`.
 */
export function updatePlaybook(store: Store, params: UpdatePlaybookParams, now: Date): PlaybookChange {
  const agent = checkAgent(params.agent);
  const changes = (params.changes ?? {}) as PlaybookChanges;
  if (!PLAYBOOK_CHANGE_FIELDS.some((f) => changes[f] !== undefined)) throw invalid(`changes must give at least one of ${PLAYBOOK_CHANGE_FIELDS.join(", ")}`);
  const name = changes.name === undefined ? undefined : checkName(changes.name);
  const intent = changes.intent === undefined ? undefined : checkIntent(changes.intent);
  const jobs = changes.jobs === undefined ? undefined : checkJobs(changes.jobs);
  const targetRepo = targetRepoGiven(changes.target_repo);
  const trigger = changes.trigger === undefined ? undefined : checkTriggerInput(changes.trigger);
  const policy = checkGivenPolicy(changes);
  const at = now.toISOString();
  const sessionId = params.sessionId ?? null;
  return store.transaction((): PlaybookChange => {
    const row = readRow(store, params.id);
    if (row === undefined) throw new PlaybookError("not_found", `no playbook ${params.id}`);
    if (row.owning_agent !== agent) throw new PlaybookError("not_owner", `playbook ${row.id} belongs to agent ${row.owning_agent}; an agent can change only its own playbooks`);
    refuseIfOwnerTurnedOff(store, row.id);
    for (const field of policy.keys()) {
      // Invariant 1: Wright only proposes; the owner's value is changed only by the owner.
      if (row[POLICY_COLUMNS[field].setBy] === OWNER) throw invalid(`${field}: the owner set this value; only the owner can change it`);
    }
    // D327: a number the owner turned the playbook on with, or was asked about, is theirs. No session lifts its own stop by a higher one.
    if (policy.has("token_limit") && policy.get("token_limit") !== row.token_limit_per_day && numberInForce(store, row.id, sessionId)) throw invalid("token_limit: this playbook's number is in use; only the owner can change it");
    const sets = new Map<string, ColumnValue>();
    const fields: PlaybookChangeField[] = [];
    if (name !== undefined && name !== row.name) {
      sets.set("name", name);
      fields.push("name");
    }
    if (intent !== undefined && intent !== row.intent) {
      sets.set("intent", intent);
      fields.push("intent");
    }
    if (jobs !== undefined && jobs !== row.jobs_json) {
      sets.set("jobs_json", jobs);
      fields.push("jobs");
    }
    if (targetRepo !== undefined && targetRepo !== row.target_repo) {
      sets.set("target_repo", targetRepo);
      fields.push("target_repo");
    }
    if (trigger !== undefined) {
      const linked = linkedTriggerOf(store, row);
      if (linked === null) {
        // Its trigger was removed: a new one is linked (still one per playbook).
        registerLinked(store, row.owning_agent, row.slug, trigger, sessionId, now);
        fields.push("trigger");
      } else if (!sameTrigger(linked, trigger)) {
        let updated: { readonly changed: boolean };
        try {
          updated = updateTriggerSpec(
            store,
            { id: linked.id, agent: row.owning_agent, kind: trigger.kind as (typeof TRIGGER_KINDS)[number], spec: trigger.spec, tz: trigger.tz, sessionId },
            now,
          );
        } catch (err) {
          throw asTriggerRefusal(err);
        }
        if (updated.changed) fields.push("trigger");
      }
    }
    for (const [field, value] of policy) {
      const { value: column, setBy } = POLICY_COLUMNS[field];
      if (row[column] === value && row[setBy] === WRIGHT) continue;
      sets.set(column, value);
      sets.set(setBy, WRIGHT);
      fields.push(field);
    }
    return writeVersion(store, row, sets, fields, WRIGHT, sessionId, at);
  });
}

function numberInForce(store: Store, id: number, sessionId: number | null): boolean {
  const has = (sql: string, ...of: (number | string | null)[]): boolean => store.prepare<(number | string | null)[], number>(sql).pluck().get(...of) !== undefined;
  return (
    has("SELECT 1 FROM events WHERE kind = 'playbook_enabled' AND json_valid(payload_json) AND json_extract(payload_json, '$.playbook_id') = ? LIMIT 1", id) ||
    has("SELECT 1 FROM token_limit_stops WHERE scope = 'playbook' AND key = ? LIMIT 1", String(id)) ||
    has("SELECT 1 FROM sessions WHERE id = ? AND playbook = ?", sessionId, id)
  );
}

/**
 * Wake the work playbook `id`'s daily limit held: each `pending` event for it (a playbook run's `playbook`, or a
 * kernel run launch's `automate_run.playbook`) whose latest `event_parked` reason is `playbook_daily_limit` and whose
 * `not_before` is later than `at` gets `not_before = at`, so it runs on the next tick, where admission asks the budget
 * again and parks it again if it is still over. Called when the owner changes the playbook's `token_limit` and when
 * the playbook is enabled. Seen 2026-11-17: the owner raised the limit and the queued Resume still waited for
 * midnight. Returns how many it woke. The caller's transaction holds it.
 */
export function wakeLimitHeld(store: Store, id: number, at: string): number {
  return wakeHeld(store, id, at, "playbook_daily_limit");
}

/**
 * Wake the kernel run launches playbook `id`'s draft held (28m, reason `playbook_draft`, `../automate/launch.ts`), as
 * `wakeLimitHeld` does for its limit. Called when the playbook is enabled. Returns how many it woke. The caller's
 * transaction holds it.
 */
export function wakeDraftHeld(store: Store, id: number, at: string): number {
  return wakeHeld(store, id, at, "playbook_draft");
}

/** Each `pending` event for playbook `id` whose latest `event_parked` reason is `reason` and whose `not_before` is later than `at` gets `not_before = at`. */
function wakeHeld(store: Store, id: number, at: string, reason: "playbook_daily_limit" | "playbook_draft"): number {
  return store
    .prepare<[string, number, number, string, string]>(
      `UPDATE event_queue SET not_before = ?
        WHERE status = 'pending' AND not_before IS NOT NULL AND json_valid(payload_json)
          AND (json_extract(payload_json, '$.playbook') = ? OR json_extract(payload_json, '$.automate_run.playbook') = ?)
          AND not_before > ?
          AND (SELECT json_extract(e.payload_json, '$.reason') FROM events e
                WHERE e.kind = 'event_parked' AND json_valid(e.payload_json) AND json_extract(e.payload_json, '$.queue_id') = event_queue.id
                ORDER BY e.id DESC LIMIT 1) = ?`,
    )
    .run(at, id, id, at, reason).changes;
}

export interface SetPlaybookPolicyParams {
  readonly id: number;
  readonly field: string;
  /** The field's value (`parseOwnerPolicyValue` turns the owner's text into one); `null` clears a nullable field. */
  readonly value: unknown;
}

/**
 * The owner sets one policy field of any playbook (`*_set_by = 'owner'`) as
 * its next version, in one transaction; a `disabled` playbook stays disabled.
 * The same value the owner already set ⇒ `changed: false` (checked first, so
 * re-setting an owner-set `live` is never refused). Throws `PlaybookError`:
 * `invalid_input` naming the field; `not_found`; `live_needs_enable` for `mode`
 * `live` on a playbook that is not `enabled` at its current version (an enable
 * pins the version and needs its done dry run). The live value is stored as the
 * next version, which returns the playbook to `draft`: it runs live only after
 * that version's own dry run and held enable.
 */
export function setPlaybookPolicy(store: Store, params: SetPlaybookPolicyParams, now: Date): PlaybookChange {
  if (!isOneOf(PLAYBOOK_POLICY_FIELDS, params.field)) throw invalid(`field must be one of ${PLAYBOOK_POLICY_FIELDS.join(", ")} (got ${shown(params.field)})`);
  const field = params.field;
  const value = checkPolicyValue(field, params.value, true);
  const at = now.toISOString();
  return store.transaction((): PlaybookChange => {
    const row = readRow(store, params.id);
    if (row === undefined) throw new PlaybookError("not_found", `no playbook ${params.id}`);
    const { value: column, setBy } = POLICY_COLUMNS[field];
    const unchanged = row[column] === value && row[setBy] === OWNER;
    if (field === "mode" && value === "live" && !unchanged && row.status !== "enabled") {
      throw new PlaybookError("live_needs_enable", `live_needs_enable: mode live needs playbook ${row.id} to be enabled at version ${row.version} (a done dry run, then the held enable); it is ${row.status}`);
    }
    const sets = new Map<string, ColumnValue>([
      [column, value],
      [setBy, OWNER],
    ]);
    const change = writeVersion(store, row, unchanged ? new Map() : sets, unchanged ? [] : [field], OWNER, null, at);
    // The owner's new daily limit takes effect now for work the old one held (`wakeLimitHeld`).
    if (field === "token_limit" && !unchanged) wakeLimitHeld(store, row.id, at);
    return change;
  });
}

/**
 * D327: the owner's press on a suggested number of tokens a day. It changes nothing the playbook does, so unlike `setPlaybookPolicy` it makes
 * no version and leaves an enabled playbook on; the version's snapshot stays as it was. Answers why not, or nothing.
 */
export function setPlaybookTokenNumber(store: Store, id: number, tokens: number, now: Date): string | undefined {
  const value = checkPolicyValue("token_limit", tokens, true) as number;
  const at = now.toISOString();
  return store.transaction(() => {
    const row = readRow(store, id);
    if (row === undefined) return `There is no playbook ${id}.`;
    store.prepare("UPDATE playbooks SET token_limit_per_day = ?, token_limit_set_by = ?, updated_at = ? WHERE id = ?").run(value, OWNER, at, id);
    numberSaved(store, { scope: "playbook", key: String(id) }, row.token_limit_per_day, value, at);
    appendEvent(store, "playbook_updated", refOf(null), { playbook_id: id, version: row.version, by: OWNER, fields: ["token_limit"], token_limit: value }, at);
    wakeLimitHeld(store, id, at);
    return undefined;
  });
}

export interface EnablePlaybookParams {
  readonly id: number;
  /** The version the owner approved: the row must still be at it. */
  readonly version: number;
  /** The session whose retry consumed the approval, for the audit row. */
  readonly sessionId: number | null;
  /** The owner's approval the enable runs on. */
  readonly approvalId: number;
  /**
   * `live` when the owner chose Live on the enable card (D50): the same write also sets `mode = 'live'`,
   * `mode_set_by = 'owner'`. Absent: the mode is left as it is (Draft on the card, or the handler's defence path).
   */
  readonly mode?: "live";
}

/**
 * Enable playbook `id` at exactly `version` (phase 3 item 07): in one
 * transaction, `status = 'enabled'` only while the row is a `draft` or
 * `disabled` (turned off, the owner's off included: item 23g) at that version,
 * and one `playbook_enabled` event `{playbook_id, version, approval_id, by:
 * "owner"}` (the owner approved it; the agent's retry only carried it out).
 * With `mode: "live"` (the owner's Live on the enable card, D50) the same
 * transaction sets `mode = 'live'` and `mode_set_by = 'owner'` at that version
 * and the event adds `mode: "live"`; the version's snapshot is left as it was.
 * Makes no version. Throws `PlaybookError`: `not_found`; `invalid_input` naming
 * why otherwise (`version changed` when the row moved on, or a status other
 * than `draft` or `disabled`). Callers check ownership, and that no off came
 * after the approval was requested (`enableApproved`), before.
 */
export function enablePlaybook(store: Store, params: EnablePlaybookParams, now: Date): PlaybookChange {
  const at = now.toISOString();
  return store.transaction((): PlaybookChange => {
    const row = readRow(store, params.id);
    if (row === undefined) throw new PlaybookError("not_found", `no playbook ${params.id}`);
    if (row.version !== params.version) {
      throw invalid(`version changed: playbook ${row.id} is at version ${row.version}, not the approved version ${params.version}`);
    }
    // A draft, or a playbook that was turned off (item 23g: the owner's own once-approval turns it back on).
    if (row.status !== "draft" && row.status !== "disabled") throw invalid(`playbook ${row.id} is ${row.status}: only a draft or a turned-off playbook is enabled`);
    // hk-1: an archived playbook never runs, so it is never enabled (the owner restores it first).
    if (row.archived_at !== null) throw archivedError(row.id);
    store
      .prepare("UPDATE playbooks SET status = 'enabled', updated_at = ? WHERE id = ? AND version = ? AND status IN ('draft', 'disabled') AND archived_at IS NULL")
      .run(at, row.id, params.version);
    const live = params.mode === "live";
    // D50: the owner's Live, in the enable's own write and transaction, at the same version (no new version).
    if (live) store.prepare("UPDATE playbooks SET mode = ?, mode_set_by = ? WHERE id = ? AND version = ? AND status = 'enabled'").run("live", OWNER, row.id, params.version);
    // A changed limit takes effect at an enable too (an owner `set` makes a draft that an enable puts back).
    const woken = wakeLimitHeld(store, row.id, at);
    // 28m: the launches the draft held run now.
    const wokenDraft = wakeDraftHeld(store, row.id, at);
    appendEvent(
      store,
      "playbook_enabled",
      refOf(params.sessionId),
      {
        playbook_id: row.id,
        version: params.version,
        approval_id: params.approvalId,
        by: OWNER,
        ...(live ? { mode: "live" } : {}),
        ...(woken > 0 ? { woke_limit_held: woken } : {}),
        ...(wokenDraft > 0 ? { woke_draft_held: wokenDraft } : {}),
      },
      at,
    );
    const after = readRow(store, row.id) as PlaybookRow;
    return { playbook: after, trigger: linkedTriggerOf(store, after), changed: true };
  });
}

export interface DisablePlaybookParams {
  readonly id: number;
  readonly by: PolicySetter;
  /** `by: "wright"`: the calling agent (only its own playbooks). */
  readonly agent?: string;
  readonly sessionId?: number | null;
}

/**
 * Turn a playbook off (`status = 'disabled'`) and append `playbook_disabled`
 * with `by`, in one transaction; no version. Already off ⇒ `changed: false`,
 * except that the owner's off of a playbook an agent turned off records the
 * owner as the one who turned it off (so it becomes final for agents).
 * Throws `PlaybookError`: `not_found`; for an agent, `not_owner` and
 * `owner_off`.
 */
export function disablePlaybook(store: Store, params: DisablePlaybookParams, now: Date): PlaybookChange {
  if (!isOneOf(["wright", "owner"] as const, params.by)) throw invalid("by must be wright or owner");
  const agent = params.by === WRIGHT ? checkAgent(params.agent) : null;
  const at = now.toISOString();
  return store.transaction((): PlaybookChange => {
    const row = readRow(store, params.id);
    if (row === undefined) throw new PlaybookError("not_found", `no playbook ${params.id}`);
    if (agent !== null) {
      if (row.owning_agent !== agent) throw new PlaybookError("not_owner", `playbook ${row.id} belongs to agent ${row.owning_agent}; an agent can disable only its own playbooks`);
      refuseIfOwnerTurnedOff(store, row.id);
    }
    if (row.status === "disabled" && (params.by === WRIGHT || lastDisabledBy(store, row.id) === OWNER)) {
      return { playbook: row, trigger: linkedTriggerOf(store, row), changed: false };
    }
    store.prepare("UPDATE playbooks SET status = 'disabled', updated_at = ? WHERE id = ?").run(at, row.id);
    appendEvent(store, "playbook_disabled", refOf(params.sessionId), { playbook_id: row.id, by: params.by }, at);
    const after = readRow(store, row.id) as PlaybookRow;
    return { playbook: after, trigger: linkedTriggerOf(store, after), changed: true };
  });
}

export interface ArchivePlaybookParams {
  readonly id: number;
}

/**
 * Archive playbook `id` (hk-1), the owner's only: in one transaction, turn it
 * off as the owner's off when it is not already (the same write and
 * `playbook_disabled {by: "owner"}` event `disablePlaybook` makes, so it is
 * final for agents), set `archived_at`, and append `playbook_archived
 * {playbook_id, old_status, by: "owner"}`. Makes no version and removes
 * nothing. Already archived: `changed: false`. Throws `PlaybookError`:
 * `not_found`; `live_run` when a run of it is `running`, naming them.
 */
export function archivePlaybook(store: Store, params: ArchivePlaybookParams, now: Date): PlaybookChange {
  const at = now.toISOString();
  return store.transaction((): PlaybookChange => {
    const row = readRow(store, params.id);
    if (row === undefined) throw new PlaybookError("not_found", `no playbook ${params.id}`);
    if (row.archived_at !== null) return { playbook: row, trigger: linkedTriggerOf(store, row), changed: false };
    const live = store.prepare<[number], number>("SELECT id FROM playbook_runs WHERE playbook = ? AND status = 'running' ORDER BY id").pluck().all(row.id);
    if (live.length > 0) {
      const runs = live.slice(0, 5).map((r) => `run ${r}`).join(", ") + (live.length > 5 ? ` and ${live.length - 5} more` : "");
      throw new PlaybookError("live_run", `playbook ${row.id} has a live run (${runs}): stop it or let it end first`);
    }
    // Off as the owner's off, unless it already is (`disablePlaybook`'s rule: an agent's off is overwritten by the owner's).
    if (!(row.status === "disabled" && lastDisabledBy(store, row.id) === OWNER)) {
      store.prepare("UPDATE playbooks SET status = 'disabled', updated_at = ? WHERE id = ?").run(at, row.id);
      appendEvent(store, "playbook_disabled", refOf(null), { playbook_id: row.id, by: OWNER }, at);
    }
    store.prepare("UPDATE playbooks SET archived_at = ?, updated_at = ? WHERE id = ? AND archived_at IS NULL").run(at, at, row.id);
    appendEvent(store, "playbook_archived", refOf(null), { playbook_id: row.id, old_status: row.status, by: OWNER }, at);
    const after = readRow(store, row.id) as PlaybookRow;
    return { playbook: after, trigger: linkedTriggerOf(store, after), changed: true };
  });
}

/**
 * Restore archived playbook `id` (hk-1), the owner's only: clear `archived_at`
 * and append `playbook_restored {playbook_id, archived_at, by: "owner"}`, in
 * one transaction. It stays `disabled` (the owner's off): only the owner's
 * enable approval turns it on. Not archived: `changed: false`. Throws
 * `PlaybookError("not_found")`.
 */
export function restorePlaybook(store: Store, params: ArchivePlaybookParams, now: Date): PlaybookChange {
  const at = now.toISOString();
  return store.transaction((): PlaybookChange => {
    const row = readRow(store, params.id);
    if (row === undefined) throw new PlaybookError("not_found", `no playbook ${params.id}`);
    if (row.archived_at === null) return { playbook: row, trigger: linkedTriggerOf(store, row), changed: false };
    store.prepare("UPDATE playbooks SET archived_at = NULL, updated_at = ? WHERE id = ?").run(at, row.id);
    appendEvent(store, "playbook_restored", refOf(null), { playbook_id: row.id, archived_at: row.archived_at, by: OWNER }, at);
    const after = readRow(store, row.id) as PlaybookRow;
    return { playbook: after, trigger: linkedTriggerOf(store, after), changed: true };
  });
}
