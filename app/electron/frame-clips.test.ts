// D345: the address a clip plays from, over a stand-in kernel. The real player is tried in `e2e/frame-clip.spec.ts`.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { ApiResult } from "../src/api/contract";
import { clipAddress } from "../src/api/contract";
import { allowClipAddress, serveClips } from "./frame-clips";

const KEY = "ab".repeat(16);
const FILE = Buffer.from(Array.from({ length: 100 }, (_, i) => i));
const BLOCK = 30;
type Part = (key: string, from: number) => Promise<ApiResult<unknown>>;
const ok = (body: unknown): ApiResult<unknown> => ({ ok: true, status: 200, body });
/** As the kernel does it: from that byte to the end of its block. */
const part: Part = async (_key, from) => (from >= FILE.length ? { ok: false, status: 404, body: { error: "clip_not_shown" } } : ok({ type: "video/mp4", size: FILE.length, data: FILE.subarray(from, Math.min(FILE.length, (Math.floor(from / BLOCK) + 1) * BLOCK)).toString("base64") }));

function served(kernel: Part = part) {
  const asked: number[] = [];
  const logged: string[] = [];
  let handler: ((request: Request) => Response | Promise<Response>) | undefined;
  serveClips({ handle: (_scheme: string, answer: typeof handler) => void (handler = answer) } as never, { clipPart: (key, from) => (asked.push(from), kernel(key, from)) }, (line) => void logged.push(line));
  const get = async (range?: string, url = clipAddress(KEY), method = "GET"): Promise<Response> => (handler as NonNullable<typeof handler>)(new Request(url, { method, ...(range === undefined ? {} : { headers: { Range: range } }) }));
  return { get, asked, logged };
}
const bytes = async (r: Response): Promise<number[]> => [...new Uint8Array(await r.arrayBuffer())];
const all = [...FILE];

describe("the address of a clip", () => {
  it("gives the whole file, piece by piece, and asks for no piece the player doesn't take", async () => {
    const { get, asked } = served();
    const r = await get();
    expect([r.status, r.headers.get("content-type"), r.headers.get("content-length"), r.headers.get("accept-ranges"), r.headers.get("content-range")]).toEqual([200, "video/mp4", "100", "bytes", null]);
    await new Promise((done) => setTimeout(done, 10));
    expect(asked).toEqual([0]);
    expect(await bytes(r)).toEqual(all);
    expect(asked).toEqual([0, 30, 60, 90]);
  });

  it("gives the part a player jumps to", async () => {
    for (const [range, from, to] of [["bytes=0-", 0, 99], ["bytes=45-", 45, 99], ["bytes=10-12", 10, 12], ["bytes=25-65", 25, 65], ["bytes=90-900", 90, 99], ["bytes=-7", 93, 99], ["bytes=-900", 0, 99], ["bytes=99-", 99, 99]] as const) {
      const r = await served().get(range);
      expect([r.status, r.headers.get("content-range"), r.headers.get("content-length")]).toEqual([206, `bytes ${from}-${to}/100`, String(to - from + 1)]);
      expect(await bytes(r)).toEqual(all.slice(from, to + 1));
    }
  });

  it("refuses a part that can't be", async () => {
    for (const [range, status] of [["bytes=100-", 404], ["bytes=5-4", 416], ["bytes=-0", 416], ["bytes=-", 400], ["bytes=1-2,4-5", 400], ["items=1-2", 400]] as const) expect((await served().get(range)).status).toBe(status);
  });

  it("asks the kernel for a key it could have made, and for nothing else", async () => {
    const { get, asked } = served();
    for (const url of [`frame-clip://clip/${KEY}x`, "frame-clip://clip/", "frame-clip://clip/../api.json", `frame-clip://clip/${KEY}/part`, `frame-clip://clip/${KEY}?from=1`, `frame-clip://other/${KEY}`, `frame-clip://clip/${KEY.toUpperCase()}`]) expect((await get(undefined, url)).status).toBe(404);
    expect((await get(undefined, undefined, "POST")).status).toBe(404);
    expect(asked).toEqual([]);
  });

  it("says no when the kernel does, isn't there, or answers something else", async () => {
    const answers: readonly (readonly [ApiResult<unknown>, number])[] = [
      [{ ok: false, status: 404, body: { error: "clip_not_listed" } }, 404],
      [{ ok: false, status: 0, connection: { state: "unreachable", reason: "timeout" } }, 503],
      [ok({ type: "text/html", size: 3, data: "AAAA" }), 502],
      [ok({ type: "video/mp4", size: 2, data: "AAAA" }), 502],
      [ok({ type: "video/mp4", size: 3, data: "" }), 502],
      [ok(null), 502],
    ];
    for (const [answer, status] of answers) expect((await served(async () => answer).get()).status).toBe(status);
    expect((await served(() => Promise.reject(new Error("boom"))).get()).status).toBe(500);
  });

  it("breaks off when the file changes while it plays", async () => {
    for (const later of [{ ok: false, status: 404, body: { error: "clip_not_shown" } } as const, ok({ type: "video/mp4", size: 101, data: "AAAA" })]) {
      const { get, logged } = served(async (key, from) => (from < BLOCK ? part(key, from) : later));
      await expect((await get()).arrayBuffer()).rejects.toThrow();
      expect(logged).toEqual(["a clip stopped in the middle: its file isn't the one it was"]);
    }
  });

  it("may stream, and can't be fetched, trusted like https or passed over by a page's rules", () => {
    const told: unknown[] = [];
    allowClipAddress({ registerSchemesAsPrivileged: (schemes) => void told.push(...schemes) });
    expect(told).toEqual([{ scheme: "frame-clip", privileges: { standard: true, stream: true } }]);
  });

  it("is one more thing the main page may play from, and no other page may", () => {
    const rules = (page: string): string | undefined => /content="(default-src[^"]*)"/.exec(readFileSync(join(import.meta.dirname, "..", page), "utf8"))?.[1];
    expect(rules("index.html")).toBe("default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; font-src 'self'; media-src frame-clip:; connect-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'");
    for (const page of ["find.html", "floating.html"]) expect(rules(page)).not.toContain("media-src");
  });
});
