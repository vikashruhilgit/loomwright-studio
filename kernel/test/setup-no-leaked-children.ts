// Run-wide setup (wired by `kernel/vitest.config.ts`): a child process a test spawns must not outlive the test.
//
// Every async spawner of `node:child_process` (`spawn`, `execFile`, `exec`, `fork`) is wrapped, and
// `syncBuiltinESMExports()` makes the kernel's own `import { spawn } from "node:child_process"` bindings see the
// wrapper. Each child is recorded with the test that started it. After each test (this file's `afterEach` is
// registered first, so it runs after the test file's own teardown), a child that is still running, or a detached
// child whose process group still has a member (a script's grandchild, e.g. Loomwright's `sleep`), gets
// `LEAK_GRACE_MS` to exit; then the whole group is killed with SIGKILL and the test fails, naming each command.
//
// Why: on 2026-12-09 `automate-launch.test.ts` left vitest workers running ~21 hours, and its S1 stop test leaves a
// detached `lane-status` script's `sleep 6` behind after the test's temp dir is removed. A leak is a test failure
// with a name, not a process the owner finds a day later. A worker whose event loop is starved can't run this hook
// either (`session-fakes.test.ts` guards that cause); only an outside wall-clock bound catches such a worker.
//
// Not covered: `spawnSync`/`execSync`/`execFileSync` (they return only once the child has exited) and a process a
// child starts in a new session or group of its own (a child's group is checked only when the child was spawned
// `detached`, which makes it a group leader).
import childProcess from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { syncBuiltinESMExports } from "node:module";
import { afterEach, expect } from "vitest";

/** How long a child still running after the test's own teardown may take to exit before it counts as leaked. */
export const LEAK_GRACE_MS = 2_000;
const POLL_MS = 25;

interface Tracked {
  readonly child: ChildProcess;
  readonly command: string;
  readonly detached: boolean;
}

const tracked: Tracked[] = [];
const WRAPPED = Symbol.for("loomwright-studio.test.no-leaked-children");

function describeCommand(file: unknown, args: unknown): string {
  const list = Array.isArray(args) ? args.map(String) : [];
  return [String(file), ...list].join(" ").slice(0, 200);
}

function isDetached(options: unknown): boolean {
  return typeof options === "object" && options !== null && (options as { detached?: unknown }).detached === true;
}

/** `[file, args?, options?]` as `spawn`/`execFile`/`fork` take them: args are optional. */
function optionsOf(args: readonly unknown[]): unknown {
  return Array.isArray(args[1]) ? args[2] : args[1];
}

function wrap<K extends "spawn" | "execFile" | "exec" | "fork">(name: K): void {
  const original = childProcess[name] as unknown as ((...args: unknown[]) => ChildProcess) & { [WRAPPED]?: true };
  if (original[WRAPPED] === true) return;
  const wrapped = function (this: unknown, ...args: unknown[]): ChildProcess {
    const child = original.apply(this, args);
    const command = name === "exec" ? String(args[0]).slice(0, 200) : describeCommand(args[0], Array.isArray(args[1]) ? args[1] : []);
    tracked.push({ child, command, detached: name !== "exec" && isDetached(optionsOf(args)) });
    return child;
  } as typeof original;
  // Keep `util.promisify(execFile)`/`(exec)` resolving to `{stdout, stderr}`.
  for (const key of Object.getOwnPropertySymbols(original)) (wrapped as unknown as Record<symbol, unknown>)[key] = (original as unknown as Record<symbol, unknown>)[key];
  wrapped[WRAPPED] = true;
  (childProcess as unknown as Record<string, unknown>)[name] = wrapped;
}

for (const name of ["spawn", "execFile", "exec", "fork"] as const) wrap(name);
syncBuiltinESMExports();

function running(child: ChildProcess): boolean {
  return child.pid !== undefined && child.exitCode === null && child.signalCode === null;
}

/** Whether any member of the group led by `pid` is alive (signal 0 to the group). */
function groupAlive(pid: number | undefined): boolean {
  if (pid === undefined) return false;
  try {
    process.kill(-pid, 0);
    return true;
  } catch {
    return false;
  }
}

function leaking(t: Tracked): boolean {
  return running(t.child) || (t.detached && groupAlive(t.child.pid));
}

function killAll(t: Tracked): void {
  const pid = t.child.pid;
  if (pid === undefined) return;
  try {
    if (t.detached) process.kill(-pid, "SIGKILL");
    else t.child.kill("SIGKILL");
  } catch {
    // Already gone.
  }
}

/**
 * Every child recorded since the last call that is still running (or whose detached group still has a member) after
 * `graceMs`, each killed with its group; the records are cleared. The `afterEach` below fails a test on any.
 */
export async function takeLeakedChildren(graceMs = LEAK_GRACE_MS): Promise<string[]> {
  const mine = tracked.splice(0);
  const deadline = Date.now() + graceMs;
  while (mine.some(leaking) && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, POLL_MS));
  const leaked = mine.filter(leaking);
  for (const t of leaked) killAll(t);
  return leaked.map((t) => `${t.command} (pid ${t.child.pid}${t.detached ? ", its process group" : ""})`);
}

afterEach(async () => {
  expect(await takeLeakedChildren(), "child processes this test spawned were still running after its teardown (killed now)").toEqual([]);
});
