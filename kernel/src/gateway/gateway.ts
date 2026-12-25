// D77 build 2: the messaging gateway's engine. Deterministic, with no LLM anywhere (invariant 2): a pass reads the
// kernel's records, sends what is due, edits what was decided, and applies what came in through the same functions
// the owner's API routes call. Nothing here owns a session.
//
// One pass, started off the loop's tick by the due work (never awaited by it, one at a time per store):
//
// 1. Inbound, per registered adapter: each update is claimed by its id (`gateway_inbound`), so a redelivered update
//    does nothing twice; then checked against the pinned owner account and private chat (anything else is dropped,
//    counted as `gateway_inbound_refused` with no text kept, and answered with nothing); then applied in one
//    transaction with its claim; then confirmed to the channel only after that commit (§5). Inbound is never gated by
//    Remote mode (§6).
// 2. Reconcile: every open message whose decision is no longer waiting (answered in the app, the CLI, by the Manager,
//    in another channel; or withdrawn) is closed and edited to say who answered and where. The same pass runs at a
//    kernel start, so a kill between a decision and its edit loses only the edit (invariant 2).
// 3. Outbound: a decision goes out only in Remote mode or through the owner's timer (§7.2), to every connected,
//    paired channel (owner's ruling 2), once (the (decision, channel, role) key is unique, and each send is a work step
//    that is never re-run: at most once, as notifications). At most one send per channel per second (§8).
//
// A press is one tap of two (C3): pick, then Send. Only Send decides, and it calls `decideApproval` with `by: owner`
// and `client` set to the channel, so the existing `status = 'pending'` guard decides any race (§5). A typed text
// never decides a card: a reply to a note or Other prompt only fills the draft, and any other text goes to Wright as
// the owner's message (`ownerText`, the seam for build 4).
import { ApprovalError, OWNER, decideApproval, getApproval } from "../approvals/store.js";
import type { ApprovalApplier } from "../approvals/store.js";
import { markOwnerSeen, readAwaySetting, readOwnerSeen } from "../console/away.js";
import { NO_REF, appendEvent, clip, errorMessage } from "../loop/internal.js";
import { runStepAsync } from "../loop/steps.js";
import type { DueWorkContext } from "../loop/types.js";
import { MAX_NOTE, MAX_OTHER } from "../sessions/owner-question.js";
import type { Store } from "../store/store.js";
import { cardOf, escalationOf, liveAwayAsk, managerAnswersFirst } from "./cards.js";
import type { Card, ChoiceCard, QuestionCard } from "./cards.js";
import {
  NONCE,
  actionsOf,
  claimInbound,
  closingMessages,
  getChannel,
  getMessage,
  pinChannel,
  hasMessages,
  messageByNonce,
  messageByRemote,
  messagesOf,
  openMessages,
  pruneInbound,
  queueMessage,
  queuedMessages,
  readDraft,
  rotateNonce,
  settleInbound,
  updateMessage,
  writeDraft,
} from "./ledger.js";
import type { ChannelRow, MessageRow, MessageState } from "./ledger.js";
import { EMPTY_DRAFT, draftComplete, initialView, renderClosed, renderMessage, rolesOf } from "./render.js";
import type { Draft, GatewayAction } from "./render.js";
import { START_COMMAND, redeemPairing } from "./pairing.js";
import { readGatewaySettings, writeGatewaySettings } from "./settings.js";
import type { GatewaySettings } from "./settings.js";
import { EditRefusedError } from "./types.js";
import type { GatewayAdapter, InboundPress, InboundText, InboundUpdate, OwnerTextSink, RenderedMessage } from "./types.js";
import { foldedLaneTwins } from "../automate/lane-twin.js";

/** The fewest milliseconds between two sends on one channel (Telegram: about one message a second per chat, §8). */
export const MIN_SEND_GAP_MS = 1_000;
/** While Remote mode is on, the owner is marked seen (D51) at most this often: a trip never trips the away pause. */
export const REMOTE_SEEN_EVERY_MS = 3_600_000;
/** A closing edit that failed is tried again after this long. */
export const CLOSING_RETRY_MS = 60_000;
/** Inbound ids are kept this long (Telegram keeps an unconfirmed update 24 hours). */
export const INBOUND_KEEP_MS = 7 * 86_400_000;

export interface GatewayDeps {
  readonly adapters: readonly GatewayAdapter[];
  /** The kernel's applier (`approvalApplierOf`), so an approved kernel-applied action is applied as from the app. */
  readonly applier?: ApprovalApplier;
  /** Where the owner's typed message goes (Wright's phone thread, build 4). Its answer is sent back; none: a fixed line. */
  readonly ownerText?: OwnerTextSink;
  /** `MIN_SEND_GAP_MS` unless a test sets it. */
  readonly minSendGapMs?: number;
}

interface Registration {
  readonly deps: GatewayDeps;
  readonly adapters: ReadonlyMap<string, GatewayAdapter>;
  readonly lastSend: Map<string, number>;
  readonly closingTried: Map<number, number>;
  running: boolean;
  lastSeenMark: number;
  lastPrune: number;
}

const registrations = new WeakMap<Store, Registration>();

/** Register the gateway's live parts for `store` (the kernel does at start; tests do). Returns the unregister. With no adapter, the feature does nothing (invariant 5). */
export function registerGateway(store: Store, deps: GatewayDeps): () => void {
  const reg: Registration = { deps, adapters: new Map(deps.adapters.map((a) => [a.channel, a])), lastSend: new Map(), closingTried: new Map(), running: false, lastSeenMark: 0, lastPrune: 0 };
  registrations.set(store, reg);
  return () => {
    if (registrations.get(store) === reg) registrations.delete(store);
    for (const adapter of reg.adapters.values()) {
      try {
        adapter.close?.();
      } catch {
        // Closing is best effort: the process is going.
      }
    }
  };
}

/** The registered adapter for `channel` over `store`, or `undefined` (the gateway's setup routes reach their channel this way). */
export function gatewayAdapterOf(store: Store, channel: string): GatewayAdapter | undefined {
  return registrations.get(store)?.adapters.get(channel);
}

/** The due work: start one pass off the tick when none is running. Never awaited by the loop, never throws. */
export function gatewayDueWork(ctx: DueWorkContext): void {
  const reg = registrations.get(ctx.store);
  if (reg === undefined || reg.adapters.size === 0 || reg.running) return;
  reg.running = true;
  void runGatewayPass(ctx.store, ctx.now)
    .catch((err: unknown) => {
      try {
        appendEvent(ctx.store, "due_work_failed", NO_REF, { contributor: "gateway", error: clip(errorMessage(err)) }, ctx.now().toISOString());
      } catch {
        // The next pass tries again.
      }
    })
    .finally(() => {
      reg.running = false;
    });
}

/** A channel the gateway may talk to: a registered adapter, a pinned owner, not disconnected. */
interface LiveChannel {
  readonly row: ChannelRow & { readonly owner_user: string; readonly owner_chat: string };
  readonly adapter: GatewayAdapter;
}

function liveChannels(store: Store, reg: Registration): LiveChannel[] {
  const out: LiveChannel[] = [];
  for (const adapter of reg.adapters.values()) {
    const row = getChannel(store, adapter.channel);
    if (row === undefined || row.status === "disconnected" || row.owner_user === null || row.owner_chat === null) continue;
    out.push({ row: row as LiveChannel["row"], adapter });
  }
  return out;
}

/** One full pass (see the header). Exported for tests and the live check, which await it. */
export async function runGatewayPass(store: Store, now: () => Date): Promise<void> {
  const reg = registrations.get(store);
  if (reg === undefined) return;
  for (const adapter of reg.adapters.values()) await receiveAll(store, reg, adapter, now);
  await reconcile(store, reg, now);
  await sendDue(store, reg, now);
  keepSeenInRemote(store, reg, now());
  if (now().getTime() - reg.lastPrune > 86_400_000) {
    pruneInbound(store, new Date(now().getTime() - INBOUND_KEEP_MS));
    reg.lastPrune = now().getTime();
  }
}

// ---- Effects: what a committed step asks the channels to do -------------------------------------------------------

type Effect =
  | { readonly t: "ack"; readonly channel: string; readonly interactionId: string; readonly text?: string }
  | { readonly t: "reply"; readonly channel: string; readonly text: string }
  | { readonly t: "edit"; readonly messageId: number; readonly message: RenderedMessage; readonly closing: boolean }
  | { readonly t: "send"; readonly messageId: number }
  | { readonly t: "decide"; readonly channel: string; readonly interactionId: string; readonly ref: string; readonly rowId: number; readonly input: DecideInput };

/** What a Send press decides: `decideApproval`'s input without `by` and `client`, which are always the owner and the channel. */
type DecideInput = { readonly id: number; readonly decision: "once" | "always" | "deny"; readonly ownerMode?: "draft" | "live"; readonly answers?: unknown; readonly notes?: unknown; readonly other?: unknown };

async function runEffects(store: Store, reg: Registration, effects: readonly Effect[], now: () => Date): Promise<void> {
  for (const e of effects) {
    try {
      if (e.t === "ack") {
        await reg.adapters.get(e.channel)?.ack(e.interactionId, e.text);
      } else if (e.t === "reply") {
        const chat = getChannel(store, e.channel)?.owner_chat;
        if (chat !== null && chat !== undefined) await reg.adapters.get(e.channel)?.send(chat, { text: e.text, buttons: [] });
      } else if (e.t === "decide") {
        await runEffects(store, reg, applyDecision(store, reg, e, now()), now);
      } else if (e.t === "send") {
        const row = getMessage(store, e.messageId);
        if (row !== undefined) await sendRow(store, reg, row, now, true);
      } else {
        const row = getMessage(store, e.messageId);
        const chat = row === undefined ? undefined : getChannel(store, row.channel)?.owner_chat;
        const adapter = row === undefined ? undefined : reg.adapters.get(row.channel);
        if (row === undefined || row.remote_ref === null || chat === null || chat === undefined || adapter === undefined) continue;
        try {
          await adapter.edit(chat, row.remote_ref, e.message);
        } catch (err) {
          if (!(err instanceof EditRefusedError)) throw err;
          // Refused for good: recorded with the channel's reason, and a closing edit is not tried again.
          store.transaction(() => {
            if (e.closing) updateMessage(store, row.id, { view: "closed" }, now());
            appendEvent(store, "gateway_edit_refused", NO_REF, { channel: row.channel, decision: row.decision_ref, role: row.role, closing: e.closing, error: clip(errorMessage(err), 300) }, now().toISOString());
          });
          continue;
        }
        if (e.closing) store.transaction(() => updateMessage(store, row.id, { view: "closed" }, now()));
      }
    } catch {
      // A failed ack or reply is lost; a failed closing edit stays `closing` and is tried again (`retryClosing`).
    }
  }
}

// ---- Rendering a row ------------------------------------------------------------------------------------------------

/** Row `row` rendered for `card` in its view now, with a fresh nonce when it has buttons; stores the actions. In a transaction. */
function rerender(store: Store, row: MessageRow, card: Card, now: Date, view?: string): RenderedMessage {
  const draft = readDraft(store, row.decision_ref, row.channel);
  const brief = getChannel(store, row.channel)?.text_mode === "brief";
  const v = view ?? row.view;
  // Probe: does this view have buttons? Then the message gets a fresh nonce, so its older buttons resolve to nothing newer.
  const probe = renderMessage(card, row.role, v, draft, row.nonce, { brief });
  const nonce = probe.actions.length > 0 && row.state === "sent" ? rotateNonce(store, row.id) : row.nonce;
  const out = nonce === row.nonce ? probe : renderMessage(card, row.role, v, draft, nonce, { brief });
  updateMessage(store, row.id, { view: v, actions: out.actions }, now);
  return out.message;
}

// ---- Closing: who answered, and where -------------------------------------------------------------------------------

function timeOf(iso: string | null | undefined): string {
  if (typeof iso !== "string") return "";
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? "" : ` at ${d.toTimeString().slice(0, 5)}`;
}

function whereOf(client: unknown): string {
  if (client === "app") return " in Studio";
  if (client === "cli") return " with the studio CLI";
  return typeof client === "string" && client !== "" ? ` in ${client}` : "";
}

/** What became of decision `ref`: the closing state for a message on `channel`, the closing line and the card's title. */
function closingOf(store: Store, ref: string, channel: string): { readonly state: MessageState; readonly title: string; readonly line: string } {
  const m = /^(approval|away):(\d+)$/.exec(ref);
  if (m?.[1] === "away") return { state: "withdrawn", title: "Scheduled work will pause while you are away", line: "Closed: this away period ended (you were seen in Studio, or scheduled work paused)." };
  const row = m === null ? undefined : getApproval(store, Number(m[2]));
  if (row === undefined) return { state: "withdrawn", title: "A card", line: "Withdrawn: the card is gone." };
  const title = `${row.action.startsWith("Question") ? "" : "Approval: "}${row.action}`;
  if (row.status === "pending") return { state: "withdrawn", title, line: "Withdrawn: this card can't be answered here any more. Open it in Studio." };
  const json = store
    .prepare<[number], string>("SELECT payload_json FROM events WHERE kind = 'approval_decided' AND json_extract(payload_json, '$.id') = ? ORDER BY id DESC LIMIT 1")
    .pluck()
    .get(row.id);
  const e = (json === undefined ? {} : JSON.parse(json)) as Record<string, unknown>;
  if (typeof e.withdrawn_question === "string") {
    if (e.withdrawn_question === "lane_question_answered") return { state: "answered_elsewhere", title, line: `Answered outside this card${timeOf(row.decided_at)}.` };
    return { state: "withdrawn", title, line: `Withdrawn: ${e.withdrawn_question === "session_ended" ? "the session stopped" : e.withdrawn_question.replaceAll("_", " ")}.` };
  }
  if (typeof e.replaced_by === "number") return { state: "withdrawn", title, line: "Withdrawn: a newer card replaced it." };
  if (typeof e.withdrawn_for_discard === "string") return { state: "withdrawn", title, line: "Withdrawn: its run's attempt was discarded." };
  if (row.decided_by === "kernel") return { state: "withdrawn", title, line: "Withdrawn by the kernel." };
  const answers = typeof e.answers === "object" && e.answers !== null ? Object.values(e.answers as Record<string, unknown>).filter((x): x is string => typeof x === "string") : [];
  const what =
    answers.length > 0
      ? answers.join("; ")
      : row.decision === "deny"
        ? row.action.startsWith("Question") ? "declined" : "denied"
        : row.decision === "always"
          ? "always allowed for this playbook"
          : `allowed once${e.mode === "live" ? " (Live)" : ""}`;
  const who = row.decided_by === OWNER ? "you" : (row.decided_by ?? "someone");
  return { state: e.client === channel ? "answered_here" : "answered_elsewhere", title, line: `Answered: ${what}, by ${who}${whereOf(e.client)}${timeOf(row.decided_at)}.` };
}

/** Close every open message of `ref` (in a transaction): queued ones are dropped unsent, sent ones get a closing edit. */
function closeRef(store: Store, ref: string, now: Date, override?: { readonly channel: string; readonly line: string; readonly title: string }): Effect[] {
  const effects: Effect[] = [];
  for (const row of messagesOf(store, ref)) {
    if (row.state !== "queued" && row.state !== "sent") continue;
    const closing = override === undefined ? closingOf(store, ref, row.channel) : { state: (row.channel === override.channel ? "answered_here" : "answered_elsewhere") as MessageState, title: override.title, line: override.line };
    if (row.state === "queued" || row.remote_ref === null) {
      updateMessage(store, row.id, { state: closing.state === "answered_here" ? "answered_elsewhere" : closing.state, view: "closed", actions: [] }, now);
      continue;
    }
    updateMessage(store, row.id, { state: closing.state, view: "closing", actions: [] }, now);
    effects.push({ t: "edit", messageId: row.id, message: renderClosed(closing.title, closing.line), closing: true });
  }
  return effects;
}

async function reconcile(store: Store, reg: Registration, now: () => Date): Promise<void> {
  const effects: Effect[] = [];
  const seen = new Set<string>();
  store.transaction(() => {
    for (const row of openMessages(store)) {
      if (row.decision_ref.startsWith("outcome:") || seen.has(row.decision_ref)) continue;
      seen.add(row.decision_ref);
      if (cardOf(store, row.decision_ref) !== undefined) continue;
      effects.push(...closeRef(store, row.decision_ref, now()));
    }
  });
  // A closing edit that failed (or that a kill cut off) is done again, at most once a minute per message.
  for (const row of closingMessages(store)) {
    if (effects.some((e) => e.t === "edit" && e.messageId === row.id)) continue;
    const tried = reg.closingTried.get(row.id) ?? 0;
    if (now().getTime() - tried < CLOSING_RETRY_MS) continue;
    reg.closingTried.set(row.id, now().getTime());
    const closing = row.role.startsWith("note:") || row.role.startsWith("other:") ? { title: "Your reply", line: "Saved to the card. Press Send there to send it." } : closingOf(store, row.decision_ref, row.channel);
    effects.push({ t: "edit", messageId: row.id, message: renderClosed(closing.title, closing.line), closing: true });
  }
  await runEffects(store, reg, effects, now);
}

// ---- Outbound -------------------------------------------------------------------------------------------------------

/** The decisions due to go out now, oldest first (§7): Remote mode, or the timer; auto-mode questions only once escalated (D65). */
export function dueRefs(store: Store, settings: GatewaySettings, now: Date): string[] {
  const due = (clock: string): boolean => settings.remote || (settings.send_after_minutes !== null && now.getTime() - Date.parse(clock) >= settings.send_after_minutes * 60_000);
  const refs: string[] = [];
  // D100: a coordinator's copy of a lane question goes out as the lane's card only.
  const folded = foldedLaneTwins(store);
  for (const row of store.prepare<[], { id: number; requested_at: string; requesting_session: number | null; payload_json: string }>("SELECT id, requested_at, requesting_session, payload_json FROM approvals WHERE status = 'pending' ORDER BY id").all()) {
    if (folded.has(row.id)) continue;
    let clock = row.requested_at;
    if (managerAnswersFirst(store, row)) {
      const escalated = escalationOf(store, row);
      if (escalated === undefined) continue;
      clock = escalated.at;
    }
    if (due(clock)) refs.push(`approval:${row.id}`);
  }
  const ask = liveAwayAsk(store);
  if (ask !== undefined && due(ask.at)) refs.push(`away:${ask.id}`);
  if (settings.remote && settings.outcomes && settings.remote_since_event !== null) {
    for (const id of store.prepare<[number], number>("SELECT id FROM events WHERE kind = 'loomwright_action_ended' AND id > ? ORDER BY id").pluck().all(settings.remote_since_event)) refs.push(`outcome:${id}`);
  }
  return refs;
}

/** Send queued message `row` once (a work step never re-run), rendered now. `immediate` skips the per-channel gap (a prompt the owner just asked for). */
async function sendRow(store: Store, reg: Registration, row: MessageRow, now: () => Date, immediate = false): Promise<boolean> {
  const live = liveChannels(store, reg).find((c) => c.row.channel === row.channel);
  if (live === undefined) return false;
  const gap = reg.deps.minSendGapMs ?? MIN_SEND_GAP_MS;
  if (!immediate && now().getTime() - (reg.lastSend.get(row.channel) ?? -Infinity) < gap) return false;
  const card = cardOf(store, row.decision_ref);
  if (card === undefined) {
    store.transaction(() => closeRef(store, row.decision_ref, now()));
    return false;
  }
  const message = store.transaction(() => rerender(store, row, card, now()));
  reg.lastSend.set(row.channel, now().getTime());
  try {
    // Keyed by the row's own nonce too (a queued row keeps the nonce it was queued with): unpairing drops a channel's
    // open rows, and a later pairing queues the same decision again as a new row, which must be sent to the new chat,
    // not answered from the old row's step.
    const ref = await runStepAsync(store, `gateway:${row.channel}:${row.decision_ref}:send:${row.role}:${row.nonce}`, () => live.adapter.send(live.row.owner_chat, message), { now });
    store.transaction(() => updateMessage(store, row.id, { state: "sent", remoteRef: String(ref) }, now()));
    return true;
  } catch (err) {
    store.transaction(() => {
      updateMessage(store, row.id, { state: "failed", actions: [] }, now());
      appendEvent(store, "gateway_send_failed", NO_REF, { channel: row.channel, decision: row.decision_ref, role: row.role, error: clip(errorMessage(err), 300) }, now().toISOString());
    });
    return false;
  }
}

async function sendDue(store: Store, reg: Registration, now: () => Date): Promise<void> {
  const channels = liveChannels(store, reg);
  if (channels.length === 0) return;
  const settings = readGatewaySettings(store.dataDir);
  const refs = dueRefs(store, settings, now());
  store.transaction(() => {
    for (const ref of refs) {
      const card = cardOf(store, ref);
      if (card === undefined) continue;
      for (const c of channels) {
        if (hasMessages(store, ref, c.row.channel)) continue;
        for (const role of rolesOf(card)) queueMessage(store, ref, c.row.channel, role, initialView(role), now());
      }
    }
  });
  for (const c of channels) {
    for (const row of queuedMessages(store, c.row.channel)) {
      if (!(await sendRow(store, reg, row, now))) break;
    }
  }
}

/** Remote mode counts as seen (C7): while it is on, the owner is marked seen at most once an hour. */
function keepSeenInRemote(store: Store, reg: Registration, now: Date): void {
  if (!readGatewaySettings(store.dataDir).remote || readAwaySetting(store.dataDir) === undefined) return;
  const seen = readOwnerSeen(store.dataDir);
  if (seen !== undefined && now.getTime() - Date.parse(seen) < REMOTE_SEEN_EVERY_MS) return;
  if (now.getTime() - reg.lastSeenMark < REMOTE_SEEN_EVERY_MS / 60) return;
  reg.lastSeenMark = now.getTime();
  try {
    markOwnerSeen(store.dataDir, now);
  } catch {
    // Tried again on a later pass.
  }
}

// ---- Remote mode ----------------------------------------------------------------------------------------------------

/** The owner's Remote mode switch (from the app, the CLI, or `/away` and `/back` in a pinned chat). Records `gateway_remote_mode_set`. On counts as seen. */
export function setRemoteMode(store: Store, on: boolean, via: string, now: Date): GatewaySettings {
  const prior = readGatewaySettings(store.dataDir);
  const since = on ? (prior.remote ? prior.remote_since_event : (store.prepare<[], number | null>("SELECT MAX(id) FROM events").pluck().get() ?? 0)) : null;
  const next: GatewaySettings = { ...prior, remote: on, remote_since_event: since };
  writeGatewaySettings(store.dataDir, next);
  if (prior.remote !== on) appendEvent(store, "gateway_remote_mode_set", NO_REF, { on, via }, now.toISOString());
  if (on) {
    try {
      markOwnerSeen(store.dataDir, now);
    } catch {
      // The pass marks it again.
    }
  }
  return next;
}

// ---- Inbound --------------------------------------------------------------------------------------------------------

async function receiveAll(store: Store, reg: Registration, adapter: GatewayAdapter, now: () => Date): Promise<void> {
  let updates: readonly InboundUpdate[];
  try {
    updates = await adapter.receive();
  } catch {
    return;
  }
  for (const update of updates) {
    let effects: Effect[] = [];
    try {
      effects = store.transaction(() => handleUpdate(store, reg, adapter.channel, update, now()));
    } catch (err) {
      // The step rolled back, claim included: confirmed anyway, so a poison update is never redelivered forever.
      try {
        appendEvent(store, "gateway_inbound_failed", NO_REF, { channel: adapter.channel, kind: update.kind, error: clip(errorMessage(err), 300) }, now().toISOString());
      } catch {
        // Nothing more to record.
      }
    }
    await runEffects(store, reg, effects, now);
    try {
      await adapter.confirm(update.updateId);
    } catch {
      // A redelivery hits its claim and does nothing.
    }
  }
}

/** Why an update's sender is not the pinned owner in their private chat, or `undefined` when it is (§6). */
function senderRefusal(row: ChannelRow | undefined, update: InboundUpdate): string | undefined {
  if (row === undefined || row.owner_user === null || row.owner_chat === null) return "not_paired";
  if (row.status === "disconnected") return "disconnected";
  if (update.from.chatType !== "private") return "not_private";
  if (update.from.userId !== row.owner_user || update.from.chatId !== row.owner_chat) return "not_owner";
  return undefined;
}

/** Apply one update (in a transaction with its claim). Returns the channel effects to run after the commit. */
function handleUpdate(store: Store, reg: Registration, channel: string, update: InboundUpdate, now: Date): Effect[] {
  if (typeof update.updateId !== "string" || update.updateId === "" || !claimInbound(store, channel, update.updateId, now)) return [];
  const paired = pairingOf(store, channel, update, now);
  if (paired !== undefined) return paired;
  const refused = senderRefusal(getChannel(store, channel), update);
  if (refused !== undefined) {
    // Dropped and counted, with no text kept, and answered with nothing (§5 step 2).
    appendEvent(store, "gateway_inbound_refused", NO_REF, { channel, reason: refused, kind: update.kind }, now.toISOString());
    settleInbound(store, channel, update.updateId, `refused:${refused}`);
    return [];
  }
  const effects =
    update.kind === "press"
      ? handlePress(store, reg, channel, update, now)
      : update.kind === "text"
        ? handleText(store, reg, channel, update, now)
        : [{ t: "reply" as const, channel, text: "Studio reads only typed text and button presses here: nothing was done with that." }];
  settleInbound(store, channel, update.updateId, "handled");
  // A pinned owner's act is attributable, so it counts as seen (D51, C7). Marked after the update is handled, so the
  // away ask it answers is still live while its press is read.
  try {
    markOwnerSeen(store.dataDir, now);
  } catch {
    // Seen is best effort, as the API server's hook.
  }
  return effects;
}

/**
 * `/start <code>` with `channel`'s pending pairing code, from a private chat (build 3, §6): pin that account and chat,
 * spend the code, and say so. `undefined` for anything else, which goes on to the router's own checks (so a wrong,
 * spent or expired code from someone not pinned is refused and counted like any stranger's message). A right code from
 * a group or a channel pins nothing and leaves the code pending (§6: "from a private chat").
 */
function pairingOf(store: Store, channel: string, update: InboundUpdate, now: Date): Effect[] | undefined {
  if (update.kind !== "text" || typeof update.text !== "string") return undefined;
  const m = START_COMMAND.exec(update.text);
  if (m === null || update.from.chatType !== "private" || update.from.userId === "" || update.from.chatId === "") return undefined;
  if (!redeemPairing(store, channel, m[1] as string, now)) return undefined;
  const prior = getChannel(store, channel);
  pinChannel(store, { channel, kind: prior?.kind ?? channel, userId: update.from.userId, chatId: update.from.chatId, ...(prior === undefined ? {} : { textMode: prior.text_mode }) }, now);
  settleInbound(store, channel, update.updateId, "paired");
  return [
    {
      t: "reply",
      channel,
      text: "Paired: this chat now answers Studio's decisions. Only this account, in this private chat, is accepted. Decisions come here in Remote mode (/away to turn it on, /back to turn it off) or by the timer you set in Studio. Turn on Telegram's two-step verification: this chat can do what you can do in Studio.",
    },
  ];
}

const PRESS_DATA = /^g1:([A-Za-z0-9_-]{22}):(\d{1,2})$/;

function handlePress(store: Store, reg: Registration, channel: string, update: InboundPress, now: Date): Effect[] {
  const ack = (text: string): Effect => ({ t: "ack", channel, interactionId: update.interactionId, text });
  const m = PRESS_DATA.exec(update.data);
  const row = m === null || !NONCE.test(m[1] as string) ? undefined : messageByNonce(store, m[1] as string);
  if (m === null || row === undefined || row.channel !== channel) {
    // A forged or foreign nonce names nothing here (probe 4).
    appendEvent(store, "gateway_inbound_refused", NO_REF, { channel, reason: "unknown_button", kind: "press" }, now.toISOString());
    return [ack("This button is no longer live.")];
  }
  if (row.state !== "sent") {
    const closing = row.state === "failed" ? { line: "This message could not be sent in full: open the card in Studio." } : closingOf(store, row.decision_ref, channel);
    return [ack(clip(`Already answered. ${closing.line}`, 200))];
  }
  const card = cardOf(store, row.decision_ref);
  if (card === undefined) {
    const effects = closeRef(store, row.decision_ref, now);
    return [ack(clip(`Already answered. ${closingOf(store, row.decision_ref, channel).line}`, 200)), ...effects];
  }
  if (m[1] !== row.nonce) return [ack("Those buttons were replaced: use the newest message's buttons.")];
  const action = actionsOf(row)[Number(m[2])];
  if (action === undefined) return [ack("This button is no longer live.")];
  return applyAction(store, reg, channel, row, card, action, now, ack);
}

/** The message of role `role` for `ref` on `channel`. */
function roleRow(store: Store, ref: string, channel: string, role: string): MessageRow | undefined {
  return messagesOf(store, ref, channel).find((r) => r.role === role);
}

/** Edits re-rendering `rows` (each in `view`, or its own) for `card`. */
function rerenders(store: Store, card: Card, items: readonly { readonly row: MessageRow | undefined; readonly view?: string }[], now: Date): Effect[] {
  const out: Effect[] = [];
  for (const { row, view } of items) {
    if (row === undefined || row.state !== "sent") continue;
    out.push({ t: "edit", messageId: row.id, message: rerender(store, row, card, now, view), closing: false });
  }
  return out;
}

function applyAction(store: Store, reg: Registration, channel: string, row: MessageRow, card: Card, action: GatewayAction, now: Date, ack: (text: string) => Effect): Effect[] {
  const ref = row.decision_ref;
  const draft = readDraft(store, ref, channel);
  const save = (d: Omit<Draft, "v">): Draft => writeDraft(store, ref, channel, d, now);
  if (card.shape === "choices") {
    if (action.t === "choose") {
      const chosen = card.choices[action.c];
      if (chosen === undefined) return [ack("This button is no longer live.")];
      // The away ask: any owner act counts as seen (D51), so this tap already keeps work running; a second tap adds nothing.
      if (chosen.keep === true) return keepRunning(store, channel, card, now, ack);
      save({ ...draft, choice: action.c });
      return [ack(""), ...rerenders(store, card, [{ row, view: "confirm" }], now)];
    }
    if (action.t === "back") {
      const { choice: _c, ...rest } = draft;
      save(rest);
      return [ack(""), ...rerenders(store, card, [{ row, view: "pick" }], now)];
    }
    if (action.t === "send") return sendChoice(store, reg, channel, row, card, draft, action.v, now, ack);
    return [ack("This button is no longer live.")];
  }
  if (card.shape !== "questions") return [ack("This button is no longer live.")];
  const single = card.questions.length === 1;
  const summary = single ? undefined : roleRow(store, ref, channel, "summary");
  const qRow = (q: number): MessageRow | undefined => (single ? row : roleRow(store, ref, channel, `q:${q}`));
  const answered = (q: number): Effect[] => rerenders(store, card, single ? [{ row: qRow(q), view: "confirm" }] : [{ row: qRow(q), view: "picked" }, { row: summary }], now);
  switch (action.t) {
    case "pick": {
      const option = card.questions[action.q]?.options[action.o];
      if (option === undefined) return [ack("This button is no longer live.")];
      const { [String(action.q)]: _typed, ...other } = draft.other;
      const { declined: _d, ...rest } = draft;
      save({ ...rest, picks: { ...draft.picks, [String(action.q)]: [option.label] }, other });
      return [ack(""), ...answered(action.q)];
    }
    case "toggle": {
      const q = card.questions[action.q];
      const option = q?.options[action.o];
      if (q === undefined || option === undefined) return [ack("This button is no longer live.")];
      const current = new Set(draft.picks[String(action.q)] ?? []);
      if (current.has(option.label)) current.delete(option.label);
      else current.add(option.label);
      const ordered = q.options.map((o) => o.label).filter((l) => current.has(l));
      const { [String(action.q)]: _typed, ...other } = draft.other;
      save({ ...draft, picks: { ...draft.picks, [String(action.q)]: ordered }, other });
      return [ack(""), ...rerenders(store, card, [{ row, view: "pick" }], now)];
    }
    case "done":
      if ((draft.picks[String(action.q)] ?? []).length === 0) return [ack("Pick at least one option first.")];
      return [ack(""), ...answered(action.q)];
    case "change":
      return [ack(""), ...rerenders(store, card, [{ row, view: "pick" }], now)];
    case "decline":
      save({ ...draft, declined: true });
      return [ack(""), ...rerenders(store, card, [{ row, view: "confirm" }], now)];
    case "back": {
      const { declined: _d, ...rest } = draft;
      save(rest);
      return [ack(""), ...rerenders(store, card, [{ row, view: "pick" }], now)];
    }
    case "other":
    case "note": {
      if (action.t === "other" && !card.otherOffered) return [ack("This card takes one of its own options.")];
      if (action.t === "note" && card.kind === "scope_hold") return [ack("A held lane's decision takes no note: pick one option, then Send.")];
      if (card.questions[action.q] === undefined) return [ack("This button is no longer live.")];
      // One prompt per press, keyed by the draft version, so asking again sends a new prompt.
      const prompt = queueMessage(store, ref, channel, `${action.t}:${action.q}:${draft.v}`, "prompt", now);
      return [ack(action.t === "other" ? "Type your answer as a reply." : "Type your note as a reply."), { t: "send", messageId: prompt.id }];
    }
    case "send":
      return sendQuestion(store, reg, channel, row, card, draft, action.v, now, ack);
    default:
      return [ack("This button is no longer live.")];
  }
}

/** The away ask's Keep running: the owner is marked seen, so a new away period starts and no pause lands for this one. */
function keepRunning(store: Store, channel: string, card: ChoiceCard, now: Date, ack: (text: string) => Effect): Effect[] {
  let kept = false;
  try {
    kept = markOwnerSeen(store.dataDir, now);
  } catch {
    kept = false;
  }
  if (!kept) return [ack("The away setting is off: there is nothing to keep running.")];
  appendEvent(store, "gateway_away_kept", NO_REF, { channel }, now.toISOString());
  return [ack("Kept running."), ...closeRef(store, card.ref, now, { channel, title: card.context.title, line: `Answered: keep running, by you in ${channel}${timeOf(now.toISOString())}.` })];
}

/** The second tap on a choice card: decide it (or keep running, for the away ask). */
function sendChoice(store: Store, reg: Registration, channel: string, row: MessageRow, card: ChoiceCard, draft: Draft, v: number, now: Date, ack: (text: string) => Effect): Effect[] {
  if (v !== draft.v) return [ack("Your pick changed: check the message and send again."), ...rerenders(store, card, [{ row }], now)];
  const choice = draft.choice === undefined ? undefined : card.choices[draft.choice];
  if (choice === undefined) return [ack("Pick an answer first."), ...rerenders(store, card, [{ row, view: "pick" }], now)];
  if (choice.keep === true) return keepRunning(store, channel, card, now, ack);
  const id = Number(card.ref.slice("approval:".length));
  return decide(channel, card, { id, decision: choice.decision, ...(choice.mode === undefined ? {} : { ownerMode: choice.mode }) }, ack, row);
}

/** The second tap on a question card: send every answer at once (`checkOwnerAnswers`: all questions, or nothing), or the decline. */
function sendQuestion(store: Store, reg: Registration, channel: string, row: MessageRow, card: QuestionCard, draft: Draft, v: number, now: Date, ack: (text: string) => Effect): Effect[] {
  if (v !== draft.v) return [ack("Your answers changed: check them and send again."), ...rerenders(store, card, [{ row }], now)];
  const id = Number(card.ref.slice("approval:".length));
  if (draft.declined === true) return decide(channel, card, { id, decision: "deny" }, ack, row);
  if (!draftComplete(card, draft)) return [ack("Answer every question first, and add a note to a waiver.")];
  const answers: Record<string, string | string[]> = {};
  const other: Record<string, string> = {};
  const notes: Record<string, string> = {};
  card.questions.forEach((q, i) => {
    const typed = draft.other[String(i)];
    if (typed !== undefined) other[q.question] = typed;
    else {
      const picks = draft.picks[String(i)] ?? [];
      answers[q.question] = q.multiSelect ? [...picks] : (picks[0] as string);
    }
    const note = card.kind === "scope_hold" ? undefined : draft.notes[String(i)];
    if (note !== undefined) notes[q.question] = note;
  });
  return decide(channel, card, { id, decision: "once", answers, ...(Object.keys(notes).length === 0 ? {} : { notes }), ...(Object.keys(other).length === 0 ? {} : { other }) }, ack, row);
}

/**
 * The Send: a `decide` effect, run after the update's claim committed, so `decideApproval` runs exactly as the owner's
 * API route runs it (its own transaction, its after-commit follow-up), with `by: owner` and `client` the channel. A
 * kill between the claim and the decision loses the press only: the message still shows Send.
 */
function decide(channel: string, card: Card, input: DecideInput, ack: (text: string) => Effect, row: MessageRow): Effect[] {
  return [{ t: "decide", channel, interactionId: (ack("") as { interactionId: string }).interactionId, ref: card.ref, rowId: row.id, input }];
}

function applyDecision(store: Store, reg: Registration, e: Extract<Effect, { t: "decide" }>, now: Date): Effect[] {
  const ack = (text: string): Effect => ({ t: "ack", channel: e.channel, interactionId: e.interactionId, text });
  try {
    decideApproval(store, { ...e.input, by: OWNER, client: e.channel }, now, reg.deps.applier);
  } catch (err) {
    if (!(err instanceof ApprovalError)) return [ack(clip(`Studio could not apply it: ${errorMessage(err)}`, 200))];
    if (err.code === "approval_not_pending" || err.code === "no_such_approval") {
      return [ack(clip(`Already answered. ${closingOf(store, e.ref, e.channel).line}`, 200)), ...store.transaction(() => closeRef(store, e.ref, now))];
    }
    const card = cardOf(store, e.ref);
    const row = getMessage(store, e.rowId);
    const back = card === undefined || row === undefined ? [] : store.transaction(() => rerenders(store, card, [{ row, view: "pick" }], now));
    return [ack(clip(`Studio refused it: ${err.message}`, 200)), ...back];
  }
  return [ack("Sent."), ...store.transaction(() => closeRef(store, e.ref, now))];
}

const COMMAND = /^\/([a-z]+)(?:@[A-Za-z0-9_]+)?(?:\s|$)/;

function handleText(store: Store, reg: Registration, channel: string, update: InboundText, now: Date): Effect[] {
  const reply = (text: string): Effect => ({ t: "reply", channel, text });
  const text = typeof update.text === "string" ? update.text : "";
  // A reply to one of the gateway's own prompts: the note or Other answer for that one question, into the draft only.
  const prompt = update.replyTo === undefined ? undefined : messageByRemote(store, channel, update.replyTo);
  if (prompt !== undefined && (prompt.role.startsWith("note:") || prompt.role.startsWith("other:"))) return promptReply(store, channel, prompt, text, now, reply);
  const command = COMMAND.exec(text.trim());
  if (command !== null) {
    const name = command[1];
    if (name === "away") {
      setRemoteMode(store, true, channel, now);
      return [reply("Remote mode is on: every decision waiting for you comes here as it is held. Send /back to turn it off.")];
    }
    if (name === "back") {
      setRemoteMode(store, false, channel, now);
      return [reply("Remote mode is off: decisions stay in Studio (and your timer, if you set one, still applies).")];
    }
    return [reply("Here Studio knows /away (Remote mode on) and /back (off). Anything else you type goes to Wright. Only a card's own buttons answer a card.")];
  }
  // Any other text is the owner's message to Wright (§6, §13). It never decides a card.
  appendEvent(store, "gateway_owner_text", NO_REF, { channel, chars: text.length }, now.toISOString());
  const answer = reg.deps.ownerText?.({ channel, text, at: now });
  return [reply(answer ?? "Messages to Wright from here arrive in a later build: for now, use Chat in Studio. Nothing was decided: only a card's own buttons answer a card.")];
}

function promptReply(store: Store, channel: string, prompt: MessageRow, text: string, now: Date, reply: (text: string) => Effect): Effect[] {
  const [what, index] = prompt.role.split(":");
  const q = Number(index);
  const card = cardOf(store, prompt.decision_ref);
  if (prompt.state !== "sent" || card === undefined || card.shape !== "questions" || card.questions[q] === undefined) return [reply("That card was already answered, so your reply was not used.")];
  const max = what === "other" ? MAX_OTHER : MAX_NOTE;
  if (text.length > max || text.includes("\u0000") || (what === "other" && text.trim() === "")) return [reply(`That reply can't be used: it must be 1 to ${max} characters. Reply to the prompt again.`)];
  const draft = readDraft(store, prompt.decision_ref, channel);
  const key = String(q);
  if (what === "other") {
    const { [key]: _pick, ...picks } = draft.picks;
    const { declined: _d, ...rest } = draft;
    writeDraft(store, prompt.decision_ref, channel, { ...rest, picks, other: { ...draft.other, [key]: text } }, now);
  } else {
    writeDraft(store, prompt.decision_ref, channel, { ...draft, notes: { ...draft.notes, [key]: text } }, now);
  }
  updateMessage(store, prompt.id, { state: "answered_here", view: "closing", actions: [] }, now);
  const single = card.questions.length === 1;
  const ref = prompt.decision_ref;
  const items = single ? [{ row: roleRow(store, ref, channel, "q:0"), view: "confirm" }] : [{ row: roleRow(store, ref, channel, `q:${q}`), view: "picked" }, { row: roleRow(store, ref, channel, "summary") }];
  return [{ t: "edit", messageId: prompt.id, message: renderClosed("Your reply", "Saved to the card. Press Send there to send it."), closing: true }, ...rerenders(store, card, items, now)];
}

/** The draft of a card that was never touched. */
export { EMPTY_DRAFT };
