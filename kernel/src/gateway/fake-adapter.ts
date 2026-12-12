// D77 build 2: an in-memory channel adapter, for the gateway's tests and its live check. It keeps every message it
// was asked to send or edit, every ack, and a queue of inbound updates a test pushes. No network, no token.
import type { GatewayAdapter, InboundSender, InboundUpdate, RenderedMessage } from "./types.js";

export interface FakeMessage {
  readonly ref: string;
  readonly chatId: string;
  /** The message as last sent or edited. */
  message: RenderedMessage;
  /** Every version, oldest first (the send, then each edit). */
  readonly history: RenderedMessage[];
}

export class FakeAdapter implements GatewayAdapter {
  readonly channel: string;
  readonly messages: FakeMessage[] = [];
  readonly acks: { readonly interactionId: string; readonly text: string | undefined }[] = [];
  readonly confirmed: string[] = [];
  /** When set, `send` rejects with it (a channel that can't be reached). */
  failSends: Error | undefined;
  #inbox: InboundUpdate[] = [];
  #next = 1;
  #update = 1;

  constructor(channel = "fake") {
    this.channel = channel;
  }

  async send(chatId: string, message: RenderedMessage): Promise<string> {
    if (this.failSends !== undefined) throw this.failSends;
    const ref = `m${this.#next++}`;
    this.messages.push({ ref, chatId, message, history: [message] });
    return ref;
  }

  async edit(chatId: string, ref: string, message: RenderedMessage): Promise<void> {
    const m = this.messages.find((x) => x.ref === ref && x.chatId === chatId);
    if (m === undefined) throw new Error(`no message ${ref} in chat ${chatId}`);
    m.message = message;
    m.history.push(message);
  }

  async ack(interactionId: string, text?: string): Promise<void> {
    this.acks.push({ interactionId, text });
  }

  async receive(): Promise<readonly InboundUpdate[]> {
    const out = this.#inbox;
    this.#inbox = [];
    return out;
  }

  async confirm(updateId: string): Promise<void> {
    this.confirmed.push(updateId);
  }

  /** Queue an update as is (a replay keeps its id). */
  push(update: InboundUpdate): InboundUpdate {
    this.#inbox.push(update);
    return update;
  }

  /** Queue a press of button `index` on message `ref` (its data read from the message as it shows now). */
  press(from: InboundSender, ref: string, label: string): InboundUpdate {
    const m = this.messages.find((x) => x.ref === ref);
    const button = m?.message.buttons.flat().find((b) => b.label === label);
    if (button === undefined) throw new Error(`message ${ref} shows no button ${JSON.stringify(label)}: ${JSON.stringify(m?.message.buttons.flat().map((b) => b.label))}`);
    return this.push({ kind: "press", updateId: `u${this.#update++}`, from, data: button.data, interactionId: `i${this.#update}`, messageRef: ref });
  }

  /** Queue a press carrying raw `data` (a forged or replayed button). */
  pressData(from: InboundSender, data: string): InboundUpdate {
    return this.push({ kind: "press", updateId: `u${this.#update++}`, from, data, interactionId: `i${this.#update}` });
  }

  /** Queue a typed message, as a reply to `replyTo` when given. */
  type(from: InboundSender, text: string, replyTo?: string): InboundUpdate {
    return this.push({ kind: "text", updateId: `u${this.#update++}`, from, text, ...(replyTo === undefined ? {} : { replyTo }) });
  }

  /** The newest message whose text contains `needle`. */
  find(needle: string): FakeMessage | undefined {
    return [...this.messages].reverse().find((m) => m.message.text.includes(needle));
  }
}
