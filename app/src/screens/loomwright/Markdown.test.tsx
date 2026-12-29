// @vitest-environment jsdom
// D135: the requirement preview's markdown. It builds React elements only: a link or an image is its text with the
// target shown as text, raw HTML is text, and nothing is ever set as HTML.
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { Markdown, parseBlocks } from "./Markdown";

afterEach(cleanup);

describe("Markdown", () => {
  it("parses headings, lists with task boxes, quotes, code, rules and tables", () => {
    const blocks = parseBlocks(
      "# T\n\npara\nline\n\n- [x] done\n- [ ] todo\n  - nested\n\n> quoted\n\n```\ncode <b>\n```\n\n---\n\n| a | b |\n|---|---|\n| 1 | 2 |",
    );
    expect(blocks.map((b) => b.kind)).toEqual([
      "heading",
      "paragraph",
      "list",
      "quote",
      "code",
      "rule",
      "table",
    ]);
  });

  it("renders a link and an image as text, and raw HTML as text", () => {
    const { container } = render(
      <Markdown
        text={
          "See [docs](javascript:alert(1)) and ![x](http://t/i.png) <script>alert(1)</script> **bold** `code`"
        }
        testId="md"
      />,
    );
    expect(container.querySelector("a, img, script")).toBeNull();
    const md = screen.getByTestId("md");
    expect(md.textContent).toContain("javascript:alert(1)");
    expect(md.textContent).toContain("<script>alert(1)</script>");
    expect(md.querySelector("strong")?.textContent).toBe("bold");
    expect(md.querySelector("code")?.textContent).toBe("code");
  });

  it("draws a <details><summary> block as a built collapsible; any other tag in it stays text", () => {
    const text =
      "Done.\n\n<details><summary>Details</summary>\n\n- one **two**\n- <b>three</b>\n\n</details>\n\nAfter.";
    const { container } = render(<Markdown text={text} testId="md" />);
    const details = container.querySelector("details.lw-md-details");
    expect(details?.querySelector("summary")?.textContent).toBe("Details");
    expect(details?.querySelectorAll("li")).toHaveLength(2);
    expect(details?.querySelector("strong")?.textContent).toBe("two");
    expect(container.querySelector("b")).toBeNull();
    expect(screen.getByTestId("md").textContent).not.toContain("<details>");
    expect(
      container.querySelector(".lw-md > p:last-of-type")?.textContent,
    ).toBe("After.");
    // An unclosed block runs to the end; a summary on the next line counts; a bare tag mid-paragraph stays text.
    expect(parseBlocks("<details>\n<summary>More</summary>\ntext")).toEqual([
      {
        kind: "details",
        summary: "More",
        blocks: [{ kind: "paragraph", text: "text" }],
      },
    ]);
    expect(parseBlocks("say <details> here")).toEqual([
      { kind: "paragraph", text: "say <details> here" },
    ]);
  });

  it("an underscore inside a word is part of the word; a word in underscores is still emphasis", () => {
    const { container } = render(<Markdown text={"It accepts claim_lost, claim_unreadable and pr_é_x. This _word_ and (_two words_), not a_b_ or _c_d."} />);
    expect([...container.querySelectorAll("em")].map((e) => e.textContent)).toEqual(["word", "two words"]);
    expect(container.textContent).toContain("claim_lost, claim_unreadable and pr_é_x");
    expect(container.textContent).toContain("not a_b_ or _c_d.");
  });

  it("reads a double-backtick code span, backticks inside included", () => {
    const { container } = render(
      <Markdown text={"Run `` bash x.sh `a` `` now, or `y`."} />,
    );
    expect(
      [...container.querySelectorAll("code")].map((c) => c.textContent),
    ).toEqual(["bash x.sh `a`", "y"]);
  });

  it("starts headings at h3 so a preview never outranks the page", () => {
    render(<Markdown text={"# One\n## Two\n#### Four"} />);
    expect(screen.getAllByRole("heading").map((h) => h.tagName)).toEqual([
      "H3",
      "H4",
      "H6",
    ]);
  });

  it("draws task boxes as read-only state", () => {
    render(<Markdown text={"- [x] shipped\n- [ ] not yet"} />);
    const boxes = screen.getAllByRole("checkbox") as HTMLInputElement[];
    expect(boxes.map((b) => [b.checked, b.disabled])).toEqual([
      [true, true],
      [false, true],
    ]);
  });
});
