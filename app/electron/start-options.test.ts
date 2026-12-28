import { readFileSync } from "node:fs";
import { beforeEach, expect, test, vi } from "vitest";

const electron = vi.hoisted(() => ({ path: "/the/app", exit: vi.fn(), box: vi.fn() }));
vi.mock("electron", () => ({ app: { getAppPath: () => electron.path, exit: electron.exit }, dialog: { showErrorBox: electron.box } }));

import { keepConnectionKeys, refuseStartOptions, startOptionIn } from "./start-options";

const PACKAGED = "/Applications/Loomwright Studio.app/Contents/Resources/app.asar";
const DEBUG = "--remote-debugging-port=0";

beforeEach(() => {
  electron.path = PACKAGED;
  vi.clearAllMocks();
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});

test("every spelling Chromium takes as an option is found, by name only", () => {
  for (const arg of [DEBUG, "-remote-debugging-port=0", `  ${DEBUG}`, `\t${DEBUG}`]) expect(startOptionIn([arg], "darwin")).toMatch(/^--?remote-debugging-port$/);
  for (const arg of ["--remote-debugging-pipe", "--inspect", "--inspect-brk", "--js-flags", "--no-sandbox", "--"]) expect(startOptionIn(["a word", arg], "darwin")).toBe(arg);
  expect(startOptionIn(["/remote-debugging-port=0"], "win32")).toBe("/remote-debugging-port");
  expect(startOptionIn([`--${"x".repeat(500)}`], "darwin")).toHaveLength(60);
});

test("an ordinary start has none", () => {
  expect(startOptionIn([], "darwin")).toBeUndefined();
  expect(startOptionIn(["/Users/owner/a file"], "darwin")).toBeUndefined();
  expect(startOptionIn(["loomwright-studio://notifications/4"], "win32")).toBeUndefined();
});

test("what the system itself adds passes, and nothing that only looks like it", () => {
  expect(startOptionIn(["-Embedding"], "win32")).toBeUndefined();
  for (const args of [["-psn_0_12345"], ["--psn_0_12345"], ["-ApplePersistenceIgnoreState", "YES"], ["-NSQuitAlwaysKeepsWindows", "NO"]]) expect(startOptionIn(args, "darwin")).toBeUndefined();
  for (const arg of ["-Embedding", "--NSFoo", "--ApplePersistenceIgnoreState", "-psn_0_1-x", "-NSFoo=1"]) expect(startOptionIn([arg], "darwin")).toBeDefined();
  expect(startOptionIn(["-ApplePersistenceIgnoreState", "YES", DEBUG], "darwin")).toBe("--remote-debugging-port");
});

test("the packaged app says why and ends", () => {
  refuseStartOptions(["/path/Studio", DEBUG]);
  expect(electron.box).toHaveBeenCalledWith("Studio didn't start", expect.stringContaining("--remote-debugging-port."));
  expect(electron.exit).toHaveBeenCalledWith(1);
});

test("the packaged app starts without options, and an unpackaged one with them", () => {
  refuseStartOptions(["/path/Studio"]);
  electron.path = "/the/app";
  refuseStartOptions(["/path/electron", DEBUG, "/the/app"]);
  expect(electron.box).not.toHaveBeenCalled();
  expect(electron.exit).not.toHaveBeenCalled();
});

test("only the packaged app drops the setting that writes connection keys to a file", () => {
  const env = { SSLKEYLOGFILE: "/a/file", HOME: "/home" };
  electron.path = "/the/app";
  keepConnectionKeys(env);
  expect(env.SSLKEYLOGFILE).toBe("/a/file");
  electron.path = PACKAGED;
  keepConnectionKeys(env);
  expect(env).toEqual({ HOME: "/home" });
});

test("main.ts loads it before anything else of Studio's, bar the file that lets it log when nobody reads that", () => {
  const imports = readFileSync(new URL("./main.ts", import.meta.url), "utf8").match(/^import .*$/gm)?.slice(0, 2);
  expect(imports).toEqual([expect.stringMatching(/^import "\.\/closed-output";/), expect.stringMatching(/^import "\.\/start-options";/)]);
});
