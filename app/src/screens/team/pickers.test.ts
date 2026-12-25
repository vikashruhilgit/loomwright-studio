// D143: which models and levels a picker offers. The pickers on screen are covered in `team.test.tsx`.
import { describe, expect, it } from "vitest";
import type { DetectResponse } from "../../api/contract";
import { effortNote, effortOptions, modelOptions, modelsOf } from "./pickers";

const m = (value: string, effort: string[] = [], display_name = value, resolved: string | null = null) => ({ value, resolved, display_name, description: "", effort });
const body = (o: Partial<DetectResponse>): DetectResponse => ({ checked_at: "", shell_ok: true, ai: [], tools: [], env: [], files: [], mcp_servers: [], apps: [], models: {}, ...o });

describe("modelsOf", () => {
  it("is the provider in use's list, kept rows of an unavailable list included", () => {
    const models = { a: { status: "ok", read_at: "", rows: [m("x")] }, b: { status: "unavailable", reason: "list_failed", read_at: "", rows: [m("y")] } } as const;
    expect(modelsOf(body({ models, in_use: "b" })).map((r) => r.value)).toEqual(["y"]);
  });

  it("is none when the provider in use has an empty list; never another provider's", () => {
    const models = { a: { status: "ok", read_at: "", rows: [m("x")] }, b: { status: "unavailable", reason: "provider_not_ready", read_at: null, rows: [] } } as const;
    expect(modelsOf(body({ models, in_use: "b" }))).toEqual([]);
  });

  it("an older kernel names no provider: the first list with rows; no answer is none", () => {
    const models = { a: { status: "unavailable", reason: "provider_not_ready", read_at: null, rows: [] }, b: { status: "ok", read_at: "", rows: [m("y")] } } as const;
    expect(modelsOf(body({ models })).map((r) => r.value)).toEqual(["y"]);
    expect(modelsOf(undefined)).toEqual([]);
  });
});

describe("options", () => {
  it("a model reads its display name with its value, or just the value when they match", () => {
    expect(modelOptions([m("opus", [], "Opus"), m("haiku")]).map((o) => o.label)).toEqual(["Opus · opus", "haiku"]);
  });

  it("effort is the chosen model's levels (by value or resolved id), else every level (D197)", () => {
    const models = [m("opus", ["low", "high"], "Opus", "claude-opus-5-5"), m("sonnet", ["medium", "high"])];
    expect(effortOptions(models, "opus").map((o) => o.value)).toEqual(["low", "high"]);
    expect(effortOptions(models, "claude-opus-5-5").map((o) => o.value)).toEqual(["low", "high"]);
    expect(effortOptions(models, "typed-by-hand").map((o) => o.value)).toEqual(["low", "medium", "high", "xhigh", "max"]);
    expect(effortOptions([], "opus").map((o) => o.value)).toEqual(["low", "medium", "high", "xhigh", "max"]);
    expect(effortOptions([m("haiku")], "haiku")).toEqual([]);
  });

  it("the note says when a saved effort is not used, and why; nothing when it applies or no list was read (D197)", () => {
    const models = [m("opus", ["low", "high"], "Opus", "claude-opus-5-5"), m("haiku", [], "Haiku")];
    expect(effortNote(models, "opus", null)).toBe("the model's default");
    expect(effortNote(models, "claude-opus-5-5", "high")).toBeUndefined();
    expect(effortNote(models, "opus", "xhigh")).toBe("not used: Opus takes low, high");
    expect(effortNote(models, "haiku", "medium")).toBe("not used: Haiku takes no effort level");
    expect(effortNote(models, "typed", "medium")).toBe("can't check it: typed isn't in this Mac's model list");
    expect(effortNote([], "opus", "medium")).toBeUndefined();
    expect(effortNote([], "opus", "turbo")).toBe("not used: the levels are low, medium, high, xhigh, max");
  });
});
