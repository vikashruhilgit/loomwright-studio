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
import type { HealthReading, HealthSummary } from "./types.js";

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
