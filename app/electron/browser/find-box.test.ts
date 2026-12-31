// The view of Find's box (D315): how it is locked, what it hears, and where it lies. When it is open is `owner-browser.test.ts`'s.
import { describe, expect, it, vi } from "vitest";
import type { StudioWindow } from "../studio-window";

const made = vi.hoisted(() => ({ options: undefined as unknown, on: new Map<string, (...args: unknown[]) => unknown>(), sent: [] as unknown[], opens: undefined as unknown, zoom: 1, at: undefined as unknown, closed: false }));
vi.mock("electron", () => ({
  WebContentsView: class {
    readonly webContents = {
      ipc: { on: (name: string, hear: (...args: unknown[]) => unknown) => made.on.set(name, hear) },
      on: (name: string, hear: (...args: unknown[]) => unknown) => made.on.set(name, hear),
      setWindowOpenHandler: (handler: () => unknown) => (made.opens = handler()),
      send: (...args: unknown[]) => made.sent.push(args),
      getZoomFactor: () => made.zoom,
      setZoomFactor: (zoom: number) => (made.zoom = zoom),
      isDestroyed: () => made.closed,
      focus: () => undefined,
      close: () => (made.closed = true),
    };
    constructor(options: unknown) { made.options = options; }
    setBackgroundColor(): void {}
    setBounds(at: unknown): void { made.at = at; }
  },
}));
const { createFindBox, findPlace } = await import("./find-box");

describe("Find's box", () => {
  it("is locked as Studio's window is, hears its own page alone, and is told again what it was too young to hear", () => {
    const views: unknown[] = ["page", "studio"];
    const window = { isDestroyed: () => false, contentView: { addChildView: (view: unknown, at = views.length) => void views.splice(at, 0, view), removeChildView: (view: unknown) => void views.splice(views.indexOf(view), 1) } };
    const acts: unknown[] = [];
    const box = createFindBox("/its/preload.cjs", () => undefined, () => undefined)(window as unknown as StudioWindow, { act: (raw) => acts.push(raw), key: () => undefined, focused: () => undefined, pressed: () => undefined, gone: () => undefined });
    expect(made.options).toEqual({ webPreferences: { preload: "/its/preload.cjs", contextIsolation: true, nodeIntegration: false, sandbox: true, webSecurity: true, spellcheck: false } });
    expect(made.opens).toEqual({ action: "deny" });
    let stopped = false;
    made.on.get("will-navigate")?.({ preventDefault: () => (stopped = true) });
    expect(stopped).toBe(true);
    box.tell({ asked: 1, over: "", search: 1 });
    made.on.get("studio:find:ready")?.({});
    expect(made.sent).toEqual([1, 2].map(() => ["studio:find:state", { asked: 1, over: "", search: 1 }]));
    made.on.get("studio:find:act")?.({}, { do: "end" });
    expect(acts).toEqual([{ do: "end" }]);
    box.put({ x: 1, y: 2, width: 3, height: 4 }, 1.5, 1, false);
    expect([views.length, views[0], views[2], made.zoom, made.at]).toEqual([3, "page", "studio", 1.5, { x: 1, y: 2, width: 3, height: 4 }]);
    box.hide();
    box.hide();
    expect(views).toEqual(["page", "studio"]);
    box.end();
    box.tell({ asked: 2, over: "", search: 1 });
    expect(made.sent).toHaveLength(2);
  });

  it("stays clear of a match that the page still has to scroll up to, wherever that will be", () => {
    const page = { x: 200, y: 40, width: 800, height: 600 };
    const usual = { x: 732, y: 44, width: 260, height: 32 };
    const above = (x: number, wide = page): unknown => findPlace(wide, 1_000, 1, { x, y: -2_600, width: 40, height: 20 });
    expect([above(300), above(900)]).toEqual([usual, { ...usual, x: 632 }]);
    // No room beside it: at the bottom, where a match above never comes to lie.
    expect(above(900, { ...page, x: 700, width: 300 })).toEqual({ ...usual, y: 600 });
  });

  it("has room in the smallest window, and stays where it was if nothing else is free", () => {
    const page = { x: 0, y: 40, width: 200, height: 80 };
    expect(findPlace(page, 200, 1)).toEqual({ x: 8, y: 44, width: 184, height: 32 });
    expect(findPlace(page, 200, 1, { x: 100, y: 60, width: 40, height: 20 })).toEqual({ x: 8, y: 44, width: 184, height: 32 });
  });
});
