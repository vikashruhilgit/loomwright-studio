// @vitest-environment jsdom
// D135: the requirement preview's markdown. It builds React elements only: a link or an image is its text with the
// target shown as text, raw HTML is text, and nothing is ever set as HTML.
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { Markdown, parseBlocks } from "./Markdown";

afterEach(cleanup);

describe("Markdown", () => {
  it("parses headings, lists with task boxes, quotes, code, rules and tables", () => {
    const blocks = parseBlocks("# T\n\npara\nline\n\n- [x] done\n- [ ] todo\n  - nested\n\n> quoted\n\n```\ncode <b>\n```\n\n---\n\n| a | b |\n|---|---|\n| 1 | 2 |");
    expect(blocks.map((b) => b.kind)).toEqual(["heading", "paragraph", "list", "quote", "code", "rule", "table"]);
  });

  it("renders a link and an image as text, and raw HTML as text", () => {
    const { container } = render(<Markdown text={"See [docs](javascript:alert(1)) and ![x](http://t/i.png) <script>alert(1)</script> **bold** `code`"} testId="md" />);
    expect(container.querySelector("a, img, script")).toBeNull();
    const md = screen.getByTestId("md");
    expect(md.textContent).toContain("javascript:alert(1)");
    expect(md.textContent).toContain("<script>alert(1)</script>");
    expect(md.querySelector("strong")?.textContent).toBe("bold");
    expect(md.querySelector("code")?.textContent).toBe("code");
  });

  it("starts headings at h3 so a preview never outranks the page", () => {
    render(<Markdown text={"# One\n## Two\n#### Four"} />);
    expect(screen.getAllByRole("heading").map((h) => h.tagName)).toEqual(["H3", "H4", "H6"]);
  });

  it("draws task boxes as read-only state", () => {
    render(<Markdown text={"- [x] shipped\n- [ ] not yet"} />);
    const boxes = screen.getAllByRole("checkbox") as HTMLInputElement[];
    expect(boxes.map((b) => [b.checked, b.disabled])).toEqual([[true, true], [false, true]]);
  });
});
