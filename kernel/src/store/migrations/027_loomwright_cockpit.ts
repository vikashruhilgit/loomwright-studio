import type Database from "better-sqlite3";
import type { Store } from "../store.js";
import type { Migration } from "./types.js";

/** The longest `loomwright_report_results.reason` the table takes: the writer clips a reason to it, and a longer one is refused. */
export const LOOMWRIGHT_REPORT_REASON_MAX = 300;

/** A cockpit action's mode, closed in SQL (`loomwright_action_modes.mode`, `loomwright_action_runs.mode_at_start`). */
export type LoomwrightActionMode = "manual" | "ask" | "auto";

/** What an action with no `loomwright_action_modes` row runs as: nothing runs until the owner chooses otherwise. */
export const ABSENT_LOOMWRIGHT_ACTION_MODE: LoomwrightActionMode = "manual";

const TABLES = `
CREATE TABLE IF NOT EXISTS loomwright_report_results (
  workspace_id   INTEGER NOT NULL,
  report         TEXT NOT NULL,
  source         TEXT NOT NULL CHECK (source IN ('contract', 'pinned')),
  plugin_version TEXT NOT NULL,
  started_at     TEXT NOT NULL,
  finished_at    TEXT,
  status         TEXT NOT NULL CHECK (status IN ('ok', 'failed', 'timeout', 'unreadable')),
  reason         TEXT CHECK (reason IS NULL OR length(reason) <= ${LOOMWRIGHT_REPORT_REASON_MAX}),
  result_path    TEXT,
  PRIMARY KEY (workspace_id, report)
);

CREATE TABLE IF NOT EXISTS loomwright_action_modes (
  workspace_id INTEGER NOT NULL,
  action       TEXT NOT NULL,
  mode         TEXT NOT NULL CHECK (mode IN ('manual', 'ask', 'auto')),
  set_at       TEXT NOT NULL,
  set_by       TEXT NOT NULL CHECK (set_by = 'owner'),
  PRIMARY KEY (workspace_id, action)
);

CREATE TABLE IF NOT EXISTS loomwright_action_runs (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  workspace_id  INTEGER NOT NULL,
  action        TEXT NOT NULL,
  args          TEXT,
  started_by    TEXT NOT NULL CHECK (started_by IN ('owner', 'wright', 'signal')),
  mode_at_start TEXT NOT NULL CHECK (mode_at_start IN ('manual', 'ask', 'auto')),
  approval_id   INTEGER,
  session_id    INTEGER,
  status        TEXT NOT NULL,
  outcome       TEXT,
  started_at    TEXT NOT NULL,
  finished_at   TEXT
);
`;

/**
 * The Loomwright cockpit's store (lc-1): the tables the cockpit engine (lc-2)
 * fills and the cockpit screen (lc-3) reads. `workspace_id` is a saved
 * workspace's id (`saved_workspaces.id`, migration 24), kept without a
 * foreign key so removing a workspace never fails on its cockpit rows. That
 * id is a plain `INTEGER PRIMARY KEY`, which SQLite reuses after a delete, so
 * `removeSavedWorkspace` deletes the workspace's rows from all three tables
 * (`deleteLoomwrightCockpitRows`) in the same transaction as the workspace:
 * a later, different folder that gets the same id never inherits a removed
 * workspace's modes (an `auto` mode would skip the approval path), cached
 * reports or action runs.
 *
 * - `loomwright_report_results`: one row per workspace and report (the
 *   primary key), the latest run of that read-only report: its `source`
 *   (`contract` or `pinned`, where the report's declaration came from), the
 *   `plugin_version` it ran under, `started_at` / `finished_at` (ISO-8601
 *   from the kernel clock; `finished_at` null while it runs), `status` (`ok`,
 *   `failed`, `timeout` or `unreadable`), `reason` (one line, clipped to
 *   `LOOMWRIGHT_REPORT_REASON_MAX` characters; null when `ok`) and
 *   `result_path`, the last good result file (kept, not cleared, when a later
 *   run fails, so the last good result is shown as stale, never as nothing).
 * - `loomwright_action_modes`: the owner's mode per workspace and action
 *   (`manual`, `ask` or `auto`), `set_at` and `set_by` (only `owner`: no
 *   session, charter or Wright draft sets a mode). An action with no row
 *   reads as `manual` (`ABSENT_LOOMWRIGHT_ACTION_MODE`,
 *   `readLoomwrightActionMode`).
 * - `loomwright_action_runs`: one row per started action: its `args` (JSON
 *   text), who started it (`owner`, `wright` or `signal`), the mode it started
 *   in, the `approval_id` of an Ask card and the `session_id` of a command run
 *   (each null when none), `status` and the one-line `outcome` (closed in
 *   code by lc-2, not in SQL), and its times. Its `id` is `INTEGER PRIMARY
 *   KEY AUTOINCREMENT`, the only cockpit key a caller holds (a start
 *   response, the `GET /loomwright/action-runs/:id` poll, a thread message,
 *   an outward-action record): removing a workspace deletes its runs, and a
 *   plain `INTEGER PRIMARY KEY` would then hand a deleted top id to another
 *   workspace's next run, so a stale run id would resolve to someone else's
 *   run. AUTOINCREMENT never re-issues an id (SQLite keeps the high-water
 *   mark in its internal `sqlite_sequence` table, which the integrity check
 *   and the table listings skip as a `sqlite_` object). The other two tables
 *   are keyed on `(workspace_id, …)` and carry no id of their own.
 *
 * Mechanism only (invariant 1): every mode is the owner's; the kernel ships
 * none. Does not touch `events` or its triggers. Creates no SQL trigger: the
 * integrity check refuses any trigger the kernel does not list. Safe to
 * re-run: `CREATE TABLE IF NOT EXISTS`.
 */
export const loomwrightCockpit: Migration = {
  version: 27,
  name: "loomwright_cockpit",
  up: (db: Database.Database) => {
    db.exec(TABLES);
  },
};

/** The mode `action` runs in for `workspaceId`: the owner's stored mode, or `manual` when there is no row. */
export function readLoomwrightActionMode(store: Pick<Store, "prepare">, workspaceId: number, action: string): LoomwrightActionMode {
  const mode = store
    .prepare<[number, string], LoomwrightActionMode>("SELECT mode FROM loomwright_action_modes WHERE workspace_id = ? AND action = ?")
    .pluck()
    .get(workspaceId, action);
  return mode ?? ABSENT_LOOMWRIGHT_ACTION_MODE;
}

/** The cockpit tables keyed on `workspace_id`, each cleared for a workspace when it is removed. */
export const LOOMWRIGHT_COCKPIT_TABLES = Object.freeze(["loomwright_report_results", "loomwright_action_modes", "loomwright_action_runs"] as const);

/**
 * Delete every cockpit row of `workspaceId` (all of `LOOMWRIGHT_COCKPIT_TABLES`). Called by `removeSavedWorkspace`
 * inside the transaction that deletes the workspace; a workspace with no cockpit rows deletes nothing.
 */
export function deleteLoomwrightCockpitRows(store: Pick<Store, "prepare">, workspaceId: number): void {
  for (const table of LOOMWRIGHT_COCKPIT_TABLES) store.prepare<[number]>(`DELETE FROM ${table} WHERE workspace_id = ?`).run(workspaceId);
}
