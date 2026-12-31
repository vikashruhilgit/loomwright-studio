// What of the browser is on in the installed app.
import { expect, it, vi } from "vitest";

vi.mock("electron", () => ({}));
const { mayHaveOwnTabs, mayKeepSignIns, mayOpenLocalPages } = await import("./index");

it("pages of this computer and kept sign-ins stay off in the installed app until their own reviews are through", () => {
  expect([mayOpenLocalPages(true), mayOpenLocalPages(false)]).toEqual([false, true]);
  expect([mayKeepSignIns(true, "darwin"), mayKeepSignIns(false, "darwin")]).toEqual([false, true]);
  expect([mayHaveOwnTabs(true, "darwin"), mayHaveOwnTabs(true, "win32")]).toEqual([true, false]);
});
