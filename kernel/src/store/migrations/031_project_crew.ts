import type Database from "better-sqlite3";
import type { Migration } from "./types.js";

const TABLES = `
CREATE TABLE IF NOT EXISTS loomwright_project_crew (
  workspace_id INTEGER PRIMARY KEY,
  manager      TEXT NOT NULL,
  set_at       TEXT NOT NULL
);
`;

/**
 * A Loomwright project's Manager slot (lq2, D56): one row per saved workspace whose owner assigned a Manager.
 *
 * - `workspace_id`: the `saved_workspaces` row (no SQL foreign key; removing the workspace leaves the row inert, since
 *   every read joins the saved workspace and a page run's launch re-checks it);
 * - `manager`: the registered crew member's id. The kernel keys on the slot, never on a name;
 * - `set_at`: ISO-8601 from the kernel clock (no SQL default).
 *
 * Only the owner's route writes it (`src/loomwright/project-crew.ts`, `PUT /loomwright/workspaces/:id/manager`): no
 * kernel tool or session does (invariant 3). An empty slot is no row.
 *
 * Does not touch `events` or its triggers. Creates no SQL trigger: the integrity check refuses any trigger the kernel
 * does not list. Safe to re-run: `CREATE TABLE IF NOT EXISTS`.
 */
export const projectCrew: Migration = {
  version: 31,
  name: "project_crew",
  up: (db: Database.Database) => {
    db.exec(TABLES);
  },
};
