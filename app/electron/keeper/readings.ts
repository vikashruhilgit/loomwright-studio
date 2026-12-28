// What the keeper tells the kernel of the PC: the power, its sleep, and the whole computer's figures. What Windows does
// not say is null, never a guess (docs/architecture/host.md).
import { statfs } from "node:fs/promises";
import { cpus, freemem, totalmem } from "node:os";

/** What a page's `navigator.getBattery()` says. Electron has no other word for the battery. */
export interface PageBattery {
  readonly level: number;
  readonly charging: boolean;
  /** In seconds; not finite when not known. */
  readonly dischargingTime: number | null;
}

/** A PC with no battery and one with a full battery on its charger give the same answer, so neither is known. */
export const saysNothing = (b: PageBattery): boolean => b.charging && b.level === 1;

export interface PowerReader {
  slept(): void;
  woke(): void;
  read(onBattery: boolean, battery: PageBattery | undefined): Readonly<Record<string, unknown>>;
}

/** `asleep_ms` counts from the keeper's start: the kernel only compares two of its values, and it never outlives the keeper. */
export function createPowerReader(now: () => number = Date.now): PowerReader {
  let asleep = 0;
  let sleptAt: number | undefined;
  let last: { readonly slept_at: string; readonly woke_at: string } | undefined;
  return {
    slept: () => void (sleptAt ??= now()),
    woke: () => {
      if (sleptAt === undefined) return;
      const at = now();
      asleep += Math.max(0, at - sleptAt);
      last = { slept_at: new Date(sleptAt).toISOString(), woke_at: new Date(at).toISOString() };
      sleptAt = undefined;
    },
    read: (onBattery, battery) => {
      const known = battery !== undefined && !saysNothing(battery) ? battery : undefined;
      const seconds = known?.dischargingTime ?? null;
      return {
        // Electron doesn't say whether the lid is closed.
        lid_closed: null,
        plugged_in: !onBattery,
        battery_percent: known === undefined ? null : Math.round(known.level * 100),
        charging: known?.charging ?? false,
        minutes_left: !onBattery || seconds === null || !Number.isFinite(seconds) ? null : Math.round(seconds / 60),
        // A reading can be asked for before Windows has said that it woke.
        asleep_ms: asleep + (sleptAt === undefined ? 0 : Math.max(0, now() - sleptAt)),
        slept_at: last?.slept_at ?? null,
        woke_at: last?.woke_at ?? null,
      };
    },
  };
}

const MB = 1024 * 1024;

/** Only the disk Windows is on, which also holds Studio's Linux. Asking a network drive that is gone can hang. */
export function createComputerReader(disk: string): () => Promise<Readonly<Record<string, unknown>>> {
  const times = (): { busy: number; all: number } => {
    let busy = 0;
    let all = 0;
    for (const { times: t } of cpus()) {
      busy += t.user + t.sys + t.nice + t.irq;
      all += t.user + t.sys + t.nice + t.irq + t.idle;
    }
    return { busy, all };
  };
  let before = times();
  return async () => {
    const after = times();
    const all = after.all - before.all;
    const cpu = all > 0 ? Math.min(100, Math.max(0, ((after.busy - before.busy) / all) * 100)) : null;
    before = after;
    const space = await statfs(`${disk}\\`).catch(() => undefined);
    return {
      cpu_percent: cpu === null ? null : Math.round(cpu),
      memory_total_mb: Math.round(totalmem() / MB),
      memory_free_mb: Math.round(freemem() / MB),
      // Windows has its own word for this, and Electron doesn't pass it on.
      memory_low: null,
      disks: space === undefined ? [] : [{ name: disk, free_mb: Math.round((space.bavail * space.bsize) / MB), total_mb: Math.round((space.blocks * space.bsize) / MB) }],
    };
  };
}
