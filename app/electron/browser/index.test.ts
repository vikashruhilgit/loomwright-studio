// What of the browser is on in the installed app, and that the switch for pages of this computer is used.
import { expect, it, vi } from "vitest";
import type { OwnerBrowserOptions } from "./owner-browser";

vi.mock("electron", () => ({}));
const made = vi.hoisted(() => [] as unknown[]);
vi.mock("./owner-browser", async (original) => ({ ...(await original<typeof import("./owner-browser")>()), createOwnerBrowser: (options: unknown) => (made.push(options), {}) }));
const { mayHaveOwnTabs, mayKeepSignIns, mayOpenLocalPages, setUpOwnerBrowser } = await import("./index");

it("in the installed app pages of this computer are on, but on Windows, and kept sign-ins stay off until their own review is through", () => {
  expect([mayOpenLocalPages(true, "darwin"), mayOpenLocalPages(true, "linux"), mayOpenLocalPages(true, "win32"), mayOpenLocalPages(false, "win32")]).toEqual([true, true, false, true]);
  expect([mayKeepSignIns(true, "darwin"), mayKeepSignIns(false, "darwin")]).toEqual([false, true]);
  expect([mayHaveOwnTabs(true, "darwin"), mayHaveOwnTabs(true, "win32")]).toEqual([true, false]);
});

it("the installed app's tabs get nothing that reads, saves or fills in a login", () => {
  const { platform } = process;
  try {
    Object.defineProperty(process, "platform", { value: "darwin" });
    for (const isPackaged of [true, false]) {
      setUpOwnerBrowser({}, isPackaged, {} as never, () => undefined, async () => ({ state: "found", port: 4317, also: [] }));
      const { hasLogin, mayRead, wantsLogin, mayAsk } = made.at(-1) as OwnerBrowserOptions;
      expect([hasLogin, mayRead, wantsLogin, mayAsk].map((one) => one === undefined)).toEqual(Array(4).fill(isPackaged));
    }
  } finally {
    Object.defineProperty(process, "platform", { value: platform });
  }
});

it("the installed app's tabs know the kernel's ports too, but on Windows, where they get no way to open one", async () => {
  const setUp = (isPackaged: boolean): OwnerBrowserOptions => {
    setUpOwnerBrowser({}, isPackaged, {} as never, () => undefined, async () => ({ state: "found", port: 4317, also: [47253] }));
    return made.at(-1) as OwnerBrowserOptions;
  };
  const { platform } = process;
  try {
    for (const [on, isPackaged, opens] of [["darwin", true, true], ["linux", true, true], ["win32", true, false], ["win32", false, true]] as const) {
      Object.defineProperty(process, "platform", { value: on });
      const ports = await setUp(isPackaged).studiosPorts?.();
      expect([ports?.has(4317), ports?.has(47253), ports?.has(5173)]).toEqual(opens ? [true, true, false] : [undefined, undefined, undefined]);
    }
  } finally {
    Object.defineProperty(process, "platform", { value: platform });
  }
});
