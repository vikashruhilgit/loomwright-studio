import type { Migration } from "./types.js";

/**
 * One compaction of the repeated `playbook_not_enabled` misses written before
 * a repeat of the same fact stopped being appended. For each trigger, and for
 * each distinct error, message, status, playbook status and connector status,
 * the newest row stays. Every other kind stays, including a miss for another
 * reason. The delete guard is dropped only for this statement and recreated
 * with its original text before the migration commits, so a failure rolls the
 * delete back with the guard still in place.
 */
export const compactPlaybookMisses: Migration = {
  version: 35,
  name: "compact_playbook_misses",
  up: `
DROP TRIGGER events_no_delete;

DELETE FROM events
WHERE kind = 'trigger_missed'
  AND json_valid(payload_json)
  AND json_extract(payload_json, '$.reason') = 'playbook_not_enabled'
  AND id NOT IN (
    SELECT MAX(id) FROM events
    WHERE kind = 'trigger_missed'
      AND json_valid(payload_json)
      AND json_extract(payload_json, '$.reason') = 'playbook_not_enabled'
    GROUP BY
      json_extract(payload_json, '$.trigger_id'),
      json_extract(payload_json, '$.error'),
      json_extract(payload_json, '$.message'),
      json_extract(payload_json, '$.status'),
      json_extract(payload_json, '$.playbook_status'),
      json_extract(payload_json, '$.connector_status')
  );

CREATE TRIGGER events_no_delete BEFORE DELETE ON events
BEGIN
  SELECT RAISE(ABORT, 'events is append-only');
END;
`,
};
