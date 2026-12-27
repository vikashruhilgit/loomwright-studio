// Pins what the kernel starts on a Mac for what only the computer can do: which program, with which arguments, which
// input and which time limit. A whole kernel runs on its shipped defaults (no reader, writer, notifier or hold is
// passed in); `node:child_process` and the platform are intercepted, so no Mac program runs and the test also runs on
// Linux. Written against the kernel as it was before `src/host/` existed, and unchanged since but for `useHost`.
import type { ChildProcess, SpawnOptions } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";

interface Started {
  readonly file: string;
  readonly args: readonly string[];
  readonly input: string | null;
  readonly timeout: number | null;
}

const mac = vi.hoisted(() => ({
  started: [] as { file: string; args: readonly string[]; input: string | null; timeout: number | null }[],
  /** The made-up Keychain, by service. */
  keys: new Map<string, string>(),
  /** What each reading program prints, by its base name. */
  prints: new Map<string, string>(),
  dir: "",
  clickNotifier: false,
}));

const MAC_PROGRAMS = ["security", "osascript", "terminal-notifier", "caffeinate", "pmset", "ioreg", "sysctl", "vm_stat", "top"];

vi.mock("node:os", async (original) => ({ ...(await original<typeof import("node:os")>()), platform: () => "darwin" }));
vi.mock("node:fs", async (original) => {
  const fs = await original<typeof import("node:fs")>();
  return {
    ...fs,
    accessSync: (path: string, mode?: number) => {
      if (path === "/usr/bin/osascript") return;
      if (path.endsWith("/terminal-notifier")) {
        if (mac.clickNotifier && path.startsWith("/opt/homebrew/")) return;
        throw new Error("ENOENT");
      }
      fs.accessSync(path, mode);
    },
  };
});
vi.mock("node:child_process", async (original) => {
  const cp = await original<typeof import("node:child_process")>();
  const { basename } = await import("node:path");
  const nameOf = (file: string): string | undefined => (MAC_PROGRAMS.includes(basename(file)) ? basename(file) : undefined);
  const note = (file: string, args: readonly string[], o?: { input?: string; timeout?: number }): void =>
    void mac.started.push({ file, args: [...args], input: o?.input ?? null, timeout: o?.timeout ?? null });
  const missing = (): Error => Object.assign(new Error("not found"), { status: 44, signal: null });
  const security = (args: readonly string[], input: string | undefined): string => {
    if (args[0] === "find-generic-password") {
      const value = mac.keys.get(args[2] as string);
      if (value === undefined) throw missing();
      return `${value}\n`;
    }
    if (args[0] === "delete-generic-password") {
      if (!mac.keys.delete(args[2] as string)) throw missing();
      return "";
    }
    const add = /^add-generic-password -a \S+ -s (\S+) -w (\S+)\n$/.exec(input ?? "");
    if (add !== null) mac.keys.set(add[1] as string, add[2] as string);
    return "";
  };
  const execFileSync = (file: string, args: readonly string[], o: { input?: string; timeout?: number }): unknown => {
    const name = nameOf(file);
    if (name === undefined) return (cp.execFileSync as (...a: unknown[]) => unknown)(file, args, o);
    note(file, args, o);
    return name === "security" ? security(args, o.input) : (mac.prints.get(name) ?? "");
  };
  const execFile = (file: string, args: readonly string[], o: { timeout?: number }, done: (e: Error | null, out: string, err: string) => void): unknown => {
    const name = nameOf(file);
    if (name === undefined) return (cp.execFile as (...a: unknown[]) => unknown)(file, args, o, done);
    note(file, args, o);
    setImmediate(() => done(null, mac.prints.get(name) ?? "", ""));
    return undefined;
  };
  const spawn = (file: string, args: readonly string[], o: SpawnOptions): ChildProcess => {
    const name = nameOf(file);
    if (name === undefined) return cp.spawn(file, args, o);
    note(file, args);
    // A plain stand-in process: one that stays for the awake hold, one that prints for every other.
    return name === "caffeinate" ? cp.spawn("/bin/sleep", ["60"], o) : cp.spawn("/bin/cat", mac.prints.has(name) ? [join(mac.dir, name)] : [], o);
  };
  return { ...cp, default: { ...cp, execFileSync, execFile, spawn }, execFileSync, execFile, spawn };
});

// The run-wide setup already loaded some kernel modules with the real `child_process`.
vi.resetModules();
const { startKernel } = await import("../src/kernel.js");
const { recordNotification } = await import("../src/notifications/index.js");
const { detectSystemWake } = await import("../src/loop/system-wake.js");
const { macStateLine } = await import("../src/health/mac-state.js");
const { fakeSessions, makePluginDir, stubProvider } = await import("./session-fakes.js");
type Kernel = Awaited<ReturnType<typeof startKernel>>;

const TOKEN_ITEM = "loomwright-studio-api";
const KEY_ITEM = "loomwright-studio-api-key";
const MADE_UP_KEY = `sk-ant-api03-${"a".repeat(90)}`;
const NOTICE_SCRIPT = ["-e", "on run argv", "-e", "display notification (item 2 of argv) with title (item 1 of argv)", "-e", "end run", "--"];

const realPlatform = Object.getOwnPropertyDescriptor(process, "platform") as PropertyDescriptor;
let tmp: string;
let kernel: Kernel | undefined;

beforeAll(() => {
  // SQLite picks its binary by platform, once: let it pick the real one first.
  new Database(":memory:").close();
  Object.defineProperty(process, "platform", { ...realPlatform, value: "darwin" });
  tmp = mkdtempSync(join(tmpdir(), "host-mac-programs-"));
  mac.dir = tmp;
  const prints: Record<string, string> = {
    pmset: "Now drawing from 'AC Power'\n -InternalBattery-0 (id=1)\t80%; charging; 1:00 remaining present: true\n",
    ioreg: '    "AppleClamshellState" = No\n    "System Capabilities" = 15\n',
    sysctl: "total = 4096.00M  used = 1024.00M  free = 3072.00M  (encrypted)\n",
    vm_stat: "Mach Virtual Memory Statistics: (page size of 16384 bytes)\n",
    top: "PID MEM\n1 10M\n",
  };
  for (const [name, text] of Object.entries(prints)) {
    mac.prints.set(name, text);
    writeFileSync(join(tmp, name), text);
  }
});
afterEach(async () => {
  await kernel?.stop();
  kernel = undefined;
});
afterAll(() => {
  Object.defineProperty(process, "platform", realPlatform);
  rmSync(tmp, { recursive: true, force: true });
});

/** The distinct starts of `names`, in order of first start. */
function startsOf(...names: string[]): Started[] {
  const seen = new Map<string, Started>();
  for (const s of mac.started) if (names.some((n) => s.file.endsWith(`/${n}`))) seen.set(JSON.stringify(s), s);
  return [...seen.values()];
}
const start = (file: string, args: readonly string[], timeout: number | null = null, input: string | null = null): Started => ({ file, args, input, timeout });
const find = (service: string): Started => start("/usr/bin/security", ["find-generic-password", "-s", service, "-w"], 10_000);

async function boot(name: string): Promise<{ call: (method: string, path: string, body?: unknown) => Promise<Response> }> {
  mac.started.length = 0;
  const dir = join(tmp, name);
  kernel = await startKernel(
    { dataDir: dir, env: { PATH: "/usr/bin:/bin" }, sessions: { loomwrightPath: makePluginDir(dir), stopGraceMs: 10 } },
    { sessionDeps: fakeSessions().deps, selectAuthProvider: async () => stubProvider(), availableProviderIds: async () => ["api-key"], loopDeps: { tickMs: 10 }, randomBytes: (n) => Buffer.alloc(n, 0xab) },
  );
  const port = kernel.api.port;
  return {
    call: (method, path, body) =>
      fetch(`http://127.0.0.1:${port}${path}`, {
        method,
        headers: { Authorization: `Bearer ${mac.keys.get(TOKEN_ITEM) as string}`, "content-type": "application/json" },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      }),
  };
}

describe("what the kernel starts on a Mac, on its shipped defaults", () => {
  // First: the power watch is one for the process and reads every few seconds.
  it("power, sleep and keep awake", async () => {
    const { call } = await boot("power");
    await vi.waitFor(() => expect(startsOf("pmset")).toHaveLength(1), { timeout: 5_000 });
    await vi.waitFor(async () => expect(((await (await call("GET", "/power")).json()) as { power: { power: unknown } | null }).power?.power).toMatchObject({ plugged_in: true, battery_percent: 80 }), { timeout: 5_000 });
    expect(startsOf("ioreg", "pmset")).toEqual([start("/usr/sbin/ioreg", ["-r", "-n", "IOPMrootDomain", "-d", "1"], 5_000), start("/usr/bin/pmset", ["-g", "batt"], 5_000)]);

    expect((await call("PUT", "/power/keep-awake", { choice: "hour" })).status).toBe(200);
    expect(startsOf("caffeinate")).toEqual([start("/usr/bin/caffeinate", ["-i", "-w", String(process.pid)])]);
    expect((await call("PUT", "/power/keep-awake", { choice: "off" })).status).toBe(200);

    // The sleep check and the Manager's line, on their default readers.
    const store = (kernel as Kernel).store;
    mac.started.length = 0;
    detectSystemWake(store, new Date(Date.now() + 3_600_000));
    macStateLine(store, new Date());
    expect(startsOf("sysctl", "ioreg", "pmset")).toEqual([
      start("/usr/sbin/sysctl", ["kern.boottime", "kern.monotonicclock_usecs", "hw.tbfrequency"], 1_000),
      start("/usr/sbin/sysctl", ["-n", "kern.sleeptime", "kern.waketime"], 2_000),
      start("/usr/sbin/ioreg", ["-r", "-n", "IOPMrootDomain", "-d", "1"], 1_000),
      start("/usr/bin/pmset", ["-g", "batt"], 1_000),
    ]);
  });

  it("saved keys: the API token is looked for, added and read back; an owner's key is replaced by delete then add", async () => {
    mac.keys.clear();
    const { call } = await boot("keys");
    const add = (service: string, secret: string, account = "loomwright-studio"): Started => start("/usr/bin/security", ["-i"], 10_000, `add-generic-password -a ${account} -s ${service} -w ${secret}\n`);
    // Two reads that are the same start are one entry here; the order of the raw starts shows the read-back.
    expect(mac.started.filter((s) => s.args[2] === TOKEN_ITEM || s.args[0] === "-i")).toEqual([find(TOKEN_ITEM), add(TOKEN_ITEM, "ab".repeat(32)), find(TOKEN_ITEM)]);

    mac.keys.set(KEY_ITEM, `sk-ant-api03-${"b".repeat(90)}`);
    mac.started.length = 0;
    expect((await call("PUT", "/settings/api-key", { key: MADE_UP_KEY })).status).toBe(200);
    const writes = mac.started.filter((s) => s.args[0] !== "find-generic-password" && s.file === "/usr/bin/security");
    expect(writes).toEqual([start("/usr/bin/security", ["delete-generic-password", "-s", KEY_ITEM], 10_000), add(KEY_ITEM, MADE_UP_KEY, "api-key")]);
    expect(mac.keys.get(KEY_ITEM)).toBe(MADE_UP_KEY);
  });

  it("notifications: osascript with the text as arguments, or terminal-notifier when it is installed", async () => {
    await boot("notices");
    const k = kernel as Kernel;
    const posted = async (title: string): Promise<void> => {
      recordNotification(k.store, { source: "kernel:test", title, body: "the body" }, new Date());
      await vi.waitFor(() => expect(k.store.prepare("SELECT delivery_status FROM notifications WHERE title = ?").pluck().get(title)).not.toBe("pending"), { timeout: 5_000 });
    };
    await posted("plain");
    expect(startsOf("osascript", "terminal-notifier")).toEqual([start("/usr/bin/osascript", [...NOTICE_SCRIPT, "plain", "the body"])]);
    mac.started.length = 0;
    mac.clickNotifier = true;
    try {
      await posted("click");
    } finally {
      mac.clickNotifier = false;
    }
    expect(startsOf("osascript", "terminal-notifier")).toEqual([
      start("/opt/homebrew/bin/terminal-notifier", ["-title", '"click"', "-group", '"loomwright-studio-notification-2"', "-open", expect.stringMatching(/^"loomwright-studio:\/\/.*2"$/) as unknown as string]),
    ]);
  });

  it("machine figures", async () => {
    const { call } = await boot("health");
    const health = (await (await call("GET", "/health")).json()) as { health: { memory: { swap_used_mb: number } } };
    expect(health.health.memory.swap_used_mb).toBe(1024);
    expect((await call("GET", "/health/groups")).status).toBe(200);
    expect(startsOf("vm_stat", "top")).toEqual([start("/usr/bin/vm_stat", []), start("/usr/bin/top", ["-l", "1", "-F", "-R", "-stats", "pid,mem"])]);
    const sysctl = startsOf("sysctl").filter((s) => s.timeout === null);
    expect(sysctl).toEqual([start("/usr/sbin/sysctl", ["-n", "vm.swapusage"]), start("/usr/sbin/sysctl", ["-n", "kern.memorystatus_vm_pressure_level"])]);
  });
});
