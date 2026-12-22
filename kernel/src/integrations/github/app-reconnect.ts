// Reconnect the GitHub App a Disconnect left on GitHub (D176), instead of
// creating another one. The owner generates a new private key on the App's
// page (GitHub never hands back an existing key), chooses the downloaded file in
// the Connect sheet, and the app sends its text here through the main process,
// exactly as a pasted token travels.
//
//   POST /connectors/github/app/reconnect   (API token) body {key}: {connector}, or a refusal
//
// The steps, each a fixed refusal when it fails (`GITHUB_APP_RECONNECT_REFUSALS`):
//   1. a previous App is known (`connectors.previous_app_slug` and `previous_app_id`, migration 47) and
//      nothing is connected now
//   2. the key signs an App JWT for that id (`signAppJwt`)
//   3. `GET /app` with the JWT names the same App (id and slug); 401 / 404 is `key_rejected`
//   4. `GET /app/installations` finds its installation: the previous account's, else the App owner's,
//      else the only one; none is `app_not_installed`
//   5. the port stores the App (its key goes to the Keychain) and records the installation, as the
//      setup flow's two steps do; that clears the previous App. A failed record removes the App's
//      items again, so no half-set key stays.
//
// Both GitHub calls are GETs, so D36's allowlist of two non-GET calls is
// unchanged (the installation token's mint inside the port is D36's own). The
// key and the JWT are never echoed, logged, stored outside the Keychain or put
// in an answer or event; every refusal is a fixed sentence.
//
// The `studio` CLI loads it, so it imports only types, the feature seam and its
// siblings (`kernel/test/feature-seams.test.ts` pins the registry's module graph).
import type { ContributedRoute, ContributedRouteRequest, ContributedRouteResponse } from "../../features/contribution.js";
import type { GitHubAppConversion, GitHubAppPort } from "../types.js";
import { readBoundedText } from "./app-setup.js";
import { signAppJwt } from "./app-token.js";
import { GITHUB_API_VERSION } from "./client.js";
import { connectorView, githubConnectorRow, isCredentialInUse } from "./connector.js";

export const GITHUB_APP_RECONNECT_PATH = "/connectors/github/app/reconnect";

/** Why a reconnect did not happen. A closed set; the answer carries a fixed message beside it. */
export const GITHUB_APP_RECONNECT_REFUSALS = Object.freeze([
  "no_previous_app",
  "already_connected",
  "key_invalid",
  "key_rejected",
  "key_mismatch",
  "app_not_installed",
  "github_unreachable",
  "install_failed",
] as const);

export type GitHubAppReconnectRefusal = (typeof GITHUB_APP_RECONNECT_REFUSALS)[number];

/** Each refusal's status and fixed sentence: never anything from the key, GitHub's body or a caught error. */
export const GITHUB_APP_RECONNECT_ANSWERS: Readonly<Record<GitHubAppReconnectRefusal, { readonly status: number; readonly message: string }>> = Object.freeze({
  no_previous_app: { status: 409, message: "Studio knows no earlier GitHub App to reconnect; set up a new one" },
  already_connected: { status: 409, message: "GitHub is already connected; disconnect it first" },
  key_invalid: { status: 422, message: "that file is not a GitHub App private key" },
  key_rejected: { status: 422, message: "GitHub did not accept that key for this App; generate a new private key on the App's page and choose that file" },
  key_mismatch: { status: 422, message: "that key belongs to a different GitHub App" },
  app_not_installed: { status: 422, message: "the App is not installed anywhere; install it on GitHub, then reconnect" },
  github_unreachable: { status: 502, message: "Studio could not reach GitHub; try again" },
  install_failed: { status: 502, message: "Studio could not record the App's installation; its key was removed" },
});

/** A PEM private key is a few KB; a body past this is not one. */
const MAX_KEY_LENGTH = 16 * 1024;
const MAX_ANSWER_BYTES = 512 * 1024;
const TIMEOUT_MS = 15_000;
const API_ORIGIN = "https://api.github.com";
const SLUG = /^[A-Za-z0-9][A-Za-z0-9-]{0,99}$/;

export interface GitHubAppReconnectDeps {
  readonly port: GitHubAppPort;
  /** Default the global `fetch`, read at call time. */
  readonly fetch?: typeof globalThis.fetch;
  readonly timeoutMs?: number;
}

function refuse(reason: GitHubAppReconnectRefusal): ContributedRouteResponse {
  const { status, message } = GITHUB_APP_RECONNECT_ANSWERS[reason];
  return { status, body: { error: reason, message } };
}

function recordOf(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;
}

type Got = { readonly ok: true; readonly json: unknown } | { readonly ok: false; readonly status: number | undefined };

/** The App described by `GET /app`, as the port's conversion shape (no secret in it), or `undefined` off shape. */
function appOf(json: unknown): GitHubAppConversion | undefined {
  const o = recordOf(json);
  const owner = recordOf(o?.["owner"]);
  const id = o?.["id"];
  const slug = o?.["slug"];
  const name = o?.["name"];
  const login = owner?.["login"];
  const htmlUrl = o?.["html_url"];
  const clientId = o?.["client_id"];
  if (typeof id !== "number" || !Number.isSafeInteger(id) || id <= 0) return undefined;
  if (typeof slug !== "string" || !SLUG.test(slug)) return undefined;
  if (typeof name !== "string" || name === "" || name.length > 200) return undefined;
  if (typeof login !== "string" || login === "" || login.length > 100) return undefined;
  // The same rules as the manifest conversion's parser (`app-setup.ts`'s `parseConversion`): one shape for one type.
  if (typeof htmlUrl !== "string" || !htmlUrl.startsWith("https://github.com/") || htmlUrl.length > 300) return undefined;
  if (typeof clientId !== "string" || clientId === "" || clientId.length > 100) return undefined;
  return { app_id: id, slug, name, owner_login: login, html_url: htmlUrl, client_id: clientId };
}

/** `{id, login}` for each installation `GET /app/installations` lists; entries off shape are skipped. */
function installationsOf(json: unknown): ReadonlyArray<{ readonly id: number; readonly login: string }> {
  if (!Array.isArray(json)) return [];
  const out: Array<{ readonly id: number; readonly login: string }> = [];
  for (const entry of json as unknown[]) {
    const o = recordOf(entry);
    const id = o?.["id"];
    const login = recordOf(o?.["account"])?.["login"];
    if (typeof id === "number" && Number.isSafeInteger(id) && id > 0 && typeof login === "string") out.push({ id, login });
  }
  return out;
}

/** The installation to record: the previous account's, else the App owner's, else the only one. */
export function pickInstallation(
  installations: ReadonlyArray<{ readonly id: number; readonly login: string }>,
  previousAccount: string | null,
  appOwner: string,
): number | undefined {
  const by = (login: string | null): number | undefined =>
    login === null ? undefined : installations.find((i) => i.login.toLowerCase() === login.toLowerCase())?.id;
  return by(previousAccount) ?? by(appOwner) ?? (installations.length === 1 ? installations[0]?.id : undefined);
}

/** The route over `deps.port`. */
export function githubAppReconnectRoutes(deps: GitHubAppReconnectDeps): readonly ContributedRoute[] {
  const timeoutMs = deps.timeoutMs ?? TIMEOUT_MS;

  /** One GET with the App's JWT; never throws, never keeps a failure's text. */
  const get = async (path: string, jwt: string): Promise<Got> => {
    try {
      const doFetch = deps.fetch ?? globalThis.fetch;
      const res = await doFetch(`${API_ORIGIN}${path}`, {
        method: "GET",
        redirect: "manual",
        headers: { accept: "application/vnd.github+json", authorization: `Bearer ${jwt}`, "user-agent": "loomwright-studio", "x-github-api-version": GITHUB_API_VERSION },
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (res.status !== 200) {
        await res.body?.cancel().catch(() => undefined);
        return { ok: false, status: res.status };
      }
      const text = await readBoundedText(res.body, MAX_ANSWER_BYTES);
      if (text === undefined) return { ok: false, status: undefined };
      return { ok: true, json: JSON.parse(text) as unknown };
    } catch {
      return { ok: false, status: undefined };
    }
  };

  const reconnect = async (req: ContributedRouteRequest): Promise<ContributedRouteResponse> => {
    const body = recordOf(req.body);
    const key = body?.["key"];
    if (typeof key !== "string" || key === "" || key.length > MAX_KEY_LENGTH) {
      return { status: 400, body: { error: "invalid_body", message: 'needs {"key": "<the App\'s private key file, as text>"}' } };
    }
    const row = githubConnectorRow(req.store);
    const previousSlug = row?.previous_app_slug ?? null;
    const previousId = row?.previous_app_id ?? null;
    if (row === undefined || previousSlug === null || previousId === null) return refuse("no_previous_app");
    if (isCredentialInUse(row.status)) return refuse("already_connected");

    const jwt = signAppJwt(previousId, key, req.now());
    if (jwt === undefined) return refuse("key_invalid");

    const app = await get("/app", jwt);
    if (!app.ok) return refuse(app.status === 401 || app.status === 404 ? "key_rejected" : "github_unreachable");
    const conversion = appOf(app.json);
    if (conversion === undefined) return refuse("github_unreachable");
    if (conversion.app_id !== previousId || conversion.slug.toLowerCase() !== previousSlug.toLowerCase()) return refuse("key_mismatch");

    const listed = await get("/app/installations?per_page=100", jwt);
    if (!listed.ok) return refuse(listed.status === 401 ? "key_rejected" : "github_unreachable");
    const installationId = pickInstallation(installationsOf(listed.json), row.account_login, conversion.owner_login);
    if (installationId === undefined) return refuse("app_not_installed");

    try {
      const stored = await deps.port.storeApp(req.store, conversion, key, req.now);
      if (!stored.ok) return refuse("install_failed");
      const recorded = await deps.port.recordInstallation(req.store, installationId, req.now);
      if (!recorded.ok) {
        // No half-set App stays: its Keychain items go; the previous App is still recorded (only a landed install clears it).
        await deps.port.removeApp(req.store, req.now).catch(() => undefined);
        return refuse("install_failed");
      }
      return { status: 200, body: { connector: connectorView(recorded.value) } };
    } catch {
      return refuse("install_failed");
    }
  };

  return Object.freeze([{ method: "POST", path: GITHUB_APP_RECONNECT_PATH, handler: (req) => reconnect(req) }] satisfies ContributedRoute[]);
}
