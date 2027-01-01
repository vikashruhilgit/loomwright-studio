import type Database from "better-sqlite3";
import type { Migration } from "./types.js";

/**
 * D341: one idea for a still, from the owner's press to its pictures (`../../gui/frame-make.ts`).
 *
 * `plan_json` is what one short session wrote from the idea, and `order_json` what the owner's second press asked for.
 * `name` is the thing's own name in Frame, once Frame has made it. `sends_json` has one entry for each time an AI was
 * asked, written before it is asked, so a kernel that stops in between still knows that something may have been sent.
 *
 * Creates no SQL trigger. Safe to re-run.
 */
export const frameMakes: Migration = {
  version: 67,
  name: "frame_makes",
  up: (db: Database.Database) => {
    db.exec(`CREATE TABLE IF NOT EXISTS frame_makes (
      id           INTEGER PRIMARY KEY AUTOINCREMENT,
      idea         TEXT NOT NULL,
      status       TEXT NOT NULL CHECK (status IN ('planning', 'planned', 'making', 'looking', 'done', 'failed', 'stopped', 'lost')),
      plan_json    TEXT,
      order_json   TEXT,
      name         TEXT,
      sends_json   TEXT NOT NULL DEFAULT '[]',
      message      TEXT,
      look_message TEXT,
      plan_session INTEGER,
      look_session INTEGER,
      stop_asked   INTEGER NOT NULL DEFAULT 0,
      started_at   TEXT NOT NULL,
      changed_at   TEXT NOT NULL
    )`);
  },
};
