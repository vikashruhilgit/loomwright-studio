// S11 (owner, 2026-12-09): the window denies every new window and navigation (`lockDown` in electron/main.ts), so an
// anchor with `target="_blank"` does nothing when clicked: a lane's PR link was silently swallowed that way. A link out
// of the app goes through `openExternalUrl` (the allowlisted `openExternal` channel), as `integrations/parts.tsx`
// `ExternalLink` does. This guard fails if any source file under app/src renders a `_blank` target again.
import { readFileSync, readdirSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

const SRC = import.meta.dirname;

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const path = join(dir, e.name);
    if (e.isDirectory()) return sources(path);
    return /\.(tsx?|jsx?)$/.test(e.name) && !/\.test\.tsx?$/.test(e.name) ? [path] : [];
  });
}

describe("no link in the app opens a new window", () => {
  it("no source file under app/src has a _blank target", () => {
    const found = sources(SRC).filter((f) => /target\s*=\s*\{?\s*["'`]_blank["'`]/.test(readFileSync(f, "utf8"))).map((f) => relative(SRC, f));
    expect(found).toEqual([]);
  });

  it("the guard sees the forms it is for", () => {
    const re = /target\s*=\s*\{?\s*["'`]_blank["'`]/;
    expect(re.test('<a href={pr} target="_blank" rel="noreferrer">')).toBe(true);
    expect(re.test("<a target={'_blank'}>")).toBe(true);
    expect(re.test('<a href={url} onClick={open}>')).toBe(false);
  });
});
