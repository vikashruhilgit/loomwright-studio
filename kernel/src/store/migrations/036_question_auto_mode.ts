import type Database from "better-sqlite3";
import type { Migration } from "./types.js";

/**
 * D65: a project's Manager auto mode. Adds `auto_mode` (0 or 1, default 0) to `project_question_settings`: with it on,
 * the project's Manager answers every run question and escalates only a risky one or a diversion. Off by default
 * (invariant 1): every existing row reads 0, so nothing changes until the owner switches it on through the owner-only
 * `PUT /loomwright/workspaces/:id/manager/questions`. Creates no SQL trigger. Safe to re-run: the column is added only
 * when it is missing.
 */
export const questionAutoMode: Migration = {
  version: 36,
  name: "question_auto_mode",
  up: (db: Database.Database) => {
    const cols = db.prepare("PRAGMA table_info(project_question_settings)").all() as { name: string }[];
    if (!cols.some((c) => c.name === "auto_mode")) db.exec("ALTER TABLE project_question_settings ADD COLUMN auto_mode INTEGER NOT NULL DEFAULT 0");
  },
};
