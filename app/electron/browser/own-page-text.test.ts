// What Studio makes of a page's own answer (D299). The script itself needs a real page: `e2e/own-tabs.spec.ts`.
import { describe, expect, it } from "vitest";
import { PAGE_TEXT_MAX, cleanPageText, mayNotRead } from "./own-page-text";

const AT = "https://harbourbooks.example/hours?token=1";
const answer = (more: object = {}): object => ({ address: AT, text: "Harbour Books\nOpen 9 to 6", cut: false, password: false, ...more });

describe("a page's text", () => {
  it("is the site's name, the text and its size, and nothing of the address", () => {
    expect(cleanPageText(answer(), AT)).toEqual({ ok: true, site: "harbourbooks.example", text: "Harbour Books\nOpen 9 to 6", words: 6, cut: false });
  });

  it("loses what can't be seen, so what is shown is what goes", () => {
    const read = cleanPageText(answer({ text: "  a\u200bb \u202ec\u0000\r\n\n \n d\u{e0041}\tq  " }), AT);
    expect(read).toMatchObject({ ok: true, text: "ab c\nd q" });
  });

  it("is held to the most that goes, whatever the page's process answers", () => {
    const read = cleanPageText(answer({ text: `${"a".repeat(PAGE_TEXT_MAX - 1)}😀more`, cut: true }), AT);
    expect(read).toMatchObject({ ok: true, cut: true });
    expect(read.ok && read.text.length).toBe(PAGE_TEXT_MAX - 1);
  });

  it.each([
    ["password", { password: true }],
    ["password", { password: "no" }],
    ["password", { password: undefined }],
    ["empty", { text: " \u200b\n" }],
    ["unread", { text: 7 }],
    ["unread", { address: "https://other.example/" }],
    ["unread", { address: undefined }],
  ] as const)("answers %s for %j", (why, more) => {
    expect(cleanPageText(answer(more), AT)).toEqual({ ok: false, why });
  });

  it.each([undefined, null, "text", 7])("answers unread for %j", (raw) => {
    expect(cleanPageText(raw, AT)).toEqual({ ok: false, why: "unread" });
  });

  it("isn't read at all on a site that forbids it, nor off the web", () => {
    expect(mayNotRead("https://www.linkedin.com/in/me")).toEqual({ ok: false, why: "forbidden" });
    for (const address of ["about:blank", "file:///etc/hosts", ""]) expect(mayNotRead(address)).toEqual({ ok: false, why: "unread" });
    expect(mayNotRead(AT)).toBeUndefined();
  });
});
