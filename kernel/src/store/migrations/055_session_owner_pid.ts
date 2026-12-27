import type Database from "better-sqlite3";
import type { Migration } from "./types.js";

/**
 * D123: the pid of the kernel that started each session's process group, recorded with its pgid. The reaper leaves a
 * group alone while its leader is still that process's child. Where a dead kernel's children go is up to the
 * computer: pid 1 on a Mac, but another process that stays alive in WSL2. Nullable: rows written before this
 * migration record none.
 *
 * Creates no SQL trigger. Safe to re-run: the column is added only when `PRAGMA table_info` does not already list it.
 */
export const sessionOwnerPid: Migration = {
  version: 55,
  name: "session_owner_pid",
  up: (db: Database.Database) => {
    const existing = db.prepare<[string], string>("SELECT name FROM pragma_table_info(?)").pluck().all("sessions");
    if (!existing.includes("owner_pid")) db.exec("ALTER TABLE sessions ADD COLUMN owner_pid INTEGER");
  },
};
