// The app's half of the browser link (D230): it asks only while a task is on, hears a Stop in the middle of a page, and
// ends the browser when the kernel is gone. The kernel's half is `kernel/test/browser-looking.test.ts`.
import { describe, expect, it, vi } from "vitest";
import type { ApiRequest, ApiResult } from "../../src/api/contract";
import type { StudioBrowser } from "./browser";
import { GIVE_UP, createBrowserLink } from "./kernel-link";

const ok = (body: unknown): ApiResult<unknown> => ({ ok: true, status: 200, body });
const gone: ApiResult<unknown> = { ok: false, status: 0, connection: { state: "unreachable", reason: "connection_failed" } };

function setUp(gets: (ApiResult<unknown> | Promise<ApiResult<unknown>>)[], over: Partial<Record<keyof StudioBrowser, unknown>> = {}) {
  const posts: ApiRequest[] = [];
  let asked = 0;
  const browser = { open: vi.fn(async (address: string) => ({ ok: true, value: { address, title: "", status: 200 } })), stop: vi.fn(), onlySites: vi.fn(), ...over };
  const kernel = {
    request: async (req: ApiRequest): Promise<ApiResult<unknown>> => {
      if (req.method === "POST") {
        posts.push(req);
        return ok({ ok: true });
      }
      return gets[asked++] ?? ok({ on: false });
    },
  };
  return { posts, browser, asked: () => asked, link: createBrowserLink({ kernel, browser: browser as unknown as StudioBrowser, retryMs: 1 }) };
}
const ask = (id: number, action: object, sites: object = { sites: null }): ApiResult<unknown> => ok({ on: true, ask: { id, action, ...sites } });

describe("the browser link", () => {
  it("does what is asked, answers it, and ends the browser when the task is over", async () => {
    const { link, posts, browser, asked } = setUp([ok({ on: true }), ask(4, { do: "open", address: "https://a.example/" })]);
    expect(asked()).toBe(0);
    link.wake();
    link.wake();
    await vi.waitFor(() => expect(browser.stop).toHaveBeenCalledTimes(1));
    expect(posts).toEqual([{ method: "POST", path: "/browser/asks/:id", params: { id: "4" }, body: { result: { ok: true, value: { address: "https://a.example/", title: "", status: 200 } } } }]);
    expect(asked()).toBe(3);
  });

  it("holds the browser to the task's sites before it acts, and to none when the kernel doesn't say", async () => {
    const seen: unknown[] = [];
    const open = { do: "open", address: "https://a.example/" };
    const { link, posts } = setUp([ask(1, open, { sites: ["a.example"] }), ask(2, open), ask(3, open, {})], { onlySites: (sites: unknown) => seen.push(sites), open: async () => (seen.push("open"), { ok: false, reason: "busy" }) });
    link.wake();
    await vi.waitFor(() => expect(posts).toHaveLength(3));
    expect(seen).toEqual([["a.example"], "open", null, "open", [], "open"]);
  });

  it("hears a Stop while a page is loading", async () => {
    const { link, posts, browser } = setUp([ask(1, { do: "open", address: "https://slow.example/" })], { open: () => new Promise(() => undefined) });
    link.wake();
    await vi.waitFor(() => expect(browser.stop).toHaveBeenCalled());
    expect(posts).toEqual([]);
  });

  it("ends the browser when the kernel is gone, and starts again when it is back", async () => {
    const { link, browser, asked } = setUp(Array.from({ length: GIVE_UP }, () => gone));
    link.wake();
    await vi.waitFor(() => expect(browser.stop).toHaveBeenCalledTimes(1));
    expect(asked()).toBe(GIVE_UP);
    await vi.waitFor(() => {
      link.wake();
      expect(asked()).toBeGreaterThan(GIVE_UP);
    });
  });

  it("answers an ask it doesn't know or that throws, without the error's words", async () => {
    const { link, posts } = setUp([ask(1, { do: "press" }), ask(2, { do: "open", address: "x" })], { open: async () => Promise.reject(new Error("page words")) });
    link.wake();
    await vi.waitFor(() => expect(posts).toHaveLength(2));
    expect(posts.map((p) => p.body)).toEqual(Array.from({ length: 2 }, () => ({ result: { ok: false, reason: "not-answering" } })));
  });

  it("keeps a long reading under what the kernel takes, and does nothing after quit", async () => {
    const links = Array.from({ length: 500 }, (_, i) => ({ id: `link-${i}`, text: "x".repeat(200), address: `https://a.example/${"y".repeat(i % 2 === 0 ? 10 : 1_900)}` }));
    const { link, posts, asked } = setUp([ask(1, { do: "read" })], { read: async () => ({ ok: true, value: { address: "", title: "", status: 200, text: "z".repeat(100_000), links, fields: [], cut: false } }) });
    link.wake();
    await vi.waitFor(() => expect(posts).toHaveLength(1));
    const value = (posts[0]?.body as { result: { value: { links: unknown[]; cut: boolean } } }).result.value;
    expect([value.links.length, value.cut]).toEqual([200, true]);
    const before = asked();
    link.stop();
    link.wake();
    expect(asked()).toBe(before);
  });
});
