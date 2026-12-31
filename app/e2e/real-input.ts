// The computer's own mouse and keyboard, for tests of what only they can show: who has the keyboard, and what moves the window.
// They take the pointer, so they run only on GitHub's machines, each in a step of its own with `REAL_INPUT_ENV` set.
import { execFile, execFileSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { REAL_INPUT_ENV } from "../electron/hidden-window";
import { APP_DIR } from "./electron-harness";

export const hasRealInput = process.env[REAL_INPUT_ENV] === "1" && process.env.GITHUB_ACTIONS === "true";

export type Spot = readonly [x: number, y: number];
/** Each key as the Mac, Windows and Linux name it. */
const KEYS = { a: [0, 0x41, "a"], b: [11, 0x42, "b"], c: [8, 0x43, "c"], h: [4, 0x48, "h"], k: [40, 0x4b, "k"], m: [46, 0x4d, "m"], q: [12, 0x51, "q"], w: [13, 0x57, "w"], "-": [27, 0xbd, "minus"], "0": [29, 0x30, "0"], Escape: [53, 0x1b, "Escape"], Space: [49, 0x20, "space"], Tab: [48, 0x09, "Tab"] } as const;
export type Key = keyof typeof KEYS;

export interface RealInput {
  readonly click: (at: Spot) => Promise<void>;
  readonly right: (at: Spot) => Promise<void>;
  /** Down, five steps. */
  readonly wheel: (at: Spot) => Promise<void>;
  readonly drag: (from: Spot, to: Spot) => Promise<void>;
  /** `held`: with the key that menus use, ⌘ on a Mac and Ctrl elsewhere. */
  readonly key: (key: Key, held?: "held") => Promise<void>;
}

export function realInput(): RealInput {
  if (!hasRealInput) throw new Error("only on GitHub's machines");
  // Waits without standing still: the app's answers come through this process.
  const run = (program: string, args: readonly (string | number)[]): Promise<void> => new Promise((done, failed) => execFile(program, args.map(String), { timeout: 20_000 }, (error) => (error === null ? done() : failed(error))));
  if (process.platform === "linux") {
    return {
      click: ([x, y]) => run("xdotool", ["mousemove", x, y, "click", 1]),
      right: ([x, y]) => run("xdotool", ["mousemove", x, y, "click", 3]),
      wheel: ([x, y]) => run("xdotool", ["mousemove", x, y, "click", "--repeat", 5, "--delay", 40, 5]),
      drag: ([x, y], [toX, toY]) => {
        const steps = Array.from({ length: 10 }, (_, i) => ["mousemove", Math.round(x + ((toX - x) * (i + 1)) / 10), Math.round(y + ((toY - y) * (i + 1)) / 10), "sleep", 0.03]);
        return run("xdotool", ["mousemove", x, y, "mousedown", 1, "sleep", 0.2, ...steps.flat(), "sleep", 0.2, "mouseup", 1]);
      },
      key: (key, held) => run("xdotool", ["key", `${held === undefined ? "" : "ctrl+"}${KEYS[key][2]}`]),
    };
  }
  const windows = process.platform === "win32";
  const tool = join(mkdtempSync(join(tmpdir(), "studio-input-")), "input");
  if (!windows) execFileSync("swiftc", [join(APP_DIR, "e2e", "mac-input.swift"), "-o", tool]);
  const hands = (...args: (string | number)[]): Promise<void> => (windows ? run("powershell", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", join(APP_DIR, "e2e", "windows-input.ps1"), ...args]) : run(tool, args));
  return {
    click: (at) => hands("click", ...at),
    right: (at) => hands("right", ...at),
    wheel: (at) => hands("wheel", ...at),
    drag: (from, to) => hands("drag", ...from, ...to),
    key: (key, held) => hands("key", KEYS[key][windows ? 1 : 0], ...(held === undefined ? [] : [windows ? "control" : "command"])),
  };
}
