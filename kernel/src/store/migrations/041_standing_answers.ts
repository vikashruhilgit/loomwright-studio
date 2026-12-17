import type Database from "better-sqlite3";
import type { Migration } from "./types.js";

/**
 * D120: the owner's standing answers. One row per answer the owner made standing from a question card: "always answer
 * <kind> in this project (or only in this playbook's runs) with <answer>". `workspace_id` is the saved project;
 * `playbook` narrows it to one playbook's runs, or is null for the whole project; `kind` is the card question's header
 * (a Loomwright gate code such as LP-SAVE-NOTE); `answer` is the option label as the card offered it; `from_approval` is
 * the card it was made from. A standing answer is never deleted: the owner's undo sets `revoked_at` (and `revoked_by`:
 * `owner`, or `replaced` when the owner set a new answer for the same kind and scope), so the audit stays readable.
 * At most one row per project, playbook and kind is live (the partial unique index). Only the owner's routes write it
 * (`../../approvals/standing-answers.ts`, refused to a kernel-started session). Nothing ships in it (invariant 1).
 * Creates no SQL trigger. Safe to re-run: `IF NOT EXISTS` throughout.
 */
export const standingAnswers: Migration = {
  version: 41,
  name: "standing_answers",
  up: (db: Database.Database) => {
    db.exec(`
CREATE TABLE IF NOT EXISTS standing_answers (
  id            INTEGER PRIMARY KEY,
  workspace_id  INTEGER NOT NULL,
  playbook      INTEGER,
  kind          TEXT NOT NULL,
  answer        TEXT NOT NULL,
  from_approval INTEGER,
  set_at        TEXT NOT NULL,
  set_by        TEXT NOT NULL CHECK (set_by = 'owner'),
  revoked_at    TEXT,
  revoked_by    TEXT CHECK (revoked_by IS NULL OR revoked_by IN ('owner', 'replaced'))
);
CREATE UNIQUE INDEX IF NOT EXISTS standing_answers_live ON standing_answers (workspace_id, COALESCE(playbook, 0), kind) WHERE revoked_at IS NULL;
`);
  },
};
