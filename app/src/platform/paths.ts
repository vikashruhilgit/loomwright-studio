// The last part of a path, on either computer. Windows writes `C:\work\shop`, and Studio's Linux there writes
// `/home/studio/shop`, so on Windows both signs divide. On the Mac only `/` does: a folder's name may hold a `\`.
import { platform } from "./platform";

/** `shop` for `/work/shop/`; `undefined` for a path with no parts. */
export function lastPart(path: string): string | undefined {
  return path
    .split(platform() === "windows" ? /[\\/]/ : "/")
    .filter((part) => part !== "")
    .at(-1);
}
