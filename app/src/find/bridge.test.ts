// @vitest-environment jsdom
// The box's bridge (D315). Electron refuses a name that a page's window already has, and then the box stays empty.
import { expect, it, vi } from "vitest";
import { FIND_BRIDGE } from "./bridge";

const electron = vi.hoisted(() => ({ exposed: [] as [string, object][], sent: [] as unknown[] }));
vi.mock("electron", () => ({
  contextBridge: { exposeInMainWorld: (name: string, value: object) => electron.exposed.push([name, value]) },
  ipcRenderer: { send: (...args: unknown[]) => electron.sent.push(args), on: () => undefined, off: () => undefined },
}));

it("has a name that no page's window has, and only two calls", async () => {
  await import("../../electron/find-preload");
  expect(electron.exposed.map(([name, value]) => [name, Object.keys(value)])).toEqual([[FIND_BRIDGE, ["act", "onState"]]]);
  expect(FIND_BRIDGE in window).toBe(false);
  // jsdom lacks this one, and every browser has it.
  expect(FIND_BRIDGE).not.toBe("find");
});
