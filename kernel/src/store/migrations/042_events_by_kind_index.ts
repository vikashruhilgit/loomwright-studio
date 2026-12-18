import type { Migration } from "./types.js";

/**
 * D142: the reads of `events` by kind. Most of the kernel's per-tick checks ask
 * for the newest event of one kind (`kill_switch_engaged`/`_released`, a lane
 * card's `lane_card_delivery`, a trigger's state) or walk one kind's rows with
 * a `json_extract` filter. No index led with `kind` (migration 34's leads with
 * `session_id`), so each of those walked the whole table: at about 105k events
 * the main loop's due work held the event loop 130 to 230 ms on every 1 s
 * tick, and one lane-card lookup took 950 ms, on an idle machine. Under load
 * the app's requests timed out ("Couldn't reach the kernel"). With
 * `(kind, id)` such a read touches only that kind's rows, newest first by id.
 * Not a trigger, so the append-only guards are unchanged. Safe to re-run.
 */
export const eventsByKindIndex: Migration = {
  version: 42,
  name: "events_by_kind_index",
  up: `
CREATE INDEX IF NOT EXISTS events_by_kind_id ON events (kind, id);
`,
};
