// A connector whose service registers no client (D212): the owner brings a client ID and secret made at the service.
// Checked end to end over the fake server and the fake Keychain (`fixtures/mcp-fake.ts`), with a definition of the
// tests' own, because no shipped service uses it yet: the client is checked, sent to the token endpoint only, kept in
// its own Keychain item and used again; the account's address is read, recorded and compared; and no secret reaches a
// row, an event, an answer or a log. Never the real network, the Keychain or an account.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { accountAddressOf, sameAccount, sameMailbox, typedAddress } from "../src/integrations/mcp/account.js";
import { createMcpConnector } from "../src/integrations/mcp/connector.js";
import type { McpConnector, McpServerDefinition } from "../src/integrations/mcp/connector.js";
import { mcpClientKeychainService, mcpKeychainService, readMcpCredential, readOwnerClient } from "../src/integrations/mcp/credential.js";
import type { McpOwnerClient } from "../src/integrations/mcp/credential.js";
import { mcpRoutes } from "../src/integrations/mcp/routes.js";
import { mcpRow } from "../src/integrations/mcp/rows.js";
import { fakeKeychain, startFakeMcp } from "./fixtures/mcp-fake.js";
import type { FakeKeychain, FakeMcp, FakeMcpOptions } from "./fixtures/mcp-fake.js";
import { loopEnv } from "./loop-helpers.js";
import type { LoopEnv } from "./loop-helpers.js";

const CLIENT: McpOwnerClient = { client_id: "123-abc.apps.example.test", client_secret: "OWNER-secret_abc123" };
const OTHER: McpOwnerClient = { client_id: "456-def.apps.example.test", client_secret: "OTHER-secret_def456" };
const ID_PATTERN = /^\d+-[a-z0-9]+\.apps\.example\.test$/;
const ADDRESS = "owner@example.test";

let env: LoopEnv;
let logs: string[];
const cleanups: (() => Promise<void> | void)[] = [];

beforeEach(() => {
  env = loopEnv("2026-12-25T10:00:00.000Z");
  logs = [];
  for (const method of ["log", "info", "warn", "error", "debug"] as const) vi.spyOn(console, method).mockImplementation((...args: unknown[]) => void logs.push(args.map(String).join(" ")));
});

afterEach(async () => {
  for (const c of cleanups.splice(0).reverse()) await c();
  vi.restoreAllMocks();
  env.cleanup();
});

interface Rig {
  readonly f: FakeMcp;
  readonly kc: FakeKeychain;
  readonly connector: McpConnector;
}

async function rig(options: FakeMcpOptions = {}, def: Partial<McpServerDefinition> = {}): Promise<Rig> {
  const f = await startFakeMcp({ registration: false, ownerClient: { id: CLIENT.client_id, secret: CLIENT.client_secret }, ...options });
  f.idClaims = { email: ADDRESS, email_verified: true };
  const kc = fakeKeychain();
  const connector = createMcpConnector({
    keychain: kc.reader,
    writer: kc.writer,
    deleter: kc.deleter,
    serverFor: () => ({ url: f.mcpUrl, scope: "openid email", ownerClient: { idPattern: ID_PATTERN }, account: "id_token", ...def }),
    allowLoopbackHttp: true,
  });
  cleanups.push(async () => {
    connector.cancel("jira");
    await f.close();
  });
  return { f, kc, connector };
}

/** Connect as the owner does: open the window, sign in, come back. */
async function connect(r: Rig, client?: McpOwnerClient, address?: string): Promise<{ ok: boolean; reason?: string; status: number; text: string; url: string }> {
  const opened = await r.connector.connect(env.store, "jira", env.now, client, [], address);
  if (!opened.ok) throw new Error(`connect refused: ${opened.error}`);
  const page = await r.f.browse(opened.authorize_url);
  const outcome = await opened.done;
  return { ok: outcome.ok, ...(outcome.ok ? {} : { reason: outcome.reason }), status: page.status, text: page.text, url: opened.authorize_url };
}

const row = () => mcpRow(env.store, "jira");

describe("connecting with the owner's own client (D212)", () => {
  it("signs in with it, registers nothing, keeps it in its own Keychain item, and records the account's address on the row", async () => {
    const r = await rig();
    const c = await connect(r, { client_id: `  ${CLIENT.client_id}\n`, client_secret: ` ${CLIENT.client_secret} ` });
    expect(c.ok).toBe(true);
    expect(r.f.registrations).toEqual([]);
    expect(new URL(c.url).searchParams.get("client_id")).toBe(CLIENT.client_id);
    // The secret goes to the token endpoint, never into the browser's address.
    expect(c.url).not.toContain(CLIENT.client_secret);
    expect(r.f.tokenRequests.at(-1)?.["client_secret"]).toBe(CLIENT.client_secret);
    expect(row()).toMatchObject({ status: "connected", account_address: ADDRESS });
    expect([...r.kc.items.keys()].sort()).toEqual([mcpKeychainService("jira"), mcpClientKeychainService("jira")].sort());
    expect(readOwnerClient(r.kc.reader, "jira")).toEqual(CLIENT);
  });

  it("renews with it, and keeps the address", async () => {
    const r = await rig();
    await connect(r, CLIENT);
    env.advance(3600 * 1000 - 60 * 1000);
    await r.connector.refreshDue(env.store, env.now());
    expect(r.f.tokenRequests.at(-1)).toMatchObject({ grant_type: "refresh_token", client_secret: CLIENT.client_secret });
    expect(readMcpCredential(r.kc.reader, "jira")?.access_token).toBe(r.f.access());
    expect(row()).toMatchObject({ status: "connected", account_address: ADDRESS });
  });

  it("asks for it when there is none, and refuses one that cannot be right, before any window, request or Keychain write", async () => {
    const r = await rig();
    const answer = async (client?: McpOwnerClient) => {
      const a = await r.connector.connect(env.store, "jira", env.now, client);
      return a.ok ? "opened" : a.error;
    };
    expect(await answer()).toBe("client_required");
    expect(await answer({ ...CLIENT, client_id: "me@example.test" })).toBe("client_id_invalid");
    expect(await answer({ ...CLIENT, client_secret: "" })).toBe("client_secret_invalid");
    expect(await answer({ ...CLIENT, client_secret: "two words here" })).toBe("client_secret_invalid");
    expect(r.f.paths).toEqual([]);
    expect(r.kc.items.size).toBe(0);
    expect(r.connector.oauth.isOpen()).toBe(false);
  });

  it("keeps it through a sign-in the owner did not finish, so the next connect needs nothing typed", async () => {
    const r = await rig();
    const opened = await r.connector.connect(env.store, "jira", env.now, CLIENT);
    if (!opened.ok) throw new Error(opened.error);
    r.connector.cancel("jira");
    await opened.done;
    expect(row()).toBeUndefined();
    expect((await connect(r)).ok).toBe(true);
    expect(readOwnerClient(r.kc.reader, "jira")).toEqual(CLIENT);
  });

  it("a second connect while one is open is refused and does not replace the kept client", async () => {
    const r = await rig();
    await r.connector.connect(env.store, "jira", env.now, CLIENT);
    expect(await r.connector.connect(env.store, "jira", env.now, OTHER)).toMatchObject({ ok: false, error: "connect_in_progress" });
    expect(readOwnerClient(r.kc.reader, "jira")).toEqual(CLIENT);
  });

  it("a client that cannot be stored closes the window and connects nothing", async () => {
    const r = await rig();
    r.kc.failWrites = true;
    expect(await r.connector.connect(env.store, "jira", env.now, CLIENT)).toMatchObject({ ok: false, error: "credential_failed" });
    expect(r.connector.oauth.isOpen()).toBe(false);
    expect(row()).toBeUndefined();
  });

  it("a secret the service does not know ends as client_rejected, with nothing connected", async () => {
    const r = await rig();
    expect(await connect(r, { ...CLIENT, client_secret: "OWNER-mistyped-1" })).toMatchObject({ ok: false, reason: "client_rejected" });
    expect(row()).toBeUndefined();
    // Typed right, it works.
    expect((await connect(r, CLIENT)).ok).toBe(true);
  });

  it("Disconnect deletes it with the sign-in and forgets the address", async () => {
    const r = await rig();
    await connect(r, CLIENT);
    expect(await r.connector.disconnect(env.store, "jira", env.now)).toMatchObject({ ok: true });
    expect(r.kc.items.size).toBe(0);
    expect(row()).toMatchObject({ status: "disconnected", account_address: null });
    expect(await r.connector.connect(env.store, "jira", env.now)).toMatchObject({ ok: false, error: "client_required" });
  });

  it("a service that takes no client of the owner's refuses one", async () => {
    const r = await rig({ registration: true });
    const plain = createMcpConnector({ keychain: r.kc.reader, writer: r.kc.writer, deleter: r.kc.deleter, serverFor: () => ({ url: r.f.mcpUrl }), allowLoopbackHttp: true });
    expect(await plain.connect(env.store, "jira", env.now, CLIENT)).toMatchObject({ ok: false, error: "client_not_accepted" });
    expect(r.kc.items.size).toBe(0);
  });
});

describe("which account signed in (D212)", () => {
  it("a reconnect as the same account, whatever the letter case, works after the sign-in ended", async () => {
    const r = await rig();
    await connect(r, CLIENT);
    r.f.refreshMode = "invalid_grant";
    env.advance(3600 * 1000);
    await r.connector.refreshDue(env.store, env.now());
    expect(row()).toMatchObject({ status: "expired", account_address: ADDRESS });
    r.f.idClaims = { email: "Owner@Example.test" };
    expect((await connect(r)).ok).toBe(true);
    expect(row()?.status).toBe("connected");
  });

  it("a reconnect as another account changes nothing: not the sign-in, the address or the kept client; after Disconnect it connects", async () => {
    const r = await rig();
    await connect(r, CLIENT);
    const before = { row: row(), items: new Map(r.kc.items) };
    // Another account comes with another client: the owner typed one, and the fake accepts it from now on.
    const second = await startFakeMcp({ registration: false, ownerClient: { id: OTHER.client_id, secret: OTHER.client_secret } });
    second.idClaims = { email: "someone.else@example.test" };
    const other = createMcpConnector({
      keychain: r.kc.reader,
      writer: r.kc.writer,
      deleter: r.kc.deleter,
      serverFor: () => ({ url: second.mcpUrl, ownerClient: { idPattern: ID_PATTERN }, account: "id_token" }),
      allowLoopbackHttp: true,
    });
    cleanups.push(() => second.close());
    const as = { ...r, f: second, connector: other };
    const c = await connect(as, OTHER);
    expect(c).toMatchObject({ ok: false, reason: "account_changed", status: 502 });
    expect(c.text).toContain("different account");
    expect(c.text).not.toContain("someone.else");
    expect(row()).toEqual(before.row);
    expect(r.kc.items).toEqual(before.items);

    await other.disconnect(env.store, "jira", env.now);
    expect((await connect(as, OTHER)).ok).toBe(true);
    expect(row()?.account_address).toBe("someone.else@example.test");
  });

  it("the address outlives a sign-in the Keychain lost, so another account is still noticed", async () => {
    const r = await rig();
    await connect(r, CLIENT);
    r.kc.failWrites = true;
    expect(await connect(r)).toMatchObject({ ok: false, reason: "credential_failed" });
    expect(row()).toMatchObject({ status: "expired", account_address: ADDRESS });
    r.kc.failWrites = false;
    r.f.idClaims = { email: "someone.else@example.test" };
    expect(await connect(r)).toMatchObject({ ok: false, reason: "account_changed" });
  });

  it("a service that names no account connects nothing", async () => {
    const r = await rig();
    r.f.idClaims = undefined;
    expect(await connect(r, CLIENT)).toMatchObject({ ok: false, reason: "account_unknown" });
    expect(row()).toBeUndefined();
    expect(r.f.mcpCalls).toEqual([]);
  });

  it("a definition that asks for no account records none", async () => {
    const r = await rig({}, { account: undefined } as unknown as Partial<McpServerDefinition>);
    await connect(r, CLIENT);
    expect(row()).toMatchObject({ status: "connected", account_address: null });
  });

  it("reads an address only from a token made for this client by this server", () => {
    const token = (claims: unknown): string => `h.${Buffer.from(JSON.stringify(claims)).toString("base64url")}.s`;
    const good = { iss: "https://accounts.example.test", aud: "me", email: ADDRESS, email_verified: true };
    const read = (claims: unknown): string | undefined => accountAddressOf(token(claims), "me", "https://accounts.example.test/");
    expect(read(good)).toBe(ADDRESS);
    // Google also writes its issuer without a scheme.
    expect(read({ ...good, iss: "accounts.example.test" })).toBe(ADDRESS);
    expect(read({ ...good, aud: ["other", "me"] })).toBe(ADDRESS);
    for (const bad of [
      { ...good, aud: "someone" },
      { ...good, iss: "https://evil.example.test" },
      { ...good, iss: undefined },
      { ...good, email_verified: false },
      { ...good, email: "no address" },
      { ...good, email: "a@b\u202e" },
      { ...good, email: `${"a".repeat(300)}@example.test` },
      { ...good, email: 7 },
      [],
      null,
    ]) expect(read(bad)).toBeUndefined();
    for (const text of [undefined, "", "a.b", "a.%%%.c", "a.b.c.d"]) expect(accountAddressOf(text, "me", "https://accounts.example.test")).toBeUndefined();
    expect(sameAccount("A@x.test", "a@X.test")).toBe(true);
    expect(sameAccount("a@x.test", "b@x.test")).toBe(false);
  });
});

/** Open a window and leave it, as an owner who stops at the service's page does. */
async function leave(r: Rig, client?: McpOwnerClient, address?: string): Promise<string> {
  const opened = await r.connector.connect(env.store, "jira", env.now, client, [], address);
  if (!opened.ok) throw new Error(opened.error);
  r.connector.cancel("jira");
  await opened.done;
  return opened.authorize_url;
}

const setup = (r: Rig) => {
  const read = r.connector.setup(env.store, "jira");
  return read.ok ? read.setup : read.error;
};
const hintOf = (url: string) => new URL(url).searchParams.get("login_hint");

describe("a setup that is not finished (D226)", () => {
  it("keeps the typed account with the client, names it to the service, and is over once signed in", async () => {
    const r = await rig();
    expect(setup(r)).toBeNull();
    expect(hintOf(await leave(r, CLIENT, ` ${ADDRESS} `))).toBe(ADDRESS);
    expect(setup(r)).toEqual({ account_address: ADDRESS, signed_in_as: null, connection: null });
    // Continuing needs nothing typed again, and still names the account.
    const c = await connect(r);
    expect(c.ok).toBe(true);
    expect(hintOf(c.url)).toBe(ADDRESS);
    expect(setup(r)).toBeNull();
  });

  it("a client kept before Studio asked names no account until the owner says one", async () => {
    const r = await rig();
    expect(hintOf(await leave(r, CLIENT))).toBeNull();
    expect(setup(r)).toEqual({ account_address: null, signed_in_as: null, connection: null });
    await leave(r, undefined, ADDRESS);
    expect(setup(r)).toEqual({ account_address: ADDRESS, signed_in_as: null, connection: null });
    expect(readOwnerClient(r.kc.reader, "jira")).toEqual({ ...CLIENT, account_address: ADDRESS });
  });

  it("a sign-in as another account connects nothing and is named, until the owner says it is that one", async () => {
    const r = await rig();
    r.f.idClaims = { email: "someone.else@example.test" };
    const c = await connect(r, CLIENT, ADDRESS);
    expect(c).toMatchObject({ ok: false, reason: "account_not_expected" });
    expect(c.text).not.toContain("someone.else");
    expect(row()).toBeUndefined();
    expect(setup(r)).toEqual({ account_address: ADDRESS, signed_in_as: "someone.else@example.test", connection: null });
    expect(JSON.stringify(env.store.prepare("SELECT * FROM events").all())).not.toMatch(/@example\.test/);
    expect((await connect(r, undefined, "someone.else@example.test")).ok).toBe(true);
    expect(row()?.account_address).toBe("someone.else@example.test");
  });

  it("an address that is not one is refused before anything is opened or kept", async () => {
    const r = await rig();
    for (const bad of ["", "someone", "a b@example.test", "a@b, c@d"]) {
      expect(await r.connector.connect(env.store, "jira", env.now, CLIENT, [], bad)).toMatchObject({ ok: false, error: "account_address_invalid" });
    }
    expect(r.f.paths).toEqual([]);
    expect(r.kc.items.size).toBe(0);
  });

  it("Remove deletes the kept client, ends an open window, and the next setup starts from nothing", async () => {
    const r = await rig();
    const opened = await r.connector.connect(env.store, "jira", env.now, CLIENT, [], ADDRESS);
    if (!opened.ok) throw new Error(opened.error);
    expect(await r.connector.removeSetup(env.store, "jira", env.now)).toEqual({ ok: true });
    expect(await opened.done).toMatchObject({ ok: false, reason: "cancelled" });
    expect(r.kc.items.size).toBe(0);
    expect(setup(r)).toBeNull();
    expect(row()).toBeUndefined();
    expect(await r.connector.connect(env.store, "jira", env.now)).toMatchObject({ ok: false, error: "client_required" });
    // Nothing left to remove is not a failure.
    expect(await r.connector.removeSetup(env.store, "jira", env.now)).toEqual({ ok: true });
  });

  it("Remove never touches a connection, also one whose sign-in ended", async () => {
    const r = await rig();
    await connect(r, CLIENT, ADDRESS);
    const items = new Map(r.kc.items);
    expect(await r.connector.removeSetup(env.store, "jira", env.now)).toMatchObject({ ok: false, error: "setup_in_use" });
    r.f.refreshMode = "invalid_grant";
    env.advance(3600 * 1000);
    await r.connector.refreshDue(env.store, env.now());
    expect(row()?.status).toBe("expired");
    expect(await r.connector.removeSetup(env.store, "jira", env.now)).toMatchObject({ ok: false, error: "setup_in_use" });
    expect(setup(r)).toBeNull();
    expect(r.kc.items).toEqual(items);
  });

  it("Disconnect forgets the account of a sign-in the Keychain lost, so another one can be set up", async () => {
    const r = await rig();
    await connect(r, CLIENT, ADDRESS);
    r.kc.failWrites = true;
    expect(await connect(r)).toMatchObject({ reason: "credential_failed" });
    r.kc.failWrites = false;
    expect(await r.connector.removeSetup(env.store, "jira", env.now)).toMatchObject({ error: "setup_in_use" });
    expect(await r.connector.disconnect(env.store, "jira", env.now)).toMatchObject({ ok: true });
    expect(row()).toMatchObject({ status: "disconnected", account_address: null, former_address: ADDRESS });
    r.f.idClaims = { email: "someone.else@example.test" };
    expect((await connect(r, CLIENT, "someone.else@example.test")).ok).toBe(true);
  });

  it("compares what was typed as Google does", () => {
    expect(typedAddress(" a@b.test ")).toBe("a@b.test");
    expect(sameMailbox("First.Last@gmail.com", "firstlast@gmail.com")).toBe(true);
    expect(sameMailbox("first@googlemail.com", "first@gmail.com")).toBe(true);
    expect(sameMailbox("first.last@example.test", "firstlast@example.test")).toBe(false);
    expect(sameMailbox("a@gmail.com", "b@gmail.com")).toBe(false);
  });

  it("the routes answer the account and never the client", async () => {
    const r = await rig();
    const call = async (method: string, end: string, body?: unknown) => {
      const route = mcpRoutes(r.connector).find((x) => x.method === method && x.path.endsWith(end));
      return await route?.handler({ store: env.store, params: { kind: "jira" }, query: new URLSearchParams(), body, now: env.now, dataDir: env.dataDir } as never);
    };
    expect(await call("GET", "/setup")).toEqual({ status: 200, body: { setup: null } });
    expect(await call("POST", "/connect", { ...CLIENT, account_address: 7 })).toMatchObject({ status: 400 });
    expect(await call("POST", "/connect", { ...CLIENT, account_address: "nobody" })).toMatchObject({ status: 422, body: { error: "account_address_invalid" } });
    expect(await call("POST", "/connect", { ...CLIENT, account_address: ADDRESS })).toMatchObject({ status: 200 });
    expect(await call("GET", "/setup")).toEqual({ status: 200, body: { setup: { account_address: ADDRESS, signed_in_as: null, connection: null } } });
    expect(await call("POST", "/setup/remove")).toEqual({ status: 200, body: { setup: null } });
  });

  it("a Keychain that can't be read is said, never shown as no setup", async () => {
    const r = await rig();
    const locked = createMcpConnector({ keychain: { read: () => { throw new Error("locked"); } }, serverFor: () => ({ url: r.f.mcpUrl, ownerClient: { idPattern: ID_PATTERN } }) });
    expect(locked.setup(env.store, "jira")).toMatchObject({ ok: false, error: "keychain_failed" });
  });
});

describe("the connect route and secrecy (D212)", () => {
  const post = async (r: Rig, action: "connect" | "disconnect", body?: unknown) => {
    const route = mcpRoutes(r.connector).find((x) => x.path.endsWith(`/${action}`));
    return await route?.handler({ store: env.store, params: { kind: "jira" }, query: new URLSearchParams(), body, now: env.now, dataDir: env.dataDir } as never);
  };

  it("takes the client in the body, both parts or neither, and never repeats it", async () => {
    const r = await rig();
    for (const body of [{ client_id: CLIENT.client_id }, { client_secret: CLIENT.client_secret }, { client_id: 1, client_secret: 2 }, "x", []]) {
      expect(await post(r, "connect", body)).toMatchObject({ status: 400, body: { error: "invalid_body" } });
    }
    expect(await post(r, "connect")).toMatchObject({ status: 409, body: { error: "client_required" } });
    const refused = await post(r, "connect", { ...CLIENT, client_id: "nonsense-id" });
    expect(refused).toMatchObject({ status: 422, body: { error: "client_id_invalid" } });
    expect(JSON.stringify(refused)).not.toMatch(/nonsense-id|OWNER-secret/);
    expect(await post(r, "connect", { ...CLIENT, client_secret: "x" })).toMatchObject({ status: 422, body: { error: "client_secret_invalid" } });
    expect(await post(r, "connect", CLIENT)).toMatchObject({ status: 200, body: { authorize_url: expect.stringContaining(r.f.origin) as unknown as string } });
  });

  it("no secret and no id_token reaches a row, an event, a notification or a log; the address is on the row only", async () => {
    const r = await rig();
    await connect(r, CLIENT);
    r.f.refreshMode = "invalid_grant";
    env.advance(3600 * 1000);
    await r.connector.refreshDue(env.store, env.now());
    r.f.idClaims = { email: "someone.else@example.test" };
    await connect(r);
    const dump = (table: string): string => JSON.stringify(env.store.prepare(`SELECT * FROM ${table}`).all());
    const kept = [dump("events"), dump("notifications"), logs.join("\n")].join("\n");
    const all = `${kept}\n${dump("mcp_connections")}`;
    expect(r.f.secrets()).toContain(CLIENT.client_secret);
    for (const secret of r.f.secrets()) expect(all).not.toContain(secret);
    expect(kept).not.toMatch(/@example\.test/);
    expect(dump("mcp_connections")).toContain(ADDRESS);
  });
});
