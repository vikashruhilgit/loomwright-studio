// The daemon's exit decisions (H01): under launchd a start failure a retry
// can't fix exits 0 (not restarted), anything else exits 1 (restarted at most
// once a minute); by hand every failure exits 1, as before. Every exit writes
// one stderr line naming the cause. daemon.ts starts the kernel when imported,
// so the unit tests import daemon-exit.ts only, and the end-to-end checks run
// the BUILT daemon against a held store lock, a refused store open or a bad
// argument: none gets as far as a Keychain read.
import Database from "better-sqlite3";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiTokenError } from "../src/api/token.js";
import { KeychainError } from "../src/auth/keychain.js";
import { AuthProviderError } from "../src/auth/types.js";
import { ContributionConflictError, InvalidContributionError, UnknownEventKindError } from "../src/features/contribution.js";
import { DAEMON_NAME, DaemonArgumentError, RESTART_EXIT_STATUS, daemonStartOptions, parseArgs, restartAfterStop, restartExit, startFailureExit, startFailureKind, stopFailureExit, takeOpenPort, keeperOf } from "../src/daemon-exit.js";
import { LAUNCHD_ARGUMENT, THROTTLE_INTERVAL_SECONDS } from "../src/service/index.js";
import { DB_FILENAME, Store, StoreIntegrityError, StoreLockedError, StoreSchemaTooNewError } from "../src/store/index.js";
import { buildKernel } from "./crash-helpers.js";

const PRELOAD = fileURLToPath(new URL("./fixtures/daemon-preload.mjs", import.meta.url));
describe("the open port that Studio's Linux starts the kernel with", () => {
  it("is taken once, so that nothing the kernel starts is told of it", () => {
    const env: NodeJS.ProcessEnv = { STUDIO_OPEN_PORT: "200" };
    expect([takeOpenPort(env), takeOpenPort(env), env]).toEqual([200, undefined, {}]);
    for (const said of ["", "0", "-1", "2 0", "x"]) expect(takeOpenPort({ STUDIO_OPEN_PORT: said })).toBeUndefined();
  });
});

const locked = new StoreLockedError("/data", 4242);
const integrity = new StoreIntegrityError("/data/studio.db", ["trigger events_no_update is missing"]);
const tooNew = new StoreSchemaTooNewError("/data/studio.db", [99], 8);
const keychain = new KeychainError("loomwright-studio-api", 36, null);
const unavailable = new AuthProviderError("unavailable", "subscription-token", 'auth provider "subscription-token" is not available in this build');
const missing = new AuthProviderError("missing", "api-key", "no API key in the Keychain");
const invalidShape = new AuthProviderError("invalid_shape", "api-key", "the stored API key has the wrong shape");
const contributionConflict = new ContributionConflictError("tool", "kernel_probe", ["alpha", "beta"]);
const unknownKind = new UnknownEventKindError("probe", "webhook");
const invalidContribution = new InvalidContributionError("probe", "tool", "tool name \"probe\" must start with kernel_");

/** `parseArgs`'s error for `args`. */
function argumentError(args: readonly string[]): unknown {
  try {
    parseArgs(args);
  } catch (err) {
    return err;
  }
  return undefined;
}

describe("parseArgs", () => {
  it("accepts --auth-provider <id> and --launchd (no value)", () => {
    expect(parseArgs([])).toEqual({});
    expect(parseArgs([LAUNCHD_ARGUMENT])).toEqual({});
    expect(parseArgs(["--auth-provider", "api-key", "--launchd"])).toEqual({ authProviderId: "api-key" });
    expect(LAUNCHD_ARGUMENT).toBe("--launchd");
  });

  it("a bad argument throws DaemonArgumentError", () => {
    for (const [args, message] of [
      [["--bogus"], "unknown argument: --bogus"],
      [["--launchd", "--bogus"], "unknown argument: --bogus"],
      [["--auth-provider"], "--auth-provider needs a value"],
      [["--auth-provider", ""], "--auth-provider needs a value"],
    ] as const) {
      const err = argumentError(args);
      expect(err).toBeInstanceOf(DaemonArgumentError);
      expect((err as Error).message).toBe(message);
    }
  });

  it("keeperOf reads the flag whether or not the arguments parse", () => {
    expect(keeperOf(["--launchd", "--bogus"])).toBe("launchd");
    expect(keeperOf(["--host-pipe", "--bogus"])).toBe("host");
    expect(keeperOf(["--auth-provider", "api-key"])).toBeUndefined();
  });

  it("--launchd and --host-pipe do not go together", () => {
    expect((argumentError(["--launchd", "--host-pipe"]) as Error).message).toBe("--launchd and --host-pipe do not go together");
  });
});

describe("startFailureKind", () => {
  it("permanent only for the allowlist: the store lock, a refused store open, a bad argument, an auth provider not in this build", () => {
    expect(startFailureKind(locked)).toBe("permanent");
    expect(startFailureKind(integrity)).toBe("permanent");
    expect(startFailureKind(tooNew)).toBe("permanent");
    expect(startFailureKind(argumentError(["--bogus"]))).toBe("permanent");
    expect(startFailureKind(unavailable)).toBe("permanent");
  });

  it("a refused feature composition is permanent: a retry composes the same contributions again", () => {
    expect(startFailureKind(contributionConflict)).toBe("permanent");
    expect(startFailureKind(unknownKind)).toBe("permanent");
    expect(startFailureKind(invalidContribution)).toBe("permanent");
  });

  it("everything else is transient: Keychain, API token, other auth provider codes, a plain Error, a non-Error", () => {
    for (const err of [keychain, new ApiTokenError("bad token"), missing, invalidShape, new Error("SQLITE_CANTOPEN"), "a string"]) {
      expect(startFailureKind(err)).toBe("transient");
    }
  });
});

describe("startFailureExit", () => {
  it("by hand: every start failure exits 1 with today's line", () => {
    for (const err of [locked, integrity, tooNew, keychain, unavailable, argumentError(["--bogus"])]) {
      expect(startFailureExit(err, undefined)).toEqual({ status: 1, line: `${DAEMON_NAME}: failed to start: ${(err as Error).message}` });
    }
  });

  it("under launchd: a permanent failure exits 0 (not restarted) with one line naming the cause", () => {
    // The old kernel may still be stopping because its own host ended.
    expect(startFailureExit(locked, "host").status).toBe(1);
    expect(startFailureExit(locked, "launchd")).toEqual({
      status: 0,
      line: `${DAEMON_NAME}: failed to start (not restarting: another kernel holds the store lock): Studio data dir /data is locked: held by pid 4242 (as last recorded; may be stale)`,
    });
    expect(startFailureExit(integrity, "launchd")).toEqual({
      status: 0,
      line: `${DAEMON_NAME}: failed to start (not restarting: the store failed its integrity check): Studio database /data/studio.db failed its integrity check: trigger events_no_update is missing`,
    });
    expect(startFailureExit(tooNew, "launchd")).toEqual({
      status: 0,
      line: `${DAEMON_NAME}: failed to start (not restarting: the store's schema is newer than this kernel): Studio database /data/studio.db records schema version 99, newer than this kernel knows (up to 8); refusing to open it`,
    });
    expect(startFailureExit(argumentError(["--bogus"]), "launchd")).toEqual({
      status: 0,
      line: `${DAEMON_NAME}: failed to start (not restarting: bad argument): unknown argument: --bogus`,
    });
    expect(startFailureExit(unavailable, "launchd")).toEqual({
      status: 0,
      line: `${DAEMON_NAME}: failed to start (not restarting: auth provider not in this build): auth provider "subscription-token" is not available in this build`,
    });
    expect(startFailureExit(contributionConflict, "launchd")).toEqual({
      status: 0,
      line: `${DAEMON_NAME}: failed to start (not restarting: two owners register the same feature contribution name): tool "kernel_probe" is registered by both alpha and beta; refusing to start`,
    });
    expect(startFailureExit(unknownKind, "launchd")).toEqual({
      status: 0,
      line: `${DAEMON_NAME}: failed to start (not restarting: a feature contribution handles an unknown event kind): contribution probe registers a handler for unknown event kind "webhook" (known: wakeup, message)`,
    });
    expect(startFailureExit(invalidContribution, "launchd").status).toBe(0);
  });

  it("under launchd: a transient failure exits 1 (restarted, throttled) with one line naming the cause and the rate", () => {
    expect(startFailureExit(keychain, "launchd")).toEqual({
      status: 1,
      line: `${DAEMON_NAME}: failed to start (launchd restarts it at most once every 60 s): ${keychain.message}`,
    });
    expect(THROTTLE_INTERVAL_SECONDS).toBe(60);
    for (const err of [missing, invalidShape, new ApiTokenError("bad token"), new Error("first\nsecond")]) {
      const exit = startFailureExit(err, "launchd");
      expect(exit.status).toBe(1);
      expect(exit.line).not.toContain("\n");
    }
  });
});

describe("stopFailureExit (a graceful stop whose teardown threw)", () => {
  const err = new Error("store close failed\nstack");

  it("by hand: exit 1 with today's line", () => {
    expect(stopFailureExit(err, "SIGTERM", undefined)).toEqual({ status: 1, line: `${DAEMON_NAME}: error while stopping on SIGTERM: store close failed` });
  });

  it("under launchd: exit 0, so the requested stop never starts a restart loop, and the error is logged", () => {
    expect(stopFailureExit(err, "SIGTERM", "launchd")).toEqual({
      status: 0,
      line: `${DAEMON_NAME}: error while stopping on SIGTERM (not restarting): store close failed`,
    });
    expect(stopFailureExit(err, "SIGINT", "launchd").status).toBe(0);
  });
});

describe("the built daemon (end to end, no Keychain)", () => {
  let build: { root: string; outDir: string };
  let tmp: string;
  let dataDir: string;

  beforeAll(() => {
    build = buildKernel();
  }, 120_000);

  afterAll(() => {
    rmSync(build.root, { recursive: true, force: true });
  });

  beforeEach(() => {
    tmp = mkdtempSync(join(tmpdir(), "studio-daemon-exit-"));
    dataDir = join(tmp, "data");
  });

  afterEach(() => {
    rmSync(tmp, { recursive: true, force: true });
  });

  /** One daemon run's process timeout. */
  const DAEMON_TIMEOUT_MS = 30_000;
  /**
   * A test's timeout for `runs` daemon runs: above their process timeouts, so a
   * hung daemon is reported by its own `spawnSync` timeout, never vitest's. Each
   * run is a fresh `node` loading the built daemon and better-sqlite3; ~0.2 s
   * idle, but over 1.5 s each at a load average near 20, so two of them overran
   * vitest's default 5 s on a loaded machine.
   */
  const daemonTestTimeout = (runs: number): number => runs * DAEMON_TIMEOUT_MS + 10_000;

  /**
   * The daemon's `HOME`: an empty dir, so it never reads this machine's `~/.claude/plugins` (an installed Loomwright
   * whose contract warns would add stderr lines, and these tests pin exactly one). Without `HOME`, `os.homedir()`
   * falls back to the account's real home.
   */
  function daemon(args: readonly string[], testHost = "mac"): { status: number | null; stderr: string } {
    const home = join(tmp, "home");
    mkdirSync(home, { recursive: true });
    const r = spawnSync(process.execPath, ["--import", PRELOAD, join(build.outDir, "daemon.js"), ...args], {
      env: { TEST_HOST: testHost, STUDIO_DATA_DIR: dataDir, HOME: home, PATH: process.env.PATH ?? "/usr/bin:/bin" },
      encoding: "utf8",
      timeout: DAEMON_TIMEOUT_MS,
    });
    return { status: r.status, stderr: r.stderr };
  }

  it("the store lock held by another kernel: exit 0 under launchd, 1 by hand, one stderr line each", () => {
    // The lock is taken before any Keychain read, so this never reaches the Keychain.
    const holder = new Store({ dataDir });
    try {
      const launchd = daemon([LAUNCHD_ARGUMENT]);
      expect(launchd.status).toBe(0);
      expect(launchd.stderr).toMatch(new RegExp(`^${DAEMON_NAME}: failed to start \\(not restarting: another kernel holds the store lock\\): .*is locked.*\\n$`));
      const byHand = daemon([]);
      expect(byHand.status).toBe(1);
      expect(byHand.stderr).toMatch(new RegExp(`^${DAEMON_NAME}: failed to start: .*is locked.*\\n$`));
    } finally {
      holder.close();
    }
  }, daemonTestTimeout(2));

  /** Runs `sql` against the data dir's database, as another writer would. */
  function tamper(sql: string): void {
    const db = new Database(join(dataDir, DB_FILENAME));
    try {
      db.exec(sql);
    } finally {
      db.close();
    }
  }

  it.each([
    ["the store failed its integrity check", "DROP TRIGGER events_no_update", /failed its integrity check: trigger events_no_update is missing/],
    [
      "the store's schema is newer than this kernel",
      "INSERT INTO schema_migrations (version, name, applied_at) VALUES (99, 'from_the_future', '2027-01-01T00:00:00.000Z')",
      /records schema version 99, newer than this kernel knows/,
    ],
  ] as const)("a refused store open (%s): exit 0 under launchd, 1 by hand, one stderr line each", (reason, sql, cause) => {
    // The store opens before any Keychain read, so this never reaches the Keychain.
    new Store({ dataDir }).close();
    tamper(sql);
    const launchd = daemon([LAUNCHD_ARGUMENT]);
    expect(launchd.status).toBe(0);
    expect(launchd.stderr.startsWith(`${DAEMON_NAME}: failed to start (not restarting: ${reason}): `)).toBe(true);
    expect(launchd.stderr).toMatch(cause);
    expect(launchd.stderr.split("\n")).toHaveLength(2);
    const byHand = daemon([]);
    expect(byHand.status).toBe(1);
    expect(byHand.stderr.startsWith(`${DAEMON_NAME}: failed to start: `)).toBe(true);
    expect(byHand.stderr).toMatch(cause);
    expect(byHand.stderr.split("\n")).toHaveLength(2);
  }, daemonTestTimeout(2));

  it.each(["linux", "win32"])("no host for this kind of computer (%s): one plain line, nothing written, and launchd does not retry", (platform) => {
    const why = `Studio can't run on this kind of computer yet (${platform}): it has no safe place to keep your keys here\n`;
    expect(daemon([], `none:${platform}`)).toEqual({ status: 1, stderr: `${DAEMON_NAME}: failed to start: ${why}` });
    expect(daemon([LAUNCHD_ARGUMENT], `none:${platform}`)).toEqual({ status: 0, stderr: `${DAEMON_NAME}: failed to start (not restarting: no host for this kind of computer): ${why}` });
    // No data folder, so no database, no api.json and no key in a file.
    expect(existsSync(dataDir)).toBe(false);
    expect(readdirSync(join(tmp, "home"))).toEqual([]);
  }, daemonTestTimeout(2));

  it("a bad argument with --launchd: exit 0 and one stderr line", () => {
    const r = daemon([LAUNCHD_ARGUMENT, "--bogus"]);
    expect(r.status).toBe(0);
    expect(r.stderr).toBe(`${DAEMON_NAME}: failed to start (not restarting: bad argument): unknown argument: --bogus\n`);
  }, daemonTestTimeout(1));
});

// ---- D42: the auth switch's restart ------------------------------------------------------------------------
//
// Under launchd, KeepAlive {SuccessfulExit: false} starts the kernel again only after a non-zero exit, so the switch
// must exit 1 whatever its teardown did, while a requested SIGTERM stop keeps exiting 0 (PR #292 review).

describe("daemonStartOptions: the restart the daemon wires (D42, 23u)", () => {
  it("under launchd, a restart request stops the started kernel once and exits 1; a second request does nothing", async () => {
    const stops: string[] = [];
    const exits: number[] = [];
    const o = daemonStartOptions([LAUNCHD_ARGUMENT, "--auth-provider", "api-key"], () => ({ stop: async () => void stops.push("stop") }), (e) => void exits.push(e.status));
    expect(o.authProviderId).toBe("api-key");
    expect(typeof o.onRestartRequested).toBe("function");
    o.onRestartRequested?.();
    o.onRestartRequested?.();
    await vi.waitFor(() => expect(exits).toEqual([RESTART_EXIT_STATUS]));
    expect(stops).toEqual(["stop"]);
  });

  it("a request before the kernel exists still exits 1, so launchd starts it again", async () => {
    const lines: string[] = [];
    const o = daemonStartOptions([LAUNCHD_ARGUMENT], () => undefined as unknown as { stop(): Promise<void> }, (e) => void lines.push(`${e.status} ${e.line}`));
    o.onRestartRequested?.();
    await vi.waitFor(() => expect(lines).toHaveLength(1));
    expect(lines[0]).toMatch(/^1 .*error while stopping to switch the auth provider/);
  });

  it("started by hand, no restart is wired: the choice applies at the next start", () => {
    expect(daemonStartOptions(["--auth-provider", "api-key"], () => ({ stop: async () => {} }), () => {})).toEqual({ authProviderId: "api-key" });
  });
});

describe("the auth-switch restart (D42)", () => {
  it("stops the kernel once, then exits non-zero so launchd starts it again", async () => {
    const order: string[] = [];
    const exits: { status: number; line: string }[] = [];
    await restartAfterStop(
      async () => void order.push("stop"),
      (exit) => {
        order.push("exit");
        exits.push(exit);
      },
    );
    expect(order).toEqual(["stop", "exit"]);
    expect(exits).toEqual([{ status: 1, line: "loomwright-studio-kernel: stopped to switch the auth provider; launchd starts it again" }]);
    expect(RESTART_EXIT_STATUS).toBe(1);
  });

  it("a teardown that throws still exits non-zero, naming the error, so the switch never leaves the kernel down", async () => {
    const exits: { status: number; line: string }[] = [];
    await restartAfterStop(
      async () => {
        throw new Error("store close failed\nsecond line");
      },
      (exit) => void exits.push(exit),
    );
    expect(exits).toEqual([
      { status: 1, line: "loomwright-studio-kernel: error while stopping to switch the auth provider (launchd starts it again; the next start reaps what was left): store close failed" },
    ]);
  });

  it("a requested SIGTERM stop that fails under launchd still exits 0: only the switch restarts", () => {
    expect(stopFailureExit(new Error("x"), "SIGTERM", "launchd").status).toBe(0);
    expect(restartExit(new Error("x")).status).toBe(1);
  });
});
