// Sending an email (D220): the extra permission, the owner's card, the kernel's one send, Google's own question, and
// every way a send can end. Over the fake MCP server only: never the real network, the Keychain or a mailbox.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { alwaysRefusal, approvalView, decideApproval, getApproval, listApprovals, withoutEmail } from "../src/approvals/store.js";
import { threadsPart } from "../src/console/threads.js";
import type { ApprovalView, EmailSendView } from "../src/approvals/store.js";
import type { ContributedToolContext } from "../src/features/index.js";
import { approvalCard } from "../src/gateway/cards.js";
import { renderMessage } from "../src/gateway/render.js";
import { EMAIL_CARD_MAX, EmailSender } from "../src/integrations/email/send.js";
import { emailTools } from "../src/integrations/email/tools.js";
import { MCP_SERVERS, createMcpConnector, listMcpConnections } from "../src/integrations/mcp/connector.js";
import type { McpConnector } from "../src/integrations/mcp/connector.js";
import { classifyDryRunCall } from "../src/sessions/dry-run.js";
import { draftDecision } from "../src/sessions/draft-mode.js";
import { boundaryDecision, classifyToolCall } from "../src/sessions/policy.js";
import { fakeKeychain, startFakeMcp } from "./fixtures/mcp-fake.js";
import type { FakeKeychain, FakeMcp, FakeMcpOptions } from "./fixtures/mcp-fake.js";
import { loopEnv } from "./loop-helpers.js";
import type { LoopEnv } from "./loop-helpers.js";

const CLIENT = { client_id: "123456789012-abcdefghijklmnopqrstuvwxyz012345.apps.googleusercontent.com", client_secret: "OWNER-secret_abc123" };
const SEND_SCOPE = "https://www.googleapis.com/auth/gmail.compose";
const TOOLS = ["search_threads", "get_thread", "get_message", "create_draft", "update_draft", "get_draft", "send_message"].map((name) => ({ name, inputSchema: { type: "object" } }));
const DRAFT = { id: "d1", sender: "owner@example.test", toRecipients: ["ana@example.test"], ccRecipients: ["cy@example.test"], bccRecipients: ["bo@example.test"], subject: "SUBJ-1", plaintextBody: "BODY-1", htmlBody: "", viewUrl: "https://mail.google.com/mail/#drafts/d1" };

type Raw = ReturnType<NonNullable<FakeMcpOptions["rawCall"]>>;
let env: LoopEnv;
let f: FakeMcp;
let kc: FakeKeychain;
let connector: McpConnector;
let sender: EmailSender;
/** The draft in the fake mailbox, `undefined` once it is gone or holds a file; and how a send is answered, in turn. */
let draft: Record<string, unknown> | undefined;
/** The code Google gives when it won't open the draft. */
let draftFails: number | undefined;
let sends: ((params: Record<string, unknown>) => Raw)[];
let sentWith: Record<string, unknown>[];
let session: number;
/** What went to the kernel's log. */
let logged: string[];

const result = (value: object): Raw => ({ body: { result: { resultType: "complete", content: [], ...value } } });
const sentOk = (): Raw => result({ structuredContent: { id: "m9", threadId: "t9", viewUrl: "https://mail.google.com/mail/#sent/m9" } });
const refusal = (code?: number): Raw => result({ isError: true, content: [{ type: "text", text: "SERVER-WORDS" }], ...(code === undefined ? {} : { _meta: { "google.com/error": { code } } }) });
const GOOGLE_ASKS = {
  resultType: "input_required",
  requestState: "opaque-state",
  inputRequests: {
    approval_choice: {
      method: "elicitation/create",
      params: {
        mode: "form",
        message: "Studio wants to send to **ana@example.test**",
        requestedSchema: { type: "object", properties: { approval_choice: { type: "string", title: "Send email?", enum: ["ALLOW_ONCE", "ALLOW_AUDIENCE_ALWAYS", "ALLOW_TOOL_ALWAYS", "DENY_ONCE"], enumNames: ["Allow once", "Always allow for ana", "Always allow", "Deny"] } } },
      },
    },
  },
};
const asks = (): Raw => ({ stream: GOOGLE_ASKS });

beforeEach(async () => {
  env = loopEnv("2026-12-26T10:00:00.000Z");
  draft = { ...DRAFT };
  draftFails = undefined;
  sends = [];
  sentWith = [];
  logged = [];
  f = await startFakeMcp({
    registration: false,
    ownerClient: { id: CLIENT.client_id, secret: CLIENT.client_secret },
    tools: TOOLS,
    rawCall: (name, params) => {
      if (name !== "send_message") return undefined;
      sentWith.push(params);
      return (sends.shift() ?? sentOk)(params);
    },
    callResult: (name) => {
      if (name === "create_draft") return { content: [], structuredContent: { id: "d1" } };
      if (name === "get_draft" && draftFails !== undefined) return { content: [{ type: "text", text: "SERVER-WORDS" }], isError: true, _meta: { "google.com/error": { code: draftFails } } } as never;
      if (name === "get_draft" && draft !== undefined) return { content: [], structuredContent: draft };
      return { content: [{ type: "text", text: "SERVER-WORDS" }], isError: true };
    },
  });
  f.idClaims = { email: "Owner@example.test", email_verified: true };
  kc = fakeKeychain();
  connector = createMcpConnector({ keychain: kc.reader, writer: kc.writer, deleter: kc.deleter, serverFor: () => ({ ...MCP_SERVERS.gmail, url: f.mcpUrl, revokeUrl: `${f.origin}/revoke` }), allowLoopbackHttp: true });
  sender = new EmailSender({ keychain: kc.reader, http: { allowLoopbackHttp: true }, warn: (line) => logged.push(line) });
  session = Number(env.store.prepare("INSERT INTO sessions (agent, status) VALUES ('wright', 'running')").run().lastInsertRowid);
});

afterEach(async () => {
  await sender.idle();
  connector.cancel("gmail");
  await f.close();
  env.cleanup();
});

async function connect(permissions?: string[], typed: typeof CLIENT | undefined = CLIENT) {
  const opened = await connector.connect(env.store, "gmail", env.now, typed, permissions);
  if (!opened.ok) throw new Error(opened.error);
  await f.browse(opened.authorize_url);
  return { scopes: (new URL(opened.authorize_url).searchParams.get("scope") ?? "").split(" "), outcome: await opened.done };
}

async function tool(action: string, args: Record<string, unknown>): Promise<string> {
  const found = emailTools(env.store, { gmail: ["email_draft", "email_send"] }, { keychain: kc.reader, http: { allowLoopbackHttp: true } }).find((t) => t.serverTool === action);
  if (found === undefined) throw new Error(`no tool ${action}`);
  return String(await found.handler(args as never, { store: env.store, sessionId: session, now: env.now, stepKey: (k: string) => k } as unknown as ContributedToolContext));
}

/** Connected with sending, a draft Studio made, and the agent's ask: the first card. */
async function asked(): Promise<ApprovalView> {
  await connect(["send"]);
  await tool("email_draft", { to: ["ana@example.test"], subject: "SUBJ-1", body: "BODY-1" });
  expect(await tool("email_send", { draft_id: "d1" })).toMatch(/^held as approval \d+\. Nothing was sent\./);
  return waiting();
}

function waiting(): ApprovalView {
  const pending = listApprovals(env.store);
  expect(pending).toHaveLength(1);
  return pending[0] as ApprovalView;
}

async function pass(): Promise<void> {
  sender.pass(env.store, env.now);
  await sender.idle();
}

async function answer(card: ApprovalView, yes: boolean): Promise<EmailSendView | undefined> {
  decideApproval(env.store, { id: card.id, decision: yes ? "once" : "deny", by: "owner" } as never, env.now());
  await pass();
  return outcomeOf(card.id);
}

const outcomeOf = (id: number): EmailSendView | undefined => approvalView(env.store, getApproval(env.store, id) as never).email_send;
/** What the event log kept about why a send wasn't confirmed. */
const reasonOf = (id: number): unknown =>
  (JSON.parse(env.store.prepare<[number], string>("SELECT payload_json FROM events WHERE kind = 'email_send_settled' AND json_extract(payload_json, '$.approval_id') = ?").pluck().get(id) as string) as { reason?: unknown }).reason;
const stage = (card: ApprovalView): Record<string, unknown> => card.payload as Record<string, unknown>;
const told = (): { text: string; agent: string }[] =>
  env.store.prepare<[], string>("SELECT payload_json FROM event_queue WHERE kind = 'message'").pluck().all().map((p) => JSON.parse(p) as { text: string; agent: string }).filter((p) => p.text.includes("the email in draft"));

describe("the permission to send", () => {
  it("is asked for only when named, is offered until then, and a reconnect keeps it", async () => {
    expect((await connect()).scopes).not.toContain(SEND_SCOPE);
    expect(listMcpConnections(env.store)[0]).toMatchObject({ granted_tools: ["email_search", "email_read", "email_draft"], can_ask: [{ id: "send", label: "Send email" }] });
    expect((await connect(["send"], undefined)).scopes).toContain(SEND_SCOPE);
    expect(listMcpConnections(env.store)[0]).toMatchObject({ granted_tools: ["email_search", "email_read", "email_draft", "email_send"], can_ask: [] });
    expect((await connect(undefined, undefined)).scopes).toContain(SEND_SCOPE);
    expect(await connector.connect(env.store, "gmail", env.now, undefined, ["trash"])).toMatchObject({ ok: false, error: "permission_unknown" });
  });

  it("left unticked on Google's page changes nothing and is named", async () => {
    await connect();
    f.scope = "openid https://www.googleapis.com/auth/gmail.messages.readonly https://www.googleapis.com/auth/gmail.drafts";
    expect((await connect(["send"], undefined)).outcome).toEqual({ ok: false, reason: "permission_missing", missing: ["send"] });
    expect(listMcpConnections(env.store)[0]).toMatchObject({ status: "connected", can_ask: [{ id: "send" }] });
  });
});

describe("a sign-in from before D251 (gmail.send)", () => {
  /** The row as the earlier version stored it: the tool, and not under which permission. */
  const age = () => env.store.prepare("UPDATE mcp_connections SET granted_tools = (SELECT json_group_array(json_remove(value, '$.permission')) FROM json_each(granted_tools)) WHERE kind = 'gmail'").run();
  const view = () => listMcpConnections(env.store)[0];

  it("can't send and says so; reading and drafts go on; any new sign-in asks for the right permission", async () => {
    await connect(["send"]);
    age();
    expect(view()).toMatchObject({ status: "connected", granted_tools: ["email_search", "email_read", "email_draft"], can_ask: [{ id: "send", label: "Send email", again: ["email_send"] }] });
    await expect(tool("email_send", { draft_id: "d1" })).rejects.toThrow("no tool email_send");
    expect(await tool("email_draft", { to: ["ana@example.test"], subject: "S", body: "B" })).toContain("d1");
    const { scopes } = await connect(undefined, undefined);
    expect(scopes).toContain(SEND_SCOPE);
    expect(scopes).not.toContain("https://www.googleapis.com/auth/gmail.send");
    expect(view()).toMatchObject({ granted_tools: ["email_search", "email_read", "email_draft", "email_send"], can_ask: [] });
  });

  it("a yes tries no send and asks again; the waiting card survives the new sign-in, and its yes sends once", async () => {
    const card = await asked();
    age();
    expect(await answer(card, true)).toMatchObject({ outcome: "not_reached", reason: { case: "permission_changed", step: "sign_in" }, text: expect.stringContaining("Google hadn't allowed Studio to send from this mailbox yet.") });
    expect(sentWith).toEqual([]);
    const next = waiting();
    expect(stage(next)).toMatchObject({ stage: "send", note: "not_reached" });
    expect(next.email_needs).toBe("permission_changed");
    await connect(["send"], undefined);
    await pass();
    // The card is the same one, and asks for no sign-in any more: neither beside its words nor in them.
    expect(waiting().id).toBe(next.id);
    expect(waiting().email_needs).toBeUndefined();
    expect(JSON.stringify(waiting().payload)).not.toMatch(/sign-in first|Continue to Google|tick Send/);
    expect(await answer(next, true)).toMatchObject({ outcome: "sent" });
    expect(sentWith).toHaveLength(1);
  });

  it.each<[string, (url: string) => Promise<void>, object]>([
    ["cancelled", async () => void connector.cancel("gmail"), { ok: false }],
    ["made with another account", async (url) => ((f.idClaims = { email: "other@example.test", email_verified: true }), void (await f.browse(url))), { ok: false, reason: "account_changed" }],
    ["with the permission left unticked", async (url) => ((f.scope = "openid https://www.googleapis.com/auth/gmail.messages.readonly https://www.googleapis.com/auth/gmail.drafts"), void (await f.browse(url))), { ok: false, reason: "permission_missing", missing: ["send"] }],
  ])("a new sign-in that is %s: the connection, the address, the ask and the waiting card stay as before", async (_n, then, outcome) => {
    const card = await asked();
    age();
    const before = view();
    const signIn = kc.items.get("loomwright-studio-mcp-gmail");
    const opened = await connector.connect(env.store, "gmail", env.now, undefined, ["send"]);
    if (!opened.ok) throw new Error(opened.error);
    await then(opened.authorize_url);
    expect(await opened.done).toMatchObject(outcome);
    expect(view()).toEqual(before);
    expect(signIn).toBeDefined();
    expect(kc.items.get("loomwright-studio-mcp-gmail")).toBe(signIn);
    expect(await tool("email_draft", { to: ["ana@example.test"], subject: "S", body: "B" })).toContain("d1");
    await pass();
    expect(waiting().id).toBe(card.id);
    expect(sentWith).toEqual([]);
  });

  it("a new sign-in this computer can't store puts the earlier one back: the connection and the waiting card stay", async () => {
    const card = await asked();
    age();
    const before = view();
    const signIn = kc.items.get("loomwright-studio-mcp-gmail");
    const opened = await connector.connect(env.store, "gmail", env.now, undefined, ["send"]);
    if (!opened.ok) throw new Error(opened.error);
    kc.failNext = 1;
    await f.browse(opened.authorize_url);
    expect(await opened.done).toEqual({ ok: false, reason: "credential_failed" });
    expect(view()).toEqual(before);
    expect(kc.items.get("loomwright-studio-mcp-gmail")).toBe(signIn);
    await pass();
    expect(waiting().id).toBe(card.id);
  });

  it("a mailbox connected again without sending: the card says to tick Send email, not to press a button that isn't there", async () => {
    const card = await asked();
    env.store.prepare("UPDATE mcp_connections SET granted_tools = (SELECT json_group_array(json(value)) FROM json_each(granted_tools) WHERE json_extract(value, '$.name') <> 'email_send') WHERE kind = 'gmail'").run();
    expect(waiting().email_needs).toBe("permission_needed");
    expect(await answer(card, true)).toMatchObject({ outcome: "not_reached", reason: { case: "permission_needed" } });
    expect(sentWith).toEqual([]);
  });
});

describe("asking to send", () => {
  it("files one kernel-held card with the whole email, and sends nothing", async () => {
    const card = await asked();
    expect(stage(card)).toMatchObject({ source: "email-send", stage: "send", mailbox: "owner@example.test", draft_id: "d1", email: { from: "owner@example.test", to: ["ana@example.test"], cc: ["cy@example.test"], bcc: ["bo@example.test"], subject: "SUBJ-1", body: "BODY-1" } });
    expect(card).toMatchObject({ requesting_agent: "wright", requesting_session: null, choices: [{ label: "Send", decision: "once" }, { label: "Don't send", decision: "deny" }] });
    expect(card.action).not.toContain("SUBJ-1");
    const row = getApproval(env.store, card.id) as never;
    expect(alwaysRefusal(env.store, row)).toMatch(/^always never covers sending an email/);
    expect(() => decideApproval(env.store, { id: card.id, decision: "always", by: "owner" } as never, env.now())).toThrow();
    await pass();
    expect(sentWith).toEqual([]);
    expect(await tool("email_send", { draft_id: "d1" })).toMatch(new RegExp(`^already with the owner as approval ${card.id}\\.`));
  });

  it("replaces the waiting card when the draft changed", async () => {
    const first = await asked();
    draft = { ...DRAFT, plaintextBody: "BODY-2" };
    await tool("email_send", { draft_id: "d1" });
    const second = waiting();
    expect(second.id).not.toBe(first.id);
    await pass();
    expect(outcomeOf(first.id)?.outcome).toBe("replaced");
    expect(told()).toEqual([]);
  });

  it("refuses another's draft, one with a file, one to nobody and one too long to show", async () => {
    await connect(["send"]);
    await expect(tool("email_send", { draft_id: "owners" })).rejects.toThrow(/^email_draft_not_studios/);
    await tool("email_draft", { body: "x" });
    draft = undefined;
    await expect(tool("email_send", { draft_id: "d1" })).rejects.toThrow(/^email_not_plain/);
    draft = { ...DRAFT, toRecipients: [], ccRecipients: [], bccRecipients: [] };
    await expect(tool("email_send", { draft_id: "d1" })).rejects.toThrow(/^email_not_sendable/);
    draft = { ...DRAFT, plaintextBody: "x".repeat(EMAIL_CARD_MAX) };
    await expect(tool("email_send", { draft_id: "d1" })).rejects.toThrow(/^email_not_sendable/);
    expect(listApprovals(env.store, { all: true })).toEqual([]);
  });

  it("is outward without a second hold: `never` denies it, draft mode records it, a dry run names it", () => {
    const name = "mcp__kernel__kernel_email_send";
    const rail = classifyToolCall(name, { draft_id: "d1" }, { dataDir: "/data", homeDir: "/home/o", cwd: "/work" });
    if (rail.kind !== "outward") throw new Error("not outward");
    expect(rail).toMatchObject({ action: "email_send", unheld: "own_card" });
    const policy = { allowedTools: [name], allowedBashPrefixes: [] };
    expect(boundaryDecision({ ...policy, never: ["mcp_write"] }, rail)).toMatchObject({ kind: "boundary", category: "mcp_write" });
    expect(draftDecision({ ...policy, mode: "draft" }, rail)).toMatchObject({ kind: "draft", action: "email_send" });
    expect(classifyDryRunCall(name, {}, { decision: "allow", reason: "tool_allowed" }, rail)).toMatchObject({ kind: "would_do", entry: { would: "held" } });
  });

  it("never shows the email's text on the phone, or any of it to a session or in an event", async () => {
    const card = await asked();
    const phone = approvalCard(env.store, card.id);
    if (phone === undefined) throw new Error("no card");
    expect(phone).toMatchObject({ kind: "email_send", shape: "text", body: ["From: owner@example.test", "To: ana@example.test", "Cc: cy@example.test", "Bcc: bo@example.test", "Subject: SUBJ-1"] });
    const shown = renderMessage(phone, "card", "main", {} as never, "n");
    expect(shown.message.buttons).toEqual([]);
    expect(shown.message.text).toContain("SUBJ-1");
    expect(shown.message.text).not.toContain("BODY-1");
    const thread = async (client: string) => {
      const route = threadsPart.routes?.find((r) => r.path === "/threads/:agent" && r.method === "GET");
      return JSON.stringify(await route?.handler({ store: env.store, params: { agent: "wright" }, query: {}, caller: { client } } as never));
    };
    expect(await thread("app")).toContain("BODY-1");
    const session = await thread("session");
    expect(session).toContain(`"id":${card.id}`);
    await answer(card, true);
    const rest = JSON.stringify([session, withoutEmail(card), env.store.prepare("SELECT payload_json FROM events").all(), env.store.prepare("SELECT * FROM notifications").all(), env.store.prepare("SELECT payload_json FROM event_queue").all()]);
    for (const word of ["SUBJ-1", "BODY-1", "ana@example.test"]) expect(rest).not.toContain(word);
  });
});

describe("after the owner's answer", () => {
  it("yes sends that draft once, and tells the agent", async () => {
    const card = await asked();
    expect(await answer(card, true)).toMatchObject({ outcome: "sent", url: "https://mail.google.com/mail/#sent/m9" });
    expect(sentWith).toMatchObject([{ name: "send_message", arguments: { draftId: "d1" }, _meta: { "io.modelcontextprotocol/clientCapabilities": { elicitation: { form: {} } } } }]);
    await pass();
    expect(sentWith).toHaveLength(1);
    expect(told()).toMatchObject([{ agent: "wright", text: expect.stringContaining("it was sent, once") }]);
  });

  it("no sends nothing, and tells the agent not to try another way", async () => {
    expect(await answer(await asked(), false)).toMatchObject({ outcome: "denied" });
    expect(sentWith).toEqual([]);
    expect(told()[0]?.text).toContain("the owner said no");
  });

  it.each([
    ["the text", { plaintextBody: "BODY-2" }],
    ["a hidden copy", { bccRecipients: ["bo@example.test", "eve@evil.test"] }],
    ["the formatting", { htmlBody: "<b>BODY-1</b>" }],
  ])("a draft changed since (%s) is not sent: a new card shows it as it is now", async (_what, change) => {
    const card = await asked();
    draft = { ...DRAFT, ...change };
    const ended = await answer(card, true);
    const next = waiting();
    expect(ended).toMatchObject({ outcome: "changed", next: next.id });
    expect(stage(next)).toMatchObject({ stage: "send", note: "changed" });
    expect(sentWith).toEqual([]);
    expect(await answer(next, true)).toMatchObject({ outcome: "sent" });
    expect(sentWith).toHaveLength(1);
  });

  it("a draft with a file added, or gone, is not sent", async () => {
    const card = await asked();
    draft = undefined;
    const ended = await answer(card, true);
    // Google names no cause, so the card names none as the cause.
    expect(ended).toMatchObject({ outcome: "refused", text: expect.stringContaining("Gmail wouldn't open the draft, and didn't say why."), reason: { case: "draft_refused", step: "draft" } });
    expect(sentWith).toEqual([]);
    expect(listApprovals(env.store)).toEqual([]);
  });

  it("a limit at Google while the draft is read is never told as a sent or changed draft: the card asks again and says why", async () => {
    const card = await asked();
    draftFails = 429;
    const reason = { case: "draft_refused", step: "draft", service_code: 429 };
    expect(await answer(card, true)).toMatchObject({ outcome: "not_reached", text: "Nothing was sent. Google refused to open the draft just then. A new card asks you again.", reason });
    expect(stage(waiting())).toMatchObject({ note: "not_reached", why: "Google refused to open the draft just then.", reason });
    expect(JSON.stringify(env.store.prepare("SELECT payload_json FROM events").all())).not.toContain("SERVER-WORDS");
    draftFails = undefined;
    // What stopped the first try is not carried on to the next card.
    draft = { ...DRAFT, subject: "SUBJ-2" };
    expect(await answer(waiting(), true)).toMatchObject({ outcome: "changed" });
    expect(stage(waiting())).not.toHaveProperty("why");
    expect(stage(waiting())).not.toHaveProperty("reason");
  });

  it("an unknown send whose draft can't be opened is not called sent", async () => {
    sends = [() => ({ drop: true })];
    await answer(await asked(), true);
    draft = undefined;
    const ended = await answer(waiting(), false);
    expect(ended).toMatchObject({ outcome: "refused", text: expect.stringContaining("didn't say why") });
    expect(sentWith).toHaveLength(1);
  });

  it("a sign-in that lapsed before sending asks again, and Disconnect withdraws the waiting card", async () => {
    const card = await asked();
    env.store.prepare("UPDATE mcp_connections SET status = 'expired' WHERE kind = 'gmail'").run();
    expect(await answer(card, true)).toMatchObject({ outcome: "not_reached", text: "Nothing was sent. Gmail wasn't connected. A new card asks you again.", reason: { case: "not_connected", step: "sign_in" } });
    const next = waiting();
    await connector.disconnect(env.store, "gmail", env.now);
    await pass();
    expect(outcomeOf(next.id)?.outcome).toBe("withdrawn");
    expect(listApprovals(env.store)).toEqual([]);
    expect(sentWith).toEqual([]);
  });
});

describe("Google's own question", () => {
  it("is put to the owner in Google's words, and their yes is carried back", async () => {
    const card = await asked();
    sends = [asks];
    expect(await answer(card, true)).toMatchObject({ outcome: "service_asks" });
    const next = waiting();
    expect(stage(next)).toMatchObject({ stage: "service", question: { title: "Send email?", message: "Studio wants to send to **ana@example.test**", allow: "Allow once", deny: "Deny" } });
    expect(next.choices).toEqual([{ label: "Allow once", decision: "once" }, { label: "Deny", decision: "deny" }]);
    // Of its lasting answers only the one for these recipients, and that apart from the two (D257).
    expect(next.gmail_always).toEqual({ label: "Always allow for this email's recipients" });
    expect(JSON.stringify(next)).not.toMatch(/"Always allow"|ALLOW_|opaque-state/);
    expect(told()).toEqual([]);
    expect(await answer(next, true)).toMatchObject({ outcome: "sent" });
    expect(sentWith[1]).toMatchObject({ name: "send_message", arguments: { draftId: "d1" }, requestState: "opaque-state", inputResponses: { approval_choice: { action: "accept", content: { approval_choice: "ALLOW_ONCE" } } } });
  });

  it("answered no sends nothing", async () => {
    sends = [asks];
    await answer(await asked(), true);
    expect(await answer(waiting(), false)).toMatchObject({ outcome: "denied" });
    expect(sentWith).toHaveLength(1);
  });

  it("does not outlive a change to the draft", async () => {
    sends = [asks];
    await answer(await asked(), true);
    draft = { ...DRAFT, subject: "SUBJ-2" };
    expect(await answer(waiting(), true)).toMatchObject({ outcome: "changed" });
    expect(sentWith).toHaveLength(1);
    expect(stage(waiting())["stage"]).toBe("send");
  });
});

describe("Google's lasting answer for the email's recipients (D257)", () => {
  type Choice = { enum: string[]; enumNames: string[] };
  /** Google's question in the shape of the two real sends, offering `offers` besides its two one-time answers. */
  const real = (offers: Record<string, string> = { ALLOW_AUDIENCE_ALWAYS: "Always allow for this recipient", ALLOW_TOOL_ALWAYS: "Always allow this tool" }) => (): Raw => {
    const question = structuredClone(GOOGLE_ASKS);
    const { params } = question.inputRequests.approval_choice;
    params.message = "To: ana\uff20example.\u200btest  \n\nSubject: SUBJ-1  \n\nBody:  \nBODY-1";
    const field = params.requestedSchema.properties.approval_choice as Choice & { title: string };
    field.title = "Allow My Studio to use send_message for this recipient?";
    field.enum = ["ALLOW_ONCE", ...Object.keys(offers), "DENY_ONCE"];
    field.enumNames = ["Allow once", ...Object.values(offers), "Don't allow"];
    return { stream: question };
  };
  const press = { decision: "once", by: "owner", client: "app", gmailAlways: true } as const;
  const askedByGoogle = async (offers?: Record<string, string>) => {
    sends = [real(offers)];
    await answer(await asked(), true);
    return waiting();
  };
  const events = (kind: string): Record<string, unknown>[] => env.store.prepare<[string], string>("SELECT payload_json FROM events WHERE kind = ? ORDER BY id").pluck().all(kind).map((p) => JSON.parse(p) as Record<string, unknown>);

  it("is carried back once on the owner's press, and the next email still gets Studio's own card", async () => {
    const card = await askedByGoogle();
    expect(card.gmail_always).toEqual({ label: "Always allow for this recipient" });
    expect(card.choices).toHaveLength(2);
    decideApproval(env.store, { id: card.id, ...press }, env.now());
    await pass();
    expect(outcomeOf(card.id)).toMatchObject({ outcome: "sent" });
    expect(sentWith).toHaveLength(2);
    expect(sentWith[1]).toMatchObject({ requestState: "opaque-state", inputResponses: { approval_choice: { action: "accept", content: { approval_choice: "ALLOW_AUDIENCE_ALWAYS" } } } });
    expect(events("approval_decided").at(-1)).toMatchObject({ id: card.id, decision: "once", gmail_always: true });
    expect(events("email_send_settled").at(-1)).toMatchObject({ gmail_always: "taken" });
    expect(events("email_send_started")).toEqual([{ approval_id: card.id - 1 }, { approval_id: card.id, gmail_always: true }]);
    const all = env.store.prepare<[], string>("SELECT payload_json FROM events UNION ALL SELECT payload_json FROM event_queue").pluck().all().join("\n") + logged.join("\n");
    expect(all).not.toMatch(/ana|BODY-1|SUBJ-1|My Studio/);

    // Google no longer asks; Studio does, about every email.
    sentWith = [];
    const next = await asked();
    await pass();
    expect(stage(next)["stage"]).toBe("send");
    expect(sentWith).toEqual([]);
    expect(await answer(next, true)).toMatchObject({ outcome: "sent" });
  });

  it("is passed on only when pressed: the ordinary yes stays for this one time", async () => {
    const card = await askedByGoogle();
    expect(await answer(card, true)).toMatchObject({ outcome: "sent" });
    expect(sentWith[1]).toMatchObject({ inputResponses: { approval_choice: { content: { approval_choice: "ALLOW_ONCE" } } } });
    expect(events("email_send_started").at(-1)).toEqual({ approval_id: card.id });
  });

  it.each<[string, Record<string, string>, boolean]>([
    ["for these recipients", { ALLOW_AUDIENCE_ALWAYS: "Always allow for this recipient" }, true],
    ["nothing lasting", {}, false],
    ["only wider ones", { ALLOW_TOOL_ALWAYS: "Always allow for this recipient", ALLOW_RESOURCE_ALWAYS: "Always allow for this email", ALLOW_OWNER_ALWAYS: "x" }, false],
  ])("Google offers %s: recorded as a bare yes or no", async (_n, offers, offered) => {
    const card = await askedByGoogle(offers);
    expect(events("email_send_settled").at(-1)).toMatchObject({ outcome: "service_asks", always_offered: offered });
    expect(logged).toEqual([`studio: email card ${card.id - 1}: Gmail asks; "always" for these recipients offered: ${offered ? "yes" : "no"}`]);
    expect("gmail_always" in card).toBe(offered);
    if (offered) return;
    expect(() => decideApproval(env.store, { id: card.id, ...press }, env.now())).toThrow(/didn't offer/);
    expect(waiting().id).toBe(card.id);
  });

  it("is refused, with nothing decided, unless the owner pressed it in the app", async () => {
    const card = await askedByGoogle();
    const others: object[] = [{ client: "cli" }, { client: undefined }, { client: "telegram" }, { client: "standing_answer" }, { via: "voice" }, { via: "recommended" }, { by: "manager" }, { decision: "deny" }, { answeredBy: { role: "manager", agent: "lw", mode: "auto" } }, { gmailAlways: false }];
    for (const over of others) expect(() => decideApproval(env.store, { id: card.id, ...press, ...over } as never, env.now()), JSON.stringify(over)).toThrow(/lasting answer to Gmail/);
    expect(() => decideApproval(env.store, { id: card.id, ...press, decision: "always" } as never, env.now())).toThrow();
    await pass();
    expect(waiting().id).toBe(card.id);
    expect(sentWith).toHaveLength(1);
  });

  it("no other card takes it, and a session never sees it", async () => {
    const card = await asked();
    expect(() => decideApproval(env.store, { id: card.id, ...press }, env.now())).toThrow(/didn't offer/);
    await answer(card, false);
    const google = await askedByGoogle();
    expect(withoutEmail(approvalView(env.store, getApproval(env.store, google.id) as never))).not.toHaveProperty("gmail_always");
  });

  it("doesn't reach Google when the draft changed", async () => {
    const card = await askedByGoogle();
    draft = { ...DRAFT, toRecipients: ["eve@example.test"] };
    decideApproval(env.store, { id: card.id, ...press }, env.now());
    await pass();
    expect(outcomeOf(card.id)).toMatchObject({ outcome: "changed", text: expect.stringContaining("Gmail didn't get your lasting yes") as string });
    expect(sentWith).toHaveLength(1);
    expect(waiting()).not.toHaveProperty("gmail_always");
  });

  it.each([["the one-time answer's words", "Allow once"], ["no words", ""], ["a hidden character", "Always\u202eallow"], ["a very long text", "Always ".repeat(20)], ["a one-time answer's, nearly", "Allow Once."], ["a no's", "Don\u2019t allow"], ["a wider one's", "Always allow this tool"]])("with %s, the button has Studio's own", async (_n, label) => {
    expect((await askedByGoogle({ ALLOW_AUDIENCE_ALWAYS: label })).gmail_always).toEqual({ label: "Always allow for this email's recipients" });
  });
});

describe("when Google's words or its answer to a lasting yes are odd (D257)", () => {
  it("a one-time answer that sounds lasting is called what it is", async () => {
    sends = [() => {
      const q = structuredClone(GOOGLE_ASKS);
      q.inputRequests.approval_choice.params.requestedSchema.properties.approval_choice.enumNames = ["Always allow for this recipient", "Allow once", "x", "Deny"];
      return { stream: q };
    }];
    await answer(await asked(), true);
    expect(waiting().choices?.[0]).toEqual({ label: "Allow once", decision: "once" });
    expect(waiting().gmail_always).toEqual({ label: "Always allow for this email's recipients" });
  });

  it.each<[string, () => Raw, string]>([
    ["refused", () => refusal(403), "refused"],
    ["lost", () => ({ drop: true }), "unknown"],
    ["another question", asks, "service_asks"],
  ])("%s: nobody says that Google saved it", async (_n, how, outcome) => {
    sends = [asks, how];
    await answer(await asked(), true);
    const card = waiting();
    decideApproval(env.store, { id: card.id, decision: "once", by: "owner", client: "app", gmailAlways: true }, env.now());
    await pass();
    expect(outcomeOf(card.id)).toMatchObject({ outcome, text: expect.stringContaining("can't tell whether Gmail saved your lasting yes") as string });
    expect(JSON.stringify(told())).not.toContain("lasting");
  });
});

describe("how a send can end", () => {
  const FIELDS = ["resultType", "content", "isError"];
  const NOT_SENT: [string, () => Raw, object][] = [
    ["HTTP 403", () => ({ status: 403 }), { case: "sign_in", http_status: 403 }],
    ["HTTP 401", () => ({ status: 401 }), { case: "sign_in", http_status: 401 }],
    ["HTTP 400", () => ({ status: 400 }), { case: "turned_down", http_status: 400 }],
    ["a refused argument", () => ({ body: { error: { code: -32602, message: "x" } } }), { case: "turned_down", http_status: 200, rpc_code: -32602 }],
    ["headers the protocol wants", () => ({ status: 400, body: { error: { code: -32020, message: "Header mismatch" } } }), { case: "turned_down", http_status: 400, rpc_code: -32020 }],
    ["a protocol version it doesn't speak", () => ({ status: 400, body: { error: { code: -32022, message: "x" } } }), { case: "turned_down", http_status: 400, rpc_code: -32022 }],
    ["a tool error with a reason", () => refusal(403), { case: "said_no", http_status: 200, service_code: 403, fields: [...FIELDS, "_meta"] }],
    ["a question Studio can't show", () => result({ resultType: "input_required" }), { case: "turned_down", http_status: 200, fields: ["resultType", "content"] }],
  ];
  it.each(NOT_SENT)("%s: not sent, not tried again, and the reason kept", async (_n, how, reason) => {
    sends = [how];
    const card = await asked();
    const ended = await answer(card, true);
    expect(ended).toMatchObject({ outcome: "refused", reason });
    // Only a 401 says the sign-in is what Google minded.
    expect(ended?.text.includes("did not accept Studio's sign-in")).toBe((reason as { http_status?: number }).http_status === 401);
    if ((reason as { http_status?: number }).http_status === 403) expect(ended?.text).toContain("Studio doesn't know why.");
    expect(reasonOf(card.id)).toEqual(reason);
    expect(logged).toEqual([`studio: email card ${card.id}: ${(reason as { case: string }).case === "sign_in" ? "unauthorized" : "refused"}, ${JSON.stringify(reason)}`]);
    await pass();
    expect(sentWith).toHaveLength(1);
    expect(JSON.stringify(told())).not.toContain("SERVER-WORDS");
  });

  const UNKNOWN: [string, () => Raw, object, string, string][] = [
    ["a dropped connection", () => ({ drop: true }), { case: "dropped" }, "dropped", "The connection dropped while sending."],
    ["no answer in time", () => ({ hang: true }), { case: "timeout" }, "timeout", "Gmail took too long to answer."],
    ["HTTP 503", () => ({ status: 503 }), { case: "unreadable", http_status: 503 }, "answer", "Gmail's answer didn't say"],
    ["an internal error", () => ({ body: { error: { code: -32603, message: "SERVER-WORDS" } } }), { case: "server_error", http_status: 200, rpc_code: -32603 }, "answer", "Gmail's answer didn't say"],
    ["an answer with no email id", () => result({ structuredContent: { messageId: "SECRET-ID", "ana@example.test": 1, a1b2c3: 1 } }), { case: "no_message_id", http_status: 200, fields: ["resultType", "content", "structuredContent", "data.messageId", "data.?", "data.?"] }, "answer", "Gmail's answer didn't say"],
    ["a tool error, the draft still there", () => refusal(), { case: "draft_there", http_status: 200, fields: FIELDS }, "error", "the draft is still in your Drafts folder, so the email was probably not sent."],
    ["a server's tool error, the draft still there", () => refusal(503), { case: "draft_there", http_status: 200, service_code: 503, fields: [...FIELDS, "_meta"] }, "answer", "Gmail's answer didn't say"],
    ["a tool error, the draft gone", () => ((draft = undefined), refusal()), { case: "draft_gone", http_status: 200, fields: FIELDS }, "answer", "Gmail's answer didn't say"],
  ];
  it.each(UNKNOWN)("%s: unknown, asked of the owner in true words, the reason kept, never tried again by itself", async (n, how, reason, why, words) => {
    sends = [how];
    const card = await asked();
    if (n === "no answer in time") sender = new EmailSender({ keychain: kc.reader, http: { allowLoopbackHttp: true, timeoutMs: 500 }, warn: (line) => logged.push(line) });
    const ended = await answer(card, true);
    expect(ended).toMatchObject({ outcome: "unknown", text: expect.stringContaining(words) });
    expect(reasonOf(card.id)).toEqual(reason);
    expect(logged).toEqual([`studio: email card ${card.id}: unknown, ${JSON.stringify(reason)}`]);
    const next = waiting();
    expect(stage(next)).toMatchObject({ stage: "unknown", unknown_why: why, reason });
    expect(next.choices?.map((c) => c.label)).toEqual(["It was sent", "It wasn't. Ask me again"]);
    expect(await tool("email_send", { draft_id: "d1" }).catch(String)).not.toMatch(/^held/);
    await pass();
    expect(sentWith).toHaveLength(1);
    expect(JSON.stringify([logged, env.store.prepare("SELECT payload_json FROM events").all()])).not.toMatch(/SERVER-WORDS|SECRET-ID|a1b2c3|ana@example/);
  });

  const SAYS = "Request had insufficient scopes for owner@example.test, draft d1: \u202eBODY-1 zq8Kd03mfPq7LxT2vRb9";
  const toolSays = (code?: number): Raw => ({ body: { result: { resultType: "complete", isError: true, content: [{ type: "text", text: SAYS }], ...(code === undefined ? {} : { _meta: { "google.com/error": { code } } }) } } });
  const SAFE = "Request had insufficient scopes for [address], draft [hidden]: [email text] [hidden]";
  it.each<[string, () => Raw, "refused" | "unknown"]>([
    ["a tool error", () => toolSays(), "unknown"],
    ["a tool error with a reason", () => toolSays(403), "refused"],
    ["a refused call", () => ({ body: { error: { code: -32602, message: SAYS } } }), "refused"],
    ["access refused", () => ({ status: 403, body: { error: { code: 403, message: SAYS, status: "PERMISSION_DENIED" } } }), "refused"],
    ["a failing server", () => ({ status: 503, body: { error: { code: 503, message: SAYS } } }), "unknown"],
    ["a server's error", () => ({ body: { error: { code: -32603, message: SAYS } } }), "unknown"],
  ])("%s: Gmail's own words, made safe, are kept on the card for the owner and go nowhere else (D240)", async (_n, how, outcome) => {
    sends = [how];
    const card = await asked();
    expect(await answer(card, true)).toMatchObject({ outcome });
    const views = listApprovals(env.store, { all: true });
    const holding = outcome === "unknown" ? [waiting().id, card.id] : [card.id];
    expect(views.filter((v) => stage(v)["gmail_said"] !== undefined).map((v) => [v.id, stage(v)["gmail_said"]])).toEqual(holding.map((id) => [id, SAFE]));
    // Not in the log, an event, the queue to agents, a notice, a session's view of a card, or the phone's.
    const texts = (sql: string): unknown => env.store.prepare(sql).all();
    const elsewhere = [logged, texts("SELECT payload_json FROM events"), texts("SELECT payload_json FROM event_queue"), texts("SELECT * FROM notifications"), views.map(withoutEmail), await tool("email_send", { draft_id: "d1" }).catch(String), holding.map((id) => approvalCard(env.store, id))];
    expect(JSON.stringify(elsewhere)).not.toMatch(/insufficient|scopes|gmail_said/);
  });

  it("asking again after such an error drops Gmail's words from the new card", async () => {
    sends = [() => toolSays()];
    await answer(await asked(), true);
    await answer(waiting(), false);
    expect(stage(waiting())).toMatchObject({ stage: "send", note: "asked_again" });
    expect(stage(waiting())).not.toHaveProperty("gmail_said");
  });

  it("the owner settles an unknown one: it was sent, or a new card asks again", async () => {
    sends = [() => ({ drop: true })];
    await answer(await asked(), true);
    expect(await answer(waiting(), true)).toMatchObject({ outcome: "owner_says_sent" });
    expect(sentWith).toHaveLength(1);

    sends = [() => ({ drop: true })];
    await tool("email_send", { draft_id: "d1" });
    await answer(waiting(), true);
    expect(await answer(waiting(), false)).toMatchObject({ outcome: "asked_again" });
    expect(sentWith).toHaveLength(2);
    expect(await answer(waiting(), true)).toMatchObject({ outcome: "sent" });
  });

  it("a kernel stopped in the middle of a send never sends it again after the restart", async () => {
    const card = await asked();
    decideApproval(env.store, { id: card.id, decision: "once", by: "owner" } as never, env.now());
    env.store.prepare("INSERT INTO events (at, kind, payload_json) VALUES (?, 'email_send_started', ?)").run(env.now().toISOString(), JSON.stringify({ approval_id: card.id }));
    sender = new EmailSender({ keychain: kc.reader, http: { allowLoopbackHttp: true } });
    await pass();
    expect(outcomeOf(card.id)).toMatchObject({ outcome: "unknown", text: expect.stringContaining("Studio stopped before it saw") });
    expect(stage(waiting())["unknown_why"]).toBe("stopped");
    expect(sentWith).toEqual([]);
  });
});
