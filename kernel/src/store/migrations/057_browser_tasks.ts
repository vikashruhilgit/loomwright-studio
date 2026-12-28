import type Database from "better-sqlite3";
import type { Migration } from "./types.js";

/**
 * D230: the tasks done in Studio's browser (`../../browser/looking.ts`) and what each one did, step by step. The record
 * never holds page text, typed words, screenshots or passwords: a step is a time, what was done, the site and the page's
 * address without its query. `report` is the session's own answer, untrusted like all it read.
 *
 * The unique index is the "one browser task at a time" rule. Creates no SQL trigger. Safe to re-run.
 */
export const browserTasks: Migration = {
  version: 57,
  name: "browser_tasks",
  up: (db: Database.Database) => {
    db.exec(`
      CREATE TABLE IF NOT EXISTS browser_tasks (
        id           INTEGER PRIMARY KEY,
        agent        TEXT NOT NULL,
        task         TEXT NOT NULL,
        model        TEXT NOT NULL,
        page_limit   INTEGER NOT NULL,
        token_limit  INTEGER NOT NULL,
        pause_ms     INTEGER NOT NULL,
        status       TEXT NOT NULL CHECK (status IN ('running', 'done', 'failed', 'stopped', 'lost')),
        outcome      TEXT,
        session_id   INTEGER,
        report       TEXT,
        pages        INTEGER NOT NULL DEFAULT 0,
        tokens       INTEGER NOT NULL DEFAULT 0,
        started_at   TEXT NOT NULL,
        ended_at     TEXT
      );
      CREATE UNIQUE INDEX IF NOT EXISTS browser_tasks_one_running ON browser_tasks (status) WHERE status = 'running';
      CREATE TABLE IF NOT EXISTS browser_steps (
        id       INTEGER PRIMARY KEY,
        task_id  INTEGER NOT NULL,
        at       TEXT NOT NULL,
        did      TEXT NOT NULL,
        site     TEXT,
        address  TEXT,
        refused  TEXT
      );
      CREATE INDEX IF NOT EXISTS browser_steps_task ON browser_steps (task_id);
    `);
  },
};
