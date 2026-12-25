// The readiness cell Settings → Workspaces places on each saved row (lc-3, AC9): "N of M ready", from the cockpit
// overview's readiness result for that workspace, as a link to the workspace's Setup checks section
// (`workspaceLink(id, "setup")`). Nothing when there is no result yet, no cockpit (the `studio` CLI kernel answers
// 503) or no kernel: Settings shows no cockpit state of its own.
//
// The cockpit owns this read and route, so the cell lives here and Settings only places it. Every cell on the page
// shares one `GET /loomwright/overview` in flight per bridge (the cells mount together), so a list of N rows reads the
// overview once, not N times.
import { useEffect, useState } from "react";
import type { LoomwrightOverviewResponse, StudioBridge } from "../../api/contract";
import type { Reply } from "../schedules/model";
import { readOverview } from "./cockpit-api";
import { readinessText } from "./model";
import { workspaceLink } from "./route";

const inflight = new WeakMap<StudioBridge, Promise<Reply<LoomwrightOverviewResponse>>>();

/** One overview read per bridge at a time: callers while it is in flight share it. */
export function sharedOverview(api: StudioBridge): Promise<Reply<LoomwrightOverviewResponse>> {
  const held = inflight.get(api);
  if (held !== undefined) return held;
  const read = readOverview(api).finally(() => inflight.delete(api));
  inflight.set(api, read);
  return read;
}

export interface WorkspaceReadinessProps {
  readonly api: StudioBridge;
  /** The saved workspace's id. */
  readonly workspace: number;
  /** The kernel is unreachable: nothing is read. */
  readonly offline: boolean;
}

export function WorkspaceReadiness({ api, workspace, offline }: WorkspaceReadinessProps) {
  const [text, setText] = useState<string | null>(null);
  useEffect(() => {
    if (offline) return;
    let live = true;
    void sharedOverview(api).then((reply) => {
      if (!live || reply.kind !== "ok") return;
      const row = reply.body.workspaces.find((w) => w.workspace_id === workspace);
      setText(row === undefined ? null : readinessText(row.readiness));
    });
    return () => {
      live = false;
    };
  }, [api, workspace, offline]);
  if (text === null) return null;
  return (
    <a className="loomwright-readiness-link" href={workspaceLink(workspace, "setup")} data-testid="workspace-readiness" data-id={workspace} aria-label={`Loomwright: ${text}, open its Setup`}>
      {text}
    </a>
  );
}
