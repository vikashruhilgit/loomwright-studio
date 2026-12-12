import type Database from "better-sqlite3";
import type { Migration } from "./types.js";

/** The columns migration 37 adds to existing tables, in the order it adds them. */
const COLUMNS: ReadonlyArray<{ readonly table: string; readonly column: string; readonly definition: string }> = [
  { table: "playbooks", column: "pr_claim", definition: "TEXT" },
  { table: "playbooks", column: "pr_claim_set_by", definition: "TEXT" },
];

/**
 * Whether a playbook's runs use Loomwright's PR claim (phase 8 item 28l): `playbooks.pr_claim` is `off` or `on`
 * (`PR_CLAIM_VALUES` and `checkPolicyValue`, `src/playbooks`), closed in code with no SQL CHECK.
 * `playbooks.pr_claim_set_by` is `wright` or `owner` like the other `*_set_by` columns. Nullable, no default: a row
 * from before this migration reads null for both, which reads `off` (`prClaimOf`), and the kernel never backfills it
 * (invariant 1). With `off` every kernel session of the playbook's runs carries `LOOMWRIGHT_CLAIM_OWNERS=studio.claim-off`.
 *
 * Does not touch `events` or its triggers. Creates no SQL trigger: the integrity check refuses any trigger the kernel
 * does not list. Safe to re-run: `up` adds each column only when `PRAGMA table_info` does not already list it (the
 * pattern of migrations 21 and 25).
 */
export const playbookPrClaim: Migration = {
  version: 37,
  name: "playbook_pr_claim",
  up: (db: Database.Database) => {
    const existing = db.prepare<[string], string>("SELECT name FROM pragma_table_info(?)").pluck();
    for (const { table, column, definition } of COLUMNS) {
      if (existing.all(table).includes(column)) continue;
      db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
    }
  },
};
