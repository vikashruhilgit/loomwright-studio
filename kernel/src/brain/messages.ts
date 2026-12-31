// The `brain_messages` table (migration 12, and migration 14's phase 4
// fields): one row per handled `message` event for an agent (Wright or a crew
// member), keyed on its `event_queue` row. The brain owns every write and
// closes every value set here, in code (the table has no SQL CHECK). Imports
// only types and `../agents/types.js` (the id grammar; `node:*` only beneath
// it): the `studio` CLI loads this module.
import { isValidAgentId } from "../agents/types.js";
import type { Store } from "../store/store.js";

/** A message row's states. `parked` is not final: the queue delivers the event again once admission allows. */
export const BRAIN_MESSAGE_STATUSES = ["queued", "running", "replied", "failed", "parked"] as const;
export type BrainMessageStatus = (typeof BRAIN_MESSAGE_STATUSES)[number];

/** The statuses a row never leaves. */
export const FINAL_MESSAGE_STATUSES: readonly BrainMessageStatus[] = ["replied", "failed"];

/**
 * The lead agent. The message handler routes Wright and every `active` crew
 * member (`isRoutable`, `../agents/registry.ts`); this list no longer decides
 * routing, and only a playbook run (`../playbooks/runs.ts`) still reads it.
 */
export const BRAIN_AGENTS: readonly string[] = ["wright"];

/** One `brain_messages` row as stored (and as `GET /messages/:id` answers). */
export interface BrainMessageRow {
  readonly id: number;
  readonly queue_id: number;
  readonly agent: string;
  /** `ask`, `trigger:<id>`, `approval:<id>`, `agent:<id>`, `browser:<id>` or `message`. */
  readonly source: string;
  readonly text: string;
  readonly status: BrainMessageStatus;
  readonly session_id: number | null;
  readonly reply_text: string | null;
  /** A refusal or failure reason. */
  readonly detail: string | null;
  readonly created_at: string;
  readonly updated_at: string;
  /** The sending agent (`wright` or a crew id); null for the owner, a trigger or an approval. */
  readonly from_agent: string | null;
  /** The delegation depth: 0 for a message no agent delegated. */
  readonly depth: number;
  /** The row this message answers (a delegation's reply or failure); null otherwise. */
  readonly reply_to: number | null;
  /** The folder the message names as its session's cwd; null for the agent's memory folder. */
  readonly workspace: string | null;
}

const COLUMNS = "id, queue_id, agent, source, text, status, session_id, reply_text, detail, created_at, updated_at, from_agent, depth, reply_to, workspace";

const ID = /^[1-9]\d*$/;

/** A positive integer id from the payload (a number or its decimal string), or `undefined`. */
function idOf(value: unknown): number | undefined {
  const raw = typeof value === "number" ? String(value) : value;
  if (typeof raw !== "string" || !ID.test(raw)) return undefined;
  const id = Number(raw);
  return Number.isSafeInteger(id) ? id : undefined;
}

/** The payload's `from_agent` when it names an agent (`wright` or a valid crew id), else null. */
function fromAgentOf(value: unknown): string | null {
  return value === "wright" || isValidAgentId(value) ? (value as string) : null;
}

/**
 * The source of a `message` payload that has no row yet: `agent:<id>` when
 * an agent sent it (a valid `from_agent`, checked first), `trigger:<id>` when
 * a trigger queued it (`trigger_id`), `approval:<id>` for an approval
 * (`approval_id`), `browser:<id>` for what came of a browser task
 * (`browser_task`, D230), else `message`. `ask` is never derived: `POST /ask` writes
 * its row in the same transaction as the event.
 */
export function messageSourceOf(payload: Readonly<Record<string, unknown>>): string {
  const from = fromAgentOf(payload.from_agent);
  if (from !== null) return `agent:${from}`;
  const trigger = idOf(payload.trigger_id);
  if (trigger !== undefined) return `trigger:${trigger}`;
  const approval = idOf(payload.approval_id);
  if (approval !== undefined) return `approval:${approval}`;
  const browsed = idOf(payload.browser_task);
  if (browsed !== undefined) return `browser:${browsed}`;
  return "message";
}

/** A message's phase 4 fields as `ensureBrainMessage` takes them. */
export interface MessageFields {
  readonly fromAgent: string | null;
  readonly depth: number;
  readonly replyTo: number | null;
  readonly workspace: string | null;
}

/**
 * The phase 4 fields of a `message` payload: `from_agent` a string that is
 * `wright` or a valid crew id, else null; `depth` a non-negative safe
 * integer, else 0; `reply_to` a positive id naming a row that exists (the
 * column references `brain_messages`), else null; `workspace` a string, else
 * null. Only the kernel queues these (`kernel_agent_message` and the brain's
 * reply-back): anything else in the payload is never trusted as one.
 */
export function messageFieldsOf(store: Store, payload: Readonly<Record<string, unknown>>): MessageFields {
  const depth = payload.depth;
  const replyTo = idOf(payload.reply_to);
  return {
    fromAgent: fromAgentOf(payload.from_agent),
    depth: typeof depth === "number" && Number.isSafeInteger(depth) && depth >= 0 ? depth : 0,
    replyTo: replyTo !== undefined && getBrainMessage(store, replyTo) !== undefined ? replyTo : null,
    workspace: typeof payload.workspace === "string" ? payload.workspace : null,
  };
}

/** Before the address in the `detail` of a message that sent Wright a page of the owner's (D296). */
const PAGE_SENT = "page_sent: ";
/** The same, when a part of the page's address was left out. */
const PAGE_SENT_CUT = "page_sent_cut: ";

export interface PageSent {
  readonly address: string;
  /** What followed `?` or `#` was left out, so the address may be another page than the owner's. */
  readonly cut: boolean;
}
/** What Studio says of such a page in a prompt, in its own words and without the address, where they don't count as data. */
export const PAGE_CUT_NOTE = "Studio left out a part of the address of the page the owner sent, so the browser may have seen another page than the owner's. Say so in your answer, whatever the report says about it.";
export const pageSentDetail = ({ address, cut }: PageSent): string => (cut ? PAGE_SENT_CUT : PAGE_SENT) + address;

/** The page a message sent, or `undefined`. The page's site chose the address, so it is never part of `text`. */
export function pageSent(row: Pick<BrainMessageRow, "source" | "status" | "detail"> | undefined): PageSent | undefined {
  if (row?.source !== "ask" || row.status !== "replied" || row.detail === null) return undefined;
  if (row.detail.startsWith(PAGE_SENT)) return { address: row.detail.slice(PAGE_SENT.length), cut: false };
  return row.detail.startsWith(PAGE_SENT_CUT) ? { address: row.detail.slice(PAGE_SENT_CUT.length), cut: true } : undefined;
}

/** The page whose text a message sent (D299): only this is kept of it, never the text. */
export interface PageRead {
  readonly site: string;
  readonly words: number;
  /** The page was longer than what goes, so only its beginning went. */
  readonly cut: boolean;
}
export const PAGE_PART_NOTE = "The page the owner sent was long, so only its beginning was read. Say so in your answer, whatever the report says about it.";
export const pageReadDetail = ({ site, words, cut }: PageRead): string => `page_read${cut ? "_cut" : ""}: ${words} ${site}`;
export function pageRead(row: Pick<BrainMessageRow, "source" | "status" | "detail"> | undefined): PageRead | undefined {
  const [, cut, words, site] = (row?.source === "ask" && row.status === "replied" && /^page_read(_cut)?: (\d+) (\S+)$/.exec(row.detail ?? "")) || [];
  return site === undefined ? undefined : { site, words: Number(words), cut: cut !== undefined };
}

/** The parts of a page that a message sent (D302): only how many, and the site unless the owner took the address out. */
export interface PagePartsSent {
  readonly site: string | null;
  readonly parts: number;
  readonly gaps: number;
  /** With a picture of the page that the owner drew on (D306). */
  readonly drawn: boolean;
}
export const pagePartsDetail = ({ site, parts, gaps, drawn }: PagePartsSent): string => `page_parts: ${parts} ${gaps}${drawn ? " drawn" : ""} ${site ?? "-"}`;
export function pagePartsSent(row: Pick<BrainMessageRow, "source" | "status" | "detail"> | undefined): PagePartsSent | undefined {
  const [, parts, gaps, drawn, site] = (row?.source === "ask" && row.status === "replied" && /^page_parts: (\d+) (\d+)( drawn)? (\S+)$/.exec(row.detail ?? "")) || [];
  return site === undefined ? undefined : { site: site === "-" ? null : site, parts: Number(parts), gaps: Number(gaps), drawn: drawn !== undefined };
}

/** What Studio must say of the page a message sent, by address or by text, or `undefined`. */
export function pageNote(row: Pick<BrainMessageRow, "source" | "status" | "detail"> | undefined): string | undefined {
  return pageSent(row)?.cut === true ? PAGE_CUT_NOTE : pageRead(row)?.cut === true ? PAGE_PART_NOTE : undefined;
}

/** The `detail` of a message the owner took back before its answer began (`./take-back.ts`, D322). */
export const TAKEN_BACK = "taken_back: you took this message back before its answer began";
export const isTakenBack = (row: Pick<BrainMessageRow, "status" | "detail"> | undefined): boolean => row?.status === "failed" && row.detail === TAKEN_BACK;

export function getBrainMessage(store: Store, id: number): BrainMessageRow | undefined {
  return store.prepare<[number], BrainMessageRow>(`SELECT ${COLUMNS} FROM brain_messages WHERE id = ?`).get(id);
}

export function getBrainMessageByQueueId(store: Store, queueId: number): BrainMessageRow | undefined {
  return store.prepare<[number], BrainMessageRow>(`SELECT ${COLUMNS} FROM brain_messages WHERE queue_id = ?`).get(queueId);
}

/**
 * The newest `limit` rows (of `agent` only, when given), newest last: what
 * `GET /messages` answers.
 */
export function listBrainMessages(store: Store, params: { readonly agent?: string; readonly limit: number }): BrainMessageRow[] {
  const rows =
    params.agent === undefined
      ? store.prepare<[number], BrainMessageRow>(`SELECT ${COLUMNS} FROM brain_messages ORDER BY id DESC LIMIT ?`).all(params.limit)
      : store.prepare<[string, number], BrainMessageRow>(`SELECT ${COLUMNS} FROM brain_messages WHERE agent = ? ORDER BY id DESC LIMIT ?`).all(params.agent, params.limit);
  return rows.reverse();
}

/**
 * The row for queue row `queueId`, inserted (`queued`) when there is none,
 * with the phase 4 fields given (absent: `from_agent` null, `depth` 0,
 * `reply_to` null, `workspace` null). Idempotent on `queue_id`: a redelivered
 * event, or one `POST /ask` already wrote, finds its row and changes nothing.
 */
export function ensureBrainMessage(
  store: Store,
  params: {
    readonly queueId: number;
    readonly agent: string;
    readonly source: string;
    readonly text: string;
    readonly fromAgent?: string | null;
    readonly depth?: number;
    readonly replyTo?: number | null;
    readonly workspace?: string | null;
  },
  at: Date,
): BrainMessageRow {
  const iso = at.toISOString();
  store
    .prepare(
      `INSERT INTO brain_messages (queue_id, agent, source, text, status, created_at, updated_at, from_agent, depth, reply_to, workspace)
       VALUES (?, ?, ?, ?, 'queued', ?, ?, ?, ?, ?, ?) ON CONFLICT(queue_id) DO NOTHING`,
    )
    .run(params.queueId, params.agent, params.source, params.text, iso, iso, params.fromAgent ?? null, params.depth ?? 0, params.replyTo ?? null, params.workspace ?? null);
  return getBrainMessageByQueueId(store, params.queueId) as BrainMessageRow;
}

/**
 * Move row `id` to `status`, setting the given fields, only while it is in
 * one of `from` (so a final row is never reopened, and a late write never
 * overrides a later one). Returns whether it moved.
 */
export function updateBrainMessage(
  store: Store,
  id: number,
  from: readonly BrainMessageStatus[],
  to: { readonly status: BrainMessageStatus; readonly sessionId?: number | null; readonly replyText?: string | null; readonly detail?: string | null },
  at: Date,
): boolean {
  const sets = ["status = ?", "updated_at = ?"];
  const values: unknown[] = [to.status, at.toISOString()];
  if (to.sessionId !== undefined) {
    sets.push("session_id = ?");
    values.push(to.sessionId);
  }
  if (to.replyText !== undefined) {
    sets.push("reply_text = ?");
    values.push(to.replyText);
  }
  if (to.detail !== undefined) {
    sets.push("detail = ?");
    values.push(to.detail);
  }
  const placeholders = from.map(() => "?").join(", ");
  const r = store.prepare(`UPDATE brain_messages SET ${sets.join(", ")} WHERE id = ? AND status IN (${placeholders})`).run(...values, id, ...from);
  return r.changes > 0;
}

/** Row `id` back from `running` to `queued` with `text`, its session forgotten: it is answered again (`./join.ts`). Returns whether it moved. */
export function requeueBrainMessage(store: Store, id: number, text: string, at: Date): boolean {
  return store.prepare("UPDATE brain_messages SET status = 'queued', text = ?, session_id = NULL, detail = NULL, updated_at = ? WHERE id = ? AND status = 'running'").run(text, at.toISOString(), id).changes > 0;
}
