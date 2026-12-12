import type Database from "better-sqlite3";
import type { Migration } from "./types.js";

const TABLES = `
CREATE TABLE IF NOT EXISTS gateway_channels (
  channel     TEXT PRIMARY KEY,
  kind        TEXT NOT NULL,
  owner_user  TEXT,
  owner_chat  TEXT,
  text_mode   TEXT NOT NULL DEFAULT 'full',
  status      TEXT NOT NULL,
  paired_at   TEXT,
  updated_at  TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS gateway_messages (
  id            INTEGER PRIMARY KEY,
  decision_ref  TEXT NOT NULL,
  channel       TEXT NOT NULL,
  role          TEXT NOT NULL,
  nonce         TEXT NOT NULL UNIQUE,
  remote_ref    TEXT,
  state         TEXT NOT NULL,
  view          TEXT NOT NULL,
  actions_json  TEXT NOT NULL DEFAULT '[]',
  created_at    TEXT NOT NULL,
  updated_at    TEXT NOT NULL,
  UNIQUE (decision_ref, channel, role)
);
CREATE INDEX IF NOT EXISTS gateway_messages_by_state ON gateway_messages (state, channel);
CREATE TABLE IF NOT EXISTS gateway_nonces (
  nonce      TEXT PRIMARY KEY,
  message_id INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS gateway_drafts (
  decision_ref TEXT NOT NULL,
  channel      TEXT NOT NULL,
  draft_json   TEXT NOT NULL,
  updated_at   TEXT NOT NULL,
  PRIMARY KEY (decision_ref, channel)
);
CREATE TABLE IF NOT EXISTS gateway_inbound (
  channel    TEXT NOT NULL,
  update_id  TEXT NOT NULL,
  outcome    TEXT NOT NULL,
  at         TEXT NOT NULL,
  PRIMARY KEY (channel, update_id)
);
`;

/**
 * D77 build 2, the messaging gateway's core (`src/gateway/`):
 *
 * - `gateway_channels`: one row per connected chat channel (`channel` is the adapter's name, `kind` its type), with
 *   only non-secret metadata: the pinned owner account and private chat (null until paired), `text_mode` (`full` or
 *   `brief`, C8), and `status` (`connected`, `unreachable`, `disconnected`). Tokens never live here (Keychain, §8).
 * - `gateway_messages`: the delivery ledger, one row per (decision, channel, message role), each with its own random
 *   `nonce` (the only thing a button carries; the decision id never leaves the Mac in a button). `state` is `queued`,
 *   `sent`, `answered_here`, `answered_elsewhere`, `withdrawn` or `failed`; `view` and `actions_json` are what the
 *   message shows now, so a press resolves to exactly the action that was on screen.
 * - `gateway_nonces`: every nonce a message has carried. A message gets a fresh nonce each time it is re-rendered with
 *   buttons, so an older button can never resolve to a newer action; its old nonce still names the message, so a
 *   press on it is answered ("already answered", or "use the newer buttons") rather than ignored.
 * - `gateway_drafts`: the owner's picks on a card per channel before Send (C3: two taps), as JSON.
 * - `gateway_inbound`: one row per inbound update id per channel, so a redelivered update does nothing twice.
 *
 * Closed vocabularies in code (no SQL CHECK). Creates no SQL trigger. Safe to re-run: `CREATE … IF NOT EXISTS`.
 */
export const messagingGateway: Migration = {
  version: 38,
  name: "messaging_gateway",
  up: (db: Database.Database) => {
    db.exec(TABLES);
  },
};
