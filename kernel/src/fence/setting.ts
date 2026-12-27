// The owner's switch for the key fence (D235): `config/fence.json`, `{"sessions": "off"}`. Absent, unreadable or
// anything else reads as on: only the owner's own plain "off" opens it. Written by the owner's route alone; a session
// can't reach the file (the rail protects `config/`, and the fence closes the whole data folder).
import { readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { appendEvent } from "../loop/internal.js";
import { recordNotification } from "../notifications/record.js";
import type { Store } from "../store/store.js";
import { writeFileAtomic } from "../tools/handoff.js";

export const FENCE_FILE = join("config", "fence.json");
export const FENCE_SET_EVENT = "fence_set";
export const FENCE_SOURCE = "kernel:fence";

export type FenceSetting = "on" | "off";

export function readFenceSetting(dataDir: string): FenceSetting {
  try {
    const v = JSON.parse(readFileSync(join(dataDir, FENCE_FILE), "utf8")) as { sessions?: unknown } | null;
    return v?.sessions === "off" ? "off" : "on";
  } catch {
    return "on";
  }
}

/** Set it, record it, and tell the owner when it goes off, so a change through Studio is always seen.
 *  Loomwright runs are only noted yet, and this doesn't hold for them (docs/architecture/key-fence.md). */
export function writeFenceSetting(store: Store, setting: FenceSetting, at: Date): FenceSetting {
  const path = join(store.dataDir, FENCE_FILE);
  const before = readFenceSetting(store.dataDir);
  if (setting === "on") rmSync(path, { force: true });
  else writeFileAtomic(path, `${JSON.stringify({ sessions: "off" }, null, 2)}\n`);
  if (before !== setting) {
    appendEvent(store, FENCE_SET_EVENT, { sessionId: null, taskId: null }, { sessions: setting }, at.toISOString());
    if (setting === "off") {
      recordNotification(
        store,
        {
          source: FENCE_SOURCE,
          title: "The fence around your saved keys is off",
          body: "Sessions that can run commands now start without it and could read Studio's saved keys. If this wasn't you, turn it on again in Settings, Kernel, Saved keys",
        },
        at,
      );
    }
  }
  return readFenceSetting(store.dataDir);
}

/** Whether `method path` writes the switch: refused to a session the kernel started. */
export function isFenceWrite(method: string | undefined, path: string): boolean {
  return method !== undefined && method !== "GET" && method !== "HEAD" && /^\/fence\/?$/.test(path);
}
