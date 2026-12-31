// Studio's own Linux without a usable `as-work`, as after a damaged update (D321): nothing starts there, and the owner is
// told why. Only what says which computer this is, is made up; the starter really is missing. On a real one:
// `windows/linux/check.mjs`.
import { chmodSync, existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const where = vi.hoisted(() => ({ studios: true }));
vi.mock("node:url", async (original) => {
  const real = await original<typeof import("node:url")>();
  return { ...real, fileURLToPath: (url: string | URL) => (where.studios && String(url).includes("/sessions/work-user.") ? "/opt/studio/kernel/dist/sessions/work-user.js" : real.fileURLToPath(url)) };
});

import { platformFence } from "../src/fence/index.js";
import { projectBoxes } from "../src/fence/project-box.js";
import { writeFenceSetting } from "../src/fence/setting.js";
import { SessionManager } from "../src/sessions/index.js";
import type { ToolPolicy } from "../src/sessions/index.js";
import { execWork, execWorkSync, spawnWork, starterFault, useProjectBox, workStarter } from "../src/sessions/work-user.js";
import { Store } from "../src/store/index.js";
import { fakeSessions, makePluginDir, startParams, stubProvider } from "./session-fakes.js";

const SHELL: ToolPolicy = { allowedTools: ["Read"], allowedBashPrefixes: ["git status"] };
const WHY = /the program that starts everything as the sessions' own user is missing or damaged/;
const platform = Object.getOwnPropertyDescriptor(process, "platform") as PropertyDescriptor;

let tmp: string;
let store: Store;
beforeEach(() => {
  tmp = realpathSync(mkdtempSync(join(tmpdir(), "no-starter-")));
  mkdirSync(join(tmp, "shop"));
  store = new Store({ dataDir: join(tmp, "data") });
  // After the store: SQLite's own part is for the real computer.
  Object.defineProperty(process, "platform", { ...platform, value: "linux" });
});
afterEach(() => {
  Object.defineProperty(process, "platform", platform);
  where.studios = true;
  useProjectBox(undefined);
  store.close();
  rmSync(tmp, { recursive: true, force: true });
});

const boxes = (): ReturnType<typeof projectBoxes> => projectBoxes(store, { bootOf: () => "boot", running: () => [] });
/** A manager with what `kernel.ts` gives it on this computer. */
function setup() {
  const fakes = fakeSessions();
  let started = 0;
  const provider = (id: string) => stubProvider({ id });
  const projectBox = workStarter() === undefined ? undefined : boxes();
  const manager = new SessionManager(
    { store, authProvider: provider("api-key"), runAuthProvider: provider("run-key"), loomwrightPath: makePluginDir(tmp), stopGraceMs: 10, baseEnv: { PATH: "/usr/bin" }, apiPort: () => 4321, ...(projectBox === undefined ? {} : { projectBox }) },
    { ...fakes.deps, spawn: (o, h) => (started++, (fakes.deps.spawn as NonNullable<typeof fakes.deps.spawn>)(o, h)), fence: platformFence(), homeDir: join(tmp, "home") },
  );
  const start = (authUse?: "run") => manager.startSession(startParams(join(tmp, "shop"), { agent: "maya", policy: SHELL, ...(authUse === undefined ? {} : { authUse }) }));
  return { manager, start, started: () => started };
}
const told = (): string[] => store.prepare<[], string>("SELECT body FROM notifications WHERE source = 'kernel:fence' AND title LIKE '% was not started' ORDER BY id").pluck().all();

it.each(["on", "off"] as const)("starts no run and no crew session, and tells the owner why, with the boxes %s", async (switched) => {
  if (switched === "off") writeFenceSetting(store, "off", new Date());
  const t = setup();
  await expect(t.start("run")).rejects.toMatchObject({ code: "fence_unavailable" });
  await expect(t.start()).rejects.toMatchObject({ code: "fence_unavailable" });
  expect(t.started()).toBe(0);
  expect(told()).toHaveLength(2);
  for (const body of told()) expect(body).toMatch(WHY);
  await t.manager.stopAll();
});

it("starts none of the kernel's own commands", async () => {
  const file = join(tmp, "shop", "ran");
  const go = ["-c", `touch "${file}"`];
  const [cwd, box] = [join(tmp, "shop"), boxes()];
  for (const use of [box, undefined]) {
    useProjectBox(use);
    expect(() => execWorkSync("/bin/bash", go, { cwd, timeout: 5_000 })).toThrow(WHY);
    expect(await new Promise((done) => void execWork("/bin/bash", go, { cwd, encoding: "utf8" }, (err) => done(err?.message)))).toMatch(WHY);
    expect(await new Promise((done) => void spawnWork("/bin/bash", go, { cwd, stdio: "ignore" }).once("error", (err: Error) => done(err.message)))).toMatch(WHY);
  }
  // A run's background step.
  expect(() => box.wrap({ command: "/bin/bash", args: go }, { cwd, env: {}, always: true })).toThrow(WHY);
  expect(existsSync(file)).toBe(false);
});

it("leaves another Linux as it is", () => {
  where.studios = false;
  expect([workStarter(), starterFault()]).toEqual([undefined, undefined]);
  expect(execWorkSync("/bin/echo", ["here"], { encoding: "utf8", timeout: 5_000 })).toBe("here\n");
});

it("knows a starter that can't be started, and one that Linux wouldn't make another user", () => {
  const file = join(tmp, "as-work");
  writeFileSync(file, "#!/bin/sh\n", { mode: 0o644 });
  expect(starterFault(file)).toMatch(WHY);
  chmodSync(file, 0o755);
  expect(starterFault(file)).toBeUndefined();
  expect(starterFault(file, true)).toMatch(WHY);
});
