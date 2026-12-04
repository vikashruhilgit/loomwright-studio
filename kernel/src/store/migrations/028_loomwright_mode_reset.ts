import type Database from "better-sqlite3";
import type { Migration } from "./types.js";

/** Who may have set a cockpit action's mode (`loomwright_action_modes.set_by`, closed in SQL from migration 28). */
export const LOOMWRIGHT_MODE_SETTERS = Object.freeze(["owner", "kernel"] as const);
export type LoomwrightModeSetter = (typeof LOOMWRIGHT_MODE_SETTERS)[number];

/** The table as migration 28 leaves it: migration 27's, with `set_by` admitting `kernel` too. */
const REBUILT = `
CREATE TABLE loomwright_action_modes_new (
  workspace_id INTEGER NOT NULL,
  action       TEXT NOT NULL,
  mode         TEXT NOT NULL CHECK (mode IN ('manual', 'ask', 'auto')),
  set_at       TEXT NOT NULL,
  set_by       TEXT NOT NULL CHECK (set_by IN ('owner', 'kernel')),
  PRIMARY KEY (workspace_id, action)
);
`;

/**
 * The kernel may narrow an owner's mode (lc-4, AC9): when a Loomwright update
 * makes an action's effect broader (`read` < `local-write` < `outward`, an
 * unknown effect the strongest), or changes it so the owner's Auto no longer
 * covers it (`reconsent`, `loomwright/cockpit-updates.ts`), an `auto` mode for
 * it goes back to `ask` with `set_by = 'kernel'`, so the row never claims the owner chose it
 * (invariant 3: the safety kernel acts, it never impersonates the owner).
 * Migration 27 closed `set_by` to `owner` only, and SQLite cannot alter a
 * CHECK, so this rebuilds `loomwright_action_modes` with
 * `CHECK (set_by IN ('owner', 'kernel'))`: create the new table under a
 * temporary name, copy every row, drop the old table, rename the new one.
 * Same columns, order, types, NOT NULLs, the same `mode` CHECK and the same
 * primary key; migration 27 gave the table no other index, no foreign key and
 * no trigger, and none is added. `wright`, a session or a charter still can
 * not set a mode: only `owner` and `kernel` are admitted.
 *
 * The only kernel write of `kernel` is `resetBroadenedAutoModes`
 * (`loomwright/actions.ts`, the one module that writes the table); the copy
 * here goes into the temporary table by name, never the live one.
 *
 * Runs inside the migration's transaction, so a failure leaves migration 27's
 * table and rows as they were. Does not touch `events` or its triggers.
 * Creates no SQL trigger. Safe to re-run: when the live table's CHECK already
 * admits `kernel`, nothing is rebuilt.
 */
export const loomwrightModeReset: Migration = {
  version: 28,
  name: "loomwright_mode_reset",
  up: (db: Database.Database) => {
    const sql = db.prepare<[string], string>("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = ?").pluck().get("loomwright_action_modes");
    if (sql === undefined) throw new Error("migration 28 needs loomwright_action_modes (migration 27)");
    if (/CHECK\s*\(\s*set_by\s+IN\s*\(\s*'owner'\s*,\s*'kernel'\s*\)\s*\)/i.test(sql)) return;
    db.exec(REBUILT);
    db.exec(
      "INSERT INTO loomwright_action_modes_new (workspace_id, action, mode, set_at, set_by) SELECT workspace_id, action, mode, set_at, set_by FROM loomwright_action_modes ORDER BY workspace_id, action",
    );
    db.exec("DROP TABLE loomwright_action_modes");
    db.exec("ALTER TABLE loomwright_action_modes_new RENAME TO loomwright_action_modes");
  },
};
