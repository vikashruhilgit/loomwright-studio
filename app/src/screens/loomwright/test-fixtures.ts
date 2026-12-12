// Test-only builders for the Loomwright screen's tests (never imported by the app): the contract shapes lc-2's routes
// answer (`app/src/api/contract.ts`), with the fields a case does not care about set to a quiet default.
import type {
  ApiResult,
  Approval,
  LoomwrightActionRun,
  LoomwrightCatalogueEntry,
  LoomwrightReadinessCheck,
  LoomwrightReportState,
  LoomwrightSignalHit,
  LoomwrightWorkspaceOverview,
  LoomwrightWorkspaceResponse,
} from "../../api/contract";

export const AT = "2026-12-03T12:00:00.000Z";

export function report(name: string, over: Partial<LoomwrightReportState> = {}): LoomwrightReportState {
  return {
    report: name,
    source: "pinned",
    plugin_version: "18.3.0",
    status: "ok",
    reason: null,
    started_at: AT,
    finished_at: AT,
    age_seconds: 300,
    has_result: true,
    stale: false,
    running: false,
    host_mode_unsafe: false,
    declared: true,
    scope: null,
    ...over,
  };
}

export function signal(id: string, over: Partial<LoomwrightSignalHit> = {}): LoomwrightSignalHit {
  return { id, report: "janitor", severity: "attention", source: "pinned", explain: "Janitor lists leftovers it can clear.", resolve: { action: "janitor-act", args: [] }, state: "hit", stale: false, fingerprint: null, ...over };
}

export function check(id: string, state: LoomwrightReadinessCheck["state"], over: Partial<LoomwrightReadinessCheck> = {}): LoomwrightReadinessCheck {
  return { id, state, evidence: `${id} evidence`, fix: null, ...over };
}

/** `ready` ok checks then `total - ready` missing ones. */
export function checks(ready: number, total: number): LoomwrightReadinessCheck[] {
  return Array.from({ length: total }, (_, i) => check(`check-${i}`, i < ready ? "ok" : "missing"));
}

export function row(id: number, over: Partial<LoomwrightWorkspaceOverview> = {}): LoomwrightWorkspaceOverview {
  return {
    workspace_id: id,
    path: `/Users/owner/code/repo-${id}`,
    repo: `owner/repo-${id}`,
    state: "ready",
    loomwright: { plugin_version: "18.3.0" },
    reports: [report("backlog"), report("janitor")],
    signals: [],
    schedule: null,
    readiness: { running: false, result: { workspace_id: id, path: `/Users/owner/code/repo-${id}`, started_at: AT, finished_at: AT, checks: checks(5, 8) } },
    catch_up: { plugin_version: "18.3.0", from_version: null, pending: [], withheld: [], effects: "pinned" },
    running: { loomwright: { state: "idle", run_ids: [] }, sessions: [] },
    ...over,
  };
}

export function run(id: number, over: Partial<LoomwrightActionRun> = {}): LoomwrightActionRun {
  return { id, workspace_id: 1, action: "backlog", args: null, started_by: "owner", mode_at_start: "auto", approval_id: null, session_id: null, status: "running", outcome: null, started_at: AT, finished_at: null, ...over };
}

export function entry(name: string, over: Partial<LoomwrightCatalogueEntry> = {}): LoomwrightCatalogueEntry {
  return {
    name,
    kind: "command",
    description: `${name} does its thing`,
    effect: "read",
    exclusive: false,
    needs_input: [],
    secret_input: false,
    refuses: null,
    report: null,
    source: "pinned",
    mode: "manual",
    forced_manual: null,
    handled_by: null,
    changes: "It only reads repo-1; it changes nothing.",
    last_run: null,
    unavailable: null,
    ...over,
  };
}

export const JANITOR_ACT = (over: Partial<LoomwrightCatalogueEntry> = {}): LoomwrightCatalogueEntry =>
  entry("janitor-act", {
    kind: "action",
    description: null,
    effect: "local-write",
    refuses: "acts only on the picked row ids; never merges or pushes",
    report: "janitor",
    forced_manual: "manual_only",
    changes: "It may change files in repo-1 on this Mac; it pushes nothing. Loomwright says it acts only on the picked row ids; never merges or pushes.",
    ...over,
  });

export const BACKLOG_BODY = {
  schema_version: 1,
  item_count: 6,
  state_filter: null,
  totals: { done: 2, abandoned: 1, follow_up: 1, open: 2, unknown: 0, in_flight: 0 },
  items: [
    { item: "a/one", state: "open", evidence: "## Status: open", pr: null },
    { item: "a/two", state: "open", evidence: "## Status: open", pr: null, run: ".supervisor/automate/automate-1.md", lane: "automate-1-L2" },
    { item: "a/_BACKLOG", state: "open", evidence: "a run-level plan doc", pr: null },
    { item: "a/three", state: "done", evidence: "merged", pr: 12, pr_state: "MERGED", run: ".supervisor/automate/automate-1.md" },
    { item: "a/four", state: "done", evidence: "merged", pr: 13 },
    { item: "a/five", state: "abandoned", evidence: "replaced", pr: null },
    { item: "a/six", state: "follow_up", evidence: "draft", pr: null },
  ],
  stale_runs: [{ run_file: ".supervisor/automate/automate-1-L2.md", item: "a/three", reason: "its item reads done" }],
};

export const JANITOR_BODY = {
  schema_version: 1,
  summary: { rows: 3, actionable: 1, by_action: { reap: 1 } },
  groups: [
    {
      group: "processes",
      title: "Processes",
      notes: ["proc-registry.sh: 3 rows"],
      rows: [
        { id: "reg-1", group: "processes", what: "lane process pid 10", action: "reap", reason: "past its cap", state: "orphaned", evidence: "age 90000s" },
        { id: "reg-2", group: "processes", what: "lane process pid 11", action: "none", reason: "running within its cap", state: "running", evidence: "ok" },
      ],
    },
    { group: "locks", title: "Run locks", notes: [], rows: [{ id: "lock-1", group: "locks", what: "run lock — primary", action: "force-unlock", reason: "holder is dead", state: "stale", evidence: "pid gone" }] },
    { group: "empty", title: "Empty", notes: [], rows: null },
  ],
};

export function workspace(id: number, over: Partial<LoomwrightWorkspaceResponse> = {}): LoomwrightWorkspaceResponse {
  return { ...row(id), actions: [entry("backlog"), JANITOR_ACT()], bodies: { backlog: BACKLOG_BODY, janitor: JANITOR_BODY }, stale_bodies: {}, ...over };
}

export function refused(status: number, error: string, message: string, extra: Record<string, unknown> = {}): ApiResult<unknown> {
  return { ok: false, status, body: { error, message, ...extra } };
}

/** A kernel-held lane question card (S5): `source: "lane-question"`, no session, one single-select question. */
export function laneQuestionCard(id: number, lane: string, run: string, question = "Save the brief?", over: Partial<Approval> = {}): Approval {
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
      parent_run_id: run,
      tool_use_id: `toolu_${id}`,
      questions: [{ header: "LP-SAVE-NOTE", multiSelect: false, question, options: [{ label: "Save and exit", description: "" }, { label: "Discard", description: "" }] }],
    },
    requested_at: AT,
    status: "pending",
    decision: null,
    decided_by: null,
    decided_at: null,
    playbook: null,
    ...over,
  };
}
