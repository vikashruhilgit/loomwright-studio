// D342: how much room a thing takes. Real files in a temporary folder.
import { chmodSync, linkSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { FrameSizes, NO_COUNT, countFolder } from "../src/gui/frame-sizes.js";
import type { Counted } from "../src/gui/frame-sizes.js";

let home: string;
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "frame-sizes-"));
  mkdirSync(join(home, "Frame", "film", "deep"), { recursive: true });
});
afterEach(() => rmSync(home, { recursive: true, force: true }));
const at = (...more: readonly string[]): string => join(home, "Frame", "film", ...more);
const put = (bytes: number, ...more: readonly string[]): void => writeFileSync(at(...more), Buffer.alloc(bytes));
const FILM = ["Frame", "film"];

it("adds up every file's own size, at any depth, hidden ones too, and one file with two names once", async () => {
  put(1000, "a.png");
  put(500, "deep", "b.png");
  put(20, ".record");
  linkSync(at("a.png"), at("deep", "again.png"));
  expect(await countFolder(home, FILM)).toMatchObject({ bytes: 1520, more: false, steady: true });
});

it("follows no link: not inside, not on the way, not the folder itself", async () => {
  mkdirSync(join(home, "elsewhere", "film"), { recursive: true });
  writeFileSync(join(home, "elsewhere", "film", "big"), Buffer.alloc(9000));
  put(10, "a");
  symlinkSync(join(home, "elsewhere"), at("link"));
  symlinkSync(join(home, "elsewhere", "film", "big"), at("file-link"));
  expect(await countFolder(home, FILM)).toMatchObject({ bytes: 10, more: false });
  symlinkSync(join(home, "elsewhere"), join(home, "Way"));
  expect(await countFolder(home, ["Way", "film"])).toBeNull();
  expect(await countFolder(home, ["Way"])).toBeNull();
  expect(await countFolder(home, ["Frame", "none"])).toBeNull();
});

it("stops at its limits and says that there is more", async () => {
  for (let i = 0; i < 10; i++) put(1, `f${i}`);
  const few = await countFolder(home, FILM, { files: 4, ms: 3000 });
  expect(few?.more).toBe(true);
  expect(few?.bytes).toBeLessThanOrEqual(4);
  expect(await countFolder(home, FILM, { files: 100, ms: -1 })).toMatchObject({ bytes: 0, more: true });
});

it.skipIf(process.getuid?.() === 0)("says that there is more where it may not look", async () => {
  put(10, "a");
  chmodSync(at("deep"), 0);
  try {
    expect(await countFolder(home, FILM)).toMatchObject({ bytes: 10, more: true });
  } finally {
    chmodSync(at("deep"), 0o755);
  }
});

it("gives no number for a folder that changed while it was counted", async () => {
  for (let i = 0; i < 400; i++) put(1, "deep", `f${i}`);
  const going = countFolder(home, FILM);
  let counting = true;
  void going.finally(() => (counting = false));
  // Something comes and goes for as long as it counts: a busy computer may begin late.
  while (counting) {
    put(1, "new");
    await new Promise((go) => setImmediate(go));
    rmSync(at("new"));
  }
  expect((await going)?.steady).toBe(false);
  let steady = false;
  const sizes = new FrameSizes(home, async () => ({ bytes: 5, more: false, newest: 0, steady }));
  const wanted = [{ steps: FILM, mark: "1" }];
  expect(await sizes.of(wanted)).toEqual([null]);
  steady = true;
  expect(await sizes.of(wanted)).toEqual([{ bytes: 5, more: false }]);
});

it("counts once until the thing changes, and doesn't hold an answer up for a slow one", async () => {
  const asked: string[] = [];
  let slow: (() => void) | undefined;
  const count = async (_: string, steps: readonly string[]): Promise<Counted | null> => {
    asked.push(steps.join("/"));
    if (steps[0] === "slow") await new Promise<void>((go) => (slow = go));
    return steps[0] === "none" ? null : { bytes: asked.length, more: false, newest: 0, steady: true };
  };
  const sizes = new FrameSizes(home, count);
  const wanted = (mark: string) => [{ steps: ["a"], mark }, { steps: ["slow"], mark: "1" }, { steps: ["none"], mark: "1" }];
  expect(await sizes.of(wanted("1"))).toEqual([{ bytes: 1, more: false }, null, NO_COUNT]);
  await sizes.of(wanted("1"));
  expect(asked).toEqual(["a", "slow", "none"]);
  slow?.();
  expect((await sizes.of(wanted("2")))[1]).not.toBeNull();
  expect(asked).toEqual(["a", "slow", "none", "a"]);
});
