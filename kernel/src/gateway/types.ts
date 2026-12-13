// D77 build 2: the messaging gateway's types. A channel is an adapter (Telegram in build 3, Slack in build 5); the core
// here is channel-agnostic, and its tests drive the in-memory fake (`./fake-adapter.ts`). Types only, no runtime.

/** One button on a message: its label, and the data it sends back (`g1:<nonce>:<n>`: the message's nonce and the button's index, never the decision id). */
export interface RenderedButton {
  readonly label: string;
  readonly data: string;
}

/**
 * What a channel shows: literal text (never markup: an adapter must send it with no parse mode, or escaped, §4.1),
 * rows of buttons, and whether it asks for a typed reply (`forceReply`: a note or an Other answer, §4.3).
 */
export interface RenderedMessage {
  readonly text: string;
  readonly buttons: readonly (readonly RenderedButton[])[];
  readonly forceReply?: true;
}

/** Who sent an inbound update, as the channel names them. `private` is a one-to-one chat with the bot. */
export interface InboundSender {
  readonly userId: string;
  readonly chatId: string;
  readonly chatType: "private" | "group" | "channel" | "other";
}

/** A button press: the data the button carried, the channel's interaction id (answered with `ack`), and the message it was on. */
export interface InboundPress {
  readonly kind: "press";
  readonly updateId: string;
  readonly from: InboundSender;
  readonly data: string;
  readonly interactionId: string;
  readonly messageRef?: string;
}

/** A typed message, and the message it replies to when it is a reply (a note or Other prompt's answer). */
export interface InboundText {
  readonly kind: "text";
  readonly updateId: string;
  readonly from: InboundSender;
  readonly text: string;
  readonly replyTo?: string;
}

/** Anything else from a chat (a photo, a sticker, a file): never read, only answered with a fixed line (build 3). */
export interface InboundUnsupported {
  readonly kind: "unsupported";
  readonly updateId: string;
  readonly from: InboundSender;
}

export type InboundUpdate = InboundPress | InboundText | InboundUnsupported;

/** What a channel adapter does for the core: send, edit, answer a press, and hand over what came in. */
export interface GatewayAdapter {
  /** The channel's name, the `gateway_channels.channel` it serves (`telegram`, `slack`, a test's `fake`). */
  readonly channel: string;
  /** Send `message` to the pinned private chat; resolves to the channel's ref for it (used by `edit`). Rejects when it was not sent. */
  send(chatId: string, message: RenderedMessage): Promise<string>;
  /**
   * Replace message `ref`'s text and buttons. Rejects with `EditRefusedError` when the channel refused this edit for
   * good (the message is gone, or can no longer be edited): the core stops trying. Any other rejection is retried.
   */
  edit(chatId: string, ref: string, message: RenderedMessage): Promise<void>;
  /** Answer a press (Telegram's `answerCallbackQuery`), with a short line or none. */
  ack(interactionId: string, text?: string): Promise<void>;
  /** The updates waiting (a long poll may wait for them). The core confirms each with `confirm` after its step commits. */
  receive(): Promise<readonly InboundUpdate[]>;
  /** The update was handled and committed: the channel may drop it (Telegram's `offset`). */
  confirm(updateId: string): Promise<void>;
  /** Stop for good (the kernel's teardown): end any long poll in flight. Optional; the fake has none. */
  close?(): void;
}

/**
 * An edit the channel refused for good: sending the same edit again cannot succeed (Telegram answers a 400). Its
 * message is the channel's own reason, never a token. Seen live on 2026-12-13: a closing edit Telegram refused was
 * tried again every minute for as long as the kernel ran.
 */
export class EditRefusedError extends Error {
  override readonly name = "EditRefusedError";
}

/** What an owner's typed message (not a reply to a prompt, not a command) is handed to: Wright's phone thread, build 4 (§13). */
export type OwnerTextSink = (input: { readonly channel: string; readonly text: string; readonly at: Date }) => string | undefined;
