// Read-only lookups on the `agents` table (migration 14). The writes (create,
// update, `off`) are the roster's and the charter tools' (phase 4 items 02 and
// 07), never here. The table's values are TEXT, closed in code
// (`./types.ts`): a row reads back as stored. The `studio` CLI loads this
// module, so it imports only types: never the Agent SDK, the session manager
// or `kernel.ts`.
import type { Store } from "../store/store.js";
import { isValidAgentId } from "./types.js";

/** One `agents` row, every column as stored. */
export interface AgentRow {
  readonly id: string;
  readonly display_name: string;
  /** One of `AVATAR_SHAPES`. */
  readonly avatar_shape: string;
  /** One of `AVATAR_HUES`. */
  readonly avatar_hue: string;
  /** One of `AGENT_STATUSES`. */
  readonly status: string;
  /** One of `AGENT_CREATED_BY`. */
  readonly created_by: string;
  /** The approval that created the row; null for an owner-made one. */
  readonly approval_id: number | null;
  /** The charter the owner saw, as JSON. */
  readonly charter_json: string;
  readonly created_at: string;
  readonly updated_at: string;
  /** When the owner archived it (migration 29, hk-1); null when it is not archived. */
  readonly archived_at: string | null;
}

/** The registered crew member `id`, or undefined (always for an invalid or reserved id: Wright has no row). */
export function getAgent(store: Store, id: string): AgentRow | undefined {
  if (!isValidAgentId(id)) return undefined;
  return store.prepare<[string], AgentRow>("SELECT * FROM agents WHERE id = ?").get(id);
}

/**
 * Every registered crew member, `active` and `off`, ordered by `created_at`,
 * then `id`. Archived ones (hk-1) are included unless `archived` is
 * `"exclude"`: every list the owner or Wright reads excludes them; a sweep
 * that must see every row (a tracker, parked runs) keeps the default.
 */
export function listAgents(store: Store, options: { readonly archived?: "include" | "exclude" } = {}): AgentRow[] {
  const where = options.archived === "exclude" ? "WHERE archived_at IS NULL " : "";
  return store.prepare<[], AgentRow>(`SELECT * FROM agents ${where}ORDER BY created_at, id`).all();
}

/**
 * Whether a message may be routed to `id`: true for `wright`, true for a
 * registered crew member whose `status` is `active` and that is not archived,
 * false otherwise (an `off` or archived member, an unknown id, an invalid or
 * reserved id). Archiving also turns a member off, so the second condition is
 * a defence for a row edited by hand.
 */
export function isRoutable(store: Store, id: string): boolean {
  if (id === "wright") return true;
  if (!isValidAgentId(id)) return false;
  return store.prepare<[string], 1>("SELECT 1 FROM agents WHERE id = ? AND status = 'active' AND archived_at IS NULL").pluck().get(id) !== undefined;
}
