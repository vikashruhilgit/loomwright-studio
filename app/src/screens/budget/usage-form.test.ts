import { describe, expect, it } from "vitest";
import { checksFromDraft, compactNumbersIn, compactTokens, draftFromChecks, parseField, readRule, RULE_MEANING, USAGE_FIELDS, USAGE_RULE_ORDER } from "./usage-form";

describe("usage-form (D164)", () => {
  it("shortens token counts for a sentence", () => {
    expect(compactTokens(5_600_000)).toBe("5.6M");
    expect(compactTokens(5_560_971)).toBe("5.56M");
    expect(compactTokens(450_000)).toBe("450k");
    expect(compactTokens(820)).toBe("820");
    expect(compactTokens(1_200_000_000)).toBe("1.2B");
    expect(compactNumbersIn("the 99th percentile used 5,560,971 tokens over 385 sessions")).toBe("the 99th percentile used 5.56M tokens over 385 sessions");
  });

  it("shows tokens in millions and reads them back as whole tokens", () => {
    const draft = draftFromChecks({ every_minutes: 5, overhead_share: { percent: 50, min_tokens: 1_800_000 } });
    expect(draft.overhead_share).toEqual({ percent: "50", min_tokens: "1.8" });
    expect(draft.heavy_session).toEqual({ p90_multiple: "", max_tokens: "" });
    const [, tokens] = USAGE_FIELDS.overhead_share;
    expect(parseField(tokens!, "2.25")).toEqual({ value: 2_250_000 });
    expect(parseField(tokens!, "-1")).toEqual({ error: "0 or more" });
  });

  it("keeps a value the owner did not touch byte for byte", () => {
    const base = { every_minutes: 5, heavy_session: { max_tokens: 5_612_345 } };
    const draft = draftFromChecks(base);
    expect(checksFromDraft(draft, base)).toEqual(base);
  });

  it("a pair rule with one box filled names the empty one; an all-empty rule is off", () => {
    expect(readRule("repeat_wake", { times: "3", within_minutes: "" }).errors).toEqual({ within_minutes: "Needed with the other value" });
    expect(readRule("repeat_wake", { times: "", within_minutes: "" })).toEqual({ value: undefined, errors: {} });
    expect(readRule("heavy_session", { p90_multiple: "3", max_tokens: "" })).toEqual({ value: { p90_multiple: 3 }, errors: {} });
    expect(checksFromDraft({ ...draftFromChecks(null), repeat_wake: { times: "1", within_minutes: "30" } }, { every_minutes: 5 })).toBeUndefined();
  });

  it("drops a mute for a rule turned off", () => {
    const base = { every_minutes: 5, repeat_wake: { times: 3, within_minutes: 30 }, muted: ["repeat_wake" as const] };
    expect(checksFromDraft({ ...draftFromChecks(base), repeat_wake: { times: "", within_minutes: "" } }, base)).toEqual({ every_minutes: 5 });
  });

  it("says what each rule watches for, with no number in the words (the numbers are in the boxes)", () => {
    for (const rule of USAGE_RULE_ORDER) expect(RULE_MEANING[rule]).not.toMatch(/\d/);
  });
});
