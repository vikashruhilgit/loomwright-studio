// D230, step 5: who chooses the model that reads web pages, cell by cell of the owner's table, and what counts as the owner
// naming one.
import { describe, expect, it } from "vitest";
import { chooseModel, namedIn } from "../src/browser/model-choice.js";
import type { ModelQuestion } from "../src/browser/model-choice.js";

const row = (value: string, resolved: string | null) => ({ value, resolved });
const models = [row("default", "claude-opus-5-6"), row("opus", "claude-opus-5-6"), row("sonnet", "claude-sonnet-5-6"), row("haiku", "claude-haiku-5-5"), row("odd", null)];
const ask = (over: Partial<ModelQuestion>) => chooseModel({ setting: "same", running: "claude-opus-5-5", wanted: undefined, typed: undefined, models, ...over });

describe("the owner's table", () => {
  const own = { use: "sonnet" };
  it.each([
    ["same", "Use Sonnet for this", undefined, { ok: true, model: "sonnet", by: "owner" }],
    ["same", "Use Sonnet for this", "opus", { ok: true, model: "sonnet", by: "owner" }],
    ["same", undefined, "sonnet", { ok: true, model: "sonnet", by: "session" }],
    ["same", "Look it up", undefined, { ok: true, model: "claude-opus-5-5", by: "member" }],
    [own, "Use Opus for this", undefined, { ok: true, model: "claude-opus-5-5", by: "owner" }],
    [own, "Look it up", "opus", { ok: false, error: "ask_model", suggested: "opus", saved: "sonnet", running: "claude-opus-5-5" }],
    [own, "Look it up", "claude-sonnet-5-6", { ok: true, model: "sonnet", by: "setting" }],
    [own, undefined, undefined, { ok: true, model: "sonnet", by: "setting" }],
    ["ask", "Use Opus 5.6 for this", undefined, { ok: true, model: "default", by: "owner" }],
    ["ask", undefined, "sonnet", { ok: false, error: "ask_model", suggested: "sonnet", saved: null, running: "claude-opus-5-5" }],
    ["ask", undefined, undefined, { ok: false, error: "ask_model", suggested: null, saved: null, running: "claude-opus-5-5" }],
  ] as const)("%o, the owner says %o, the session wants %o", (setting, typed, wanted, answer) => {
    expect(ask({ setting, typed, wanted })).toEqual(answer);
  });

  it("lets only the owner pick Haiku", () => {
    for (const wanted of ["haiku", "claude-haiku-5-5"]) expect(ask({ wanted })).toMatchObject({ error: "haiku_not_by_session" });
    expect(ask({ typed: "Use Haiku for this" })).toEqual({ ok: true, model: "haiku", by: "owner" });
    expect(ask({ setting: { use: "haiku" } })).toEqual({ ok: true, model: "haiku", by: "setting" });
    // A member already on it goes on with it, whatever name it gives.
    expect(ask({ running: "claude-haiku-5-5", wanted: "haiku" })).toEqual({ ok: true, model: "claude-haiku-5-5", by: "member" });
  });

  it("refuses a model it can't place, whoever asks", () => {
    for (const wanted of ["odd", "claude-haiku-9", "gpt"]) expect(ask({ wanted })).toMatchObject({ error: "model_unknown" });
    expect(ask({ typed: "Use Opus 4.1 for this" })).toEqual({ ok: false, error: "model_unknown", model: "opus 4.1" });
  });
});

describe("what counts as naming a model", () => {
  const families = ["opus", "sonnet", "haiku"];
  it.each([
    ["Check it. Use Opus for this.", "opus"],
    ["compare the two with claude sonnet 5.6", "sonnet 5.6"],
    ["run this on claude-opus-5-5 please", "opus 5.5"],
    ["Don't use Opus, use Sonnet", "sonnet"],
    ["Opus for this, please", "opus"],
    ["Use Opus. I mean with Opus 5.6", "opus 5.6"],
  ])("%s", (text, name) => {
    const found = namedIn(text, families);
    expect(`${found?.family}${found?.version === undefined ? "" : ` ${found.version}`}`).toBe(name);
  });
  it.each(["Find a haiku about rain", "What does Haiku 5.5 cost?", "Don't use Opus", "do it without using Haiku", "Use Opus or Sonnet", "Use Sonnet with Opus", "Read Shakespeare's Sonnet 18", "use opuscule", ""])("not: %s", (text) => {
    expect(namedIn(text, families)).toBeUndefined();
  });
});
