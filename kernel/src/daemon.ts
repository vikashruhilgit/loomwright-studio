// Kernel daemon entry point (item 08): starts the kernel and stops it
// gracefully on SIGTERM/SIGINT. launchd runs it in item 09 with `--launchd`,
// which changes only the exit statuses (H01, see daemon-exit.ts).
//
//   node dist/daemon.js [--auth-provider <id>] [--launchd | --host-pipe]
//   node dist/daemon.js --version
//
// With `--host-pipe` the program that started it is its host (`host/pipe.ts`): the
// kernel stops when that pipe closes, and stdout carries the pipe's lines only.
import { daemonKernelDeps } from "./daemon-deps.js";
import { DAEMON_NAME, daemonStartOptions, keeperOf, startFailureExit, stopFailureExit, takeOpenPort } from "./daemon-exit.js";
import type { DaemonExit } from "./daemon-exit.js";
import { startHost, useHost } from "./host/index.js";
import { openHostPipe } from "./host/pipe.js";
import type { HostPipe } from "./host/pipe.js";
import { runningSessions, startKernel } from "./kernel.js";
import type { Kernel } from "./kernel.js";
import { keepLogBounded } from "./service/log-bound.js";
import { kernelVersion } from "./version.js";

/** Never an exit without its one stderr line. */
function exitWith(exit: DaemonExit): never {
  console.error(exit.line);
  process.exit(exit.status);
}

/** The pipe on this process's own stdin and stdout. Everything the kernel prints goes to stderr from here on. */
function ownPipe(): HostPipe {
  console.log = console.info = console.debug = console.error;
  // The host's end of stderr goes with it: a line nobody reads must not end the kernel in the middle of its stop.
  process.stderr.on("error", () => {});
  return openHostPipe({ input: process.stdin, output: process.stdout, log: (line) => console.error(line) });
}

async function main(args: readonly string[]): Promise<void> {
  const keeper = keeperOf(args);
  let kernel: Kernel;
  let pipe: HostPipe | undefined;
  // D42: under launchd a Settings switch of the auth provider stops the kernel
  // gracefully and exits 1, so KeepAlive {SuccessfulExit: false} starts it
  // again on the new choice (`daemonStartOptions`). A restart fired before
  // `kernel` is assigned finds no kernel to stop: `restartAfterStop` then
  // exits 1 naming the error, and launchd still starts it again.
  try {
    if (keeper === "host") {
      // A bad argument is refused before the host is asked for a key.
      daemonStartOptions(args, () => kernel, exitWith);
      pipe = ownPipe();
      useHost(await pipe.host);
    }
    // Before the deps are built: they read the host.
    startHost();
    const restingUntil = pipe?.restingUntil;
    const openPort = takeOpenPort(process.env);
    kernel = await startKernel({ ...daemonStartOptions(args, () => kernel, exitWith), ...(restingUntil === undefined ? {} : { restingUntil }), ...(openPort === undefined ? {} : { openPort }) }, daemonKernelDeps());
  } catch (err) {
    exitWith(startFailureExit(err, keeper));
  }
  console.log(`${DAEMON_NAME} ${kernelVersion()}: listening on ${kernel.api.host}:${kernel.api.port} (pid ${process.pid})`);

  // Only once it is up: a failed start's lines are read from where the log ended before it (`service/launchd.ts`).
  if (keeper === "launchd") keepLogBounded(kernel.dataDir);

  // A second signal during the graceful stop gets Node's default (an
  // immediate exit); the next start's `reapOrphans` then cleans up.
  const shutdown = (why: string): void => {
    kernel.stop().then(
      () => process.exit(0),
      (err: unknown) => exitWith(stopFailureExit(err, why, keeper)),
    );
  };
  process.once("SIGTERM", shutdown);
  process.once("SIGINT", shutdown);
  pipe?.ready(kernel.api.port, process.pid, () => runningSessions(kernel.store));
  // Also when it closed while the kernel was starting. `kernel.stop()` runs once, whatever asks first.
  void pipe?.closed.then(() => shutdown("the closed host pipe"));
}

const args = process.argv.slice(2);

if (args.includes("--version")) {
  console.log(kernelVersion());
  process.exitCode = 0;
} else {
  void main(args);
}
