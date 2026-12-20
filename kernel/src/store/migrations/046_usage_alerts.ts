import type Database from "better-sqlite3";
import type { Migration } from "./types.js";

/**
 * D161: the owner's usage alerts. One `usage_alerts` row per finding of a usage check (`../../budget/usage-checks.ts`):
 * `rule` the check, `key` what it found (`heavy_session:<session>`, `repeat_wake:<lane_run>:<wake key>`, …; at most one
 * open row per key), `title` one line, `evidence_json` what it rests on (sessions, wake key, tokens, ≈$), `status`
 * `open` until it is `cleared`, and `cleared_by` why: the owner dismissed it or muted its rule, or its cause stopped.
 * `released_at`: when a pass first found a live rule's owner-cleared key no longer holding, so the same key may open a
 * new alert when it holds again (a fact rule's owner-cleared key never reopens). The
 * kernel writes every row; nothing ships in it (invariant 1). Creates no SQL trigger. Safe to re-run.
 */
export const usageAlerts: Migration = {
  version: 46,
  name: "usage_alerts",
  up: (db: Database.Database) => {
    db.exec(`
CREATE TABLE IF NOT EXISTS usage_alerts (
  id            INTEGER PRIMARY KEY,
  rule          TEXT NOT NULL,
  key           TEXT NOT NULL,
  title         TEXT NOT NULL,
  evidence_json TEXT NOT NULL,
  status        TEXT NOT NULL CHECK (status IN ('open', 'cleared')),
  opened_at     TEXT NOT NULL,
  updated_at    TEXT NOT NULL,
  cleared_at    TEXT,
  cleared_by    TEXT CHECK (cleared_by IS NULL OR cleared_by IN ('owner_dismissed', 'owner_muted', 'cause_stopped')),
  released_at   TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS usage_alerts_open_key ON usage_alerts (key) WHERE status = 'open';
CREATE INDEX IF NOT EXISTS usage_alerts_by_status ON usage_alerts (status, id);
`);
  },
};
