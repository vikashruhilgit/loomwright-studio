// D143: the `gui` feature's `detect` part. What this Mac has, so the app offers pickers instead of text boxes.
// Mechanism only (invariant 1): the answer lists what was found, and nothing is turned on because it was found.
//
//   GET  /detect          the cached reading (at most ten minutes old), read now when there is none
//   POST /detect/refresh  a fresh reading (the owner's Check again; refused to a marked session by the API server)
//   GET  /detect/sign-ins          D201: whether Grok and Cursor are signed in, and their models; cached the same way
//   POST /detect/sign-ins/refresh  the same, read anew. Both ask xAI and Cursor, so both are refused to a marked session.
//
// Body: `{checked_at, shell_ok, ai, tools, env, files, mcp_servers, apps, models, in_use}`, every value presence-only
// (`../detect/machine.ts`): a CLI's folder, version and login state; whether an env variable is set (never its value);
// whether a credential file exists (never its content); the server NAMES in MCP client configs; and, per auth provider
// whose credential is ready, the models an idle session is offered (`../detect/models.ts`), each with its effort levels.
// `ai` holds the AI tools (`kind` `anthropic`, `routed` or `listed`); `tools` the rest (`kind` `tool`).
//
// The reader is `ContributedRouteRequest.detector`, built by `kernel.ts`: this module imports types only, so the
// `studio` CLI never loads the SDK. Without a detector the routes refuse `503 {"error":"detect_unavailable"}`.
import type { DetectReading } from "../detect/detector.js";
import type { SignInsReading } from "../detect/sign-ins.js";
import type { ContributedRoute, ContributedRouteRequest, ContributedRouteResponse } from "../features/contribution.js";
import type { GuiPart } from "./types.js";

/**
 * The route's body from one reading. Built field by field, so nothing else the reading may hold is sent. `in_use` is
 * the auth provider this kernel's sessions run on (null when the composition has no auth control), so a picker shows
 * that provider's models.
 */
export function detectBody(reading: DetectReading, inUse: string | null = null): Record<string, unknown> {
  const m = reading.machine;
  const cli = (c: (typeof m.clis)[number]) => ({ id: c.id, name: c.name, kind: c.kind, found: c.found, dir: c.dir, version: c.version, login: c.login });
  return {
    checked_at: m.checked_at,
    shell_ok: m.shell_ok,
    ai: m.clis.filter((c) => c.kind !== "tool").map(cli),
    tools: m.clis.filter((c) => c.kind === "tool").map(cli),
    env: m.env.map((e) => ({ name: e.name, set: e.set })),
    files: m.files.map((f) => ({ id: f.id, name: f.name, present: f.present })),
    mcp_servers: m.mcp_servers.map((s) => ({ source: s.source, name: s.name, found: s.found, servers: [...s.servers] })),
    apps: m.apps.map((a) => ({ id: a.id, name: a.name, present: a.present })),
    models: Object.fromEntries(Object.entries(reading.models)),
    in_use: inUse,
  };
}

async function answer(req: ContributedRouteRequest, force: boolean): Promise<ContributedRouteResponse> {
  if (req.detector === undefined) return { status: 503, body: { error: "detect_unavailable" } };
  try {
    return { status: 200, body: detectBody(await req.detector.read({ force }), req.auth?.inUse ?? null) };
  } catch {
    return { status: 503, body: { error: "detect_failed" } };
  }
}

/** D201's body, field by field: nothing else a tool said is ever sent. */
export function signInsBody(reading: SignInsReading): Record<string, unknown> {
  return {
    checked_at: reading.checked_at,
    tools: reading.tools.map((t) => ({
      id: t.id,
      name: t.name,
      found: t.found,
      login: t.login,
      via: t.via,
      models: t.models === null ? null : t.models.map((m) => ({ id: m.id, label: m.label, default: m.default })),
    })),
  };
}

async function answerSignIns(req: ContributedRouteRequest, force: boolean): Promise<ContributedRouteResponse> {
  if (req.detector?.signIns === undefined) return { status: 503, body: { error: "detect_unavailable" } };
  try {
    return { status: 200, body: signInsBody(await req.detector.signIns({ force })) };
  } catch {
    return { status: 503, body: { error: "detect_failed" } };
  }
}

/** D201: whether `method path` asks other vendors' tools who is signed in: the owner's page only, never a marked session. */
export function isSignInsRead(method: string | undefined, path: string): boolean {
  return (method === "GET" && path === "/detect/sign-ins") || (method === "POST" && path === "/detect/sign-ins/refresh");
}

/** Whether `method path` is the owner's Check again (`POST /detect/refresh`): refused to a marked session by the API server. */
export function isDetectRefresh(method: string | undefined, path: string): boolean {
  return method === "POST" && path === "/detect/refresh";
}

export const detectRoutes: readonly ContributedRoute[] = Object.freeze([
  Object.freeze({ method: "GET", path: "/detect", handler: (req: ContributedRouteRequest) => answer(req, false) }),
  Object.freeze({ method: "POST", path: "/detect/refresh", handler: (req: ContributedRouteRequest) => answer(req, true) }),
  Object.freeze({ method: "GET", path: "/detect/sign-ins", handler: (req: ContributedRouteRequest) => answerSignIns(req, false) }),
  Object.freeze({ method: "POST", path: "/detect/sign-ins/refresh", handler: (req: ContributedRouteRequest) => answerSignIns(req, true) }),
]);

export const detectPart: GuiPart = Object.freeze({
  name: "detect",
  tools: Object.freeze([]),
  routes: detectRoutes,
  subcommands: Object.freeze([]),
  handlers: Object.freeze({}),
  dueWork: Object.freeze([]),
});
