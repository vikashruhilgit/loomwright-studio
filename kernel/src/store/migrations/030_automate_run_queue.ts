import type Database from "better-sqlite3";
import type { Migration } from "./types.js";

const TABLES = `
CREATE TABLE IF NOT EXISTS automate_run_order (
  queue_id INTEGER PRIMARY KEY,
  position REAL NOT NULL,
  set_at   TEXT NOT NULL
);
`;

/**
 * The owner's order of queued `/automate` runs (lq1, D55). A queued run IS its
 * pending `automate_run` message event in `event_queue` (no second queue); this
 * table holds only the order the owner set, one row per event he moved:
 *
 * - `queue_id`: the `event_queue` row the run is (no SQL foreign key, as every
 *   table that names a queue row; the queue is never deleted from);
 * - `position`: the run's sort key. A run with no row sorts by its queue id, so
 *   the default order is enqueue order; a move rewrites the keys of the queued
 *   runs only, reusing the keys they already had, so a run queued later still
 *   sorts after every run queued before it;
 * - `set_at`: ISO-8601 from the kernel clock (no SQL default).
 *
 * Only the owner's route writes it (`src/gui/run-queue.ts`), never a session or a
 * kernel tool (invariant 3). `event_queue.priority` keeps its meaning: the
 * loop's dispatch order across every event kind (`docs/architecture/queue.md`).
 *
 * Does not touch `events` or its triggers. Creates no SQL trigger: the integrity
 * check refuses any trigger the kernel does not list. Safe to re-run:
 * `CREATE TABLE IF NOT EXISTS`.
 */
export const automateRunQueue: Migration = {
  version: 30,
  name: "automate_run_queue",
  up: (db: Database.Database) => {
    db.exec(TABLES);
  },
};
