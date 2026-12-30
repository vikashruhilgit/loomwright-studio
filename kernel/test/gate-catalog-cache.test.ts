// D241: the gate catalog is read on every tick, so the install it comes from is resolved again only when one of the
// files that name it changed; an update is still seen on the next read.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { activeInstallMark, resolveLoomwrightInstall } from "../src/loomwright/active-install.js";
import { readGateCatalog } from "../src/loomwright/gate-catalog.js";
import { fixtureContract, userEntry, writeInstalledPlugins, writeLoomwrightInstall } from "./fixtures/loomwright/helpers.js";

// The real ones, with every call that resolves the install counted.
vi.mock(import("../src/loomwright/active-install.js"), async (original) => {
  const real = await original();
  return { ...real, resolveLoomwrightInstall: vi.fn(real.resolveLoomwrightInstall) };
});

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

it("readGateCatalog resolves the install and runs its script only when what each rests on changed", () => {
  const runs = join(home, "runs");
  /** An install whose catalog script notes each run and prints one row, `code`. */
  const install = (name: string, version: string, code: string): string => {
    const dir = join(home, name);
    writeLoomwrightInstall(dir, { ...fixtureContract(), plugin_version: version });
    mkdirSync(join(dir, "scripts"), { recursive: true });
    writeFileSync(join(dir, "scripts", "lane-policy.sh"), `echo ${name} >> '${runs}'\nprintf '${code}\\tallowed\\tKeep|Drop\\tp\\n'\n`);
    return dir;
  };
  const resolved = vi.mocked(resolveLoomwrightInstall);
  /** One read: the catalog it answered, how often it resolved the install, and every script run so far. */
  const read = (): unknown => {
    resolved.mockClear();
    const got = readGateCatalog();
    const ran = existsSync(runs) ? readFileSync(runs, "utf8").trim().split("\n") : [];
    return { version: got.ok && got.version, codes: got.ok && got.rows.map((r) => r.code), resolved: resolved.mock.calls.length, ran };
  };

  const one = install("one", "19.3.0", "AUT-ONE");
  writeInstalledPlugins(plugins(), { "loomwright@atelier": [userEntry(one, "19.3.0")] });
  const first = { version: "19.3.0", codes: ["AUT-ONE"], ran: ["one"] };
  expect(read()).toEqual({ ...first, resolved: 1 });
  // The same mark: neither.
  expect(read()).toEqual({ ...first, resolved: 0 });
  // A new mark, the same install: resolved once, the script not run; then neither again.
  writeFileSync(join(home, ".claude", "settings.json"), "{}");
  expect(read()).toEqual({ ...first, resolved: 1 });
  expect(read()).toEqual({ ...first, resolved: 0 });
  // Another install: its own script, and its catalog, on the very next read.
  const two = install("two", "19.4.0", "AUT-TWO");
  writeInstalledPlugins(plugins(), { "loomwright@atelier": [userEntry(two, "19.4.0")] });
  expect(read()).toEqual({ version: "19.4.0", codes: ["AUT-TWO"], resolved: 1, ran: ["one", "two"] });
});

it("D311: a catalog script that fails is not run again on every tick, and a fixed install is read at once", () => {
  const runs = join(home, "fails");
  const install = (name: string, version: string, body: string): string => {
    const dir = join(home, name);
    writeLoomwrightInstall(dir, { ...fixtureContract(), plugin_version: version });
    mkdirSync(join(dir, "scripts"), { recursive: true });
    writeFileSync(join(dir, "scripts", "lane-policy.sh"), `echo x >> '${runs}'\n${body}\n`);
    writeInstalledPlugins(plugins(), { "loomwright@atelier": [userEntry(dir, version)] });
    return dir;
  };
  install("bad", "19.5.0", "exit 3");
  for (let tick = 0; tick < 5; tick++) expect(readGateCatalog().ok).toBe(false);
  expect(readFileSync(runs, "utf8")).toBe("x\n");
  install("good", "19.5.1", "printf 'AUT-OK\\tallowed\\tKeep|Drop\\tp\\n'");
  expect(readGateCatalog().ok).toBe(true);
});
