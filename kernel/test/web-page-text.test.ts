// D324: what a page says, and what of it counts. Pure.
import { describe, expect, it } from "vitest";
import { changedPart, comparable, comparedText, linesOf, narrowed } from "../src/web/page-text.js";

describe("a page's lines", () => {
  it("are what a visitor reads, a block each, with even spaces", () => {
    const page = `<!doctype html><html><head><title>Shop</title><style>p{}</style></head><body><h1>Tickets&nbsp;&amp;
      more</h1><p>Row <b>A</b>: &euro;12</p><!-- hidden --><script>if (a < b) document.write("<p>no</p>")</script>
      <table><tr><td>Mon</td><td>9:00</td></tr></table><noscript>Turn it on</noscript><svg><text>logo</text></svg>5 < 6</body></html>`;
    expect(linesOf(page, "html")).toEqual(["Tickets & more", "Row A: €12", "Mon 9:00", "5 < 6"]);
  });
  it("a > inside a quoted value doesn't end a tag, and a head left open ends at the body", () => {
    expect(linesOf(`<head><meta content="a > b"><body><p title='x > y'>Seen</p>`, "html")).toEqual(["Seen"]);
  });
  it("a feed's titles are its text; the time it was built isn't", () => {
    const feed = `<?xml version="1.0"?><rss><channel><title>News</title><lastBuildDate>Thu</lastBuildDate><item><title><![CDATA[First &amp; <b>best</b>]]></title></item></channel></rss>`;
    expect(linesOf(feed, "feed")).toEqual(["News", "First & best"]);
  });
  it("leaves out characters nobody sees", () => {
    expect(linesOf("a\u200bb\u202ec\r\n\r\n d ", "text")).toEqual(["abc", "d"]);
  });
  it("broken pages end, and quickly", () => {
    const started = Date.now();
    for (const bad of ["<", "<a", '<a b="', "<!--", "<script>", "<svg>", "<![CDATA[", "&#", "</"]) linesOf(bad.repeat(200_000), "html");
    expect(Date.now() - started).toBeLessThan(5_000);
  });
});

describe("the part that counts", () => {
  const page = ["Menu", "Prices", "Adult 10", "Child 5", "Contact", "Adult club"];
  it("runs from one text to the next, whatever the case", () => {
    expect(narrowed(page, { from: "prices", to: "CONTACT" })).toEqual(["Prices", "Adult 10", "Child 5"]);
    expect(narrowed(page, { to: "Prices" })).toEqual(["Menu"]);
    expect(narrowed(page, { from: "Prices", words: ["adult"] })).toEqual(["Adult 10", "Adult club"]);
  });
  it("a place that isn't there is no answer; words that aren't there are one", () => {
    expect(narrowed(page, { from: "Offers" })).toBeUndefined();
    expect(narrowed(page, { from: "Prices", to: "Offers" })).toBeUndefined();
    expect(narrowed(page, { words: ["sold out"] })).toEqual([]);
  });
  it.each(["Updated 2026-12-31T10:20:00Z", "Updated 31.12.2026", "Updated 31 December 2026", "Updated Dec 31, 2026", "Updated 10:20 pm", "Updated 5 minutes ago", "Updated yesterday"])("dates left out: %s", (line) => {
    expect(comparable(line, ["dates"])).toBe("Updated");
  });
  it("numbers left out; a line of nothing else is gone; prices stay when only dates are left out", () => {
    expect(comparable("1,204 readers", ["numbers"])).toBe("readers");
    expect(comparedText(["12:30", "Room 5"], ["dates"])).toBe("Room 5");
    expect(comparable("From €12.50", ["dates"])).toBe("From €12.50");
  });
  it("shows the lines that differ with a little around them, cut to a size", () => {
    const before = ["a", "b", "c", "d", "e", "f", "g"];
    const after = ["a", "b", "c", "D", "e", "f", "g"];
    expect(changedPart(before, after, 100)).toEqual({ before: "b\nc\nd\ne\nf", after: "b\nc\nD\ne\nf" });
    expect(changedPart([], ["x".repeat(50)], 10).after).toHaveLength(10);
    expect(changedPart([], ["abcdefg😀hij"], 9).after).toBe("abcdefg…");
    // Lines added at the end leave the old side its surroundings.
    expect(changedPart(["a", "b"], ["a", "b", "c"], 100)).toEqual({ before: "a\nb", after: "a\nb\nc" });
  });
});
