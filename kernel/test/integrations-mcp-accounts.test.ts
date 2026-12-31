// Several accounts of one service (D226, part 2): each connection has a slot, a row and Keychain items of its own, and a
// connect, a renewal or a Disconnect of one leaves the others alone. Which one a request means, and what an old link still
// says (part 5). Fake server and fake Keychain only.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { MCP_SERVERS, createMcpConnector, listFormerMcpAccounts, listMcpConnections, mcpExpiredSource } from "../src/integrations/mcp/connector.js";
import type { McpConnector, McpServerDefinition } from "../src/integrations/mcp/connector.js";
import { mcpClientKeychainService, mcpKeychainService, readMcpCredential } from "../src/integrations/mcp/credential.js";
import { mcpRoutes } from "../src/integrations/mcp/routes.js";
import { mcpAccount, mcpRow, mcpRows } from "../src/integrations/mcp/rows.js";
import type { McpAccount, McpRow, McpTarget } from "../src/integrations/mcp/rows.js";
import { Store, migrations } from "../src/store/index.js";
import { fakeKeychain, startFakeMcp } from "./fixtures/mcp-fake.js";
import type { FakeKeychain, FakeMcp } from "./fixtures/mcp-fake.js";
import { loopEnv } from "./loop-helpers.js";
import type { LoopEnv } from "./loop-helpers.js";

const CLIENT = { client_id: "123-abc.apps.example.test", client_secret: "OWNER-secret_abc123" };
const FIRST = "first@example.test";
const SECOND = "second@example.test";
const LATER: McpAccount = { kind: "gmail", slot: "3f9a1c07" };
const HOUR = 3600 * 1000;

let env: LoopEnv;
let f: FakeMcp;
let kc: FakeKeychain;
let connector: McpConnector;

const connectorWith = (def: Partial<McpServerDefinition>): McpConnector =>
  createMcpConnector({
    keychain: kc.reader,
    writer: kc.writer,
    deleter: kc.deleter,
    serverFor: () => ({ url: f.mcpUrl, scope: "openid email", ownerClient: { idPattern: /^\d+-[a-z0-9]+\.apps\.example\.test$/ }, account: "id_token", ...def }),
    allowLoopbackHttp: true,
  });

beforeEach(async () => {
  env = loopEnv("2026-12-28T10:00:00.000Z");
  f = await startFakeMcp({ registration: false, ownerClient: { id: CLIENT.client_id, secret: CLIENT.client_secret } });
  kc = fakeKeychain();
  connector = connectorWith({ several: true });
});

afterEach(async () => {
  connector.cancel("gmail");
  connector.cancel(LATER);
  await f.close();
  env.cleanup();
});

const open = async (target: McpTarget, address: string) => {
  const opened = await connector.connect(env.store, target, env.now, CLIENT, [], address);
  if (!opened.ok) throw new Error(opened.error);
  return opened;
};

/** Connect `target` as `signsInAs`, the owner having typed `address`. */
async function connect(target: McpTarget, address: string, signsInAs = address): Promise<string> {
  f.idClaims = { email: signsInAs, email_verified: true };
  const opened = await open(target, address);
  await f.browse(opened.authorize_url);
  const outcome = await opened.done;
  return outcome.ok ? "connected" : outcome.reason;
}

const items = (target: McpTarget): (string | undefined)[] => [kc.items.get(mcpKeychainService(target)), kc.items.get(mcpClientKeychainService(target))];

describe("the names of a connection", () => {
  it("the first account keeps the names it always had, and a later one's end with its slot, never an address", () => {
    expect([mcpKeychainService("gmail"), mcpClientKeychainService("gmail")]).toEqual(["loomwright-studio-mcp-gmail", "loomwright-studio-mcp-gmail-client"]);
    expect([mcpKeychainService(LATER), mcpClientKeychainService(LATER)]).toEqual(["loomwright-studio-mcp-gmail-3f9a1c07", "loomwright-studio-mcp-gmail-3f9a1c07-client"]);
  });

  it("refuses a slot that is not one: it is part of a Keychain name", () => {
    for (const slot of ["client", "a@b.test", "3F9A1C07", "3f9a1c07 ", "3f9a1c0"]) expect(() => mcpAccount({ kind: "gmail", slot }), slot).toThrow(RangeError);
  });
});

describe("which services take a second account", () => {
  it("only Gmail does", () => {
    expect(Object.entries(MCP_SERVERS).filter(([, def]) => def.several === true).map(([kind]) => kind)).toEqual(["gmail"]);
  });

  it("any other refuses it before anything is opened or kept", async () => {
    expect(await connectorWith({}).connect(env.store, LATER, env.now, CLIENT, [], SECOND)).toMatchObject({ ok: false, error: "one_account_only" });
    expect([f.paths, kc.items.size, mcpRows(env.store)]).toEqual([[], 0, []]);
  });
});

describe("two accounts of one service", () => {
  it("each has its own row, sign-in and key", async () => {
    expect(await connect("gmail", FIRST)).toBe("connected");
    const before = { row: mcpRow(env.store, "gmail"), items: items("gmail") };
    expect(await connect(LATER, SECOND)).toBe("connected");
    expect(mcpRow(env.store, "gmail")).toEqual(before.row);
    expect(items("gmail")).toEqual(before.items);
    expect(mcpRows(env.store).map((r) => [r.kind, r.slot, r.status, r.account_address])).toEqual([["gmail", "", "connected", FIRST], ["gmail", LATER.slot, "connected", SECOND]]);
    expect(readMcpCredential(kc.reader, LATER)?.access_token).not.toBe(readMcpCredential(kc.reader, "gmail")?.access_token);
  });

  it("Disconnect ends the one it is for", async () => {
    await connect("gmail", FIRST);
    await connect(LATER, SECOND);
    const later = { row: mcpRow(env.store, LATER), items: items(LATER) };
    expect(await connector.disconnect(env.store, "gmail", env.now)).toMatchObject({ ok: true, row: { slot: "", status: "disconnected" } });
    expect(items("gmail")).toEqual([undefined, undefined]);
    expect({ row: mcpRow(env.store, LATER), items: items(LATER) }).toEqual(later);
  });

  it("one sign-in that ends says so once and leaves the other in use; the other is renewed at its own time", async () => {
    await connect("gmail", FIRST);
    env.advance(HOUR / 2);
    await connect(LATER, SECOND);
    env.advance(HOUR / 2);
    f.refreshMode = "invalid_grant";
    await connector.refreshDue(env.store, env.now());
    expect(mcpRows(env.store).map((r) => r.status)).toEqual(["expired", "connected"]);
    env.advance(HOUR / 2);
    f.refreshMode = "ok";
    const old = readMcpCredential(kc.reader, LATER)?.access_token;
    await connector.refreshDue(env.store, env.now());
    expect(readMcpCredential(kc.reader, LATER)?.access_token).not.toBe(old);
    expect(mcpRows(env.store).map((r) => r.status)).toEqual(["expired", "connected"]);
    expect(env.store.prepare("SELECT source FROM notifications").pluck().all()).toEqual([mcpExpiredSource(mcpRow(env.store, "gmail") as McpRow)]);
    expect(env.store.prepare("SELECT source, title, body FROM notifications").get()).toEqual({ source: "kernel:mcp_connector_expired_gmail:1", title: `gmail needs you: ${FIRST}`, body: "Studio could not renew this sign-in. Email in this account can't be read until you reconnect it." });
  });

  it("a renewal that must wait holds back only its own account", async () => {
    await connect("gmail", FIRST);
    env.advance(1000);
    await connect(LATER, SECOND);
    // Only the first is near its end, and the service doesn't answer: it waits a minute.
    env.advance(HOUR - 5 * 60 * 1000 - 1000);
    f.refreshMode = "unavailable";
    await connector.refreshDue(env.store, env.now());
    env.advance(1000);
    f.refreshMode = "ok";
    const tokens = () => ["gmail" as const, LATER].map((t) => readMcpCredential(kc.reader, t)?.access_token);
    const before = tokens();
    await connector.refreshDue(env.store, env.now());
    const after = tokens();
    expect(after[0]).toBe(before[0]);
    expect(after[1]).not.toBe(before[1]);
  });

  it("Cancel closes only the window it is for", async () => {
    await open(LATER, SECOND);
    expect(connector.cancel({ kind: "gmail", slot: "" })).toEqual({ cancelled: false });
    expect(connector.cancel(LATER)).toEqual({ cancelled: true });
    // A request names only the service: there is one window.
    await open(LATER, SECOND);
    expect(connector.cancel("gmail")).toEqual({ cancelled: true });
  });

  it("an address that is connected as a Yahoo mailbox is refused too, typed or named by Google (D320)", async () => {
    env.store.prepare("INSERT INTO mcp_connections (kind, slot, status, account_address) VALUES ('yahoo', '00000009', 'connected', ?)").run(FIRST);
    expect(await connector.connect(env.store, LATER, env.now, CLIENT, [], FIRST.toUpperCase())).toMatchObject({ ok: false, error: "account_already_connected" });
    f.idClaims = { email: FIRST };
    const opened = await connector.connect(env.store, LATER, env.now, CLIENT);
    if (!opened.ok) throw new Error(opened.error);
    await f.browse(opened.authorize_url);
    expect(await opened.done).toEqual({ ok: false, reason: "account_already_connected" });
  });

  it("an account that is already connected is refused: when it is typed, and when Google names it", async () => {
    await connect("gmail", FIRST);
    const paths = f.paths.length;
    expect(await connector.connect(env.store, LATER, env.now, CLIENT, [], FIRST.toUpperCase())).toMatchObject({ ok: false, error: "account_already_connected" });
    expect([f.paths.length, items(LATER), mcpRow(env.store, LATER)]).toEqual([paths, [undefined, undefined], undefined]);
    // A key with no address typed, and the sign-in is the first account's.
    f.idClaims = { email: FIRST };
    const opened = await connector.connect(env.store, LATER, env.now, CLIENT);
    if (!opened.ok) throw new Error(opened.error);
    const page = await f.browse(opened.authorize_url);
    expect(await opened.done).toEqual({ ok: false, reason: "account_already_connected" });
    expect(page.text).toContain("already connected");
    expect(page.text).not.toContain(FIRST);
    expect(mcpRows(env.store).map((r) => r.status)).toEqual(["connected", "disconnected"]);
    expect(items(LATER)[0]).toBeUndefined();
  });
});

describe("a later account's setup that is not finished", () => {
  it("has its row before its key is kept, so nothing is lost in the Keychain, and Remove takes only that key", async () => {
    await connect("gmail", FIRST);
    const first = { row: mcpRow(env.store, "gmail"), items: items("gmail") };
    await open(LATER, SECOND);
    connector.cancel(LATER);
    expect(mcpRow(env.store, LATER)).toMatchObject({ status: "disconnected", account_address: null });
    expect(connector.setup(env.store, LATER)).toEqual({ ok: true, setup: { connection: 2, account_address: SECOND, signed_in_as: null } });
    expect(connector.setup(env.store, "gmail")).toEqual({ ok: true, setup: null });
    expect(await connector.removeSetup(env.store, LATER, env.now)).toEqual({ ok: true });
    expect([mcpRow(env.store, LATER), ...items(LATER)]).toEqual([undefined, undefined, undefined]);
    expect({ row: mcpRow(env.store, "gmail"), items: items("gmail") }).toEqual(first);
  });

  it("a row that can't be written keeps no key and closes the window", async () => {
    env.store.prepare("CREATE TEMP TRIGGER no_row BEFORE INSERT ON mcp_connections BEGIN SELECT RAISE(ABORT, 'no'); END").run();
    expect(await connector.connect(env.store, LATER, env.now, CLIENT, [], SECOND)).toMatchObject({ ok: false, error: "credential_failed" });
    expect([kc.items.size, connector.oauth.isOpen()]).toEqual([0, false]);
  });

  it("a sign-in as another account is remembered for that setup only", async () => {
    expect(await connect(LATER, SECOND, "other@example.test")).toBe("account_not_expected");
    expect(connector.setup(env.store, LATER)).toMatchObject({ setup: { account_address: SECOND, signed_in_as: "other@example.test" } });
    await open("gmail", FIRST);
    expect(connector.setup(env.store, "gmail")).toMatchObject({ setup: { signed_in_as: null } });
    expect(connector.setup(env.store, LATER)).toMatchObject({ setup: { signed_in_as: "other@example.test" } });
  });
});

describe("which account a request means", () => {
  const target = (asked: { connection?: number; another?: boolean } = {}) => connector.target(env.store, "gmail", asked);
  const FRESH = { kind: "gmail", slot: expect.stringMatching(/^[0-9a-f]{8}$/) as unknown as string };

  it("none named is the only one there is; with two it is refused, never guessed", async () => {
    expect([target(), target({ another: true })]).toEqual([{ kind: "gmail", slot: "" }, { kind: "gmail", slot: "" }]);
    await connect("gmail", FIRST);
    expect([target(), target({ another: true })]).toEqual([{ kind: "gmail", slot: "" }, FRESH]);
    await connect(LATER, SECOND);
    expect(target()).toMatchObject({ ok: false, error: "account_needed" });
    expect([target({ connection: 1 }), target({ connection: 2 })]).toEqual([{ kind: "gmail", slot: "" }, LATER]);
    expect(target({ connection: 9 })).toMatchObject({ ok: false, error: "no_connector" });
    await connector.disconnect(env.store, "gmail", env.now);
    expect(target()).toEqual(LATER);
  });

  it("one more goes on with the setup already begun, so there is one at a time", async () => {
    await connect("gmail", FIRST);
    await open(LATER, SECOND);
    connector.cancel(LATER);
    expect(target({ another: true })).toEqual(LATER);
    expect(target()).toEqual({ kind: "gmail", slot: "" });
    // The connected one goes: what is left to finish is the only one there is.
    await connector.disconnect(env.store, "gmail", env.now);
    expect([target(), target({ another: true })]).toEqual([LATER, LATER]);
  });
});

describe("an account that is gone", () => {
  const listed = () => [listMcpConnections(env.store).map((c) => [c.id, c.status, c.account_address]), listFormerMcpAccounts(env.store).map((c) => [c.id, c.account_address])];

  it("keeps its number and name, and another account never takes that number over", async () => {
    await connect("gmail", FIRST);
    await connector.disconnect(env.store, "gmail", env.now);
    expect(listed()).toEqual([[[1, "disconnected", null]], [[1, FIRST]]]);
    await connect("gmail", SECOND);
    expect(listed()).toEqual([[[2, "connected", SECOND]], [[1, FIRST]]]);
    expect(mcpRow(env.store, "gmail")).toMatchObject({ id: 2, account_address: SECOND, former_address: null });
  });

  it("connected again as itself, it is the same row", async () => {
    await connect("gmail", FIRST);
    await connector.disconnect(env.store, "gmail", env.now);
    await connect("gmail", FIRST.toUpperCase());
    expect(mcpRows(env.store).map((r) => [r.id, r.former_address])).toEqual([[1, null]]);
  });

  it("is no connection beside those that are left", async () => {
    await connect("gmail", FIRST);
    await connect(LATER, SECOND);
    await connector.disconnect(env.store, "gmail", env.now);
    expect(listed()).toEqual([[[2, "connected", SECOND]], [[1, FIRST]]]);
  });
});

describe("migration 56: mcp_connection_slot", () => {
  let dir: string;
  beforeEach(() => void (dir = mkdtempSync(join(tmpdir(), "mcp-slot-"))));
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it("a connection made before it keeps its id and every value, as the first account", () => {
    const old = new Store({ dataDir: dir, migrations: migrations.slice(0, 55) });
    old.prepare("INSERT INTO mcp_connections (id, kind, server_url, status, granted_tools, token_expiry, account_address) VALUES (3, 'gmail', 'https://mail.example.test', 'connected', '[]', '2026-12-28T11:00:00.000Z', ?)").run(FIRST);
    old.prepare("INSERT INTO mcp_connections (id, kind, server_url, status) VALUES (7, 'jira', NULL, 'expired')").run();
    old.close();
    const store = new Store({ dataDir: dir });
    try {
      expect(mcpRows(store)).toEqual([
        { id: 3, kind: "gmail", slot: "", server_url: "https://mail.example.test", status: "connected", granted_tools: "[]", token_expiry: "2026-12-28T11:00:00.000Z", account_address: FIRST, former_address: null },
        { id: 7, kind: "jira", slot: "", server_url: null, status: "expired", granted_tools: null, token_expiry: null, account_address: null, former_address: null },
      ]);
    } finally {
      store.close();
    }
  });

  it("the table itself refuses a slot twice and an address twice, whatever its letter case, and takes any number with no address", () => {
    const store = new Store({ dataDir: dir });
    const add = (kind: string, slot: string, address: string | null) => {
      try {
        store.prepare("INSERT INTO mcp_connections (kind, slot, status, account_address) VALUES (?, ?, 'connected', ?)").run(kind, slot, address);
        return "added";
      } catch (err) {
        return (err as { code?: string }).code;
      }
    };
    try {
      expect(add("gmail", "", FIRST)).toBe("added");
      expect(add("gmail", "", SECOND)).toBe("SQLITE_CONSTRAINT_UNIQUE");
      expect(add("gmail", "00000001", FIRST.toUpperCase())).toBe("SQLITE_CONSTRAINT_UNIQUE");
      expect(add("jira", "", FIRST)).toBe("added");
      expect([add("gmail", "00000001", null), add("gmail", "00000002", null)]).toEqual(["added", "added"]);
    } finally {
      store.close();
    }
  });
});

describe("the routes, with several accounts", () => {
  const call = (method: string, end: string, body?: unknown) => {
    const route = mcpRoutes(connector).find((r) => r.method === method && r.path === `/connectors/mcp/:kind${end}`);
    return route?.handler({ store: env.store, now: env.now, params: { kind: "gmail" }, query: {}, body } as never);
  };

  it("adds one more, shows and removes its setup, and reconnects the one that is named", async () => {
    await connect("gmail", FIRST);
    expect(await call("GET", "/setup")).toEqual({ status: 200, body: { setup: null } });
    expect(await call("POST", "/setup/remove")).toMatchObject({ status: 409, body: { error: "setup_in_use" } });
    expect(await call("POST", "/connect", { ...CLIENT, another: true, account_address: FIRST })).toMatchObject({ status: 409, body: { error: "account_already_connected" } });
    expect(await call("POST", "/connect", { ...CLIENT, another: true, account_address: SECOND })).toMatchObject({ status: 200 });
    expect(await call("POST", "/connect/cancel")).toEqual({ status: 200, body: { cancelled: true } });
    expect(await call("GET", "/setup")).toEqual({ status: 200, body: { setup: { connection: 2, account_address: SECOND, signed_in_as: null } } });
    expect(await call("POST", "/setup/remove")).toEqual({ status: 200, body: { setup: null } });
    expect(mcpRows(env.store).map((r) => r.account_address)).toEqual([FIRST]);

    await connect(LATER, SECOND);
    expect(await call("POST", "/connect")).toMatchObject({ status: 409, body: { error: "account_needed" } });
    const again = await call("POST", "/connect", { connection: 2 });
    expect(new URL((again?.body as { authorize_url: string }).authorize_url).searchParams.get("login_hint")).toBe(SECOND);
    for (const body of [{ another: false }, { another: true, connection: 2 }, { connection: 1.5 }]) expect(await call("POST", "/connect", body), JSON.stringify(body)).toMatchObject({ status: 400 });
  });
});
