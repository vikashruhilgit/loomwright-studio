// Keeps the owner's mouse, wheel and keys off the page a browser task works in (D230): the owner watches it, the task drives it.
// Chromium itself ignores the input, for the whole page and its frames, so the page's code never hears of it. Electron's own
// events for this stop keys and clicks but let the wheel through.
import type { WebContents } from "electron";

/** Where a window test has shown, with real input, that all of this holds. Anywhere else the page is never put in Studio's window. */
export const PROVEN_ON: readonly string[] = ["linux", "darwin", "win32"];

/** True once the page takes no input. `lost` is called if that ever ends while the page is still there. */
export async function handsOff(contents: Pick<WebContents, "debugger">, lost: () => void): Promise<boolean> {
  const line = contents.debugger;
  try {
    if (!line.isAttached()) line.attach("1.3");
    line.once("detach", lost);
    await line.sendCommand("Input.setIgnoreInputEvents", { ignore: true });
    return line.isAttached();
  } catch {
    line.off("detach", lost);
    return false;
  }
}
