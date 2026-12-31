// What of the browser is on in the installed app, and that the switch for pages of this computer is used.
import { expect, it, vi } from "vitest";
import type { OwnerBrowserOptions } from "./owner-browser";

vi.mock("electron", () => ({}));
const made = vi.hoisted(() => [] as unknown[]);
vi.mock("./owner-browser", async (original) => ({ ...(await original<typeof import("./owner-browser")>()), createOwnerBrowser: (options: unknown) => (made.push(options), {}) }));
const { mayHaveOwnTabs, mayKeepSignIns, mayOpenLocalPages, setUpOwnerBrowser } = await import("./index");

it("pages of this computer and kept sign-ins stay off in the installed app until their own reviews are through", () => {
  expect([mayOpenLocalPages(true), mayOpenLocalPages(false)]).toEqual([false, true]);
  expect([mayKeepSignIns(true, "darwin"), mayKeepSignIns(false, "darwin")]).toEqual([false, true]);
  expect([mayHaveOwnTabs(true, "darwin"), mayHaveOwnTabs(true, "win32")]).toEqual([true, false]);
});

it("the installed app's tabs get no way to open one, and any other's know the kernel's ports", async () => {
  const setUp = (isPackaged: boolean): OwnerBrowserOptions => {
    setUpOwnerBrowser({}, isPackaged, {} as never, () => undefined, async () => ({ state: "found", port: 4317, also: [47253] }));
    return made.at(-1) as OwnerBrowserOptions;
  };
  expect(setUp(true).studiosPorts).toBeUndefined();
  const ports = await setUp(false).studiosPorts?.();
  expect([ports?.has(4317), ports?.has(47253), ports?.has(5173)]).toEqual([true, true, false]);
});
