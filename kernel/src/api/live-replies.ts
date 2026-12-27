// Replies as they are written (D216, "Answers as they're written"): the text so far of each chat reply a running session
// is writing. The chat handler writes it from the session's own stream; `feed.ts` sends it to the windows that follow
// the store. In memory only: nothing here is stored or logged, and the message row's reply, written when the session
// ends, is the one that counts. A kernel killed mid-reply loses only what was on screen. No import of the feed (or of
// `ws`), as in `live-clients.ts`.
import type { Store } from "../store/store.js";

/** The longest text kept for one reply. Past it the window's text stops growing; the finished reply is whole. */
export const LIVE_REPLY_MAX_CHARS = 200_000;

/** The text one message's session has written so far. */
export interface LiveReply {
  readonly messageId: number;
  readonly agent: string;
  /** Moves when the text starts again (after a tool call, or a retried call): what a window was sent before is dropped. */
  readonly block: number;
  readonly text: string;
  /** This block is finished: its last words are a whole sentence. A new block may still follow a tool call. */
  readonly whole: boolean;
}

interface Hub {
  readonly replies: Map<number, LiveReply>;
  listener: (() => void) | undefined;
}

const HUBS = new WeakMap<Store, Hub>();

function hubOf(store: Store): Hub {
  let hub = HUBS.get(store);
  if (hub === undefined) {
    hub = { replies: new Map(), listener: undefined };
    HUBS.set(store, hub);
  }
  return hub;
}

/** Add `text` to message `messageId`'s reply; `fresh` starts it again with `text`, `whole` says the block is finished. */
export function writeLiveReply(store: Store, messageId: number, agent: string, text: string, fresh: boolean, whole = false): void {
  const hub = hubOf(store);
  const before = hub.replies.get(messageId);
  if (before === undefined && whole) return;
  const start = fresh || before === undefined;
  if (!start && !whole && before.text.length >= LIVE_REPLY_MAX_CHARS) return;
  hub.replies.set(messageId, {
    messageId,
    agent,
    block: start ? (before?.block ?? 0) + 1 : before.block,
    text: `${start ? "" : before.text}${text}`.slice(0, LIVE_REPLY_MAX_CHARS),
    whole,
  });
  hub.listener?.();
}

/** Message `messageId` has its final state (or its session ended): drop the text. */
export function endLiveReply(store: Store, messageId: number): void {
  HUBS.get(store)?.replies.delete(messageId);
}

/** Every reply being written now. */
export function liveReplies(store: Store): readonly LiveReply[] {
  return [...(HUBS.get(store)?.replies.values() ?? [])];
}

/** The feed's one listener, called after each write; `undefined` removes it. */
export function onLiveReply(store: Store, listener: (() => void) | undefined): void {
  hubOf(store).listener = listener;
}
