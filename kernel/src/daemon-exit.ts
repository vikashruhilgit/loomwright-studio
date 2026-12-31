// The daemon's arguments and exit decisions (H01), kept out of daemon.ts so
// they can be tested: daemon.ts starts the kernel as soon as it is imported.
// H01 is the phase 1 hardening item H01 (launchd start failures and
// reinstall); the other `(H01)` notes in the kernel point here.
//
// Under launchd (the plist passes `--launchd`) the exit status is the restart
// policy: `KeepAlive {SuccessfulExit: false}` restarts on any non-zero exit,
// at most once every `ThrottleInterval` seconds, and never after exit 0. So a
// start failure a retry can't fix exits 0, everything else exits 1. Started by
// hand (no flag), every failure exits 1, as before. The host of `--host-pipe`
// reads the same two answers. Every exit writes one
// stderr line naming the cause and, under launchd, whether it restarts.
import { AuthProviderError } from "./auth/types.js";
import { ContributionConflictError, InvalidContributionError, UnknownEventKindError } from "./features/contribution.js";
import { NoHostError } from "./host/types.js";
import { LAUNCHD_ARGUMENT, THROTTLE_INTERVAL_SECONDS } from "./service/launchd.js";
import { StoreIntegrityError, StoreSchemaTooNewError } from "./store/integrity.js";
import { StoreLockedError } from "./store/lock.js";

export const DAEMON_NAME = "loomwright-studio-kernel";

/** The exit status of a restart the owner asked for (D42): non-zero, so launchd starts the kernel again. */
export const RESTART_EXIT_STATUS = 1;

/** A bad command-line argument: permanent, since launchd passes the same ones again. */
export class DaemonArgumentError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "DaemonArgumentError";
  }
}

/** The first line of an error's message: one line on stderr, never a stack. */
export function oneLine(err: unknown): string {
  const message = err instanceof Error ? err.message : String(err);
  return message.split("\n", 1)[0] ?? "";
}

/** The host at the other end of stdin and stdout starts the kernel, and starts it again by its exit status. */
export const HOST_PIPE_ARGUMENT = "--host-pipe";

/** What started the daemon and reads its exit status as launchd does; `undefined` by hand. */
export type Keeper = "launchd" | "host";

/** `[--auth-provider <id>] [--launchd | --host-pipe]`; anything else throws `DaemonArgumentError`. */
export function parseArgs(args: readonly string[]): { authProviderId?: string } {
  let authProviderId: string | undefined;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === "--auth-provider") {
      const value = args[i + 1];
      if (value === undefined || value === "") throw new DaemonArgumentError("--auth-provider needs a value");
      authProviderId = value;
      i++;
    } else if (arg !== LAUNCHD_ARGUMENT && arg !== HOST_PIPE_ARGUMENT) {
      throw new DaemonArgumentError(`unknown argument: ${String(arg)}`);
    }
  }
  if (args.includes(LAUNCHD_ARGUMENT) && args.includes(HOST_PIPE_ARGUMENT)) throw new DaemonArgumentError(`${LAUNCHD_ARGUMENT} and ${HOST_PIPE_ARGUMENT} do not go together`);
  return authProviderId === undefined ? {} : { authProviderId };
}

/** What keeps the daemon; read before parsing, so a bad argument still exits that keeper's way. */
export function keeperOf(args: readonly string[]): Keeper | undefined {
  if (args.includes(LAUNCHD_ARGUMENT)) return "launchd";
  return args.includes(HOST_PIPE_ARGUMENT) ? "host" : undefined;
}

export type StartFailureKind = "permanent" | "transient";

/** Why a retry can't fix `err` (an explicit allowlist), or `undefined` when it might. */
function permanentReason(err: unknown): string | undefined {
  if (err instanceof StoreLockedError) return "another kernel holds the store lock";
  if (err instanceof StoreIntegrityError) return "the store failed its integrity check";
  if (err instanceof StoreSchemaTooNewError) return "the store's schema is newer than this kernel";
  if (err instanceof DaemonArgumentError) return "bad argument";
  if (err instanceof NoHostError) return "no host for this kind of computer";
  if (err instanceof AuthProviderError && err.code === "unavailable") return "auth provider not in this build";
  if (err instanceof ContributionConflictError) return "two owners register the same feature contribution name";
  if (err instanceof UnknownEventKindError) return "a feature contribution handles an unknown event kind";
  if (err instanceof InvalidContributionError) return "a feature contribution is malformed";
  return undefined;
}

/**
 * Permanent only for the allowlist above (a refused store open is: the same
 * database fails the same check on every retry); anything else (Keychain, API
 * token, any other store error) is transient.
 */
export function startFailureKind(err: unknown): StartFailureKind {
  return permanentReason(err) === undefined ? "transient" : "permanent";
}

/** What the daemon writes to stderr (one line) before exiting with `status`. */
export interface DaemonExit {
  readonly status: 0 | 1;
  readonly line: string;
}

/** A failed start. With a keeper: permanent ⇒ 0 (not restarted), transient ⇒ 1 (restarted, throttled); otherwise 1. */
export function startFailureExit(err: unknown, keeper: Keeper | undefined): DaemonExit {
  if (keeper === undefined) return { status: 1, line: `${DAEMON_NAME}: failed to start: ${oneLine(err)}` };
  // The host of a pipe can end before its kernel has. The next host's kernel then meets the old one, which is stopping
  // because its pipe closed: a minute later the lock is free.
  const reason = keeper === "host" && err instanceof StoreLockedError ? undefined : permanentReason(err);
  if (reason !== undefined) return { status: 0, line: `${DAEMON_NAME}: failed to start (not restarting: ${reason}): ${oneLine(err)}` };
  return {
    status: 1,
    line: `${DAEMON_NAME}: failed to start (${keeper === "host" ? "the host may start it again" : `launchd restarts it at most once every ${THROTTLE_INTERVAL_SECONDS} s`}): ${oneLine(err)}`,
  };
}

/**
 * The exit after the owner switched the auth provider in Settings (D42): always `RESTART_EXIT_STATUS`
 * (non-zero), so launchd's KeepAlive starts the kernel again on the new choice. A teardown that threw
 * exits non-zero too: unlike a requested SIGTERM stop, the owner asked for the kernel to come back,
 * and the next start reaps whatever the failed teardown left (`reapOrphans`).
 */
export function restartExit(stopError?: unknown, keeper: Keeper = "launchd"): DaemonExit {
  const who = keeper === "host" ? "the host" : keeper;
  if (stopError === undefined) return { status: RESTART_EXIT_STATUS, line: `${DAEMON_NAME}: stopped to switch the auth provider; ${who} starts it again` };
  return {
    status: RESTART_EXIT_STATUS,
    line: `${DAEMON_NAME}: error while stopping to switch the auth provider (${who} starts it again; the next start reaps what was left): ${oneLine(stopError)}`,
  };
}

/** Stop the kernel once, then exit with `restartExit`'s answer: the D42 restart, as `daemon.ts` wires it with a keeper. */
export async function restartAfterStop(stop: () => Promise<void>, exit: (exit: DaemonExit) => void, keeper: Keeper = "launchd"): Promise<void> {
  try {
    await stop();
  } catch (err) {
    exit(restartExit(err, keeper));
    return;
  }
  exit(restartExit(undefined, keeper));
}

/** D321: the number of the open port that Studio's Linux started the kernel with, once: nothing it starts is told. */
export function takeOpenPort(env: NodeJS.ProcessEnv): number | undefined {
  const said = env["STUDIO_OPEN_PORT"];
  delete env["STUDIO_OPEN_PORT"];
  return said !== undefined && /^[1-9]\d{0,4}$/.test(said) ? Number(said) : undefined;
}

/**
 * The kernel's start options from the daemon's arguments, with D42's restart wired: with a keeper,
 * `onRestartRequested` stops the kernel (`stoppable()`, the started kernel) once and exits
 * `restartExit`'s answer, a second request being a no-op. Started by hand, nothing would restart it,
 * so no restart is wired and a switch applies at the next start. Here, not in daemon.ts, so the
 * wiring is tested by what it does (23u), not by matching daemon.ts's text.
 */
export function daemonStartOptions(
  args: readonly string[],
  stoppable: () => { stop(): Promise<void> },
  exit: (exit: DaemonExit) => void,
): { authProviderId?: string; onRestartRequested?: () => void } {
  const parsed = parseArgs(args);
  const keeper = keeperOf(args);
  if (keeper === undefined) return parsed;
  let requested = false;
  const onRestartRequested = (): void => {
    if (requested) return;
    requested = true;
    void restartAfterStop(() => stoppable().stop(), exit, keeper);
  };
  return { ...parsed, onRestartRequested };
}

/** A graceful stop on `signal` whose teardown threw: 1 by hand, 0 with a keeper (a requested stop never restarts). */
export function stopFailureExit(err: unknown, signal: string, keeper: Keeper | undefined): DaemonExit {
  if (keeper === undefined) return { status: 1, line: `${DAEMON_NAME}: error while stopping on ${signal}: ${oneLine(err)}` };
  return { status: 0, line: `${DAEMON_NAME}: error while stopping on ${signal} (not restarting): ${oneLine(err)}` };
}
