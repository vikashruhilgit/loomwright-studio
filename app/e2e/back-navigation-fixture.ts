// Fixtures for `back-navigation.spec.ts` (D191): one project with a run of many lanes, two of them waiting on the owner
// through held cards. Made-up data only.
import type { Approval, LaneDetail, LanePageView } from "../src/api/contract";
import { cannedStatus } from "./fixture-kernel";
import type { FixtureRequest } from "./fixture-kernel";
import { quietReads } from "./fixtures/loomwright-reads";

export const CHECKOUT = "/Users/owner/code/studio-sandbox";
export const RUN = "automate-2026-12-09-005520";
export const AT = "2026-12-11T19:37:04.325Z";
const LANES = Array.from({ length: 14 }, (_, i) => `L${i + 20}`);
export const Q31 = "The plan for lane L31 (plain words in the lane list) is ready and its review passed. Save it and go on?";
export const Q33 = "Lane L33 wants to change one more file than its plan names. Allow it?";

export interface State {
  approvals: Approval[];
  /** Every request that changes something: going back must never add one. */
  writes: string[];
  lanes: string[];
}

const ok = (body: unknown) => ({ status: 200, body });

export function card(id: number, lane: string, question: string): Approval {
  return {
    id,
    requesting_agent: "lw-manager",
    requesting_session: null,
    action: `Lane ${lane} asks: LP-SAVE-NOTE`,
    payload: {
      kind: "owner_question",
      tool: "AskUserQuestion",
      source: "lane-question",
      lane,
      lane_run: 2,
      parent_run_id: RUN,
      tool_use_id: `toolu_${id}`,
      questions: [{ header: "LP-SAVE-NOTE", multiSelect: false, question, options: [{ label: "Save and go on", description: "" }, { label: "Discard", description: "" }] }],
    },
    requested_at: AT,
    status: "pending",
    decision: null,
    decided_by: null,
    decided_at: null,
    playbook: null,
  };
}

function lane(name: string, waiting: string | null): LaneDetail {
  return {
    lane: name,
    kernel_state: waiting === null ? "running" : "awaiting_input",
    state: waiting === null ? "running" : "awaiting_input",
    reason: null,
    item: `.supervisor/requirements/wave-3/${name.toLowerCase()}-tidy-the-list.md`,
    branch: null,
    pr: null,
    pr_state: null,
    ci: null,
    ci_slot: null,
    started_at: "2026-12-11T19:20:00Z",
    ended_at: null,
    steps: ["Pick", "Plan", "Build"].map((s, i) => ({ id: s.toLowerCase(), name: s, state: i === 0 ? "done" : i === 1 ? (waiting === null ? "active" : "waiting") : "pending", started_at: null, ended_at: null })),
    wave: { wave: 3, state: "working", pr: null, branch: null },
    counted_tokens: 120_000,
    partial: false,
    holds: null,
    progress: [{ kind: "text", at: "2026-12-11T19:36:00Z", tool: null, text: waiting === null ? "Planning the change." : "Asked the owner.", session: "s-1" }],
    questions: waiting === null ? [] : [{ lane: name, tool_use_id: `toolu_${name}`, question: waiting, header: "LP-SAVE-NOTE", options: ["Save and go on", "Discard"], asked_at: AT }],
    tell: waiting === null ? "working" : "waiting_question",
  };
}

export const newState = (): State => ({ approvals: [card(130, "L31", Q31), card(132, "L33", Q33)], writes: [], lanes: [...LANES] });

const questionOf = (name: string): string | null => (name === "L31" ? Q31 : name === "L33" ? Q33 : null);

export function routes(s: State) {
  const lanePage = (): LanePageView => ({
    lane_run: 2,
    parent_run_id: RUN,
    coordinator_session: 487,
    agent: "lw-manager",
    settled: false,
    counts: { total: s.lanes.length, running: s.lanes.length - 2, waiting: 2, done: 0, abandoned: 0, stopped: 0 },
    generated_at: AT,
    run_started_at: "2026-12-09T00:55:20Z",
    lanes: s.lanes.map((n) => lane(n, questionOf(n))),
    read_error: null,
    lane_states_read: true,
  });
  const laneRow = (name: string) => ({ lane: name, item: `wave-3/${name.toLowerCase()}`, state: questionOf(name) === null ? "running" : "awaiting_input", reason: null, pr: null, questions: questionOf(name) === null ? 0 : 1, counted_tokens: 0, partial: false });
  const workspace = {
    workspace_id: 1,
    path: CHECKOUT,
    repo: "owner/studio-sandbox",
    state: "ready",
    loomwright: { plugin_version: "19.1.0" },
    reports: [],
    signals: [],
    schedule: null,
    readiness: { running: false, result: null },
    catch_up: { plugin_version: "19.1.0", from_version: null, pending: [], withheld: [], effects: "unread" },
    running: { loomwright: { state: "live", run_ids: [RUN] }, sessions: [] },
    actions: [],
    bodies: {},
    stale_bodies: {},
  };
  const item = (p: string) => ({ path: `.supervisor/requirements/wave-3/${p.toLowerCase()}-tidy-the-list.md`, check: "open", reason: null, current: false, current_status: null, branch: null, prs: [], brief: null });
  const wrote = (what: string) => (req: FixtureRequest) => {
    s.writes.push(`${what} ${String(req.params.id ?? "")}`.trim());
    return ok({});
  };
  return {
    ...quietReads,
    // A real kernel always answers both: Chat opens first, and Approvals reads the grants.
    "GET /threads/:agent": ok({ items: [], next_before: null, pending_approvals: [] }),
    "GET /approvals/grants": ok({ grants: [] }),
    "GET /status": ok(cannedStatus()),
    "GET /agents": ok({ agents: [{ id: "wright", display_name: "Wright", avatar: { shape: "whale", hue: "accent" }, status: "active" }, { id: "lw-manager", display_name: "LW Manager", avatar: { shape: "octopus", hue: "crew-teal" }, status: "active" }] }),
    "GET /loomwright/overview": ok({ workspaces: [workspace] }),
    "GET /loomwright/workspaces/:id": ok(workspace),
    "GET /loomwright/workspaces/:id/lanes": () => ok({ workspace_id: 1, runs: [{ lane_run: 2, parent_run_id: RUN, coordinator_session: 487, agent: "lw-manager", settled: false, coordinator_tokens: 0, lane_tokens: 0, lanes: s.lanes.map(laneRow), questions: [], read_error: null, not_cli_login: [], last_stop: null }] }),
    "GET /loomwright/workspaces/:id/lanes/:run_id": () => ok({ workspace_id: 1, run: lanePage() }),
    "GET /loomwright/workspaces/:id/automate-runs": ok({
      workspace_id: 1,
      total: 1,
      offset: 0,
      limit: 50,
      meta: null,
      plans: [],
      runs: [{ kind: "run", origin: "checkout", run_id: RUN, title: "all open backlog items (parallel 14)", status: "running", pause_reason: null, source: { kind: "backlog", value: ".supervisor/requirements/_BACKLOG-all-open-items.md" }, parallel: 14, items: LANES.map(item), checked: 0, first_at: null, last_at: null, waves: { current: 3, built: [], closed_out: 6 } }],
    }),
    "GET /loomwright/workspaces/:id/manager": ok({ workspace_id: 1, manager: "lw-manager", set_at: AT, status: { state: "assigned", manager: "lw-manager", set_at: AT } }),
    "GET /loomwright/workspaces/:id/manager/answers": ok({ workspace_id: 1, answers: [], suggestions: [] }),
    "GET /automate/run-queue": ok({
      limit: { state: "unset", runs_at_once: null, effective: 1 },
      running: [{ session_id: 487, agent: "lw-manager", checkout: CHECKOUT }],
      queued: [],
      checkouts: [{ checkout: CHECKOUT, running: { session_id: 487, agent: "lw-manager" }, queued: [], busy: null, blocked_by: [] }],
    }),
    "GET /automate/paused-runs": ok({ runs: [], unreadable: [] }),
    // Notification 5 is the one macOS showed for card #130.
    "GET /notifications/:id": ok({ notification: { id: 5, source: "kernel:approval", title: "Approval 130: Lane L31 asks", body: "", deep_link: "loomwright-studio://notification/5", created_at: AT, delivery_status: "delivered", delivery_detail: null, delivered_at: AT } }),
    "GET /approvals": () => ok({ approvals: s.approvals }),
    "POST /approvals/:id/approve": wrote("approve"),
    "POST /approvals/:id/deny": wrote("deny"),
    "POST /ask": wrote("ask"),
  };
}
