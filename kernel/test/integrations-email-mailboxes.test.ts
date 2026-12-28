// Ticks and email tools for each mailbox (D226, part 3): the two forms of a tick, which mailbox a search, a read, a draft
// and a send work in, and what is refused. Two stand-in Gmail accounts, each with a fake server of its own: never the real
// network, the Keychain or a mailbox.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { dropMailboxGrant, mergeConnectorsGrant, parseConnectorsGrant, parseMcpGrantValue } from "../src/agents/settings.js";
import { agentSettingsPath } from "../src/agents/index.js";
import { rosterRoutes } from "../src/agents/roster.js";
import { decideApproval, listApprovals } from "../src/approvals/store.js";
import { defaultWrightSettingsJson } from "../src/brain/index.js";
import type { ContributedToolContext } from "../src/features/index.js";
import { EMAIL_SEND_SETTLED } from "../src/approvals/store.js";
import { EmailSender } from "../src/integrations/email/send.js";
import { emailTools } from "../src/integrations/email/tools.js";
import { MCP_SERVERS, createMcpConnector, listMcpConnections } from "../src/integrations/mcp/connector.js";
import type { McpConnector } from "../src/integrations/mcp/connector.js";
import { mcpRoutes } from "../src/integrations/mcp/routes.js";
import { mcpRow } from "../src/integrations/mcp/rows.js";
import type { McpAccount, McpTarget } from "../src/integrations/mcp/rows.js";
import type { McpToolGrants } from "../src/integrations/mcp/tools.js";
import { fakeKeychain, startFakeMcp } from "./fixtures/mcp-fake.js";
import type { FakeKeychain, FakeMcp } from "./fixtures/mcp-fake.js";
import { loopEnv } from "./loop-helpers.js";
import type { LoopEnv } from "./loop-helpers.js";

const CLIENT = { client_id: "123456789012-abcdefghijklmnopqrstuvwxyz012345.apps.googleusercontent.com", client_secret: "OWNER-secret_abc123" };
const FIRST = "first@example.test";
const SECOND = "second@example.test";
const LATER: McpAccount = { kind: "gmail", slot: "3f9a1c07" };
const ALL = ["email_search", "email_read", "email_draft", "email_send"];
const BOTH: McpToolGrants = { gmail: ALL, mailboxes: { [FIRST]: ALL, [SECOND]: ALL } };
const TOOLS = ["search_threads", "get_thread", "get_message", "create_draft", "update_draft", "get_draft", "send_message"].map((name) => ({ name, inputSchema: { type: "object" } }));

describe("the two forms of an email tick", () => {
  const byAddress = { github: "read", gmail: { "Second@Example.test": ["email_read"], [FIRST]: ["email_search"] } };

  it("reads both: a list is the first Gmail's, and an address is matched in any letter case", () => {
    expect(parseConnectorsGrant({ gmail: ["email_read"] })).toMatchObject({ ok: true, grant: { mcp: { gmail: ["email_read"] } } });
    const read = parseConnectorsGrant(byAddress);
    expect(read).toMatchObject({ ok: true, grant: { connectors: ["github", "gmail"], mcp: { gmail: ["email_read", "email_search"], mailboxes: { [SECOND]: ["email_read"], [FIRST]: ["email_search"] } } } });
  });

  it("refuses the whole file for a form that isn't one", () => {
    const bad: unknown[] = [{}, { nobody: ["email_read"] }, { [FIRST]: [] }, { [FIRST]: "email_read" }, { [FIRST]: ["a"], "FIRST@example.test": ["b"] }, { "a\u202e@example.test": ["email_read"] }, JSON.parse('{"__proto__": ["email_read"]}')];
    for (const gmail of bad) expect(parseConnectorsGrant({ gmail }), JSON.stringify(gmail)).toMatchObject({ ok: false });
    // Only email is ticked by address.
    expect(parseConnectorsGrant({ slack: { [FIRST]: ["x"] } })).toMatchObject({ ok: false });
  });

  it("stays the old list while only the first Gmail is ticked, and moves to addresses with the first tick for another", () => {
    const old = { gmail: ["email_read"] };
    expect(mergeConnectorsGrant(old, { kind: "gmail", tools: ["email_read", "email_draft"] }, FIRST)).toEqual({ gmail: ["email_read", "email_draft"] });
    expect(mergeConnectorsGrant(old, { kind: "gmail", tools: ["email_draft"], mailbox: FIRST.toUpperCase() }, FIRST)).toEqual({ gmail: ["email_draft"] });
    const two = mergeConnectorsGrant(old, { kind: "gmail", tools: ["email_search"], mailbox: SECOND }, FIRST);
    expect(two).toEqual({ gmail: { [FIRST]: ["email_read"], [SECOND]: ["email_search"] } });
    // One address at a time, and the old form is back once only the first is left.
    expect(mergeConnectorsGrant(two, { kind: "gmail", tools: ["email_send"], mailbox: FIRST }, FIRST)).toEqual({ gmail: { [FIRST]: ["email_send"], [SECOND]: ["email_search"] } });
    expect(mergeConnectorsGrant(two, { kind: "gmail", tools: null, mailbox: SECOND }, FIRST)).toEqual(old);
    expect(mergeConnectorsGrant(two, { kind: "gmail", tools: null }, FIRST)).toBeNull();
    expect(mergeConnectorsGrant({ ...(two as object), github: "write" }, { kind: "github", level: "read" })).toEqual({ ...(two as object), github: "read" });
    // The first Gmail is gone: its old list never becomes the other one's.
    expect(mergeConnectorsGrant(old, { kind: "gmail", tools: ["email_search"], mailbox: SECOND })).toEqual({ gmail: { [SECOND]: ["email_search"] } });
  });

  it("a Disconnect clears one mailbox's ticks, and what an earlier one couldn't", () => {
    const two = { github: "read", gmail: { [FIRST]: ["email_read"], [SECOND]: ["email_search"], "gone@example.test": ["email_send"] } };
    expect(dropMailboxGrant(two, false, [FIRST], FIRST)).toEqual({ github: "read", gmail: ["email_read"] });
    expect(dropMailboxGrant(two, true, [SECOND])).toEqual({ github: "read", gmail: { [SECOND]: ["email_search"] } });
    expect(dropMailboxGrant({ gmail: ["email_read"] }, true, [SECOND])).toBeNull();
    // The plain list is the first Gmail's: the other's Disconnect leaves it.
    const plain = { gmail: ["email_read"] };
    expect(dropMailboxGrant(plain, false, [FIRST], FIRST)).toBe(plain);
  });

  it("the command line names a mailbox as gmail/<address>", () => {
    expect(parseMcpGrantValue(`gmail/${SECOND}:email_read,email_draft`)).toEqual({ change: { kind: "gmail", tools: ["email_read", "email_draft"], mailbox: SECOND } });
    expect(parseMcpGrantValue(`gmail/${SECOND}:none`)).toEqual({ change: { kind: "gmail", tools: null, mailbox: SECOND } });
    expect(parseMcpGrantValue("gmail/nobody:email_read")).toHaveProperty("message");
  });
});

describe("with two mailboxes connected", () => {
  let env: LoopEnv;
  let kc: FakeKeychain;
  let servers: Record<string, FakeMcp>;
  let connector: McpConnector;
  let session: number;
  /** Gmail accounts whose server refuses everything. */
  let broken: Set<string>;
  /** What each mailbox's search finds. */
  let threads: Record<string, string[]>;
  /** Runs while a draft is being read: what happens elsewhere in the meantime. */
  let whileReading: (() => void) | undefined;
  /** How the next sends are answered; then each is confirmed. */
  let sendAnswers: object[];

  async function add(target: McpTarget, address: string): Promise<void> {
    const text = (value: unknown) => ({ content: [], structuredContent: value });
    const f = await startFakeMcp({
      registration: false,
      ownerClient: { id: CLIENT.client_id, secret: CLIENT.client_secret },
      tools: TOOLS,
      callResult: (name, args) => {
        const id = (args as { threadId?: string }).threadId;
        const message = { id: "m1", sender: "ana@example.test", toRecipients: [address], date: "2026-12-24T09:00:00Z", subject: address, plaintextBody: "Noon?" };
        if (broken.has(address)) return { content: [{ type: "text", text: "SERVER-WORDS" }], isError: true };
        if (name === "search_threads") return text({ threads: (threads[address] ?? []).map((t) => ({ id: t, messages: [message] })) });
        if (name === "get_thread") return text({ id, messages: [message] });
        if (name === "get_message") return text(message);
        if (name === "get_draft") whileReading?.();
        if (name === "get_draft") return text({ id: "d1", sender: address, toRecipients: ["ana@example.test"], subject: "Hi", plaintextBody: "x", htmlBody: "" });
        return text({ id: "d1" });
      },
      rawCall: (name) => (name === "send_message" ? (sendAnswers.shift() as never) ?? { body: { result: { resultType: "complete", content: [], structuredContent: { id: "m9", threadId: "t9" } } } } : undefined),
    });
    f.idClaims = { email: address, email_verified: true };
    await servers[address]?.close();
    servers[address] = f;
    // Only a definition of the tests' own allows a second account: no shipped service does yet.
    connector = createMcpConnector({ keychain: kc.reader, writer: kc.writer, deleter: kc.deleter, serverFor: () => ({ ...MCP_SERVERS.gmail, several: true, url: f.mcpUrl, revokeUrl: `${f.origin}/revoke` }), allowLoopbackHttp: true });
    const opened = await connector.connect(env.store, target, env.now, CLIENT, ["send"], address);
    if (!opened.ok) throw new Error(opened.error);
    await f.browse(opened.authorize_url);
    expect((await opened.done).ok).toBe(true);
  }

  beforeEach(async () => {
    env = loopEnv("2026-12-28T10:00:00.000Z");
    kc = fakeKeychain();
    servers = {};
    broken = new Set();
    whileReading = undefined;
    sendAnswers = [];
    threads = { [FIRST]: ["a1", "a2", "a3"], [SECOND]: ["b1"] };
    session = Number(env.store.prepare("INSERT INTO sessions (agent, status) VALUES ('wright', 'running')").run().lastInsertRowid);
    await add("gmail", FIRST);
    await add(LATER, SECOND);
  });

  afterEach(async () => {
    for (const f of Object.values(servers)) await f.close();
    env.cleanup();
  });

  const names = (grants: McpToolGrants): string[] => emailTools(env.store, grants).map((t) => t.serverTool);
  async function call(action: string, args: Record<string, unknown>, grants: McpToolGrants = BOTH): Promise<string> {
    const tool = emailTools(env.store, grants, { keychain: kc.reader, http: { allowLoopbackHttp: true } }).find((t) => t.serverTool === action);
    if (tool === undefined) throw new Error(`no tool ${action}`);
    return String(await tool.handler(args as never, { store: env.store, sessionId: session, now: env.now, stepKey: (k: string) => k } as unknown as ContributedToolContext));
  }
  const inside = (result: string): unknown => JSON.parse(/<untrusted-data source="[^"]*">\n?([\s\S]*?)\n?<\/untrusted-data>/.exec(result)?.[1] ?? "null");
  /** The tools called at each account's server. */
  const called = (address: string): (string | undefined)[] => (servers[address] as FakeMcp).mcpCalls.filter((c) => c.method === "tools/call").map((c) => c.name);
  /** Neither server was asked anything. */
  const nothingCalled = () => expect([called(FIRST), called(SECOND)]).toEqual([[], []]);

  it("the old form of a tick is for the first Gmail only, never for one added later", async () => {
    await expect(call("email_read", { thread_id: "b1", mailbox: SECOND }, { gmail: ALL })).rejects.toThrow(/^email_mailbox_not_ticked: .*first@example\.test/);
    nothingCalled();
    env.store.prepare("UPDATE mcp_connections SET status = 'disconnected', account_address = NULL WHERE slot = ''").run();
    expect(names({ gmail: ALL })).toEqual([]);
    expect(names(BOTH)).toEqual(ALL);
  });

  it("a search looks in every mailbox ticked for it, takes from each in turn, and each result names its own", async () => {
    const found = async (args: object, grants?: McpToolGrants) => (inside(await call("email_search", { query: "x", ...args }, grants)) as { mailbox: string; thread_id: string }[]).map((c) => [c.mailbox, c.thread_id]);
    expect(await found({})).toEqual([[FIRST, "a1"], [SECOND, "b1"], [FIRST, "a2"], [FIRST, "a3"]]);
    expect(await call("email_search", { query: "x", limit: 2 })).toMatch(/^2 conversations found\. There are more/);
    expect(await found({ mailbox: "Second@Example.test" })).toEqual([[SECOND, "b1"]]);
    const before = called(FIRST).length;
    expect(await found({}, { gmail: ALL, mailboxes: { [SECOND]: ["email_search"], [FIRST]: ["email_draft"] } })).toEqual([[SECOND, "b1"]]);
    expect(called(FIRST)).toHaveLength(before);
  });

  it("a mailbox that couldn't be searched is named, and never hides what the other one has", async () => {
    broken.add(FIRST);
    const out = await call("email_search", { query: "x" });
    expect(out).toMatch(/^1 conversation found\. first@example\.test was not searched \(email_refused: /);
    expect(out).not.toContain("SERVER-WORDS");
    broken.add(SECOND);
    await expect(call("email_search", { query: "x" })).rejects.toThrow(/^email_refused/);
    // One that needs the owner to sign in again is said too, not silently skipped.
    broken.clear();
    env.store.prepare("UPDATE mcp_connections SET status = 'expired' WHERE slot = ''").run();
    expect(await call("email_search", { query: "x" })).toMatch(/^1 conversation found\. first@example\.test was not searched/);
  });

  it.each(["expired", "rejected"])("a mailbox that is %s is not named as one to use, and using it says which one needs the owner", async (status) => {
    env.store.prepare("UPDATE mcp_connections SET status = ? WHERE slot = ''").run(status);
    const how = /second@example\.test \(not first@example\.test until the owner signs in again in Integrations\)/;
    for (const tool of emailTools(env.store, BOTH)) expect((tool.shape["mailbox"] as { description?: string }).description, tool.name).toMatch(how);
    await expect(call("email_draft", { body: "x" })).rejects.toThrow(how);
    // Still not guessed: the email may be in the one that can't be read now.
    await expect(call("email_read", { thread_id: "b1" })).rejects.toThrow(/^email_mailbox_needed/);
    for (const [action, args] of [["email_read", { thread_id: "a1" }], ["email_draft", { body: "x" }], ["email_search", { query: "x" }]] as const)
      await expect(call(action, { ...args, mailbox: FIRST }), action).rejects.toThrow(/^connector_missing: first@example\.test can't be used until the owner signs in again in Integrations/);
    nothingCalled();
    expect(await call("email_draft", { body: "x", mailbox: SECOND })).toMatch(/^saved draft/);
  });

  it("reading needs the mailbox the email is in, and says it back", async () => {
    await expect(call("email_read", { thread_id: "b1" })).rejects.toThrow(/^email_mailbox_needed: .*first@example\.test, second@example\.test/);
    nothingCalled();
    expect(inside(await call("email_read", { thread_id: "b1", mailbox: SECOND }))).toMatchObject({ mailbox: SECOND, thread_id: "b1" });
    expect(called(FIRST)).toEqual([]);
  });

  it("a new draft with no mailbox named is refused, even when only one is ticked: there is no default", async () => {
    const one: McpToolGrants = { gmail: ALL, mailboxes: { [SECOND]: ALL } };
    for (const grants of [BOTH, one]) await expect(call("email_draft", { body: "x" }, grants)).rejects.toThrow(/^email_mailbox_needed: .*stop and ask them: do not choose/);
    await expect(call("email_draft", { body: "x", reply_to_message_id: "m1" })).rejects.toThrow(/^email_mailbox_needed: say which mailbox the email you answer was found in/);
    await expect(call("email_draft", { body: "x", mailbox: FIRST }, one)).rejects.toThrow(/^email_mailbox_not_ticked: .*do not use another mailbox instead/);
    nothingCalled();
    expect(await call("email_draft", { body: "x", mailbox: SECOND })).toMatch(/^saved draft d1 in second@example\.test\. Nothing was sent\./);
    expect([called(FIRST), called(SECOND)]).toEqual([[], ["create_draft"]]);
  });

  it("a draft stays in its mailbox: a change and an ask to send go there, and nowhere else", async () => {
    await call("email_draft", { body: "x", mailbox: SECOND });
    await expect(call("email_draft", { draft_id: "d1", body: "y", mailbox: FIRST })).rejects.toThrow(/^email_wrong_mailbox/);
    await expect(call("email_send", { draft_id: "d1", mailbox: FIRST })).rejects.toThrow(/^email_wrong_mailbox/);
    await expect(call("email_send", { draft_id: "d1" }, { gmail: ALL, mailboxes: { [FIRST]: ALL, [SECOND]: ["email_draft"] } })).rejects.toThrow(/^email_mailbox_not_ticked/);
    await call("email_draft", { draft_id: "d1", body: "y" });
    expect(await call("email_send", { draft_id: "d1" })).toMatch(/^held as approval/);
    expect(called(FIRST)).toEqual([]);
    expect(listApprovals(env.store).map((a) => (a.payload as { mailbox?: string }).mailbox)).toEqual([SECOND]);
    // The same id in both mailboxes: never guessed.
    await call("email_draft", { body: "z", mailbox: FIRST });
    await expect(call("email_send", { draft_id: "d1" })).rejects.toThrow(/^email_mailbox_needed/);
  });

  it("ticks are for an address: another account signed in at the same place is not it", async () => {
    const tools = emailTools(env.store, BOTH, { keychain: kc.reader, http: { allowLoopbackHttp: true } });
    env.store.prepare("UPDATE mcp_connections SET account_address = 'other@example.test' WHERE slot = ?").run(LATER.slot);
    const read = tools.find((t) => t.serverTool === "email_read");
    await expect(read?.handler({ thread_id: "b1", mailbox: SECOND } as never, { store: env.store, sessionId: session, now: env.now } as unknown as ContributedToolContext)).rejects.toThrow(/^connector_missing/);
    nothingCalled();
  });

  // ---- A card is for one account ----

  /** A draft in `mailbox` and its waiting card. */
  async function ask(mailbox: string): Promise<number> {
    await call("email_draft", { body: "x", mailbox });
    const held = /^held as approval (\d+)/.exec(await call("email_send", { draft_id: "d1", mailbox }));
    return Number(held?.[1]);
  }
  /** One pass of the sender, and what became of card `id`. */
  async function pass(id: number, reads = kc.reader): Promise<Record<string, unknown> | undefined> {
    const sender = new EmailSender({ keychain: reads, http: { allowLoopbackHttp: true }, warn: () => undefined });
    sender.pass(env.store, env.now);
    await sender.idle();
    const json = env.store.prepare<[string, number], string>("SELECT payload_json FROM events WHERE kind = ? AND json_extract(payload_json, '$.approval_id') = ?").pluck().get(EMAIL_SEND_SETTLED, id);
    return json === undefined ? undefined : (JSON.parse(json) as Record<string, unknown>);
  }
  const yes = (id: number) => void decideApproval(env.store, { id, decision: "once", by: "owner" }, env.now());
  const sent = () => [FIRST, SECOND].map((a) => called(a).filter((n) => n === "send_message").length);
  const row = (slot: string, set: string) => void env.store.prepare(`UPDATE mcp_connections SET ${set} WHERE slot = ?`).run(slot);
  const payload = (id: number) => listApprovals(env.store).find((a) => a.id === id)?.payload as Record<string, unknown> | undefined;
  const makeOld = (id: number) => void env.store.prepare("UPDATE approvals SET payload_json = json_remove(payload_json, '$.account') WHERE id = ?").run(id);
  const pendingIds = () => listApprovals(env.store).map((a) => a.id);

  it("a card names its connection and address, and goes out with that account's sign-in only", async () => {
    // The same draft id in both mailboxes: neither card takes the other's place.
    const [a, b] = [await ask(FIRST), await ask(SECOND)];
    expect(pendingIds()).toEqual([a, b]);
    expect([payload(a), payload(b)]).toMatchObject([{ mailbox: FIRST, account: { kind: "gmail", slot: "" } }, { mailbox: SECOND, account: LATER }]);
    yes(b);
    const read: string[] = [];
    const watched = { ...kc.reader, read: (...args: Parameters<typeof kc.reader.read>) => (read.push(String(args[0])), kc.reader.read(...args)) };
    expect(await pass(b, watched)).toMatchObject({ outcome: "sent" });
    expect(sent()).toEqual([0, 1]);
    expect(read.length).toBeGreaterThan(0);
    expect(read.every((service) => service.includes(LATER.slot))).toBe(true);
    expect(pendingIds()).toEqual([a]);
  });

  it("disconnecting one account withdraws only its cards; the other's stay, and go from it", async () => {
    const [a, b] = [await ask(FIRST), await ask(SECOND)];
    await connector.disconnect(env.store, "gmail", env.now);
    expect(await pass(a)).toMatchObject({ outcome: "withdrawn", text: "Nothing was sent: that Gmail account was disconnected." });
    expect(pendingIds()).toEqual([b]);
    yes(b);
    expect(await pass(b)).toMatchObject({ outcome: "sent" });
    expect(sent()).toEqual([0, 1]);
  });

  it("a slot that now holds another address never sends an old card, even when the address moved to another slot", async () => {
    const [waiting, answered] = [await ask(FIRST), await ask(SECOND)];
    yes(answered);
    row(LATER.slot, "account_address = 'other@example.test'");
    expect(await pass(answered)).toMatchObject({ outcome: "refused", text: "Nothing was sent: that mailbox is not connected any more." });
    // The first account's address, now at the later slot: still not the connection the card was made for.
    row("", "status = 'disconnected', account_address = NULL");
    row(LATER.slot, `account_address = '${FIRST}'`);
    expect(await pass(waiting)).toMatchObject({ outcome: "withdrawn", text: expect.stringContaining("connected again after this card was made") });
    expect(sent()).toEqual([0, 0]);
  });

  it.each([
    ["expired", () => row(LATER.slot, "status = 'expired'")],
    ["has no sign-in left", () => void [...kc.items.keys()].filter((k) => k.includes(LATER.slot)).forEach((k) => kc.items.delete(k))],
  ])("an account that %s sends nothing, says why, and no other stands in", async (_what, breakIt) => {
    const id = await ask(SECOND);
    yes(id);
    breakIt();
    const ended = await pass(id);
    expect(ended).toMatchObject({ outcome: "not_reached", text: expect.stringMatching(/^Nothing was sent\. .+ A new card asks you again\.$/) });
    expect(payload(ended?.["next"] as number)).toMatchObject({ mailbox: SECOND, account: LATER, note: "not_reached" });
    expect(sent()).toEqual([0, 0]);
  });

  it("an earlier sending permission holds up only its own mailbox (D251)", async () => {
    const [a, b] = [await ask(FIRST), await ask(SECOND)];
    row(LATER.slot, "granted_tools = (SELECT json_group_array(json_remove(value, '$.permission')) FROM json_each(granted_tools))");
    const needs = () => Object.fromEntries(listApprovals(env.store).map((c) => [c.id, c.email_needs]));
    expect(needs()).toEqual({ [a]: undefined, [b]: "permission_changed" });
    // Each waiting card names its own connection's row, for its link.
    const card = (id: number) => listApprovals(env.store).find((c) => c.id === id)?.email_account;
    expect([card(a), card(b)]).toEqual([mcpRow(env.store, "gmail")?.id, mcpRow(env.store, LATER)?.id]);
    // It is ticked, so it is never called "not allowed": it needs the owner's sign-in.
    await expect(call("email_send", { draft_id: "d1", mailbox: SECOND })).rejects.toThrow(/^tool_unavailable: second@example\.test can't be used for this until the owner signs in again in Integrations/);
    expect(await call("email_search", { query: "x", mailbox: SECOND })).toContain("b1");
    yes(b);
    const ended = await pass(b);
    expect(ended).toMatchObject({ outcome: "not_reached", reason: { case: "permission_changed", step: "sign_in" } });
    const again = ended?.["next"] as number;
    yes(a);
    expect(await pass(a)).toMatchObject({ outcome: "sent" });
    expect(sent()).toEqual([1, 0]);
    // The second mailbox signs in once more: its card is the same one, asks for nothing now, and goes out from there.
    await add(LATER, SECOND);
    expect(needs()).toEqual({ [again]: undefined });
    yes(again);
    expect(await pass(again)).toMatchObject({ outcome: "sent" });
    expect(sent()).toEqual([1, 1]);
  });

  it.each<[string, (f: FakeMcp) => void, string]>([
    ["can't be stored", () => void (kc.failNext = 1), "credential_failed"],
    ["is for another account", (f) => void (f.idClaims = { email: "other@example.test", email_verified: true }), "account_changed"],
    ["is for the other connected account", (f) => void (f.idClaims = { email: FIRST, email_verified: true }), "account_changed"],
    ["leaves the permission out", (f) => void (f.scope = "openid https://www.googleapis.com/auth/gmail.messages.readonly https://www.googleapis.com/auth/gmail.drafts"), "permission_missing"],
  ])("a new sign-in of one account that %s leaves both accounts, their sign-ins and cards as they were (D251)", async (_what, breakIt, reason) => {
    const cards = [await ask(FIRST), await ask(SECOND)];
    row(LATER.slot, "granted_tools = (SELECT json_group_array(json_remove(value, '$.permission')) FROM json_each(granted_tools))");
    const state = () => [new Map(kc.items), env.store.prepare("SELECT * FROM mcp_connections ORDER BY slot").all(), listMcpConnections(env.store).map((c) => c.can_ask)];
    const before = state();
    expect(before[2]).toMatchObject([[], [{ id: "send", again: ["email_send"] }]]);
    const f = servers[SECOND] as FakeMcp;
    const opened = await connector.connect(env.store, LATER, env.now, undefined, ["send"]);
    if (!opened.ok) throw new Error(opened.error);
    breakIt(f);
    await f.browse(opened.authorize_url);
    expect(await opened.done).toMatchObject({ ok: false, reason });
    expect(state()).toEqual(before);
    for (const id of cards) expect(await pass(id)).toBeUndefined();
    expect(pendingIds()).toEqual(cards);
    expect(sent()).toEqual([0, 0]);
  });

  it("a sending permission that changed while the draft is read again stops the send", async () => {
    const id = await ask(SECOND);
    yes(id);
    whileReading = () => row(LATER.slot, "granted_tools = '[]'");
    expect(await pass(id)).toMatchObject({ outcome: "not_reached", reason: { case: "permission_needed" } });
    expect(sent()).toEqual([0, 0]);
  });

  it("a card with an account that isn't one is never sent", async () => {
    for (const account of [{ kind: "gmail", slot: "nonsense" }, { kind: "slack", slot: "" }, null]) {
      const id = await ask(SECOND);
      env.store.prepare("UPDATE approvals SET payload_json = json_set(payload_json, '$.account', json(?)) WHERE id = ?").run(JSON.stringify(account), id);
      yes(id);
      expect(await pass(id), JSON.stringify(account)).toMatchObject({ outcome: "refused" });
    }
    expect(sent()).toEqual([0, 0]);
  });

  it.each([
    ["disconnected", "status = 'disconnected', account_address = NULL", "refused"],
    ["signed out", "status = 'expired'", "not_reached"],
    ["signed in as another account", "account_address = 'other@example.test'", "refused"],
  ])("an account %s while the draft is read again stops the send", async (_what, set, outcome) => {
    const id = await ask(SECOND);
    yes(id);
    whileReading = () => row(LATER.slot, set);
    expect(await pass(id)).toMatchObject({ outcome });
    expect(sent()).toEqual([0, 0]);
    // Nothing was asked of Gmail, so nothing is in doubt.
    expect(env.store.prepare("SELECT COUNT(*) FROM events WHERE kind = 'email_send_started'").pluck().get()).toBe(0);
  });

  it("an older card, which names no account, is sent only while one Gmail is connected and it is the card's", async () => {
    const two = await ask(FIRST);
    makeOld(two);
    expect(await pass(two)).toMatchObject({ outcome: "withdrawn", unclear: true, text: expect.stringContaining("doesn't say which connected Gmail") });
    expect(JSON.stringify(env.store.prepare("SELECT payload_json FROM event_queue").pluck().all())).toContain("Ask again with kernel_email_send");
    const wrong = await ask(SECOND);
    makeOld(wrong);
    yes(wrong);
    row(LATER.slot, "status = 'disconnected', account_address = NULL");
    expect(await pass(wrong)).toMatchObject({ outcome: "refused" });
    expect(sent()).toEqual([0, 0]);
    const right = await ask(FIRST);
    makeOld(right);
    expect(await pass(right)).toBeUndefined();
    yes(right);
    expect(await pass(right)).toMatchObject({ outcome: "sent" });
    expect(sent()).toEqual([1, 0]);
  });

  it("an older card is only ever the first account's: with its address at a later slot it is withdrawn, so it can't be sent beside a new card", async () => {
    const id = await ask(FIRST);
    makeOld(id);
    row("", "status = 'disconnected', account_address = NULL");
    row(LATER.slot, `account_address = '${FIRST}'`);
    expect(await pass(id)).toMatchObject({ outcome: "withdrawn" });
    expect(pendingIds()).toEqual([]);
  });

  it("a card with no address never matches a connection with none", async () => {
    const id = await ask(FIRST);
    env.store.prepare("UPDATE approvals SET payload_json = json_remove(payload_json, '$.mailbox') WHERE id = ?").run(id);
    yes(id);
    row("", "account_address = NULL");
    expect(await pass(id)).toMatchObject({ outcome: "refused" });
    expect(sent()).toEqual([0, 0]);
  });

  it("every later card for the same email keeps the account: changed, Gmail's question, unknown, asked again", async () => {
    const id = await ask(SECOND);
    env.store.prepare("UPDATE approvals SET payload_json = json_set(payload_json, '$.email.subject', 'Older') WHERE id = ?").run(id);
    const next = async (card: number, decision: "once" | "deny", outcome: string): Promise<number> => {
      decideApproval(env.store, { id: card, decision, by: "owner" }, env.now());
      const ended = await pass(card);
      expect(ended).toMatchObject({ outcome });
      expect(payload(ended?.["next"] as number), outcome).toMatchObject({ mailbox: SECOND, account: LATER });
      return ended?.["next"] as number;
    };
    const changed = await next(id, "once", "changed");
    sendAnswers = [
      { stream: { resultType: "input_required", requestState: "s", inputRequests: { c: { method: "elicitation/create", params: { mode: "form", message: "Send?", requestedSchema: { type: "object", properties: { c: { type: "string", title: "Send?", enum: ["ALLOW_ONCE", "DENY_ONCE"], enumNames: ["Allow once", "Deny"] } } } } } } } },
      { drop: true },
    ];
    const question = await next(changed, "once", "service_asks");
    const unknown = await next(question, "once", "unknown");
    const again = await next(unknown, "deny", "asked_again");
    yes(again);
    expect(await pass(again)).toMatchObject({ outcome: "sent" });
    expect(called(FIRST)).toEqual([]);
  });

  it("a second Gmail connected while an older card's draft is read stops that card too", async () => {
    row(LATER.slot, "status = 'disconnected'");
    const id = await ask(FIRST);
    makeOld(id);
    yes(id);
    whileReading = () => row(LATER.slot, "status = 'connected'");
    expect(await pass(id)).toMatchObject({ outcome: "refused" });
    expect(sent()).toEqual([0, 0]);
  });

  const settings = () => (JSON.parse(readFileSync(agentSettingsPath(env.store.dataDir, "wright"), "utf8")) as { connectors?: unknown }).connectors;
  const set = async (value: string) => {
    const route = rosterRoutes.find((r) => r.path === "/agents/:id/set");
    return route?.handler({ store: env.store, now: env.now, params: { id: "wright" }, query: {}, body: { field: "connectors", value } } as never);
  };

  it("the owner ticks one address at a time, only a connected one, and Disconnect clears just its own", async () => {
    const file = agentSettingsPath(env.store.dataDir, "wright");
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, JSON.stringify({ ...(JSON.parse(defaultWrightSettingsJson()) as object), model: "test-model" }));
    expect(await set("gmail:email_read")).toMatchObject({ status: 200 });
    expect(settings()).toEqual({ gmail: ["email_read"] });
    expect(await set("gmail/nobody@example.test:email_read")).toMatchObject({ status: 409, body: { error: "mailbox_not_connected" } });
    expect(await set(`gmail/${SECOND}:email_search`)).toMatchObject({ status: 200, body: { agent: { connector_grants: { gmail: ["email_read", "email_search"], mailboxes: { [FIRST]: ["email_read"], [SECOND]: ["email_search"] } } } } });
    expect(settings()).toEqual({ gmail: { [FIRST]: ["email_read"], [SECOND]: ["email_search"] } });
    const route = mcpRoutes(connector).find((r) => r.method === "POST" && r.path.endsWith("/disconnect"));
    const disconnect = (body?: unknown) => route?.handler({ store: env.store, now: env.now, params: { kind: "gmail" }, query: {}, body } as never);
    // Which one must be said, and a refusal clears nothing.
    expect(await disconnect()).toMatchObject({ status: 409, body: { error: "account_needed" } });
    for (const body of [{ connection: "1" }, { connection: 0 }, { another: true }]) expect(await disconnect(body), JSON.stringify(body)).toMatchObject({ status: 400 });
    expect(await disconnect({ connection: 99 })).toMatchObject({ status: 404 });
    expect(settings()).toEqual({ gmail: { [FIRST]: ["email_read"], [SECOND]: ["email_search"] } });
    expect(await disconnect({ connection: mcpRow(env.store, "gmail")?.id })).toMatchObject({ status: 200, body: { grants: { cleared: ["wright"] } } });
    expect(settings()).toEqual({ gmail: { [SECOND]: ["email_search"] } });
  });
});
