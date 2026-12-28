// The two things a packaged Studio depends on: the test seam is shut whatever the environment says, and the site
// rules are always asked.
import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanPlace, cleanReading, cleanSearch, CAPS } from "./page-reader";
import type { BrowserEvent } from "./types";
import { BROWSER_TEST_ENV, BROWSER_TEST_HANDLE, browserTestSeam } from "./test-seam";

/** Any use of Electron would mean something had started. */
const touched = vi.hoisted(() => ({ names: [] as string[] }));
vi.mock("electron", () => {
  const part = (name: string): unknown => new Proxy(function () {}, { get: (_t, key) => (touched.names.push(`${name}.${String(key)}`), undefined), construct: () => (touched.names.push(name), {}) });
  return { BaseWindow: part("BaseWindow"), WebContentsView: part("WebContentsView"), app: part("app"), session: part("session") };
});
/** No lookup leaves this machine: LinkedIn "resolves" to a public address and every other name to nothing. */
vi.mock("node:dns/promises", () => ({ lookup: async (host: string) => (host.endsWith("linkedin.com") ? [{ address: "8.8.8.8", family: 4 }] : Promise.reject(new Error("ENOTFOUND"))) }));
const { setUpBrowser } = await import("./index");

const env = { [BROWSER_TEST_ENV]: JSON.stringify({ hosts: { "site.test": 1234, "real.example": 1234 }, allow: ["site.test"] }) };
const held = globalThis as Record<string, unknown>;
afterEach(() => void delete held[BROWSER_TEST_HANDLE]);

describe("a packaged Studio", () => {
  it("has no test seam: no local port, no stand-in check, no handle", async () => {
    expect(browserTestSeam(env, true)).toBeUndefined();
    const browser = setUpBrowser(env, true);
    expect(held[BROWSER_TEST_HANDLE]).toBeUndefined();
    expect((await browser.open("http://site.test/")).ok).toBe(false);
    expect(await browser.open("http://127.0.0.1:1234/")).toMatchObject({ ok: false, reason: "private-address" });
  });
  it("asks the real site rules, and starts nothing by being set up or refusing", async () => {
    const browser = setUpBrowser({}, true);
    const events: BrowserEvent[] = [];
    browser.onEvent((event) => events.push(event));
    const site = { verdict: "forbidden", by: "list", source: "https://www.linkedin.com/help/linkedin/answer/a1341387" };
    expect(await browser.open("https://www.linkedin.com/in/someone")).toMatchObject({ ok: false, reason: "site-not-allowed", message: expect.stringContaining("LinkedIn"), site });
    expect(events).toMatchObject([{ kind: "refused", reason: "site-not-allowed", site }]);
    browser.stop();
    expect(browser.state()).toEqual({ open: false, shown: false });
    expect(touched.names).toEqual([]);
  });
});

describe("an unpackaged run", () => {
  it("has the seam only when asked, and only for made-up names", () => {
    expect(browserTestSeam({}, false)).toBeUndefined();
    const seam = browserTestSeam(env, false);
    expect([seam?.testPort("site.test"), seam?.testPort("real.example"), seam?.testPort("127.0.0.1")]).toEqual([1234, undefined, undefined]);
    setUpBrowser(env, false);
    expect(held[BROWSER_TEST_HANDLE]).toBeDefined();
  });
});

describe("what the page's process answers", () => {
  it("is kept only where it has the right shape, and cut to size", () => {
    const read = cleanReading({ title: 5, text: "x".repeat(CAPS.text + 5), links: [{ address: "javascript:1" }, null, { address: "https://a.example/", text: "y".repeat(999), id: "mine" }], fields: "no", extra: 1 });
    expect(read).toEqual({ address: "", title: "", text: "x".repeat(CAPS.text), links: [{ id: "link-1", text: "y".repeat(CAPS.label), address: "https://a.example/" }], fields: [], cut: false });
    for (const odd of [undefined, null, "text", []]) expect([cleanReading(odd), cleanPlace(odd)]).toEqual([undefined, undefined]);
  });
});

it("no file of the browser writes a log line", () => {
  const dir = fileURLToPath(new URL(".", import.meta.url));
  const files = readdirSync(dir).filter((name) => name.endsWith(".ts") && !name.endsWith(".test.ts"));
  expect(files.length).toBeGreaterThan(5);
  for (const name of files) expect(readFileSync(`${dir}/${name}`, "utf8"), name).not.toMatch(/console\.|process\.std/);
});

it("can't send a search to another site or another kind of address", () => {
  const from = (address: unknown): string | undefined => cleanSearch({ address }, "https://a.example/x");
  expect(from("https://a.example/find?q=1")).toBe("https://a.example/find?q=1");
  for (const bad of ["https://b.example/", "https://a.example.b.example/", "javascript:1", "", `https://a.example/${"x".repeat(CAPS.address)}`]) expect(from(bad)).toBe("");
  expect(from(5)).toBeUndefined();
});
