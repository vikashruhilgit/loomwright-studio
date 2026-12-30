// D312: a link that can't open says so, in the same line everywhere.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import type { StudioBridge } from "../api/contract";
import { menubarActions } from "../screens/menubar/MenubarHost";
import { NOT_OPENED, openLink } from "./open-link";

const told = () => menubarActions.getSnapshot().toasts.map(({ title, body }) => ({ title, body }));
afterEach(() => {
  for (const { id } of menubarActions.getSnapshot().toasts) menubarActions.dismiss(id);
});

it("says once which site didn't open, and nothing when it did", async () => {
  await openLink({ openExternal: async () => true } as unknown as StudioBridge, "https://github.com/octo/site/pull/1");
  expect(told()).toEqual([]);
  const refused = { openExternal: async () => false } as unknown as StudioBridge;
  await openLink(refused, "https://github.com/octo/site/pull/1");
  await openLink(refused, "https://github.com/octo/site/pull/2");
  expect(told()).toEqual([{ title: NOT_OPENED, body: "Studio couldn't open github.com in your browser." }]);
  await openLink({} as StudioBridge, "not an address");
  expect(told()).toEqual([{ title: NOT_OPENED, body: "Studio couldn't open the page in your browser." }]);
});

it("no screen opens a page without looking at the answer", () => {
  const src = join(import.meta.dirname, "..");
  const silent = readdirSync(src, { recursive: true, encoding: "utf8" })
    .filter((file) => /\.tsx?$/.test(file) && !file.includes(".test."))
    .filter((file) => readFileSync(join(src, file), "utf8").split("\n").some((line) => /void (?:openExternalUrl|\S*\.openExternal\??\.?)\(/.test(line) && !line.includes(".then(")));
  expect(silent).toEqual([]);
});
