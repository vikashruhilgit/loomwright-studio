// The globe in the menu bar while a task works in Studio's browser (D230): the owner sees it with every window closed. Its menu says
// who works, shows the browser, and stops the task. It exists only while a task runs: made once at the start, gone at the end, and
// its picture is never changed in between (D112).
import { Menu, Tray } from "electron";
import type { NativeImage } from "electron";
import type { BrowserSignItem, BrowserSignModel } from "../src/screens/menubar/state";
import { globeBitmap } from "./tray-glyph";

export interface BrowserSignDeps {
  readonly show: () => void;
  readonly stop: (task: number) => Promise<void>;
  /** The globe as this system's bar wants it. */
  readonly image: (bitmap: { readonly buffer: Buffer; readonly size: number }) => NativeImage;
  readonly windows: boolean;
  readonly log: (line: string) => void;
}

export interface BrowserSign {
  /** The task that runs now, or none. */
  set(task: { readonly id: number; readonly name: string } | undefined): void;
  model(): BrowserSignModel | undefined;
  press(id: string): Promise<void>;
  repaint(): void;
  end(): void;
}

export function createBrowserSign({ show, stop, image, windows, log }: BrowserSignDeps): BrowserSign {
  let sign: Tray | undefined;
  let task: { readonly id: number; readonly name: string } | undefined;
  let stopping = false;

  const model = (): BrowserSignModel | undefined =>
    task === undefined
      ? undefined
      : {
          task: task.id,
          items: [
            { id: "status", label: `${task.name} is using Studio's browser`, enabled: false },
            { id: "show", label: "Show it", enabled: true },
            { id: "stop", label: stopping ? "Stopping…" : "Stop", enabled: !stopping },
          ],
        };

  const press = async (id: string): Promise<void> => {
    const item: BrowserSignItem | undefined = model()?.items.find((one) => one.id === id && one.enabled);
    if (item?.id === "show") show();
    if (item?.id !== "stop" || task === undefined) return;
    stopping = true;
    draw();
    try {
      await stop(task.id);
    } finally {
      stopping = false;
      draw();
    }
  };

  function draw(): void {
    const now = model();
    try {
      if (now === undefined) {
        sign?.destroy();
        sign = undefined;
        return;
      }
      if (sign === undefined) {
        sign = new Tray(image(globeBitmap()));
        // A right click opens the menu by itself.
        if (windows) sign.on("click", show);
      }
      sign.setToolTip(now.items[0]?.label ?? "");
      sign.setContextMenu(Menu.buildFromTemplate(now.items.map((one) => ({ id: one.id, label: one.label, enabled: one.enabled, click: () => void press(one.id) }))));
    } catch (err) {
      log(`the browser's sign is not available (${err instanceof Error ? err.name : "error"})`);
    }
  }

  return {
    set(next) {
      if (next?.id === task?.id && next?.name === task?.name) return;
      task = next;
      draw();
    },
    model,
    press,
    repaint() {
      try {
        sign?.setImage(image(globeBitmap()));
      } catch (err) {
        log(`the browser's sign is not available (${err instanceof Error ? err.name : "error"})`);
      }
    },
    end() {
      task = undefined;
      draw();
    },
  };
}
