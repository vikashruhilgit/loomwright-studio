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

  // The same list is in the kernel's `browser-task-tool.test.ts`: it refuses whatever this would still change.
  it.each([
    ["what no reader sees", "a\u00ad\u034f\u061c\u115f\u3164\uffa0\u180e\u2800\u200b\u200c\u200d\u206a\ufe00\u{e0100}\u{e01ef}\ufff9\u{1d173}\ue000b", "ab"],
    ["joiners that hide between Latin letters", "a\u200cb\u200dc", "abc"],
    ["but not those a script or an emoji needs", "\u0645\u06cc\u200c\u062e \u0915\u094d\u200d\u0937 \u{1f469}\u{1f3fd}\u200d\u{1f4bb} \u2764\ufe0f 1\ufe0f\u20e3", "\u0645\u06cc\u200c\u062e \u0915\u094d\u200d\u0937 \u{1f469}\u{1f3fd}\u200d\u{1f4bb} \u2764\ufe0f 1\ufe0f\u20e3"],
    ["a joiner beside one that goes", "\u{1f469}\u200d\u200d\u{1f4bb} a\ufe0f\u200d\u{1f4bb}", "\u{1f469}\u{1f4bb} a\u{1f4bb}"],
    ["marks piled up on one letter", `e${"\u0301".repeat(500)}x`, `e${"\u0301".repeat(8)}x`],
  ])("loses %s", (_, text, left) => {
    const read = cleanPageText(answer({ text }), AT);
    expect(read).toMatchObject({ ok: true, text: left });
    expect(cleanPageText(answer({ text: left }), AT)).toMatchObject({ text: left });
  });

  it("counts signs and endless words by their length", () => {
    for (const text of ["😀".repeat(600), "a".repeat(1_200)]) expect(cleanPageText(answer({ text }), AT)).toMatchObject({ words: 100 });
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
    ["unread", { address: "https://harbourbooks.example/other" }],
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
