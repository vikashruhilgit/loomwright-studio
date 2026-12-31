import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { IN_USE_MS, replaceFile, writeAtomically } from "./write-atomically";

const refused = (code: string): Error => Object.assign(new Error(code), { code });

describe("replacing a file", () => {
  it("is tried again when Windows refuses it for a moment", async () => {
    const move = vi.fn().mockRejectedValueOnce(refused("EPERM")).mockRejectedValueOnce(refused("EACCES")).mockRejectedValueOnce(refused("EBUSY")).mockResolvedValue(undefined);
    await replaceFile("a", "b", { windows: true, move, wait: async () => undefined });
    expect(move).toHaveBeenCalledTimes(4);
  });

  it("fails after a while, with Windows' own word", async () => {
    let waited = 0;
    const move = vi.fn().mockRejectedValue(refused("EPERM"));
    await expect(replaceFile("a", "b", { windows: true, move, wait: async (ms) => (waited += ms) })).rejects.toThrow("EPERM");
    expect(waited).toBeGreaterThanOrEqual(IN_USE_MS);
    expect(waited).toBeLessThan(IN_USE_MS + 1000);
  });

  it.each([
    ["for another reason", true, "ENOSPC"],
    ["on the Mac", false, "EPERM"],
  ])("fails at once %s", async (_when, windows, code) => {
    const move = vi.fn().mockRejectedValue(refused(code));
    await expect(replaceFile("a", "b", { windows, move, wait: async () => undefined })).rejects.toThrow(code);
    expect(move).toHaveBeenCalledOnce();
  });

  it("leaves the new text and no other file", async () => {
    const dir = mkdtempSync(join(tmpdir(), "write-"));
    await writeAtomically(join(dir, "f"), "one");
    await writeAtomically(join(dir, "f"), "two", { flush: true });
    expect([readdirSync(dir), readFileSync(join(dir, "f"), "utf8")]).toEqual([["f"], "two"]);
    rmSync(dir, { recursive: true });
  });
});
