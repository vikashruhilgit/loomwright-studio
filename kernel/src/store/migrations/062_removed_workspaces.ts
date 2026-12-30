import { readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import type Database from "better-sqlite3";
import type { Migration } from "./types.js";

/** Migration 24's table (with migration 50's column), its ids never handed out twice. */
const SAVED = `
CREATE TABLE saved_workspaces_new (
  id                INTEGER PRIMARY KEY AUTOINCREMENT,
  path              TEXT NOT NULL UNIQUE,
  repo              TEXT,
  added_at          TEXT NOT NULL,
  last_used_at      TEXT NOT NULL,
  help_hold_minutes INTEGER
);
`;

const REMOVED = `
CREATE TABLE IF NOT EXISTS removed_workspaces (
  id                INTEGER PRIMARY KEY,
  path              TEXT NOT NULL,
  repo              TEXT,
  added_at          TEXT NOT NULL,
  last_used_at      TEXT NOT NULL,
  help_hold_minutes INTEGER,
  removed_at        TEXT NOT NULL
);
`;

/** What a saved project owns by its id, and when each row was made: a row older than the project came from another one. */
export const PROJECT_ROWS = Object.freeze([
  ["loomwright_report_results", "started_at"],
  ["loomwright_action_modes", "set_at"],
  ["loomwright_action_runs", "started_at"],
  ["loomwright_project_crew", "set_at"],
  ["project_question_settings", "set_at"],
  ["standing_answers", "set_at"],
  ["requirement_threads", "created_at"],
  ["doing_asks", "started_at"],
] as const);

/** The data dir's folders that keep a file or a folder per project, named by its id. */
const PROJECT_FOLDERS = ["loomwright-reports", "loomwright-meta", "loomwright-pull"] as const;

/** The highest project id a file on disk is named by (a removed project's files stay). 0 with none, or no data dir. */
function highestOnDisk(dbPath: string): number {
  let top = 0;
  for (const folder of PROJECT_FOLDERS) {
    let names: string[];
    try {
      names = readdirSync(join(dirname(dbPath), folder));
    } catch {
      continue;
    }
    for (const name of names) {
      const id = /^([1-9]\d{0,8})(\.|$)/.exec(name)?.[1];
      if (id !== undefined) top = Math.max(top, Number(id));
    }
  }
  return top;
}

/**
 * D313: a removed project keeps its row, and its id is never given to another.
 *
 * `saved_workspaces.id` was a plain `INTEGER PRIMARY KEY`, which SQLite hands out again after a delete, so a folder
 * added after a removal could get the removed project's Manager, automatic answers, standing answers and chats. Now:
 *
 * - `removed_workspaces` holds a removed project's row, under its own id, until the owner's Undo. It is a table of its
 *   own, not a mark on the row, so everything that reads the saved projects leaves the removed ones out.
 * - `saved_workspaces` is rebuilt with `AUTOINCREMENT` (same columns, order and rows), and its counter starts above
 *   every id a project ever left a trace of: a row, an event or a file.
 * - A saved project that already took a removed one's id gives back what is older than itself: those rows move to an id
 *   that no project has or gets. Nothing is deleted. Rows of a project removed earlier stay as they are, inert.
 *
 * Does not touch `events` or its triggers. Creates no SQL trigger. Safe to re-run: with the counter in place nothing is
 * rebuilt or moved.
 */
export const removedWorkspaces: Migration = {
  version: 62,
  name: "removed_workspaces",
  up: (db: Database.Database) => {
    db.exec(REMOVED);
    const sql = db.prepare<[], string>("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'saved_workspaces'").pluck().get();
    if (sql === undefined) throw new Error("migration 62 needs saved_workspaces (migration 24)");
    if (/AUTOINCREMENT/i.test(sql)) return;
    db.exec(SAVED);
    db.exec("INSERT INTO saved_workspaces_new (id, path, repo, added_at, last_used_at, help_hold_minutes) SELECT id, path, repo, added_at, last_used_at, help_hold_minutes FROM saved_workspaces ORDER BY id");
    db.exec("DROP TABLE saved_workspaces");
    db.exec("ALTER TABLE saved_workspaces_new RENAME TO saved_workspaces");

    const top = (query: string): number => Number(db.prepare<[], number | null>(query).pluck().get() ?? 0);
    let floor = Math.max(
      top("SELECT MAX(id) FROM saved_workspaces"),
      ...PROJECT_ROWS.map(([table]) => top(`SELECT MAX(workspace_id) FROM ${table}`)),
      top("SELECT MAX(json_extract(payload_json, '$.workspace_id')) FROM events WHERE json_valid(payload_json) AND json_type(payload_json, '$.workspace_id') = 'integer'"),
      highestOnDisk(db.name),
    );
    for (const { id, added_at } of db.prepare<[], { id: number; added_at: string }>("SELECT id, added_at FROM saved_workspaces ORDER BY id").all()) {
      const nobody = floor + 1;
      let moved = 0;
      for (const [table, at] of PROJECT_ROWS) moved += db.prepare<[number, number, string]>(`UPDATE ${table} SET workspace_id = ? WHERE workspace_id = ? AND ${at} < ?`).run(nobody, id, added_at).changes;
      if (moved > 0) floor = nobody;
    }
    db.prepare("DELETE FROM sqlite_sequence WHERE name = 'saved_workspaces'").run();
    db.prepare<[number]>("INSERT INTO sqlite_sequence (name, seq) VALUES ('saved_workspaces', ?)").run(floor);
  },
};
