// Is Frame installed (D338), and where is its program: read fresh from Claude Code's own record of installed plugins, as
// for Loomwright (D32). `./frame.ts` shows it, and `./frame-library.ts` runs the program.
import { statSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { userSettingsPathFor } from "../loomwright/active-install.js";
import { readBounded } from "../loomwright/bounded-read.js";

/** The plugin. A constant: never taken from a request. */
export const FRAME_PLUGIN = "frame@atelier";

const MAX_BYTES = 4 * 1024 * 1024;
const VERSION = /^[0-9A-Za-z][0-9A-Za-z.+-]{0,63}$/;

/** `off`: installed, and switched off in Claude Code's settings. `unreadable`: nobody can tell, and `reason` says why. */
export interface FrameInstall {
  readonly state: "installed" | "missing" | "off" | "unreadable";
  readonly version: string | null;
  readonly reason: string | null;
}

const isObject = (v: unknown): v is Readonly<Record<string, unknown>> => typeof v === "object" && v !== null && !Array.isArray(v);

/** A JSON object, `null` when the file isn't there, or why it can't be read. */
function readObject(file: string): Readonly<Record<string, unknown>> | null | string {
  const read = readBounded(file, MAX_BYTES);
  if (read.kind === "missing") return null;
  if (read.kind !== "ok") return `${file} can't be read`;
  try {
    const value: unknown = JSON.parse(read.text);
    return isObject(value) ? value : `${file} is not a JSON object`;
  } catch {
    return `${file} is not JSON`;
  }
}

/** Whether Frame is installed for this user. */
export const readFrameInstall = (file: string): FrameInstall => locateFrame(file).install;

/** The same, with its program's absolute path when it is installed and switched on. */
export function locateFrame(file: string): { readonly install: FrameInstall; readonly program: string | null } {
  const unreadable = (reason: string) => ({ install: { state: "unreadable", version: null, reason } as const, program: null });
  const missing = { install: { state: "missing", version: null, reason: null } as const, program: null };
  const record = readObject(file);
  if (record === null) return missing;
  if (typeof record === "string") return unreadable(record);
  if (!isObject(record.plugins)) return unreadable(`${file} has no plugins object`);
  const entries = record.plugins[FRAME_PLUGIN];
  if (entries === undefined) return missing;
  if (!Array.isArray(entries)) return unreadable(`${file}: ${FRAME_PLUGIN} is not a list`);
  const entry: unknown = entries.find((e) => isObject(e) && e.scope === "user");
  if (entry === undefined) return missing;
  const { version, installPath } = entry as Readonly<Record<string, unknown>>;
  if (typeof version !== "string" || !VERSION.test(version) || typeof installPath !== "string" || !isAbsolute(installPath)) return unreadable(`${file}: ${FRAME_PLUGIN} has no usable version or folder`);
  const program = join(installPath, "bin", "frame");
  try {
    if (!statSync(program).isFile()) throw new Error("not a file");
  } catch {
    return unreadable(`${FRAME_PLUGIN} ${version} is installed, but its program isn't in its folder`);
  }
  const settings = readObject(userSettingsPathFor(file));
  if (typeof settings === "string") return unreadable(settings);
  const enabled = isObject(settings?.enabledPlugins) ? settings.enabledPlugins[FRAME_PLUGIN] : undefined;
  return enabled === false ? { install: { state: "off", version, reason: null }, program: null } : { install: { state: "installed", version, reason: null }, program };
}
