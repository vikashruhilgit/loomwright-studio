import type Database from "better-sqlite3";
import type { Migration } from "./types.js";

const TABLES = `
CREATE TABLE IF NOT EXISTS project_question_settings (
  workspace_id  INTEGER PRIMARY KEY,
  allowed_kinds TEXT NOT NULL,
  answer_cap    INTEGER,
  set_at        TEXT NOT NULL
);
`;

/**
 * A Loomwright project's question routing (lq3, D57): which kinds of a run's question the project's Manager may
 * answer, and how many answers it may give per run. One row per saved workspace whose owner saved the settings.
 *
 * - `workspace_id`: the `saved_workspaces` row (no SQL foreign key, as `loomwright_project_crew`: every read joins
 *   the saved workspace);
 * - `allowed_kinds`: a JSON array of kinds, each a Loomwright gate-catalog code or `run_stop_question`. No default
 *   ships (invariant 1); an empty array answers nothing;
 * - `answer_cap`: the most Manager answers per run; `NULL` (unset) is no limit (D64, owner 2026-12-09; was "answers nothing" under D57, owner 2026-12-06).
 *   Dropped by migration 40 (D100: no per-run cap);
 * - `set_at`: ISO-8601 from the kernel clock. Run events before it wake nobody (no backfill).
 *
 * Only the owner's route writes it (`PUT /loomwright/workspaces/:id/manager/questions`): no kernel tool or session
 * does (invariant 3). Creates no SQL trigger. Safe to re-run: `CREATE TABLE IF NOT EXISTS`.
 */
export const projectQuestionSettings: Migration = {
  version: 32,
  name: "project_question_settings",
  up: (db: Database.Database) => {
    db.exec(TABLES);
  },
};
