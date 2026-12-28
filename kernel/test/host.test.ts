// The one place for what only the computer can do (`src/host/`): the stand-in and the Mac's own host give the same
// answers, nothing on a stand-in starts a Mac program, no other file picks the Mac's version, and a computer with no
// host is refused. What the Mac's host starts is pinned in `host-mac-programs.test.ts`; the built daemon's one line is
// in `daemon-exit.test.ts`.
import childProcess from "node:child_process";
import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { hostname, tmpdir } from "node:os";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { API_TOKEN_KEYCHAIN_SERVICE } from "../src/api/token.js";
import { API_KEY_KEYCHAIN_SERVICE } from "../src/auth/api-key.js";
import { securityCliKeychain, securityCliKeychainDeleter, securityCliKeychainWriter } from "../src/auth/keychain.js";
import type { ExecFileSyncLike } from "../src/auth/keychain.js";
import { NoHostError, host, macHost, startHost, useHost } from "../src/host/index.js";
import type { Host } from "../src/host/index.js";
import { startKernel } from "../src/kernel.js";
import type { Kernel } from "../src/kernel.js";
import { getNotification, recordNotification } from "../src/notifications/index.js";
import { standInHost } from "./host-stand-in.js";
import type { StandInHost } from "./host-stand-in.js";
import { fakeSessions, makePluginDir, stubProvider } from "./session-fakes.js";

const SRC = fileURLToPath(new URL("../src", import.meta.url));

let tmp: string;
let before: Host | undefined;
beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), "studio-host-"));
  before = useHost(undefined);
});
afterEach(() => {
  useHost(before);
  rmSync(tmp, { recursive: true, force: true });
});

/** The Mac's own key code over a made-up `security`: its exit statuses, its trailing newline, its stdin line. */
function macKeys(): Host["secrets"] {
  const items = new Map<string, string>();
  const gone = (): never => {
    throw Object.assign(new Error("not found"), { status: 44 });
  };
  const exec: ExecFileSyncLike = (_file, args, o) => {
    if (args[0] === "find-generic-password") return items.has(args[2] as string) ? `${items.get(args[2] as string)}\n` : gone();
    if (args[0] === "delete-generic-password") return items.delete(args[2] as string) ? "" : gone();
    const add = /-s (\S+) -w (\S+)\n$/.exec(o.input ?? "") as RegExpExecArray;
    if (items.has(add[1] as string)) throw Object.assign(new Error("duplicate"), { status: 45 });
    items.set(add[1] as string, add[2] as string);
    return "";
  };
  return { ...securityCliKeychain(exec), ...securityCliKeychainWriter(exec), ...securityCliKeychainDeleter(exec) };
}

describe.each([
  ["the stand-in", (): Host => standInHost()],
  // Off a Mac its power code answers nothing and holds nothing; only its key program is made up, never the real one.
  ["the Mac's host", (): Host => ({ ...macHost(), secrets: macKeys() })],
])("%s", (_name, make) => {
  it("saves, reads and removes a key, and never replaces one", () => {
    const { secrets } = make();
    expect(secrets.read("svc")).toBeUndefined();
    expect(secrets.delete("svc")).toBe(false);
    secrets.add("svc", "acct", "made-up");
    expect(secrets.read("svc")).toBe("made-up");
    expect(() => secrets.add("svc", "acct", "other")).toThrow();
    expect(secrets.read("svc")).toBe("made-up");
    expect(secrets.delete("svc")).toBe(true);
    expect(secrets.read("svc")).toBeUndefined();
  });

  it("makes a new awake hold that is not held, and one never stops another", () => {
    const h = make();
    const [a, b] = [h.awake(), h.awake()];
    expect([a.held(), b.held()]).toEqual([false, false]);
    a.stop();
    expect(b.held()).toBe(false);
  });

  it("names the computer as the scripts beside it do", () => {
    expect(make().computerName()).toBe(hostname());
  });
});

describe("a kernel on a stand-in host", () => {
  let kernel: Kernel | undefined;
  afterEach(async () => {
    await kernel?.stop();
    kernel = undefined;
  });

  async function boot(computer: StandInHost): Promise<Kernel> {
    useHost(computer);
    // No reader, writer, deleter, notifier or hold is passed in: every one is the shipped default.
    kernel = await startKernel(
      { dataDir: join(tmp, "data"), env: { PATH: "/usr/bin:/bin" }, sessions: { loomwrightPath: makePluginDir(tmp), stopGraceMs: 10 } },
      { sessionDeps: fakeSessions().deps, selectAuthProvider: async () => stubProvider(), availableProviderIds: async () => ["api-key"], loopDeps: { tickMs: 10 } },
    );
    return kernel;
  }

  it("saves, replaces and removes keys, posts, and holds awake through it, and no Mac program is started", async () => {
    const started: string[] = [];
    for (const name of ["spawn", "execFile", "execFileSync"] as const) {
      const real = childProcess[name] as (...a: unknown[]) => unknown;
      vi.spyOn(childProcess, name).mockImplementation(((...a: unknown[]) => {
        started.push(String(a[0]));
        return real(...a);
      }) as never);
    }
    syncBuiltinESMExports();
    try {
      const computer = standInHost();
      const k = await boot(computer);
      const token = computer.keys.get(API_TOKEN_KEYCHAIN_SERVICE) as string;
      expect(token).toMatch(/^[0-9a-f]{64}$/);
      const call = (method: string, path: string, body?: unknown): Promise<Response> =>
        fetch(`http://127.0.0.1:${k.api.port}${path}`, { method, headers: { Authorization: `Bearer ${token}`, "content-type": "application/json" }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });

      for (const letter of ["a", "b"]) {
        const key = `sk-ant-api03-${letter.repeat(90)}`;
        expect((await call("PUT", "/settings/api-key", { key })).status).toBe(200);
        expect(computer.keys.get(API_KEY_KEYCHAIN_SERVICE)).toBe(key);
      }
      expect(host().secrets.delete(API_KEY_KEYCHAIN_SERVICE)).toBe(true);
      expect(host().secrets.read(API_KEY_KEYCHAIN_SERVICE)).toBeUndefined();

      const { id } = recordNotification(k.store, { source: "kernel:test", title: "t", body: "b" }, new Date());
      await vi.waitFor(() => expect(getNotification(k.store, id)?.delivery_status).toBe("delivered"), { timeout: 5_000 });
      expect(computer.posted).toContainEqual({ id, title: "t", body: "b" });

      expect(await (await call("PUT", "/power/keep-awake", { choice: "hour" })).json()).toMatchObject({ keep_awake: { holding: true } });
      expect(await (await call("PUT", "/power/keep-awake", { choice: "off" })).json()).toMatchObject({ keep_awake: { holding: false } });
      expect((await call("GET", "/health")).status).toBe(200);

      expect(started.filter((f) => /\/(security|osascript|terminal-notifier|caffeinate|pmset|ioreg|sysctl|vm_stat|top)$/.test(f))).toEqual([]);
    } finally {
      vi.restoreAllMocks();
      syncBuiltinESMExports();
    }
  });
});

describe("picking the host", () => {
  it("a Mac gets the Mac's, once", () => {
    const first = startHost("darwin");
    expect(startHost("darwin")).toBe(first);
    expect(host()).toBe(first);
    expect(first.computer).toBe("mac");
  });

  it("any other computer is refused, and nothing is picked", () => {
    for (const platform of ["linux", "win32"]) expect(() => startHost(platform)).toThrow(NoHostError);
    expect(() => host()).toThrow(/no host was picked/);
  });

  it("a host set before the start is the one used, whatever the computer", () => {
    const mine = standInHost();
    useHost(mine);
    expect(startHost("linux")).toBe(mine);
  });
});

describe("only the Mac's own files know the Mac", () => {
  const MAC_FILES = ["auth/keychain.ts", "notifications/notifier.ts", "health/power.ts", "health/keep-awake.ts"];
  /** Files that name a program without starting it: a word of the app's contract, a name in the process table, a hint after a Mac install, and the safety gate's list of programs that run another. */
  const NAMES_ONLY = ["gui/settings.ts", "health/groups.ts", "service/launchd.ts", "sessions/windows-names.ts"];
  /** Every source file but the host's own, without its comments. */
  const files = (readdirSync(SRC, { recursive: true, encoding: "utf8" }) as string[])
    .filter((f) => f.endsWith(".ts") && !f.startsWith("host/"))
    .map((f) => ({ file: relative(".", f), code: readFileSync(join(SRC, f), "utf8").replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|\s)\/\/.*$/gm, "") }));

  it("no other file names the Keychain, notification, awake or battery program", () => {
    const naming = files.filter((f) => /\/usr\/bin\/security|\bcaffeinate\b|\bpmset\b|\bosascript\b/.test(f.code)).map((f) => f.file);
    expect(naming.filter((f) => !MAC_FILES.includes(f)).sort()).toEqual([...NAMES_ONLY].sort());
  });

  it("no other file picks the Mac's version as its default", () => {
    const macOnly = /\b(securityCliKeychain(Writer|Deleter)?|caffeinateHold|chooseNotifier|readPower|readBattery|readAsleepSinceBoot|readOsSleep)\(/;
    const calls = files.filter((f) => macOnly.test(f.code.replace(/export (async )?function \w+\(/g, ""))).map((f) => f.file);
    expect(calls).toEqual(["notifications/notifier.ts"]);
    expect(files.filter((f) => /\b(REAL_DEPS|hostname\(\))/.test(f.code)).map((f) => f.file).sort()).toEqual(["health/index.ts", "health/sample.ts"]);
  });
});
