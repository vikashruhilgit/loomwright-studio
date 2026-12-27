// D77 build 3: the Telegram bot token's one home, the macOS Keychain (§8): service
// `loomwright-studio-gateway-telegram`, a fixed account label. Never the DB, never a file, never a log, never a
// session (no session gets a gateway token or tool).
//
// A BotFather token is `<bot id>:<secret>` [T6]. The Keychain writer (`securityCliKeychainWriter`) takes only
// `[A-Za-z0-9_.@-]` (no colon can reach `security -i`'s command line), and the secret part never holds a `.`, so the
// value is stored with its one `:` as `.` and read back the other way. Nothing here logs, and no error carries a value.
import type { KeychainDeleter, KeychainReader, KeychainWriter } from "../../auth/keychain.js";
import { words } from "../../host/words.js";

export const TELEGRAM_KEYCHAIN_SERVICE = "loomwright-studio-gateway-telegram";
/** The Keychain item's account label: a fixed constant, never a login or the OS user name. */
export const TELEGRAM_KEYCHAIN_ACCOUNT = "loomwright-studio";

/** A BotFather token's shape: the bot's numeric id, a colon, and the secret (35 characters today; a range, in case it grows). */
export const BOT_TOKEN = /^\d{5,20}:[A-Za-z0-9_-]{30,80}$/;

/** `token` as the Keychain value (`:` as `.`), or `undefined` when it is not a token's shape. */
export function encodeBotToken(token: string): string | undefined {
  return BOT_TOKEN.test(token) ? token.replace(":", ".") : undefined;
}

/** The token a Keychain value holds, or `undefined` when it is not one (never a throw, never an echo of the value). */
export function decodeBotToken(value: string): string | undefined {
  const token = value.replace(".", ":");
  return BOT_TOKEN.test(token) ? token : undefined;
}

export interface TelegramKeychain {
  readonly reader: KeychainReader;
  readonly writer: KeychainWriter;
  readonly deleter: KeychainDeleter;
}

/** The stored token, or `undefined` when none is stored (or the item is not a token). A Keychain failure throws `KeychainError`. */
export function readBotToken(keychain: TelegramKeychain): string | undefined {
  const value = keychain.reader.read(TELEGRAM_KEYCHAIN_SERVICE);
  return value === undefined ? undefined : decodeBotToken(value);
}

/**
 * Store `token`, replacing any stored one (delete, then add: the writer never overwrites), then read it back: a clean
 * `security -i` exit is no proof the item exists. Throws on a token of the wrong shape (a fixed sentence) or a Keychain
 * failure (`KeychainError`, built from the service and exit status only).
 */
export function storeBotToken(keychain: TelegramKeychain, token: string): void {
  const value = encodeBotToken(token);
  if (value === undefined) throw new RangeError("that is not a BotFather token");
  keychain.deleter.delete(TELEGRAM_KEYCHAIN_SERVICE);
  keychain.writer.add(TELEGRAM_KEYCHAIN_SERVICE, TELEGRAM_KEYCHAIN_ACCOUNT, value);
  if (readBotToken(keychain) !== token) throw new Error(`the ${words().keyStore} did not keep the token`);
}

/** Delete the stored token; `true` when one was deleted. */
export function deleteBotToken(keychain: TelegramKeychain): boolean {
  return keychain.deleter.delete(TELEGRAM_KEYCHAIN_SERVICE);
}
