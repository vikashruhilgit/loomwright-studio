import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { TALK_TONE_FILENAME, createTalkTone } from "./talk-tone";

let dir = "";
beforeEach(() => void (dir = mkdtempSync(join(tmpdir(), "tone-"))));
afterEach(() => rmSync(dir, { recursive: true, force: true }));

it("starts on Light, keeps the choice, and takes nothing else", async () => {
  const store = createTalkTone(() => dir);
  expect(await store.get()).toBe("light");
  expect(await store.set("playful")).toBe("playful");
  expect(await createTalkTone(() => dir).get()).toBe("playful");
  for (const wrong of ["rude", "", null, undefined, { tone: "off" }, ["off"]]) await expect(store.set(wrong)).rejects.toThrow("invalid");
  expect(JSON.parse(readFileSync(join(dir, TALK_TONE_FILENAME), "utf8"))).toEqual({ tone: "playful" });
});

it.each(["", "{", "null", "[]", '{"tone":"rude"}', '"off"'])("a file with %j means what Studio begins with", async (text) => {
  writeFileSync(join(dir, TALK_TONE_FILENAME), text);
  expect(await createTalkTone(() => dir).get()).toBe("light");
});

it("rejects when it can't be saved, and nothing changed", async () => {
  writeFileSync(join(dir, "file"), "");
  const store = createTalkTone(() => join(dir, "file"));
  await expect(store.set("off")).rejects.toThrow();
  expect(await store.get()).toBe("light");
});
