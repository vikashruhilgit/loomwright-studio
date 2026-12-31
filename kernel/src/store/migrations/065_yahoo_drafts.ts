import type Database from "better-sqlite3";
import type { Migration } from "./types.js";

/**
 * D320: which email at Yahoo each of Studio's drafts is now. Yahoo can't change a draft in place, so every change makes a
 * new one with a new number (`email_id`), while agents, cards and `email_drafts` keep Studio's own `draft_id`. Only a number
 * in this table is ever removed from the Drafts folder. `state`: `sending` from right before an email is handed over until it
 * is known how that ended, `sent` once it went out, `tidied` when the draft is away and the Sent folder was seen to. An email
 * past `open` is never changed or offered to the owner again. `handed_at`: when it was handed over last. `doubted`: once nobody knew
 * whether it was sent, so Sent is looked at again before it goes. No recipient, subject or text.
 *
 * Creates no SQL trigger. Safe to re-run.
 */
export const yahooDrafts: Migration = {
  version: 65,
  name: "yahoo_drafts",
  up: (db: Database.Database) => {
    db.exec(`CREATE TABLE IF NOT EXISTS yahoo_drafts (
      draft_id TEXT PRIMARY KEY,
      mailbox  TEXT NOT NULL,
      email_id TEXT NOT NULL,
      state    TEXT NOT NULL DEFAULT 'open' CHECK (state IN ('open', 'sending', 'sent', 'tidied')),
      handed_at TEXT,
      doubted  INTEGER NOT NULL DEFAULT 0
    )`);
  },
};
