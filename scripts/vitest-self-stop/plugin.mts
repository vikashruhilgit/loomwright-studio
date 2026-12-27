// A vitest plugin, used by `app/vite.config.ts` and `kernel/vitest.config.ts`: a test run ends itself, workers
// included, when it is stuck or when whatever started it has gone.
//
// Why vitest alone is not enough (5.0.x): a test's timeout is a timer inside the worker, so a loop that never yields
// (an endless chain of microtasks) never lets it fire; there is no limit per file outside the worker; and a worker
// learns that vitest has gone from an event its loop never reads. On 2026-12-26 such a worker used a full core for 42
// minutes after `perl -e 'alarm 40; exec ...' npx vitest` had ended npx only.
//
// vitest's main process stays responsive while a worker loops, so it watches two things once a second:
//   1. No progress: a started test file has reported nothing (no test or hook begun or ended) for its limit.
//   2. No launcher: npm or npx started this run and has gone. A run started directly by a shell is left alone, because
//      a run put in the background on purpose looks the same once its shell exits; the first limit still bounds it.
// Then it says why, naming the file, and exits 1. The workers are killed by `reaper.mjs`, a small process that notices
// this one ending however it ends, a SIGKILL included.
import { execFileSync, spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { subscribe, unsubscribe } from "node:diagnostics_channel";
import { writeSync } from "node:fs";
import { relative } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * How long a file may report nothing. No test or hook in the normal suites is allowed more than 3 minutes, so on a slow
 * machine vitest's own timeout always comes first; the slowest whole file on CI takes about 30 s.
 * `STUDIO_TEST_STALL_MS` overrides it.
 */
const STALL_MS = 300_000;
/** A test that is allowed longer than that (a live run) gets its own timeout and this much more. */
const MARGIN_MS = 60_000;
const TICK_MS = 1_000;

// The parts of vitest's API used here. This file sits outside both packages, so it cannot import vitest's types.
interface TestCase {
  readonly fullName: string;
  readonly module: TestModule;
  readonly options: { readonly timeout?: number | undefined };
}
interface TestModule {
  readonly moduleId: string;
  readonly children: { allTests(): Iterable<TestCase> };
}
interface Hook {
  readonly entity: TestModule | { readonly module: TestModule };
}
interface Vitest {
  readonly config: { readonly root: string; readonly reporters: unknown[]; readonly inspector?: { readonly enabled?: boolean } };
  onClose(listener: () => void): void;
}
interface Running {
  quietMs: number;
  limitMs: number;
  last: string;
}

/** The npm or npx process that started this run: the parent, or the one above the `sh -c` npm runs a script in. */
function launcher(): number | undefined {
  const parentOf = (pid: number): { readonly ppid: number; readonly command: string } | undefined => {
    try {
      const line = execFileSync("ps", ["-o", "ppid=,command=", "-p", String(pid)], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
      const [, ppid, command] = /^(\d+)\s+(.*)$/s.exec(line) ?? [];
      return ppid === undefined || command === undefined ? undefined : { ppid: Number(ppid), command };
    } catch {
      return undefined;
    }
  };
  const isNpm = (command: string): boolean => /(^|[\s/])np[mx](\s|$|-cli)/.test(command);
  const parent = parentOf(process.ppid);
  if (parent === undefined) return undefined;
  if (isNpm(parent.command) && !/^\S*sh -c /.test(parent.command)) return process.ppid;
  const above = /^\S*sh -c /.test(parent.command) ? parentOf(parent.ppid) : undefined;
  return above !== undefined && isNpm(above.command) ? parent.ppid : undefined;
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function stop(reason: string): never {
  try {
    writeSync(2, `\n[self-stop] ${reason}\n[self-stop] Ending this test run and its workers.\n`);
  } catch {
    // Whoever read our output has gone too.
  }
  process.exit(1);
}

/** Start `reaper.mjs` and tell it about every child process of this one, from now on. */
function startReaper(): () => void {
  const reaper = spawn(process.execPath, [fileURLToPath(new URL("./reaper.mjs", import.meta.url))], { detached: true, stdio: ["pipe", "ignore", "ignore"] });
  reaper.on("error", () => {});
  reaper.stdin.on("error", () => {});
  reaper.unref();
  (reaper.stdin as unknown as { unref(): void }).unref();
  const onChild = (message: unknown): void => {
    const child = (message as { readonly process: ChildProcess }).process;
    // The channel speaks before the process has its pid.
    setImmediate(() => {
      const { pid } = child;
      if (pid === undefined || child.exitCode !== null || child.signalCode !== null) return;
      reaper.stdin.write(`+${pid}\n`);
      child.once("exit", () => reaper.stdin.write(`-${pid}\n`));
    });
  };
  subscribe("child_process", onChild);
  return () => unsubscribe("child_process", onChild);
}

const watched = new WeakSet<Vitest>();

function watch(vitest: Vitest): void {
  if (watched.has(vitest)) return;
  watched.add(vitest);

  const running = new Map<string, Running>();
  const override = Number(process.env["STUDIO_TEST_STALL_MS"]);
  const baseMs = override > 0 ? override : STALL_MS;
  // Only a file's start puts it on the list. vitest handles report batches side by side, so on a loaded machine a file's
  // last hooks can be reported after its end; on 2026-12-27 that put a passed file back, and CI ended a healthy run.
  const progress = (module: TestModule, last: string): void => {
    const file = running.get(module.moduleId);
    if (file !== undefined) Object.assign(file, { quietMs: 0, last });
  };
  vitest.config.reporters.push({
    onTestModuleQueued: (module: TestModule) => running.set(module.moduleId, { quietMs: 0, limitMs: baseMs, last: "the file started" }),
    onTestModuleCollected: (module: TestModule) => {
      progress(module, "its tests were collected");
      const longest = Math.max(0, ...[...module.children.allTests()].map((test) => test.options.timeout ?? 0));
      const file = running.get(module.moduleId);
      if (file !== undefined && longest > baseMs - MARGIN_MS && !(override > 0)) file.limitMs = longest + MARGIN_MS;
    },
    onTestCaseReady: (test: TestCase) => progress(test.module, `"${test.fullName}" started`),
    onTestCaseResult: (test: TestCase) => progress(test.module, `"${test.fullName}" ended`),
    onHookStart: ({ entity }: Hook) => progress("module" in entity ? entity.module : entity, "a hook started"),
    onHookEnd: ({ entity }: Hook) => progress("module" in entity ? entity.module : entity, "a hook ended"),
    onTestModuleEnd: (module: TestModule) => running.delete(module.moduleId),
    onTestRunEnd: () => running.clear(),
  });

  const stopTelling = startReaper();
  const npm = launcher();
  const parent = process.ppid;
  // A test paused in a debugger reports nothing either.
  const debugging = vitest.config.inspector?.enabled === true || process.execArgv.some((arg) => arg.startsWith("--inspect"));
  let before = performance.now();
  const timer = setInterval(() => {
    const now = performance.now();
    // Time this process did not run (the Mac slept, Ctrl-Z) is not the test's: one tick counts for at most two.
    const passed = Math.min(now - before, 2 * TICK_MS);
    before = now;
    if (npm !== undefined && (process.ppid !== parent || !alive(npm))) stop("The npm or npx that started this test run has gone.");
    if (debugging) return;
    for (const [path, file] of running) {
      file.quietMs += passed;
      if (file.quietMs < file.limitMs) continue;
      stop(`${relative(vitest.config.root, path)} is stuck: no progress for ${Math.round(file.quietMs / 1_000)} s. Last report: ${file.last}.`);
    }
  }, TICK_MS);
  timer.unref();
  vitest.onClose(() => {
    clearInterval(timer);
    stopTelling();
  });
}

export function selfStop(): { name: string; configureVitest(context: { readonly vitest: unknown }): void } {
  return { name: "studio:self-stop", configureVitest: ({ vitest }) => watch(vitest as Vitest) };
}
