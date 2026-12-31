// @vitest-environment jsdom
// An email to send (D220) on the Approvals screen and in the thread: the whole email, its two answers and no Always, the
// Gmail pages it opens, and what became of it.
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { Approval, StudioBridge } from "../../api/contract";
import { isAllowedExternal } from "../../../electron/open-external";
import { createCommandRegistry } from "../../commands/registry";
import { fakeBridge, ok } from "../../store/fake-bridge";
import { ApprovalCard } from "../chat/cards";
import { ApprovalsScreen } from "./ApprovalsScreen";
import { GMAIL_ALWAYS_URL, emailApprovalOf, emailReport, emailTitle, gmailPageIn } from "./EmailCard";
import { EMAIL, QUESTION, decidedEmail, emailApproval, gmailAsks } from "./email-fixture";
import { HELD_ALWAYS_REFUSED } from "./subject";

const IN = "?authuser=owner%40example.test";
const SENT_URL = `https://mail.google.com/mail/${IN}#sent`;

afterEach(() => {
  cleanup();
  delete (window as { api?: StudioBridge }).api;
});

function mount(first: Approval, after?: Approval) {
  const fake = fakeBridge();
  const opened: string[] = [];
  const posts: unknown[] = [];
  let list = [first];
  fake.route("GET /approvals", (req) => ok({ approvals: list.filter((a) => a.status === "pending" || req.query?.all === "1") }));
  fake.route("GET /approvals/grants", () => ok({ grants: [] }));
  fake.route("GET /sessions", () => ok({ sessions: [] }));
  fake.route("GET /messages", () => ok({ messages: [] }));
  fake.route("GET /playbooks", () => ok({ playbooks: [] }));
  for (const path of ["approve", "deny"] as const)
    fake.route(`POST /approvals/:id/${path}`, (req) => {
      posts.push([path, req.body]);
      list = after === undefined ? [] : [after];
      return ok({ approval: { ...(after ?? first), email_send: undefined } });
    });
  (window as { api?: StudioBridge }).api = { ...fake.bridge, openExternal: (url: string) => Promise.resolve(opened.push(url) > 0) };
  render(<ApprovalsScreen registry={createCommandRegistry()} />);
  return { opened, posts };
}

describe("on the Approvals screen", () => {
  it("links to the account it goes from, by its number, while that is connected (D226)", async () => {
    mount(emailApproval(420, {}, { email_account: 12 }));
    expect((await screen.findByTestId("email-account")).getAttribute("href")).toBe("#/integrations/gmail/12");
    cleanup();
    mount(emailApproval(421));
    await screen.findByTestId("email-from");
    expect(screen.queryByTestId("email-account")).toBeNull();
  });

  it.each([
    ["permission_changed", "press Continue to Google"],
    ["permission_needed", "tick Send email"],
  ] as const)("a card that can't be sent yet (%s) says what to do first, and stops saying it once Google allowed it", async (needs, words) => {
    const payload = { note: "not_reached", why: "Google hadn't allowed Studio to send from this mailbox yet.", reason: { case: needs, step: "sign_in" } };
    mount(emailApproval(420, {}, { email_needs: needs }));
    expect((await screen.findByTestId("email-band")).textContent).toContain(words);
    expect(screen.getByTestId("email-from").textContent).toBe("Goes from owner@example.test Gmail");
    cleanup();
    mount(emailApproval(421, payload));
    const band = (await screen.findByTestId("email-band")).textContent;
    expect(band).toContain("It is allowed now.");
    expect(band).not.toMatch(/Continue to Google|tick Send email|Integrations/);
  });

  it("shows the address it goes from first, everyone it goes to and the whole text, offers no Always, and hides the raw payload under Details", async () => {
    const { posts, opened } = mount(emailApproval());
    const card = await screen.findByTestId("email-card");
    expect(screen.getByTestId("approval-action").textContent).toBe("Send this email?");
    expect(card.firstElementChild?.textContent).toBe("Goes from owner@example.test Gmail");
    expect(card.textContent).toContain("Wrong address? Choose “Don't send” and tell Wright which mailbox to use. Only you can answer this.");
    expect(document.body.textContent).toContain("From owner@example.test · ");
    expect([...card.querySelectorAll("dt")].map((dt) => `${dt.textContent}: ${dt.nextElementSibling?.textContent}`)).toEqual(["From: owner@example.test", "To: maya@example.org", "Cc: accounts@example.org", "Bcc: Nobody", "Subject: Re: Invoice 1182"]);
    expect(screen.getByTestId("email-text").textContent).toBe(EMAIL.body);
    expect((screen.getByTestId("approval-details") as HTMLDetailsElement).open).toBe(false);
    expect(screen.queryByText("Always for this playbook")).toBeNull();
    fireEvent.keyDown(window, { key: "A", shiftKey: true });
    await waitFor(() => expect(screen.getByTestId("approval-notice").textContent).toBe(HELD_ALWAYS_REFUSED));
    fireEvent.click(screen.getByText("Open the draft in Gmail"));
    expect(opened).toEqual([`https://mail.google.com/mail/${IN}#drafts/r-812`]);
    expect(posts).toEqual([]);
  });

  it("Send posts one yes, and the card then says what became of it", async () => {
    const { posts, opened } = mount(emailApproval(), decidedEmail("sent", "Gmail confirmed it. It is in your Sent folder."));
    fireEvent.click(await screen.findByRole("button", { name: /^Send/ }));
    await waitFor(() => expect(screen.getByTestId("email-band").textContent).toContain("Gmail confirmed it."));
    expect(screen.getByTestId("email-band").textContent).toContain("It is in the Sent folder of owner@example.test.");
    expect(screen.getByTestId("approval-action").textContent).toBe("Email sent from owner@example.test");
    fireEvent.click(screen.getByText("Open Sent in Gmail"));
    expect(opened).toEqual([SENT_URL]);
    // The row says what became of it first, then the address.
    await waitFor(() => expect(document.body.textContent).toMatch(/email sent · From owner@example\.test/));
    expect(posts).toEqual([["approve", { decision: "once" }]]);
  });

  it("Don't send posts one no, and the card then says which mailbox still has the draft", async () => {
    const { posts } = mount(emailApproval(), decidedEmail("denied", "You said no. The draft is still in your Drafts folder."));
    fireEvent.click(await screen.findByRole("button", { name: /^Don't send/ }));
    await waitFor(() => expect(screen.getByTestId("email-band").textContent).toContain("You said no."));
    expect(screen.getByTestId("email-band").textContent).toContain("The draft is still in owner@example.test.");
    expect(screen.getByTestId("approval-action").textContent).toBe("Not sent from owner@example.test");
    expect(posts.map((p) => (p as [string])[0])).toEqual(["deny"]);
  });

  it("an email that wasn't sent says so, and the info icon opens what was recorded and nothing else (D240)", async () => {
    const reason = { case: "sign_in", http_status: 403, service_code: 403, fields: ["code", "message"] };
    mount(emailApproval(), decidedEmail("refused", "Nothing was sent: Google refused access. Studio doesn't know why.", { email_send: { outcome: "refused", text: "Nothing was sent: Google refused access. Studio doesn't know why.", at: "2026-12-26T09:14:02.000Z", reason } }));
    fireEvent.click(await screen.findByRole("button", { name: /^Send/ }));
    await waitFor(() => expect(screen.getByTestId("approval-action").textContent).toBe("Not sent from owner@example.test"));
    expect(screen.getByTestId("email-band").textContent).not.toContain("403");
    fireEvent.click(screen.getByRole("button", { name: "Show the actual error" }));
    const details = screen.getByTestId("failure-details").textContent;
    for (const part of ["Send the email through Gmail", "Nothing was done", "sign_in (status 403)", "error 403", "code, message"]) expect(details).toContain(part);
    for (const secret of ["example.test", "example.org", "Invoice", "r-812"]) expect(details).not.toContain(secret);
  });

  it("a card nobody can tell about, and one that never got as far as sending, open their error too", async () => {
    mount(emailApproval(415, { stage: "unknown", unknown_why: "internal", reason: { case: "internal" } }));
    expect((await screen.findByTestId("email-band")).textContent).toContain("Something failed inside Studio while it was sending.");
    fireEvent.click(screen.getByTestId("failure-info"));
    expect(screen.getByTestId("failure-details").textContent).toContain("Studio can't tell if it was done");
    cleanup();
    mount(emailApproval(416, { note: "not_reached", why: "Studio's sign-in at Google had run out.", reason: { case: "sign_in_expired", step: "sign_in" } }));
    expect((await screen.findByTestId("email-band")).textContent).toContain("Nothing was sent. Studio's sign-in at Google had run out.");
    fireEvent.click(screen.getByTestId("failure-info"));
    expect(screen.getByTestId("failure-details").textContent).toContain("Read the Gmail sign-in");
  });

  it("Gmail's own words are a quote in the details, as inert text, and never on the card itself", async () => {
    const said = "Insufficient scopes <img src=x onerror=1> \u202eana@example.test";
    mount(emailApproval(419, { stage: "unknown", unknown_why: "error", gmail_said: said, reason: { case: "draft_there", http_status: 200 } }));
    const band = (await screen.findByTestId("email-band")).textContent;
    expect(band).toContain("Gmail reported an error, and the draft is still in your Drafts folder, so the email was probably not sent.");
    expect(band).not.toContain("scopes");
    fireEvent.click(screen.getByTestId("failure-info"));
    const details = screen.getByTestId("failure-details");
    expect(details.textContent).toContain("“Insufficient scopes <img src=x onerror=1>");
    expect(details.textContent).not.toMatch(/ana@|\u202e/);
    expect(details.querySelector("img")).toBeNull();
  });

  it("Gmail's words about a send aren't shown beside a later step that failed", () => {
    const more = emailReport({ case: "draft_refused", step: "draft" }, "no", "2026-12-26T09:14:02.000Z", "Insufficient scopes")?.more ?? [];
    expect(JSON.stringify(more)).not.toContain("scopes");
  });

  it("a card filed before a reason was kept has no icon, and a refusal after a doubtful send never reads as \"Not sent\"", async () => {
    mount(emailApproval(417, { stage: "unknown", unknown_why: "dropped" }));
    await screen.findByTestId("email-band");
    expect(screen.queryByTestId("failure-info")).toBeNull();
    const email = emailApprovalOf(emailApproval(418, { stage: "unknown" }));
    if (email === undefined) throw new Error("no email card");
    expect(emailTitle({ status: "approved", email_send: { outcome: "refused", text: "x", at: "2026-12-26T09:14:02.000Z" } }, email)).toBe("Not sent again");
  });

  describe("Gmail's lasting answer (D257)", () => {
    it("is a third button only when Gmail offered it, with what it does and where to undo it", async () => {
      const { opened } = mount(gmailAsks(414, true));
      const card = await screen.findByTestId("email-card");
      expect(card.textContent).toContain("With Always allow for this recipient, Gmail stops asking about this address for 90 days. Studio still asks you before every email. You can undo it in Google's Workspace Studio settings, signed in as owner@example.test.");
      expect(screen.getByTestId("email-always").compareDocumentPosition(screen.getByTestId("email-question")) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      expect(card.textContent).toContain("Studio has no “Always” of its own for sending email.");
      expect(screen.getByRole("button", { name: "Always allow for this recipient" })).toBeTruthy();
      fireEvent.click(screen.getByText("Google's Workspace Studio settings"));
      expect(opened).toEqual([GMAIL_ALWAYS_URL]);
      expect(isAllowedExternal(GMAIL_ALWAYS_URL, 1)).toBe(true);
      cleanup();
      mount(gmailAsks());
      await screen.findByTestId("email-card");
      expect(screen.queryByTestId("email-always")).toBeNull();
      expect(screen.queryByTestId("email-gmail-always")).toBeNull();
    });

    it("says \"these addresses\" for several, and is not offered while a sign-in is missing", async () => {
      mount(emailApproval(1, { stage: "service", question: QUESTION }, { gmail_always: { label: "Always allow for these recipients" } }));
      expect((await screen.findByTestId("email-always")).textContent).toContain("asking about these addresses for 90 days");
      cleanup();
      mount(gmailAsks(1, true, { email_needs: "permission_changed" }));
      await screen.findByTestId("email-card");
      expect(screen.queryByTestId("email-always")).toBeNull();
      expect(screen.queryByTestId("email-gmail-always")).toBeNull();
    });

    it("one person named twice is one address", async () => {
      mount(gmailAsks(1, true, { payload: { source: "email-send", stage: "service", mailbox: "", email: { ...EMAIL, to: ["Maya <maya@example.org>"], cc: ["MAYA@example.org"] }, question: QUESTION } }));
      expect((await screen.findByTestId("email-always")).textContent).toContain("about this address for");
    });

    it("shows its own button as the busy one", async () => {
      mount(gmailAsks(414, true));
      const button = await screen.findByTestId("email-gmail-always");
      fireEvent.click(button);
      expect(button.getAttribute("aria-busy")).toBe("true");
      expect(screen.getByRole("button", { name: /^Allow once/ }).getAttribute("aria-busy")).not.toBe("true");
      await waitFor(() => expect(screen.queryByTestId("email-gmail-always")?.getAttribute("aria-busy")).not.toBe("true"));
    });

    it.each([
      ["Always allow for this recipient", { decision: "once", gmail_always: true }],
      ["Allow once", { decision: "once" }],
    ])("%s sends its own answer", async (name, body) => {
      const { posts } = mount(gmailAsks(414, true));
      fireEvent.click(await screen.findByRole("button", { name: new RegExp(`^${name}`) }));
      await waitFor(() => expect(posts).toEqual([["approve", body]]));
    });

    it("no key gives it: A allows once, and ⇧A is refused", async () => {
      const { posts } = mount(gmailAsks(414, true));
      await screen.findByTestId("email-gmail-always");
      fireEvent.keyDown(window, { key: "A", shiftKey: true });
      expect(await screen.findByText(HELD_ALWAYS_REFUSED)).toBeTruthy();
      expect(posts).toEqual([]);
      fireEvent.keyDown(window, { key: "a" });
      await waitFor(() => expect(posts).toEqual([["approve", { decision: "once" }]]));
    });
  });

  it("text that tries to be markup, reorder itself or hide is shown as inert text", async () => {
    mount(emailApproval(1, { email: { ...EMAIL, to: ["a@b.test\u202e"], subject: "<b>x</b>", body: "<img src=x onerror=1>\u200e", html: "<a href='https://evil.test'>x</a>" } }));
    const card = await screen.findByTestId("email-card");
    expect(card.querySelector("img, a, dd b")).toBeNull();
    expect(card.textContent).toContain("a@b.test\\u202e");
    expect(card.textContent).toContain("<img src=x onerror=1>\\u200e");
    expect(card.textContent).toContain("This email also has formatting");
  });

  it.each([
    [{ note: "changed" }, "Send this email?", "The draft was changed in Gmail", ["Send", "Don't send"]],
    [{ stage: "service", question: QUESTION }, "Gmail asks you too", "to use send_message for this recipient?", ["Allow once", "Don't allow"]],
    [{ stage: "unknown", unknown_why: "dropped" }, "Studio can't tell if this was sent", "The connection dropped while sending.", ["It was sent"]],
    [{ stage: "unknown", unknown_why: "answer" }, "Studio can't tell if this was sent", "Gmail's answer didn't say whether it was sent.", ["It was sent"]],
    [{ stage: "unknown" }, "Studio can't tell if this was sent", "Studio didn't get a clear answer from Gmail. Look in the Sent folder of owner@example.test. Studio won't send it again unless you say so.", ["It was sent", "It wasn't. Ask me again"]],
  ])("%j", async (payload, title, words, labels) => {
    const { opened } = mount(emailApproval(1, payload));
    expect((await screen.findByTestId("email-card")).textContent).toContain(words);
    expect(screen.getByTestId("approval-action").textContent).toBe(title);
    for (const label of labels) expect(screen.getByRole("button", { name: new RegExp(`^${label.replace(".", "\\.")}`) })).toBeTruthy();
    if ("stage" in payload && payload.stage === "unknown") {
      fireEvent.click(screen.getByText("Open Sent in Gmail"));
      expect(opened).toEqual([SENT_URL]);
    }
  });

  it("found in Sent after \"It wasn't\": says that nothing went out now (D320)", async () => {
    const words = "It was sent: Studio found it in your Sent folder. Nothing was sent again.";
    const doubt = emailApproval(412, { stage: "unknown", unknown_why: "dropped", account: { kind: "yahoo", slot: "00000001" } });
    mount(doubt, decidedEmail("sent", words, { payload: doubt.payload, status: "denied", decision: "deny" }));
    fireEvent.click(await screen.findByRole("button", { name: /^It wasn't/ }));
    await waitFor(() => expect(screen.getByTestId("email-card").textContent).toContain(words));
    expect(screen.getByTestId("email-card").textContent).not.toContain("Yahoo Mail accepted it");
  });

  it("says that an empty Sent folder at Yahoo proves nothing (D320)", async () => {
    mount(emailApproval(1, { stage: "unknown", unknown_why: "dropped", account: { kind: "yahoo", slot: "00000001" } }));
    expect((await screen.findByTestId("email-card")).textContent).toContain("If it isn't there, it may have been sent all the same. Ask the person before you send it again.");
  });
});

describe("in the thread", () => {
  it("shows the whole email there too, and Don't send posts the no", async () => {
    const fake = fakeBridge();
    const posts: unknown[] = [];
    fake.route("POST /approvals/:id/deny", (req) => {
      posts.push(req.params);
      return ok({ approval: emailApproval() });
    });
    render(<ApprovalCard api={fake.bridge} approval={emailApproval()} agent="wright" playbooks={[]} />);
    expect(screen.getByTestId("email-text").textContent).toBe(EMAIL.body);
    fireEvent.click(screen.getByText("Don't send"));
    await waitFor(() => expect(posts).toEqual([{ id: 412 }]));
  });

  it("Gmail's lasting answer is a button there too, only when Gmail offered it (D257)", async () => {
    const fake = fakeBridge();
    const posts: unknown[] = [];
    fake.route("POST /approvals/:id/approve", (req) => {
      posts.push(req.body);
      return ok({ approval: gmailAsks(414, true) });
    });
    render(<ApprovalCard api={fake.bridge} approval={gmailAsks()} agent="wright" playbooks={[]} />);
    expect(screen.queryByText("Always allow for this recipient")).toBeNull();
    cleanup();
    render(<ApprovalCard api={fake.bridge} approval={gmailAsks(414, true)} agent="wright" playbooks={[]} />);
    fireEvent.click(screen.getByRole("button", { name: "Always allow for this recipient" }));
    await waitFor(() => expect(posts).toEqual([{ decision: "once", gmail_always: true }]));
  });

  it.each([
    ["Send", "POST /approvals/:id/approve", "approved", "Already approved."],
    ["Don't send", "POST /approvals/:id/deny", "denied", "Already denied."],
  ])("a second %s says what became of the card, in place of its buttons", async (button, route, status, words) => {
    const fake = fakeBridge();
    fake.route(route, () => ({ ok: false, status: 409, body: { error: "approval_not_pending", status } }));
    render(<ApprovalCard api={fake.bridge} approval={emailApproval()} agent="wright" playbooks={[]} />);
    fireEvent.click(screen.getByText(button));
    expect((await screen.findByTestId("card-settled")).textContent).toBe(words);
    expect(screen.queryByText("Don't send")).toBeNull();
    expect(screen.queryByText(/nothing was changed/)).toBeNull();
  });

  it("another agent's email is not in this thread", () => {
    render(<ApprovalCard api={fakeBridge().bridge} approval={emailApproval()} agent="mason" playbooks={[]} />);
    expect(screen.queryByTestId("email-card")).toBeNull();
  });
});

describe("the pages it may open", () => {
  it("names the account in Gmail's own pages, keeps the rest, and leaves what doesn't fit as it came", () => {
    expect(gmailPageIn("second@example.test", "https://mail.google.com/mail/u/1/?tab=rm&authuser=0#drafts/r-1")).toBe("https://mail.google.com/mail/?tab=rm&authuser=second%40example.test#drafts/r-1");
    for (const url of ["https://mail.google.com/x", "https://evil.test/mail/#sent"]) expect(gmailPageIn("second@example.test", url)).toBe(url);
    for (const address of ["", "a b@example.test", "x"]) expect(gmailPageIn(address)).toBe("https://mail.google.com/mail/#sent");
  });
  it.each([EMAIL.url, SENT_URL, gmailPageIn("o.w+n_er-1@mail.example.test", "https://mail.google.com/mail/u/1/?tab=rm#drafts?compose=abc"), "https://mail.google.com/mail/u/0/#sent/FMfcgz", "https://mail.google.com/mail/?tab=rm#drafts?compose=abc"])("allows %s", (url) => {
    expect(isAllowedExternal(url, 1)).toBe(true);
  });
  it.each(["https://mail.google.com/", "http://mail.google.com/mail/#sent", "https://mail.google.com.evil.test/mail/#sent", "https://a@mail.google.com/mail/#sent", "https://mail.google.com/mail/../x#sent", "https://evil.test/#https://mail.google.com/mail/#sent", "https://mail.google.com/mail/#sent\nx"])("refuses %s", (url) => {
    expect(isAllowedExternal(url, 1)).toBe(false);
  });
});
