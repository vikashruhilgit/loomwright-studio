// The owner's routes for a Yahoo mailbox (D320), on the loopback API (bearer token, like every route):
//
//   POST /connectors/yahoo/connect           {address, password} or {connection, password}: {connection, renewed}
//   POST /connectors/yahoo/disconnect        {connection}: {connection, grants}. The ticks go first (D205)
//   POST /connectors/yahoo/password-deleted  {connection}: the owner deleted the password at Yahoo: {forgotten: true}
//
// The password is in the request's body alone: no answer, event or error repeats it, and a handler catches everything, so
// the API's `route_failed` event is never written for these.
import { clearConnectorGrants } from "../../../agents/settings-write.js";
import { emptyConsolePart } from "../../../console/types.js";
import type { ContributedRoute, ContributedRouteRequest, ContributedRouteResponse } from "../../../features/contribution.js";
import { isSignedIn, mailRows, otherMailboxes } from "../../mcp/rows.js";
import type { IntegrationsPart } from "../../types.js";
import { createYahooConnector } from "./connector.js";
import type { YahooConnector, YahooErrorCode, YahooFailure } from "./connector.js";
import { mailConnectionView } from "./view.js";

const STATUS: Readonly<Record<YahooErrorCode, number>> = Object.freeze({
  address_invalid: 422,
  country_not_supported: 422,
  password_invalid: 422,
  already_connected: 409,
  address_changed: 409,
  password_refused: 409,
  yahoo_refused: 502,
  yahoo_unreachable: 502,
  yahoo_unsupported: 502,
  credential_failed: 500,
  keychain_failed: 500,
  no_connector: 404,
});
const failed = (f: YahooFailure): ContributedRouteResponse => ({ status: STATUS[f.error], body: { error: f.error, message: f.message } });
const invalid = (message: string): ContributedRouteResponse => ({ status: 400, body: { error: "invalid_body", message } });

async function total(fn: () => Promise<ContributedRouteResponse>): Promise<ContributedRouteResponse> {
  try {
    return await fn();
  } catch {
    return { status: 500, body: { error: "connector_failed", message: "the connector could not answer" } };
  }
}

/** The body's fields, only when they are ones of `keys` and of the right type. */
function fields(body: unknown, keys: readonly string[]): { readonly address?: string; readonly password?: string; readonly connection?: number } | undefined {
  if (typeof body !== "object" || body === null || Array.isArray(body)) return undefined;
  for (const [key, value] of Object.entries(body)) {
    if (!keys.includes(key)) return undefined;
    if (key === "connection" ? !(typeof value === "number" && Number.isSafeInteger(value) && value > 0) : typeof value !== "string") return undefined;
  }
  return body;
}

export function yahooRoutes(connector: YahooConnector): readonly ContributedRoute[] {
  const post = (path: string, handler: (req: ContributedRouteRequest) => Promise<ContributedRouteResponse>): ContributedRoute => ({ method: "POST", path, handler: (req) => total(() => handler(req)) });
  return Object.freeze([
    post("/connectors/yahoo/connect", async (req) => {
      const body = fields(req.body, ["address", "password", "connection"]);
      if (body?.password === undefined || (body.address === undefined) === (body.connection === undefined)) return invalid("connect takes a password, with address or connection");
      const done = await connector.connect(req.store, { address: body.address, password: body.password, connection: body.connection }, req.now);
      if (!done.ok) return failed(done);
      // A mailbox connected new starts with nobody ticked, whatever an earlier Disconnect could not clear.
      const grants = done.renewed ? undefined : clearConnectorGrants(req, "gmail", otherMailboxes(req.store, done.row));
      return { status: 200, body: { connection: mailConnectionView(done.row), renewed: done.renewed, ...(grants === undefined || grants.not_cleared.length === 0 ? {} : { grants }) } };
    }),
    post("/connectors/yahoo/disconnect", async (req) => {
      const body = fields(req.body, ["connection"]);
      if (body?.connection === undefined) return invalid("disconnect takes connection");
      const row = mailRows(req.store).find((r) => r.kind === "yahoo" && r.id === body.connection);
      const grants = row === undefined || !isSignedIn(row) ? undefined : clearConnectorGrants(req, "gmail", otherMailboxes(req.store, row));
      const done = await connector.disconnect(req.store, body.connection, req.now);
      return done.ok ? { status: 200, body: { connection: mailConnectionView(done.row), ...(grants === undefined ? {} : { grants }) } } : failed(done);
    }),
    post("/connectors/yahoo/password-deleted", async (req) => {
      const body = fields(req.body, ["connection"]);
      if (body?.connection === undefined) return invalid("password-deleted takes connection");
      const done = await connector.forget(req.store, body.connection, req.now);
      return done.ok ? { status: 200, body: { forgotten: true } } : failed(done);
    }),
  ]);
}

/** Built once and used by every request, so that two connects wait for each other. */
export const yahooPart: IntegrationsPart = Object.freeze({ ...emptyConsolePart("yahoo"), routes: yahooRoutes(createYahooConnector()) });
