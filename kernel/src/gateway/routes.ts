// D77 build 2: the gateway's owner routes, on the loopback API (bearer token, like every route).
//
//   GET  /gateway                {settings, channels: [{channel, kind, paired, text_mode, status}], open_messages}
//   PUT  /gateway/settings       {send_after_minutes?, outcomes?, digest?}: the timer backstop (null = off, no default),
//                                outcome lines (on by default) and the digest (off; not built yet, so only false is taken)
//   POST /gateway/remote         {on: true | false}: Remote mode, the same switch as /away and /back in a pinned chat
//
// Every write is the owner's: the API server refuses it to a kernel-started session (`isGatewayWrite`), so Wright or a
// run can never turn Remote mode on or set the timer (it may only propose a value, invariant 1). Telegram's setup routes
// (the token into the Keychain, pairing, unpairing, the text mode) are build 3's, in `./telegram/routes.ts`, and are
// refused to a session by the same rule.
import type { ContributedRoute, ContributedRouteRequest, ContributedRouteResponse } from "../features/contribution.js";
import { NO_REF, appendEvent } from "../loop/internal.js";
import { setRemoteMode } from "./gateway.js";
import { listChannels } from "./ledger.js";
import { parseSettingsWrite, readGatewaySettings, writeGatewaySettings } from "./settings.js";
import { telegramRoutes } from "./telegram/routes.js";

/** Whether `method path` changes the gateway's settings: refused to a kernel-started session by the API server. */
export function isGatewayWrite(method: string | undefined, path: string): boolean {
  return method !== undefined && method !== "GET" && method !== "HEAD" && (path === "/gateway" || path.startsWith("/gateway/"));
}

function view(req: ContributedRouteRequest): ContributedRouteResponse {
  const open = req.store.prepare<[], number>("SELECT COUNT(*) FROM gateway_messages WHERE state IN ('queued', 'sent')").pluck().get() ?? 0;
  return {
    status: 200,
    body: {
      settings: readGatewaySettings(req.store.dataDir),
      channels: listChannels(req.store).map((c) => ({ channel: c.channel, kind: c.kind, paired: c.owner_user !== null && c.owner_chat !== null, text_mode: c.text_mode, status: c.status })),
      open_messages: open,
    },
  };
}

async function putSettings(req: ContributedRouteRequest): Promise<ContributedRouteResponse> {
  const parsed = parseSettingsWrite(req.body);
  if (!parsed.ok) return { status: 400, body: { error: "invalid_input", message: parsed.message } };
  const next = { ...readGatewaySettings(req.store.dataDir), ...parsed.patch };
  writeGatewaySettings(req.store.dataDir, next);
  appendEvent(req.store, "gateway_settings_set", NO_REF, { send_after_minutes: next.send_after_minutes, outcomes: next.outcomes, digest: next.digest, via: req.caller?.client ?? "app" }, req.now().toISOString());
  return view(req);
}

async function postRemote(req: ContributedRouteRequest): Promise<ContributedRouteResponse> {
  const b = req.body;
  const on = typeof b === "object" && b !== null && !Array.isArray(b) && Object.keys(b).length === 1 ? (b as { on?: unknown }).on : undefined;
  if (typeof on !== "boolean") return { status: 400, body: { error: "invalid_input", message: "the body is exactly {on: true | false}" } };
  setRemoteMode(req.store, on, req.caller?.client ?? "app", req.now());
  return view(req);
}

export const gatewayRoutes: readonly ContributedRoute[] = Object.freeze([
  { method: "GET", path: "/gateway", handler: async (req) => view(req) },
  { method: "PUT", path: "/gateway/settings", handler: putSettings },
  { method: "POST", path: "/gateway/remote", handler: postRemote },
  ...telegramRoutes,
]);
