// A Yahoo mailbox as `GET /connectors` lists it, beside the MCP connections and in their shape (D320), so the app reads one
// list of accounts. Every email action is offered: an app password can do them all, and Studio alone keeps the limits.
import type { Store } from "../../../store/store.js";
import { EMAIL_ACTIONS } from "../../mcp/gmail.js";
import type { McpConnectionView, McpFormerAccountView } from "../../mcp/connector.js";
import { isSignedIn, mailRows } from "../../mcp/rows.js";
import type { MailRow } from "../../mcp/rows.js";
import { trackerCapabilities } from "../../mcp/trackers.js";

export type YahooConnectionView = Omit<McpConnectionView, "kind"> & { readonly kind: "yahoo" };

export function mailConnectionView(row: MailRow): YahooConnectionView {
  const actions = EMAIL_ACTIONS.map((a) => a.action);
  const words = trackerCapabilities("gmail", actions);
  return { id: row.id, kind: "yahoo", server_url: null, status: row.status, granted_tools: actions, capabilities: words?.capabilities ?? null, other_tools: words?.other_tools ?? null, can_ask: [], token_expiry: null, account_address: row.account_address, first: false };
}

export const listYahooConnections = (store: Store): YahooConnectionView[] => mailRows(store).filter((r) => r.kind === "yahoo" && isSignedIn(r)).map(mailConnectionView);

/** The mailboxes disconnected here whose password the owner has not yet said is deleted at Yahoo. */
export const listFormerYahoo = (store: Store): (Omit<McpFormerAccountView, "kind"> & { readonly kind: "yahoo" })[] =>
  mailRows(store).flatMap((r) => (r.kind === "yahoo" && !isSignedIn(r) && r.former_address !== null ? [{ id: r.id, kind: "yahoo" as const, account_address: r.former_address }] : []));
