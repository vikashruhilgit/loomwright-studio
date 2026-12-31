import { describe, expect, it } from "vitest";
import { refuseAddress } from "./addresses";
import { placeIn } from "./place-in";
import { addressFor } from "./typed";

describe("what the owner typed", () => {
  it.each([
    ["tidewater.example", "https://tidewater.example"],
    ["  tidewater.example/news?a=1 ", "https://tidewater.example/news?a=1"],
    ["tidewater.example:8443/x", "https://tidewater.example:8443/x"],
    ["http://tidewater.example", "http://tidewater.example"],
    ["HTTPS://tidewater.example", "HTTPS://tidewater.example"],
    ["203.0.113.9", "https://203.0.113.9"],
    ["tidewater.example/@me", "https://tidewater.example/@me"],
    ["bücher.example", "https://bücher.example"],
  ])("%s is an address", (typed, address) => expect(addressFor(typed, "duckduckgo")).toBe(address));

  it.each(["winter boats", "boats", "what is 3.5", "16:9", "42", "3.5", "3.5 litres", "4.5/10", "4.5.", "4.5./10", "4.5\\10", "2135551234", "mail me@tidewater.example now", "what is https://tidewater.example/@name about", "24/7", "9/11", "1.5?x", "me@tidewater.example", "define: skerry", "c++ & c#", "a.b c.d"])("%s is searched for", (typed) =>
    expect(addressFor(typed, "duckduckgo")).toBe(`https://duckduckgo.com/?q=${encodeURIComponent(typed)}`),
  );

  it.each(["localhost", "localhost:3000", "127.0.0.1:8080", "127.1", "::1", "::1/x", "me:secret@tidewater.example now", "curl https://me:secret@tidewater.example", "/Users/someone/tax.pdf", "~/tax.pdf", "C:\\Users\\someone", "C:/Users/someone", "\\\\server\\share", "2130706433/x", "me:se cret@tidewater.example", "127.1:8080", "2130706433:3000", "[::1]:3000", "192.168.1.1", "2130706433.localhost", "file:///etc/passwd", "javascript:alert(1)", "me:secret@tidewater.example", "me:secret@tidewater.example/in", "me:p@ss@tidewater.example", "me:p/ss@tidewater.example", "me:secret@tidewater.example/@me", "data:text/html,x", "about:blank", "ftp://tidewater.example"])(
    "%s is never sent to a search engine, and is refused",
    (typed) => {
      const address = addressFor(typed, "duckduckgo") ?? "";
      expect(address).not.toContain("duckduckgo");
      expect(refuseAddress(address)).toBeDefined();
    },
  );

  it("a name of the owner's own network with its port isn't searched for either", () => expect(addressFor("nas:5000/files", "google")).toBe("https://nas:5000/files"));

  it.each([
    ["duckduckgo", "https://duckduckgo.com/?q="],
    ["google", "https://www.google.com/search?q="],
    ["bing", "https://www.bing.com/search?q="],
    ["brave", "https://search.brave.com/search?q="],
    ["ecosia", "https://www.ecosia.org/search?q="],
  ] as const)("words go to %s when the owner chose it, and an address never does", (engine, page) => {
    expect(addressFor("tide & wind?", engine)).toBe(`${page}tide%20%26%20wind%3F`);
    expect(addressFor("localhost:4317", engine)).toBe("http://localhost:4317");
  });
  it.each([["localhost", "http://localhost"], ["localhost:5173/a", "http://localhost:5173/a"], ["127.0.0.1:8080", "http://127.0.0.1:8080"], ["127.1:8080", "http://127.1:8080"], ["::1", "http://[::1]"], ["[::1]:3000", "http://[::1]:3000"], ["https://localhost:5173", "https://localhost:5173"], ["app.localhost:3000", "https://app.localhost:3000"], ["192.168.1.1", "https://192.168.1.1"]])(
    "%s on this computer goes without encryption, unless the owner says so",
    (typed, address) => expect(addressFor(typed, "duckduckgo")).toBe(address),
  );
  it("nothing opens nothing", () => expect(addressFor("  ", "google")).toBeUndefined());
});

describe("the page's place in the window", () => {
  const size = { width: 1000, height: 600 };
  it("follows the zoom and is cut to the window", () => {
    expect(placeIn({ x: 100, y: 40, width: 500, height: 300 }, 1.5, size)).toEqual({ x: 150, y: 60, width: 750, height: 450 });
    expect(placeIn({ x: -20, y: 40, width: 5_000, height: 5_000 }, 1, size)).toEqual({ x: 0, y: 40, width: 1000, height: 560 });
  });
  it.each([null, 3, {}, { x: 0, y: 0, width: Number.NaN, height: 1 }, { x: 0, y: 0, width: "9", height: 1 }, { x: 1000, y: 0, width: 5, height: 5 }, { x: 0, y: 0, width: -5, height: 5 }])("%j is no place", (place) =>
    expect(placeIn(place, 1, size)).toBeUndefined(),
  );
});
