// The floating window's bridge (D323): three calls, and nothing else on its page.
import { expect, it, vi } from "vitest";

const electron = vi.hoisted(() => ({ exposed: [] as [string, Record<string, (...args: unknown[]) => unknown>][], invoked: [] as unknown[][], listeners: new Map<string, (event: unknown, value: unknown) => void>() }));
vi.mock("electron", () => ({
  contextBridge: { exposeInMainWorld: (key: string, value: never) => void electron.exposed.push([key, value]) },
  ipcRenderer: {
    invoke: async (...args: unknown[]) => void electron.invoked.push(args),
    on: (channel: string, l: (event: unknown, value: unknown) => void) => void electron.listeners.set(channel, l),
    removeListener: (channel: string) => void electron.listeners.delete(channel),
  },
}));

it("has only what to draw, a press and a drag", async () => {
  await import("./floating-preload");
  expect(electron.exposed.map(([key, value]) => [key, Object.keys(value).sort()])).toEqual([["floating", ["drag", "onView", "press"]]]);
  const page = electron.exposed[0]![1];
  page.press?.("mute", "more");
  page.drag?.("start", { x: 1 });
  expect(electron.invoked).toEqual([["studio:floating-window:press", "mute"], ["studio:floating-window:drag", "start"]]);
  const heard = vi.fn();
  const off = page.onView?.(heard) as () => void;
  electron.listeners.get("studio:floating-window:view")?.({ sender: "never" }, { state: "muted" });
  expect(heard.mock.calls).toEqual([[{ state: "muted" }]]);
  off();
  expect(electron.listeners.size).toBe(0);
});
