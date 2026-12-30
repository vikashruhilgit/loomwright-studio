// The owner's Notifications switch (D313): `config/notifications.json`, `{"on": false}`. Absent, unreadable or anything
// else reads as on: only the owner's own plain "off" silences Studio. Off means no pop-up at all: a notification is
// recorded as before and settled `not_shown` (`./deliver.ts`), and Loomwright's own banners are turned off in every
// session and lane started meanwhile (`withQuiet`). Written by the owner's route alone (`../gui/settings.ts`).
import { readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { NO_REF, appendEvent } from "../loop/internal.js";
import { getWorkStep } from "../loop/steps.js";
import type { Store } from "../store/store.js";
import { writeFileAtomic } from "../tools/handoff.js";
import { deliveryStepKey } from "./record.js";

export const NOTIFICATIONS_FILE = join("config", "notifications.json");
/** What a notification settled while the switch is off says. */
export const NOT_SHOWN_DETAIL = "notifications are off";

export function notificationsOn(dataDir: string): boolean {
  try {
    return (JSON.parse(readFileSync(join(dataDir, NOTIFICATIONS_FILE), "utf8")) as { on?: unknown } | null)?.on !== false;
  } catch {
    return true;
  }
}

/** Set it and record it. Going on first settles what still waits as not shown, so nothing old pops up. */
export function setNotifications(store: Store, on: boolean, now: Date): boolean {
  const before = notificationsOn(store.dataDir);
  if (on) {
    if (!before) for (const id of store.prepare<[], number>("SELECT id FROM notifications WHERE delivery_status = 'pending'").pluck().all()) settleNotShown(store, id);
    rmSync(join(store.dataDir, NOTIFICATIONS_FILE), { force: true });
  } else writeFileAtomic(join(store.dataDir, NOTIFICATIONS_FILE), `${JSON.stringify({ on: false }, null, 2)}\n`);
  if (before !== on) appendEvent(store, "notifications_set", NO_REF, { on }, now.toISOString());
  return notificationsOn(store.dataDir);
}

/** Settle pending notification `id` as not shown. One whose post had begun keeps its own outcome: whether it did. */
export function settleNotShown(store: Store, id: number): boolean {
  if (getWorkStep(store, deliveryStepKey(id)) !== undefined) return false;
  return store.prepare<[string, number]>("UPDATE notifications SET delivery_status = 'not_shown', delivery_detail = ? WHERE id = ? AND delivery_status = 'pending'").run(NOT_SHOWN_DETAIL, id).changes > 0;
}

/** `env` with Loomwright's own desktop banners off while the switch is (`scripts/notify-desktop.sh` reads the name). */
export function withQuiet<E extends Readonly<Record<string, string | undefined>>>(env: E, dataDir: string): E {
  return notificationsOn(dataDir) ? env : { ...env, LOOMWRIGHT_DESKTOP_NOTIFICATIONS: "0" };
}
