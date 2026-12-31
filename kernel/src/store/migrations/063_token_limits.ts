import type Database from "better-sqlite3";
import type { Migration } from "./types.js";

/**
 * D327: what happens when a token limit is reached (`../../budget/token-limits.ts`).
 *
 * - `token_limit_choices`: the owner's choice for one limit. No row is "finish this one, then wait", what every limit did
 *   before, so no saved limit changes by this migration.
 * - `token_limit_notices`: the quiet message that a number was reached, once per limit, day, number and allowance.
 * - `token_limit_allowances`: from how much use on a day (or in a browser task) the owner let the work go on.
 * - `token_limit_stops`: a stop at five times the number, one open per limit, and `token_limit_stop_sessions` whose work it holds.
 * - `session_live_usage`: what a session used since its last metered result, so a crash loses no count.
 * - `token_limit_answers`: the owner's answers to a suggested number.
 *
 * `scope` is `agent`, `playbook` or `browser` (one member's browser tasks); `key` is the agent's id or the playbook's.
 * Creates no SQL trigger. Safe to re-run.
 */
export const tokenLimits: Migration = {
  version: 63,
  name: "token_limits",
  up: (db: Database.Database) => {
    db.exec(`
      CREATE TABLE IF NOT EXISTS token_limit_choices (
        scope   TEXT NOT NULL,
        key     TEXT NOT NULL,
        choice  TEXT NOT NULL CHECK (choice IN ('tell', 'wait')),
        set_at  TEXT NOT NULL,
        PRIMARY KEY (scope, key)
      );
      CREATE TABLE IF NOT EXISTS token_limit_notices (
        id           INTEGER PRIMARY KEY,
        scope        TEXT NOT NULL,
        key          TEXT NOT NULL,
        day          TEXT NOT NULL,
        base         INTEGER NOT NULL,
        limit_tokens INTEGER NOT NULL,
        used         INTEGER NOT NULL,
        choice       TEXT NOT NULL,
        session_id   INTEGER,
        at           TEXT NOT NULL,
        closed_at    TEXT,
        UNIQUE (scope, key, day, base, limit_tokens)
      );
      CREATE TABLE IF NOT EXISTS token_limit_allowances (
        scope TEXT NOT NULL,
        key   TEXT NOT NULL,
        day   TEXT NOT NULL,
        base  INTEGER NOT NULL,
        at    TEXT NOT NULL,
        PRIMARY KEY (scope, key, day)
      );
      CREATE TABLE IF NOT EXISTS token_limit_stops (
        id           INTEGER PRIMARY KEY,
        scope        TEXT NOT NULL,
        key          TEXT NOT NULL,
        day          TEXT NOT NULL,
        limit_tokens INTEGER NOT NULL,
        used         INTEGER NOT NULL,
        approval_id  INTEGER NOT NULL,
        status       TEXT NOT NULL CHECK (status IN ('open', 'went_on', 'ended', 'changed', 'over')),
        opened_at    TEXT NOT NULL,
        closed_at    TEXT,
        closed_day   TEXT
      );
      CREATE UNIQUE INDEX IF NOT EXISTS token_limit_stops_one_open ON token_limit_stops (scope, key) WHERE status = 'open';
      CREATE TABLE IF NOT EXISTS token_limit_stop_sessions (
        stop_id    INTEGER NOT NULL,
        session_id INTEGER NOT NULL,
        PRIMARY KEY (stop_id, session_id)
      );
      CREATE TABLE IF NOT EXISTS session_live_usage (
        session_id INTEGER PRIMARY KEY,
        day        TEXT NOT NULL,
        tokens     INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS token_limit_answers (
        id        INTEGER PRIMARY KEY,
        scope     TEXT NOT NULL,
        key       TEXT NOT NULL,
        kind      TEXT NOT NULL,
        number    INTEGER,
        suggested INTEGER NOT NULL,
        answer    TEXT NOT NULL CHECK (answer IN ('set', 'keep')),
        at        TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS token_limit_answers_of ON token_limit_answers (scope, key);
    `);
  },
};
