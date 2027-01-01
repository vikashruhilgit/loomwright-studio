// What `app/e2e/closing-evidence.ts` does around a test app that closes: nothing for one that ends, nothing away from
// GitHub's machines, and never an error of its own. What it saves was tried on GitHub's machines with an app hung on purpose.
import { EventEmitter } from "node:events";
import type { ChildProcess } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { STUCK_AFTER_MS, watchClosing } from "../e2e/closing-evidence";

const ran = vi.hoisted(() => [] as string[][]);
vi.mock("node:child_process", () => ({
  execFile: (program: string, args: string[], _options: object, done: (err: Error | null, out: string, err2: string) => void) => {
    ran.push([program, ...args]);
    done(program === "sudo" ? new Error("no such tool") : null, "said", "");
  },
}));

/** Written out, not asked of the code: these were tried on GitHub's machines, and a wrong one would show only at the next real hang. */
const COMMANDS = {
  darwin: (dir: string) => [
    ["screencapture", "-x", join(dir, "screen.png")],
    ["sudo", "-n", "sample", "41", "1", "-file", join(dir, "sample.txt")],
  ],
  linux: (dir: string) => [
    ["import", "-window", "root", join(dir, "screen.png")],
    ["sudo", "-n", "gdb", "-nx", "-batch", "-iex", "set debuginfod enabled off", "-ex", "set print frame-arguments none", "-ex", "thread apply all backtrace 60", "-p", "41"],
  ],
};

const GITHUB = { GITHUB_ACTIONS: "true" };
let results = "";
const stuckApp = (): ChildProcess => Object.assign(new EventEmitter(), { pid: 41, exitCode: null, signalCode: null }) as unknown as ChildProcess;

beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(console, "log").mockImplementation(() => undefined);
  ran.length = 0;
  results = mkdtempSync(join(tmpdir(), "studio-closing-"));
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  rmSync(results, { recursive: true, force: true });
});

describe("a test app that is asked to close", () => {
  it.each(["darwin", "linux"] as const)("leaves a picture and a stack when it stays (%s), and says when a tool failed", (platform) => {
    watchClosing(stuckApp(), results, GITHUB, platform);
    vi.advanceTimersByTime(STUCK_AFTER_MS - 1);
    expect(ran).toEqual([]);
    vi.advanceTimersByTime(1);
    const dir = join(results, "stuck-closing-41");
    const [screen, stack] = COMMANDS[platform](dir);
    expect(ran).toEqual([screen, stack]);
    expect(readdirSync(dir).sort()).toEqual(["screen.log", "stack.log"]);
    expect(readFileSync(join(dir, "screen.log"), "utf8")).toBe(`${screen?.join(" ")}\nsaid`);
    expect(readFileSync(join(dir, "stack.log"), "utf8")).toBe(`${stack?.join(" ")}\nfailed: no such tool\nsaid`);
    vi.advanceTimersByTime(10 * STUCK_AFTER_MS);
    expect(ran).toHaveLength(2);
  });

  it("leaves nothing when it ends in time, or had already ended", () => {
    const app = stuckApp();
    watchClosing(app, results, GITHUB, "darwin");
    app.emit("exit", 0, null);
    watchClosing(Object.assign(stuckApp(), { exitCode: 0 }), results, GITHUB, "darwin");
    vi.advanceTimersByTime(2 * STUCK_AFTER_MS);
    expect(ran).toEqual([]);
    expect(readdirSync(results)).toEqual([]);
  });

  it("is left alone on a person's own computer, and on Windows", () => {
    watchClosing(stuckApp(), results, {}, "darwin");
    watchClosing(stuckApp(), results, GITHUB, "win32");
    vi.advanceTimersByTime(2 * STUCK_AFTER_MS);
    expect(ran).toEqual([]);
  });

  it("doesn't fail the test when nothing can be written", () => {
    const file = join(results, "a-file");
    writeFileSync(file, "");
    watchClosing(stuckApp(), file, GITHUB, "linux");
    expect(() => vi.advanceTimersByTime(STUCK_AFTER_MS)).not.toThrow();
    expect(existsSync(join(file, "stuck-closing-41"))).toBe(false);
  });
});
