// A repeated miss of one trigger. The schedule still moves (`next_fire_at`); the
// log keeps a row only when the miss is a new fact. The same reason, with the
// same error, message, status and playbook or connector status, is the fact
// already recorded (a playbook left off, a connector that stays expired). A
// changed reason, or a changed error under the same reason, is a new row.
// `scheduled_at` and `next_fire_at` are the instant, not the fact, so they
// never make a repeat look new.
import { appendEvent, NO_REF } from "../loop/internal.js";
import type { Store } from "../store/store.js";

/** Payload fields that say what the miss was. Absent and `undefined` compare equal. */
const FACT_FIELDS = ["reason", "error", "message", "status", "playbook_status", "connector_status"] as const;

const LAST_MISS =
  "SELECT payload_json FROM events WHERE kind = 'trigger_missed' AND json_valid(payload_json) AND json_extract(payload_json, '$.trigger_id') = ? ORDER BY id DESC LIMIT 1";

function sameFact(previous: Record<string, unknown>, payload: Record<string, unknown>): boolean {
  return FACT_FIELDS.every((key) => previous[key] === payload[key]);
}

/**
 * Append `trigger_missed` for `payload` unless this trigger's newest miss is
 * the same fact. Returns whether a row was written. The caller has already
 * moved the trigger; a skipped row does not roll that back.
 */
export function appendTriggerMiss(store: Store, payload: Record<string, unknown>, at: string): boolean {
  const triggerId = payload.trigger_id;
  if (typeof triggerId === "number" && Number.isSafeInteger(triggerId)) {
    const json = store.prepare<[number], string>(LAST_MISS).pluck().get(triggerId);
    if (typeof json === "string") {
      try {
        const parsed: unknown = JSON.parse(json);
        if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed) && sameFact(parsed as Record<string, unknown>, payload)) return false;
      } catch {
        // A payload that does not parse is not the same fact: record this one.
      }
    }
  }
  appendEvent(store, "trigger_missed", NO_REF, payload, at);
  return true;
}
