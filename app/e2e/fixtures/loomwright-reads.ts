// The reads every Loomwright page stands on, answered with nothing going on: for a spec that is about something else. A read
// the stand-in kernel doesn't answer is a failed one, which the page says and the app records (`POST /app/failures`, D240).
import type {
  CardStandingResponse,
  LaneLimitResponse,
  LaneWatchdogResponse,
  LanesOverlapResponse,
  MachineWatchResponse,
  PluginUpdateResponse,
  ProjectManagerResponse,
  ReadyCheckResponse,
  RunQueueResponse,
} from "../../src/api/contract";
import type { FixtureRequest } from "../fixture-kernel";

const VERSION = "19.1.0";
const ok = <R>(body: R) => ({ status: 200, body });

const update: PluginUpdateResponse = {
  plugin: "loomwright@atelier",
  marketplace_name: "atelier",
  installed: { version: VERSION, reason: null },
  marketplace: { version: VERSION, reason: null },
  installed_pinned: true,
  binary: "/usr/local/bin/claude",
  commands: [],
  blockers: [],
  waiting: [],
  configured_dir: null,
  run: null,
  unattended: { enabled: false, set_at: null },
  hold: { hold: null, sessions: [], last: null },
};
const watchdog = { after_minutes: 20, action: "wake_or_card" } as const;

/** Spread these first, so a spec's own answers win. */
export const quietReads = {
  "GET /loomwright/plugin-update": ok<PluginUpdateResponse>(update),
  "GET /automate/run-queue": ok<RunQueueResponse>({ limit: { state: "unset", runs_at_once: null, effective: 1 }, running: [], queued: [], checkouts: [] }),
  "GET /automate/lane-limit": ok<LaneLimitResponse>({ limit: { state: "unset", lanes_at_once: null }, max: 32, seen: null } as LaneLimitResponse),
  "GET /automate/lane-watchdog": ok<LaneWatchdogResponse>({ setting: { state: "unset", after_minutes: null, action: null, effective: watchdog, default: watchdog }, waits: [] }),
  "GET /loomwright/machine-watch": ok<MachineWatchResponse>({ enabled: false, watcher: null, set_at: null, state: "off", granted: false, tool: "mcp__kernel__machine_watch", pending_approval: null, holders: [], rule: null, crossing: null }),
  "GET /loomwright/workspaces/:id/ready-check": ok<ReadyCheckResponse>({ workspace_id: 1, base_branch: "main", base_source: "config", attention: 0, rows: [], remote: null, remote_running: false }),
  "GET /loomwright/workspaces/:id/merge-overlap": (req: FixtureRequest) => ok<LanesOverlapResponse>({ workspace_id: 1, run_id: String(req.query.run ?? ""), overlap: null, reading: false }),
  "GET /loomwright/workspaces/:id/manager": ok<ProjectManagerResponse>({ workspace_id: 1, manager: null, set_at: null, status: { state: "none", last_offer: null } }),
  // A card of no saved project: there is no standing answer to offer.
  "GET /approvals/:id/standing-answer": (req: FixtureRequest) => ok<CardStandingResponse>({ approval_id: Number(req.params.id), workspace_id: null, playbook: null, questions: [] }),
};
