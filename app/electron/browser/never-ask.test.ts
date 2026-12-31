import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fakeVault } from "../approval-phrase";
import { NEVER_FILE, createNeverAsk } from "./never-ask";

let home: string;
let dir: string;
beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), "never-"));
  dir = join(home, "never-ask");
});
afterEach(() => rm(home, { recursive: true, force: true }));

describe("the sites where Studio never asks", () => {
  it("lasts, can be undone, and nothing on the disk names a site", async () => {
    const list = createNeverAsk(dir, fakeVault);
    expect([await list.has("shop.test"), await list.add("shop.test"), await list.add("mail.test"), await list.has("shop.test")]).toEqual([false, true, true, true]);
    for (const name of await readdir(dir)) expect(await readFile(join(dir, name), "utf8")).not.toMatch(/shop|mail|test/);
    const later = createNeverAsk(dir, fakeVault);
    expect([await later.has("mail.test"), await later.remove("mail.test"), await later.has("mail.test"), await later.has("shop.test")]).toEqual([true, true, false, true]);
    expect([await later.clear(), await later.has("shop.test"), await readdir(home)]).toEqual([true, false, []]);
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
    await mkdir(dir);
    await writeFile(join(dir, NEVER_FILE), "bm90IGEgbGlzdA==");
    const list = createNeverAsk(dir, fakeVault);
    expect([await list.has("shop.test"), await list.add("shop.test"), await readFile(join(dir, NEVER_FILE), "utf8")]).toEqual([true, false, "bm90IGEgbGlzdA=="]);
    expect([await list.clear(), await list.has("shop.test")]).toEqual([true, false]);
  });
  it("without a key store it holds until Studio quits, and nothing is written", async () => {
    const list = createNeverAsk(dir, { ...fakeVault, available: async () => false });
    expect([await list.add("shop.test"), await list.has("shop.test"), await readdir(home)]).toEqual([false, true, []]);
  });
  it("a key store that waits for the owner doesn't hold up deleting it, and what it says later no longer counts", async () => {
    await createNeverAsk(dir, fakeVault).add("shop.test");
    let answer = (_: string): void => undefined;
    const list = createNeverAsk(dir, { ...fakeVault, decrypt: () => new Promise((done) => (answer = done)) });
    const [asked, adds] = [list.has("shop.test"), list.add("late.test")];
    await vi.waitFor(() => readFile(join(dir, NEVER_FILE)));
    await new Promise((done) => setTimeout(done, 20));
    expect([list.known(), await list.clear(), await readdir(home)]).toEqual([undefined, true, []]);
    expect([await list.add("mail.test"), await list.has("shop.test")]).toEqual([true, false]);
    answer(JSON.stringify(["shop.test"]));
    expect([await asked, await adds, [...(list.known() as ReadonlySet<string>)]]).toEqual([false, false, ["mail.test"]]);
  });
  it("deleting it takes along what a write left that ended in the middle, and the file's size tells nothing", async () => {
    const list = createNeverAsk(dir, fakeVault);
    await list.add("a.test");
    const size = (await readFile(join(dir, NEVER_FILE))).length;
    for (let n = 0; n < 50; n += 1) await list.add(`site-${n}.test`);
    expect((await readFile(join(dir, NEVER_FILE))).length).toBe(size);
    await writeFile(join(dir, `${NEVER_FILE}.1.tmp`), "x");
    expect([await list.clear(), await readdir(home)]).toEqual([true, []]);
  });
  it("a site stays on it when taking it off couldn't be saved", async () => {
    let works = true;
    const list = createNeverAsk(dir, { ...fakeVault, available: async () => works });
    for (const site of ["shop.test", "mail.test"]) await list.add(site);
    works = false;
    expect([await list.remove("shop.test"), await list.has("shop.test")]).toEqual([false, true]);
  });
});
