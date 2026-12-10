// The kernel's machine-health reading (D70): the one interface the System health page's route, the Dock, and the
// Manager's watch switch (D70 part 3) build on.
//
//   readHealth(ctx, deps?)        one fresh reading (never throws)
//   healthContextOf(store, lw)    the context the kernel knows: saved checkouts, live Studio sessions, the active Loomwright
//   HealthSampler                 a reading cached for `minIntervalMs`, so many readers share one sample
//   summaryOf(reading)            the Dock's numbers
//
// Mechanism only (invariant 1): numbers and facts, no threshold, no verdict. Nothing here signals a process.
import type { Store } from "../store/store.js";
import type { LoomwrightAdapterStatus } from "../loomwright/active-install.js";
import type { LiveStudioSession } from "./attribute.js";
import { readHealth } from "./sample.js";
import type { HealthContext, HealthDeps } from "./sample.js";
import type { MachineHealthSource, MachineSample } from "../automate/machine-health-source.js";
import type { HealthReading, HealthSummary, MemoryPressure, ProcessReading } from "./types.js";

export type { AdmissionReading, DiskReading, HealthReading, HealthSource, HealthSummary, KillOffer, LoadReading, LoomwrightHealthCapability, MemoryPressure, MemoryReading, ProcessOwner, ProcessReading } from "./types.js";
export type { LiveStudioSession } from "./attribute.js";
export type { ExecFn, ExecResult, HealthContext, HealthDeps, OsView } from "./sample.js";
export { attributeProcesses, commandHash, isHostSessionCommand, isHostSessionProgram, ownerOfCwd, topPids } from "./attribute.js";
export { PROCESS_TOP_N, REAL_DEPS, loomwrightCapability, readHealth } from "./sample.js";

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
  return { checkouts, sessions, loomwright: lw, withoutProcesses };
}

export function summaryOf(reading: HealthReading): HealthSummary {
  return { at: reading.at, load1: reading.load?.one ?? null, cpus: reading.cpus, swap_used_mb: reading.memory.swap_used_mb, pressure: reading.memory.pressure, warnings: reading.warnings };
}

/**
 * One reading shared by every reader for `minIntervalMs` (the page polls, the Dock polls, the watch reads): the
 * machine is sampled at most once per interval, and a reading in flight is shared, never started twice.
 */
export class HealthSampler {
  readonly #minIntervalMs: number;
  readonly #deps: HealthDeps | undefined;
  readonly #cache = new Map<string, { readonly atMs: number; readonly reading: Promise<HealthReading> }>();

  constructor(minIntervalMs: number, deps?: HealthDeps) {
    this.#minIntervalMs = minIntervalMs;
    this.#deps = deps;
  }

  read(ctx: HealthContext, nowMs: number): Promise<HealthReading> {
    const key = ctx.withoutProcesses === true ? "summary" : "full";
    const hit = this.#cache.get(key);
    if (hit !== undefined && nowMs - hit.atMs < this.#minIntervalMs) return hit.reading;
    const reading = readHealth(ctx, this.#deps);
    this.#cache.set(key, { atMs: nowMs, reading });
    return reading;
  }
}

// ---- The machine watch's reading (D70 part 3) ---------------------------------------------------------------------------

/** The kernel's pressure words in the watch's (Loomwright's) words: `warn` is `busy`, `critical` is `overloaded`. */
const PRESSURE_WORD: Readonly<Record<MemoryPressure, string>> = Object.freeze({ normal: "normal", warn: "busy", critical: "overloaded" });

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
    mem_pressure: r.memory.pressure === null ? null : PRESSURE_WORD[r.memory.pressure],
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
export function healthWatchSource(sampler: HealthSampler, store: Store, loomwright: () => LoomwrightAdapterStatus | undefined, nowMs: () => number = () => Date.now()): MachineHealthSource {
  return Object.freeze({
    read: async (): Promise<MachineSample | undefined> => {
      let lw: LoomwrightAdapterStatus | undefined;
      try {
        lw = loomwright();
      } catch {
        lw = undefined;
      }
      try {
        return machineSampleOf(await sampler.read(healthContextOf(store, lw), nowMs()));
      } catch {
        return undefined;
      }
    },
  });
}
