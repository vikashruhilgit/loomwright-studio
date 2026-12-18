import type { Migration } from "./types.js";

/**
 * D145: the `automate-run` steps by the session they started. The kernel maps a run session to its launch through the
 * done `automate-run` step that stored its `session_id` (`runLaunchOf`, `liveRunSessions`, `runSessionLive`,
 * `latestRunSessionOf`, run metrics, paused runs). Those steps are a few hundred among every event's work steps (211 of
 * 62,335 on the owner's db, 2026-12-18), and with no index over them each read walked the whole table and parsed every
 * row's JSON: 17 to 134 ms a call on a copy of that db, growing with the table. This partial index holds only the done
 * `automate-run` steps with valid JSON, keyed by their stored session id, so those reads touch only those rows. A query
 * uses it only when its WHERE states the same five terms (`AUTOMATE_RUN_STEP_WHERE` in `automate/run-sessions.ts`).
 * `json_valid` in the WHERE keeps a malformed `result_json` out of the index, so a work step can still be written with
 * any `result_json`. The key is matched by its suffix, its first six characters and a length of at least 19 (so the two never share a
 * character), which selects exactly the keys `GLOB 'event:*:automate-run'` selects. Not that GLOB itself: every work
 * step's key starts `event:`, so the planner read that prefix as a range on the key index and walked every row. Not a trigger. Safe to re-run.
 */
export const automateRunStepSessionIndex: Migration = {
  version: 43,
  name: "automate_run_step_session_index",
  up: `
CREATE INDEX IF NOT EXISTS work_steps_automate_run_session ON work_steps (json_extract(result_json, '$.session_id'))
  WHERE substr(key, -13) = ':automate-run' AND substr(key, 1, 6) = 'event:' AND length(key) >= 19 AND status = 'done' AND json_valid(result_json);
`,
};
