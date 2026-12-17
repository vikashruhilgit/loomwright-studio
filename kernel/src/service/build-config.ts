// The build's own values (`dist/build-config.json`, written by `scripts/build.mjs`)
// and how `service install` keeps them (D134).
//
// A build value names something the owner set up once, outside the repository:
// today only `slack_client_id`, the client ID of the Slack app the build connects
// through (D76). A routine install built without it would silently drop that
// connector, so install carries each value the installed copy has and the new
// build lacks into the new copy, and says so. A new build that carries its own
// value always wins. Values are never logged: only their keys are named.
//
// Imports: node built-ins and `slack.ts` (which imports node:fs and types only).
import { readFileSync } from "node:fs";
import { dirname, isAbsolute } from "node:path";
import { SLACK_CLIENT_ID } from "../integrations/mcp/slack.js";

/** The file `scripts/build.mjs` writes at the build's root (`dist/`). */
export const BUILD_CONFIG_FILENAME = "build-config.json";

/** Every build value install carries forward, with the shape a value must have to count. */
export const CARRIED_BUILD_VALUES: Readonly<Record<string, RegExp>> = Object.freeze({ slack_client_id: SLACK_CLIENT_ID });

/** The words install's warning uses for a carried key. */
const CARRIED_LABELS: Readonly<Record<string, string>> = Object.freeze({ slack_client_id: "the Slack app (slack_client_id)" });

/** A build config file read as a plain object; `undefined` when it is absent, unreadable or not an object. */
export function readBuildConfigObject(path: string, read: (path: string) => string = (p) => readFileSync(p, "utf8")): Record<string, unknown> | undefined {
  try {
    const parsed: unknown = JSON.parse(read(path));
    return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : undefined;
  } catch {
    return undefined;
  }
}

/** Whether `config` holds a usable value for `key` (`CARRIED_BUILD_VALUES`' shape). */
function hasValue(config: Record<string, unknown> | undefined, key: string, shape: RegExp): boolean {
  const value = config?.[key];
  return typeof value === "string" && shape.test(value);
}

/** What install writes into the new copy: the merged file's text and the keys it carried. */
export interface CarriedBuildConfig {
  /** The new copy's `build-config.json`: the new build's own keys, plus each carried one. */
  readonly text: string;
  /** The keys taken from the installed copy, in `CARRIED_BUILD_VALUES` order. */
  readonly carried: readonly string[];
}

/**
 * The build config the new copy should hold when the installed copy (`installed`) carries a value the new build
 * (`fresh`) lacks; `undefined` when nothing needs carrying. Pure. A value the new build carries is never replaced.
 */
export function carryBuildConfig(installed: Record<string, unknown> | undefined, fresh: Record<string, unknown> | undefined): CarriedBuildConfig | undefined {
  const merged: Record<string, unknown> = { ...(fresh ?? {}) };
  const carried: string[] = [];
  for (const [key, shape] of Object.entries(CARRIED_BUILD_VALUES)) {
    if (hasValue(fresh, key, shape) || !hasValue(installed, key, shape)) continue;
    merged[key] = installed?.[key];
    carried.push(key);
  }
  return carried.length === 0 ? undefined : { text: `${JSON.stringify(merged)}\n`, carried };
}

/** Install's one-line notice for the keys it carried. Names keys and where to set them, never a value. */
export function carriedBuildValuesWarning(carried: readonly string[]): string {
  const what = carried.map((key) => CARRIED_LABELS[key] ?? key).join(" and ");
  return `studio service: warning: this build carries no ${what}; kept the installed kernel's (D134). To build it in, put it in ~/.config/loomwright-studio/build.json (see docs/architecture/mcp-connectors.md)`;
}

/** XML text unescaped, for a path `renderPlist`'s `xmlString` wrote. */
function xmlText(text: string): string {
  return text.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, "&");
}

/**
 * The `dist/` dir of the kernel a plist runs: its `ProgramArguments`' second string, when that is an absolute
 * `…/dist/daemon.js` (as `renderPlist` writes it); otherwise `undefined`.
 */
export function plistDistDir(plist: string | undefined): string | undefined {
  if (plist === undefined) return undefined;
  const match = /<key>ProgramArguments<\/key>\s*<array>\s*<string>[^<]*<\/string>\s*<string>([^<]*)<\/string>/.exec(plist);
  const daemon = match?.[1] === undefined ? undefined : xmlText(match[1]);
  if (daemon === undefined || !isAbsolute(daemon) || !/[\\/]dist[\\/]daemon\.js$/.test(daemon)) return undefined;
  return dirname(daemon);
}
