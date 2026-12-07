import type { Migration } from "./types.js";

/**
 * Reads of `events` by session and kind (a session reloading its output walks
 * `tool_decision` and `session_output_appended`), and the newest `trigger_missed`
 * of one trigger (a repeated miss is not written again). The miss index covers
 * only valid JSON, so a corrupt payload can still be appended and is skipped
 * on read. Neither index is a trigger, so the append-only guards are
 * unchanged. Safe to re-run.
 */
export const eventsReadIndex: Migration = {
  version: 34,
  name: "events_read_index",
  up: `
CREATE INDEX IF NOT EXISTS events_by_session_kind_id ON events (session_id, kind, id);
CREATE INDEX IF NOT EXISTS events_trigger_miss_by_trigger ON events (
  json_extract(payload_json, '$.trigger_id'),
  id
) WHERE kind = 'trigger_missed' AND json_valid(payload_json);
`,
};
