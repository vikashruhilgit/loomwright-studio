// D272: the choices are read from an answer only in the one clear shape. The first two are the shapes of real
// product-owner answers of 29 Dec 2026, shortened.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { choicesOf, replyText } from "./choices";

const ANSWER = `Done: Requirement 41 is already built.

Not done: Two small things differ from what the requirement says:
1. **A field has a different name.** The behaviour is the same.
2. **One test the requirement asks for isn't there.** It wanted a "mutation" test.

The requirement file still says \`Status: pending\`.

Your decision: what to do with requirement 41.
- **Mark it done** (my recommendation): it stops showing as open work, and the two differences above are recorded.
- **Write a small follow-up** for the missing test, and update the field name in the requirement's text.
- **Leave it as it is.**

As you asked, I haven't changed or published anything.

## Details

- **Main checked at** \`e0ee841f\`
- **PR 1258 checks:** passed
`;
const CARD = `I tried to mark requirement 41 as done, but Studio held the change for your approval first.

Your decision: approve or deny approval 395 in Studio's Approvals.
- **Approve:** I'll repeat the same step once.
- **Deny:** the requirement stays open and nothing changes.

It will be marked plain done, as you chose.
`;
const asked = (items: string, question = "Your decision: which one?"): string => `Done: read it.\nNot done: nothing\n${question}\n${items}\n\n## Details\nx`;

describe("choicesOf", () => {
  it("reads a real answer's three choices and the recommended one", () => {
    expect(choicesOf(ANSWER)).toEqual({ all: ["Mark it done", "Write a small follow-up", "Leave it as it is"], recommended: "Mark it done" });
  });

  it("offers nothing when the choices are a card's own buttons", () => {
    expect(choicesOf(CARD)).toBeUndefined();
    expect(choicesOf(asked("- **Approve**\n- **Deny**"))).toBeUndefined();
    expect(choicesOf(asked("- **Allow once** (recommended)\n- **Wait**"))).toBeUndefined();
    expect(choicesOf(asked("- **Yes**\n- **No**", "Your decision: card #12 waits."))).toBeUndefined();
    // Words that only start alike are a real choice.
    expect(choicesOf(asked("- **Allow two retries**\n- **Allow three**"))?.all).toEqual(["Allow two retries", "Allow three"]);
  });

  it("names no recommendation when there is none, or more than one", () => {
    expect(choicesOf(asked("- **A**\n- **B**"))).toEqual({ all: ["A", "B"], recommended: undefined });
    expect(choicesOf(asked("- **A** (recommended)\n- **B** (recommended)"))).toEqual({ all: ["A", "B"], recommended: undefined });
    expect(choicesOf(asked("- **A** (not recommended)\n- **B**: (recommended) only later"))?.recommended).toBe("B");
    expect(choicesOf(asked("- **A** is what B is (recommended) for\n- **B**"))?.recommended).toBeUndefined();
  });

  it("reads the mark inside the bold words, a bold label, numbers, and an item's own further lines", () => {
    expect(choicesOf(asked("1. **Split it (Recommended):** two\n   more words\n2. **Keep `one`**\n   - a detail", "**Your decision:** how?"))).toEqual({ all: ["Split it", "Keep one"], recommended: "Split it" });
    expect(choicesOf(asked("\n- **A**\n\n- **B**"))?.all).toEqual(["A", "B"]);
  });

  it.each(["## Your decision", "### Your Decision ##", "## **Your decision:**", "## Your decision: which one?", "## Your decision\n\nWhich one?", "## Your decision\nWhich one?\n"])("reads a heading of just these words: %j", (heading) => {
    expect(choicesOf(asked("- **A** (recommended): x\n- **B**: y", heading))).toEqual({ all: ["A", "B"], recommended: "A" });
  });

  it.each([
    // The shapes of two more real answers of that day, which hid a choice in prose.
    ["a choice in one sentence", "Done: x\n\nYour decision: whether to mark it done, and whether to add a small follow-up story. I can write the follow-up if you want it."],
    ["a heading with prose", "Done: x\n\n## Your decision\n\nI would mark it done. The follow-up can wait."],
    ["a heading that says more", asked("- **A**\n- **B**", "## Your decision log")],
    ["a list under the next heading", asked("- **A**\n- **B**", "## Your decision\n\nNothing now.\n\n## Findings")],
    ["the next heading right after the line", asked("- **A**\n- **B**", "Your decision: soon\n## Findings")],
    ["a heading and a label", asked("- **A**\n- **B**", "## Your decision\n\nYour decision: which?")],
    ["a card's question under a heading", asked("- **Yes**\n- **No**", "## Your decision\n\nCard #12 waits.")],
    ["no decision line", "- **A**\n- **B**"],
    ["nothing to decide", "Done: x\nNot done: nothing\nYour decision: none"],
    ["choices only in words", asked("Either A or B.")],
    ["one choice", asked("- **A**")],
    ["an item without bold words", asked("- **A**\n- B")],
    ["the same words twice", asked("- **A**\n- **A.**")],
    ["too many", asked(["A", "B", "C", "D", "E", "F", "G"].map((l) => `- **${l}**`).join("\n"))],
    ["too long", asked(`- **A**\n- **${"b ".repeat(90)}**`)],
    ["a second list, so a second question", asked("- **A**\n- **B**\n\nAnd the name:\n- **C**\n- **D**")],
    ["two decision lines", asked("- **A**\n- **B**\n\nYour decision: another")],
    ["a quoted report", asked("```\n- **A**\n- **B**\n```")],
    ["a choice only under Details", "Your decision: which?\n\n## Details\n- **A**\n- **B**"],
    ["words that would read differently than they are", asked("- **A\u202ex**\n- **B**")],
  ])("offers nothing for %s", (_, text) => {
    expect(choicesOf(text)).toBeUndefined();
  });

  it.each([
    ["the product owner", "loomwright/requirement-threads.ts", "CHOICES_NOTE", ["<two to six words that are a whole reply by themselves>", "<the next choice, in the same way>"]],
    ["Wright", "brain/choices.ts", "CHOICES_LINES", ["<a short reply they can send as it is>", "<another, complete without words of their own>"]],
  ])("reads the form Studio asks %s for", (_, file, name, all) => {
    const kernel = readFileSync(join(import.meta.dirname, "../../../../kernel/src", file), "utf8");
    const note = new RegExp(`${name} = \\[\\n([\\s\\S]*?)\\n\\]\\.join`).exec(kernel)?.[1] ?? "";
    const lines = note.split("\n").map((l) => JSON.parse(l.trim().replace(/,$/, "")) as string);
    expect(choicesOf(lines.slice(1, -1).join("\n"))).toEqual({ all, recommended: all[0] });
  });

  it("ends a choice as a sentence", () => {
    expect([replyText("Mark it done"), replyText("Why wait?")]).toEqual(["Mark it done.", "Why wait?"]);
  });
});
