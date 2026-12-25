import type Database from "better-sqlite3";
import type { Migration } from "./types.js";

/**
 * D199: the read-only checks of question cards the owner asked for ("Help me decide", `../../loomwright/card-check.ts`).
 * One row per check: the card it is about, a digest of the question it was started for (`question_key`), the kernel
 * session doing it, when it must end by, and what it recorded. `result_json` is written once, then `compare_json` (how
 * it compares with the Manager's advice, which the session is shown only after its result is stored).
 *
 * The two unique indexes are the "once per question" rule: a card has at most one running check, and a question at most
 * one check that is running or done. A check that failed, was stopped, was lost with its kernel, or was replaced after
 * going out of date does not count.
 *
 * Does not touch `events` or its triggers. Creates no SQL trigger. Safe to re-run.
 */
export const cardChecks: Migration = {
  version: 49,
  name: "card_checks",
  up: (db: Database.Database) => {
    db.exec(`
      CREATE TABLE IF NOT EXISTS card_checks (
        id            INTEGER PRIMARY KEY,
        approval_id   INTEGER NOT NULL,
        question_key  TEXT NOT NULL,
        status        TEXT NOT NULL CHECK (status IN ('running', 'done', 'failed', 'stopped', 'lost', 'replaced')),
        outcome       TEXT,
        session_id    INTEGER,
        model         TEXT NOT NULL,
        heads_json    TEXT NOT NULL,
        result_json   TEXT,
        compare_json  TEXT,
        started_at    TEXT NOT NULL,
        deadline_at   TEXT NOT NULL,
        recorded_at   TEXT,
        ended_at      TEXT
      );
      CREATE UNIQUE INDEX IF NOT EXISTS card_checks_one_running ON card_checks (approval_id) WHERE status = 'running';
      CREATE UNIQUE INDEX IF NOT EXISTS card_checks_one_per_question ON card_checks (approval_id, question_key) WHERE status IN ('running', 'done');
      CREATE INDEX IF NOT EXISTS card_checks_session ON card_checks (session_id);
    `);
  },
};
