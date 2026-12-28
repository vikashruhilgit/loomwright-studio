import type Database from "better-sqlite3";
import type { Migration } from "./types.js";

/**
 * D226: room for several accounts of one service. `slot` tells a service's connections apart: empty for the first one,
 * which every earlier row is, and random hex for a later one. It is also the end of that connection's Keychain names
 * (`integrations/mcp/credential.ts`), so an address is never in one.
 *
 * Migration 20 made `kind` unique in the column itself, which SQLite can't drop, so the table is rebuilt: every row
 * keeps its id and values. `(kind, slot)` is unique instead, and an address is connected at most once per service.
 *
 * Runs in the migration's transaction. No foreign key, index or trigger named the old table, and no trigger is
 * created. Safe to re-run: nothing is rebuilt once `slot` is there.
 */
export const mcpConnectionSlot: Migration = {
  version: 56,
  name: "mcp_connection_slot",
  up: (db: Database.Database) => {
    const existing = db.prepare<[string], string>("SELECT name FROM pragma_table_info(?)").pluck().all("mcp_connections");
    if (!existing.includes("slot")) {
      db.exec(`CREATE TABLE mcp_connections_new (
        id              INTEGER PRIMARY KEY,
        kind            TEXT NOT NULL,
        slot            TEXT NOT NULL DEFAULT '',
        server_url      TEXT,
        status          TEXT NOT NULL,
        granted_tools   TEXT,
        token_expiry    TEXT,
        account_address TEXT,
        UNIQUE (kind, slot)
      )`);
      db.exec(`INSERT INTO mcp_connections_new (id, kind, server_url, status, granted_tools, token_expiry, account_address)
        SELECT id, kind, server_url, status, granted_tools, token_expiry, account_address FROM mcp_connections ORDER BY id`);
      db.exec("DROP TABLE mcp_connections");
      db.exec("ALTER TABLE mcp_connections_new RENAME TO mcp_connections");
    }
    db.exec("CREATE UNIQUE INDEX IF NOT EXISTS mcp_connections_account ON mcp_connections (kind, lower(account_address)) WHERE account_address IS NOT NULL");
  },
};
