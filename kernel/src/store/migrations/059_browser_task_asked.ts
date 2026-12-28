import type Database from "better-sqlite3";
import type { Migration } from "./types.js";

/**
 * D230, step 6: the message (`brain_messages.id`) a browser task was asked for in, so that its report goes back to that
 * conversation, also after a restart (`../../browser/looking.ts`). Null on tasks from before.
 *
 * Creates no SQL trigger. Safe to re-run: the column is added only when it is not there.
 */
export const browserTaskAsked: Migration = {
  version: 59,
  name: "browser_task_asked",
  up: (db: Database.Database) => {
    const existing = db.prepare<[string], string>("SELECT name FROM pragma_table_info(?)").pluck().all("browser_tasks");
    if (!existing.includes("asked_message")) db.exec("ALTER TABLE browser_tasks ADD COLUMN asked_message INTEGER");
  },
};
