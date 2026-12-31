// The small part that asks macOS what Electron can't for the window above other apps (`floating-window/window.m`, D323).
// Without it a click there would take the keyboard from the app in front, so without it Studio doesn't float.
import { join } from "node:path";

/** The window's own handle, as `getNativeWindowHandle` answers it. */
export interface FloatingNative {
  /** A click on it doesn't bring Studio to the front. */
  quiet(handle: Buffer): boolean;
  /** It gets the keyboard, or gives up its right to it. The app in front stays in front. */
  keys(handle: Buffer, on: boolean): boolean;
}

export const nativeFile = (isPackaged: boolean, resources: string, appPath: string): string =>
  isPackaged ? join(resources, "floating-window", "floating-window.node") : join(appPath, "dist-floating-window", "floating-window.node");

/** `undefined`: it isn't in this copy of Studio, or this macOS doesn't know what it asks. */
export function loadNative(file: string, load: (module: { exports: unknown }, file: string) => void = process.dlopen): FloatingNative | undefined {
  const module: { exports: unknown } = { exports: {} };
  try {
    load(module, file);
    const ask = module.exports as (what: number, handle?: Buffer) => boolean;
    if (typeof ask !== "function" || ask(0) !== true) return undefined;
    return { quiet: (handle) => ask(1, handle), keys: (handle, on) => ask(on ? 2 : 3, handle) };
  } catch {
    return undefined;
  }
}
