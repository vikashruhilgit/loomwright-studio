import { mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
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

  /** Windows' rule, played with real files: a file in `open` can be moved away, but not replaced. */
  const played = (open: Set<string>, holds = false) => async (from: string, to: string): Promise<void> => {
    if (open.has(to) || (holds && open.has(from))) throw refused("EPERM");
    renameSync(from, to);
    if (open.delete(from)) open.add(to);
  };

  it("moves the old one aside when it is never let go, and leaves nothing behind", async () => {
    const dir = mkdtempSync(join(tmpdir(), "write-"));
    const [from, to] = [join(dir, "new"), join(dir, "door")];
    const wait = vi.fn(async () => undefined);
    for (const aside of [false, true]) {
      writeFileSync(from, "new");
      writeFileSync(to, "old");
      const going = replaceFile(from, to, { windows: true, move: played(new Set([to])), wait }, aside);
      if (!aside) await expect(going).rejects.toThrow("EPERM");
      else {
        wait.mockClear();
        await going;
      }
    }
    expect(wait).not.toHaveBeenCalled();
    expect([readdirSync(dir), readFileSync(to, "utf8")]).toEqual([["door"], "new"]);
    rmSync(dir, { recursive: true });
  });

  it("waits for a program that doesn't let it be moved either", async () => {
    const dir = mkdtempSync(join(tmpdir(), "write-"));
    const [from, to] = [join(dir, "new"), join(dir, "door")];
    writeFileSync(from, "new");
    writeFileSync(to, "old");
    const open = new Set([to]);
    let waits = 0;
    await replaceFile(from, to, { windows: true, move: played(open, true), wait: async () => void (++waits === 5 && open.clear()) }, true);
    expect(waits).toBe(5);
    expect([readdirSync(dir), readFileSync(to, "utf8")]).toEqual([["door"], "new"]);
    rmSync(dir, { recursive: true });
  });

  it("leaves the new text and no other file", async () => {
    const dir = mkdtempSync(join(tmpdir(), "write-"));
    await writeAtomically(join(dir, "f"), "one");
    await writeAtomically(join(dir, "f"), "two", { flush: true });
    expect([readdirSync(dir), readFileSync(join(dir, "f"), "utf8")]).toEqual([["f"], "two"]);
    rmSync(dir, { recursive: true });
  });
});
