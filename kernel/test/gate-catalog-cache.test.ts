// D241: the gate catalog is read on every tick, so the install it comes from is resolved again only when one of the
// files that name it changed; an update is still seen on the next read.
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { activeInstallMark } from "../src/loomwright/active-install.js";

let home: string;
let before: string | undefined;
const plugins = (): string => join(home, ".claude", "plugins", "installed_plugins.json");
beforeEach(() => {
  before = process.env.HOME;
  home = mkdtempSync(join(tmpdir(), "studio-mark-"));
  process.env.HOME = home;
  mkdirSync(join(home, ".claude", "plugins"), { recursive: true });
  mkdirSync(join(home, "install"));
  writeFileSync(plugins(), "{}");
  writeFileSync(join(home, "install", "capabilities.json"), "{}");
});
afterEach(() => {
  if (before === undefined) delete process.env.HOME;
  else process.env.HOME = before;
  rmSync(home, { recursive: true, force: true });
});

it("is the same while nothing changed, and moves when the install list, the settings or the contract does", () => {
  const mark = (): string => activeInstallMark(join(home, "install"));
  let last = mark();
  expect(mark()).toBe(last);
  const moved = (): void => {
    const now = mark();
    expect(now).not.toBe(last);
    last = now;
  };
  writeFileSync(plugins(), '{"version":2}');
  moved();
  writeFileSync(join(home, ".claude", "settings.json"), "{}"); // was missing
  moved();
  writeFileSync(join(home, "install", "capabilities.json"), '{"a":1}');
  moved();
  utimesSync(plugins(), new Date(0), new Date(0)); // rewritten with the same size
  moved();
});
