// Where the kernel is, its token, and whether it is alive: the one place the main process asks. `kernel-connection.ts`
// makes every call through a `KernelPlace` and knows nothing of the system the kernel runs on.
//
// Alive means the kernel answered a call that carried the token; only the connection can say that. A place may first say
// that there is no kernel to ask (`not_installed`, `daemon_not_running`), so no token is read or sent for nothing.
//
// On this Mac the place mirrors the `studio` CLI (docs/ARCHITECTURE.md §Loopback API):
//
//   1. read `<dataDir>/api.json` (pid + port, never a token);
//   2. check that pid is alive (`kill(pid, 0)`): a quick first look, and only here, because a pid means nothing on
//      another system;
//   3. read the bearer token from the Keychain item `loomwright-studio-api` through `/usr/bin/security` (an argument
//      array, never a shell).
//
// On Windows the place is the keeper (`keeper/`), which started the kernel and holds its token.
//
// A token goes to the connection and nowhere else: never logged, never in an error, never in `where()`'s answer.
//
// Seams, for the fixture kernel only, read from the MAIN process's environment (Playwright's `electron.launch({ env })`
// sets it; the renderer can never reach it): `STUDIO_DATA_DIR` (the kernel's own override, so the app and the CLI always
// agree on the data dir) and, in an unpackaged run only, `STUDIO_APP_FIXTURE_TOKEN` in place of the Keychain read.
import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import type { KernelConnectionState } from "../src/api/contract";
import { askKeeper } from "./keeper/door";
import type { KeeperAnswer } from "./keeper/door";

/** The Keychain item (service name) the kernel keeps its API token in. */
export const API_TOKEN_KEYCHAIN_SERVICE = "loomwright-studio-api";

/** The kernel's data dir override (`DATA_DIR_ENV` in `kernel/src/store/store.ts`). */
export const DATA_DIR_ENV = "STUDIO_DATA_DIR";
export const DEFAULT_DATA_DIR_NAME = ".loomwright-studio";
export const API_INFO_FILENAME = "api.json";

/** The fixture kernel's token, honoured only in an unpackaged run (`app.isPackaged` false). */
export const FIXTURE_TOKEN_ENV = "STUDIO_APP_FIXTURE_TOKEN";

export const SECURITY_BIN = "/usr/bin/security";
/** `security find-generic-password` exits 44 when the item does not exist. */
const SECURITY_ITEM_NOT_FOUND_STATUS = 44;
const KEYCHAIN_READ_TIMEOUT_MS = 10_000;

/** Why there is no kernel to call: the connection's own states, without `connected`. */
export type NoKernel = Exclude<KernelConnectionState, { readonly state: "connected" }>;

/** The port on 127.0.0.1 a kernel should answer on, or why there is none to ask. `found` is not yet "alive". */
/** `also`: the ports it listens on beside the API's. Missing where the kernel doesn't say, which is not the same as none. */
export type FoundKernel = { readonly state: "found"; readonly port: number; readonly also?: readonly number[] };
export type KernelWhere = FoundKernel | NoKernel;

export interface KernelPlace {
  /** Where the kernel is, read fresh on every call. Never carries the token. */
  where(): Promise<KernelWhere>;
  /** The token: `undefined` when there is none; throws (with no secret in it) when the read fails. Asked only with the answer in which `where()` found the kernel. */
  token(found: FoundKernel): Promise<string | undefined>;
}

/** The data dir: `STUDIO_DATA_DIR` when set and non-empty, else `~/.loomwright-studio` (the kernel's `resolveDataDir`). */
export function resolveDataDir(env: Readonly<Record<string, string | undefined>>, homeDir: string = homedir()): string {
  const override = env[DATA_DIR_ENV];
  if (override !== undefined && override !== "") return resolve(override);
  return join(homeDir, DEFAULT_DATA_DIR_NAME);
}

/** Reads the token: the value, `undefined` when the item does not exist; throws (with no secret in it) when the read fails. */
export type TokenReader = () => Promise<string | undefined>;

/** The real reader: `/usr/bin/security find-generic-password -s loomwright-studio-api -w`. */
export function keychainTokenReader(): TokenReader {
  return () =>
    new Promise((done, fail) => {
      execFile(
        SECURITY_BIN,
        ["find-generic-password", "-s", API_TOKEN_KEYCHAIN_SERVICE, "-w"],
        { encoding: "utf8", timeout: KEYCHAIN_READ_TIMEOUT_MS },
        (err, stdout) => {
          if (err !== null) {
            const code = (err as { code?: unknown }).code;
            // Deliberately drop `err` and its output: only the fact of failure crosses.
            if (code === SECURITY_ITEM_NOT_FOUND_STATUS) done(undefined);
            else fail(new Error("the Keychain read failed"));
            return;
          }
          // `-w` prints the secret and one newline: exactly that newline is removed.
          done(stdout.endsWith("\n") ? stdout.slice(0, -1) : stdout);
        },
      );
    });
}

/** The token reader for this run: the fixture's (unpackaged runs only) or the Keychain's. */
export function tokenReaderFor(
  env: Readonly<Record<string, string | undefined>>,
  isPackaged: boolean,
  keychain: () => TokenReader = keychainTokenReader,
): TokenReader {
  const fixture = env[FIXTURE_TOKEN_ENV];
  if (!isPackaged && fixture !== undefined && fixture !== "") return async () => fixture;
  return keychain();
}

function defaultIsPidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    // ESRCH: no such process. EPERM: another user's, never this user's kernel.
    return false;
  }
}

export interface MacKernelPlaceDeps {
  readonly dataDir: string;
  readonly readToken: TokenReader;
  readonly isPidAlive?: (pid: number) => boolean;
}

/** The kernel on this Mac. Holds no state between calls: every call re-reads api.json and the token. */
export function macKernelPlace(deps: MacKernelPlaceDeps): KernelPlace {
  const isPidAlive = deps.isPidAlive ?? defaultIsPidAlive;
  const unreadable: NoKernel = { state: "unreachable", reason: "api_info_unreadable" };
  return {
    async where() {
      let raw: string;
      try {
        raw = await readFile(join(deps.dataDir, API_INFO_FILENAME), "utf8");
      } catch (err) {
        if ((err as { code?: unknown }).code === "ENOENT") return { state: "not_installed", dataDir: deps.dataDir };
        return unreadable;
      }
      let info: unknown;
      try {
        info = JSON.parse(raw);
      } catch {
        return unreadable;
      }
      const { port, pid, also } = (typeof info === "object" && info !== null ? info : {}) as { port?: unknown; pid?: unknown; also?: unknown };
      if (typeof port !== "number" || !Number.isInteger(port) || port < 1 || port > 65_535 || typeof pid !== "number" || !Number.isInteger(pid) || pid < 1) return unreadable;
      // Before the token is read or sent: a stale api.json (left by a kill -9) names a dead pid.
      if (!isPidAlive(pid)) return { state: "unreachable", reason: "daemon_not_running" };
      return { state: "found", port, ...(Array.isArray(also) && also.every((one) => Number.isInteger(one)) ? { also: also as number[] } : {}) };
    },
    token: deps.readToken,
  };
}

/** The kernel in Studio's Linux on a Windows PC, as the keeper whose folder is `keeperDir` tells it. */
export function windowsKernelPlace(keeperDir: string, ask: (dir: string) => Promise<KeeperAnswer | undefined> = askKeeper): KernelPlace {
  // By the answer that gave the port: the window, the tray and the heartbeat ask at the same time.
  const tokens = new WeakMap<FoundKernel, string>();
  return {
    async where() {
      const now = await ask(keeperDir);
      if (now?.state !== "running") return { state: "unreachable", reason: "daemon_not_running" };
      const found: FoundKernel = { state: "found", port: now.port };
      tokens.set(found, now.token);
      return found;
    },
    token: async (found) => tokens.get(found),
  };
}

/** The kernel of a test (`STUDIO_APP_FIXTURE_TOKEN`, unpackaged runs only) is found through its data folder on any computer. */
export function usesFixtureKernel(env: Readonly<Record<string, string | undefined>>, isPackaged: boolean): boolean {
  return !isPackaged && (env[FIXTURE_TOKEN_ENV] ?? "") !== "";
}
