import type Database from "better-sqlite3";
import type { Migration } from "./types.js";

/**
 * D230, step 5: what the owner's Edit form decided for a browser task. `model_by` is who chose its model (`owner`,
 * `session`, `setting` or `member`, closed in `../../browser/model-choice.ts`), `minute_limit` its time limit, and
 * `sites_json` the only sites it could open (null: any public page). Null on tasks from before.
 *
 * Creates no SQL trigger. Safe to re-run: a column is added only when it is not there.
 */
export const browserTaskChoices: Migration = {
  version: 58,
  name: "browser_task_choices",
  up: (db: Database.Database) => {
    const existing = db.prepare<[string], string>("SELECT name FROM pragma_table_info(?)").pluck().all("browser_tasks");
    for (const [name, type] of [["model_by", "TEXT"], ["minute_limit", "INTEGER"], ["sites_json", "TEXT"]] as const) {
      if (!existing.includes(name)) db.exec(`ALTER TABLE browser_tasks ADD COLUMN ${name} ${type}`);
    }
  },
};
