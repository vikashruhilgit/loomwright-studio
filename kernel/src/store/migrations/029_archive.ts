import type Database from "better-sqlite3";
import type { Migration } from "./types.js";

/** The columns migration 29 adds to existing tables, in the order it adds them. */
const COLUMNS: ReadonlyArray<{ readonly table: string; readonly column: string; readonly definition: string }> = [
  { table: "agents", column: "archived_at", definition: "TEXT" },
  { table: "playbooks", column: "archived_at", definition: "TEXT" },
];

/**
 * The owner's archive (hk-1): `agents.archived_at` and `playbooks.archived_at`,
 * the instant the owner archived the row, or null when it is not archived.
 * Archive is a flag, never a delete: no row, version, session, run, approval,
 * event or file is removed, and restore only clears the column again. Only
 * the owner's routes write it (`src/agents/archive.ts`,
 * `src/playbooks/archive.ts`); no agent tool does.
 *
 * Nullable, no default: a row from before this migration reads null (not
 * archived), and the kernel never backfills it. Checked in code, with no SQL
 * CHECK (an ISO instant, as every `*_at` column).
 *
 * Does not touch `events` or its triggers. Creates no SQL trigger: the
 * integrity check refuses any trigger the kernel does not list. Safe to
 * re-run: `up` adds a column only when `PRAGMA table_info` does not already
 * list it (the pattern of migrations 15, 17, 18, 19, 21, 23 and 25).
 */
export const archive: Migration = {
  version: 29,
  name: "archive",
  up: (db: Database.Database) => {
    const existing = db.prepare<[string], string>("SELECT name FROM pragma_table_info(?)").pluck();
    for (const { table, column, definition } of COLUMNS) {
      if (existing.all(table).includes(column)) continue;
      db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
    }
  },
};
