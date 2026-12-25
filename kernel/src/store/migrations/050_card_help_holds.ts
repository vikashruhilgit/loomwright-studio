import type Database from "better-sqlite3";
import type { Migration } from "./types.js";

/**
 * The timed hold behind "Help me decide" (`../../approvals/help-hold.ts`). One row per question card held while the
 * owner is being helped: until when (`until_at`, set when the hold is placed, so a kill never leaves a card held with no
 * end), how many minutes after the help it runs for, and whether the Manager could have answered the card before
 * (`manager_waits`: only then is the card offered to it again). `saved_workspaces.help_hold_minutes` is the owner's own
 * number for the project (null: the default).
 *
 * Does not touch `events` or its triggers. Creates no SQL trigger. Safe to re-run.
 */
export const cardHelpHolds: Migration = {
  version: 50,
  name: "card_help_holds",
  up: (db: Database.Database) => {
    db.exec(`
      CREATE TABLE IF NOT EXISTS card_help_holds (
        approval_id    INTEGER PRIMARY KEY,
        placed_at      TEXT NOT NULL,
        until_at       TEXT NOT NULL,
        minutes        INTEGER NOT NULL,
        manager        TEXT NOT NULL,
        manager_waits  INTEGER NOT NULL CHECK (manager_waits IN (0, 1))
      );
    `);
    const cols = db.prepare("PRAGMA table_info(saved_workspaces)").all() as { name: string }[];
    if (!cols.some((c) => c.name === "help_hold_minutes")) db.exec("ALTER TABLE saved_workspaces ADD COLUMN help_hold_minutes INTEGER");
  },
};
