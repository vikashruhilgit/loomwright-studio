// Which account a sign-in was made with (D212): the `email` claim of the
// OpenID `id_token` the token endpoint answered beside the access token. A
// connector whose definition says `account: "id_token"` records it on its row
// (`mcp_connections.account_address`), so the owner can see which mailbox is
// connected and a reconnect to another one is noticed.
//
// The token came straight from the token endpoint over TLS, so its signature is
// not checked again (OpenID Connect Core 3.1.3.7, point 6); that it was made
// for this client by this authorization server is. The `id_token` itself is
// never kept: nothing but the address leaves this file, and a token that does
// not read as expected is no address, never a throw.
//
// The `studio` CLI loads it through the integrations feature, so it imports nothing.

/** The longest address kept (RFC 5321's path limit). */
const ADDRESS_MAX = 254;

/** One plain address: no space, control character, bracket or quote, one `@`. */
const ADDRESS = /^[^\s@<>"',;\\\p{C}]+@[^\s@<>"',;\\\p{C}]+$/u;

/** The one address in what the owner typed, or `undefined` when it is not one (never echoed). */
export function typedAddress(value: string): string | undefined {
  const address = value.trim();
  return address.length <= ADDRESS_MAX && ADDRESS.test(address) ? address : undefined;
}

/** `value` as an issuer to compare: with a scheme (Google also writes its own without one) and no trailing slash. */
function issuerOf(value: string): string {
  return (/^https?:\/\//.test(value) ? value : `https://${value}`).replace(/\/+$/, "");
}

/** The address in `idToken`, or `undefined` when it holds none, or was made for another client or by another server. */
export function accountAddressOf(idToken: string | undefined, clientId: string, authorizationServerUrl: string): string | undefined {
  if (idToken === undefined) return undefined;
  const parts = idToken.split(".");
  if (parts.length !== 3) return undefined;
  let claims: unknown;
  try {
    claims = JSON.parse(Buffer.from(parts[1] as string, "base64url").toString("utf8"));
  } catch {
    return undefined;
  }
  if (typeof claims !== "object" || claims === null || Array.isArray(claims)) return undefined;
  const { aud, iss, email, email_verified: verified } = claims as Record<string, unknown>;
  if (!(Array.isArray(aud) ? aud : [aud]).includes(clientId)) return undefined;
  if (typeof iss !== "string" || issuerOf(iss) !== issuerOf(authorizationServerUrl)) return undefined;
  if (typeof email !== "string" || verified === false || email.length > ADDRESS_MAX || !ADDRESS.test(email)) return undefined;
  return email;
}

/** Whether two recorded addresses are the same mailbox: letter case never makes a different one. */
export function sameAccount(a: string, b: string): boolean {
  return a.toLowerCase() === b.toLowerCase();
}

/**
 * Whether the address the owner typed is the mailbox `actual` names. Google ignores dots in a gmail.com name and answers
 * its own spelling, and googlemail.com is the same service, so neither difference is another account.
 */
export function sameMailbox(typed: string, actual: string): boolean {
  return mailboxKey(typed) === mailboxKey(actual);
}

function mailboxKey(address: string): string {
  const [name = "", domain = ""] = address.toLowerCase().split("@");
  return domain === "gmail.com" || domain === "googlemail.com" ? `${name.replaceAll(".", "")}@gmail.com` : `${name}@${domain}`;
}
