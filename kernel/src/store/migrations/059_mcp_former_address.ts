import type Database from "better-sqlite3";
import type { Migration } from "./types.js";

/**
 * D226, part 5: `former_address` is the account a connection was for before the owner disconnected it, so an old link to
 * it can say which one is gone. Null while it is connected, and for a service that names no account.
 *
 * Creates no SQL trigger. Safe to re-run: the column is added only when it is not there.
 */
export const mcpFormerAddress: Migration = {
  version: 59,
  name: "mcp_former_address",
  up: (db: Database.Database) => {
    const existing = db.prepare<[string], string>("SELECT name FROM pragma_table_info(?)").pluck().all("mcp_connections");
    if (!existing.includes("former_address")) db.exec("ALTER TABLE mcp_connections ADD COLUMN former_address TEXT");
  },
};
