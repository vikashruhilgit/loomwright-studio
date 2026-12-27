// The test run's notifier guard: while `STUDIO_LIVE` is not "1", no test can
// spawn `terminal-notifier` or `osascript`, nor `/usr/bin/security`, the
// owner's real Keychain (`keychain.ts`'s `SECURITY_BIN`; a wave 2 test once
// stored a fixture GitHub App there through a shipped default writer), nor a
// `claude plugin …` command (D62's Update Loomwright, `plugin-update.ts`'s
// default runner: on 2026-12-10 a cockpit test reached the machine's real
// `claude` and ran `claude plugin marketplace update atelier` over the
// network, a child that outlived the test). `installNotifierGuard()` wraps
// `spawn`, `spawnSync`, `execFile`, `execFileSync` (the file argument, or the
// command's first word when the options say `shell: true`) and `exec`,
// `execSync` (the command string's first word) on `node:child_process` and
// syncs the patch into the ESM namespace, so `notifier.ts`'s own named `spawn`
// import is wrapped too, and wraps the promisified form of `exec` / `execFile`
// (skipping one that points at itself, as it does in a Playwright worker).
// `guardChildProcess(cp)` does the wrapping on any such record, so a test can
// apply it to a stand-in. A refused call throws synchronously (no
// process exists) and is recorded; `assertNoNotifierRefusals()` turns the
// record into a failing test. Only the executable is looked at, never the
// arguments (but a `claude` binary whose first argument is `plugin` is
// refused): a `/bin/sh -c` whose script mentions osascript still runs.
//
// No vitest hooks here: `setup-no-real-notifier.ts` (wired by
// `kernel/vitest.config.ts`) installs it and registers the hooks. All state
// sits on one `globalThis` record, so a second evaluation of this module in a
// worker shares the refusal list with the wrapper already installed.
// See `docs/architecture/notifications.md#testing`.
import { createRequire, syncBuiltinESMExports } from "node:module";
import { basename } from "node:path";
import { promisify } from "node:util";
import { SECURITY_BIN, securityCliKeychain, securityCliKeychainDeleter, securityCliKeychainWriter } from "../src/auth/keychain.js";
import { hostInUse, useHost } from "../src/host/current.js";
import { OSASCRIPT_PATH, TERMINAL_NOTIFIER_PATHS, chooseNotifier, postNotification } from "../src/notifications/notifier.js";
import { standInHost } from "./host-stand-in.js";

/** The shared record: the refusals not yet taken, and whether the wrapper is in place. */
interface GuardRecord {
  installed: boolean;
  readonly refusals: { file: string }[];
}

const RECORD_KEY = Symbol.for("studio.notifierGuard");
/** Marks a function this guard already wrapped, so nothing is wrapped twice. */
const WRAPPED = Symbol.for("studio.notifierGuard.wrapped");

const REFUSED_NAMES: ReadonlySet<string> = new Set(["terminal-notifier", "osascript"]);
const REFUSED_PATHS: ReadonlySet<string> = new Set([...TERMINAL_NOTIFIER_PATHS, OSASCRIPT_PATH]);
/** The real Keychain: refused by path or by name, like a notifier, with its own message. */
const KEYCHAIN_NAMES: ReadonlySet<string> = new Set(["security"]);
const KEYCHAIN_PATHS: ReadonlySet<string> = new Set([SECURITY_BIN]);

function record(): GuardRecord {
  const g = globalThis as { [RECORD_KEY]?: GuardRecord };
  let r = g[RECORD_KEY];
  if (r === undefined) {
    r = { installed: false, refusals: [] };
    g[RECORD_KEY] = r;
  }
  return r;
}

/** On unless `STUDIO_LIVE` is "1" (the live harnesses' own test). */
export function notifierGuardEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.STUDIO_LIVE !== "1";
}

/** Whether this process's `node:child_process` is wrapped. */
export function notifierGuardInstalled(): boolean {
  return record().installed;
}

/** The refusals recorded since the last take, cleared. */
export function takeNotifierRefusals(): readonly { file: string }[] {
  return record().refusals.splice(0);
}

/** Throws, naming each refused binary, when a real notifier, the real Keychain or a claude plugin command was refused since the last take (and clears the list). */
export function assertNoNotifierRefusals(): void {
  const refused = takeNotifierRefusals();
  if (refused.length > 0) throw new Error(`a real notifier, Keychain or claude plugin command was refused in this test: ${refused.map((r) => r.file).join(", ")}`);
}

function refusedNotifier(file: string): boolean {
  return REFUSED_NAMES.has(basename(file)) || REFUSED_PATHS.has(file);
}

function refusedKeychain(file: string): boolean {
  return KEYCHAIN_NAMES.has(basename(file)) || KEYCHAIN_PATHS.has(file);
}

/** A Claude Code plugin command: a `claude` binary (by name, any folder) whose first argument is `plugin`. */
function refusedPluginCommand(file: string, firstArg: unknown): boolean {
  return basename(file) === "claude" && firstArg === "plugin";
}

/** Records and throws when `file` is a notifier, the Keychain or `claude plugin …`; otherwise returns. */
function check(file: unknown, firstArg: unknown): void {
  if (typeof file !== "string") return;
  if (refusedPluginCommand(file, firstArg)) {
    record().refusals.push({ file });
    throw new Error(
      `real claude plugin command refused in a test run: ${file} plugin … (set STUDIO_LIVE=1 for a live harness, or inject an updateRunner: kernel/src/loomwright/plugin-update.ts)`,
    );
  }
  if (refusedNotifier(file)) {
    record().refusals.push({ file });
    throw new Error(
      `real notifier refused in a test run: ${file} (set STUDIO_LIVE=1 for a live harness, or inject a stub notifier: docs/architecture/notifications.md#testing)`,
    );
  }
  if (refusedKeychain(file)) {
    record().refusals.push({ file });
    throw new Error(`real Keychain refused in a test run: ${file} (set STUDIO_LIVE=1 for a live harness, or inject a Keychain reader, writer or deleter)`);
  }
}

const unquote = (word: string): string => word.replace(/^(['"])(.*)\1$/, "$2");

/** A shell command string's executable (its first word) and first argument (its second), without surrounding quotes. */
function firstWords(command: unknown): readonly [unknown, unknown] {
  if (typeof command !== "string") return [command, undefined];
  const words = command.trim().split(/\s+/, 2);
  return [unquote(words[0] ?? ""), words[1] === undefined ? undefined : unquote(words[1])];
}

type AnyFn = (...args: unknown[]) => unknown;
/** Picks the executable a call would run, and its first argument, from the call's arguments. */
type Executable = (args: readonly unknown[]) => readonly [unknown, unknown];

function isOptions(value: unknown): value is { shell?: unknown } {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * The executable of a by-file call (`spawn(file, args?, options?)` and kin):
 * the file, or the command's first word when `options.shell` is truthy (node
 * then joins the file and any array args into one shell command string).
 */
function byFile(args: readonly unknown[]): readonly [unknown, unknown] {
  const options = isOptions(args[1]) ? args[1] : isOptions(args[2]) ? args[2] : undefined;
  const list: readonly unknown[] = Array.isArray(args[1]) ? args[1] : [];
  return options?.shell ? firstWords([args[0], ...list].join(" ")) : [args[0], list[0]];
}

/** The executable of a by-command call (`exec(command, …)`): the command's first word. */
function byCommand(args: readonly unknown[]): readonly [unknown, unknown] {
  return firstWords(args[0]);
}

function guarded(original: AnyFn, executable: Executable): AnyFn {
  const wrapper = function (this: unknown, ...args: unknown[]): unknown {
    const [file, firstArg] = executable(args);
    check(file, firstArg);
    return original.apply(this, args);
  };
  Object.defineProperty(wrapper, "name", { value: original.name });
  Object.defineProperty(wrapper, WRAPPED, { value: true });
  // `exec` / `execFile` carry a custom promisified form; guard it too, or `promisify(execFile)` would bypass the guard.
  // `util.promisify` points that form at itself once anything promisifies it (Playwright's runner does, before any
  // spec loads): a form that is the function itself is left alone (else this recurses without end), so `promisify`
  // builds its generic form around this wrapper, and a form already guarded is reused, not wrapped again.
  const custom = (original as { [promisify.custom]?: AnyFn })[promisify.custom];
  if (typeof custom === "function" && custom !== original)
    Object.defineProperty(wrapper, promisify.custom, { value: WRAPPED in custom ? custom : guarded(custom, executable), configurable: true });
  return wrapper;
}

const BY_FILE = ["spawn", "spawnSync", "execFile", "execFileSync"] as const;
const BY_COMMAND = ["exec", "execSync"] as const;

/**
 * Wrap the spawning functions of a `node:child_process`-shaped record in
 * place. A function already wrapped is left as it is, so a second application
 * is a no-op. `installNotifierGuard()` applies it to the real module; a test
 * passes a stand-in.
 */
export function guardChildProcess(cp: Record<string, unknown>): void {
  for (const name of BY_FILE) {
    const original = cp[name];
    if (typeof original === "function" && !(WRAPPED in original)) cp[name] = guarded(original as AnyFn, byFile);
  }
  for (const name of BY_COMMAND) {
    const original = cp[name];
    if (typeof original === "function" && !(WRAPPED in original)) cp[name] = guarded(original as AnyFn, byCommand);
  }
}

/**
 * The test run's host, on every system: the stand-in, but its keys and notices are the shipped ones, which this guard
 * refuses. So a test that reaches a default still fails with its name. A test that needs keys passes its own.
 */
function installTestHost(): void {
  if (hostInUse() !== undefined) return;
  useHost({
    ...standInHost(),
    secrets: { ...securityCliKeychain(), ...securityCliKeychainWriter(), ...securityCliKeychainDeleter() },
    notices: { choice: () => chooseNotifier(), post: (n) => postNotification(n, "") },
  });
}

/**
 * Wrap `node:child_process` once per process (a no-op when the record says
 * it is installed, or when the guard is disabled), then sync the patch into
 * the builtin's ESM namespace so named imports see it.
 */
export function installNotifierGuard(): void {
  if (!notifierGuardEnabled()) return;
  installTestHost();
  const r = record();
  if (r.installed) return;
  guardChildProcess(createRequire(import.meta.url)("node:child_process") as Record<string, unknown>);
  syncBuiltinESMExports();
  r.installed = true;
}
