import type { Migration } from "./types.js";

/**
 * D324: what a poll that waits for a change remembers between two looks (`../../triggers/watch.ts`): a web page's text, or
 * which runs of a project had ended. One row per trigger, gone with it. `identity` is the spec (and the last time the
 * trigger or its playbook was turned on) the memory belongs to: another one starts afresh. `found` is the last look in the kernel's words.
 *
 * Does not touch `events` or its triggers. Creates no SQL trigger. Safe to re-run.
 */
export const pollWatches: Migration = {
  version: 64,
  name: "poll_watches",
  up: `
CREATE TABLE IF NOT EXISTS poll_watches (
  trigger_id     INTEGER PRIMARY KEY REFERENCES triggers(id) ON DELETE CASCADE,
  identity       TEXT NOT NULL,
  state_json     TEXT,
  given_json     TEXT NOT NULL DEFAULT '[]',
  starts_json    TEXT NOT NULL DEFAULT '[]',
  looked_at      TEXT NOT NULL,
  found          TEXT NOT NULL,
  problem        TEXT,
  problem_looks  INTEGER NOT NULL DEFAULT 0,
  told           INTEGER NOT NULL DEFAULT 0,
  told_json      TEXT NOT NULL DEFAULT '{}',
  started_at     TEXT
);
`,
};
