// The two kinds of Studio's window: the plain one, and the one whose drawing lies above a browser task's page.
import { EventEmitter } from "node:events";
import { beforeEach, describe, expect, it, vi } from "vitest";

const made = vi.hoisted(() => ({ plain: [] as unknown[], base: [] as unknown[], views: [] as { options: unknown; bounds?: unknown; ground?: string }[] }));
vi.mock("electron", async () => {
  const { EventEmitter: Emitter } = await import("node:events");
  const contents = () => Object.assign(new Emitter(), { focus: vi.fn(), close: vi.fn() });
  class BaseWindow extends Emitter {
    size = { x: 5, y: 5, width: 1180, height: 760 };
    gone = false;
    readonly contentView = { children: [] as unknown[], addChildView(view: unknown): void { this.children.push(view); } };
    constructor(options: unknown) {
      super();
      made.base.push(options);
    }
    getContentBounds = () => this.size;
    isDestroyed = () => this.gone;
  }
  class BrowserWindow extends Emitter {
    readonly webContents = contents();
    constructor(options: unknown) {
      super();
      made.plain.push(options);
    }
  }
  class WebContentsView {
    readonly webContents = contents();
    readonly record: (typeof made.views)[number];
    constructor(options: unknown) {
      made.views.push((this.record = { options }));
    }
    setBounds = (bounds: unknown): void => void (this.record.bounds = bounds);
    setBackgroundColor = (ground: string): void => void (this.record.ground = ground);
  }
  return { BaseWindow, BrowserWindow, WebContentsView };
});
const { createStudioWindow } = await import("./studio-window");

const webPreferences = { preload: "/p", contextIsolation: true, nodeIntegration: false, sandbox: true };
const OPTIONS = { width: 1180, titleBarStyle: "hiddenInset" as const, webPreferences };
beforeEach(() => void (made.plain.length = made.base.length = made.views.length = 0));

describe("Studio's window", () => {
  it("is a plain one where the page can't be shown, and says when it has something to show", () => {
    const drawn = vi.fn();
    const window = createStudioWindow(OPTIONS, false, drawn);
    expect(made).toEqual({ plain: [OPTIONS], base: [], views: [] });
    window.emit("ready-to-show");
    expect(drawn).toHaveBeenCalledOnce();
  });

  it("holds Studio in a see-through view with the same locks, which fills it at every size", () => {
    const drawn = vi.fn();
    const window = createStudioWindow(OPTIONS, true, drawn);
    expect(made.plain).toEqual([]);
    expect(made.base).toEqual([{ width: 1180, titleBarStyle: "hiddenInset" }]);
    expect(made.views).toEqual([{ options: { webPreferences }, ground: "#00000000", bounds: { x: 0, y: 0, width: 1180, height: 760 } }]);
    (window as unknown as { size: object }).size = { x: 0, y: 0, width: 900, height: 560 };
    window.emit("resize");
    expect(made.views[0]?.bounds).toEqual({ x: 0, y: 0, width: 900, height: 560 });
    const contents = window.webContents as unknown as EventEmitter;
    contents.emit("did-finish-load");
    contents.emit("did-finish-load");
    expect(drawn).toHaveBeenCalledOnce();
  });

  it("gives Studio the keyboard with the window, and ends its contents with it", () => {
    const drawn = vi.fn();
    const window = createStudioWindow(OPTIONS, true, drawn);
    window.emit("focus");
    expect(window.webContents.focus).toHaveBeenCalledOnce();
    expect(window.webContents.close).not.toHaveBeenCalled();
    (window as unknown as { gone: boolean }).gone = true;
    window.emit("closed");
    expect(window.webContents.close).toHaveBeenCalledOnce();
    // Closed while it was still loading.
    (window.webContents as unknown as EventEmitter).emit("did-finish-load");
    expect(drawn).not.toHaveBeenCalled();
  });
});
