// D70: the one seam the watcher's machine watch reads the machine through. The watch builds no reading of its own:
// the System health page's sampler (Loomwright's `machine-health.sh --json` when the active install declares it, else
// the kernel's own minimal reading) is the one reading, and it registers itself here with `setMachineHealthSource`.
// Until it does, the default is a stub with only what Node's `os` gives (load1 and the CPU count, no processes), so the
// watch can still see a load rule cross; the wake then says the process list is not available.
//
// Deterministic and token-free (invariant 2): a sample is a number read, never a model call.
import { cpus, loadavg } from "node:os";

/** One process of a sample, as Loomwright's `machine-health.sh --json` names it. */
export interface MachineProcess {
  readonly pid: number;
  readonly command: string;
  /** Who it belongs to, in Loomwright's words: `lane:<run>/<L>`, `registered:<kind>`, `ci_slot`, `checkout_orphan:<path>`, `host_session` or `other`. */
  readonly owner: string;
  readonly cpu_pct?: number;
  readonly rss_mb?: number;
  readonly etime?: string;
  /** The process's start time as `ps -o lstart=` prints it: with `cmd_hash`, what a kill re-checks before it signals. */
  readonly lstart?: string;
  readonly cmd_hash?: string;
}

/** One volume's free space. */
export interface MachineDisk {
  readonly volume: string;
  readonly free_mb: number;
  readonly total_mb?: number;
}

/** One read of the machine. Every field past `cpus` is optional: a reading that can't tell leaves it out. */
export interface MachineSample {
  readonly at: string;
  readonly load1: number;
  readonly cpus: number;
  /** The OS's memory-pressure level in Loomwright's words (`normal`, `busy`, `overloaded`), or null when unknown. */
  readonly mem_pressure?: string | null;
  readonly swap_used_mb?: number | null;
  readonly disks?: readonly MachineDisk[];
  /** The top processes by CPU and by memory. Absent: the reading has no process list. */
  readonly top?: readonly MachineProcess[];
  /** Which reading produced it (`loomwright`, `kernel`, `stub`), shown in the wake. */
  readonly source?: string;
}

/** Whatever reads the machine. Never throws: an unreadable machine is `undefined`. */
export interface MachineHealthSource {
  read(): Promise<MachineSample | undefined>;
}

/** The stub: Node's load1 and CPU count only. */
export const STUB_MACHINE_HEALTH_SOURCE: MachineHealthSource = Object.freeze({
  read: async (): Promise<MachineSample | undefined> => {
    const n = cpus().length;
    const load1 = loadavg()[0];
    if (!Number.isFinite(load1) || n <= 0) return undefined;
    return { at: new Date().toISOString(), load1: Number((load1 ?? 0).toFixed(2)), cpus: n, source: "stub" };
  },
});

let current: MachineHealthSource = STUB_MACHINE_HEALTH_SOURCE;

/** Register the machine reading (the health page's sampler), or `undefined` to go back to the stub. */
export function setMachineHealthSource(source: MachineHealthSource | undefined): void {
  current = source ?? STUB_MACHINE_HEALTH_SOURCE;
}

/** The registered reading. */
export function machineHealthSource(): MachineHealthSource {
  return current;
}

/** One sample from the registered reading; `undefined` when it can't read or throws. */
export async function readMachineSample(): Promise<MachineSample | undefined> {
  try {
    return await current.read();
  } catch {
    return undefined;
  }
}
