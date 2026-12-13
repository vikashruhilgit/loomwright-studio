// D77 build 3: the Telegram Bot API, the few methods the gateway uses, over HTTPS with an injectable `fetch` (the
// tests stub it; nothing here opens a socket of its own). Outbound only: `getUpdates` long polling, never a webhook,
// so Studio needs no public URL (§8).
//
// The token is in every request's URL (`https://api.telegram.org/bot<token>/<method>`), so nothing here ever puts a URL,
// a request, a caught error or a response body in an error or a log. A failure is a `TelegramApiError` built from the
// method name, the HTTP status, Telegram's `error_code` and a clipped `description` (Telegram's own words about the
// call, which never carry the token), and nothing else.
//
// Text goes with no `parse_mode` and no `entities`, so no markup in a card is ever interpreted (§4.1); link previews
// are off, so a URL in a card makes Telegram fetch nothing.

/** The subset of `fetch` used: a POST with a JSON body, read back as JSON. */
export type TelegramFetch = (
  url: string,
  init: { readonly method: "POST"; readonly headers: Readonly<Record<string, string>>; readonly body: string; readonly signal?: AbortSignal },
) => Promise<{ readonly status: number; json(): Promise<unknown> }>;

export const TELEGRAM_API_ORIGIN = "https://api.telegram.org";

/** `getUpdates`' long-poll wait, in seconds (§8). */
export const LONG_POLL_SECONDS = 50;
/** A request other than the long poll gives up after this long. */
export const REQUEST_TIMEOUT_MS = 15_000;
/** Telegram's limit on `callback_data` (bytes) [T2]. */
export const MAX_CALLBACK_DATA_BYTES = 64;
/** Telegram's limit on an `answerCallbackQuery` text [T2]. */
export const MAX_CALLBACK_TEXT = 200;
/** Telegram's limit on a message's text [T4]. */
export const MAX_MESSAGE_TEXT = 4_096;

/** A Bot API call that failed: why, from the method and Telegram's answer only (never the URL, so never the token). */
export class TelegramApiError extends Error {
  readonly method: string;
  /** The HTTP status, or 0 when no answer arrived (unreachable, timed out, aborted). */
  readonly status: number;
  readonly errorCode: number | undefined;
  /** Telegram's `parameters.retry_after` on a 429, in seconds. */
  readonly retryAfter: number | undefined;

  constructor(method: string, status: number, description: string, errorCode?: number, retryAfter?: number) {
    super(`Telegram ${method} failed${status === 0 ? "" : ` (HTTP ${status})`}: ${description.slice(0, 200)}`);
    this.name = "TelegramApiError";
    this.method = method;
    this.status = status;
    this.errorCode = errorCode;
    this.retryAfter = retryAfter;
  }

  /** The token is wrong or revoked (401), or the bot was deleted (404 on every method). */
  get unauthorized(): boolean {
    return this.status === 401 || this.status === 404;
  }

  /** Another `getUpdates` or a webhook holds the bot (409) [T1]. */
  get conflict(): boolean {
    return this.status === 409;
  }
}

/** What `getMe` answers that the gateway keeps: the bot's id and @username (non-secret, shown on Integrations). */
export interface TelegramBot {
  readonly id: number;
  readonly username: string;
}

/** An `InlineKeyboardButton` with `callback_data` only, the one kind the gateway sends. */
export interface TelegramButton {
  readonly text: string;
  readonly callback_data: string;
}

export type TelegramReplyMarkup =
  | { readonly inline_keyboard: readonly (readonly TelegramButton[])[] }
  | { readonly force_reply: true; readonly input_field_placeholder?: string };

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** The Bot API over `fetch`, for the token `token()` returns now (read per call, so a new token is used at once). */
export class TelegramBotApi {
  readonly #token: () => string | undefined;
  readonly #fetch: TelegramFetch;

  constructor(token: () => string | undefined, fetchImpl: TelegramFetch) {
    this.#token = token;
    this.#fetch = fetchImpl;
  }

  /** Call `method` with `params`; resolves to its `result`. `signal` aborts it; otherwise it times out after `timeoutMs`. */
  async call(method: string, params: Readonly<Record<string, unknown>>, opts: { readonly signal?: AbortSignal; readonly timeoutMs?: number; readonly token?: string } = {}): Promise<unknown> {
    const token = opts.token ?? this.#token();
    if (token === undefined) throw new TelegramApiError(method, 0, "no bot token is stored");
    const timeout = AbortSignal.timeout(opts.timeoutMs ?? REQUEST_TIMEOUT_MS);
    const signal = opts.signal === undefined ? timeout : AbortSignal.any([opts.signal, timeout]);
    let status: number;
    let body: unknown;
    try {
      const res = await this.#fetch(`${TELEGRAM_API_ORIGIN}/bot${token}/${method}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(params), signal });
      status = res.status;
      body = await res.json().catch(() => undefined);
    } catch {
      // Deliberately drop the error: a fetch failure's message or cause can carry the URL, and so the token.
      throw new TelegramApiError(method, 0, signal.aborted ? "the request was aborted or timed out" : "Telegram could not be reached");
    }
    if (isRecord(body) && body.ok === true && "result" in body) return body.result;
    const description = isRecord(body) && typeof body.description === "string" ? body.description : "Telegram answered something unreadable";
    const code = isRecord(body) && typeof body.error_code === "number" ? body.error_code : undefined;
    const retry = isRecord(body) && isRecord(body.parameters) && typeof body.parameters.retry_after === "number" ? body.parameters.retry_after : undefined;
    throw new TelegramApiError(method, status, description.split(token).join("<token>"), code, retry);
  }

  /** `getMe`: the bot the token belongs to. `token` checks a token before it is stored. */
  async getMe(token?: string): Promise<TelegramBot> {
    const r = await this.call("getMe", {}, token === undefined ? {} : { token });
    if (!isRecord(r) || typeof r.id !== "number" || typeof r.username !== "string" || r.is_bot !== true) throw new TelegramApiError("getMe", 200, "the answer is not a bot");
    return { id: r.id, username: r.username };
  }

  /** `getUpdates` long poll from `offset` (every update below it is confirmed) [T1]. */
  async getUpdates(offset: number | undefined, signal: AbortSignal): Promise<unknown[]> {
    const params = { ...(offset === undefined ? {} : { offset }), timeout: LONG_POLL_SECONDS, allowed_updates: ["message", "callback_query"] };
    const r = await this.call("getUpdates", params, { signal, timeoutMs: (LONG_POLL_SECONDS + 15) * 1_000 });
    if (!Array.isArray(r)) throw new TelegramApiError("getUpdates", 200, "the answer is not a list");
    return r;
  }

  /** `sendMessage` with literal text; resolves to the new message's id. */
  async sendMessage(chatId: string, text: string, markup: TelegramReplyMarkup | undefined): Promise<number> {
    const r = await this.call("sendMessage", { chat_id: chatId, text, link_preview_options: { is_disabled: true }, ...(markup === undefined ? {} : { reply_markup: markup }) });
    if (!isRecord(r) || typeof r.message_id !== "number") throw new TelegramApiError("sendMessage", 200, "the answer names no message");
    return r.message_id;
  }

  /**
   * `editMessageText` with literal text and the inline keyboard (an empty one removes the buttons). "message is not
   * modified" is success: the message already shows exactly this.
   */
  async editMessageText(chatId: string, messageId: number, text: string, keyboard: readonly (readonly TelegramButton[])[]): Promise<void> {
    try {
      await this.call("editMessageText", { chat_id: chatId, message_id: messageId, text, link_preview_options: { is_disabled: true }, reply_markup: { inline_keyboard: keyboard } });
    } catch (err) {
      if (err instanceof TelegramApiError && err.status === 400 && /message is not modified/i.test(err.message)) return;
      throw err;
    }
  }

  /** `answerCallbackQuery`, with a short line or none [T2]. */
  async answerCallbackQuery(id: string, text: string | undefined): Promise<void> {
    await this.call("answerCallbackQuery", { callback_query_id: id, ...(text === undefined || text === "" ? {} : { text: text.slice(0, MAX_CALLBACK_TEXT) }) });
  }
}
