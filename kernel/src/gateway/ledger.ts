// D77 build 2: the gateway's rows (migration 38): channels, the delivery ledger, drafts and inbound ids. Synchronous
// store access only; the async work (sends, edits, receives) is in `./gateway.ts`.
import { randomBytes } from "node:crypto";
import { NO_REF, appendEvent } from "../loop/internal.js";
import type { Store } from "../store/store.js";
import { EMPTY_DRAFT } from "./render.js";
import type { Draft, GatewayAction } from "./render.js";

export const CHANNEL_STATUSES = ["connected", "unreachable", "disconnected"] as const;
export type ChannelStatus = (typeof CHANNEL_STATUSES)[number];

export const MESSAGE_STATES = ["queued", "sent", "answered_here", "answered_elsewhere", "withdrawn", "failed"] as const;
export type MessageState = (typeof MESSAGE_STATES)[number];
/** The states a message is live in: its buttons can still be pressed. */
export const OPEN_STATES: readonly MessageState[] = ["queued", "sent"];

export interface ChannelRow {
  readonly channel: string;
  readonly kind: string;
  readonly owner_user: string | null;
  readonly owner_chat: string | null;
  readonly text_mode: "full" | "brief";
  readonly status: ChannelStatus;
  readonly paired_at: string | null;
  readonly updated_at: string;
}

export interface MessageRow {
  readonly id: number;
  readonly decision_ref: string;
  readonly channel: string;
  readonly role: string;
  readonly nonce: string;
  readonly remote_ref: string | null;
  readonly state: MessageState;
  readonly view: string;
  readonly actions_json: string;
  readonly created_at: string;
  readonly updated_at: string;
}

/** A fresh nonce: 16 random bytes, base64url (22 characters). The only thing a button carries (§5). */
export function newNonce(): string {
  return randomBytes(16).toString("base64url");
}

/** The shape of a nonce, as a press's data must carry it. */
export const NONCE = /^[A-Za-z0-9_-]{22}$/;

const CHANNEL_COLUMNS = "channel, kind, owner_user, owner_chat, text_mode, status, paired_at, updated_at";
const MESSAGE_COLUMNS = "id, decision_ref, channel, role, nonce, remote_ref, state, view, actions_json, created_at, updated_at";

export function listChannels(store: Store): ChannelRow[] {
  return store.prepare<[], ChannelRow>(`SELECT ${CHANNEL_COLUMNS} FROM gateway_channels ORDER BY channel`).all();
}

export function getChannel(store: Store, channel: string): ChannelRow | undefined {
  return store.prepare<[string], ChannelRow>(`SELECT ${CHANNEL_COLUMNS} FROM gateway_channels WHERE channel = ?`).get(channel);
}

/**
 * Pin the owner's account and private chat on `channel` (the owner's act, in the app: pairing is build 3's), creating
 * the row as `connected`. Replaces any earlier pin (re-pairing). Records `gateway_channel_paired`, with no ids.
 */
export function pinChannel(store: Store, input: { readonly channel: string; readonly kind: string; readonly userId: string; readonly chatId: string; readonly textMode?: "full" | "brief" }, now: Date): ChannelRow {
  const at = now.toISOString();
  store.transaction(() => {
    store
      .prepare(
        `INSERT INTO gateway_channels (channel, kind, owner_user, owner_chat, text_mode, status, paired_at, updated_at) VALUES (?, ?, ?, ?, ?, 'connected', ?, ?)
         ON CONFLICT (channel) DO UPDATE SET kind = excluded.kind, owner_user = excluded.owner_user, owner_chat = excluded.owner_chat, text_mode = excluded.text_mode, status = 'connected', paired_at = excluded.paired_at, updated_at = excluded.updated_at`,
      )
      .run(input.channel, input.kind, input.userId, input.chatId, input.textMode ?? "full", at, at);
    appendEvent(store, "gateway_channel_paired", NO_REF, { channel: input.channel, kind: input.kind, text_mode: input.textMode ?? "full" }, at);
  });
  return getChannel(store, input.channel) as ChannelRow;
}

/**
 * Unpair `channel` (the owner's act on Integrations, build 3): forget the pinned account and chat, so everything from
 * them is refused from now on, and mark the row `disconnected` when the token went too. The channel's open messages are
 * dropped from the ledger with their nonces and drafts: a press on one now names nothing, and a later pairing gets every
 * still-pending decision afresh. Records `gateway_channel_unpaired`, with no ids.
 */
export function unpinChannel(store: Store, channel: string, disconnected: boolean, now: Date): void {
  const at = now.toISOString();
  store.transaction(() => {
    const row = getChannel(store, channel);
    if (row === undefined) return;
    store.prepare("UPDATE gateway_channels SET owner_user = NULL, owner_chat = NULL, paired_at = NULL, status = ?, updated_at = ? WHERE channel = ?").run(disconnected ? "disconnected" : "connected", at, channel);
    store.prepare("DELETE FROM gateway_nonces WHERE message_id IN (SELECT id FROM gateway_messages WHERE channel = ? AND state IN ('queued', 'sent'))").run(channel);
    store.prepare("DELETE FROM gateway_messages WHERE channel = ? AND state IN ('queued', 'sent')").run(channel);
    store.prepare("DELETE FROM gateway_drafts WHERE channel = ?").run(channel);
    appendEvent(store, "gateway_channel_unpaired", NO_REF, { channel, was_paired: row.owner_user !== null, disconnected }, at);
  });
}

/** C8: the channel's text mode, `full` (the card as the app shows it) or `brief` (header, project and a link; no buttons). Records `gateway_text_mode_set`. */
export function setTextMode(store: Store, channel: string, mode: "full" | "brief", now: Date): void {
  store.transaction(() => {
    store.prepare("UPDATE gateway_channels SET text_mode = ?, updated_at = ? WHERE channel = ?").run(mode, now.toISOString(), channel);
    appendEvent(store, "gateway_text_mode_set", NO_REF, { channel, text_mode: mode }, now.toISOString());
  });
}

export function setChannelStatus(store: Store, channel: string, status: ChannelStatus, now: Date): void {
  store.prepare("UPDATE gateway_channels SET status = ?, updated_at = ? WHERE channel = ?").run(status, now.toISOString(), channel);
}

/** The channel's ledger rows for `ref`, every role. */
export function messagesOf(store: Store, ref: string, channel?: string): MessageRow[] {
  return channel === undefined
    ? store.prepare<[string], MessageRow>(`SELECT ${MESSAGE_COLUMNS} FROM gateway_messages WHERE decision_ref = ? ORDER BY id`).all(ref)
    : store.prepare<[string, string], MessageRow>(`SELECT ${MESSAGE_COLUMNS} FROM gateway_messages WHERE decision_ref = ? AND channel = ? ORDER BY id`).all(ref, channel);
}

/** The message `nonce` was issued for (its current nonce or an earlier one), or `undefined`. */
export function messageByNonce(store: Store, nonce: string): MessageRow | undefined {
  const id = store.prepare<[string], number>("SELECT message_id FROM gateway_nonces WHERE nonce = ?").pluck().get(nonce);
  return id === undefined ? undefined : getMessage(store, id);
}

/** Give message `id` a fresh nonce (its earlier ones keep naming it); returns the new one. */
export function rotateNonce(store: Store, id: number): string {
  const nonce = newNonce();
  store.prepare("UPDATE gateway_messages SET nonce = ? WHERE id = ?").run(nonce, id);
  store.prepare("INSERT INTO gateway_nonces (nonce, message_id) VALUES (?, ?)").run(nonce, id);
  return nonce;
}

export function messageByRemote(store: Store, channel: string, remoteRef: string): MessageRow | undefined {
  return store.prepare<[string, string], MessageRow>(`SELECT ${MESSAGE_COLUMNS} FROM gateway_messages WHERE channel = ? AND remote_ref = ? ORDER BY id DESC LIMIT 1`).get(channel, remoteRef);
}

export function getMessage(store: Store, id: number): MessageRow | undefined {
  return store.prepare<[number], MessageRow>(`SELECT ${MESSAGE_COLUMNS} FROM gateway_messages WHERE id = ?`).get(id);
}

/** Whether `ref` has any row on `channel` (it was sent there, or is queued to be). */
export function hasMessages(store: Store, ref: string, channel: string): boolean {
  return store.prepare<[string, string], number>("SELECT COUNT(*) FROM gateway_messages WHERE decision_ref = ? AND channel = ?").pluck().get(ref, channel) !== 0;
}

/** Queue message `role` of `ref` on `channel` (once: the (ref, channel, role) key is unique), with a fresh nonce. */
export function queueMessage(store: Store, ref: string, channel: string, role: string, view: string, now: Date): MessageRow {
  const at = now.toISOString();
  store
    .prepare("INSERT INTO gateway_messages (decision_ref, channel, role, nonce, state, view, actions_json, created_at, updated_at) VALUES (?, ?, ?, ?, 'queued', ?, '[]', ?, ?) ON CONFLICT (decision_ref, channel, role) DO NOTHING")
    .run(ref, channel, role, newNonce(), view, at, at);
  const row = store.prepare<[string, string, string], MessageRow>(`SELECT ${MESSAGE_COLUMNS} FROM gateway_messages WHERE decision_ref = ? AND channel = ? AND role = ?`).get(ref, channel, role) as MessageRow;
  store.prepare("INSERT INTO gateway_nonces (nonce, message_id) VALUES (?, ?) ON CONFLICT (nonce) DO NOTHING").run(row.nonce, row.id);
  return row;
}

/** The queued messages of `channel`, oldest first. */
export function queuedMessages(store: Store, channel: string): MessageRow[] {
  return store.prepare<[string], MessageRow>(`SELECT ${MESSAGE_COLUMNS} FROM gateway_messages WHERE channel = ? AND state = 'queued' ORDER BY id`).all(channel);
}

/** Every message still open (queued or sent), oldest first. */
export function openMessages(store: Store): MessageRow[] {
  return store.prepare<[], MessageRow>(`SELECT ${MESSAGE_COLUMNS} FROM gateway_messages WHERE state IN ('queued', 'sent') ORDER BY id`).all();
}

/** Closed messages whose closing edit has not been done yet (`view` `closing`), oldest first. */
export function closingMessages(store: Store): MessageRow[] {
  return store.prepare<[], MessageRow>(`SELECT ${MESSAGE_COLUMNS} FROM gateway_messages WHERE view = 'closing' ORDER BY id`).all();
}

export function updateMessage(store: Store, id: number, patch: { readonly state?: MessageState; readonly view?: string; readonly actions?: readonly GatewayAction[]; readonly remoteRef?: string }, now: Date): void {
  const row = getMessage(store, id);
  if (row === undefined) return;
  store
    .prepare("UPDATE gateway_messages SET state = ?, view = ?, actions_json = ?, remote_ref = ?, updated_at = ? WHERE id = ?")
    .run(patch.state ?? row.state, patch.view ?? row.view, patch.actions === undefined ? row.actions_json : JSON.stringify(patch.actions), patch.remoteRef ?? row.remote_ref, now.toISOString(), id);
}

/** The actions a message's buttons stood for when it was last rendered. */
export function actionsOf(row: MessageRow): GatewayAction[] {
  try {
    const a = JSON.parse(row.actions_json) as unknown;
    return Array.isArray(a) ? (a as GatewayAction[]) : [];
  } catch {
    return [];
  }
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const strings = (v: unknown): Record<string, string> => (isRecord(v) ? Object.fromEntries(Object.entries(v).filter((e): e is [string, string] => typeof e[1] === "string")) : {});

/** The owner's draft for `ref` on `channel` (empty when none, or unreadable). */
export function readDraft(store: Store, ref: string, channel: string): Draft {
  const json = store.prepare<[string, string], string>("SELECT draft_json FROM gateway_drafts WHERE decision_ref = ? AND channel = ?").pluck().get(ref, channel);
  if (json === undefined) return EMPTY_DRAFT;
  try {
    const d = JSON.parse(json) as Record<string, unknown>;
    const picks = isRecord(d.picks) ? Object.fromEntries(Object.entries(d.picks).filter((e): e is [string, string[]] => Array.isArray(e[1]) && e[1].every((x) => typeof x === "string"))) : {};
    return {
      v: typeof d.v === "number" ? d.v : 0,
      ...(typeof d.choice === "number" ? { choice: d.choice } : {}),
      picks,
      other: strings(d.other),
      notes: strings(d.notes),
      ...(d.declined === true ? { declined: true as const } : {}),
    };
  } catch {
    return EMPTY_DRAFT;
  }
}

/** Store `draft` (its version bumped) for `ref` on `channel`; returns what was stored. */
export function writeDraft(store: Store, ref: string, channel: string, draft: Omit<Draft, "v"> & { readonly v?: number }, now: Date): Draft {
  const prior = readDraft(store, ref, channel);
  const next: Draft = { ...draft, v: prior.v + 1 } as Draft;
  store
    .prepare("INSERT INTO gateway_drafts (decision_ref, channel, draft_json, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT (decision_ref, channel) DO UPDATE SET draft_json = excluded.draft_json, updated_at = excluded.updated_at")
    .run(ref, channel, JSON.stringify(next), now.toISOString());
  return next;
}

/** Claim inbound update `updateId` on `channel`: true the first time, false for a redelivery. */
export function claimInbound(store: Store, channel: string, updateId: string, now: Date): boolean {
  return store.prepare("INSERT INTO gateway_inbound (channel, update_id, outcome, at) VALUES (?, ?, 'claimed', ?) ON CONFLICT (channel, update_id) DO NOTHING").run(channel, updateId, now.toISOString()).changes === 1;
}

export function settleInbound(store: Store, channel: string, updateId: string, outcome: string): void {
  store.prepare("UPDATE gateway_inbound SET outcome = ? WHERE channel = ? AND update_id = ?").run(outcome, channel, updateId);
}

/** Drop inbound ids older than `before` (Telegram keeps an unconfirmed update for 24 hours; a week is ample). */
export function pruneInbound(store: Store, before: Date): void {
  store.prepare("DELETE FROM gateway_inbound WHERE at < ?").run(before.toISOString());
}
