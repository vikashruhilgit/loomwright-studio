import type Database from "better-sqlite3";
import type { Migration } from "./types.js";

/** The columns migration 45 adds to existing tables, in the order it adds them. */
const COLUMNS: ReadonlyArray<{ readonly table: string; readonly column: string; readonly definition: string }> = [
  { table: "sessions", column: "start_reason", definition: "TEXT" },
  { table: "sessions", column: "start_detail_json", definition: "TEXT" },
];

/**
 * D160: why the kernel started each session. `sessions.start_reason` is one of `START_REASON_KINDS`
 * (`../../sessions/start-reason.ts`), and `sessions.start_detail_json` the reason's detail as JSON (the coordinator wake's
 * keys and owners, the Manager check's judge, the playbook, the crew member that sent a message), or null. The session
 * manager writes both in the same `INSERT` that creates the row, from what the caller that starts the session passes
 * (`StartSessionParams.startReason`). Nullable, no default, never backfilled: a row from before this migration reads null,
 * which the API reports as `unknown`.
 *
 * Does not touch `events` or its triggers. Creates no SQL trigger. Safe to re-run: each column is added only when
 * `PRAGMA table_info` does not already list it (as migration 15 does).
 */
export const sessionStartReason: Migration = {
  version: 45,
  name: "session_start_reason",
  up: (db: Database.Database) => {
    const existing = db.prepare<[string], string>("SELECT name FROM pragma_table_info(?)").pluck();
    for (const { table, column, definition } of COLUMNS) {
      if (existing.all(table).includes(column)) continue;
      db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
    }
  },
};
