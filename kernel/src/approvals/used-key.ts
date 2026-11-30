// The idempotency-key rule shared by the always-held, kernel-applied tools
// (`kernel_agent_create`, `kernel_agent_update`, `kernel_memory_propose`,
// `kernel_skill_propose`): a key already used for the same tool is refused
// before the hold (`idempotency_key_used`), so a retried call never files a
// second approval of one request, and so is never applied twice. A new key
// asks the owner again. Two scopes:
//
// - `idempotencyKeyUsed`, per session (`requesting_session`): the charter tools'
//   rule, and the first check of `kernel_memory_propose` and
//   `kernel_skill_propose`. The same key from another session is not caught by it.
// - `idempotencyKeyUsedByAgent`, per agent (`requesting_agent`): the second
//   check of `kernel_memory_propose` and `kernel_skill_propose`, so a repeat
//   from another session of the same agent (such as the continued session an
//   approval's decision starts) is refused too, never held or applied again.
//   Another agent's same key is not affected.
//
// This module imports only a type, so the `studio` CLI can load every feature
// that uses it without the Agent SDK (`kernel/test/feature-seams.test.ts`).
import type { Store } from "../store/store.js";

/** The refusal token for a reused key. */
export const IDEMPOTENCY_KEY_USED = "idempotency_key_used";

/** The refusal's one-line detail. */
export const IDEMPOTENCY_KEY_USED_MESSAGE = "this idempotency_key was already used for a request in this session; use a new key to ask the owner again";

/** The per-agent refusal's one-line detail: true whichever of the agent's sessions used the key. */
export const IDEMPOTENCY_KEY_USED_BY_AGENT_MESSAGE = "this idempotency_key was already used for a request by this agent; use a new key to ask the owner again";

/**
 * Whether session `sessionId` already has an approval (any status) whose rail
 * payload is for `fullName` (the tool's full SDK name) with this
 * `idempotency_key`.
 */
export function idempotencyKeyUsed(store: Store, sessionId: number, fullName: string, key: string): boolean {
  const used = store
    .prepare<[number, string, string], number>(
      "SELECT 1 FROM approvals WHERE requesting_session = ? AND json_extract(payload_json, '$.tool') = ? AND json_extract(payload_json, '$.input.idempotency_key') = ? LIMIT 1",
    )
    .pluck()
    .get(sessionId, fullName, key);
  return used !== undefined;
}

/**
 * Whether agent `agent` (the approval's recorded `requesting_agent`), in any
 * of its sessions, already has an approval (any status) whose rail payload is
 * for `fullName` with this `idempotency_key`.
 */
export function idempotencyKeyUsedByAgent(store: Store, agent: string, fullName: string, key: string): boolean {
  const used = store
    .prepare<[string, string, string], number>(
      "SELECT 1 FROM approvals WHERE requesting_agent = ? AND json_extract(payload_json, '$.tool') = ? AND json_extract(payload_json, '$.input.idempotency_key') = ? LIMIT 1",
    )
    .pluck()
    .get(agent, fullName, key);
  return used !== undefined;
}
