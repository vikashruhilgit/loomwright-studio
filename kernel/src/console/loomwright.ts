// The console's Loomwright cockpit part (lc-1): the cockpit's seven owner
// routes, declared now so the app (`app/src/api/contract.ts`, origin `lc-1`)
// and the cockpit engine (lc-2) code against one shape. Each answers
// `501 {error: "not_built", message}` until lc-2 fills it in:
//
//   GET  /loomwright/overview                             every saved workspace's reports and signals
//   GET  /loomwright/workspaces/:id                       one workspace's cached report bodies
//   POST /loomwright/workspaces/:id/refresh               run that workspace's reports now
//   GET  /loomwright/workspaces/:id/modes                 each action's mode (absent: manual)
//   PUT  /loomwright/workspaces/:id/modes                 the owner sets an action's mode
//   POST /loomwright/workspaces/:id/actions/:action/start start an action in its mode
//   GET  /loomwright/action-runs/:id                      one action run's state
//
// Owner-only: console routes sit behind the API's bearer token, which no
// session holds, and this part contributes no tool and no `studio`
// subcommand, so no session, charter or Wright draft reaches a mode.
//
// Mechanism only (invariant 1). The `studio` CLI loads this part through the
// feature registry, so it imports only types and `./types.js`: never the
// Agent SDK, the session manager or `kernel.ts`
// (`kernel/test/feature-seams.test.ts` pins the module graph).
import type { ContributedRoute, ContributedRouteResponse } from "../features/contribution.js";
import { emptyConsolePart } from "./types.js";
import type { ConsolePart } from "./types.js";

/** Every cockpit route, in the contract's order: method and declared path. */
export const LOOMWRIGHT_COCKPIT_ROUTES: readonly { readonly method: ContributedRoute["method"]; readonly path: string }[] = Object.freeze([
  { method: "GET", path: "/loomwright/overview" },
  { method: "GET", path: "/loomwright/workspaces/:id" },
  { method: "POST", path: "/loomwright/workspaces/:id/refresh" },
  { method: "GET", path: "/loomwright/workspaces/:id/modes" },
  { method: "PUT", path: "/loomwright/workspaces/:id/modes" },
  { method: "POST", path: "/loomwright/workspaces/:id/actions/:action/start" },
  { method: "GET", path: "/loomwright/action-runs/:id" },
]);

/** The answer every cockpit route gives until lc-2 builds it. */
function notBuilt(method: string, path: string): ContributedRouteResponse {
  return { status: 501, body: { error: "not_built", message: `${method} ${path} is not built yet` } };
}

const routes: readonly ContributedRoute[] = Object.freeze(
  LOOMWRIGHT_COCKPIT_ROUTES.map(({ method, path }) => Object.freeze({ method, path, handler: async () => notBuilt(method, path) })),
);

/** The `loomwright` console part: the seven cockpit routes, each `501 not_built`; no tools, handlers, subcommands or due work. */
export const loomwrightPart: ConsolePart = Object.freeze({ ...emptyConsolePart("loomwright"), routes });
