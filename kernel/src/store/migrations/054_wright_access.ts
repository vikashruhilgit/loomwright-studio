import type Database from "better-sqlite3";
import type { Migration } from "./types.js";

/**
 * D217: what the owner lets Wright do beyond its tool list, one row per access the owner ever decided (`live_work`, the
 * closed set in `../../brain/access.ts`). `given` is 1 while Wright has it; 0 once the owner took it back, which is
 * also why Wright never asks for it again. `approval_id` is the card the owner allowed, null when they set it in
 * Settings. No row: never given, so Wright does not have it.
 *
 * Does not touch `events` or its triggers. Creates no SQL trigger. Safe to re-run.
 */
export const wrightAccess: Migration = {
  version: 54,
  name: "wright_access",
  up: (db: Database.Database) => {
    db.exec(`
      CREATE TABLE IF NOT EXISTS wright_access (
        access       TEXT PRIMARY KEY,
        given        INTEGER NOT NULL CHECK (given IN (0, 1)),
        changed_at   TEXT NOT NULL,
        approval_id  INTEGER
      );
    `);
  },
};
