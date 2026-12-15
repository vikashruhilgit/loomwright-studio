import type Database from "better-sqlite3";
import type { Migration } from "./types.js";

/**
 * D100: the per-run answer cap is gone. Drops `project_question_settings.answer_cap` (migration 32). Every row that held
 * a cap first gets one `question_settings_cap_removed` event (`{workspace_id, answer_cap, decision: "D100"}`, actor
 * `kernel`), so the cap the project had stays readable in the event log. Nothing else changes: the allowed kinds,
 * auto mode and `set_at` stay as the owner saved them, so no run event before the save starts waking anyone. Live,
 * workspace 3 held a cap of 50 from 2026-12-09 01:43Z until the owner cleared it on 2026-12-15 16:48:33Z (event 125843).
 * Creates no SQL trigger. Safe to re-run: the events and the drop happen only while the column exists.
 */
/** The one kind this migration writes, in the form the app's audit-sentence scan reads (`audit-sentences.test.ts`). */
export const QUESTION_CAP_AUDIT_KINDS = ["question_settings_cap_removed"] as const;

export const questionCapRemoved: Migration = {
  version: 40,
  name: "question_cap_removed",
  up: (db: Database.Database) => {
    const cols = db.prepare("PRAGMA table_info(project_question_settings)").all() as { name: string }[];
    if (!cols.some((c) => c.name === "answer_cap")) return;
    db.prepare(
      `INSERT INTO events (kind, actor, task_id, session_id, payload_json)
       SELECT ?, 'kernel', NULL, NULL, json_object('workspace_id', workspace_id, 'answer_cap', answer_cap, 'decision', 'D100')
         FROM project_question_settings WHERE answer_cap IS NOT NULL ORDER BY workspace_id`,
    ).run(QUESTION_CAP_AUDIT_KINDS[0]);
    db.exec("ALTER TABLE project_question_settings DROP COLUMN answer_cap");
  },
};
