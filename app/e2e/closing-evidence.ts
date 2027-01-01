// What a test app that doesn't end leaves behind, on GitHub's machines: where its main process stood, and a picture of the
// screen. A hang while closing is too rare to bring back, so the one time it happens has to say by itself what it was.
// It only looks. The test waits, and fails, exactly as it would without this.
import { execFile } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/** An app that is still there this long after it was asked to close is taken to be stuck. The slowest of 297 took 0.8 s. */
export const STUCK_AFTER_MS = 5_000;

interface Look {
  /** What it finds, and the name of its file. */
  readonly what: "screen" | "stack";
  readonly command: readonly [program: string, ...args: string[]];
}

/**
 * What looks at process `pid` and puts what it finds in `dir`. No copy of the app's memory is made, though where gdb can't
 * follow the JavaScript it shows a few dozen bare numbers from the stack. The tests' logins and keys are made up.
 */
export function looks(pid: number, dir: string, platform: NodeJS.Platform): readonly Look[] {
  const id = String(pid);
  const picture = join(dir, "screen.png");
  if (platform === "darwin") {
    return [
      { what: "screen", command: ["screencapture", "-x", picture] },
      { what: "stack", command: ["sudo", "-n", "sample", id, "1", "-file", join(dir, "sample.txt")] },
    ];
  }
  if (platform === "linux") {
    return [
      { what: "screen", command: ["import", "-window", "root", picture] },
      // Without the values each function was given: one could be a key.
      { what: "stack", command: ["sudo", "-n", "gdb", "-nx", "-batch", "-iex", "set debuginfod enabled off", "-ex", "set print frame-arguments none", "-ex", "thread apply all backtrace 60", "-p", id] },
    ];
  }
  return [];
}

/** Runs `look` and keeps what it said. Without the tool, or with nothing left to look at, the file says so. */
function save({ what, command: [program, ...args] }: Look, dir: string): void {
  execFile(program, args, { timeout: 20_000, maxBuffer: 32 * 1024 * 1024 }, (err, stdout, stderr) => {
    try {
      writeFileSync(join(dir, `${what}.log`), `${[program, ...args].join(" ")}\n${err === null ? "" : `failed: ${err.message}\n`}${stdout}${stderr}`);
    } catch {
      // Evidence that can't be kept is no reason for a test to fail.
    }
  });
}

/** Call it as `app` is asked to close. If the app is then still there after a while, what it does is saved under `results`. */
export function watchClosing(app: ChildProcess, results: string, env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): void {
  const { pid } = app;
  if (env.GITHUB_ACTIONS !== "true" || pid === undefined || app.exitCode !== null || app.signalCode !== null) return;
  const dir = join(results, `stuck-closing-${pid}`);
  const all = looks(pid, dir, platform);
  if (all.length === 0) return;
  const timer = setTimeout(() => {
    try {
      mkdirSync(dir, { recursive: true });
      console.log(`The app (${pid}) is still there ${STUCK_AFTER_MS / 1_000} s after it was asked to close. What it does is saved in ${dir}`);
      // Side by side: the test may run out of time, and the app is ended then.
      for (const look of all) save(look, dir);
    } catch {
      // As above.
    }
  }, STUCK_AFTER_MS);
  timer.unref();
  app.once("exit", () => clearTimeout(timer));
}
