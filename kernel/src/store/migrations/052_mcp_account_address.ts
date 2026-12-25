import type Database from "better-sqlite3";
import type { Migration } from "./types.js";

/**
 * D212: the address of the account an MCP connection is signed in to (a mailbox), so Integrations can name it and a
 * reconnect to another one is noticed. Nullable, no default: null is a connection whose service names no account, as
 * every earlier row is. Never a secret: the sign-in stays in the Keychain.
 *
 * Creates no SQL trigger. Safe to re-run: the column is added only when `PRAGMA table_info` does not already list it
 * (the pattern of migrations 19, 47, 48 and 51).
 */
export const mcpAccountAddress: Migration = {
  version: 52,
  name: "mcp_account_address",
  up: (db: Database.Database) => {
    const existing = db.prepare<[string], string>("SELECT name FROM pragma_table_info(?)").pluck().all("mcp_connections");
    if (!existing.includes("account_address")) db.exec("ALTER TABLE mcp_connections ADD COLUMN account_address TEXT");
  },
};
