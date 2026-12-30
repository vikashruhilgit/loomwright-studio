// The kernel's machine-health reading (D70): the one interface the System health page's route, the Dock, and the
// Manager's watch switch (D70 part 3) build on.
//
//   readHealth(ctx, deps?)        one fresh reading (never throws)
//   healthContextOf(store, lw)    the context the kernel knows: saved checkouts, live Studio sessions, the active Loomwright
//   HealthSampler                 one sample at a time, the last good one served with its age, to every reader
//   GroupReader                   the processes in groups, with what started each (D227), read only when asked
//   summaryOf(reading)            the Dock's numbers
//
// Mechanism only (invariant 1): numbers and facts, no threshold, no verdict. Nothing here signals a process.
import type { Store } from "../store/store.js";
import type { LoomwrightAdapterStatus } from "../loomwright/active-install.js";
import type { LiveStudioSession } from "./attribute.js";
import { readHealth } from "./sample.js";
import { SingleFlight } from "./single-flight.js";
import { BusyWatch } from "./stuck.js";
import type { HealthContext, HealthDeps } from "./sample.js";
import type { MachineHealthSource, MachineSample } from "../automate/machine-health-source.js";
import type { HealthReading, HealthSummary, MemoryPressure, ProcessReading } from "./types.js";

export type { AdmissionReading, ComputerReading, DiskReading, HealthReading, HealthSource, HealthSummary, KillOffer, LoadReading, LoomwrightHealthCapability, MemoryPressure, MemoryReading, MemoryUse, ProcessOwner, ProcessReading } from "./types.js";
export type { LiveStudioSession } from "./attribute.js";
export type { ExecFn, ExecResult, HealthContext, HealthDeps, OsView } from "./sample.js";
export { attributeProcesses, commandHash, studioPartOf, isHostSessionCommand, isHostSessionProgram, ownerOfCwd, topPids } from "./attribute.js";
export { HOST_DEPS, MACHINE_HEALTH_TIMEOUT_MS, PROCESS_TOP_N, REAL_DEPS, loomwrightCapability, lsofPath, readHealth, realExec } from "./sample.js";
export { GroupReader } from "./groups.js";
export type { GroupMember, GroupStarter, GroupsReading, ProcessGroup, StuckProcess, StuckReading } from "./groups.js";
export { SingleFlight } from "./single-flight.js";
export type { ReadOutcome, Served, SingleFlightOptions } from "./single-flight.js";

/** The context the kernel knows: the owner's saved checkouts, Studio's live sessions with a group, and the active Loomwright. */
export function healthContextOf(store: Store, loomwright: LoomwrightAdapterStatus | undefined, withoutProcesses = false): HealthContext {
  const checkouts = store.prepare<[], { path: string }>("SELECT path FROM saved_workspaces").all().map((r) => r.path);
  const sessions: LiveStudioSession[] = store
    .prepare<[], { id: number; agent: string | null; pgid: number }>("SELECT id, agent, pgid FROM sessions WHERE pgid IS NOT NULL AND status IN ('starting', 'running') ORDER BY id")
    .all()
    .map((r) => ({ session_id: r.id, agent: r.agent, pgid: r.pgid }));
  const lw: HealthContext["loomwright"] =
    loomwright === undefined
      ? { status: "absent", message: "This kernel has no Loomwright reader." }
      : loomwright.status === "ok"
        ? { status: "ok", install_path: loomwright.install_path, version: loomwright.plugin_version }
        : { status: "error", message: loomwright.message };
  return { checkouts, sessions, loomwright: lw, withoutProcesses, studio: { selfPid: process.pid, dataDir: store.dataDir } };
}

export function summaryOf(reading: HealthReading): HealthSummary {
  return { at: reading.at, load1: reading.load?.one ?? null, cpus: reading.cpus, swap_used_mb: reading.memory.swap_used_mb, pressure: reading.memory.pressure, warnings: reading.warnings };
}

/** How long the last good reading is, and whether a newer one is being read: what the page stamps beside the numbers. */
export interface HealthFreshness {
  /** Seconds since the served reading was finished. */
  readonly age_s: number;
  /** A newer reading is being taken now. */
  readonly refreshing: boolean;
  /** Why the newest reading did not replace this one (machine-health.sh failed or timed out), or null. */
  readonly note: string | null;
}

export interface HealthSnapshot {
  readonly reading: HealthReading;
  readonly freshness: HealthFreshness;
}

/** The longest gap between two readings, however slow or failing the machine's sample is. */
export const HEALTH_MAX_BACKOFF_MS = 60_000;

/** A fallback reading (the kernel's own) taken because the active Loomwright's machine-health.sh failed. */
const lwFailed = (r: HealthReading): boolean => r.source === "kernel" && r.loomwright.machine_health && r.fallback_reason !== null;

/**
 * The one machine reading every reader shares: the page, the Dock and the machine watch. At most one sample runs at a
 * time; a reader gets the last good reading at once with its age (`snapshot`), and only the first reader waits. The
 * next sample is due `minIntervalMs` after the last one finished, or as long as that one took when it was slower, and
 * a failed one doubles the gap up to `maxBackoffMs` (`./single-flight.ts`). It always reads the full table, so the
 * Dock's summary and the page's processes are one sample, never two scripts.
 */
export class HealthSampler {
  readonly #deps: HealthDeps | undefined;
  readonly #flight: SingleFlight<HealthReading>;
  /** What every process table read here adds to, and the groups' own reads too (`./stuck.ts`). */
  readonly busy = new BusyWatch();

  constructor(minIntervalMs: number, deps?: HealthDeps, options: { readonly maxBackoffMs?: number; readonly clock?: () => number } = {}) {
    this.#deps = deps;
    this.#flight = new SingleFlight<HealthReading>({ minIntervalMs, maxBackoffMs: options.maxBackoffMs ?? HEALTH_MAX_BACKOFF_MS, clock: options.clock });
  }

  /** Whether a sample is running now. */
  get inFlight(): boolean {
    return this.#flight.inFlight;
  }

  /** The gap before the next sample is due. */
  get gapMs(): number {
    return this.#flight.gapMs;
  }

  /** The last good reading with its age; reads (and waits) only when there is none yet. Never throws. */
  async snapshot(ctx: HealthContext): Promise<HealthSnapshot> {
    const full: HealthContext = { ...ctx, withoutProcesses: false, busy: this.busy };
    const served = await this.#flight.get(ctx.loomwright.status === "ok" ? ctx.loomwright.install_path : "", async () => {
      const r = await readHealth(full, this.#deps);
      return lwFailed(r) ? { value: r, ok: false, note: r.fallback_reason } : { value: r, ok: true };
    });
    return { reading: served.value, freshness: { age_s: Math.round(served.ageMs / 1000), refreshing: served.refreshing, note: served.note } };
  }

  async read(ctx: HealthContext): Promise<HealthReading> {
    return (await this.snapshot(ctx)).reading;
  }
}

// ---- The machine watch's reading (D70 part 3) ---------------------------------------------------------------------------

/** The kernel's pressure words in the watch's (Loomwright's) words: `warn` is `busy`, `critical` is `overloaded`. */
const PRESSURE_WORD: Readonly<Record<MemoryPressure, string>> = Object.freeze({ normal: "normal", warn: "busy", critical: "overloaded" });

/** Memory pressure in the watch's words. Linux has no such level; then the whole computer's own word counts, if there is one. */
function pressureOf(r: HealthReading): string | null {
  if (r.memory.pressure !== null) return PRESSURE_WORD[r.memory.pressure];
  const low = r.computer?.memory_low ?? null;
  return low === null ? null : PRESSURE_WORD[low ? "warn" : "normal"];
}

/** A process's owner in Loomwright's words, which the watch shows and its kill check reads (`checkout_orphan:`). */
export function machineOwnerOf(p: ProcessReading): string {
  const o = p.owner;
  switch (o.kind) {
    case "checkout":
      return p.kill.offered ? `checkout_orphan:${o.worktree ?? o.checkout}` : `checkout:${o.worktree ?? o.checkout}`;
    case "lane":
      return `lane:${o.run_id}/${o.lane}`;
    case "studio_session":
      return `studio_session:${o.session_id}`;
    case "loomwright":
      return `registered:${o.detail}`;
    case "host_session":
      return "host_session";
    case "studio":
      return `studio:${o.part}`;
    case "other":
      return "other";
  }
}

/**
 * One reading as the machine watch's sample. `undefined` when the reading has no load (the watch then reads nothing,
 * as it does for an unreadable machine). A process's start is its `started_at`, the identity the guarded kill re-checks.
 */
export function machineSampleOf(r: HealthReading): MachineSample | undefined {
  if (r.load === null) return undefined;
  return {
    at: r.at,
    load1: r.load.one,
    cpus: r.cpus,
    mem_pressure: pressureOf(r),
    swap_used_mb: r.memory.swap_used_mb,
    disks: r.disks.map((d) => ({ volume: d.mount, free_mb: d.free_mb, total_mb: d.total_mb })),
    top: r.processes.map((p) => ({ pid: p.pid, command: p.command, owner: machineOwnerOf(p), cpu_pct: p.cpu_pct, rss_mb: p.rss_mb, lstart: p.started_at, cmd_hash: p.cmd_hash })),
    source: r.source,
  };
}

/**
 * The machine watch's source (`setMachineHealthSource`): the System health page's own sampler, so the watch and the page
 * read one sample and never disagree. Never throws: a failed read is `undefined`.
 */
export function healthWatchSource(sampler: HealthSampler, store: Store, loomwright: () => LoomwrightAdapterStatus | undefined): MachineHealthSource {
  return Object.freeze({
    read: async (): Promise<MachineSample | undefined> => {
      let lw: LoomwrightAdapterStatus | undefined;
      try {
        lw = loomwright();
      } catch {
        lw = undefined;
      }
      try {
        return machineSampleOf(await sampler.read(healthContextOf(store, lw)));
      } catch {
        return undefined;
      }
    },
  });
}
