import type Database from "better-sqlite3";
import type { Migration } from "./types.js";

/**
 * D214: the email drafts Studio made, so an agent can change those and no other. `draft_id` is the mail service's id,
 * `mailbox` the address it was saved in (another mailbox's drafts are never Studio's to change), `session` the session
 * that asked. No recipient, subject or text: the draft itself is kept only in the mailbox.
 *
 * Creates no SQL trigger. Safe to re-run.
 */
export const emailDrafts: Migration = {
  version: 53,
  name: "email_drafts",
  up: (db: Database.Database) => {
    db.exec(`CREATE TABLE IF NOT EXISTS email_drafts (
      mailbox TEXT NOT NULL,
      draft_id TEXT NOT NULL,
      session INTEGER NOT NULL,
      created_at TEXT NOT NULL,
      PRIMARY KEY (mailbox, draft_id)
    )`);
  },
};
