// Studio's window: what it draws is in a see-through view that fills it, with the locks the main process gave it.
import { EventEmitter } from "node:events";
import { beforeEach, describe, expect, it, vi } from "vitest";

const made = vi.hoisted(() => ({ base: [] as unknown[], views: [] as { options: unknown; bounds?: unknown; ground?: string }[] }));
vi.mock("electron", async () => {
  const { EventEmitter: Emitter } = await import("node:events");
  const contents = () => Object.assign(new Emitter(), { focus: vi.fn(), close: vi.fn(), isDestroyed: vi.fn(() => false) });
  class BaseWindow extends Emitter {
    gone = false;
    readonly contentView = Object.assign(new Emitter(), { size: { x: 0, y: 0, width: 1180, height: 760 }, getBounds: () => this.contentView.size as object, addChildView: vi.fn() });
    constructor(options: unknown) {
      super();
      made.base.push(options);
    }
    isDestroyed = () => this.gone;
    close = vi.fn();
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
  return { BaseWindow, WebContentsView };
});
const { createStudioWindow } = await import("./studio-window");

const webPreferences = { preload: "/p", contextIsolation: true, nodeIntegration: false, sandbox: true };
const OPTIONS = { width: 1180, titleBarStyle: "hiddenInset" as const, webPreferences };
beforeEach(() => void (made.base.length = made.views.length = 0));

describe("Studio's window", () => {
  it("holds Studio in a see-through view with the same locks, which fills it at every size", () => {
    const drawn = vi.fn();
    const window = createStudioWindow(OPTIONS, drawn);
    expect(made.base).toEqual([{ width: 1180, titleBarStyle: "hiddenInset" }]);
    expect(made.views).toEqual([{ options: { webPreferences }, ground: "#00000000", bounds: { x: 0, y: 0, width: 1180, height: 760 } }]);
    const inside = window.contentView as unknown as EventEmitter & { size: object };
    inside.size = { x: 0, y: 0, width: 900, height: 560 };
    inside.emit("bounds-changed");
    expect(made.views[0]?.bounds).toEqual({ x: 0, y: 0, width: 900, height: 560 });
    const contents = window.webContents as unknown as EventEmitter;
    contents.emit("did-finish-load");
    contents.emit("did-finish-load");
    expect(drawn).toHaveBeenCalledOnce();
  });

  it("gives Studio the keyboard with the window, and ends its contents with it", () => {
    const drawn = vi.fn();
    const window = createStudioWindow(OPTIONS, drawn);
    window.emit("focus");
    expect(window.webContents.focus).toHaveBeenCalledOnce();
    expect(window.webContents.close).not.toHaveBeenCalled();
    (window as unknown as { gone: boolean }).gone = true;
    window.emit("closed");
    expect(window.webContents.close).toHaveBeenCalledOnce();
    window.webContents.emit("destroyed");
    expect(window.close).not.toHaveBeenCalled();
    // Closed while it was still loading.
    (window.webContents as unknown as EventEmitter).emit("did-finish-load");
    expect(drawn).not.toHaveBeenCalled();
  });

  it("closes when its contents end by themselves, so no empty window stays", () => {
    const window = createStudioWindow(OPTIONS, vi.fn());
    vi.mocked(window.webContents.isDestroyed).mockReturnValue(true);
    window.webContents.emit("destroyed");
    expect(window.close).toHaveBeenCalledOnce();
    window.emit("closed");
    expect(window.webContents.close).not.toHaveBeenCalled();
  });
});
