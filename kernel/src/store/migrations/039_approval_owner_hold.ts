import type Database from "better-sqlite3";
import type { Migration } from "./types.js";

/**
 * D90: the owner's per-card hold. Adds `approvals.owner_hold_at` (an ISO time, or null): set, the owner keeps a pending
 * question card for themselves, and no automatic answer path (the project Manager in auto mode or allowed-kinds mode,
 * or a kernel session relaying a lane answer) may answer it. Null by default: every existing row reads not held, and
 * the kernel never sets one itself (invariant 1). Every set and lift is also an event (`approval_held`,
 * `approval_hold_lifted`). Creates no SQL trigger. Safe to re-run: the column is added only when it is missing.
 */
export const approvalOwnerHold: Migration = {
  version: 39,
  name: "approval_owner_hold",
  up: (db: Database.Database) => {
    const cols = db.prepare("PRAGMA table_info(approvals)").all() as { name: string }[];
    if (!cols.some((c) => c.name === "owner_hold_at")) db.exec("ALTER TABLE approvals ADD COLUMN owner_hold_at TEXT");
  },
};
