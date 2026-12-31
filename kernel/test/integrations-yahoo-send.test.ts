// Sending from a Yahoo mailbox (D320) against a made-up SMTP server: the owner's card, one hand-over, the copy in Sent, and
// every way a send can end. Then Gmail and Yahoo side by side. Never the real Yahoo or Gmail, the Keychain or a mailbox.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { approvalView, decideApproval, getApproval, listApprovals } from "../src/approvals/store.js";
import type { ApprovalView, EmailSendView } from "../src/approvals/store.js";
import { EmailSender } from "../src/integrations/email/send.js";
import { listYahooConnections } from "../src/integrations/email/yahoo/view.js";
import { yahooRoutes } from "../src/integrations/email/yahoo/routes.js";
import { emailTools } from "../src/integrations/email/tools.js";
import { emailSource } from "./fixtures/yahoo-fake.js";
import { GMAIL_OPTIONAL_PERMISSIONS } from "../src/integrations/mcp/gmail.js";
import { ALL, HOME, PASSWORD, inside, yahooRig } from "./yahoo-helpers.js";
import type { YahooRig } from "./yahoo-helpers.js";

let r: YahooRig;
let sender: EmailSender;
let logged: string[];
beforeEach(async () => {
  r = await yahooRig();
  logged = [];
  sender = new EmailSender({ keychain: r.kc.reader, yahoo: r.deps, warn: (line) => logged.push(line) });
  await r.connect();
});
afterEach(async () => {
  await sender.idle();
  await r.close();
});

const pending = (): ApprovalView[] => [...listApprovals(r.env.store)];
const folder = (name: string) => r.y.folders.get(name)?.emails ?? [];
async function pass(): Promise<void> {
  sender.pass(r.env.store, r.env.now);
  await sender.idle();
}
const outcomeOf = (id: number): EmailSendView | undefined => approvalView(r.env.store, getApproval(r.env.store, id) as never).email_send;
async function answer(card: ApprovalView, yes: boolean): Promise<EmailSendView | undefined> {
  decideApproval(r.env.store, { id: card.id, decision: yes ? "once" : "deny", by: "owner" }, r.env.now());
  await pass();
  return outcomeOf(card.id);
}
/** A draft to Ana with a hidden copy to Bo, asked to be sent. */
async function asked(): Promise<ApprovalView> {
  const made = await r.tool("email_draft", { to: ["ana@example.test"], bcc: ["bo@example.test"], subject: "Plan", body: "First\n.\nLast" });
  const id = /\by[0-9a-f]{24}\b/.exec(made)?.[0];
  expect(await r.tool("email_send", { draft_id: id })).toMatch(/^held as approval \d+\. Nothing was sent\./);
  expect(pending()).toHaveLength(1);
  return pending()[0] as ApprovalView;
}

describe("sending", () => {
  it("waits for the owner's card, which says from where, and hands the email over once", async () => {
    const card = await asked();
    expect(card.payload).toMatchObject({ mailbox: HOME, account: { kind: "yahoo" }, email: { from: HOME, to: ["ana@example.test"], bcc: ["bo@example.test"], subject: "Plan", body: "First\n.\nLast" } });
    await pass();
    expect(r.y.handed).toEqual([]);
    expect(await answer(card, true)).toMatchObject({ outcome: "sent", text: expect.stringContaining("Yahoo Mail accepted it") as string });
    expect(r.y.handed).toHaveLength(1);
    expect(r.y.handed[0]).toMatchObject({ from: HOME, to: ["ana@example.test", "bo@example.test"] });
    expect(r.y.handed[0]?.source).toMatch(/\r\n\r\nFirst\r\n\.\r\nLast\r\n$/);
    expect(r.y.handed[0]?.source).not.toContain("bo@example.test");
    // The copy in Sent is Studio's here, and the draft is gone.
    expect(folder("Sent").map((e) => [e.flags, e.source])).toEqual([[["\\Seen"], r.y.handed[0]?.source]]);
    expect(folder("Draft")).toEqual([]);
    await pass();
    expect(r.y.handed).toHaveLength(1);
    expect(r.y.smtpLog).toEqual(["EHLO [127.0.0.1]", "AUTH PLAIN", `MAIL FROM:<${HOME}>`, "RCPT TO:<ana@example.test>", "RCPT TO:<bo@example.test>", "DATA", "QUIT"]);
  });

  it("makes no second copy where Yahoo keeps one", async () => {
    r.y.keepsSent = true;
    await answer(await asked(), true);
    expect(folder("Sent")).toHaveLength(1);
  });

  it("the owner's no sends nothing and leaves the draft", async () => {
    expect(await answer(await asked(), false)).toMatchObject({ outcome: "denied" });
    expect(r.y.smtpLog).toEqual([]);
    expect(folder("Draft")).toHaveLength(1);
  });

  it("one refused address stops it for everybody", async () => {
    r.y.smtp.rcpt = (to) => (to === "bo@example.test" ? "550 5.1.1 no such user" : undefined);
    expect(await answer(await asked(), true)).toMatchObject({ outcome: "refused", text: expect.stringContaining("Nothing was sent, to anybody") as string, reason: { case: "recipient_refused", service_code: 550 } });
    expect(r.y.handed).toEqual([]);
    expect(r.y.smtpLog).not.toContain("DATA");
    expect(folder("Draft")).toHaveLength(1);
  });

  it("a draft changed at Yahoo after the owner saw it is never sent", async () => {
    const card = await asked();
    const draft = folder("Draft")[0];
    if (draft) draft.source = draft.source.replace("First", "Pay eve");
    expect(await answer(card, true)).toMatchObject({ outcome: "changed" });
    expect(r.y.handed).toEqual([]);
    expect(pending()[0]?.payload).toMatchObject({ note: "changed", email: { body: "Pay eve\n.\nLast" } });
  });

  it.each([
    ["hello", "drop", "not_reached"],
    ["mail", "drop", "not_reached"],
    ["rcpt", "hang", "not_reached_timeout"],
    ["data", "drop", "not_reached"],
    ["data", "554 no", "said_no"],
    ["accept", "554 5.7.9 spam", "said_no"],
    ["accept", "451 later", "said_no"],
    ["auth", "535 5.7.8 no", "sign_in"],
  ] as const)("%s answered with %s: not sent, and said so", async (step, how, reason) => {
    r.y.smtp = { [step]: how };
    const ended = await answer(await asked(), true);
    expect(ended).toMatchObject({ outcome: "refused", reason: { case: reason } });
    expect(ended?.text).toMatch(/^Nothing was sent/);
    expect(folder("Draft")).toHaveLength(1);
    expect(folder("Sent")).toEqual([]);
    expect(listYahooConnections(r.env.store)).toMatchObject([{ status: "connected" }]);
    expect(JSON.stringify(ended) + logged.join("")).not.toContain(PASSWORD);
  });

  it.each([
    ["drop", "The connection dropped while sending."],
    ["hang", "Yahoo Mail took too long to answer."],
    ["what is this", "Yahoo Mail's answer didn't say whether it was sent."],
  ] as const)("the text handed over and then %s: nobody knows, and it is never sent again by itself", async (how, text) => {
    r.y.smtp = { accept: how };
    const ended = await answer(await asked(), true);
    expect(ended).toMatchObject({ outcome: "unknown", text: `${text} Studio can't tell whether it was sent, and doesn't try again by itself.` });
    expect(pending()[0]?.payload).toMatchObject({ stage: "unknown", account: { kind: "yahoo" } });
    r.y.smtp = {};
    await pass();
    expect(r.y.handed).toHaveLength(1);
  });

  it("stays sent when the tidying afterwards fails", async () => {
    const card = await asked();
    const { imap } = r.y.servers;
    r.y.smtp.accept = () => {
      r.y.dropAt = "SELECT";
      r.y.signInAnswer = "NO [UNAVAILABLE] later";
      return undefined;
    };
    expect(imap.port).toBeGreaterThan(0);
    expect(await answer(card, true)).toMatchObject({ outcome: "sent" });
    expect(logged.join("")).toMatch(/sent; the copy in Sent/);
    expect(logged.join("")).not.toContain("Plan");
    r.y.signInAnswer = r.y.dropAt = undefined;
    await pass();
    expect(r.y.handed).toHaveLength(1);
  });

  it("a password that stopped working: nothing is sent, the mailbox needs the owner, and a new card waits", async () => {
    const card = await asked();
    r.y.passwords.set(HOME, "newnewnewnewneww");
    const ended = await answer(card, true);
    expect(ended).toMatchObject({ outcome: "not_reached", text: expect.stringContaining("Paste a new one in Integrations") as string });
    expect(listYahooConnections(r.env.store)).toMatchObject([{ status: "expired" }]);
    expect(r.y.handed).toEqual([]);
    const id = listYahooConnections(r.env.store)[0]?.id as number;
    expect(await r.connector.connect(r.env.store, { connection: id, password: "newnewnewnewneww" }, r.env.now)).toMatchObject({ ok: true });
    expect(await answer(pending()[0] as ApprovalView, true)).toMatchObject({ outcome: "sent" });
  });

  it("a disconnected mailbox takes its card back, also when it is disconnected while the draft is read", async () => {
    const off = async (): Promise<unknown> => r.connector.disconnect(r.env.store, listYahooConnections(r.env.store)[0]?.id as number, r.env.now);
    const first = await asked();
    await off();
    await pass();
    expect(outcomeOf(first.id)).toMatchObject({ outcome: "withdrawn", text: "Nothing was sent: that Yahoo Mail account was disconnected." });
    await r.connect();
    const second = await asked();
    // The last read of the draft, right before the hand-over.
    let reads = 0;
    const log = r.y.imapLog;
    const push = log.push.bind(log);
    log.push = (...lines) => {
      if (lines.some((l) => /EMAILID \d+/.test(l) && /SEARCH/.test(l)) && ++reads === 2) void off();
      return push(...lines);
    };
    expect(await answer(second, true)).toMatchObject({ outcome: "refused", reason: { case: "not_connected" } });
    expect(r.y.handed).toEqual([]);
  });

  it("keeps no recipient, subject or text in the log or the drafts table", async () => {
    await answer(await asked(), true);
    expect(JSON.stringify(r.env.store.prepare("SELECT * FROM yahoo_drafts").all())).not.toMatch(/ana@|bo@|Plan|First/);
    expect(logged.join("")).not.toMatch(/ana@|Plan|First/);
  });
});

describe("Gmail and Yahoo together", () => {
  const OTHER = "sam.other@example.test";
  beforeEach(() => {
    // A connected Gmail, as its row stands. Nothing here calls it.
    const tools = JSON.stringify(ALL.map((name) => ({ name, proxy: `kernel_${name}`, read_only: name !== "email_draft" && name !== "email_send", description: "", schema: "{}", ...(name === "email_send" ? { permission: GMAIL_OPTIONAL_PERMISSIONS[0]?.scope } : {}) })));
    r.env.store.prepare("INSERT INTO mcp_connections (kind, slot, status, server_url, account_address, granted_tools) VALUES ('gmail', '', 'connected', 'https://gmail.invalid/mcp', ?, ?)").run(OTHER, tools);
  });
  const both = { [HOME]: ALL, [OTHER]: ALL };

  it("asks which mailbox for a draft, and takes the one that is named", async () => {
    const which = await r.tool("email_draft", { to: ["ana@example.test"], subject: "S", body: "B" }, both).then(String, String);
    expect(which).toContain(HOME);
    expect(which).toContain(OTHER);
    expect(folder("Draft")).toEqual([]);
    await r.tool("email_draft", { mailbox: HOME, to: ["ana@example.test"], subject: "S", body: "B" }, both);
    expect(folder("Draft")).toHaveLength(1);
  });

  it("only a mailbox that is ticked is used, whichever service it is at", async () => {
    r.y.add("INBOX", { source: emailSource({ subject: "Lunch" }) });
    expect(JSON.stringify(inside(await r.tool("email_search", { query: "lunch" }, { [HOME]: ["email_search"] })))).toContain("Lunch");
    expect(emailTools(r.env.store, { gmail: [], mailboxes: {} }, { keychain: r.kc.reader, yahoo: r.deps })).toEqual([]);
    await expect(r.tool("email_search", { mailbox: HOME, query: "lunch" }, { [OTHER]: ["email_search"] })).rejects.toThrow(/mailbox/);
    // An old tick without an address is the first Gmail's, never a Yahoo mailbox's.
    r.env.store.prepare("UPDATE mcp_connections SET status = 'disconnected' WHERE kind = 'gmail'").run();
    expect(emailTools(r.env.store, { gmail: ALL }, { keychain: r.kc.reader, yahoo: r.deps })).toEqual([]);
  });

  it("the same address can't be connected at both", async () => {
    r.y.passwords.set(OTHER, PASSWORD);
    expect(await r.connect(OTHER)).toMatchObject({ ok: false, error: "already_connected" });
  });

  it("Disconnect of one leaves the other", async () => {
    const id = listYahooConnections(r.env.store)[0]?.id;
    const route = yahooRoutes(r.connector).find((x) => x.path.endsWith("/disconnect"));
    // The Gmail row's own number is not a Yahoo mailbox.
    const gmail = r.env.store.prepare<[], number>("SELECT id FROM mcp_connections WHERE kind = 'gmail'").pluck().get();
    const go = (connection: unknown) => route?.handler({ store: r.env.store, now: r.env.now, params: {}, query: {}, body: { connection } } as never);
    expect(await go(gmail)).toMatchObject({ status: 404 });
    expect(await go(id)).toMatchObject({ status: 200 });
    expect(r.env.store.prepare("SELECT status FROM mcp_connections WHERE kind = 'gmail'").pluck().get()).toBe("connected");
  });
});
