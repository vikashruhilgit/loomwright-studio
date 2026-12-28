// The owner's approval phrase: exact where it approves, loose where it keeps the phrase from being sent on, and kept only
// encrypted. Every phrase here is made up, and no test touches the Keychain.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PHRASE_FILENAME, createPhraseStore, fakeVault, hasPhrase, isClose, isPhrase, maskPhrase, phraseWeakness } from "./approval-phrase";

const KETTLE = ["purple kettle dancing", "purple cattle dancing"];

describe("a phrase", () => {
  it.each([
    ["purple kettle dancing", null],
    ["The otter that polished seven lanterns", null],
    ["purple kettle", "short"],
    ["", "short"],
    ["one two three four five six seven eight nine", "long"],
    ["please go ahead now", "common"],
    ["that sounds really good", "common"],
    ["purple purple purple purple", "common"],
    ["yes purple kettle dancing", "taken"],
    ["my approval phrase kettle", "taken"],
    ["stop the purple kettle", "taken"],
    // Studio's own sentence before the question.
    ["seconds before five otters", "taken"],
    ["any word within", "taken"],
  ])("%j: %s", (text, weak) => expect(phraseWeakness(text)).toBe(weak));
});

describe("approving is exact", () => {
  it.each(["Purple kettle dancing.", "purple, kettle... dancing!", "Purple cattle dancing"])("%j is it", (text) => expect(isPhrase(text, KETTLE)).toBe(true));
  it.each(["", "purple kettle", "okay purple kettle dancing", "purple kettle dancing please", "purple kettle dancing purple kettle dancing", "purple kettles dancing", "kettle purple dancing", "yes"])("%j isn't", (text) => expect(isPhrase(text, KETTLE)).toBe(false));
  it("nothing is without a phrase", () => expect([isPhrase("", []), isPhrase("yes", []), isPhrase("", [""])]).toEqual([false, false, false]));
});

describe("keeping it back is loose", () => {
  it.each([
    "Okay, purple kettle dancing, and what's next?",
    "purple cattle dancing",
    "purplekettle dancing",
    "purple kettles dance in",
    "my phrase is purple kettle",
    "Kettle dancing.",
    "Purple uh kettle dancing",
  ])("%j has it", (text) => expect(hasPhrase(text, KETTLE)).toBe(true));
  it.each(["Send Ana a mail that Saturday works.", "Is the kettle on?", "A purple card in the list", "Yes, go ahead.", "What are the lanes doing?", ""])("%j doesn't", (text) => expect(hasPhrase(text, KETTLE)).toBe(false));
  it("hides it in the window while it is being said", () => {
    expect(maskPhrase("Okay purp", KETTLE)).toBe("Okay •••");
    expect(maskPhrase("Purple kettle dan", KETTLE)).toBe("•••");
    expect(maskPhrase("What do the lanes do?", KETTLE)).toBe("What do the lanes do?");
  });
  it("what the Mac made of it when it was tried", () => {
    expect([isClose("purple cattle dancing", "purple kettle dancing"), isClose("go ahead", "purple kettle dancing"), isClose("", "")]).toEqual([true, false, false]);
  });
});

describe("where it is kept", () => {
  let dir = "";
  beforeEach(() => void (dir = mkdtempSync(join(tmpdir(), "studio-phrase-"))));
  afterEach(() => rmSync(dir, { recursive: true, force: true }));
  const NOW = new Date("2026-12-28T10:00:00.000Z");
  const file = () => join(dir, PHRASE_FILENAME);

  it("only encrypted, and read by the next run", async () => {
    const store = createPhraseStore(() => dir, fakeVault);
    expect([await store.since(), await store.read()]).toEqual([null, "none"]);
    const undo = await store.save(KETTLE, NOW);
    expect(readFileSync(file(), "utf8")).not.toMatch(/kettle|cattle/i);
    const next = createPhraseStore(() => dir, fakeVault);
    expect([await next.since(), await next.read()]).toEqual([NOW.toISOString(), KETTLE]);
    // A save that can't be finished is taken back: to no file, or to the phrase before it.
    await (await next.save(["silver otters juggling"], new Date(0)))();
    expect([await next.since(), await next.read()]).toEqual([NOW.toISOString(), KETTLE]);
    await undo();
    expect([await store.since(), await store.read()]).toEqual([null, "none"]);
  });

  it("asks the Keychain once, and never to say when it was set", async () => {
    await createPhraseStore(() => dir, fakeVault).save(KETTLE, NOW);
    const decrypt = vi.fn(fakeVault.decrypt);
    const store = createPhraseStore(() => dir, { ...fakeVault, decrypt });
    await store.since();
    expect(decrypt).not.toHaveBeenCalled();
    await store.read();
    await store.read();
    expect(decrypt).toHaveBeenCalledTimes(1);
  });

  it("a key that is gone, a changed file or a weak phrase in it can't be read, which is not the same as none", async () => {
    await createPhraseStore(() => dir, fakeVault).save(["go ahead"], NOW);
    expect(await createPhraseStore(() => dir, fakeVault).read()).toBe("unreadable");
    await createPhraseStore(() => dir, fakeVault).save(KETTLE, NOW);
    expect(await createPhraseStore(() => dir, { ...fakeVault, decrypt: async () => Promise.reject(new Error("no key")) }).read()).toBe("unreadable");
    for (const text of ["", "{", "null", '{"since":"x","secret":"x"}', '{"since":"2026-12-28T10:00:00.000Z","secret":"eHh4"}']) {
      writeFileSync(file(), text);
      expect(await createPhraseStore(() => dir, fakeVault).read()).toBe("unreadable");
    }
  });

  it("asks one question at a time, and doesn't repeat it after a no", async () => {
    await createPhraseStore(() => dir, fakeVault).save(KETTLE, NOW);
    let no = (): void => undefined;
    const decrypt = vi.fn(() => new Promise<string>((_, reject) => (no = () => reject(new Error("refused")))));
    const store = createPhraseStore(() => dir, { ...fakeVault, decrypt });
    expect(await store.broken()).toBe(false);
    const both = [store.read(), store.read()];
    await vi.waitFor(() => expect(decrypt).toHaveBeenCalled());
    no();
    expect(await Promise.all(both)).toEqual(["unreadable", "unreadable"]);
    expect([await store.read(), await store.broken(), decrypt.mock.calls.length]).toEqual(["unreadable", true, 1]);
    await store.save(KETTLE, NOW);
    expect([await store.read(), await store.broken()]).toEqual([KETTLE, false]);
  });

  it("without a Keychain nothing is written", async () => {
    await expect(createPhraseStore(() => dir, { ...fakeVault, available: async () => false }).save(KETTLE, NOW)).rejects.toThrow("no_keychain");
    expect(() => readFileSync(file())).toThrow();
  });
});
