// D77 build 3: Telegram's setup routes on Integrations (the owner's, on the loopback API with the bearer token; every
// write is refused to a kernel-started session by `isGatewayWrite`, so no session can pair a chat or set a token).
//
//   GET  /gateway/telegram             {telegram}: whether a token is stored, the bot's @username, paired or not, the
//                                      text mode, the channel's status, how the long poll stands, and when a pending
//                                      pairing code expires. Never the token, never the pinned ids.
//   POST /gateway/telegram/token       {token}: check it with Telegram (`getMe`), then keep it in the Keychain only
//                                      (replacing any). Never echoed, logged or stored anywhere else.
//   POST /gateway/telegram/pair        {}: a one-time code good for 10 minutes, and the `t.me/<bot>?start=<code>` link
//                                      that sends it. The first `/start <code>` from a private chat pins that account.
//   POST /gateway/telegram/unpair      {}: forget the pinned account and chat (the token stays).
//   POST /gateway/telegram/disconnect  {}: delete the token from the Keychain and forget the pin.
//   PUT  /gateway/telegram/text-mode   {text_mode: "full" | "brief"}: C8, set per channel (full by default).
//
// Every failure is a typed answer, never a throw, so the API's `route_failed` event (which keeps a clipped error
// message) is never written here and can never carry the token.
import { KeychainError } from "../../auth/keychain.js";
import type { ContributedRoute, ContributedRouteRequest, ContributedRouteResponse } from "../../features/contribution.js";
import { NO_REF, appendEvent } from "../../loop/internal.js";
import { gatewayAdapterOf } from "../gateway.js";
import { getChannel, setTextMode, unpinChannel } from "../ledger.js";
import { cancelPairing, pairingPendingUntil, startPairing } from "../pairing.js";
import { TelegramAdapter, TELEGRAM_CHANNEL } from "./adapter.js";
import { TelegramApiError } from "./bot-api.js";
import { words } from "../../host/words.js";

type Answer = ContributedRouteResponse;

const fail = (status: number, error: string, message: string): Answer => ({ status, body: { error, message } });

function adapterOf(req: ContributedRouteRequest): TelegramAdapter | undefined {
  const a = gatewayAdapterOf(req.store, TELEGRAM_CHANNEL);
  return a instanceof TelegramAdapter ? a : undefined;
}

const NO_ADAPTER = fail(404, "no_channel", "this kernel has no Telegram channel built in");

/** Whether `body` is exactly `{}` or absent. */
const emptyBody = (body: unknown): boolean => body === undefined || (typeof body === "object" && body !== null && !Array.isArray(body) && Object.keys(body).length === 0);

/** The channel as Integrations shows it. Reads the Keychain (whether a token is stored); asks Telegram nothing. */
function viewOf(req: ContributedRouteRequest, adapter: TelegramAdapter): Answer {
  let stored: boolean | null;
  try {
    stored = adapter.tokenStored();
  } catch {
    stored = null;
  }
  const row = getChannel(req.store, TELEGRAM_CHANNEL);
  return {
    status: 200,
    body: {
      telegram: {
        token_stored: stored,
        bot_username: adapter.knownBot?.username ?? null,
        paired: row !== undefined && row.owner_user !== null && row.owner_chat !== null,
        paired_at: row?.paired_at ?? null,
        text_mode: row?.text_mode ?? "full",
        status: row?.status ?? null,
        poll: adapter.state,
        pairing_until: pairingPendingUntil(req.store, TELEGRAM_CHANNEL, req.now()) ?? null,
      },
    },
  };
}

/** A failure of a Telegram or Keychain step as a typed answer, from its kind only (never its message's request). */
function failureOf(err: unknown): Answer {
  if (err instanceof RangeError) return fail(400, "invalid_input", "that is not a BotFather token: it looks like 123456789:AAE… (copy it whole from @BotFather)");
  if (err instanceof KeychainError) return fail(500, "keychain_failed", `the ${words().keyStore} could not keep the token`);
  if (err instanceof TelegramApiError) {
    if (err.unauthorized) return fail(422, "token_refused", "Telegram refused this token: check it in @BotFather (/token), or make a new one");
    return fail(502, "telegram_unreachable", "Telegram could not be reached, or answered something unreadable: try again");
  }
  return fail(500, "channel_failed", "the token could not be stored");
}

async function getView(req: ContributedRouteRequest): Promise<Answer> {
  const adapter = adapterOf(req);
  if (adapter === undefined) return NO_ADAPTER;
  // The @username shown is Telegram's own answer; asked once, then kept in memory.
  if (adapter.knownBot === undefined) await adapter.bot().catch(() => undefined);
  return viewOf(req, adapter);
}

async function postToken(req: ContributedRouteRequest): Promise<Answer> {
  const adapter = adapterOf(req);
  if (adapter === undefined) return NO_ADAPTER;
  const b = req.body;
  const token = typeof b === "object" && b !== null && !Array.isArray(b) && Object.keys(b).length === 1 ? (b as { token?: unknown }).token : undefined;
  if (typeof token !== "string") return fail(400, "invalid_input", "the body is exactly {token}");
  try {
    await adapter.setToken(token.trim());
  } catch (err) {
    return failureOf(err);
  }
  appendEvent(req.store, "gateway_token_set", NO_REF, { channel: TELEGRAM_CHANNEL }, req.now().toISOString());
  return viewOf(req, adapter);
}

async function postPair(req: ContributedRouteRequest): Promise<Answer> {
  const adapter = adapterOf(req);
  if (adapter === undefined) return NO_ADAPTER;
  if (!emptyBody(req.body)) return fail(400, "invalid_input", "the body is {}");
  let username: string | undefined;
  try {
    username = (await adapter.bot())?.username;
  } catch (err) {
    return failureOf(err);
  }
  if (username === undefined) return fail(409, "no_token", "paste the bot's token first");
  const { code, expires_at } = startPairing(req.store, TELEGRAM_CHANNEL, req.now());
  appendEvent(req.store, "gateway_pairing_started", NO_REF, { channel: TELEGRAM_CHANNEL, expires_at }, req.now().toISOString());
  const view = viewOf(req, adapter).body as Record<string, unknown>;
  return { status: 200, body: { ...view, pairing: { code, link: `https://t.me/${username}?start=${code}`, expires_at } } };
}

async function postUnpair(req: ContributedRouteRequest): Promise<Answer> {
  const adapter = adapterOf(req);
  if (adapter === undefined) return NO_ADAPTER;
  if (!emptyBody(req.body)) return fail(400, "invalid_input", "the body is {}");
  cancelPairing(req.store, TELEGRAM_CHANNEL);
  unpinChannel(req.store, TELEGRAM_CHANNEL, false, req.now());
  return viewOf(req, adapter);
}

async function postDisconnect(req: ContributedRouteRequest): Promise<Answer> {
  const adapter = adapterOf(req);
  if (adapter === undefined) return NO_ADAPTER;
  if (!emptyBody(req.body)) return fail(400, "invalid_input", "the body is {}");
  cancelPairing(req.store, TELEGRAM_CHANNEL);
  unpinChannel(req.store, TELEGRAM_CHANNEL, true, req.now());
  try {
    adapter.forgetToken();
  } catch {
    return fail(500, "keychain_failed", `the ${words().keyStore} could not delete the token: the chat is unpaired, so nothing from it is accepted`);
  }
  appendEvent(req.store, "gateway_token_deleted", NO_REF, { channel: TELEGRAM_CHANNEL }, req.now().toISOString());
  return viewOf(req, adapter);
}

async function putTextMode(req: ContributedRouteRequest): Promise<Answer> {
  const adapter = adapterOf(req);
  if (adapter === undefined) return NO_ADAPTER;
  const b = req.body;
  const mode = typeof b === "object" && b !== null && !Array.isArray(b) && Object.keys(b).length === 1 ? (b as { text_mode?: unknown }).text_mode : undefined;
  if (mode !== "full" && mode !== "brief") return fail(400, "invalid_input", "the body is exactly {text_mode: \"full\" | \"brief\"}");
  if (getChannel(req.store, TELEGRAM_CHANNEL) === undefined) return fail(409, "not_paired", "pair a chat first");
  setTextMode(req.store, TELEGRAM_CHANNEL, mode, req.now());
  return viewOf(req, adapter);
}

export const telegramRoutes: readonly ContributedRoute[] = Object.freeze([
  { method: "GET", path: "/gateway/telegram", handler: getView },
  { method: "POST", path: "/gateway/telegram/token", handler: postToken },
  { method: "POST", path: "/gateway/telegram/pair", handler: postPair },
  { method: "POST", path: "/gateway/telegram/unpair", handler: postUnpair },
  { method: "POST", path: "/gateway/telegram/disconnect", handler: postDisconnect },
  { method: "PUT", path: "/gateway/telegram/text-mode", handler: putTextMode },
]);
