// Loomwright's reads by their route, each with Studio's own words for it, and the line a page shows when one fails (D240).
import type { ReactNode } from "react";
import { type FailedReply, ReadFailure } from "../../components/Failure/ReadFailure";
import type { FailureReport } from "../../components/Failure/failure-model";

/** What each read is called in the details and in Budget & audit. */
export const READS = {
  "GET /approvals/:id/standing-answer": "Read a card's standing answers",
  "GET /automate/lane-limit": "Read the lane limit",
  "GET /automate/lane-watchdog": "Read the stuck-lane setting",
  "GET /loomwright/approved-setup": "Read the approved setup",
  "GET /automate/paused-runs": "Read the parked runs",
  "GET /automate/run-queue": "Read the run queue",
  "GET /detect": "Look for AIs on this computer",
  "GET /loomwright/doing": "Read how Loomwright is doing",
  "GET /loomwright/doing/step": "Read the runs of a step",
  "GET /loomwright/doing/ask": "Read the ask box",
  "GET /loomwright/machine-watch": "Read the machine watch",
  "GET /loomwright/overview": "Read the saved projects",
  "GET /loomwright/plugin-update": "Read the Loomwright update",
  "GET /loomwright/requirement-threads/:id": "Read a requirement chat",
  "GET /loomwright/workspaces/:id": "Read a project",
  "GET /loomwright/workspaces/:id/ai-routing": "Read which AI runs each step",
  "GET /loomwright/workspaces/:id/append-files": "Read the files many items may add to",
  "GET /loomwright/workspaces/:id/automate-runs": "Read the project's runs",
  "GET /loomwright/workspaces/:id/automate-runs/:run_id": "Read a run's details",
  "GET /loomwright/workspaces/:id/pr-reviewers": "Read a PR's reviewers",
  "GET /loomwright/workspaces/:id/automate-runs/:run_id/metrics": "Read a run's figures",
  "GET /loomwright/workspaces/:id/cleanup-mode": "Read the cleanup setting",
  "GET /loomwright/workspaces/:id/item-refresh": "Read the item list setting",
  "GET /loomwright/workspaces/:id/lane-default": "Read the project's lanes setting",
  "GET /loomwright/workspaces/:id/lanes": "Read the lanes",
  "GET /loomwright/workspaces/:id/lanes/:run_id": "Read a run's lanes",
  "GET /loomwright/workspaces/:id/manager": "Read the project's Manager",
  "GET /loomwright/workspaces/:id/manager/answers": "Read the Manager's answers",
  "GET /loomwright/workspaces/:id/manager/questions": "Read who answers questions",
  "GET /loomwright/workspaces/:id/merge-mode": "Read who merges",
  "GET /loomwright/workspaces/:id/merge-overlap": "Read the merge check",
  "GET /loomwright/workspaces/:id/merge-overlap/policy": "Read the merge check's setting",
  "GET /loomwright/workspaces/:id/ready-check": "Read the ready check",
  "GET /loomwright/workspaces/:id/requirements": "Read the requirement files",
  "GET /loomwright/workspaces/:id/requirements/file": "Read a requirement file",
  "GET /loomwright/workspaces/:id/risk-paths": "Read the risk paths",
  "GET /loomwright/workspaces/:id/wave-mode": "Read the wave setting",
  "GET /standing-answers": "Read the standing answers",
} as const satisfies Readonly<Record<string, string>>;

export type ReadRoute = keyof typeof READS;

/** One of Loomwright's reads that failed: `children` draws the line from the reason, and the info icon stands at its end. */
export function Unreadable({ latest, route, of, more, children }: { readonly latest: FailedReply; readonly route: ReadRoute; readonly of?: string | number; readonly more?: FailureReport["more"]; readonly children: (why: string) => ReactNode }) {
  return (
    <ReadFailure latest={latest} step={{ action: READS[route], request: route }} of={of} more={more}>
      {children}
    </ReadFailure>
  );
}
