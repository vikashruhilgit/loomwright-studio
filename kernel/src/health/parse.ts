// Pure parsers for the kernel's own minimal reading (D70): `ps`, `lsof`, `df`, macOS `sysctl` and Linux
// `/proc/meminfo`. Each takes the tool's text (printed under `LC_ALL=C TZ=UTC`) and returns plain values, so the tests
// feed them fixtures and never reach the machine. A line a parser cannot read is skipped, never guessed at.
import type { MemoryPressure, MemoryUse } from "./types.js";

const MONTHS: Readonly<Record<string, number>> = { Jan: 0, Feb: 1, Mar: 2, Apr: 3, May: 4, Jun: 5, Jul: 6, Aug: 7, Sep: 8, Oct: 9, Nov: 10, Dec: 11 };

/** `lstart` under `LC_ALL=C TZ=UTC` (`Fri Dec  4 13:46:25 2026`) as epoch ms, or undefined. */
export function parseLstart(text: string): number | undefined {
  const m = /^\s*[A-Z][a-z]{2}\s+([A-Z][a-z]{2})\s+(\d{1,2})\s+(\d{2}):(\d{2}):(\d{2})\s+(\d{4})\s*$/.exec(text);
  if (m === null) return undefined;
  const month = MONTHS[m[1] as string];
  if (month === undefined) return undefined;
  return Date.UTC(Number(m[6]), month, Number(m[2]), Number(m[3]), Number(m[4]), Number(m[5]));
}

/** One `ps -A -o pid=,ppid=,pgid=,pcpu=,rss=,time=,lstart=,args=` row. */
export interface PsRow {
  readonly pid: number;
  readonly ppid: number;
  readonly pgid: number;
  readonly cpu_pct: number;
  readonly rss_kb: number;
  /** The CPU time it has used since it started, in seconds; absent when `ps` did not give one. */
  readonly cpu_s?: number;
  readonly startedAtMs: number;
  readonly args: string;
}

/** The `ps` arguments `parsePs` reads. `args` is last because it holds spaces; `lstart` is five fixed fields before it. */
export const PS_ARGS: readonly string[] = ["-A", "-o", "pid=,ppid=,pgid=,pcpu=,rss=,time=,lstart=,args="];

const PS_LINE = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(\d+(?:[.,]\d+)?)\s+(\d+)\s+(?:([\d:.,-]+)\s+)?([A-Z][a-z]{2}\s+[A-Z][a-z]{2}\s+\d{1,2}\s+\d{2}:\d{2}:\d{2}\s+\d{4})\s+(.*)$/;

/** `ps`'s CPU time in seconds: `1141:34.96` (macOS: minutes) or `2-03:04:05` (Linux: days, hours). Else undefined. */
export function parseCpuTime(text: string): number | undefined {
  const m = /^(?:(\d+)-)?(?:(\d+):)?(\d+):(\d{2}(?:[.,]\d+)?)$/.exec(text);
  if (m === null) return undefined;
  return Number(m[1] ?? 0) * 86_400 + Number(m[2] ?? 0) * 3_600 + Number(m[3]) * 60 + Number((m[4] as string).replace(",", "."));
}

export function parsePs(text: string): PsRow[] {
  const rows: PsRow[] = [];
  for (const line of text.split("\n")) {
    const m = PS_LINE.exec(line);
    if (m === null) continue;
    const startedAtMs = parseLstart(m[7] as string);
    if (startedAtMs === undefined) continue;
    const cpu_s = m[6] === undefined ? undefined : parseCpuTime(m[6]);
    rows.push({
      pid: Number(m[1]),
      ppid: Number(m[2]),
      pgid: Number(m[3]),
      cpu_pct: Number((m[4] as string).replace(",", ".")),
      rss_kb: Number(m[5]),
      ...(cpu_s === undefined ? {} : { cpu_s }),
      startedAtMs,
      args: (m[8] as string).trimEnd(),
    });
  }
  return rows;
}

/** `lsof -a -d cwd -Fn -p <pids>` (`p<pid>`, `fcwd`, `n<path>` lines) as pid → cwd. For a process it may not read, Linux's prints `/proc/6/cwd (readlink: Permission denied)`: no folder. */
export function parseLsofCwd(text: string): Map<number, string> {
  const out = new Map<number, string>();
  let pid: number | undefined;
  for (const line of text.split("\n")) {
    if (line.startsWith("p")) {
      const n = Number(line.slice(1));
      pid = Number.isInteger(n) && n > 0 ? n : undefined;
    } else if (line.startsWith("n") && pid !== undefined && line.length > 1 && !/^n\/proc\/\d+\/cwd \(/.test(line)) {
      out.set(pid, line.slice(1));
    }
  }
  return out;
}

/** One volume from `df -kP <folders…>`: `df` prints one row per argument, in order, so row i is folder i. */
export interface DfRow {
  readonly folder: string;
  readonly mount: string;
  readonly total_mb: number;
  readonly free_mb: number;
}

export function parseDf(text: string, folders: readonly string[]): DfRow[] {
  const lines = text.split("\n").filter((l) => l.trim() !== "");
  const body = lines[0]?.startsWith("Filesystem") === true ? lines.slice(1) : lines;
  const rows: DfRow[] = [];
  body.forEach((line, i) => {
    // `Filesystem 1024-blocks Used Available Capacity Mounted-on`; the device may hold spaces, so read from the right.
    const m = /\s(\d+)\s+(\d+)\s+(\d+)\s+(\d+)%\s+(\/.*)$/.exec(line);
    const folder = folders[i];
    if (m === null || folder === undefined) return;
    rows.push({ folder, mount: m[5] as string, total_mb: Math.round(Number(m[1]) / 1024), free_mb: Math.round(Number(m[3]) / 1024) });
  });
  return rows;
}

/** The Used column of `df -kP`, in MB, by mount. A row without all its columns is left out. */
export function parseDfUsed(text: string): Map<string, number> {
  const used = new Map<string, number>();
  for (const line of text.split("\n")) {
    const m = /\s\d+\s+(\d+)\s+\d+\s+\d+%\s+(\/.*)$/.exec(line);
    if (m !== null) used.set(m[2] as string, Math.round(Number(m[1]) / 1024));
  }
  return used;
}

const SIZE = /(\d+(?:\.\d+)?)([KMGT])/;
const UNIT_MB: Readonly<Record<string, number>> = { K: 1 / 1024, M: 1, G: 1024, T: 1024 * 1024 };

function sizeMb(text: string | undefined): number | null {
  if (text === undefined) return null;
  const m = SIZE.exec(text);
  if (m === null) return null;
  return Math.round(Number(m[1]) * (UNIT_MB[m[2] as string] ?? 1));
}

/** macOS `sysctl -n vm.swapusage` (`total = 4096.00M  used = 3409.81M  free = 686.19M  (encrypted)`). */
export function parseSwapUsage(text: string): { readonly used_mb: number | null; readonly total_mb: number | null } {
  return { total_mb: sizeMb(/total\s*=\s*(\S+)/.exec(text)?.[1]), used_mb: sizeMb(/used\s*=\s*(\S+)/.exec(text)?.[1]) };
}

/** macOS `sysctl -n kern.memorystatus_vm_pressure_level`: 1 normal, 2 warn, 4 critical. */
export function parsePressureLevel(text: string): MemoryPressure | null {
  const n = Number(text.trim());
  return n === 1 ? "normal" : n === 2 ? "warn" : n === 4 ? "critical" : null;
}

/**
 * macOS `vm_stat`: the memory in use, as the three parts Activity Monitor lists under Memory Used. App memory is the
 * anonymous pages that can't simply be dropped (anonymous minus purgeable), then wired, then what the compressor
 * occupies. Files kept in memory only for speed are not counted. Null unless every part was read, never a partial sum.
 */
export function parseVmStat(text: string): MemoryUse | null {
  const size = Number(/page size of (\d+) bytes/.exec(text)?.[1] ?? Number.NaN);
  const pages = (label: string): number => Number(new RegExp(`^${label}:\\s+(\\d+)\\.?\\s*$`, "m").exec(text)?.[1] ?? Number.NaN);
  const app = Math.max(0, pages("Anonymous pages") - pages("Pages purgeable"));
  const wired = pages("Pages wired down");
  const compressed = pages("Pages occupied by compressor");
  const mb = (n: number): number => Math.round((n * size) / 1048576);
  const used_mb = mb(app + wired + compressed);
  return Number.isFinite(used_mb) && used_mb > 0 ? { used_mb, app_mb: mb(app), wired_mb: mb(wired), compressed_mb: mb(compressed) } : null;
}

/** macOS `top -l 1 -stats pid,mem`: each process's own memory (its footprint, compressed pages included) in MB. */
export function parseTopMem(text: string): Map<number, number> {
  const out = new Map<number, number>();
  const rows = text.slice(Math.max(0, text.search(/^PID\s+MEM/m)));
  for (const m of rows.matchAll(/^(\d+)\s+(\d+(?:\.\d+)?)([BKMGT])[+-]?\s*$/gm)) {
    const unit = m[3] === "B" ? 1 / 1048576 : (UNIT_MB[m[3] as string] ?? 1);
    out.set(Number(m[1]), Number(m[2]) * unit);
  }
  return out;
}

/** Linux `/proc/meminfo`: swap and available memory, in MB. */
export function parseMeminfo(text: string): { readonly swap_used_mb: number | null; readonly swap_total_mb: number | null; readonly available_mb: number | null } {
  const kb = (key: string): number | null => {
    const m = new RegExp(`^${key}:\\s+(\\d+)\\s+kB`, "m").exec(text);
    return m === null ? null : Number(m[1]);
  };
  const total = kb("SwapTotal");
  const free = kb("SwapFree");
  const available = kb("MemAvailable");
  return {
    swap_total_mb: total === null ? null : Math.round(total / 1024),
    swap_used_mb: total === null || free === null ? null : Math.round((total - free) / 1024),
    available_mb: available === null ? null : Math.round(available / 1024),
  };
}
