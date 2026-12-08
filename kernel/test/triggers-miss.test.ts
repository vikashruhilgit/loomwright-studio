// `appendTriggerMiss`: a miss that repeats the trigger's newest audit row is not written again, and nothing else is
// dropped. Found in review of #383: the check compared only with the newest miss (ignoring fires between), left out
// the repo, reset and playbook, and could drop the row that links a notification.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { appendEvent, NO_REF } from "../src/loop/internal.js";
import { Store } from "../src/store/index.js";
import { appendTriggerMiss } from "../src/triggers/miss.js";
import { events } from "./budget-helpers.js";

const stores: Store[] = [];
const dirs: string[] = [];
afterEach(() => {
  for (const store of stores.splice(0)) store.close();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function open(): Store {
  const dir = mkdtempSync(join(tmpdir(), "studio-miss-"));
  dirs.push(dir);
  const store = new Store({ dataDir: dir });
  stores.push(store);
  return store;
}

const AT = "2026-12-08T09:00:00.000Z";
const miss = (store: Store, payload: Record<string, unknown>): boolean => appendTriggerMiss(store, { trigger_id: 7, scheduled_at: AT, ...payload }, AT);
const misses = (store: Store): unknown[] => events(store, "trigger_missed").map((e) => e.payload);

describe("appendTriggerMiss", () => {
  it("drops a back-to-back repeat of the same fact, whatever the instant", () => {
    const store = open();
    expect(miss(store, { reason: "kill_switch" })).toBe(true);
    expect(miss(store, { reason: "kill_switch", scheduled_at: "2026-12-08T10:00:00.000Z" })).toBe(false);
    expect(misses(store)).toHaveLength(1);
  });

  it("writes the same miss again after a fire, an edit or a toggle of that trigger: a new episode", () => {
    const store = open();
    miss(store, { reason: "kill_switch" });
    for (const kind of ["trigger_fired", "trigger_updated", "trigger_toggled"]) {
      appendEvent(store, kind, NO_REF, { trigger_id: 7 }, AT);
      expect(miss(store, { reason: "kill_switch" }), kind).toBe(true);
    }
    expect(misses(store)).toHaveLength(4);
  });

  it("another trigger's rows neither end nor continue this trigger's episode", () => {
    const store = open();
    miss(store, { reason: "paused" });
    appendEvent(store, "trigger_fired", NO_REF, { trigger_id: 8 }, AT);
    expect(miss(store, { reason: "paused" })).toBe(false);
  });

  it("a different repo, reset time, playbook or connector is a new fact", () => {
    const store = open();
    miss(store, { reason: "rate_limited", repo: "o/a", resets_at: "2026-12-08T10:00:00Z" });
    expect(miss(store, { reason: "rate_limited", repo: "o/b", resets_at: "2026-12-08T10:00:00Z" })).toBe(true);
    expect(miss(store, { reason: "rate_limited", repo: "o/b", resets_at: "2026-12-08T11:00:00Z" })).toBe(true);
    miss(store, { reason: "source_error", repo: "o/a", error: "unreachable" });
    expect(miss(store, { reason: "source_error", repo: "o/b", error: "unreachable" })).toBe(true);
    miss(store, { reason: "playbook_not_enabled", playbook: "one", playbook_status: "draft" });
    expect(miss(store, { reason: "playbook_not_enabled", playbook: "two", playbook_status: "draft" })).toBe(true);
    miss(store, { reason: "connector_missing", connector: "jira", connector_status: "expired" });
    expect(miss(store, { reason: "connector_missing", connector: "linear", connector_status: "expired" })).toBe(true);
  });

  it("always writes a miss that carries a notification: it is the row that links it", () => {
    const store = open();
    miss(store, { reason: "connector_missing", connector_status: "expired" });
    expect(miss(store, { reason: "connector_missing", connector_status: "expired", notification_id: 3 })).toBe(true);
    expect(misses(store)).toHaveLength(2);
  });
});
