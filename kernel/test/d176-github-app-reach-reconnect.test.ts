// D176: the GitHub connector's reach gaps and leftover Apps. Disconnect keeps the App it leaves on GitHub
// (`previous_app_slug` / `previous_app_id`, migration 47); `POST /connectors/github/app/reconnect` takes a new
// private key for that App and reconnects it; `GET /repos/policy` answers `unreached`, each saved workspace's
// repo the App in use does not reach.
//
// Every test injects a fake Keychain and a fake GitHub (`fetch`): none reaches the network or the real Keychain.
// The key and every JWT and installation token are needles on every answer, row and event.
import { generateKeyPairSync } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { KeychainDeleter, KeychainReader, KeychainWriter } from "../src/auth/keychain.js";
import type { ContributedRoute } from "../src/features/contribution.js";
import { createGitHubAppPort } from "../src/integrations/github/app-port.js";
import { GITHUB_APP_RECONNECT_PATH, GITHUB_APP_RECONNECT_REFUSALS, githubAppReconnectRoutes, pickInstallation } from "../src/integrations/github/app-reconnect.js";
import { githubAppRoutes } from "../src/integrations/github/app-routes.js";
import {
  GITHUB_APP_ID_SERVICE,
  GITHUB_APP_INSTALLATION_SERVICE,
  GITHUB_APP_KEY_SERVICE,
  GITHUB_APP_PERMISSIONS,
  GITHUB_APP_SLUG_SERVICE,
  createGitHubAppTokens,
} from "../src/integrations/github/app-token.js";
import type { GitHubAppTokens } from "../src/integrations/github/app-token.js";
import { createGitHubClient } from "../src/integrations/github/client.js";
import { createGitHubConnector, createResolvingGitHubClient, githubConnectorRow, listConnectors } from "../src/integrations/github/connector.js";
import { REPO_POLICY_LIST_PATH, repoPolicyRoutes, unreachedWorkspaceRepos } from "../src/integrations/github/repo-policy-routes.js";
import type { GitHubAppConversion, GitHubAppPort } from "../src/integrations/types.js";
import { events, loopEnv } from "./loop-helpers.js";
import type { LoopEnv } from "./loop-helpers.js";

const T0 = "2026-12-22T12:00:00.000Z";
const APP_ID = 2_400_001;
const OTHER_APP_ID = 2_400_002;
const INSTALLATION = 180_170_670;
const SLUG = "loomwright-studio-b92b3c";
const OWNER = "owner-one";
const PEM = generateKeyPairSync("rsa", { modulusLength: 2048, publicKeyEncoding: { type: "spki", format: "pem" }, privateKeyEncoding: { type: "pkcs1", format: "pem" } }).privateKey;
const CONVERSION: GitHubAppConversion = { app_id: APP_ID, slug: SLUG, name: SLUG, owner_login: OWNER, html_url: `https://github.com/apps/${SLUG}`, client_id: "Iv1.abc" };

class FakeKeychain implements KeychainReader, KeychainWriter, KeychainDeleter {
  readonly items = new Map<string, string>();
  read(service: string): string | undefined {
    return this.items.get(service);
  }
  add(service: string, _account: string, secret: string): void {
    if (this.items.has(service)) throw new Error("exists");
    this.items.set(service, secret);
  }
  delete(service: string): boolean {
    return this.items.delete(service);
  }
}

interface World {
  env: LoopEnv;
  keychain: FakeKeychain;
  tokens: GitHubAppTokens;
  port: GitHubAppPort;
  fetch: typeof fetch;
  calls: string[];
  bearers: string[];
  issued: string[];
  /** What `GET /app` answers: the App the JWT's `iss` names, unless overridden. */
  appStatus: number;
  appSlug: string;
  /** Overrides `GET /app`'s `html_url` and `client_id` when set (the parser's shape rules). */
  appExtra: Record<string, unknown> | undefined;
  installations: Array<{ id: number; account: { login: string } }>;
  installationsStatus: number;
  mintStatus: number;
  /** D177: GitHub shows the App to anyone (`GET /apps/{slug}` without credentials answers 200). */
  publicApp: boolean;
  /** D177: tokens minted for the second installation (5000, on `org`), which reaches `org/hub`. */
  orgIssued: string[];
}

let w: World;

function makeWorld(): World {
  const env = loopEnv(T0);
  const keychain = new FakeKeychain();
  const world = { env, keychain, calls: [], bearers: [], issued: [], appStatus: 200, appSlug: SLUG, installations: [{ id: INSTALLATION, account: { login: OWNER } }], installationsStatus: 200, mintStatus: 201, publicApp: false, orgIssued: [] } as unknown as World;
  const json = (body: unknown, status: number): Response => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  const issOf = (jwt: string): string | undefined => {
    try {
      return (JSON.parse(Buffer.from(jwt.split(".")[1] ?? "", "base64url").toString("utf8")) as { iss?: string }).iss;
    } catch {
      return undefined;
    }
  };
  world.fetch = (async (input: unknown, init?: RequestInit) => {
    const url = new URL(String(input));
    const method = init?.method ?? "GET";
    const bearer = (new Headers(init?.headers).get("authorization") ?? "").replace(/^Bearer /, "");
    world.calls.push(`${method} ${url.pathname}`);
    world.bearers.push(bearer);
    if (method === "GET" && url.pathname === "/app") {
      if (world.appStatus !== 200) return json({ message: "no" }, world.appStatus);
      const iss = Number(issOf(bearer));
      return json({ id: iss, slug: iss === APP_ID ? world.appSlug : "someone-elses-app", name: "n", owner: { login: OWNER }, html_url: `https://github.com/apps/${world.appSlug}`, client_id: "Iv1.abc", ...(world.appExtra ?? {}) }, 200);
    }
    if (method === "GET" && url.pathname === "/app/installations") {
      return world.installationsStatus === 200 ? json(world.installations, 200) : json({ message: "no" }, world.installationsStatus);
    }
    if (method === "POST" && url.pathname === `/app/installations/${INSTALLATION}/access_tokens`) {
      if (world.mintStatus !== 201) return json({ message: "no" }, world.mintStatus);
      const token = `ghs_${String(world.issued.length + 1).padStart(36, "x")}`;
      world.issued.push(token);
      return json({ token, expires_at: "2026-12-22T13:00:00.000Z", permissions: { ...GITHUB_APP_PERMISSIONS }, repository_selection: "selected" }, 201);
    }
    if (url.pathname === "/installation/repositories" && world.issued.includes(bearer)) {
      if (world.orgIssued.includes(bearer)) return json({ total_count: 1, repositories: [{ full_name: "org/hub", private: true }] }, 200);
      return json({ total_count: 1, repositories: [{ full_name: `${OWNER}/studio-sandbox`, private: false }] }, 200);
    }
    if (method === "POST" && url.pathname === "/app/installations/5000/access_tokens") {
      const token = `ghs_org${String(world.orgIssued.length + 1).padStart(33, "x")}`;
      world.orgIssued.push(token);
      world.issued.push(token);
      return json({ token, expires_at: "2026-12-22T13:00:00.000Z", permissions: { ...GITHUB_APP_PERMISSIONS }, repository_selection: "selected" }, 201);
    }
    if (method === "GET" && url.pathname.startsWith("/apps/")) {
      return world.publicApp && bearer === "" ? json({ slug: url.pathname.slice(6) }, 200) : json({ message: "Not Found" }, 404);
    }
    return json({ message: "Not Found" }, 404);
  }) as typeof fetch;
  world.tokens = createGitHubAppTokens({ keychain, fetch: world.fetch, now: env.now });
  world.port = createGitHubAppPort({
    keychain,
    writer: keychain,
    deleter: keychain,
    tokens: world.tokens,
    clientFor: (tokenProvider) => createGitHubClient({ tokenProvider, fetch: world.fetch, now: env.now }),
  });
  return world;
}

beforeEach(() => {
  w = makeWorld();
});
afterEach(() => {
  w.env.cleanup();
});

const store = (): LoopEnv["store"] => w.env.store;
const connector = () =>
  createGitHubConnector({
    keychain: w.keychain,
    writer: w.keychain,
    deleter: w.keychain,
    tokens: w.tokens,
    clientFor: (_readToken, keychain) => createResolvingGitHubClient({ keychain, fetch: w.fetch, now: w.env.now }, w.tokens),
  });

async function installApp(): Promise<void> {
  expect((await w.port.storeApp(store(), CONVERSION, PEM, w.env.now)).ok).toBe(true);
  expect((await w.port.recordInstallation(store(), INSTALLATION, w.env.now)).ok).toBe(true);
}

function route(routes: readonly ContributedRoute[], method: string, path: string): ContributedRoute {
  const found = routes.find((r) => r.method === method && r.path === path);
  if (found === undefined) throw new Error(`no route ${method} ${path}`);
  return found;
}

async function reconnect(body: unknown): Promise<{ status: number; body: Record<string, unknown> }> {
  const r = route(githubAppReconnectRoutes({ port: w.port, fetch: w.fetch }), "POST", GITHUB_APP_RECONNECT_PATH);
  const res = await r.handler({ store: store(), now: w.env.now, body, query: {}, params: {} } as never);
  return { status: res.status, body: res.body as Record<string, unknown> };
}

function expectNoSecret(...values: unknown[]): void {
  const keyBody = PEM.split("\n").filter((l) => l !== "" && !l.startsWith("-----"))[3] ?? "";
  const needles = [PEM, keyBody, ...w.bearers.filter((b) => b.length > 10), ...w.issued];
  const stored = JSON.stringify(store().prepare("SELECT * FROM connectors").all()) + JSON.stringify(store().prepare("SELECT * FROM events").all());
  for (const n of needles) for (const h of [stored, ...values.map((v) => JSON.stringify(v))]) expect(h.includes(n), "a secret was found").toBe(false);
}

describe("Disconnect keeps the App it leaves on GitHub (D176)", () => {
  it("an App connection's slug and id become the previous App; the key items go", async () => {
    await installApp();
    const out = await connector().disconnect(store(), w.env.now);
    expect(out.ok).toBe(true);
    const row = githubConnectorRow(store());
    expect(row).toMatchObject({ status: "disconnected", app_slug: null, installation_id: null, previous_app_slug: SLUG, previous_app_id: APP_ID });
    expect(listConnectors(store())[0]).toMatchObject({ previous_app_slug: SLUG, previous_app_reconnectable: true });
    // The id is internal: the view names the slug only.
    expect(listConnectors(store())[0]).not.toHaveProperty("previous_app_id");
    for (const s of [GITHUB_APP_ID_SERVICE, GITHUB_APP_SLUG_SERVICE, GITHUB_APP_KEY_SERVICE, GITHUB_APP_INSTALLATION_SERVICE]) expect(w.keychain.items.has(s)).toBe(false);
  });

  it("a token connection leaves no previous App", async () => {
    store().prepare("INSERT INTO connectors (kind, status, method, created_at, updated_at) VALUES ('github', 'connected', 'token', ?, ?)").run(T0, T0);
    await connector().disconnect(store(), w.env.now);
    expect(githubConnectorRow(store())).toMatchObject({ previous_app_slug: null, previous_app_id: null });
  });

  it("an id the Keychain no longer holds keeps the slug alone; Reconnect then says no previous App", async () => {
    await installApp();
    w.keychain.items.delete(GITHUB_APP_ID_SERVICE);
    await connector().disconnect(store(), w.env.now);
    expect(githubConnectorRow(store())).toMatchObject({ previous_app_slug: SLUG, previous_app_id: null });
    // The view says it cannot be reconnected, so the app never offers what the kernel would refuse.
    expect(listConnectors(store())[0]).toMatchObject({ previous_app_slug: SLUG, previous_app_reconnectable: false });
    expect((await reconnect({ key: PEM })).body).toMatchObject({ error: "no_previous_app" });
  });
});

describe("POST /connectors/github/app/reconnect (D176)", () => {
  async function leftOnGitHub(): Promise<void> {
    await installApp();
    await connector().disconnect(store(), w.env.now);
    w.calls.length = 0;
  }

  it("is one of the App routes the integrations part serves", () => {
    expect(githubAppRoutes({ port: w.port, fetch: w.fetch }).some((r) => r.method === "POST" && r.path === GITHUB_APP_RECONNECT_PATH)).toBe(true);
  });

  it("reconnects the previous App with a new key: two GETs, the port's mint, connected, the previous App forgotten", async () => {
    await leftOnGitHub();
    const res = await reconnect({ key: PEM });
    expect(res.status).toBe(200);
    expect(res.body["connector"]).toMatchObject({ status: "connected", method: "app", app_slug: SLUG, installation_id: INSTALLATION, previous_app_slug: null });
    expect(w.calls.slice(0, 3)).toEqual(["GET /app", "GET /app/installations", `POST /app/installations/${INSTALLATION}/access_tokens`]);
    expect(githubConnectorRow(store())).toMatchObject({ previous_app_slug: null, previous_app_id: null });
    expect(w.keychain.items.get(GITHUB_APP_ID_SERVICE)).toBe(String(APP_ID));
    expect(events(store(), "connector_status").at(-1)?.payload).toMatchObject({ status: "connected" });
    expectNoSecret(res);
  });

  it.each([
    ["no previous App is known", async () => undefined, { key: PEM }, "no_previous_app", 409],
    [
      "something is connected now",
      async () => {
        await installApp();
        store().prepare("UPDATE connectors SET previous_app_slug = 'loomwright-studio-old111', previous_app_id = 5").run();
      },
      { key: PEM },
      "already_connected",
      409,
    ],
  ])("refuses when %s, calling nothing on GitHub", async (_name, arrange, body, error, status) => {
    await arrange();
    w.calls.length = 0;
    const res = await reconnect(body);
    expect(res).toMatchObject({ status, body: { error } });
    expect(w.calls).toEqual([]);
  });

  it("an off-shape body is 400 and never echoes it", async () => {
    await leftOnGitHub();
    for (const body of [undefined, {}, { key: 7 }, { key: "" }, { key: "x".repeat(20_000) }]) {
      const res = await reconnect(body);
      expect(res).toMatchObject({ status: 400, body: { error: "invalid_body" } });
    }
    expect(w.calls).toEqual([]);
  });

  it("a file that is not a private key is key_invalid, before any call", async () => {
    await leftOnGitHub();
    const res = await reconnect({ key: "-----BEGIN NOTHING-----\nabc\n-----END NOTHING-----" });
    expect(res).toMatchObject({ status: 422, body: { error: "key_invalid" } });
    expect(w.calls).toEqual([]);
  });

  it.each([
    ["GitHub refuses the key (401)", () => void (w.appStatus = 401), "key_rejected"],
    ["GitHub knows no such App (404)", () => void (w.appStatus = 404), "key_rejected"],
    ["GitHub answers 500", () => void (w.appStatus = 500), "github_unreachable"],
    ["the key is another App's (GET /app names another slug)", () => void (w.appSlug = "loomwright-studio-other1"), "key_mismatch"],
    ["GET /app names an html_url off github.com", () => void (w.appExtra = { html_url: "https://evil.example/apps/x" }), "github_unreachable"],
    ["GET /app has an empty client_id", () => void (w.appExtra = { client_id: "" }), "github_unreachable"],
    ["the installations list fails", () => void (w.installationsStatus = 502), "github_unreachable"],
    ["the App is installed nowhere", () => void (w.installations = []), "app_not_installed"],
  ])("%s: %s, nothing stored, the previous App kept", async (_name, arrange, error) => {
    await leftOnGitHub();
    arrange();
    const res = await reconnect({ key: PEM });
    expect(res.body).toMatchObject({ error });
    expect(typeof res.body["message"]).toBe("string");
    expect(w.keychain.items.has(GITHUB_APP_KEY_SERVICE)).toBe(false);
    expect(githubConnectorRow(store())).toMatchObject({ status: "disconnected", previous_app_slug: SLUG, previous_app_id: APP_ID });
    expect(w.calls.some((c) => c.startsWith("POST"))).toBe(false);
    expectNoSecret(res);
  });

  it("a key for a different App id is key_mismatch", async () => {
    await leftOnGitHub();
    store().prepare("UPDATE connectors SET previous_app_id = ?").run(OTHER_APP_ID);
    expect((await reconnect({ key: PEM })).body).toMatchObject({ error: "key_mismatch" });
  });

  it("a failed install removes the stored key again; the previous App stays recorded", async () => {
    await leftOnGitHub();
    w.mintStatus = 401;
    const res = await reconnect({ key: PEM });
    expect(res).toMatchObject({ status: 502, body: { error: "install_failed" } });
    expect(w.keychain.items.has(GITHUB_APP_KEY_SERVICE)).toBe(false);
    expect(githubConnectorRow(store())).toMatchObject({ previous_app_slug: SLUG, previous_app_id: APP_ID });
    expect(githubConnectorRow(store())?.status).not.toBe("connected");
    expectNoSecret(res);
  });

  it("every refusal has a fixed answer", () => {
    expect([...GITHUB_APP_RECONNECT_REFUSALS].sort()).toEqual(
      ["already_connected", "app_not_installed", "github_unreachable", "install_failed", "key_invalid", "key_mismatch", "key_rejected", "no_previous_app"].sort(),
    );
  });

  it("picks the previous account's installation, else the App owner's, else the only one", () => {
    const two = [
      { id: 1, login: "vendsy" },
      { id: 2, login: "Owner-One" },
    ];
    expect(pickInstallation(two, "owner-one", "x")).toBe(2);
    expect(pickInstallation(two, null, "VENDSY")).toBe(1);
    expect(pickInstallation(two, null, "nobody")).toBeUndefined();
    expect(pickInstallation([{ id: 9, login: "a" }], null, "nobody")).toBe(9);
    expect(pickInstallation([], "a", "b")).toBeUndefined();
  });
});

describe("GET /repos/policy answers unreached (D176)", () => {
  const saveWorkspace = (path: string, repo: string | null): void => {
    store().prepare("INSERT INTO saved_workspaces (path, repo, added_at, last_used_at) VALUES (?, ?, ?, ?)").run(path, repo, T0, T0);
  };

  it("lists each saved workspace repo the App does not reach, with same_account against the installation's account", async () => {
    await installApp();
    saveWorkspace("/w/sandbox", `${OWNER}/studio-sandbox`);
    saveWorkspace("/w/lw", `${OWNER}/loomwright`);
    saveWorkspace("/w/lw2", `OWNER-ONE/Loomwright`);
    saveWorkspace("/w/hub", "vendsy/hub");
    saveWorkspace("/w/none", null);
    const r = route(repoPolicyRoutes(), "GET", REPO_POLICY_LIST_PATH);
    const res = await r.handler({ store: store(), now: w.env.now, body: undefined, query: {}, params: {} } as never);
    expect(res.status).toBe(200);
    expect((res.body as { unreached: unknown }).unreached).toEqual([
      { repo: `${OWNER}/loomwright`, same_account: true },
      { repo: "vendsy/hub", same_account: false },
    ]);
  });

  it("is empty with a token connection, or nothing connected", async () => {
    saveWorkspace("/w/hub", "vendsy/hub");
    expect(unreachedWorkspaceRepos(store())).toEqual([]);
    store().prepare("INSERT INTO connectors (kind, status, method, account_login, reachable_repos_json, created_at, updated_at) VALUES ('github', 'connected', 'token', 'u', '[]', ?, ?)").run(T0, T0);
    expect(unreachedWorkspaceRepos(store())).toEqual([]);
  });

  it("an App whose account is not known reads same_account null", async () => {
    await installApp();
    store().prepare("UPDATE connectors SET account_login = NULL").run();
    saveWorkspace("/w/hub", "vendsy/hub");
    expect(unreachedWorkspaceRepos(store())).toEqual([{ repo: "vendsy/hub", same_account: null }]);
  });
});

describe("the App's name and its rename on GitHub (D176)", () => {
  it("names the App lw-studio-<login>: lowercased, at most 34 characters, no trailing hyphen, no random suffix", async () => {
    const { githubAppName } = await import("../src/integrations/github/app-setup.js");
    expect(githubAppName("VikashRuhilGit")).toBe("lw-studio-vikashruhilgit");
    expect(githubAppName("a".repeat(39))).toBe(`lw-studio-${"a".repeat(24)}`);
    expect(githubAppName("a".repeat(39)).length).toBe(34);
    expect(githubAppName(`${"b".repeat(23)}-cd`)).toBe(`lw-studio-${"b".repeat(23)}`);
    expect(githubAppName(null)).toBe("lw-studio");
    expect(githubAppName("bad/login")).toBe("lw-studio");
  });

  it("a verify (refresh) records the slug GitHub has now after a rename, in the row and the Keychain, with one event", async () => {
    await installApp();
    w.appSlug = "lw-studio";
    const before = events(store(), "connector_status").length;
    const out = await connector().refreshRepos(store(), w.env.now);
    expect(out.ok).toBe(true);
    expect(githubConnectorRow(store())?.app_slug).toBe("lw-studio");
    expect(w.keychain.items.get(GITHUB_APP_SLUG_SERVICE)).toBe("lw-studio");
    expect(events(store(), "connector_status").length).toBe(before + 1);
    // The connection itself is unchanged: same installation, still connected.
    expect(githubConnectorRow(store())).toMatchObject({ status: "connected", installation_id: INSTALLATION });
    expectNoSecret(out);
  });

  it("an unchanged slug, or GET /app failing, changes nothing", async () => {
    await installApp();
    const before = events(store(), "connector_status").length;
    await connector().refreshRepos(store(), w.env.now);
    expect(events(store(), "connector_status").length).toBe(before);
    w.appStatus = 500;
    w.appSlug = "lw-studio";
    await connector().refreshRepos(store(), w.env.now);
    expect(githubConnectorRow(store())?.app_slug).toBe(SLUG);
    expect(w.keychain.items.get(GITHUB_APP_SLUG_SERVICE)).toBe(SLUG);
  });

  it("Re-detect calls the injected slug refresh; the shipped refresh is a no-op with no App in use", async () => {
    const seen: string[] = [];
    const routes = repoPolicyRoutes({
      client: () => ({ getRepoInfo: async () => ({ ok: false }) }) as never,
      refreshAppSlug: async () => void seen.push("refresh"),
    });
    const r = route(routes, "POST", "/repos/policy/:owner/:repo/detect");
    const res = await r.handler({ store: store(), now: w.env.now, body: undefined, query: {}, params: { owner: OWNER, repo: "studio-sandbox" } } as never);
    expect(res.status).toBe(200);
    expect(seen).toEqual(["refresh"]);
    await connector().refreshAppSlug?.(store(), w.env.now);
    expect(w.calls).toEqual([]);
  });
});

describe("D177: the App public, and installed on more than one account", () => {
  it("a refresh records whether the App is public (GitHub asked without credentials), with no event; the view says so", async () => {
    await installApp();
    w.publicApp = true;
    const before = events(store(), "connector_status").length;
    expect((await connector().refreshRepos(store(), w.env.now)).ok).toBe(true);
    expect(githubConnectorRow(store())?.app_public).toBe(1);
    expect(listConnectors(store()).find((c) => c.kind === "github")?.app_public).toBe(true);
    expect(events(store(), "connector_status").length).toBe(before);
    // The public check sent no credential.
    const i = w.calls.findIndex((c) => c.startsWith("GET /apps/"));
    expect(i).toBeGreaterThanOrEqual(0);
    expect(w.bearers[i]).toBe("");
    // A later refresh that finds it private again records that.
    w.publicApp = false;
    await connector().refreshRepos(store(), w.env.now);
    expect(githubConnectorRow(store())?.app_public).toBe(0);
    expectNoSecret();
  });

  it("a private App reads false; Disconnect forgets it", async () => {
    await installApp();
    await connector().refreshRepos(store(), w.env.now);
    expect(listConnectors(store()).find((c) => c.kind === "github")?.app_public).toBe(false);
    await connector().disconnect(store(), w.env.now);
    expect(githubConnectorRow(store())?.app_public).toBeNull();
  });

  it("a refresh reaches every installation's repos: org/hub on the org's installation is reached, and no longer unreached", async () => {
    await installApp();
    store().prepare("INSERT INTO saved_workspaces (path, repo, added_at, last_used_at) VALUES (?, ?, ?, ?)").run("/w/hub", "org/hub", T0, T0);
    expect(unreachedWorkspaceRepos(store()).map((u) => u.repo)).toEqual(["org/hub"]);
    w.installations = [
      { id: INSTALLATION, account: { login: OWNER } },
      { id: 5000, account: { login: "org" } },
    ];
    expect((await connector().refreshRepos(store(), w.env.now)).ok).toBe(true);
    expect(listConnectors(store()).find((c) => c.kind === "github")?.reachable_repos).toEqual([`${OWNER}/studio-sandbox`, "org/hub"]);
    expect(unreachedWorkspaceRepos(store())).toEqual([]);
    // The stored installation is unchanged.
    expect(githubConnectorRow(store())).toMatchObject({ status: "connected", installation_id: INSTALLATION });
    expectNoSecret();
  });

  it("when the installations cannot be listed, the stored installation's repos stand", async () => {
    await installApp();
    w.installationsStatus = 500;
    expect((await connector().refreshRepos(store(), w.env.now)).ok).toBe(true);
    expect(listConnectors(store()).find((c) => c.kind === "github")?.reachable_repos).toEqual([`${OWNER}/studio-sandbox`]);
  });
});
