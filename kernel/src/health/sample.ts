// One System health reading (D70). When the active Loomwright has `scripts/machine-health.sh`, its `--json` sample is
// the numbers (so Loomwright's holds and this page never disagree about a number) and the kernel adds only what
// Loomwright can't know, Studio's own sessions, and its own read of the memory in use (`vm_stat`). Otherwise the kernel
// reads its own minimal sample: Node `os` for load, CPUs and memory, `sysctl` (macOS) or `/proc/meminfo` (Linux) for
// swap and pressure, `df` for disk, `ps` and `lsof` for the top processes. Every tool runs with `LC_ALL=C TZ=UTC`, a
// timeout, and never a shell. A tool that fails leaves its field null and says so; a reading never throws.
// Deterministic and token-free (no model is involved).
import { spawn } from "node:child_process";
import type { SpawnOptions } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { cpus, freemem, homedir, loadavg, platform, tmpdir, totalmem } from "node:os";
import { join, resolve } from "node:path";
import { host } from "../host/current.js";
import { ownUid, signalWork, spawnWork, workHome, workStarter } from "../sessions/work-user.js";
import { type LiveStudioSession, type StudioSelf, attributeProcesses, topPids } from "./attribute.js";
import { parseAdmission, readLoomwrightMachine } from "./loomwright-sample.js";
import { PS_ARGS, parseDf, parseDfUsed, parseLsofCwd, parseMeminfo, parsePressureLevel, parsePs, parseSwapUsage, parseVmStat } from "./parse.js";
import type { PsRow } from "./parse.js";
import type { BusyWatch } from "./stuck.js";
import type { AdmissionReading, ComputerReading, DiskReading, HealthReading, LoadReading, LoomwrightHealthCapability, MemoryReading, MemoryUse, ProcessReading } from "./types.js";

/** How many of the heaviest processes by CPU, and by RSS, are read (merged, so at most twice this). */
export const PROCESS_TOP_N = 12;

/** Each tool's time limit. */
const TOOL_TIMEOUT_MS = 10_000;

/**
 * `machine-health.sh`'s time limit. It runs one `ps` and one `lsof` over every process: about 4 s at load 17 on 12
 * cores (2026-12-12), and twice that when it shares the machine with itself, which the single sampler now prevents.
 * The old 10 s limit sat inside that range, so a busy machine read as an unreadable one.
 */
export const MACHINE_HEALTH_TIMEOUT_MS = 30_000;

/** The most output one tool may print. */
const MAX_OUTPUT_BYTES = 16 * 1024 * 1024;

export interface ExecResult {
  readonly ok: boolean;
  readonly stdout: string;
  /** Why it failed (`ok: false`), or "". */
  readonly message: string;
}

export interface ExecOptions {
  /** The time limit; default `TOOL_TIMEOUT_MS`. */
  readonly timeoutMs?: number;
  /** Variables added to the inherited environment (a cleanup's PATH, so `npm`'s `#!/usr/bin/env node` finds node). */
  readonly env?: Readonly<Record<string, string>>;
  /** Look as the sessions' user, where there is one: Linux shows a user little of another's programs. */
  readonly asSessions?: boolean;
  /** Where it starts when the sessions' user runs it; default that user's home. */
  readonly cwd?: string;
}

/** Runs one program with arguments (never a shell). Resolves always; a failure is `ok: false`. */
export type ExecFn = (file: string, args: readonly string[], options?: ExecOptions) => Promise<ExecResult>;

/**
 * The real tool runner. Each program runs in its own process group, and a timeout kills the whole group: a script's
 * subshells (`$(…)`, each its own `bash machine-health.sh` process) and its `ps`/`lsof` die with it, rather than
 * outliving a killed `bash` and holding its output open (`execFile` kills only the one pid it started).
 */
export const realExec: ExecFn = (file, args, options) => execWith(file, args, options, workStarter());

/**
 * What the kernel runs as itself: programs of the system that only look, and start nothing. Everything else goes to the
 * sessions' user, whose files decide what git and the scripts do (`sessions/work-user.ts`).
 */
export const KERNEL_LOOKS: ReadonlySet<string> = new Set(["/bin/df", "/bin/ps", "/usr/bin/du", "/usr/bin/lsof", "/usr/bin/top", "/usr/bin/vm_stat", "/usr/sbin/lsof", "/usr/sbin/sysctl"]);

export const execWith = (file: string, args: readonly string[], options: ExecOptions | undefined, starter: string | undefined): Promise<ExecResult> =>
  new Promise((done) => {
    const timeoutMs = options?.timeoutMs ?? TOOL_TIMEOUT_MS;
    let stdout = "";
    let stderr = "";
    let bytes = 0;
    let why: string | undefined;
    let settled = false;
    const finish = (r: ExecResult): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      done(r);
    };
    let child: ReturnType<typeof spawn>;
    try {
      const how: SpawnOptions = { detached: true, stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, ...options?.env, LC_ALL: "C", TZ: "UTC" } };
      // The other user doesn't have the folder that the kernel itself is in.
      child = starter === undefined || (KERNEL_LOOKS.has(file) && options?.asSessions !== true) ? spawn(file, [...args], how) : spawnWork(file, args, { ...how, cwd: options?.cwd ?? workHome() }, starter);
    } catch (e) {
      done({ ok: false, stdout: "", message: e instanceof Error ? e.message : String(e) });
      return;
    }
    const killGroup = (reason: string): void => {
      why ??= reason;
      try {
        if (child.pid !== undefined) signalWork(-child.pid, "SIGKILL");
      } catch {
        // Already gone.
      }
    };
    const timer = setTimeout(() => killGroup(`timed out after ${Math.round(timeoutMs / 1000)} s`), timeoutMs);
    child.stdout?.setEncoding("utf8").on("data", (chunk: string) => {
      bytes += Buffer.byteLength(chunk);
      if (bytes > MAX_OUTPUT_BYTES) killGroup("printed more than 16 MB");
      else stdout += chunk;
    });
    child.stderr?.setEncoding("utf8").on("data", (chunk: string) => {
      if (stderr.length < 64 * 1024) stderr += chunk;
    });
    child.on("error", (e) => finish({ ok: false, stdout, message: e.message }));
    child.on("close", (code, signal) => {
      // `lsof` exits 1 when one pid of several can't be read, yet prints the others: its stdout is kept either way.
      if (why === undefined && code === 0) finish({ ok: true, stdout, message: "" });
      else finish({ ok: false, stdout, message: why ?? (stderr.trim() || `${file} exited ${code ?? signal}`) });
    });
  });

export interface OsView {
  readonly platform: NodeJS.Platform;
  readonly loadavg: () => readonly number[];
  readonly cpus: () => number;
  readonly totalmem: () => number;
  readonly freemem: () => number;
  readonly homedir: string;
  readonly tmpdir: string;
}

export const REAL_OS: OsView = {
  platform: platform(),
  loadavg,
  cpus: () => cpus().length,
  totalmem,
  freemem,
  homedir: homedir(),
  tmpdir: tmpdir(),
};

export interface HealthDeps {
  readonly exec: ExecFn;
  readonly os: OsView;
  readonly readText: (path: string) => string | undefined;
  readonly fileExists: (path: string) => boolean;
  readonly now: () => Date;
  /** The whole computer's figures, or null when not known. Left out where what is read here is the whole computer. */
  readonly computer?: () => ComputerReading | null;
  /** How long this computer was asleep since it started, in ms; undefined when it can't be read. */
  readonly asleepSinceBoot?: () => number | undefined;
  /** The kernel's own pid: its `ps` and `lsof` children are left out of the table. */
  readonly selfPid: number;
  /** The user whose programs may be stopped (`./stuck-stop.ts`). Absent or undefined: none may. */
  readonly ownUid?: () => number | undefined;
}

/** This machine, read by the kernel itself. */
export const REAL_DEPS: HealthDeps = {
  exec: realExec,
  os: REAL_OS,
  readText: (path) => {
    try {
      return readFileSync(path, "utf8");
    } catch {
      return undefined;
    }
  },
  fileExists: existsSync,
  now: () => new Date(),
  selfPid: process.pid,
  ownUid,
};

/** The host's deps, read at each use: the shipped parts are built before the kernel picks its host. */
export const HOST_DEPS: HealthDeps = {
  get exec() {
    return host().machine.exec;
  },
  get os() {
    return host().machine.os;
  },
  get readText() {
    return host().machine.readText;
  },
  get fileExists() {
    return host().machine.fileExists;
  },
  get now() {
    return host().machine.now;
  },
  get computer() {
    return host().machine.computer;
  },
  get asleepSinceBoot() {
    return host().power.asleepSinceBoot;
  },
  get selfPid() {
    return host().machine.selfPid;
  },
  get ownUid() {
    return host().machine.ownUid;
  },
};

/** What the kernel knows that the machine doesn't: the owner's checkouts, Studio's live sessions, the active Loomwright. */
export interface HealthContext {
  readonly checkouts: readonly string[];
  readonly sessions: readonly LiveStudioSession[];
  /** Studio itself (its kernel's pid and data dir), so its own processes read as Studio's and are never offered a kill. */
  readonly studio?: StudioSelf;
  /** The active install's folder and version, or why there is none. */
  readonly loomwright: { readonly status: "ok"; readonly install_path: string; readonly version: string } | { readonly status: "absent" | "error"; readonly message: string };
  /** Sees each process table read (`./stuck.ts`). */
  readonly busy?: BusyWatch;
  /** Leave the process table out. `readHealth` honours it; the shared `HealthSampler` always reads the full table, so the Dock's summary and the page are one sample. */
  readonly withoutProcesses?: boolean;
}

/** Which of the page's Loomwright tools the active install has: found by script, never guessed. */
export function loomwrightCapability(ctx: HealthContext["loomwright"], fileExists: (p: string) => boolean): LoomwrightHealthCapability {
  if (ctx.status !== "ok") return { status: ctx.status, version: null, machine_health: false, hold: false, message: ctx.message };
  return {
    status: "ok",
    version: ctx.version,
    machine_health: fileExists(join(ctx.install_path, "scripts", "machine-health.sh")),
    hold: fileExists(join(ctx.install_path, "scripts", "automate-hold.sh")),
    message: null,
  };
}

function kernelLoad(os: OsView): LoadReading | null {
  const [one, five, fifteen] = os.loadavg();
  // Windows answers zeros: no reading, not an idle machine.
  if (os.platform === "win32" || one === undefined || five === undefined || fifteen === undefined) return null;
  return { one: round2(one), five: round2(five), fifteen: round2(fifteen) };
}

const round2 = (n: number): number => Math.round(n * 100) / 100;

/** The memory in use, read by the kernel itself on macOS, with or without Loomwright (D227). */
async function readMemoryUse(deps: HealthDeps): Promise<MemoryUse | null> {
  if (deps.os.platform !== "darwin") return null;
  const vm = await deps.exec("/usr/bin/vm_stat", []);
  return vm.ok ? parseVmStat(vm.stdout) : null;
}

async function kernelMemory(deps: HealthDeps): Promise<Omit<MemoryReading, "use">> {
  const total_mb = Math.round(deps.os.totalmem() / 1048576);
  if (deps.os.platform === "darwin") {
    const [swap, pressure] = await Promise.all([deps.exec("/usr/sbin/sysctl", ["-n", "vm.swapusage"]), deps.exec("/usr/sbin/sysctl", ["-n", "kern.memorystatus_vm_pressure_level"])]);
    const s = swap.ok ? parseSwapUsage(swap.stdout) : { used_mb: null, total_mb: null };
    return { total_mb, free_mb: Math.round(deps.os.freemem() / 1048576), available_mb: null, compressed_mb: null, pressure: pressure.ok ? parsePressureLevel(pressure.stdout) : null, swap_used_mb: s.used_mb, swap_total_mb: s.total_mb };
  }
  const meminfo = deps.os.platform === "linux" ? deps.readText("/proc/meminfo") : undefined;
  const m = meminfo === undefined ? undefined : parseMeminfo(meminfo);
  return {
    total_mb,
    free_mb: Math.round(deps.os.freemem() / 1048576),
    available_mb: m?.available_mb ?? null,
    compressed_mb: null,
    pressure: null,
    swap_used_mb: m?.swap_used_mb ?? null,
    swap_total_mb: m?.swap_total_mb ?? null,
  };
}

const DISK_FOLDERS: readonly { readonly label: string; readonly path: (os: OsView) => string }[] = [
  { label: "home", path: (os) => os.homedir },
  { label: "root", path: () => "/" },
  { label: "tmp", path: (os) => os.tmpdir },
];

async function kernelDisks(deps: HealthDeps): Promise<DiskReading[]> {
  const folders = DISK_FOLDERS.map((f) => resolve(f.path(deps.os)));
  const df = await deps.exec("/bin/df", ["-kP", ...folders]);
  if (df.stdout === "") return [];
  const byMount = new Map<string, { holds: string[]; free_mb: number; total_mb: number }>();
  for (const row of parseDf(df.stdout, folders)) {
    const label = DISK_FOLDERS[folders.indexOf(row.folder)]?.label ?? row.folder;
    const seen = byMount.get(row.mount);
    if (seen === undefined) byMount.set(row.mount, { holds: [label], free_mb: row.free_mb, total_mb: row.total_mb });
    else if (!seen.holds.includes(label)) seen.holds.push(label);
  }
  return [...byMount.entries()].map(([mount, d]) => ({ mount, holds: d.holds, free_mb: d.free_mb, total_mb: d.total_mb }));
}

/** On Linux, each disk with what is used of it (`DiskReading.used_mb`), whoever read the rest. On the Mac, the disks as they are. */
async function withUsed(deps: HealthDeps, disks: readonly DiskReading[]): Promise<readonly DiskReading[]> {
  if (deps.os.platform !== "linux" || disks.length === 0) return disks;
  const used = parseDfUsed((await deps.exec("/bin/df", ["-kP", ...disks.map((d) => d.mount)])).stdout);
  return disks.map((d) => {
    const used_mb = used.get(d.mount);
    return used_mb === undefined ? d : { ...d, used_mb };
  });
}

/** Every process once, or why not. `busy` sees the table too (the stuck line, `./stuck.ts`). */
export async function readProcessTable(deps: HealthDeps, busy?: BusyWatch): Promise<{ readonly table: PsRow[]; readonly note: string | null }> {
  const startMs = deps.now().getTime();
  const ps = await deps.exec("/bin/ps", PS_ARGS);
  const table = parsePs(ps.stdout);
  busy?.observe(table, startMs, deps.now().getTime(), () => deps.asleepSinceBoot?.());
  if (table.length === 0) return { table, note: `ps gave no process table${ps.message === "" ? "" : `: ${ps.message.slice(0, 200)}`}` };
  return { table, note: null };
}

/** Where `lsof` is: Debian's and Ubuntu's is in another folder than the Mac's. */
export function lsofPath(fileExists: (path: string) => boolean): string {
  return !fileExists("/usr/sbin/lsof") && fileExists("/usr/bin/lsof") ? "/usr/bin/lsof" : "/usr/sbin/lsof";
}

export async function readCwds(deps: HealthDeps, pids: readonly number[]): Promise<Map<number, string>> {
  if (pids.length === 0) return new Map();
  const lsof = await deps.exec(lsofPath(deps.fileExists), ["-a", "-d", "cwd", "-Fn", "-p", pids.join(",")]);
  return parseLsofCwd(lsof.stdout);
}

/** Loomwright's lane-admission state (`machine-load.sh --json`), a fact about Loomwright, or null. */
async function readAdmission(deps: HealthDeps, ctx: HealthContext): Promise<AdmissionReading | null> {
  if (ctx.loomwright.status !== "ok") return null;
  const script = join(ctx.loomwright.install_path, "scripts", "machine-load.sh");
  if (!deps.fileExists(script)) return null;
  const run = await deps.exec("/bin/bash", [script, "--json"]);
  try {
    return parseAdmission(JSON.parse(run.stdout));
  } catch {
    return null;
  }
}

async function kernelProcesses(deps: HealthDeps, ctx: HealthContext): Promise<{ processes: ProcessReading[]; note: string | null }> {
  const { table, note } = await readProcessTable(deps, ctx.busy);
  if (table.length === 0) return { processes: [], note };
  const exclude = new Set(table.filter((r) => r.ppid === deps.selfPid && /(^|\/)(ps|lsof|df|sysctl)(\s|$)/.test(r.args)).map((r) => r.pid));
  const pids = topPids(table, PROCESS_TOP_N, exclude);
  const cwds = await readCwds(deps, pids);
  return { processes: attributeProcesses({ table, pids, cwds, checkouts: ctx.checkouts, sessions: ctx.sessions, nowMs: deps.now().getTime(), ...(ctx.studio === undefined ? {} : { studio: ctx.studio }) }), note: null };
}

/** One reading. Never throws. */
export async function readHealth(ctx: HealthContext, deps: HealthDeps = HOST_DEPS): Promise<HealthReading> {
  const at = deps.now().toISOString();
  const loomwright = loomwrightCapability(ctx.loomwright, deps.fileExists);
  const admissionP = readAdmission(deps, ctx);
  const useP = readMemoryUse(deps);
  const computer = deps.computer === undefined ? {} : { computer: deps.computer() };
  let fallback_reason: string | null = null;
  if (loomwright.machine_health && ctx.loomwright.status === "ok") {
    const lw = await readLoomwrightMachine(deps, ctx, join(ctx.loomwright.install_path, "scripts", "machine-health.sh"));
    if (lw.ok) {
      return { schema_version: 1, at, source: "loomwright", fallback_reason: null, loomwright, ...lw.reading, disks: await withUsed(deps, lw.reading.disks), memory: { ...lw.reading.memory, use: await useP }, admission: lw.reading.admission ?? (await admissionP), ...computer };
    }
    fallback_reason = lw.reason;
  }
  const [memory, disks, procs, admission] = await Promise.all([
    kernelMemory(deps),
    kernelDisks(deps).then((read) => withUsed(deps, read)),
    ctx.withoutProcesses === true ? Promise.resolve({ processes: [], note: null }) : kernelProcesses(deps, ctx),
    admissionP,
  ]);
  return {
    schema_version: 1,
    at,
    source: "kernel",
    fallback_reason,
    loomwright,
    load: kernelLoad(deps.os),
    cpus: deps.os.cpus(),
    memory: { ...memory, use: await useP },
    disks,
    processes: procs.processes,
    processes_note: procs.note,
    admission,
    // The kernel ships no threshold (invariant 1): a low-disk warning is Loomwright's, read only from its script.
    warnings: [],
    ...computer,
  };
}
