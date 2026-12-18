import type Database from "better-sqlite3";
import type { Migration } from "./types.js";

/**
 * D135: the Requirements tab's conversations with Loomwright's `/product-owner`. One `requirement_threads` row per
 * conversation the owner starts in a saved project: `title` is the owner's first words (clipped), `refines` the
 * requirement file a Discuss names (null for a new one), `snapshot_json` each checkout requirement file's git blob id
 * when it started (`{path: id}`, so the thread can list the files it created or changed), and `status` `open` until the
 * owner closes it. One `requirement_turns` row per turn: the owner's words, the kernel session that answered them, and
 * once that session ends its status and its final message (`reply`). One `requirement_relays` row per owner decision on
 * a card one of a conversation's sessions raised (`approval_id`): an approval is relayed to the conversation as the
 * next turn (`turn_id` once it is), a denial is told in the owner's next message. The kernel writes every row
 * (`../../loomwright/requirement-threads.ts`): the session never writes either table. Nothing ships in them
 * (invariant 1). Creates no SQL trigger. Safe to re-run: `IF NOT EXISTS` throughout.
 */
export const requirementThreads: Migration = {
  version: 44,
  name: "requirement_threads",
  up: (db: Database.Database) => {
    db.exec(`
CREATE TABLE IF NOT EXISTS requirement_threads (
  id            INTEGER PRIMARY KEY,
  workspace_id  INTEGER NOT NULL,
  title         TEXT NOT NULL,
  refines       TEXT,
  brainstorm    INTEGER NOT NULL CHECK (brainstorm IN (0, 1)),
  snapshot_json TEXT NOT NULL,
  status        TEXT NOT NULL CHECK (status IN ('open', 'closed')),
  created_at    TEXT NOT NULL,
  updated_at    TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS requirement_threads_workspace ON requirement_threads (workspace_id, id);
CREATE TABLE IF NOT EXISTS requirement_turns (
  id          INTEGER PRIMARY KEY,
  thread_id   INTEGER NOT NULL REFERENCES requirement_threads (id),
  text        TEXT NOT NULL,
  session_id  INTEGER,
  status      TEXT NOT NULL CHECK (status IN ('running', 'done', 'failed', 'stopped', 'lost')),
  outcome     TEXT,
  reply       TEXT,
  started_at  TEXT NOT NULL,
  ended_at    TEXT
);
CREATE INDEX IF NOT EXISTS requirement_turns_thread ON requirement_turns (thread_id, id);
CREATE TABLE IF NOT EXISTS requirement_relays (
  approval_id INTEGER PRIMARY KEY,
  thread_id   INTEGER NOT NULL REFERENCES requirement_threads (id),
  decision    TEXT NOT NULL CHECK (decision IN ('approved', 'denied')),
  action      TEXT NOT NULL,
  command     TEXT,
  decided_at  TEXT NOT NULL,
  turn_id     INTEGER REFERENCES requirement_turns (id)
);
CREATE INDEX IF NOT EXISTS requirement_relays_thread ON requirement_relays (thread_id, turn_id);
`);
  },
};
