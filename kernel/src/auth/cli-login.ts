// Personal build only (D29, D60). Nothing may import this file statically: the registry loads it through a
// non-literal dynamic import, so a distribution build (tsconfig.distribution.json) leaves it out of dist/ entirely.
//
// The `cli-login` provider (lq8, D60, owner 2026-12-07: "Lw work should use cli login"): the run provider for
// Loomwright's work. Its env carries NO credential: every credential and billing-routing variable is stripped and
// nothing is set, so the session's CLI uses the login the owner made in his own terminal (the Mac's stored Claude
// Code login), and a lane's `claude -p`, which inherits that env, uses it too. Studio never runs a sign-in flow and
// never reads, stores or passes the login's token (invariant 6, D29): the CLI reads its own store.
//
// Probed 2026-12-07 on @anthropic-ai/claude-agent-sdk 0.3.284: a session with `settingSources: []` and no credential
// in its env authenticates on the stored login (`apiKeySource: "none"`), so no user setting is loaded
// (`probes/p18-cli-login-isolated-auth.mjs`, `docs/evidence/p18-cli-login-isolated-auth.md`). Answered live 2026-12-16
// (docs/OPEN_QUESTIONS.md, D102): an isolated session can NOT refresh an expired access token ("OAuth session expired
// and could not be refreshed", session 651), while `claude auth status` still reads `loggedIn: true` with a
// `loginExpiresAt` weeks ahead. So this health reads `ok` while runs fail: the kernel's run-login card
// (`../sessions/run-login.ts`) is what tells the owner, on the first `failed:auth`.
//
// Health is the CLI's own `claude auth status` (JSON, read-only), run with the same stripped env, cached for a
// minute: `ok` while it reads `loggedIn: true` with `authMethod: "claude.ai"`, `missing` otherwise, and
// `error` (`login_status_unreadable`) when it cannot be run or read. It never prints or keeps the login's account.
import { execFileSync } from "node:child_process";
import { stripCredentialEnv } from "./credential-env.js";
import type { AuthHealth, AuthProvider, AuthProviderDeps, BaseEnv, ChildEnv } from "./types.js";
import { words } from "../host/words.js";

export const CLI_LOGIN_PROVIDER_ID = "cli-login";

/** What `claude auth status` printed, reduced to the two fields health reads. */
export type LoginStatusRead = { readonly ok: true; readonly loggedIn: boolean; readonly authMethod: string | null } | { readonly ok: false };

/** Reads the CLI's login status: the seam tests replace. */
export type LoginStatusReader = (env: ChildEnv) => LoginStatusRead;

/** The real reader: `claude auth status` from the kernel's PATH, with the stripped env, 10 s, JSON on stdout. */
export const cliLoginStatus: LoginStatusReader = (env) => {
  try {
    const out = execFileSync("claude", ["auth", "status"], { env, encoding: "utf8", timeout: 10_000, maxBuffer: 65_536, stdio: ["ignore", "pipe", "ignore"] });
    const parsed = JSON.parse(out) as { loggedIn?: unknown; authMethod?: unknown };
    return { ok: true, loggedIn: parsed.loggedIn === true, authMethod: typeof parsed.authMethod === "string" ? parsed.authMethod : null };
  } catch {
    return { ok: false };
  }
};

/** How long a health read is reused. */
export const LOGIN_STATUS_TTL_MS = 60_000;

/** The `cli-login` provider's extra deps (beyond the shared ones). */
export interface CliLoginDeps extends AuthProviderDeps {
  readonly loginStatus?: LoginStatusReader;
  /** The env health reads with; default `process.env`. */
  readonly baseEnv?: BaseEnv;
}

/** The CLI's login is a claude.ai login it holds itself. */
const LOGIN_METHOD = "claude.ai";

export function createCliLoginProvider(deps: CliLoginDeps = {}): AuthProvider {
  const read = deps.loginStatus ?? cliLoginStatus;
  const now = deps.now ?? (() => new Date());
  let cached: { readonly at: number; readonly health: AuthHealth } | undefined;
  return {
    id: CLI_LOGIN_PROVIDER_ID,
    // A label only: the CLI's own login, never its account (Studio never reads it).
    get account(): string {
      return `CLI login on this ${words().computer}`;
    },
    buildEnv(baseEnv: BaseEnv): ChildEnv {
      // Strip, and set nothing: the CLI's stored login is the session's only credential.
      return stripCredentialEnv(baseEnv);
    },
    health(at?: Date): AuthHealth {
      try {
        const t = (at ?? now()).getTime();
        if (cached !== undefined && Number.isFinite(t) && t - cached.at < LOGIN_STATUS_TTL_MS && t >= cached.at) return cached.health;
        const status = read(stripCredentialEnv(deps.baseEnv ?? process.env));
        const health: AuthHealth = !status.ok
          ? { status: "error", reason: "login_status_unreadable" }
          : status.loggedIn && status.authMethod === LOGIN_METHOD
            ? { status: "ok" }
            : { status: "missing" };
        cached = { at: t, health };
        return health;
      } catch {
        return { status: "error", reason: "health_threw" };
      }
    },
  };
}
