import type Database from "better-sqlite3";
import type { Migration } from "./types.js";

/**
 * D287: the owner's asks for a model's view of "How Loomwright is doing" (`../../loomwright/doing-ask.ts`). One row per
 * press: the project it was for (null: all of them), a digest of the text that was sent, the model, the session, and the
 * findings it answered with, each with the words of the figures it rests on. The unique index is the "one at a time" rule.
 *
 * Does not touch `events` or its triggers. Creates no SQL trigger. Safe to re-run.
 */
export const doingAsks: Migration = {
  version: 61,
  name: "doing_asks",
  up: (db: Database.Database) => {
    db.exec(`
      CREATE TABLE IF NOT EXISTS doing_asks (
        id            INTEGER PRIMARY KEY,
        workspace_id  INTEGER,
        digest        TEXT NOT NULL,
        model         TEXT NOT NULL,
        status        TEXT NOT NULL CHECK (status IN ('running', 'done', 'failed', 'stopped', 'lost')),
        outcome       TEXT,
        session_id    INTEGER,
        findings_json TEXT,
        started_at    TEXT NOT NULL,
        deadline_at   TEXT NOT NULL,
        ended_at      TEXT
      );
      CREATE UNIQUE INDEX IF NOT EXISTS doing_asks_one_running ON doing_asks (status) WHERE status = 'running';
      CREATE INDEX IF NOT EXISTS doing_asks_session ON doing_asks (session_id);
    `);
  },
};
