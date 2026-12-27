// The shipped daemon's side effects (`KernelDeps`), kept out of daemon.ts so
// they can be tested: daemon.ts starts the kernel as soon as it is imported.
//
// Two dependencies the daemon wires itself:
//   - the real GitHub client, so a due poll and a poll playbook's dry run on the
//     installed service list through the credential the connector stored in the
//     Keychain: the token's PAT, or else the GitHub App's installation token (the
//     method is resolved on each call, `createResolvingGitHubClient`);
//   - the session token minter (D39), so a live, write-granted playbook session
//     gets its down-scoped GitHub token: `mintSessionToken` over the kernel's own
//     store, answered in the shape the session manager's port expects.
//   - the messaging gateway's Telegram adapter (D77 build 3), which reads its bot
//     token from the Keychain and long-polls Telegram only once one is stored.
// Every other dependency keeps `startKernel`'s default. A composition that is not
// the shipped daemon (the tests) passes its own client and minter, or none.
import { TelegramAdapter } from "./gateway/telegram/adapter.js";
import type { TelegramAdapterDeps } from "./gateway/telegram/adapter.js";
import type { TelegramFetch } from "./gateway/telegram/bot-api.js";
import { createGitHubAppTokens } from "./integrations/github/app-token.js";
import { mintSessionToken } from "./integrations/github/app-port.js";
import type { GitHubAppPortDeps, GitHubSessionTokenError, GitHubSessionTokenResult } from "./integrations/github/app-port.js";
import type { GitHubClientDeps } from "./integrations/github/client.js";
import { createResolvingGitHubClient } from "./integrations/github/connector.js";
import type { KernelDeps } from "./kernel.js";
import type { SessionTokenMint, SessionTokenMintResult } from "./sessions/github-session-auth.js";
import type { Store } from "./store/store.js";
import { words } from "./host/words.js";

/**
 * The short, fixed text of each way a mint can fail: what the refusal's `detail`
 * carries beside the code (`mint_failed: <code>: <text>`). Each is at most 120
 * characters, so the detail with an HTTP status stays under the session auth's
 * 200-character cut. A `Record` over the whole code set, so adding a code without
 * a text fails the type check.
 */
const MINT_FAILURE_TEXTS: Readonly<Record<GitHubSessionTokenError, string>> = Object.freeze({
  repo_not_reached: "a repo the playbook names is not one the GitHub App's installation reaches",
  needs_permissions: "the GitHub App's installation does not report every permission a session token needs, at write",
  get no_credentials() {
    return `no GitHub App is connected and in use, or its credentials are missing from the ${words().keyStore}`;
  },
  get keychain_failed() {
    return `the ${words().keyStore} could not be read for the GitHub App's credentials`;
  },
  bad_key: "the stored GitHub App key could not be used to sign a request",
  unreachable: "GitHub could not be reached, or answered something unreadable",
  rate_limited: "GitHub rate-limited the token request",
  http_error: "GitHub refused the token request",
  scope_exceeded: "GitHub issued a token with more permissions than a session may hold, so it was dropped",
});

/**
 * `mintSessionToken`'s answer in the session manager's port shape. A failure's
 * `message` is its code's fixed text, then ` (HTTP <status>)` when GitHub gave a
 * status; it is built from the code and the status only, never from the token or
 * from any caught error, so it cannot carry a secret.
 */
export function toSessionTokenMintResult(res: GitHubSessionTokenResult): SessionTokenMintResult {
  if (res.ok) return { ok: true, token: res.token, expires_at: res.expires_at };
  const suffix =
    res.status === undefined
      ? ""
      : ` (HTTP ${res.status})`;
  return { ok: false, error: res.error, message: `${MINT_FAILURE_TEXTS[res.error]}${suffix}` };
}

/** The session minter over `store`: each call asks `mintSessionToken` for a token down-scoped to `repos`. Reads and requests nothing until called. */
export function daemonSessionTokenMint(store: Store, appDeps: GitHubAppPortDeps): SessionTokenMint {
  return (repos) => mintSessionToken(store, repos, appDeps).then(toSessionTokenMintResult);
}

/**
 * What the mint reads: with a Keychain or `fetch` injected, a holder of its own over
 * them (the process-wide one reads the real Keychain, which an injected one never
 * meant); with neither, `{}` so `mintSessionToken` uses the process-wide holder.
 * The holder reads the Keychain and sends a request only when a mint is called.
 */
function appDepsOf(clientDeps: GitHubClientDeps): GitHubAppPortDeps {
  if (clientDeps.keychain === undefined && clientDeps.fetch === undefined) return {};
  return {
    tokens: createGitHubAppTokens({
      ...(clientDeps.keychain !== undefined ? { keychain: clientDeps.keychain } : {}),
      ...(clientDeps.fetch !== undefined ? { fetch: clientDeps.fetch } : {}),
      ...(clientDeps.timeoutMs !== undefined ? { timeoutMs: clientDeps.timeoutMs } : {}),
      ...(clientDeps.maxBodyBytes !== undefined ? { maxBodyBytes: clientDeps.maxBodyBytes } : {}),
      ...(clientDeps.now !== undefined ? { now: clientDeps.now } : {}),
    }),
  };
}

/** What daemon.ts passes to `startKernel`. Builds the client and the minter factory only: no Keychain read and no request until a poll runs or a session asks for a token. */
export function daemonKernelDeps(clientDeps: GitHubClientDeps = {}): KernelDeps {
  const appDeps = appDepsOf(clientDeps);
  return {
    githubClient: createResolvingGitHubClient(clientDeps),
    sessionTokenMintFor: (store) => daemonSessionTokenMint(store, appDeps),
    // D77 build 3: the messaging gateway's Telegram channel. Idle until the owner stores a bot token and pairs a chat on
    // Integrations; it reads the Keychain once, and polls Telegram only with a token.
    gatewayAdapters: [new TelegramAdapter(telegramDepsOf(clientDeps))],
  };
}

/**
 * The Telegram adapter's Keychain and `fetch`: the real ones, unless a test injected a Keychain reader or `fetch` for
 * GitHub, in which case the adapter reads (and sends) only through those, and can never write or delete a real item.
 */
function telegramDepsOf(clientDeps: GitHubClientDeps): TelegramAdapterDeps {
  if (clientDeps.keychain === undefined && clientDeps.fetch === undefined) return {};
  const refuse = (): never => {
    throw new Error("an injected composition stores no Telegram token");
  };
  return {
    keychain: { reader: clientDeps.keychain ?? { read: () => undefined }, writer: { add: refuse }, deleter: { delete: refuse } },
    ...(clientDeps.fetch !== undefined ? { fetch: clientDeps.fetch as unknown as TelegramFetch } : {}),
  };
}
