// The `mcp_connections` table's read side (migration 20): the row type, the
// kinds an MCP connector can be, and the stored tool list. Reads only; the
// writes (connect, refresh, disconnect) are `connector.ts`'s, the one place
// that changes a row. It is a file of its own so `tools.ts` (which builds a
// session's proxy tools from a row) and `connector.ts` (which plans those
// tools when a connect completes) can both read a row without importing each
// other.
//
// A row never holds a secret: the connector's tokens live only in the
// Keychain item `loomwright-studio-mcp-<kind>` (`credential.ts`; a later
// account's ends with its slot).
//
// The `studio` CLI loads it through the integrations feature, so it imports
// only types, the connector kinds and the store: never the Agent SDK, the
// session manager or `kernel.ts` (`kernel/test/feature-seams.test.ts` pins the
// registry's module graph).
import { randomBytes } from "node:crypto";
import type { Store } from "../../store/store.js";
import { CONNECTOR_KINDS } from "../types.js";
import type { ConnectorKind, ConnectorStatus } from "../types.js";
import { GMAIL_OPTIONAL_PERMISSIONS } from "./gmail.js";

/** The MCP connector kinds (D38): every `ConnectorKind` but `github`. Derived from `CONNECTOR_KINDS`, so a new kind there is seen here. */
export type McpKind = Exclude<ConnectorKind, "github">;

/** Every `McpKind`, in `CONNECTOR_KINDS`' order. */
export const MCP_KINDS: readonly McpKind[] = Object.freeze(CONNECTOR_KINDS.filter((kind): kind is McpKind => kind !== "github"));

/**
 * One connection of a service (D226). `slot` is empty for a service's first account, and 8 random hex digits for a later
 * one, so it says nothing about whose it is.
 */
export interface McpAccount {
  readonly kind: McpKind;
  readonly slot: string;
}

/** Which connection a call is about: a kind alone is that service's first account. An `McpRow` is one too. */
export type McpTarget = McpKind | McpAccount;

/** A later account's `slot`. */
const SLOT = /^[0-9a-f]{8}$/;

/** `target` in full. Throws `RangeError` for a slot that is not one: it becomes part of a Keychain name. */
export function mcpAccount(target: McpTarget): McpAccount {
  if (typeof target === "string") return { kind: target, slot: "" };
  if (target.slot !== "" && !SLOT.test(target.slot)) throw new RangeError("not a connection's slot");
  return { kind: target.kind, slot: target.slot };
}

/** The MCP kinds that are ticket trackers (D38): `jira` and `clickup`. Slack (D75) is an MCP kind but not a tracker: it has no ticket poll tool. */
export type TrackerKind = Extract<McpKind, "jira" | "clickup">;

/** Every `TrackerKind`. */
export const TRACKER_KINDS: readonly TrackerKind[] = Object.freeze(["jira", "clickup"] as const);

/** Whether `value` is a tracker kind. */
export function isTrackerKind(value: unknown): value is TrackerKind {
  return typeof value === "string" && (TRACKER_KINDS as readonly string[]).includes(value);
}

/** Whether `value` is an MCP connector kind. */
export function isMcpKind(value: unknown): value is McpKind {
  return typeof value === "string" && (MCP_KINDS as readonly string[]).includes(value);
}

/**
 * The statuses whose credential is in use: a tool call may be made under them
 * and a poll that needs the connector may run. `expired`, `disconnected` and
 * `rejected` (and no row at all) are not.
 */
export const MCP_USABLE_STATUSES: readonly ConnectorStatus[] = Object.freeze(["connected", "expiring"] as const);

/** Whether a row in `status` has a credential in use. */
export function isUsableMcpStatus(status: string | null | undefined): boolean {
  return (MCP_USABLE_STATUSES as readonly (string | null | undefined)[]).includes(status);
}

/**
 * One server tool the kernel kept at connect, as `granted_tools` stores it.
 * `name` is the server's own name (untrusted text; the key of a grant),
 * `proxy` the name the kernel fixed for it (`tools.ts`), `read_only` whether
 * the server hinted `readOnlyHint: true` (read from this row, never from
 * session input), and `description` / `schema` the clipped, control-stripped
 * server text a proxy tool's description is made from (untrusted data).
 */
export interface McpStoredTool {
  readonly name: string;
  readonly proxy: string;
  readonly read_only: boolean;
  readonly description: string;
  readonly schema: string;
  /** The optional permission it was kept under (`GMAIL_OPTIONAL_PERMISSIONS`); absent for a tool that needs none, and from a sign-in made before it was recorded. */
  readonly permission?: string;
}

/** An `mcp_connections` row as SQLite returns it. */
export interface McpRow {
  readonly id: number;
  readonly kind: McpKind;
  /** Which of the kind's accounts this is (`McpAccount`). */
  readonly slot: string;
  readonly server_url: string | null;
  readonly status: ConnectorStatus;
  /** JSON text: the kept tools (`McpStoredTool[]`); null before the first connect. */
  readonly granted_tools: string | null;
  readonly token_expiry: string | null;
  /** The address of the account the sign-in is for, when the service names one (`account.ts`); kept until the owner disconnects. */
  readonly account_address: string | null;
  /** The account it was for until the owner disconnected it: only to say which one is gone. */
  readonly former_address: string | null;
}

const COLUMNS = "id, kind, slot, server_url, status, granted_tools, token_expiry, account_address, former_address";

/** The row of `target`, or `undefined`. */
export function mcpRow(store: Store, target: McpTarget): McpRow | undefined {
  const { kind, slot } = mcpAccount(target);
  return store.prepare<[string, string], McpRow>(`SELECT ${COLUMNS} FROM mcp_connections WHERE kind = ? AND slot = ?`).get(kind, slot);
}

/** Every MCP connector row (a row whose kind is not an MCP kind is never shown), by id. */
export function mcpRows(store: Store): McpRow[] {
  return store
    .prepare<[], McpRow>(`SELECT ${COLUMNS} FROM mcp_connections ORDER BY id`)
    .all()
    .filter((row) => isMcpKind(row.kind));
}

/**
 * The services an email account can be at (D320). Yahoo Mail is no MCP server, so it is no `McpKind`: its rows share the
 * table for their numbers and columns alone, and `mcpRow` and `mcpRows` never answer one. A Yahoo row always has a slot of
 * its own, so the empty slot, and with it the plain list of ticks, stays the first Gmail's.
 */
export type MailKind = "gmail" | "yahoo";
export interface MailAccount {
  readonly kind: MailKind;
  readonly slot: string;
}
export type MailRow = Omit<McpRow, "kind"> & { readonly kind: MailKind };

/** A mail service's name, for a sentence. A card from before there could be another is Gmail's. */
export const mailServiceName = (account: { readonly kind: string } | undefined): string => (account?.kind === "yahoo" ? "Yahoo Mail" : "Gmail");

/** Every email account's row, Gmail and Yahoo, by id. */
export function mailRows(store: Store): MailRow[] {
  return store.prepare<[], MailRow>(`SELECT ${COLUMNS} FROM mcp_connections WHERE kind = 'gmail' OR (kind = 'yahoo' AND slot <> '') ORDER BY id`).all();
}

/** The row of `account`, or `undefined`. */
export function mailRow(store: Store, account: MailAccount): MailRow | undefined {
  return mailRows(store).find((row) => row.kind === account.kind && row.slot === account.slot);
}

/** The email account for `address`, at either service, whatever its status and the letter case. */
export function mailAccountRow(store: Store, address: string): MailRow | undefined {
  return mailRows(store).find((row) => row.account_address?.toLowerCase() === address.toLowerCase());
}

/** What a Disconnect of `row` leaves connected, for the ticks it clears (`dropMailboxGrant`): every other email account's address, at either service. */
export function otherMailboxes(store: Store, row: MailAccount): { readonly isFirst: boolean; readonly others: readonly string[]; readonly first?: string } {
  const others = mailRows(store).filter((r) => !(r.kind === row.kind && r.slot === row.slot) && isSignedIn(r) && r.account_address !== null);
  const first = others.find((r) => r.slot === "")?.account_address;
  return { isFirst: row.slot === "", others: others.map((r) => r.account_address as string), ...(first === undefined || first === null ? {} : { first }) };
}

/** Whether a sign-in was made with `row` and not disconnected since; one that needs the owner is still theirs. */
export function isSignedIn(row: Pick<McpRow, "status"> | undefined): boolean {
  return isUsableMcpStatus(row?.status) || row?.status === "expired";
}

/** A `slot` for one more account. */
export const newSlot = (): string => randomBytes(4).toString("hex");

/** The later connection of `kind` whose setup was begun and never finished: there is one at a time. */
const begun = (rows: readonly McpRow[]): McpRow | undefined => rows.find((row) => row.slot !== "" && !isSignedIn(row) && row.former_address === null);

/** Where the setup of an account of `kind` that isn't connected yet is, or would be; `undefined` when none was begun beside the connected ones. */
export function setupAccount(store: Store, kind: McpKind): McpAccount | undefined {
  const rows = mcpRows(store).filter((row) => row.kind === kind);
  const row = begun(rows);
  if (row !== undefined) return { kind, slot: row.slot };
  return rows.some(isSignedIn) ? undefined : { kind, slot: "" };
}

/** The connection of `kind` for the account `address`, whatever its status and the letter case; `undefined` when none is. */
export function mcpAccountRow(store: Store, kind: McpKind, address: string): McpRow | undefined {
  return mcpRows(store).find((row) => row.kind === kind && row.account_address?.toLowerCase() === address.toLowerCase());
}

/** A stored entry's shape check: the four strings and the flag. */
function isStoredTool(value: unknown): value is McpStoredTool {
  if (typeof value !== "object" || value === null) return false;
  const o = value as Record<string, unknown>;
  return typeof o["name"] === "string" && typeof o["proxy"] === "string" && typeof o["read_only"] === "boolean" && typeof o["description"] === "string" && typeof o["schema"] === "string";
}

/** Kept under a permission that is no longer the one it needs (D251): the sign-in can't do it until it is made again. */
const isLapsed = (tool: McpStoredTool): boolean => GMAIL_OPTIONAL_PERMISSIONS.some((p) => tool.proxy === `kernel_${p.tool}` && tool.permission !== p.scope);

/**
 * The kept tools `granted_tools` holds that its sign-in can still carry out; an unreadable value, or an entry that is not
 * a stored tool, reads as no tool (fewer, never more).
 */
export function storedToolsOf(text: string | null): McpStoredTool[] {
  return keptToolsOf(text).filter((tool) => !isLapsed(tool));
}

/** The names of the kept tools that need the owner's sign-in once more. */
export const lapsedToolsOf = (text: string | null): string[] => keptToolsOf(text).filter(isLapsed).map((tool) => tool.name);

/** What the sign-in in `granted_tools` lacks to send an email (D251): `undefined` when it can. */
export type SendPermissionNeed = "permission_needed" | "permission_changed";
export function sendPermissionNeed(text: string | null): SendPermissionNeed | undefined {
  if (storedToolsOf(text).some((tool) => tool.name === "email_send")) return undefined;
  return lapsedToolsOf(text).includes("email_send") ? "permission_changed" : "permission_needed";
}

/** Why a card's own connection can't be used: it is gone, its address is connected anew elsewhere, or the card names none and which one it is for isn't certain. */
export type NoAccount = "gone" | "moved" | "unclear";

/**
 * The connection `card` is for, as it is now: its slot still holds its address. A card that names no connection was made
 * when only the first account could exist, so it has that one, only while no other mailbox is connected and the address is
 * the card's. Never another account in its place.
 */
export function emailCardAccount(store: Store, card: { readonly account?: unknown; readonly mailbox: string }): MailAccount | NoAccount {
  const connected = mailRows(store).filter((row) => row.status !== "disconnected");
  const holds = (row: { readonly account_address: string | null } | undefined): boolean => typeof row?.account_address === "string" && row.account_address.toLowerCase() === card.mailbox;
  const { account } = card;
  const lost: NoAccount = connected.some(holds) ? "moved" : "gone";
  if (account === undefined) {
    if (connected.length > 1 && lost === "moved") return "unclear";
    const only = connected.length === 1 ? connected[0] : undefined;
    return only?.slot === "" && holds(only) ? { kind: "gmail", slot: "" } : lost;
  }
  // A stored card is only read here, so an account that isn't one is no account.
  const named = account as Partial<MailAccount> | null;
  const own = connected.find((row) => row.kind === named?.kind && row.slot === named.slot);
  return own !== undefined && holds(own) ? { kind: own.kind, slot: own.slot } : lost;
}

function keptToolsOf(text: string | null): McpStoredTool[] {
  if (text === null) return [];
  try {
    const parsed: unknown = JSON.parse(text);
    return Array.isArray(parsed) ? parsed.filter(isStoredTool) : [];
  } catch {
    return [];
  }
}
