// The link to one Gmail account in Integrations (D226), `#/integrations/gmail/<number>`: the number is the connection's row,
// never its address. A notice, an approval card and an address in chat use it.
import type { ConnectorsResponse } from "../../api/contract";

/** Google Calendar in Integrations (D265): there is one, so its link names no account. */
export const CALENDAR_HASH = "#/integrations/google-calendar";

const ACCOUNT_ROUTE = /^#\/integrations\/gmail\/([1-9][0-9]{0,15})$/;

export function gmailAccountHash(id: number): string {
  return `#/integrations/gmail/${id}`;
}

/** The account a route names, or `undefined`. */
export function gmailAccountFromHash(hash: string): number | undefined {
  const match = ACCOUNT_ROUTE.exec(hash);
  const id = match === null ? Number.NaN : Number(match[1]);
  return Number.isSafeInteger(id) ? id : undefined;
}

const NONE: ReadonlyMap<string, string> = new Map();

/**
 * Where each address Studio knows links to, by the address in lower case: the accounts connected now, and those that were
 * (their link says so). Empty while there is only ever one account, when the address says nothing the owner must look up.
 */
export function gmailAddressLinks(answer: ConnectorsResponse | undefined): ReadonlyMap<string, string> {
  const now = (answer?.mcp_connections ?? []).filter((row) => row.kind === "gmail" && row.status !== "disconnected" && row.status !== "rejected");
  const links = new Map<string, string>();
  for (const { id, account_address: address } of [...(answer?.mcp_former ?? []).filter((account) => account.kind === "gmail"), ...now]) {
    if (id !== undefined && typeof address === "string") links.set(address.toLowerCase(), gmailAccountHash(id));
  }
  return links.size > 1 ? links : NONE;
}
