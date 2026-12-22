// D177: one GitHub App installed on more than one account (the owner's, and an
// org's such as `vendsy`), and whether the App is public.
//
// Every test injects `fetch` and a fake Keychain: none reaches the network or
// the real Keychain. The fake GitHub holds two installations: 4242 on `me`
// (the stored one) with `me/a`, and 5000 on `org` with `org/hub`. An
// installation token reaches only its own installation's repos, and a scoped
// mint naming a repo the installation does not hold answers 422, as GitHub does.
import { generateKeyPairSync } from "node:crypto";
import { describe, expect, it } from "vitest";
import type { KeychainReader } from "../src/auth/keychain.js";
import {
  GITHUB_APP_ID_SERVICE,
  GITHUB_APP_INSTALLATION_SERVICE,
  GITHUB_APP_KEY_SERVICE,
  GITHUB_APP_SLUG_SERVICE,
  createGitHubAppTokens,
  encodeAppKey,
} from "../src/integrations/github/app-token.js";
import { createGitHubClient, getAppIsPublic, repoOfPath, resolveGitHubTokenProvider } from "../src/integrations/github/client.js";

const KEY = generateKeyPairSync("rsa", { modulusLength: 2048, publicKeyEncoding: { type: "spki", format: "pem" }, privateKeyEncoding: { type: "pkcs1", format: "pem" } });
const START = Date.parse("2026-12-22T12:00:00.000Z");
const HOUR = 3_600_000;

const INSTALLS: Record<number, { readonly account: string; readonly repos: readonly string[] }> = {
  4242: { account: "me", repos: ["me/a"] },
  5000: { account: "org", repos: ["org/hub"] },
};

interface Call {
  readonly method: string;
  readonly path: string;
  readonly authorization: string | null;
}

function env(opts: { readonly publicSlugs?: readonly string[]; readonly failMintOf?: number } = {}) {
  const calls: Call[] = [];
  const tokenInstall = new Map<string, number>();
  let n = 0;
  const keychain = new Map<string, string>([
    [GITHUB_APP_ID_SERVICE, "987654"],
    [GITHUB_APP_SLUG_SERVICE, "lw-studio"],
    [GITHUB_APP_INSTALLATION_SERVICE, "4242"],
    [GITHUB_APP_KEY_SERVICE, encodeAppKey(KEY.privateKey) ?? ""],
  ]);
  const reader: KeychainReader = { read: (service) => keychain.get(service) };
  const json = (body: unknown, status: number): Response => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  const installOf = (authorization: string | null): number | undefined => tokenInstall.get((authorization ?? "").replace(/^Bearer /, ""));

  const fetchFn = (async (input: unknown, init?: RequestInit) => {
    const url = new URL(String(input));
    const method = init?.method ?? "GET";
    const authorization = new Headers(init?.headers).get("authorization");
    calls.push({ method, path: url.pathname, authorization });
    const mint = /^\/app\/installations\/(\d+)\/access_tokens$/.exec(url.pathname);
    if (method === "POST" && mint !== null) {
      const id = Number(mint[1]);
      const inst = INSTALLS[id];
      if (inst === undefined || opts.failMintOf === id) return json({ message: "Not Found" }, 404);
      const body = typeof init?.body === "string" ? (JSON.parse(init.body) as { repositories?: string[] }) : {};
      for (const name of body.repositories ?? []) if (!inst.repos.includes(`${inst.account}/${name}`)) return json({ message: "There is at least one repository that does not exist" }, 422);
      n += 1;
      const token = `ghs_${String(id)}${String(n).padStart(32, "x")}`;
      tokenInstall.set(token, id);
      return json({ token, expires_at: new Date(START + HOUR).toISOString(), permissions: { metadata: "read", pull_requests: "write" } }, 201);
    }
    if (url.pathname === "/app/installations") {
      return json(Object.entries(INSTALLS).map(([id, i]) => ({ id: Number(id), account: { login: i.account } })), 200);
    }
    if (url.pathname === "/installation/repositories") {
      const id = installOf(authorization);
      if (id === undefined) return json({ message: "Bad credentials" }, 401);
      return json({ total_count: 1, repositories: (INSTALLS[id]?.repos ?? []).map((full_name) => ({ full_name, private: true })) }, 200);
    }
    const apps = /^\/apps\/([a-z0-9-]+)$/.exec(url.pathname);
    if (apps !== null) return (opts.publicSlugs ?? []).includes(apps[1] as string) && authorization === null ? json({ slug: apps[1] }, 200) : json({ message: "Not Found" }, 404);
    const holder = /^\/repos\/([^/]+)\/([^/]+)\/installation$/.exec(url.pathname);
    if (holder !== null) {
      const full = `${holder[1]}/${holder[2]}`;
      const found = Object.entries(INSTALLS).find(([, i]) => i.repos.includes(full));
      return found === undefined ? json({ message: "Not Found" }, 404) : json({ id: Number(found[0]) }, 200);
    }
    const repo = /^\/repos\/([^/]+)\/([^/]+)$/.exec(url.pathname);
    if (repo !== null) {
      const full = `${repo[1]}/${repo[2]}`;
      const id = installOf(authorization);
      return id !== undefined && INSTALLS[id]?.repos.includes(full) ? json({ default_branch: "main", private: true }, 200) : json({ message: "Not Found" }, 404);
    }
    return json({ message: "Not Found" }, 404);
  }) as typeof fetch;

  const now = (): Date => new Date(START);
  const tokens = createGitHubAppTokens({ keychain: reader, fetch: fetchFn, now });
  const client = createGitHubClient({ fetch: fetchFn, now, keychain: reader, tokenProvider: resolveGitHubTokenProvider(reader, tokens) });
  const paths = (): string[] => calls.map((c) => `${c.method} ${c.path}`);
  return { calls, paths, tokens, client, fetchFn, installOf };
}

describe("D177: an App installed on more than one account", () => {
  it("a repo on the stored installation costs no lookup: one mint, one read", async () => {
    const e = env();
    const res = await e.client.getRepoInfo("me/a");
    expect(res.ok).toBe(true);
    expect(e.paths()).toEqual(["POST /app/installations/4242/access_tokens", "GET /repos/me/a"]);
  });

  it("a repo on another account's installation: the 404 asks GitHub which installation holds it, mints that one's token and retries once", async () => {
    const e = env();
    const res = await e.client.getRepoInfo("org/hub");
    expect(res.ok).toBe(true);
    expect(e.paths()).toEqual([
      "POST /app/installations/4242/access_tokens",
      "GET /repos/org/hub",
      "GET /repos/org/hub/installation",
      "POST /app/installations/5000/access_tokens",
      "GET /repos/org/hub",
    ]);
    // The lookup is sent with the App JWT, never an installation token.
    const lookup = e.calls.find((c) => c.path === "/repos/org/hub/installation");
    expect(e.installOf(lookup?.authorization ?? null)).toBeUndefined();
    expect(lookup?.authorization?.startsWith("Bearer ")).toBe(true);
    // The retry carried installation 5000's token.
    expect(e.installOf(e.calls.at(-1)?.authorization ?? null)).toBe(5000);
  });

  it("once known, the repo's installation is used first: no 404, no second lookup, no second mint", async () => {
    const e = env();
    await e.client.getRepoInfo("org/hub");
    const before = e.calls.length;
    const again = await e.client.getRepoInfo("org/hub");
    expect(again.ok).toBe(true);
    expect(e.paths().slice(before)).toEqual(["GET /repos/org/hub"]);
    expect(e.installOf(e.calls.at(-1)?.authorization ?? null)).toBe(5000);
  });

  it("a repo no installation holds stays not found: one lookup, no other mint, the 404 is the answer", async () => {
    const e = env();
    const res = await e.client.getRepoInfo("x/none");
    expect(res.ok).toBe(false);
    expect(e.paths()).toEqual(["POST /app/installations/4242/access_tokens", "GET /repos/x/none", "GET /repos/x/none/installation"]);
  });

  it("another installation's rejected mint does not mark the connection broken (lastMintFailure stays clear)", async () => {
    const e = env({ failMintOf: 5000 });
    const res = await e.client.getRepoInfo("org/hub");
    expect(res.ok).toBe(false);
    expect(e.tokens.lastMintFailure).toBeUndefined();
  });

  it("a scoped mint for another account's repo: 422 on the stored installation, one lookup, minted on the holder's", async () => {
    const e = env();
    const res = await e.tokens.mintScoped({ repositories: ["hub"], permissions: { pull_requests: "write" } }, "org/hub");
    expect(res.ok).toBe(true);
    expect(e.paths()).toEqual([
      "POST /app/installations/4242/access_tokens",
      "GET /repos/org/hub/installation",
      "POST /app/installations/5000/access_tokens",
    ]);
  });

  it("a scoped mint for the stored installation's repo sends one mint and nothing else", async () => {
    const e = env();
    const res = await e.tokens.mintScoped({ repositories: ["a"], permissions: { pull_requests: "write" } }, "me/a");
    expect(res.ok).toBe(true);
    expect(e.paths()).toEqual(["POST /app/installations/4242/access_tokens"]);
  });

  it("reachableAcrossInstallations lists every installation's repos, in installation order", async () => {
    const e = env();
    expect(await e.tokens.reachableAcrossInstallations?.()).toEqual(["me/a", "org/hub"]);
    expect(e.paths()).toContain("GET /app/installations");
  });

  it("repoOfPath reads the repo a /repos path is about, and nothing else", () => {
    expect(repoOfPath("/repos/org/hub/pulls/3")).toBe("org/hub");
    expect(repoOfPath("/repos/org/hub?x=1")).toBe("org/hub");
    expect(repoOfPath("/installation/repositories")).toBeUndefined();
    expect(repoOfPath(undefined)).toBeUndefined();
  });
});

describe("D177: whether the App is public", () => {
  it("asks GitHub without any credential: 200 is public, 404 is private, a bad slug is unknown and sends nothing", async () => {
    const e = env({ publicSlugs: ["lw-studio"] });
    expect(await getAppIsPublic("lw-studio", { fetch: e.fetchFn })).toBe(true);
    expect(await getAppIsPublic("loomwright-studio-b92b3c", { fetch: e.fetchFn })).toBe(false);
    expect(await getAppIsPublic("Not A Slug", { fetch: e.fetchFn })).toBeUndefined();
    expect(e.calls.map((c) => [c.path, c.authorization])).toEqual([
      ["/apps/lw-studio", null],
      ["/apps/loomwright-studio-b92b3c", null],
    ]);
  });

  it("the holder answers the same through appIsPublic", async () => {
    const e = env({ publicSlugs: ["lw-studio"] });
    expect(await e.tokens.appIsPublic?.("lw-studio")).toBe(true);
  });
});
