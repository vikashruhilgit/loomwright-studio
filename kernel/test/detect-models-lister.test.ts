// sdkModelLister's temp folder is removed however the SDK fails, a synchronous throw from query() included
// (review of #529). The SDK is mocked here; this file is the only one that loads the real lister.
import { existsSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@anthropic-ai/claude-agent-sdk", () => ({
  query: () => {
    throw new Error("query refused to start");
  },
}));

const { sdkModelLister } = await import("../src/detect/models.js");

describe("sdkModelLister", () => {
  let dir: string;
  let saved: string | undefined;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "lister-test-"));
    saved = process.env.TMPDIR;
    process.env.TMPDIR = dir;
  });
  afterEach(() => {
    if (saved === undefined) delete process.env.TMPDIR;
    else process.env.TMPDIR = saved;
    rmSync(dir, { recursive: true, force: true });
  });

  it("removes its temp folder when query() throws before the session starts", async () => {
    await expect(sdkModelLister({})).rejects.toThrow("query refused to start");
    expect(existsSync(dir)).toBe(true);
    expect(readdirSync(dir).filter((n) => n.startsWith("studio-models-"))).toEqual([]);
  });
});
