import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fakeVault } from "../approval-phrase";
import { NEVER_FILE, createNeverAsk } from "./never-ask";

let dir: string;
beforeEach(async () => void (dir = await mkdtemp(join(tmpdir(), "never-"))));
afterEach(() => rm(dir, { recursive: true, force: true }));

describe("the sites where Studio never asks", () => {
  it("lasts, can be undone, and nothing on the disk names a site", async () => {
    const list = createNeverAsk(dir, fakeVault);
    expect([await list.has("shop.test"), await list.add("shop.test"), await list.add("mail.test"), await list.has("shop.test")]).toEqual([false, true, true, true]);
    for (const name of await readdir(dir)) expect(await readFile(join(dir, name), "utf8")).not.toMatch(/shop|mail|test/);
    const later = createNeverAsk(dir, fakeVault);
    expect([await later.has("mail.test"), await later.remove("mail.test"), await later.has("mail.test"), await later.has("shop.test")]).toEqual([true, true, false, true]);
    expect([await later.clear(), await later.has("shop.test"), await readdir(dir)]).toEqual([true, false, []]);
  });
  it("doesn't touch the key store before there is a list", async () => {
    const vault = { available: vi.fn(fakeVault.available), encrypt: vi.fn(fakeVault.encrypt), decrypt: vi.fn(fakeVault.decrypt) };
    const list = createNeverAsk(dir, vault);
    await list.has("shop.test");
    await list.remove("shop.test");
    await list.clear();
    for (const call of Object.values(vault)) expect(call).not.toHaveBeenCalled();
  });
  it("one that can't be read counts as every site, isn't replaced, and goes when everything goes", async () => {
    await writeFile(join(dir, NEVER_FILE), "bm90IGEgbGlzdA==");
    const list = createNeverAsk(dir, fakeVault);
    expect([await list.has("shop.test"), await list.add("shop.test"), await readFile(join(dir, NEVER_FILE), "utf8")]).toEqual([true, false, "bm90IGEgbGlzdA=="]);
    expect([await list.clear(), await list.has("shop.test")]).toEqual([true, false]);
  });
  it("without a key store it holds until Studio quits, and nothing is written", async () => {
    const list = createNeverAsk(dir, { ...fakeVault, available: async () => false });
    expect([await list.add("shop.test"), await list.has("shop.test"), await readdir(dir)]).toEqual([false, true, []]);
  });
});
