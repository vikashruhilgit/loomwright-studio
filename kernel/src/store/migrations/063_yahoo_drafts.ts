import type Database from "better-sqlite3";
import type { Migration } from "./types.js";

/**
 * D320: which email at Yahoo each of Studio's drafts is now. Yahoo can't change a draft in place, so every change makes a
 * new one with a new number (`email_id`), while agents, cards and `email_drafts` keep Studio's own `draft_id`. Only a number
 * in this table is ever removed from the Drafts folder. No recipient, subject or text.
 *
 * Creates no SQL trigger. Safe to re-run.
 */
export const yahooDrafts: Migration = {
  version: 63,
  name: "yahoo_drafts",
  up: (db: Database.Database) => {
    db.exec(`CREATE TABLE IF NOT EXISTS yahoo_drafts (
      draft_id TEXT PRIMARY KEY,
      mailbox  TEXT NOT NULL,
      email_id TEXT NOT NULL
    )`);
  },
};
