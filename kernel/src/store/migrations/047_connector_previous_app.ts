import type Database from "better-sqlite3";
import type { Migration } from "./types.js";

/** The columns migration 47 adds to `connectors`, in the order it adds them. */
const COLUMNS: ReadonlyArray<{ readonly column: string; readonly definition: string }> = [
  { column: "previous_app_slug", definition: "TEXT" },
  { column: "previous_app_id", definition: "INTEGER" },
];

/**
 * D176: the GitHub App a Disconnect left on GitHub. Disconnecting an App
 * connection forgets its key (the Keychain items go) but the App itself stays
 * on GitHub, so its slug and id are kept here: Disconnect links the App's page
 * (where the owner deletes it), and Connect offers "Reconnect <slug>" before
 * creating a new App. Both are cleared once an install lands (a reconnect or a
 * new App). Nullable, no default: a row from before this migration reads null
 * for both, which means "no previous App known". Neither is a secret (the
 * slug is public, the id is in every JWT the App signs).
 *
 * Does not touch `events` or its triggers. Creates no SQL trigger. Safe to
 * re-run: each column is added only when `PRAGMA table_info` does not already
 * list it (the pattern of migration 19).
 */
export const connectorPreviousApp: Migration = {
  version: 47,
  name: "connector_previous_app",
  up: (db: Database.Database) => {
    const existing = db.prepare<[string], string>("SELECT name FROM pragma_table_info(?)").pluck().all("connectors");
    for (const { column, definition } of COLUMNS) {
      if (existing.includes(column)) continue;
      db.exec(`ALTER TABLE connectors ADD COLUMN ${column} ${definition}`);
    }
  },
};
