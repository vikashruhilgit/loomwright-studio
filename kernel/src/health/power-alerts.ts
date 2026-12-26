// D222, part 4: the owner's setting for the battery alerts (`config/power-alerts.json`, `PUT /power/alerts`). Unset, the
// visible default applies: low at 20%, and also when the Mac is unplugged. The strip in the app shows whatever is set.
import { readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { NO_REF, appendEvent } from "../loop/internal.js";
import type { Store } from "../store/store.js";
import { writeFileAtomic } from "../tools/handoff.js";

export const POWER_ALERTS_FILE = join("config", "power-alerts.json");
export const POWER_ALERTS_SET_EVENT = "power_alerts_set";
/** `all`: unplugged, low battery and after sleep. `low`: low battery only. `off`: none. */
export const POWER_ALERT_CHOICES = ["all", "low", "off"] as const;
export type PowerAlertChoice = (typeof POWER_ALERT_CHOICES)[number];
export const MIN_LOW_PERCENT = 5;
export const MAX_LOW_PERCENT = 50;

export interface PowerAlerts {
  readonly low_percent: number;
  readonly alerts: PowerAlertChoice;
}

export const POWER_ALERTS_DEFAULT: PowerAlerts = Object.freeze({ low_percent: 20, alerts: "all" });

export interface PowerAlertsSetting extends PowerAlerts {
  /** `unset` and `invalid` (a file that can't be read): the default applies. */
  readonly state: "set" | "unset" | "invalid";
}

/** Whether `v` is exactly `{low_percent, alerts}` within the bounds. */
export function isPowerAlerts(v: unknown): v is PowerAlerts {
  if (typeof v !== "object" || v === null || Array.isArray(v) || Object.keys(v).length !== 2) return false;
  const { low_percent: low, alerts } = v as Record<string, unknown>;
  return Number.isInteger(low) && (low as number) >= MIN_LOW_PERCENT && (low as number) <= MAX_LOW_PERCENT && (POWER_ALERT_CHOICES as readonly unknown[]).includes(alerts);
}

/** The owner's setting. Never throws. */
export function readPowerAlerts(dataDir: string): PowerAlertsSetting {
  try {
    const v = JSON.parse(readFileSync(join(dataDir, POWER_ALERTS_FILE), "utf8")) as unknown;
    if (isPowerAlerts(v)) return { state: "set", low_percent: v.low_percent, alerts: v.alerts };
  } catch (err) {
    if ((err as { code?: unknown }).code === "ENOENT") return { state: "unset", ...POWER_ALERTS_DEFAULT };
  }
  return { state: "invalid", ...POWER_ALERTS_DEFAULT };
}

/** Set the owner's setting (`null`: back to the default) and record it. Owner route only. */
export function writePowerAlerts(store: Store, value: PowerAlerts | null, at: Date): PowerAlertsSetting {
  const path = join(store.dataDir, POWER_ALERTS_FILE);
  if (value === null) rmSync(path, { force: true });
  else writeFileAtomic(path, `${JSON.stringify({ low_percent: value.low_percent, alerts: value.alerts }, null, 2)}\n`);
  appendEvent(store, POWER_ALERTS_SET_EVENT, NO_REF, { low_percent: value?.low_percent ?? null, alerts: value?.alerts ?? null }, at.toISOString());
  return readPowerAlerts(store.dataDir);
}

/** Whether `method path` writes the setting: refused to a kernel-started session by the API server. */
export function isPowerAlertsWrite(method: string | undefined, path: string): boolean {
  return method === "PUT" && path === "/power/alerts";
}
