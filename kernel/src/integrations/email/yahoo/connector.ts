// Connecting a Yahoo mailbox (D320). Yahoo has no sign-in page a personal app may use, so the owner makes an app password
// there and types it into Studio. This file checks it, keeps it, and forgets it:
//
//   connect      sign in once with it, and only then keep it. A password Yahoo refuses is nowhere afterwards.
//   disconnect   delete it from this computer. Only the owner can delete it at Yahoo, so the row keeps the address until they
//                say they did (`forget`), and the app reminds them.
//   expire       Yahoo said the password is not accepted: the row waits for a new one, and the ticks stay.
//
// The password is in one Keychain item per mailbox, named by the row's slot and never by the address, with the address it is
// for inside: a password can't be used for another mailbox than its own. It is in no row, event, notification, log line or
// error. Rows share `mcp_connections` (`../../mcp/rows.ts`, `MailKind`).
import { host } from "../../../host/current.js";
import { words } from "../../../host/words.js";
import type { KeychainDeleter, KeychainReader, KeychainWriter } from "../../../auth/keychain.js";
import { NO_REF, appendEvent } from "../../../loop/internal.js";
import { recordNotification } from "../../../notifications/record.js";
import type { Store } from "../../../store/store.js";
import { swapKeychain } from "../../mcp/credential.js";
import { isSignedIn, isUsableMcpStatus, mailAccountRow, mailRow, mailRows, newSlot } from "../../mcp/rows.js";
import type { MailAccount, MailRow } from "../../mcp/rows.js";
import { EmailServiceError } from "../gmail.js";
import type { EmailService } from "../gmail.js";
import { forgetPlaces, withMailbox } from "./mailbox.js";
import { PLAIN_ADDRESS, YAHOO_SERVERS } from "./servers.js";
import type { YahooLogin } from "./servers.js";
import { yahooService } from "./service.js";
import type { YahooDeps } from "./service.js";

export type YahooErrorCode = "address_invalid" | "country_not_supported" | "password_invalid" | "already_connected" | "address_changed" | "password_refused" | "yahoo_refused" | "yahoo_unreachable" | "yahoo_unsupported" | "credential_failed" | "keychain_failed" | "no_connector";
export interface YahooFailure {
  readonly ok: false;
  readonly error: YahooErrorCode;
  readonly message: string;
}

const MESSAGES: Readonly<Record<YahooErrorCode, string>> = Object.freeze({
  address_invalid: "that is not a whole email address",
  country_not_supported: "Yahoo Japan is a separate service that Studio can't connect",
  password_invalid: "that does not look like an app password",
  already_connected: "that account is already connected; nothing changed",
  address_changed: "that is another address than this account's; nothing changed",
  password_refused: "Yahoo did not accept that password; nothing was saved",
  yahoo_refused: "Yahoo did not let Studio sign in just now, and did not say the password is wrong; nothing was saved",
  yahoo_unreachable: "Yahoo's mail server could not be reached; nothing was saved",
  yahoo_unsupported: "Yahoo's mail server does not offer what Studio needs to find old email; nothing was saved",
  get credential_failed() {
    return `the password could not be stored in the ${words().keyStore}`;
  },
  get keychain_failed() {
    return `the ${words().keyStore} item could not be changed; nothing else changed`;
  },
  no_connector: "that mailbox is not connected",
});
const failure = (error: YahooErrorCode): YahooFailure => ({ ok: false, error, message: MESSAGES[error] });

/** The Keychain item for the mailbox in `slot`. */
export function yahooKeychainService(slot: string): string {
  if (!/^[0-9a-f]{8}$/.test(slot)) throw new RangeError("not a mailbox's slot");
  return `loomwright-studio-mail-yahoo-${slot}`;
}
const PREFIX = "v1.";
const encode = ({ address, password }: YahooLogin): string => `${PREFIX}${Buffer.from(JSON.stringify([address, password]), "utf8").toString("base64url")}`;
function decode(value: string | undefined): YahooLogin | undefined {
  if (value === undefined || !value.startsWith(PREFIX)) return undefined;
  try {
    const parsed: unknown = JSON.parse(Buffer.from(value.slice(PREFIX.length), "base64url").toString("utf8"));
    if (Array.isArray(parsed) && parsed.length === 2 && parsed.every((v) => typeof v === "string" && v !== "")) return { address: parsed[0] as string, password: parsed[1] as string };
  } catch {
    // Not one of ours.
  }
  return undefined;
}

/** What the owner typed as the app password. Yahoo shows it in groups of four, so spaces are taken out. No shape is assumed beyond that. */
const typedPassword = (value: string): string | undefined => {
  const password = value.replace(/\s+/g, "");
  return /^[\x21-\x7e]{8,128}$/.test(password) ? password : undefined;
};

export interface YahooConnectorDeps extends YahooDeps {
  readonly keychain?: KeychainReader;
  readonly writer?: KeychainWriter;
  readonly deleter?: KeychainDeleter;
}

/** What an opened mailbox needs of the outside. */
export interface YahooOpenDeps extends YahooDeps {
  readonly keychain?: KeychainReader | undefined;
}

function setRow(store: Store, id: number, status: MailRow["status"], address: string | null, former: string | null, at: string): MailRow {
  store.prepare("UPDATE mcp_connections SET status = ?, account_address = ?, former_address = ? WHERE id = ? AND kind = 'yahoo'").run(status, address, former, id);
  const row = mailRows(store).find((r) => r.id === id) as MailRow;
  appendEvent(store, "connector_status", NO_REF, { connector_id: row.id, kind: "yahoo", status }, at);
  return row;
}

/** Yahoo no longer takes the password `used`: the row waits for a new one, once, and the owner is told. Nothing changes when another password was saved since. */
function expire(store: Store, account: MailAccount, used: YahooLogin, keychain: () => KeychainReader, now: Date): void {
  try {
    if (decode(keychain().read(yahooKeychainService(account.slot)))?.password !== used.password) return;
    store.transaction(() => {
      const row = mailRow(store, account);
      if (row === undefined || !isUsableMcpStatus(row.status)) return;
      setRow(store, row.id, "expired", row.account_address, null, now.toISOString());
      recordNotification(
        store,
        { source: `kernel:mcp_connector_expired_yahoo:${row.id}`, title: `Yahoo Mail needs you: ${row.account_address ?? ""}`.slice(0, 200), body: "Yahoo no longer accepts Studio's password for this account. Make a new one at Yahoo and paste it in Integrations. Until then nobody can use this mailbox." },
        now,
      );
    });
  } catch {
    // The next call finds the same answer.
  }
}

/**
 * The way into a connected Yahoo mailbox. Refusals are `signInOf`'s: a fixed code and kernel words. A call that Yahoo answers
 * with "this password is not accepted" also ends the sign-in (`expire`).
 */
export function openYahoo(store: Store, account: MailAccount, deps: YahooOpenDeps, now: () => Date): { readonly mail: EmailService; readonly mailbox: string } {
  const row = account.kind === "yahoo" ? mailRow(store, account) : undefined;
  if (row === undefined || !isSignedIn(row) || row.account_address === null) throw new Error("connector_missing: that mailbox is not connected; the owner can connect it in Integrations");
  if (!isUsableMcpStatus(row.status)) throw new Error("connector_expired: Yahoo no longer accepts the password for that mailbox; the owner can paste a new one in Integrations");
  const reader = (): KeychainReader => deps.keychain ?? host().secrets;
  let login: YahooLogin | undefined;
  try {
    login = decode(reader().read(yahooKeychainService(row.slot)));
  } catch {
    throw new Error(`keychain_failed: the mailbox's password could not be read from the ${words().keyStore}`);
  }
  if (login === undefined || login.address.toLowerCase() !== row.account_address.toLowerCase()) throw new Error(`keychain_failed: the mailbox's password is not in the ${words().keyStore}; the owner can paste a new one in Integrations`);
  const used = login;
  const stillConnected = (): boolean => {
    try {
      const at = mailRow(store, account);
      return at !== undefined && isUsableMcpStatus(at.status) && at.account_address?.toLowerCase() === used.address.toLowerCase() && decode(reader().read(yahooKeychainService(row.slot)))?.password === used.password;
    } catch {
      return false;
    }
  };
  const mail = yahooService(store, used, { now, ...deps, stillConnected });
  const told = async <T>(work: Promise<T>): Promise<T> => {
    try {
      return await work;
    } catch (err) {
      if (err instanceof EmailServiceError && err.code === "unauthorized") expire(store, row, used, reader, now());
      throw err;
    }
  };
  return {
    mailbox: row.account_address.toLowerCase(),
    mail: {
      search: (query, limit) => told(mail.search(query, limit)),
      readConversation: (id) => told(mail.readConversation(id)),
      readMessage: (id) => told(mail.readMessage(id)),
      createDraft: (fields, replyTo) => told(mail.createDraft(fields, replyTo)),
      changeDraft: (id, fields) => told(mail.changeDraft(id, fields)),
      readDraft: (id) => told(mail.readDraft(id)),
      sendDraft: (id, answer, always, approved) => mail.sendDraft(id, answer, always, approved),
      wasSent: (id) => told(mail.wasSent?.(id) ?? Promise.resolve(false)),
      tidy: (id) => told(mail.tidy?.(id) ?? Promise.resolve()),
    },
  };
}

export interface YahooConnector {
  /** Check `password` for `address`, or for the account in row `connection`, and keep it. */
  connect(store: Store, asked: { readonly address?: string | undefined; readonly password: string; readonly connection?: number | undefined }, now: () => Date): Promise<{ readonly ok: true; readonly row: MailRow; readonly renewed: boolean } | YahooFailure>;
  disconnect(store: Store, connection: number, now: () => Date): Promise<{ readonly ok: true; readonly row: MailRow } | YahooFailure>;
  /** The owner says the password is deleted at Yahoo: the address is dropped. */
  forget(store: Store, connection: number, now: () => Date): Promise<{ readonly ok: true } | YahooFailure>;
}

export function createYahooConnector(deps: YahooConnectorDeps = {}): YahooConnector {
  let queue: Promise<unknown> = Promise.resolve();
  /** One change at a time: two connects can't each find the address free. */
  const exclusive = <T>(work: () => Promise<T>): Promise<T> => {
    const next = queue.then(work, work);
    queue = next.catch(() => undefined);
    return next;
  };
  const secrets = { reader: (): KeychainReader => deps.keychain ?? host().secrets, writer: (): KeychainWriter => deps.writer ?? host().secrets, deleter: (): KeychainDeleter => deps.deleter ?? host().secrets };
  const yahooRow = (store: Store, id: number): MailRow | undefined => mailRows(store).find((r) => r.kind === "yahoo" && r.id === id);

  return {
    connect: (store, asked, now) =>
      exclusive(async () => {
        const named = asked.connection === undefined ? undefined : yahooRow(store, asked.connection);
        if (asked.connection !== undefined && (named === undefined || !isSignedIn(named))) return failure("no_connector");
        const address = (asked.address ?? named?.account_address ?? "").trim();
        if (address.length > 254 || !PLAIN_ADDRESS.test(address)) return failure("address_invalid");
        if (named !== undefined && named.account_address?.toLowerCase() !== address.toLowerCase()) return failure("address_changed");
        if (/@(?:[a-z0-9-]+\.)*yahoo\.(?:co\.jp|jp)$|@ymail\.ne\.jp$/i.test(address)) return failure("country_not_supported");
        const held = mailAccountRow(store, address);
        if (named === undefined && held !== undefined && !(held.kind === "yahoo" && held.status === "expired")) return failure("already_connected");
        const password = typedPassword(asked.password);
        if (password === undefined) return failure("password_invalid");
        const login: YahooLogin = { address: named?.account_address ?? held?.account_address ?? address, password };
        try {
          // Signs in and lists the folders. No email is opened.
          await withMailbox(login, deps.servers ?? YAHOO_SERVERS, async (m) => void (await m.folders()), deps.times);
        } catch (err) {
          const code = err instanceof EmailServiceError ? err.code : "protocol";
          return failure(code === "unauthorized" ? "password_refused" : code === "refused" ? "yahoo_refused" : code === "protocol" ? "yahoo_unsupported" : "yahoo_unreachable");
        }
        // The sign-in took a while: Gmail may have connected the same address meanwhile.
        const meanwhile = mailAccountRow(store, address);
        if (meanwhile !== undefined && meanwhile.kind !== "yahoo") return failure("already_connected");
        const before = named ?? held ?? mailRows(store).find((r) => r.kind === "yahoo" && !isSignedIn(r) && r.former_address?.toLowerCase() === address.toLowerCase());
        const slot = before?.slot ?? newSlot();
        const service = yahooKeychainService(slot);
        let previous: string | undefined;
        try {
          previous = secrets.reader().read(service);
        } catch {
          // There is none, or it can't be read: then there is nothing to put back.
        }
        const outcome = swapKeychain(secrets, service, encode(login), previous);
        const at = now().toISOString();
        if (outcome !== "stored") {
          if (outcome === "lost" && before !== undefined && isUsableMcpStatus(before.status)) store.transaction(() => setRow(store, before.id, "expired", before.account_address, null, at));
          return failure("credential_failed");
        }
        try {
          const row = store.transaction(() => {
            const id = before?.id ?? Number(store.prepare("INSERT INTO mcp_connections (kind, slot, status) VALUES ('yahoo', ?, 'disconnected')").run(slot).lastInsertRowid);
            return setRow(store, id, "connected", login.address, null, at);
          });
          return { ok: true, row, renewed: before !== undefined && isSignedIn(before) };
        } catch {
          // The row could not be written: no password stays in the Keychain without one.
          if (before === undefined || !isSignedIn(before)) secrets.deleter().delete(service);
          return failure("credential_failed");
        }
      }),
    disconnect: (store, connection, now) =>
      exclusive(async () => {
        const row = yahooRow(store, connection);
        if (row === undefined || !isSignedIn(row)) return failure("no_connector");
        try {
          secrets.deleter().delete(yahooKeychainService(row.slot));
        } catch {
          return failure("keychain_failed");
        }
        if (row.account_address !== null) forgetPlaces(row.account_address);
        return { ok: true, row: store.transaction(() => setRow(store, row.id, "disconnected", null, row.account_address, now().toISOString())) };
      }),
    forget: (store, connection, now) =>
      exclusive(async () => {
        const row = yahooRow(store, connection);
        if (row === undefined || isSignedIn(row)) return failure("no_connector");
        store.transaction(() => setRow(store, row.id, "disconnected", null, null, now().toISOString()));
        return { ok: true };
      }),
  };
}
