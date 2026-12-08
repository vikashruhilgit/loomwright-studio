// A repeated miss of one trigger. The schedule still moves (`next_fire_at`); the
// log keeps a row only when the miss is a new fact. The same reason, with the
// same error, message, status, repo, rate-limit reset, playbook (slug and status)
// or connector (kind, client and status), is the fact already recorded (a
// playbook left off, a connector that stays expired). A changed reason, or any
// changed field above, is a new row.
//
// "Already recorded" means the trigger's newest audit row is that miss. A fire,
// an edit, a toggle or a re-register after it ends the episode, so the same miss
// later (the kill switch engaged again on Friday after a week of fires) is a new
// row. A miss that raised a notification is always written: it is the row that
// links the notification. Found in review of #383.
//
// `scheduled_at` and `next_fire_at` are the instant, not the fact, so they
// never make a repeat look new.
import { appendEvent, NO_REF } from "../loop/internal.js";
import type { Store } from "../store/store.js";

/** Payload fields that say what the miss was. Absent and `undefined` compare equal. */
const FACT_FIELDS = ["reason", "error", "message", "status", "repo", "resets_at", "playbook", "playbook_status", "connector", "client", "connector_status"] as const;

/**
 * The trigger's newest audit row of any kind (`TRIGGER_AUDIT_KINDS` in `./store.ts`, less `trigger_removed`, after
 * which nothing fires). Listed here, not imported, because `./store.ts` imports this file.
 */
const LAST_AUDIT =
  "SELECT kind, payload_json FROM events WHERE kind IN ('trigger_registered', 'trigger_fired', 'trigger_missed', 'trigger_toggled', 'trigger_updated') AND json_valid(payload_json) AND json_extract(payload_json, '$.trigger_id') = ? ORDER BY id DESC LIMIT 1";

function sameFact(previous: Record<string, unknown>, payload: Record<string, unknown>): boolean {
  return FACT_FIELDS.every((key) => previous[key] === payload[key]);
}

/**
 * Append `trigger_missed` for `payload` unless this trigger's newest audit row
 * is a miss of the same fact. Returns whether a row was written. The caller has
 * already moved the trigger; a skipped row does not roll that back.
 */
export function appendTriggerMiss(store: Store, payload: Record<string, unknown>, at: string): boolean {
  const triggerId = payload.trigger_id;
  if (typeof triggerId === "number" && Number.isSafeInteger(triggerId) && payload.notification_id === undefined) {
    const last = store.prepare<[number], { kind: string; payload_json: string }>(LAST_AUDIT).get(triggerId);
    if (last !== undefined && last.kind === "trigger_missed") {
      try {
        const parsed: unknown = JSON.parse(last.payload_json);
        if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed) && sameFact(parsed as Record<string, unknown>, payload)) return false;
      } catch {
        // A payload that does not parse is not the same fact: record this one.
      }
    }
  }
  appendEvent(store, "trigger_missed", NO_REF, payload, at);
  return true;
}
