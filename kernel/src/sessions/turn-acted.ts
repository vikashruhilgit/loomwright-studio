// Whether a session has done anything but look (D280), read from the gate's own record of its tool calls. A turn that has done
// nothing may be stopped and started again with more words; one that has done something must not be, or it would happen twice.
//
// It fails closed: only a call known to read, and only a refusal known to leave nothing behind, count as nothing. A refusal
// can leave something: a held call files a card, and a kernel step runs what it refused.
import type { Store } from "../store/store.js";
import { talkReads } from "./talk-hold.js";
import { TOOL_SEARCH } from "./tool-list.js";

/** The gate's refusals after which nothing ran and nothing was filed. */
const LEFT_NOTHING: ReadonlySet<unknown> = new Set(["talk_read_back", "talk_needs_typing", "tool_not_allowed", "held_refused", "agent_boundary"]);

export function turnActed(store: Store, sessionId: number): boolean {
  const calls = store.prepare<[number], string>("SELECT payload_json FROM events WHERE session_id = ? AND kind = 'tool_decision'").pluck().all(sessionId);
  return calls.some((json) => {
    try {
      const { tool, decision, reason } = JSON.parse(json) as { tool?: unknown; decision?: unknown; reason?: unknown };
      if (decision === "deny") return !LEFT_NOTHING.has(reason);
      return !(decision === "allow" && typeof tool === "string" && (tool === TOOL_SEARCH || talkReads(tool)));
    } catch {
      return true;
    }
  });
}
