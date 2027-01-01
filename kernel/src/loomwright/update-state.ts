// The update's in-memory record and its version compare, apart from `./plugin-update.ts` so `./update-wake.ts` can read them
// without an import cycle (plugin-update > catalogue > action-policy > launch > coordinator-wake > update-wake). Type-only imports here.

import type { Store } from "../store/store.js";
import type { UpdateRun } from "./plugin-update.js";

/** Each store's current or last update; the only copy, written by `./plugin-update.ts` alone. */
export const RUNS = new WeakMap<Store, UpdateRun>();

/** Stores where another plugin is being installed (D338: Frame): Loomwright's update waits, since both write Claude Code's one record. */
export const OTHER_INSTALLS = new WeakSet<Store>();

/** The current or last update's record (in memory), or null: D93's hold reads how the update it started ended. */
export function currentUpdateRun(store: Store): UpdateRun | null {
  return RUNS.get(store) ?? null;
}

const RELEASE = /^(\d{1,15})\.(\d{1,15})\.(\d{1,15})$/;

/** Whether `to` is a higher `MAJOR.MINOR.PATCH` than `from`. Anything else (a pre-release, an unreadable text) is never newer. */
export function isNewerRelease(from: string, to: string): boolean {
  const a = RELEASE.exec(from);
  const b = RELEASE.exec(to);
  if (a === null || b === null) return false;
  for (let i = 1; i <= 3; i++) {
    const x = Number(a[i]);
    const y = Number(b[i]);
    if (x !== y) return y > x;
  }
  return false;
}
