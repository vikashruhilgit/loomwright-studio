// The parts of Yahoo Mail that need no server (D320): an email put together, a search in Gmail's words, an email that is only
// HTML. The certificate check and the sending conversation are in integrations-yahoo-send.test.ts.
import { describe, expect, it } from "vitest";
import { composeEmail, messageIds } from "../src/integrations/email/yahoo/compose.js";
import type { OutgoingEmail } from "../src/integrations/email/yahoo/compose.js";
import { textOfHtml } from "../src/integrations/email/yahoo/html-text.js";
import { yahooQuery } from "../src/integrations/email/yahoo/search-words.js";
import { YAHOO_SERVERS } from "../src/integrations/email/yahoo/servers.js";

const NOW = new Date("2026-12-28T10:00:00.000Z");
const EMAIL: OutgoingEmail = { from: "sam@example.test", to: ["ana@example.test"], cc: [], bcc: ["bo@example.test"], subject: "Hi", body: "One\nTwo", messageId: "<a@example.test>" };
const text = (over: Partial<OutgoingEmail> = {}, bcc = false): string => composeEmail({ ...EMAIL, ...over }, { bcc, date: NOW }).toString("utf8");

describe("an email Studio writes", () => {
  it("is plain text, and names a hidden recipient only in the draft", () => {
    expect(text()).toBe(
      ["From: sam@example.test", "To: ana@example.test", "Subject: Hi", "Date: Mon, 28 Dec 2026 10:00:00 +0000", "Message-ID: <a@example.test>", "MIME-Version: 1.0", "Content-Type: text/plain; charset=utf-8", "Content-Transfer-Encoding: 7bit", "", "One\r\nTwo", ""].join("\r\n"),
    );
    expect(text()).not.toContain("bo@example.test");
    expect(text({}, true)).toContain("\r\nBcc: bo@example.test\r\n");
  });

  it("can't be given another header through a subject, an address or a message id", () => {
    const head = text({ subject: "Hi\r\nBcc: eve@example.test\r\n\r\nBODY", inReplyTo: "<x@y>\r\nBcc: eve@example.test", references: ["<x@y>", "\r\nBcc: eve@example.test"] }).split("\r\n\r\n")[0] as string;
    expect(head.split("\r\n").filter((l) => /^bcc:/i.test(l))).toEqual([]);
    expect(head).toContain("In-Reply-To: <x@y>\r\nReferences: <x@y>\r\n");
    for (const to of ["ana@example.test\r\nBcc: eve@example.test", "Ana <ana@example.test>", "ana@example.test>", "a b@example.test"]) expect(() => text({ to: [to] }), to).toThrow(RangeError);
  });

  it("keeps every letter of a long or foreign subject and text, in short lines", () => {
    const subject = "Grüße aus Köln, 東京 and a long way round 🎄 ".repeat(5).trim();
    const body = `Zeile ü\n${"x".repeat(2_000)}\n.\nEnd`;
    const whole = text({ subject, body });
    expect(whole.split("\r\n").every((l) => l.length <= 78)).toBe(true);
    const [head, coded] = whole.split("\r\n\r\n") as [string, string];
    const words = [...head.matchAll(/=\?UTF-8\?B\?([^?]+)\?=/g)].map((m) => Buffer.from(m[1] as string, "base64").toString("utf8"));
    expect(words.join("")).toBe(subject);
    expect(Buffer.from(coded, "base64").toString("utf8")).toBe(`${body.replaceAll("\n", "\r\n")}\r\n`);
  });

  it("takes only ids out of a header, the first and the newest", () => {
    const many = Array.from({ length: 40 }, (_, i) => `<${i}@x>`);
    expect(messageIds(many.join(" "))).toEqual(["<0@x>", ...many.slice(-20)]);
    expect(messageIds("no ids <a b> <>")).toEqual([]);
  });
});

describe("a search in Gmail's words", () => {
  const q = (t: string) => yahooQuery(t, NOW);
  it("says the same to Yahoo", () => {
    expect(q("from:ana@example.test newer_than:7d subject:invoice")).toEqual({ from: "ana@example.test", since: new Date("2026-12-21T00:00:00Z"), subject: "invoice" });
    expect(q('"end of year" is:unread before:2026/12/01')).toEqual({ text: "end of year", seen: false, before: new Date("2026-12-01T00:00:00Z") });
    expect(q("lunch 12:30 noon")).toEqual({ text: "lunch", Text: "12:30", tExt: "noon" });
    expect(q("\"end\nof\r\n year\"")).toEqual({ text: "end of year" });
    expect(q("report -from:bo@example.test")).toEqual({ text: "report", not: { from: "bo@example.test" } });
  });
  it("refuses what it can't say, and never leaves a word out", () => {
    for (const t of ["has:attachment invoice", "in:trash x", "label:work", "a OR b", "{a b}", "(a b)", "after:yesterday", "before:2026/02/31", "is:important", "newer_than:week", "", "  "]) expect(q(t), t).toBeUndefined();
    expect(q(Array.from({ length: 40 }, (_, i) => `w${i}`).join(" "))).toBeUndefined();
  });
});

describe("an email that is only HTML", () => {
  it("is read as text, without scripts, styles and what is hidden in comments", () => {
    expect(textOfHtml("<html><head><title>T</title><style>p{}</style></head><body><p>Hello&nbsp;Sam,</p><p>5 &lt; 6 &amp; so on&#33;</p><!-- hidden --><script>steal()</script><ul><li>one<li>two</ul>a<br>b</body></html>")).toBe("Hello Sam,\n\n5 < 6 & so on!\n\none\ntwo\na\nb");
    expect(textOfHtml("1 < 2, a <b>bold</b> word")).toBe("1 < 2, a bold word");
    // `İ` is longer in lower case.
    expect(textOfHtml(`${"İ".repeat(40)}<STYLE>p{}</STYLE><P>Merhaba</P>`)).toBe(`${"İ".repeat(40)}\nMerhaba`);
  });
  it("takes no longer for a hostile one", () => {
    const from = performance.now();
    for (const t of ["<".repeat(400_000), "<!--".repeat(100_000), "<script>".repeat(50_000), "<p ".repeat(130_000), "&#".repeat(200_000)]) textOfHtml(t);
    expect(performance.now() - from).toBeLessThan(3_000);
  });
});

it("Yahoo's servers are the ones on its help page, and can't be changed", () => {
  expect(YAHOO_SERVERS).toEqual({ imap: { host: "imap.mail.yahoo.com", port: 993 }, smtp: { host: "smtp.mail.yahoo.com", port: 465 } });
  expect(Object.isFrozen(YAHOO_SERVERS) && Object.isFrozen(YAHOO_SERVERS.imap) && Object.isFrozen(YAHOO_SERVERS.smtp)).toBe(true);
});
