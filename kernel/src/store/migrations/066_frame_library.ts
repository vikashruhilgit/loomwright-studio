import type Database from "better-sqlite3";
import type { Migration } from "./types.js";

/**
 * D339: how the owner arranges what Frame makes. This is Studio's own record: Frame knows nothing of it.
 *
 * `frame_folders`: the Library's folders, which are not folders on disk. `frame_projects`: each film or series the owner
 * named. `dir` is its folder's name under `~/Frame`, and never changes when `name` does. `name_key` is the name as it is
 * compared, so a name that differs only in capitals is taken. `frame_filed`: which folder a thing outside a project is in,
 * under the id Studio gives it; no row means no folder.
 *
 * Creates no SQL trigger. Safe to re-run.
 */
export const frameLibrary: Migration = {
  version: 66,
  name: "frame_library",
  up: (db: Database.Database) => {
    db.exec(`CREATE TABLE IF NOT EXISTS frame_folders (
      id         INTEGER PRIMARY KEY AUTOINCREMENT,
      name       TEXT NOT NULL,
      name_key   TEXT NOT NULL UNIQUE,
      created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS frame_projects (
      id         INTEGER PRIMARY KEY AUTOINCREMENT,
      kind       TEXT NOT NULL CHECK (kind IN ('film', 'series')),
      name       TEXT NOT NULL,
      name_key   TEXT NOT NULL UNIQUE,
      dir        TEXT NOT NULL UNIQUE,
      folder_id  INTEGER REFERENCES frame_folders(id) ON DELETE SET NULL,
      created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS frame_filed (
      thing     TEXT PRIMARY KEY,
      folder_id INTEGER NOT NULL REFERENCES frame_folders(id) ON DELETE CASCADE
    )`);
  },
};
