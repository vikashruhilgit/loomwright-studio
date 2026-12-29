import { expect, it } from "vitest";
import { unasked } from "./unasked";

it.each([
  [{ Accept: "*/*", "Service-Worker": "script" }, "worker"],
  [{ "Sec-Purpose": "prefetch" }, "ahead"],
  [{ "sec-purpose": "prefetch;prerender" }, "ahead"],
  [{ Purpose: "prefetch" }, "ahead"],
  [{ Accept: "text/html", "Sec-Fetch-Mode": "navigate" }, undefined],
])("%j is %s", (headers, what) => expect(unasked(headers)).toBe(what));
