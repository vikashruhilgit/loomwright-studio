import { describe, expect, it } from "vitest";
import type { TokenLimitNotice, TokenLimitSuggestion } from "../../api/contract";
import { noticeQuestion, noticeWords, suggestionQuestion, suggestionWords } from "./limit-words";

const notice = (over: Partial<TokenLimitNotice> = {}): TokenLimitNotice => ({ id: 1, scope: "playbook", key: "3", name: "Evening wrap-up", at: "2026-12-31T18:00:00.000Z", today: true, limit: 50_000, used: 62_000, choice: "tell", working: false, waiting: false, ...over });
const better = (over: Partial<TokenLimitSuggestion> = {}): TokenLimitSuggestion => ({ scope: "playbook", key: "3", kind: "raise", name: "Evening wrap-up", number: 50_000, suggested: 80_000, per: "each", count: 7, well: 7, usual: 61_000, most: 68_000, ...over });

describe("a number that was reached", () => {
  it("says what the owner approved", () => {
    expect(noticeWords(notice())).toEqual({ title: "Evening wrap-up used more than usual", lines: ["It finished, and nothing was lost.", "Used 62,000 today. It will run again as always."] });
  });
  it("never says it finished while it works, or that it goes on while it waits", () => {
    expect(noticeWords(notice({ working: true })).lines[0]).toBe("It is still working, and nothing was lost.");
    const waits = noticeWords(notice({ waiting: true }));
    expect(waits.title).toBe("Evening wrap-up reached its number");
    expect(waits.lines.join(" ")).not.toContain("as always");
    expect(noticeWords(notice({ scope: "browser", name: "Wright's web task" })).lines).toEqual(["It ended, and what it read is kept.", "Used 62,000 for one task."]);
  });
  it("asks Wright with the figures", () => expect(noticeQuestion(notice())).toBe("Why did Evening wrap-up use 62,000 tokens today? Its number is 50,000."));
});

describe("a better number", () => {
  it("says what the owner approved", () => {
    expect(suggestionWords(better())).toEqual({ title: "50,000 is too low for Evening wrap-up", lines: ["It went well 7 times out of 7, and used about 61,000 each time. The most was 68,000.", "With 80,000 you would hear only when something is unusual."] });
  });
  it("says it for a first number, a far too high one, and a member's days", () => {
    expect(suggestionWords(better({ kind: "first", number: null })).title).toBe("A number for Evening wrap-up");
    expect(suggestionWords(better({ kind: "lower", number: 900_000 })).title).toBe("900,000 is far more than Evening wrap-up needs");
    expect(suggestionWords(better({ per: "day", well: null })).lines[0]).toBe("Studio looked at 7 days. It used about 61,000 a day. The most was 68,000.");
    expect(suggestionQuestion(better({ number: null }))).toContain("It has no number yet.");
  });
});
