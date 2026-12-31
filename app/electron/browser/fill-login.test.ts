// What Studio makes of a page's answer (D333). The scripts themselves run on made-up pages in the real app: `e2e/fill-login.spec.ts`.
import { expect, it } from "vitest";
import { fillScript, markScript, LOOK_SCRIPT, mayFill } from "./fill-login";

it("fills only where the form goes to the same site over https", () => {
  const at = (...to: unknown[]) => mayFill(to, "https://login.shop.test");
  expect([at(), at("https://login.shop.test/in"), at("https://www.shop.test/in", "javascript:void(0)")]).toEqual([true, true, true]);
  expect([at("http://login.shop.test/in"), at("https://other.test/"), at("https://shop.test.other.test/"), at(""), at(1), at("https://login.shop.test/", "https://other.test/"), at("data:text/html,x"), at("mailto:a@shop.test")]).toEqual(Array(8).fill(false));
});
it.each([[null], [undefined], [true], ["https://login.shop.test/"], [{ length: 0 }], [Array(51).fill("https://login.shop.test/")]])("takes nothing else for an answer: %j", (answer) => expect(mayFill(answer, "https://login.shop.test")).toBe(false));
it("makes scripts that can be read, whatever is in a login", () => {
  for (const text of ['"', "\\", "`${1}`", "</script>", "\u2028", "é 密码"]) {
    for (const script of [LOOK_SCRIPT, markScript("m"), fillScript("m", "https://shop.test", 1, text, Buffer.from(text))]) expect(() => new Function(script)).not.toThrow();
  }
});
