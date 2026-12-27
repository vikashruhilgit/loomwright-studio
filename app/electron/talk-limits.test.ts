// When a talk goes on hold and ends: only what Settings offers is kept, and a bad file never leaves a talk without its limits.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { TALK_LIMITS } from "../src/api/contract";
import { TALK_LIMITS_FILENAME, createTalkLimits } from "./talk-limits";

let dir = "";
beforeEach(() => void (dir = mkdtempSync(join(tmpdir(), "studio-talk-limits-"))));
afterEach(() => rmSync(dir, { recursive: true, force: true }));

it("begins with 1 minute, 30 and 30, and keeps each change, Never too", async () => {
  const store = createTalkLimits(() => dir);
  expect(await store.get()).toEqual({ quiet: 60, held: 30, longest: 30 });
  await Promise.all([store.set({ quiet: 300 }), store.set({ longest: null })]);
  expect(await createTalkLimits(() => dir).get()).toEqual({ quiet: 300, held: 30, longest: null });
});

it.each([{ quiet: 1 }, { quiet: "60" }, { held: undefined }, { longest: 30, other: 1 }, {}, [], null, "never"])("%j changes nothing", async (patch) => {
  const store = createTalkLimits(() => dir);
  expect(await store.set(patch)).toEqual(TALK_LIMITS);
  expect(() => readFileSync(join(dir, TALK_LIMITS_FILENAME))).toThrow();
});

it.each(["", "{", "[]", '{"quiet":0}', '{"quiet":null,"longest":-1}'])("a file with %j is the same as none", async (text) => {
  writeFileSync(join(dir, TALK_LIMITS_FILENAME), text);
  expect(await createTalkLimits(() => dir).get()).toEqual(TALK_LIMITS);
});

it("a change that can't be saved is said, and isn't kept", async () => {
  const file = join(dir, "file");
  writeFileSync(file, "");
  const store = createTalkLimits(() => file);
  await expect(store.set({ quiet: 30 })).rejects.toThrow();
  expect(await store.get()).toEqual(TALK_LIMITS);
});
