// D77 build 3: the Telegram channel adapter, behind the core's `GatewayAdapter` seam (`../types.ts`). Transport only:
// every rule (who may press, what a press means, two taps, Other, lane cards, Remote mode) is the core's, and this file
// only turns the core's literal messages into Bot API calls and Telegram's updates into the core's inbound shape.
//
// - **Outbound:** `sendMessage` / `editMessageText` with literal text (no `parse_mode`, no entities, no link
//   previews, §4.1), one `callback_data` button per row (`g1:<nonce>:<n>`, the core's, checked under Telegram's 64-byte
//   limit), and `force_reply` for a note or Other prompt. A press is answered with `answerCallbackQuery`.
// - **Inbound, by `getUpdates` long polling** (`timeout: 50`, `message` and `callback_query` only), never a webhook,
//   so Studio needs no public URL (§8). The poll runs in its own loop, one request in flight, started by the first
//   `receive()`: so a 50-second wait never holds up the gateway's pass, and `receive()` only hands over what arrived.
// - **Confirmed only after commit (§5):** an update handed to the core is confirmed to Telegram (by `offset` on the
//   next poll) only once the core calls `confirm`, after its step committed. The offset never passes an update the
//   core has not confirmed, so a kill loses nothing; a redelivery after a restart hits the core's claim on its
//   update id and does nothing twice. Updates of no kind the gateway reads are passed over (confirmed with the rest).
// - **The token** is read from the Keychain once, when first needed, and kept in this process's memory only
//   (`./token.ts`); `setToken` and `forgetToken` (the owner's Integrations acts) change both.
// - **Failure:** a poll that fails backs off (1 s doubling to 60 s); a revoked token (401) or another poller holding
//   the bot (409) waits longer and shows on Integrations (`state`). That is a connection retrying, never a decision
//   re-sent (D17).
import { securityCliKeychain, securityCliKeychainDeleter, securityCliKeychainWriter } from "../../auth/keychain.js";
import { EditRefusedError } from "../types.js";
import type { GatewayAdapter, InboundSender, InboundUpdate, RenderedMessage } from "../types.js";
import { MAX_CALLBACK_DATA_BYTES, TelegramApiError, TelegramBotApi } from "./bot-api.js";
import type { TelegramBot, TelegramButton, TelegramFetch } from "./bot-api.js";
import { BOT_TOKEN, deleteBotToken, readBotToken, storeBotToken } from "./token.js";
import type { TelegramKeychain } from "./token.js";

export const TELEGRAM_CHANNEL = "telegram";

/** Backoff after a failed poll: from this, doubling, up to `MAX_BACKOFF_MS`. */
export const MIN_BACKOFF_MS = 1_000;
export const MAX_BACKOFF_MS = 60_000;
/** Wait after Telegram refuses the token (401) or the bot is held elsewhere (409), before trying again. */
export const REFUSED_WAIT_MS = 300_000;
/** With no token stored, the Keychain is read again this often (a token set through `setToken` wakes it at once). */
export const NO_TOKEN_WAIT_MS = 300_000;
/** A poll that brought nothing new while updates wait for the core's confirm waits this long before the next. */
export const UNCONFIRMED_WAIT_MS = 1_000;

/** How the long poll stands, shown on Integrations. */
export type TelegramPollState = "idle" | "no_token" | "polling" | "unreachable" | "unauthorized" | "conflict" | "keychain_failed" | "stopped";

export interface TelegramAdapterDeps {
  /** Default: the global `fetch`. */
  readonly fetch?: TelegramFetch;
  /** Default: the `security` CLI. */
  readonly keychain?: TelegramKeychain;
  /** Waits `ms`, or less when `signal` aborts. Default: a timer. */
  readonly sleep?: (ms: number, signal: AbortSignal) => Promise<void>;
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const idOf = (v: unknown): string => (typeof v === "number" || typeof v === "string" ? String(v) : "");

function chatTypeOf(type: unknown): InboundSender["chatType"] {
  if (type === "private") return "private";
  if (type === "group" || type === "supergroup") return "group";
  if (type === "channel") return "channel";
  return "other";
}

/** One Telegram update in the core's shape, or `undefined` for a kind the gateway does not read. Pure. */
export function inboundOf(update: unknown): InboundUpdate | undefined {
  if (!isRecord(update) || typeof update.update_id !== "number") return undefined;
  const updateId = String(update.update_id);
  const q = update.callback_query;
  if (isRecord(q)) {
    const message = isRecord(q.message) ? q.message : undefined;
    const chat = message !== undefined && isRecord(message.chat) ? message.chat : undefined;
    const from: InboundSender = { userId: isRecord(q.from) ? idOf(q.from.id) : "", chatId: chat === undefined ? "" : idOf(chat.id), chatType: chat === undefined ? "other" : chatTypeOf(chat.type) };
    const messageRef = message === undefined ? "" : idOf(message.message_id);
    return { kind: "press", updateId, from, data: typeof q.data === "string" ? q.data : "", interactionId: idOf(q.id), ...(messageRef === "" ? {} : { messageRef }) };
  }
  const m = update.message;
  if (isRecord(m)) {
    const chat = isRecord(m.chat) ? m.chat : {};
    const from: InboundSender = { userId: isRecord(m.from) ? idOf(m.from.id) : "", chatId: idOf(chat.id), chatType: chatTypeOf(chat.type) };
    if (typeof m.text !== "string") return { kind: "unsupported", updateId, from };
    const replyTo = isRecord(m.reply_to_message) ? idOf(m.reply_to_message.message_id) : "";
    return { kind: "text", updateId, from, text: m.text, ...(replyTo === "" ? {} : { replyTo }) };
  }
  return undefined;
}

/** The core's buttons as an inline keyboard. Throws when a button's data would not fit Telegram's limit (fail closed). */
export function keyboardOf(message: RenderedMessage): TelegramButton[][] {
  return message.buttons.map((row) =>
    row.map((b) => {
      if (Buffer.byteLength(b.data, "utf8") > MAX_CALLBACK_DATA_BYTES) throw new RangeError("a button's data is over Telegram's 64-byte limit");
      return { text: b.label === "" ? "·" : b.label, callback_data: b.data };
    }),
  );
}

const defaultSleep = (ms: number, signal: AbortSignal): Promise<void> =>
  new Promise((resolve) => {
    if (signal.aborted) return resolve();
    const timer = setTimeout(done, ms);
    function done(): void {
      clearTimeout(timer);
      signal.removeEventListener("abort", done);
      resolve();
    }
    signal.addEventListener("abort", done, { once: true });
  });

export class TelegramAdapter implements GatewayAdapter {
  readonly channel = TELEGRAM_CHANNEL;
  readonly #api: TelegramBotApi;
  readonly #keychain: TelegramKeychain;
  readonly #sleep: (ms: number, signal: AbortSignal) => Promise<void>;
  /** The token in memory: `null` until the Keychain was read. */
  #token: string | undefined | null = null;
  #bot: TelegramBot | undefined;
  #state: TelegramPollState = "idle";
  #buffer: InboundUpdate[] = [];
  /** Update ids handed to the core and not confirmed yet: the offset never passes the lowest. */
  readonly #pending = new Set<number>();
  /** The highest update id seen: anything at or below it was handed over or passed over already. */
  #maxSeen: number | undefined;
  #loop: Promise<void> | undefined;
  #closed = false;
  /** Aborts the poll or the wait in flight (a new token, a forgotten one, the close). */
  #wake = new AbortController();
  #failures = 0;

  constructor(deps: TelegramAdapterDeps = {}) {
    this.#keychain = deps.keychain ?? { reader: securityCliKeychain(), writer: securityCliKeychainWriter(), deleter: securityCliKeychainDeleter() };
    const fetchImpl = deps.fetch ?? (globalThis.fetch as unknown as TelegramFetch);
    this.#api = new TelegramBotApi(() => this.#currentToken(), fetchImpl);
    this.#sleep = deps.sleep ?? defaultSleep;
  }

  // ---- The core's seam ----------------------------------------------------------------------------------------------

  async send(chatId: string, message: RenderedMessage): Promise<string> {
    const markup = message.forceReply === true ? { force_reply: true as const, input_field_placeholder: "Type your reply" } : message.buttons.length > 0 ? { inline_keyboard: keyboardOf(message) } : undefined;
    return String(await this.#api.sendMessage(chatId, message.text, markup));
  }

  async edit(chatId: string, ref: string, message: RenderedMessage): Promise<void> {
    const id = Number(ref);
    if (!Number.isSafeInteger(id)) throw new RangeError("not a Telegram message id");
    try {
      await this.#api.editMessageText(chatId, id, message.text, keyboardOf(message));
    } catch (err) {
      // A 400 is Telegram refusing this request as made ("message to edit not found", "message can't be edited"):
      // the same edit again fails the same way. A network failure, 429 or 5xx may pass later, so it stays retryable.
      if (err instanceof TelegramApiError && err.status === 400) throw new EditRefusedError(err.message);
      throw err;
    }
  }

  async ack(interactionId: string, text?: string): Promise<void> {
    if (interactionId === "") return;
    await this.#api.answerCallbackQuery(interactionId, text);
  }

  async receive(): Promise<readonly InboundUpdate[]> {
    if (this.#loop === undefined && !this.#closed) this.#loop = this.#run();
    const out = this.#buffer;
    this.#buffer = [];
    return out;
  }

  async confirm(updateId: string): Promise<void> {
    this.#pending.delete(Number(updateId));
  }

  close(): void {
    this.#closed = true;
    this.#state = "stopped";
    this.#wake.abort();
  }

  // ---- The owner's Integrations acts (the gateway's routes call these) -----------------------------------------------

  /** How the long poll stands now. */
  get state(): TelegramPollState {
    return this.#state;
  }

  /** Whether a token is stored (reads the Keychain the first time). A Keychain failure throws. */
  tokenStored(): boolean {
    return this.#currentTokenOrThrow() !== undefined;
  }

  /** The bot the stored token belongs to, asked of Telegram once and then kept; `undefined` with no token. */
  async bot(): Promise<TelegramBot | undefined> {
    if (this.#bot !== undefined) return this.#bot;
    if (this.#currentTokenOrThrow() === undefined) return undefined;
    this.#bot = await this.#api.getMe();
    return this.#bot;
  }

  /** The bot known so far, with no request. */
  get knownBot(): TelegramBot | undefined {
    return this.#bot;
  }

  /**
   * Check `token` with Telegram (`getMe`), then store it in the Keychain (replacing any), and poll with it from now.
   * Throws `RangeError` for a token of the wrong shape, `TelegramApiError` when Telegram refuses it, or a Keychain error.
   */
  async setToken(token: string): Promise<TelegramBot> {
    if (!BOT_TOKEN.test(token)) throw new RangeError("that is not a BotFather token");
    const bot = await this.#api.getMe(token);
    storeBotToken(this.#keychain, token);
    this.#token = token;
    this.#bot = bot;
    // Another bot's update ids are its own: start the offset afresh.
    this.#pending.clear();
    this.#maxSeen = undefined;
    this.#buffer = [];
    this.#failures = 0;
    this.#poke();
    return bot;
  }

  /** Delete the stored token and stop polling with it. `true` when one was deleted. */
  forgetToken(): boolean {
    const deleted = deleteBotToken(this.#keychain);
    this.#token = undefined;
    this.#bot = undefined;
    this.#pending.clear();
    this.#maxSeen = undefined;
    this.#buffer = [];
    this.#poke();
    return deleted;
  }

  /** Resolves once the poll loop has ended (after `close`). For tests. */
  async stopped(): Promise<void> {
    await this.#loop;
  }

  // ---- The poll loop -------------------------------------------------------------------------------------------------

  #currentTokenOrThrow(): string | undefined {
    if (this.#token === null) this.#token = readBotToken(this.#keychain);
    return this.#token;
  }

  #currentToken(): string | undefined {
    try {
      return this.#currentTokenOrThrow();
    } catch {
      return undefined;
    }
  }

  /** Wake the loop: end the poll or the wait in flight, so it starts again with the token as it is now. */
  #poke(): void {
    this.#wake.abort();
    this.#wake = new AbortController();
  }

  #offset(): number | undefined {
    if (this.#pending.size > 0) return Math.min(...this.#pending);
    return this.#maxSeen === undefined ? undefined : this.#maxSeen + 1;
  }

  async #run(): Promise<void> {
    while (!this.#closed) {
      const wake = this.#wake.signal;
      let token: string | undefined;
      try {
        token = this.#currentTokenOrThrow();
      } catch {
        this.#state = "keychain_failed";
        await this.#sleep(MAX_BACKOFF_MS, wake);
        this.#token = null;
        continue;
      }
      if (token === undefined) {
        this.#state = "no_token";
        await this.#sleep(NO_TOKEN_WAIT_MS, wake);
        if (this.#token === undefined && !wake.aborted) this.#token = null;
        continue;
      }
      // A token is in hand: the first long poll can take 50 s, and Integrations must not read "no token" meanwhile
      // (seen live on 2026-12-13, right after Save). An earlier failure's state stays until the poll answers.
      if (this.#state === "idle" || this.#state === "no_token" || this.#state === "keychain_failed") this.#state = "polling";
      let updates: unknown[];
      try {
        updates = await this.#api.getUpdates(this.#offset(), wake);
      } catch (err) {
        if (this.#closed || wake.aborted) continue;
        if (err instanceof TelegramApiError && err.unauthorized) {
          this.#state = "unauthorized";
          await this.#sleep(REFUSED_WAIT_MS, wake);
        } else if (err instanceof TelegramApiError && err.conflict) {
          this.#state = "conflict";
          await this.#sleep(REFUSED_WAIT_MS / 10, wake);
        } else {
          this.#state = "unreachable";
          this.#failures += 1;
          await this.#sleep(Math.min(MAX_BACKOFF_MS, MIN_BACKOFF_MS * 2 ** (this.#failures - 1)), wake);
        }
        continue;
      }
      if (wake.aborted) continue;
      this.#state = "polling";
      this.#failures = 0;
      let fresh = 0;
      for (const u of updates) {
        const id = isRecord(u) && typeof u.update_id === "number" && Number.isSafeInteger(u.update_id) ? u.update_id : undefined;
        if (id === undefined || (this.#maxSeen !== undefined && id <= this.#maxSeen)) continue;
        this.#maxSeen = id;
        fresh += 1;
        const inbound = inboundOf(u);
        if (inbound === undefined) continue;
        this.#pending.add(id);
        this.#buffer.push(inbound);
      }
      // Telegram answers at once while updates wait unconfirmed: don't ask again until the core had a moment.
      if (fresh === 0 && this.#pending.size > 0) await this.#sleep(UNCONFIRMED_WAIT_MS, wake);
    }
  }
}
