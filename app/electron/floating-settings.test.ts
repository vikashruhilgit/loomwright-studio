import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { FLOATING_FILENAME, createFloatingStore } from "./floating-settings";

const fresh = () => {
  const dir = mkdtempSync(join(tmpdir(), "floating-settings-"));
  return { dir, store: createFloatingStore(() => dir) };
};

it("is off at first, and for a file that says nothing it knows", async () => {
  const { dir, store } = fresh();
  expect(await store.get()).toEqual({ on: false, small: false });
  for (const bad of ["{", "[]", '{"on":"yes"}', '{"on":true,"above":"all"}']) {
    writeFileSync(join(dir, FLOATING_FILENAME), bad);
    expect(await store.get()).toEqual({ on: false, small: false });
  }
});

it("keeps each choice, also two at once", async () => {
  const { dir, store } = fresh();
  await Promise.all([store.set({ on: true }), store.set({ small: true })]);
  expect(await createFloatingStore(() => dir).get()).toEqual({ on: true, small: true });
});

it("refuses what is no choice, and a place it can't write, and then nothing changed", async () => {
  const { dir, store } = fresh();
  for (const bad of [null, {}, [], { on: 1 }, { on: true, more: true }]) await expect(store.set(bad)).rejects.toThrow("invalid");
  // A file where the folder should be: no system writes into it.
  const file = join(dir, "a-file");
  writeFileSync(file, "");
  await expect(createFloatingStore(() => file).set({ on: true })).rejects.toThrow();
  expect(await store.get()).toEqual({ on: false, small: false });
});
