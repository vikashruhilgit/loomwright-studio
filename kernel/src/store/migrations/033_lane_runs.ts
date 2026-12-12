import type Database from "better-sqlite3";
import type { Migration } from "./types.js";

const TABLES = `
CREATE TABLE IF NOT EXISTS lane_runs (
  id                  INTEGER PRIMARY KEY,
  checkout            TEXT NOT NULL,
  parent_run_id       TEXT NOT NULL,
  coordinator_session INTEGER NOT NULL,
  agent               TEXT NOT NULL,
  owner_command       TEXT NOT NULL,
  linked_at           TEXT NOT NULL,
  settled_at          TEXT,
  UNIQUE (checkout, parent_run_id)
);
CREATE TABLE IF NOT EXISTS lane_usage (
  key            TEXT PRIMARY KEY,
  lane_run       INTEGER NOT NULL,
  lane           TEXT NOT NULL,
  source         TEXT NOT NULL,
  claude_session TEXT,
  model          TEXT NOT NULL,
  counted_tokens INTEGER NOT NULL,
  partial        INTEGER NOT NULL DEFAULT 0,
  budget_id      INTEGER,
  recorded_at    TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS lane_usage_by_run ON lane_usage (lane_run, lane);
CREATE TABLE IF NOT EXISTS lane_log_reads (
  path         TEXT PRIMARY KEY,
  lane_run     INTEGER NOT NULL,
  read_bytes   INTEGER NOT NULL,
  pending_json TEXT
);
CREATE TABLE IF NOT EXISTS lane_sessions (
  claude_session TEXT PRIMARY KEY,
  lane_run       INTEGER NOT NULL,
  lane           TEXT NOT NULL,
  source         TEXT NOT NULL,
  api_key_source TEXT,
  seen_at        TEXT NOT NULL
);
`;

/**
 * A kernel-started parallel `/automate` run's lanes (lq8, D60). Loomwright's lanes are `claude -p` sessions the kernel
 * does not start, so the kernel links each parallel parent run to the kernel session that coordinates it and reads the
 * lanes' own stream logs.
 *
 * - `lane_runs`: one row per parent run (`parent_run_id`, the run file's id, in `checkout`), linked to the kernel
 *   session that coordinated it first (`coordinator_session`) and the crew member its usage counts against (`agent`,
 *   the project's Manager for a page run), with the command the owner started it with (`owner_command`, the kernel-built
 *   prompt, which Loomwright's `lane-answer --owner-command` takes). `settled_at`: set once the run reads done and a later read found nothing new;
 * - `lane_usage`: each counted usage once per model, keyed by the stream's `result` uuid (or
 *   `partial:<session>:<message>` for a session that ended with no result); `budget_id` is the `budget` row it wrote (D24);
 * - `lane_log_reads`: how far each stream log was read (the logs only append), and the assistant usage seen since its
 *   last `result` (the partial candidate);
 * - `lane_sessions`: each lane or lane-phase session's `system/init` `apiKeySource` (D60's billing check).
 *
 * Also `sessions.auth_provider` (D60): the auth provider id a session ran on, written by the session manager at insert,
 * read by admission, the cap tracker and a resume; NULL on every earlier row (the session provider).
 *
 * Only the kernel writes the four lane tables: the lane watcher, and (for `lane_runs`, D82) a coordinator's start through `loomwright/coordinator-link.ts`. Creates no SQL trigger. Safe to re-run: `CREATE TABLE IF NOT EXISTS`.
 */
export const laneRuns: Migration = {
  version: 33,
  name: "lane_runs",
  up: (db: Database.Database) => {
    db.exec(TABLES);
    // D60: the auth provider each session runs on (Studio's sessions on the session provider, Loomwright's runs on the
    // run provider). NULL for every earlier row, which ran on the session provider. Guarded so a re-run is a no-op.
    const columns = db.prepare<[], { name: string }>("SELECT name FROM pragma_table_info('sessions')").all().map((c) => c.name);
    if (!columns.includes("auth_provider")) db.exec("ALTER TABLE sessions ADD COLUMN auth_provider TEXT");
  },
};
