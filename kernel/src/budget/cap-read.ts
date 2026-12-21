// D166: the owner's "Read now" of the usage limits. The kernel learns a Claude login's windows only from the
// `rate_limit_event` its own sessions on that login receive (`./cap.ts`), so with no Studio session on the login the
// card shows the last reading, however old, and never the owner's use of the same login outside Studio. A read is one
// short session on the provider of the account the owner pressed it for: one tool-less turn on the smallest model,
// metered and listed like any session, whose `rate_limit_event` the cap tracker records as usual. The owner presses it;
// the kernel never reads on its own (invariant 1: how often is the owner's). It costs a little of the same limit.
//
//   POST /budget/usage/read-now   {provider}: the account to read, one of the providers in use (the session provider or
//                                 the run provider). {session}: the read session started on THAT provider (202);
//                                 refused when it is no login in use, the kill switch is engaged, or a read of the same
//                                 account is running (409), and a body without a provider is a 400
//
// Owner only: a kernel-started session is refused (`isCapReadWrite`, `../api/server.ts`).
import type { ContributedRouteRequest, ContributedRouteResponse } from "../features/contribution.js";
import { isKillSwitchEngaged } from "../api/kill-switch.js";

export const CAP_READ_PATH = "/budget/usage/read-now";
/** The providers whose sessions carry a usage limit (`cap_state`): the CLI login and the subscription token. */
export const CAP_PROVIDERS: readonly string[] = Object.freeze(["cli-login", "subscription-token"]);
/** The smallest model, by the CLI's alias: a read spends as little of the limit as one turn can. */
export const CAP_READ_MODEL = "haiku";
export const CAP_READ_PROMPT = "Reply with the single word: ok. Use no tools.";
/** `sessions.start_reason` detail of a read (kind `other`). */
export const CAP_READ_VIA = "usage_read";

/** Whether `method path` is the owner's Read now: refused to a kernel-started session. */
export function isCapReadWrite(method: string | undefined, path: string): boolean {
  return method === "POST" && path === CAP_READ_PATH;
}

const refused = (error: string, message: string): ContributedRouteResponse => ({ status: 409, body: { error, message } });

export async function readCapNow(req: ContributedRouteRequest): Promise<ContributedRouteResponse> {
  const sessions = req.sessions;
  if (sessions === undefined) return { status: 503, body: { error: "sessions_unavailable", message: "the session manager isn't running, so no read starts" } };
  const provider = (req.body as { provider?: unknown } | null)?.provider;
  if (typeof provider !== "string" || provider === "") return { status: 400, body: { error: "invalid_body", message: "name the account to read: {provider}" } };
  // The read runs on the provider the owner pressed it for, never another account's: the run provider (`authUse: "run"`)
  // or the session provider (no `authUse`). With both the same, either start reads it.
  const use: "run" | "session" | undefined = provider === sessions.runAuthProviderId ? "run" : provider === sessions.authProviderId ? "session" : undefined;
  if (use === undefined || !CAP_PROVIDERS.includes(provider)) return refused("no_login_in_use", `${provider} is not a Claude login Studio's sessions or runs use now, so there is no usage limit to read on it`);
  if (isKillSwitchEngaged(req.store)) return refused("kill_switch", "the kill switch is engaged, so no session starts");
  // One read at a time per account: a read of the other login runs beside it.
  const live = req.store
    .prepare<[string, string], number>(
      "SELECT id FROM sessions WHERE status IN ('starting', 'running') AND start_reason = 'other' AND json_valid(start_detail_json) AND json_extract(start_detail_json, '$.via') = ? AND json_extract(start_detail_json, '$.provider') = ? LIMIT 1",
    )
    .pluck()
    .get(CAP_READ_VIA, provider);
  if (live !== undefined) return refused("already_reading", `a read of ${provider} is already running (session ${live})`);
  try {
    const handle = await sessions.startSession({
      agent: "wright",
      prompt: CAP_READ_PROMPT,
      model: CAP_READ_MODEL,
      permissionMode: "default",
      cwd: req.store.dataDir,
      policy: { allowedTools: [], allowedBashPrefixes: [] },
      closeInputOnResult: true,
      ...(use === "run" ? { authUse: "run" as const } : {}),
      startReason: { kind: "other", detail: { via: CAP_READ_VIA, provider } },
    });
    return { status: 202, body: { session: handle.id } };
  } catch (err) {
    const code = typeof (err as { code?: unknown }).code === "string" ? (err as { code: string }).code : "not_started";
    return refused(code, `the read didn't start: ${err instanceof Error ? err.message : String(err)}`);
  }
}
