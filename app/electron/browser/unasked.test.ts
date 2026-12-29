import { expect, it } from "vitest";
import { isPacked, unasked } from "./unasked";

it.each([
  [{ Accept: "*/*", "Service-Worker": "script" }, "worker"],
  [{ "Sec-Purpose": "prefetch" }, "ahead"],
  [{ "sec-purpose": "prefetch;prerender" }, "ahead"],
  [{ Purpose: "prefetch" }, "ahead"],
  [{ Accept: "text/html", "Sec-Fetch-Mode": "navigate" }, undefined],
])("%j is %s", (headers, what) => expect(unasked(headers)).toBe(what));

it("tells a packed page by its type", () => {
  expect(isPacked(["application/signed-exchange;v=b3"])).toBe(true);
  expect(isPacked(["text/html", "application/pdf"])).toBe(false);
});
