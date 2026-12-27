// What Wright says aloud of an answer: whole sentences as they come, and never code, addresses, tables or a long list.
import { describe, expect, it } from "vitest";
import { IN_CHAT, NOT_FOR_WRIGHT, sentencesOf } from "./spoken";

const all = (text: string): string[] => sentencesOf(text, true);

describe("sentences", () => {
  it("come as soon as each is whole, and the last one when the text is done", () => {
    expect(sentencesOf("Two lanes are run", false)).toEqual([]);
    expect(sentencesOf("Two lanes are running.", false)).toEqual([]);
    expect(sentencesOf("Two lanes are running. One wai", false)).toEqual(["Two lanes are running."]);
    expect(sentencesOf("Two lanes are running.\n\nOne wai", false)).toEqual(["Two lanes are running."]);
    expect(all("Two lanes are running. One waits")).toEqual(["Two lanes are running.", "One waits"]);
    expect(sentencesOf("Two lanes are running.", true)).toEqual(["Two lanes are running."]);
  });

  it("are the same however far the text has been written", () => {
    const text = "**Lane 34** waits. See [the card](https://x.test/a.b) now! Is it v1.2 or e.g. 1.3?\n\n1. One.\n2. Two\n3. Three\n4. Four\n\n```ts\nconst a = 1. ;\n```\nThat is it. Bye";
    const whole = sentencesOf(text, true);
    for (let n = 0; n <= text.length; n += 1) {
      const so = sentencesOf(text.slice(0, n), false);
      expect(whole.slice(0, so.length), text.slice(0, n)).toEqual(so);
    }
    expect(whole).toEqual(["Lane 34 waits.", "See the card now!", "Is it v1.2 or e.g. 1.3?", "One.", "Two", "Three", "That is it.", "Bye", IN_CHAT]);
  });
});

describe("what isn't spoken", () => {
  it.each([
    ["code", "Run this:\n```\nrm -rf x\n```", ["Run this:", IN_CHAT]],
    ["a file, by its own name", "Change `kernel/src/a.ts` first.", ["Change a.ts first."]],
    ["inline code that isn't a word", "Run `f(x) => 1` first.", ["Run first.", IN_CHAT]],
    ["an address", "It is at https://github.com/a/b/pull/3.", ["It is at", IN_CHAT]],
    ["a table", "Here:\n| a | b |\n|---|---|\n| 1 | 2 |", ["Here:", IN_CHAT]],
    ["only code", "```\nx\n```", [IN_CHAT]],
  ])("%s", (_, text, said) => expect(all(text)).toEqual(said));

  it("marks are left out and the words stay", () => {
    expect(all("## Lanes\n> *Two* are __running__, `main` too.")).toEqual(["Lanes", "Two are running, main too."]);
    expect(all("The file snake_case is [[volm 0]] fine.")).toEqual(["The file snake case is volm 0 fine."]);
  });

  it("the mark for words that weren't for Wright, whole, on its way or beside other words", () => {
    for (let n = 0; n <= NOT_FOR_WRIGHT.length; n += 1) expect(sentencesOf(NOT_FOR_WRIGHT.slice(0, n), false)).toEqual([]);
    expect(all(` ${NOT_FOR_WRIGHT}\n`)).toEqual([]);
    expect(all(`${NOT_FOR_WRIGHT} Sorry.`)).toEqual(["Sorry."]);
  });
});
