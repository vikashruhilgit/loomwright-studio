import type Database from "better-sqlite3";
import type { Migration } from "./types.js";

/**
 * D177: whether the connected GitHub App is public, as GitHub last answered its
 * unauthenticated `GET /apps/{slug}` (1 public, 0 private). Read on Refresh and
 * Re-detect, so an owner who makes the App public on github.com sees Repo
 * policy's steps for another account drop "make it public". Nullable, no
 * default: null means "not known yet" (a row from before this migration, or
 * GitHub did not answer). Not a secret.
 *
 * Does not touch `events` or its triggers. Creates no SQL trigger. Safe to
 * re-run: the column is added only when `PRAGMA table_info` does not already
 * list it (the pattern of migrations 19 and 47).
 */
export const connectorAppPublic: Migration = {
  version: 48,
  name: "connector_app_public",
  up: (db: Database.Database) => {
    const existing = db.prepare<[string], string>("SELECT name FROM pragma_table_info(?)").pluck().all("connectors");
    if (!existing.includes("app_public")) db.exec("ALTER TABLE connectors ADD COLUMN app_public INTEGER");
  },
};
