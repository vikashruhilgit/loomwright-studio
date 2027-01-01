// A test app doesn't outlive its runner, and it doesn't trouble the person at the computer when nobody reads its output.
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { APP_DIR, launchApp } from "./electron-harness";
import { startFixtureKernel } from "./fixture-kernel";
import type { FixtureKernel } from "./fixture-kernel";

let kernel: FixtureKernel;
let profile = "";
test.beforeEach(async () => {
  kernel = await startFixtureKernel();
  profile = mkdtempSync(join(tmpdir(), "studio-left-over-e2e-"));
});
test.afterEach(async () => {
  await kernel.close();
  rmSync(profile, { recursive: true, force: true, maxRetries: 5 });
});
const alive = (pid: number): boolean => {
  try {
    return process.kill(pid, 0);
  } catch {
    return false;
  }
};

test("the app ends when its runner is killed, even a stuck one", async () => {
  const cli = join(APP_DIR, "node_modules", "@playwright", "test", "cli.js");
  const runner = spawn(process.execPath, [cli, "test", "-c", join(APP_DIR, "e2e", "fixtures", "left-open.config.ts"), "--reporter=line"], { cwd: APP_DIR, env: { ...kernel.env, LEFT_OPEN_PROFILE: profile } });
  let said = "";
  runner.stdout.on("data", (chunk) => (said += String(chunk)));
  runner.stderr.on("data", (chunk) => (said += String(chunk)));
  const pids: number[] = [];
  try {
    await expect.poll(() => said, { timeout: 25_000 }).toMatch(/worker \d+ app \d+\./);
    pids.push(...(/worker (\d+) app (\d+)\./.exec(said) ?? []).slice(1).map(Number));
    const [worker, app] = pids as [number, number];
    expect(alive(app)).toBe(true);
    // Both at once, so that neither can tidy up.
    runner.kill("SIGKILL");
    process.kill(worker, "SIGKILL");
    await expect.poll(() => alive(app)).toBe(false);
  } finally {
    runner.kill("SIGKILL");
    for (const pid of pids.filter(alive)) process.kill(pid, "SIGKILL");
  }
});

test("a line that nobody can read any more is dropped without an error, and any other error still counts", async () => {
  const app = await launchApp(kernel.env, profile);
  try {
    await app.firstWindow();
    // With a listener Electron shows no box, so the test can see what the box would have said.
    await app.evaluate(() => {
      const seen: string[] = [];
      (globalThis as Record<string, unknown>).uncaught = seen;
      process.on("uncaughtException", (err: NodeJS.ErrnoException) => seen.push(err.code ?? err.message));
    });
    app.process().stdout?.destroy();
    app.process().stderr?.destroy();
    await app.evaluate(async () => {
      for (let i = 0; i < 3; i += 1) {
        await new Promise((done) => setTimeout(done, 200));
        console.warn("nobody reads this");
        console.log("nor this");
      }
    });
    await app.evaluate(() => void setImmediate(() => { throw new Error("a real one"); }));
    await expect.poll(() => app.evaluate(() => (globalThis as Record<string, unknown>).uncaught)).toEqual(["a real one"]);
  } finally {
    await app.close();
  }
});

test("an error after Studio has quit doesn't keep it from ending", async () => {
  const app = await launchApp(kernel.env, profile);
  const pid = app.process().pid ?? 0;
  try {
    await app.firstWindow();
    // As the one seen in the wild: thrown once every window is gone, where a box would wait for an answer nobody can give.
    await app.evaluate(({ app: electron }) => void electron.on("quit", () => { throw new RangeError("too late"); }));
    void app.close().catch(() => undefined);
    await expect.poll(() => alive(pid), { timeout: 20_000 }).toBe(false);
  } finally {
    if (alive(pid)) process.kill(pid, "SIGKILL");
  }
});
