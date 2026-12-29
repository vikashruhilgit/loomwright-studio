import { join, relative, sep } from "node:path";
import { isInsideResolved, resolvedPath } from "../protected-paths.js";

/**
 * Whether a session may write in `dir`: never a folder that holds the home folder or Studio's own, and never a
 * hidden or Library folder of the home (settings, login items, keys). Such a workspace still runs; it can't write there.
 */
export function mayWriteIn(dir: string, homeDir: string, dataDir: string): boolean {
  if (isInsideResolved(homeDir, dir) || isInsideResolved(dataDir, dir)) return false;
  if (isInsideResolved(dir, dataDir)) return !["config", "app"].some((d) => isInsideResolved(dir, join(dataDir, d)));
  if (!isInsideResolved(dir, homeDir)) return true;
  const first = relative(resolvedPath(homeDir), resolvedPath(dir)).split(sep)[0] ?? "";
  return !first.startsWith(".") && first.toLowerCase() !== "library";
}
