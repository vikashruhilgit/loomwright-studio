import type { Migration } from "./types.js";

/**
 * Deliberately does nothing. As first merged (#385) this deleted repeated `playbook_not_enabled` misses from
 * `events`, dropping and recreating the `events_no_delete` guard to do it. `events` is append-only: the feed's
 * "none twice and none missed" (docs/architecture/feed.md) and the audit trail rest on it, and no decision allows a
 * migration to delete history. It also grouped over all of history, so it erased separate episodes of the same miss,
 * not only back-to-back repeats. New repeats stop at the source (`appendTriggerMiss`, `triggers/miss.ts`); rows
 * already written stay. The version and name are kept, so a store that ran the old body and one that runs this one
 * record the same applied migration. A store that ran the old body has already lost those rows; nothing here can
 * restore them.
 */
export const compactPlaybookMisses: Migration = {
  version: 35,
  name: "compact_playbook_misses",
  up: () => {},
};
