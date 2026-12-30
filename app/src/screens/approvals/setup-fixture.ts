// Made-up setup changes for the tests of the setup card (D304).
import type { Approval, SetupCardPayload, SetupReviewChange, SetupReviewLine, SetupReviewRead } from "../../api/contract";

export const line = (text: string, ...masked: (readonly [number, number])[]): SetupReviewLine => ({ text, masked, cut: false });

export function change(over: Partial<SetupReviewChange> = {}): SetupReviewChange {
  return { kind: "instruction", scope: "user:claude", name: "CLAUDE.md", label: "CLAUDE.md", change: "changed", cannot_approve: null, lines_added: 1, lines_removed: 1, lines_omitted: 0, not_shown: null, refuses_run: true, ...over };
}

export const ID = "a".repeat(64);

export function read(changes: readonly (readonly [SetupReviewChange, readonly SetupReviewLine[], readonly SetupReviewLine[]])[], over: Partial<SetupReviewRead["review"]> = {}): SetupReviewRead {
  return {
    review: {
      state: "changes", reason: null, review_id: ID, status: "drift", can_approve: true, in_session: false, kinds: ["plugin", "marketplace", "mcp_server", "hook", "instruction"],
      counts: { changes: changes.length, cannot_approve: 0, first_approval: 0, via_git: 0 }, changes_omitted: 0, unreadable: [], installed: "19.5.2", read_at: "2026-12-30T12:00:00.000Z",
      changes: changes.map(([c]) => c), ...over,
    } as SetupReviewRead["review"],
    lines: changes.map(([, added, removed]) => ({ added, removed })),
  };
}

export const payload = (over: Partial<SetupCardPayload> = {}): SetupCardPayload => ({
  source: "setup-approval", workspace_id: 1, project: "sandbox", lane: null, state: "changes", review_id: ID, can_approve: true, counts: { changes: 1, cannot_approve: 0 }, kinds: ["instruction"],
  waiting: [{ run_id: "automate-2026-12-30-090000", lane: null, at: "2026-12-30T09:10:00Z", title: "Small fixes" }], ...over,
});

export const setupCard = (over: Partial<Approval> = {}, card: Partial<SetupCardPayload> = {}): Approval => ({
  id: 7, requesting_agent: "Loomwright", requesting_session: null, action: "Your setup or instructions changed. A run is waiting for you", payload: payload(card), requested_at: "2026-12-30T09:11:00.000Z",
  status: "pending", decision: null, decided_by: null, decided_at: null, playbook: null, setup: { left_at: null, outcome: null, runs: [] }, ...over,
});
