// The GitHub App's credentials and installation tokens (D36): the Keychain item
// names, the App's key encoding, the App JWT, and the in-memory holder that
// mints and renews the installation token. The kernel tokens item (GitHub App
// 2) builds the port and the connector on this.
//
// Where each secret lives:
//   - the App's `pem` is in the Keychain only, as unpadded base64url
//     (`encodeAppKey`): the Keychain writer takes only `WRITE_ARG` characters,
//     and a PEM has spaces and newlines. It is read for one mint and dropped;
//   - the JWT is built, sent as one bearer and dropped;
//   - the installation token lives in the holder's memory for its hour (never in
//     the store, a file, an event or a log), shared by the polls, tools and
//     routes of the daemon process (`githubAppTokens`). A down-scoped session
//     token (`mintScoped`) is never held at all: it is handed to the caller once.
// Nothing here logs, and no failure carries a message: a result names its
// failure as a closed value (and an HTTP status), never as text built from an
// error, so no secret can ride in one. Every function and method here resolves
// or returns a typed result and never throws, whatever it is given.
//
// The `studio` CLI may load this through the port, so it imports only types,
// `node:crypto`, the Keychain module and the client: never the Agent SDK, the
// session manager or `kernel.ts` (`kernel/test/feature-seams.test.ts`).
import { createPrivateKey, createSign } from "node:crypto";
import { securityCliKeychain, WRITE_ARG } from "../../auth/keychain.js";
import type { KeychainReader } from "../../auth/keychain.js";
import { createGitHubClient, getAppIdentity, getAppIsPublic, getRepoInstallationId, listAppInstallations, mintInstallationToken } from "./client.js";
import type { GitHubAppInstallation, GitHubAppTokenSource, GitHubClientDeps, InstallationTokenScope } from "./client.js";

// The Keychain items (generic passwords, account `GITHUB_KEYCHAIN_ACCOUNT`).
// The PAT's own item is `GITHUB_KEYCHAIN_SERVICE` (`client.ts`).

/** The App's numeric id (the JWT's `iss`). */
export const GITHUB_APP_ID_SERVICE = "loomwright-studio-github-app-id";

/** The App's slug (`github.com/apps/<slug>`). */
export const GITHUB_APP_SLUG_SERVICE = "loomwright-studio-github-app-slug";

/** The installation's numeric id. */
export const GITHUB_APP_INSTALLATION_SERVICE = "loomwright-studio-github-app-installation";

/** The App's private key, as `encodeAppKey` writes it. */
export const GITHUB_APP_KEY_SERVICE = "loomwright-studio-github-app-key";

/**
 * The JWT's `iat` is this many seconds before the signer's clock, so a clock up
 * to this far ahead of GitHub's is still accepted (GitHub rejects an `iat` in
 * its future).
 */
export const GITHUB_APP_JWT_SKEW_SECONDS = 60;

/** The JWT's `exp` is `iat` plus this: GitHub's limit is 10 minutes. */
export const GITHUB_APP_JWT_LIFETIME_SECONDS = 600;

/** A held installation token with this much life left or less is renewed before it is handed out. */
export const GITHUB_APP_TOKEN_RENEW_MS = 5 * 60_000;

/**
 * Every repository permission the Studio GitHub App holds (D39), and the manifest
 * asks for (`app-setup.ts`): each at `write`, except `metadata`, which GitHub
 * only grants at `read`. The list is GitHub's repository permissions for Apps
 * (`app-permissions` in GitHub's REST description, API version 2022-11-28),
 * without `single_file` (it needs a list of paths a manifest cannot give); the
 * source is cited in `docs/architecture/github-app-setup.md`. An install whose
 * minted token reports less than this reads `needs_permissions`.
 */
export const GITHUB_APP_PERMISSIONS: Readonly<Record<string, string>> = Object.freeze({
  actions: "write",
  administration: "write",
  artifact_metadata: "write",
  attestations: "write",
  checks: "write",
  code_quality: "write",
  codespaces: "write",
  contents: "write",
  dependabot_secrets: "write",
  deployments: "write",
  discussions: "write",
  environments: "write",
  issues: "write",
  merge_queues: "write",
  metadata: "read",
  packages: "write",
  pages: "write",
  pull_requests: "write",
  repository_custom_properties: "write",
  repository_hooks: "write",
  repository_projects: "write",
  secret_scanning_alerts: "write",
  secrets: "write",
  security_events: "write",
  statuses: "write",
  vulnerability_alerts: "write",
  workflows: "write",
});

/**
 * What a session's installation token may hold (D39): Pull requests, Contents,
 * Issues and Checks, each at write. Never administration, secrets, workflows or
 * settings, although the App holds them. `mintScoped` refuses a token that
 * reports more than this.
 */
export const SESSION_TOKEN_PERMISSIONS: Readonly<Record<string, string>> = Object.freeze({
  pull_requests: "write",
  contents: "write",
  issues: "write",
  checks: "write",
});

/** GitHub's access levels, lowest first. A level not in this list ranks `-1` and never satisfies or fits anything. */
const LEVEL_RANK: readonly string[] = ["none", "read", "write", "admin"];

function ownLevel(permissions: Readonly<Record<string, string>>, name: string): string {
  return Object.prototype.hasOwnProperty.call(permissions, name) ? (permissions[name] as string) : "none";
}

/** Whether `reported` holds every permission in `required` at that level or higher (a missing name is `none`). */
export function holdsPermissions(reported: Readonly<Record<string, string>>, required: Readonly<Record<string, string>>): boolean {
  return Object.entries(required).every(([name, level]) => {
    const need = LEVEL_RANK.indexOf(level);
    const have = LEVEL_RANK.indexOf(ownLevel(reported, name));
    return need >= 0 && have >= need;
  });
}

/**
 * Whether `reported` holds anything beyond `ceiling`: a name above its level in
 * `ceiling` (a name not in `ceiling` has none), or a level not known here
 * (fail-closed). GitHub's implicit `metadata: read` is ignored.
 */
export function exceedsPermissions(reported: Readonly<Record<string, string>>, ceiling: Readonly<Record<string, string>>): boolean {
  return Object.entries(reported).some(([name, level]) => {
    if (name === "metadata" && level === "read") return false;
    const have = LEVEL_RANK.indexOf(level);
    return have < 0 || have > LEVEL_RANK.indexOf(ownLevel(ceiling, name));
  });
}

/** The access levels that cannot write: `none` (no access) and `read`. Any other level, a level unknown here included, is write-scoped (fail-closed). */
export const READ_ONLY_LEVELS: readonly string[] = Object.freeze(["read", "none"]);

/** One permission above read: its name and level, as GitHub reported them (untrusted). */
export interface WritePermission {
  readonly permission: string;
  readonly level: string;
}

/** Every permission whose level is not read-only, in GitHub's order. */
export function writePermissionsOf(permissions: Readonly<Record<string, string>>): WritePermission[] {
  return Object.entries(permissions)
    .filter(([, level]) => !READ_ONLY_LEVELS.includes(level))
    .map(([permission, level]) => ({ permission, level }));
}

/** The most characters of PEM the encoder takes: a 4096-bit RSA key is ~3.3 KB. */
const MAX_PEM_LENGTH = 8000;

/** An App id or an installation id: a positive integer, as GitHub issues them. */
const NUMERIC_ID = /^[1-9]\d{0,14}$/;

const BASE64URL = /^[A-Za-z0-9_-]+$/;

/**
 * `pem` as unpadded base64url, or `undefined` when it is not a PEM (it must
 * start with `-----BEGIN`) or is too long. The encoded form is all
 * `[A-Za-z0-9_-]` and starts with a letter (the prefix guarantees it), so it
 * passes the Keychain writer's `WRITE_ARG`.
 */
export function encodeAppKey(pem: string): string | undefined {
  try {
    if (typeof pem !== "string" || pem.length > MAX_PEM_LENGTH || !pem.startsWith("-----BEGIN")) return undefined;
    const encoded = Buffer.from(pem, "utf8").toString("base64url");
    return WRITE_ARG.test(encoded) ? encoded : undefined;
  } catch {
    return undefined;
  }
}

/** The inverse of `encodeAppKey`, or `undefined` for anything it would not have produced. */
export function decodeAppKey(encoded: string): string | undefined {
  try {
    if (typeof encoded !== "string" || !BASE64URL.test(encoded)) return undefined;
    const pem = Buffer.from(encoded, "base64url").toString("utf8");
    // Only the canonical encoding of a PEM: re-encoding must give the input back.
    return encodeAppKey(pem) === encoded ? pem : undefined;
  } catch {
    return undefined;
  }
}

function b64url(data: string | Buffer): string {
  return Buffer.from(data).toString("base64url");
}

/**
 * The App JWT (RS256) GitHub takes to mint an installation token:
 * `iss` the App's id, `iat` `GITHUB_APP_JWT_SKEW_SECONDS` before `now`, `exp`
 * `GITHUB_APP_JWT_LIFETIME_SECONDS` after that. `undefined` when the id is not
 * a number, `now` is not a valid date, or `pem` is not an RSA private key. The
 * result is a secret: the caller sends it once and drops it.
 */
export function signAppJwt(appId: number | string, pem: string, now: Date): string | undefined {
  try {
    const iss = String(appId);
    if (!NUMERIC_ID.test(iss)) return undefined;
    const seconds = Math.floor(now.getTime() / 1000);
    if (!Number.isSafeInteger(seconds)) return undefined;
    const key = createPrivateKey(pem);
    if (key.asymmetricKeyType !== "rsa") return undefined;
    const iat = seconds - GITHUB_APP_JWT_SKEW_SECONDS;
    const signingInput = `${b64url(JSON.stringify({ alg: "RS256", typ: "JWT" }))}.${b64url(JSON.stringify({ iat, exp: iat + GITHUB_APP_JWT_LIFETIME_SECONDS, iss }))}`;
    const signer = createSign("RSA-SHA256");
    signer.update(signingInput);
    return `${signingInput}.${b64url(signer.sign(key))}`;
  } catch {
    return undefined;
  }
}

/**
 * Why the holder has no token: `no_credentials` (the App's items are not all in
 * the Keychain), `keychain_failed` (a read threw), `bad_key` (the stored key does
 * not decode or sign), or the mint's own failure (`unreachable`, `rate_limited`,
 * `http_error` with its `status`), or `scope_exceeded` (a down-scoped mint
 * (`mintScoped`) came back reporting more than `SESSION_TOKEN_PERMISSIONS`: the
 * token is dropped, never returned). The App's own token may write (D39), so a
 * write is no failure of `current()`.
 */
export type GitHubAppTokenError = "no_credentials" | "keychain_failed" | "bad_key" | "unreachable" | "rate_limited" | "http_error" | "scope_exceeded";

/** The holder's answer: a token with its expiry and the permissions GitHub reports for it, or a typed failure. */
export type GitHubAppTokenResult =
  | { readonly ok: true; readonly token: string; readonly expires_at: string; readonly permissions: Readonly<Record<string, string>> }
  | { readonly ok: false; readonly error: GitHubAppTokenError; readonly status?: number };

/**
 * A mint the connector must read the App as `rejected` for, with when it was
 * seen (`at`, ISO-8601 UTC): GitHub answered 401 (the key is revoked) or 404
 * (the installation is gone). No other failure is recorded: a network error or
 * a 5xx may pass.
 */
export interface GitHubAppMintFailure {
  readonly status: 401 | 404;
  readonly at: string;
}

export interface GitHubAppTokens extends GitHubAppTokenSource {
  current(): Promise<GitHubAppTokenResult>;
  /**
   * A down-scoped installation token for `scope` (its `repositories` and
   * `permissions` are sent as the mint's body). It is returned once and never
   * held, cached or recorded; one that reports more than `SESSION_TOKEN_PERMISSIONS`
   * is refused (`scope_exceeded`). It touches neither `lastMintFailure` nor
   * `lastReportedPermissions`. Never throws.
   */
  mintScoped(scope: InstallationTokenScope, repo?: string): Promise<GitHubAppTokenResult>;
  /**
   * D177: a current token for installation `id` (held and renewed like `current()`'s), for the connector's walk over
   * every installation's repos. Never throws.
   */
  forInstallation?(id: number): Promise<GitHubAppTokenResult>;
  /** D177: every installation of the App (`GET /app/installations`, App JWT); `undefined` when GitHub does not answer. Never throws. */
  installations?(): Promise<readonly GitHubAppInstallation[] | undefined>;
  /**
   * D177: the repos every installation reaches (each one's `GET /installation/repositories` with its own token), in
   * installation order; `undefined` when the installations cannot be listed or any one's repos cannot be read (the
   * caller then keeps the stored installation's list). Never throws.
   */
  reachableAcrossInstallations?(): Promise<readonly string[] | undefined>;
  /** D177: whether the App `slug` is public (GitHub's unauthenticated `GET /apps/{slug}`); `undefined` when unknown. Never throws. */
  appIsPublic?(slug: string): Promise<boolean | undefined>;
  /** The latest mint answered 401 or 404 and no mint has succeeded since, else `undefined`. */
  readonly lastMintFailure: GitHubAppMintFailure | undefined;
  /** The permissions GitHub reported on the latest successful (unscoped) mint, until `invalidate()` or a rejected mint; else `undefined`. */
  readonly lastReportedPermissions: Readonly<Record<string, string>> | undefined;
  /** Forgets `lastMintFailure` (once the connector has acted on it). */
  clearMintFailure(): void;
  /**
   * D176: the App's current slug and name, from `GET /app` with a fresh App JWT (the stored id and key); `undefined`
   * when the App is not stored or GitHub does not answer. Optional, so a test's own holder need not have it.
   */
  appIdentity?(): Promise<{ readonly slug: string; readonly name: string } | undefined>;
}

export type GitHubAppTokenDeps = Pick<GitHubClientDeps, "fetch" | "timeoutMs" | "maxBodyBytes" | "now"> & {
  /** Default: `securityCliKeychain()`, built only when a call first needs it. */
  readonly keychain?: KeychainReader;
};

const NO_CREDENTIALS: GitHubAppTokenResult = Object.freeze({ ok: false, error: "no_credentials" });
const KEYCHAIN_FAILED: GitHubAppTokenResult = Object.freeze({ ok: false, error: "keychain_failed" });
const BAD_KEY: GitHubAppTokenResult = Object.freeze({ ok: false, error: "bad_key" });

interface Held {
  readonly installation: number;
  readonly token: string;
  readonly expires_at: string;
  readonly expiresMs: number;
  readonly permissions: Readonly<Record<string, string>>;
}

/**
 * The in-memory holder of one installation token. `current()` answers the held
 * token, or mints a new one when there is none, it has `GITHUB_APP_TOKEN_RENEW_MS`
 * or less left, or the Keychain's installation is not the one it was minted for
 * (one Keychain read on every call; the key is read only to mint). Concurrent
 * calls share one mint. A failed renewal is returned as a failure and keeps the
 * held token unless GitHub answered 401 or 404 (it drops it and sets
 * `lastMintFailure`). A successful mint is accepted whatever it reports, write
 * permissions included (D39), and its permissions are kept as
 * `lastReportedPermissions`, for the connector to compare.
 * `invalidate()` forgets the token and any mint in flight (a result that arrives
 * after it is not kept) and clears `lastMintFailure` and
 * `lastReportedPermissions`. Nothing is read when it is built, and the token is
 * never written anywhere.
 */
export function createGitHubAppTokens(deps: GitHubAppTokenDeps = {}): GitHubAppTokens {
  const now = deps.now ?? (() => new Date());
  let keychain: KeychainReader | undefined = deps.keychain;
  // D177: one held token (and one mint in flight) per installation; the stored installation's is the one whose
  // failures and permissions are recorded (`lastMintFailure`, `lastReportedPermissions`).
  const held = new Map<number, Held>();
  const inFlight = new Map<number, Promise<GitHubAppTokenResult>>();
  // D177: which installation holds a repo (`GET /repos/{o}/{r}/installation`), `null` for none, kept for a while.
  const repoInstallation = new Map<string, { readonly id: number | null; readonly atMs: number }>();
  let generation = 0;
  let failure: GitHubAppMintFailure | undefined;
  let reported: Readonly<Record<string, string>> | undefined;

  type Item = { readonly ok: true; readonly value: string } | { readonly ok: false; readonly result: GitHubAppTokenResult };

  /** One Keychain item: its secret, or why there is none. Never throws. */
  function readItem(service: string): Item {
    try {
      keychain ??= securityCliKeychain();
      const value = keychain.read(service);
      return value === undefined || value === "" ? { ok: false, result: NO_CREDENTIALS } : { ok: true, value };
    } catch {
      return { ok: false, result: KEYCHAIN_FAILED };
    }
  }

  function readId(service: string): { readonly ok: true; readonly id: number } | { readonly ok: false; readonly result: GitHubAppTokenResult } {
    const item = readItem(service);
    if (!item.ok) return item;
    return NUMERIC_ID.test(item.value) ? { ok: true, id: Number(item.value) } : { ok: false, result: NO_CREDENTIALS };
  }

  /** The App JWT for one mint (signed fresh, sent once, dropped), or why there is none. Never throws. */
  function appJwt(): { readonly ok: true; readonly jwt: string } | { readonly ok: false; readonly result: GitHubAppTokenResult } {
    const app = readId(GITHUB_APP_ID_SERVICE);
    if (!app.ok) return app;
    const encoded = readItem(GITHUB_APP_KEY_SERVICE);
    if (!encoded.ok) return encoded;
    const pem = decodeAppKey(encoded.value);
    if (pem === undefined) return { ok: false, result: BAD_KEY };
    const jwt = signAppJwt(app.id, pem, now());
    return jwt === undefined ? { ok: false, result: BAD_KEY } : { ok: true, jwt };
  }

  async function mint(installation: number, gen: number, primary: boolean): Promise<GitHubAppTokenResult> {
    try {
      const signed = appJwt();
      if (!signed.ok) return signed.result;
      const res = await mintInstallationToken(installation, signed.jwt, deps);
      if (!res.ok) {
        const rejected = res.error === "http_error" && (res.status === 401 || res.status === 404);
        if (rejected && gen === generation) {
          held.delete(installation);
          // Only the stored installation's rejection says the connection is broken; another account's install may simply be gone.
          if (primary) {
            reported = undefined;
            failure = { status: res.status as 401 | 404, at: now().toISOString() };
          }
        }
        return res.status === undefined ? { ok: false, error: res.error } : { ok: false, error: res.error, status: res.status };
      }
      // The App may write (D39): the token is accepted whatever GitHub reports for it, and what it reports is kept for the connector to compare.
      if (gen === generation) {
        held.set(installation, { installation, token: res.token, expires_at: res.expires_at, expiresMs: Date.parse(res.expires_at), permissions: res.permissions });
        if (primary) {
          reported = res.permissions;
          failure = undefined;
        }
      }
      return { ok: true, token: res.token, expires_at: res.expires_at, permissions: res.permissions };
    } catch {
      // Whatever threw, its message is dropped: it may carry the key or the JWT.
      return { ok: false, error: "unreachable" };
    }
  }

  /** How long a repo's installation lookup is kept (a new install is seen within this, and at once after `invalidate()`). */
  const REPO_INSTALLATION_TTL_MS = 10 * 60_000;

  /** D177: the installation already known to hold `repo` (from an earlier lookup), else the stored one. No request. */
  function knownInstallationFor(repo: string | undefined, primary: number): number {
    if (repo === undefined) return primary;
    const cached = repoInstallation.get(repo.toLowerCase());
    return cached !== undefined && now().getTime() - cached.atMs < REPO_INSTALLATION_TTL_MS ? (cached.id ?? primary) : primary;
  }

  /**
   * D177: asks GitHub which installation holds `repo` (`GET /repos/{o}/{r}/installation`, App JWT) and keeps the
   * answer for a while: the id, `null` (the App is not installed on it), or `undefined` (GitHub did not answer, not
   * kept). Only asked after a call with the stored installation's token found nothing, so a repo on the owner's own
   * account never costs a request. Never throws.
   */
  async function lookupInstallation(repo: string): Promise<number | null | undefined> {
    try {
      const key = repo.toLowerCase();
      const cached = repoInstallation.get(key);
      if (cached !== undefined && now().getTime() - cached.atMs < REPO_INSTALLATION_TTL_MS) return cached.id;
      const signed = appJwt();
      if (!signed.ok) return undefined;
      const id = await getRepoInstallationId(repo, signed.jwt, deps);
      if (id !== undefined) repoInstallation.set(key, { id, atMs: now().getTime() });
      return id;
    } catch {
      return undefined;
    }
  }

  /** The held token for `installation`, else one mint (shared with any in flight). Never throws. */
  async function tokenFor(installation: number, primary: boolean): Promise<GitHubAppTokenResult> {
    const h = held.get(installation);
    if (h !== undefined && h.expiresMs - now().getTime() > GITHUB_APP_TOKEN_RENEW_MS) {
      return { ok: true, token: h.token, expires_at: h.expires_at, permissions: h.permissions };
    }
    const pending = inFlight.get(installation);
    if (pending !== undefined) return await pending;
    const promise = mint(installation, generation, primary);
    inFlight.set(installation, promise);
    const clear = (): void => {
      if (inFlight.get(installation) === promise) inFlight.delete(installation);
    };
    promise.then(clear, clear);
    return await promise;
  }

  async function forInstallationToken(id: number): Promise<GitHubAppTokenResult> {
    try {
      if (!Number.isSafeInteger(id) || id <= 0) return { ok: false, error: "unreachable" };
      const installation = readId(GITHUB_APP_INSTALLATION_SERVICE);
      if (!installation.ok) return installation.result;
      return await tokenFor(id, id === installation.id);
    } catch {
      return { ok: false, error: "unreachable" };
    }
  }

  async function mintScopedToken(scope: InstallationTokenScope, repo?: string): Promise<GitHubAppTokenResult> {
    try {
      const installation = readId(GITHUB_APP_INSTALLATION_SERVICE);
      if (!installation.ok) return installation.result;
      let target = knownInstallationFor(repo, installation.id);
      const signed = appJwt();
      if (!signed.ok) return signed.result;
      let res = await mintInstallationToken(target, signed.jwt, deps, scope);
      // D177: a repo the stored installation does not hold answers 422 (or 404); ask which installation holds it, once.
      if (!res.ok && res.error === "http_error" && (res.status === 422 || res.status === 404) && repo !== undefined) {
        const other = await lookupInstallation(repo);
        if (typeof other === "number" && other !== target) {
          target = other;
          res = await mintInstallationToken(target, signed.jwt, deps, scope);
        }
      }
      if (!res.ok) return res.status === undefined ? { ok: false, error: res.error } : { ok: false, error: res.error, status: res.status };
      // Fail closed: a down-scoped token that reports more than a session may hold is dropped here, never handed out.
      if (exceedsPermissions(res.permissions, SESSION_TOKEN_PERMISSIONS)) return { ok: false, error: "scope_exceeded" };
      return { ok: true, token: res.token, expires_at: res.expires_at, permissions: res.permissions };
    } catch {
      // Whatever threw, its message is dropped: it may carry the key or the JWT.
      return { ok: false, error: "unreachable" };
    }
  }

  return {
    configured(): boolean {
      try {
        return readItem(GITHUB_APP_INSTALLATION_SERVICE).ok && readItem(GITHUB_APP_KEY_SERVICE).ok;
      } catch {
        return false;
      }
    },

    async current(repo?: string): Promise<GitHubAppTokenResult> {
      try {
        const installation = readId(GITHUB_APP_INSTALLATION_SERVICE);
        if (!installation.ok) return installation.result;
        const target = knownInstallationFor(repo, installation.id);
        return await tokenFor(target, target === installation.id);
      } catch {
        return { ok: false, error: "unreachable" };
      }
    },

    mintScoped: mintScopedToken,

    forInstallation: forInstallationToken,

    async reroute(repo: string): Promise<GitHubAppTokenResult | undefined> {
      try {
        const installation = readId(GITHUB_APP_INSTALLATION_SERVICE);
        if (!installation.ok) return undefined;
        const before = knownInstallationFor(repo, installation.id);
        const other = await lookupInstallation(repo);
        if (typeof other !== "number" || other === before) return undefined;
        return await tokenFor(other, other === installation.id);
      } catch {
        return undefined;
      }
    },

    async installations(): Promise<readonly GitHubAppInstallation[] | undefined> {
      try {
        const signed = appJwt();
        return signed.ok ? await listAppInstallations(signed.jwt, deps) : undefined;
      } catch {
        return undefined;
      }
    },

    async reachableAcrossInstallations(): Promise<readonly string[] | undefined> {
      try {
        const signed = appJwt();
        if (!signed.ok) return undefined;
        const listed = await listAppInstallations(signed.jwt, deps);
        if (listed === undefined || listed.length === 0) return undefined;
        const repos: string[] = [];
        const seen = new Set<string>();
        for (const inst of listed) {
          const client = createGitHubClient({
            ...(deps.fetch !== undefined ? { fetch: deps.fetch } : {}),
            ...(deps.timeoutMs !== undefined ? { timeoutMs: deps.timeoutMs } : {}),
            ...(deps.maxBodyBytes !== undefined ? { maxBodyBytes: deps.maxBodyBytes } : {}),
            ...(deps.now !== undefined ? { now: deps.now } : {}),
            tokenProvider: () => ({
              method: "app",
              token: async () => {
                const res = await forInstallationToken(inst.id);
                return res.ok ? res.token : undefined;
              },
            }),
          });
          const res = await client.listReachableRepos();
          if (!res.ok) return undefined;
          for (const r of res.data) {
            const key = r.full_name.toLowerCase();
            if (seen.has(key)) continue;
            seen.add(key);
            repos.push(r.full_name);
          }
        }
        return repos;
      } catch {
        return undefined;
      }
    },

    async appIsPublic(slug: string): Promise<boolean | undefined> {
      return getAppIsPublic(slug, deps);
    },

    invalidate(): void {
      generation += 1;
      held.clear();
      inFlight.clear();
      repoInstallation.clear();
      failure = undefined;
      reported = undefined;
    },

    get lastMintFailure(): GitHubAppMintFailure | undefined {
      return failure;
    },

    get lastReportedPermissions(): Readonly<Record<string, string>> | undefined {
      return reported;
    },

    clearMintFailure(): void {
      failure = undefined;
    },

    async appIdentity(): Promise<{ readonly slug: string; readonly name: string } | undefined> {
      try {
        const signed = appJwt();
        return signed.ok ? await getAppIdentity(signed.jwt, deps) : undefined;
      } catch {
        return undefined;
      }
    },
  };
}

/** The process-wide holder: the daemon's polls, tools and routes share one installation token. Nothing is read until a call. */
export const githubAppTokens: GitHubAppTokens = createGitHubAppTokens();
