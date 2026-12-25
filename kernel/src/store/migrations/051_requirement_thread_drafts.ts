import type Database from "better-sqlite3";
import type { Migration } from "./types.js";

/**
 * D195: the drafts a requirements conversation was started with (a JSON list of paths under
 * `.supervisor/requirements/proposed/`), so its page can say what became of each and close the ones a published
 * requirement covers. Nullable, no default: null is a conversation about no drafts, as every earlier row is.
 *
 * Creates no SQL trigger. Safe to re-run: the column is added only when `PRAGMA table_info` does not already list it
 * (the pattern of migrations 19, 47 and 48).
 */
export const requirementThreadDrafts: Migration = {
  version: 51,
  name: "requirement_thread_drafts",
  up: (db: Database.Database) => {
    const existing = db.prepare<[string], string>("SELECT name FROM pragma_table_info(?)").pluck().all("requirement_threads");
    if (!existing.includes("drafts_json")) db.exec("ALTER TABLE requirement_threads ADD COLUMN drafts_json TEXT");
  },
};
