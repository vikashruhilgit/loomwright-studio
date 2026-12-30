// The project page's Runs tab (D188) with canned data: one checkout's `/automate` runs, plan docs, parked runs, lanes,
// question cards and Studio actions, as the fixture kernel answers them. `runsRoutes` pages and searches the runs the
// way the kernel does (`kernel/src/automate/run-history.ts`: in progress first, `total` counts the matches), so the
// spec's counts are the page's own. Names and numbers are made up; nothing here is a real repo.
import type {
  Approval,
  LaneRunView,
  LoomwrightAutomateRun,
  LoomwrightAutomateRunsResponse,
  LoomwrightBacklogPlan,
  LoomwrightCatalogueEntry,
  LoomwrightLaneRunRow,
  LoomwrightReportState,
  LoomwrightWorkspaceResponse,
  PausedRunView,
  RequirementFacts,
  RequirementFile,
  RequirementsResponse,
  RunQueueResponse,
} from "../../src/api/contract";
import { cannedStatus } from "../fixture-kernel";
import type { FixtureAnswer, FixtureRequest } from "../fixture-kernel";
import { quietReads } from "./loomwright-reads";

type Run = Extract<LoomwrightAutomateRun, { readonly kind: "run" }>;
type Item = Run["items"][number];

export const CHECKOUT = "/Users/owner/code/widgets";
export const REPO = "acme/widgets";
export const LIVE_RUN = "automate-2026-12-17-202218";
export const PARKED_RUN = "automate-2026-12-20-081500";
const REQ = ".supervisor/requirements";
export const PLAN_LIVE = `${REQ}/_BACKLOG-2026-12-05-all-open-items.md`;
export const PLAN_INSIDE = `${REQ}/archive-gaps/_BACKLOG-2026-12-21-archive-gaps.md`;
export const PLAN_READY = `${REQ}/_BACKLOG-2026-12-23-docs.md`;
const AT = "2026-12-24T09:28:00.000Z";
const pr = (n: number): string => `https://github.com/${REPO}/pull/${n}`;

const item = (path: string, over: Partial<Item> = {}): Item => ({ path: `${REQ}/${path}.md`, check: "open", reason: null, current: false, current_status: null, branch: null, prs: [], brief: null, ...over });
const doneItem = (path: string, n: number): Item => item(path, { check: "done", prs: [{ url: pr(n), number: n, kind: "item" }], brief: `.supervisor/jobs/done/${path}.md` });

const laneRow = (n: number, itemPath: string, over: Partial<LoomwrightLaneRunRow> = {}): LoomwrightLaneRunRow => ({
  run_id: `${LIVE_RUN}-L${n}`, lane: `L${n}`, status: "done", pause_reason: null, item: `${REQ}/${itemPath}.md`, check: "done", current_status: null, prs: [{ url: pr(400 + n), number: 400 + n, kind: "item" }], ...over,
});

const DONE_ITEMS = ["checkout-totals", "invoice-export", "retry-webhooks", "audit-log-filter", "saved-searches"];

/** A run on five lanes: 5 of 11 items done, two lanes working, one asking a question, one waiting for its PR's merge. */
export const liveRun: Run = {
  kind: "run", origin: "checkout", run_id: LIVE_RUN, title: "all open items backlog (2026-12-05)", status: "running", pause_reason: null,
  source: { kind: "backlog", value: PLAN_LIVE }, parallel: 5,
  items: [
    ...DONE_ITEMS.map((p, i) => doneItem(p, 401 + i)),
    item("pin-actions", { prs: [{ url: pr(407), number: 407, kind: "item" }] }), item("rate-limits"), item("import-csv"), item("search-ranking"), item("archive-gaps/unread-diff"), item("archive-gaps/pin-hooks"),
  ],
  checked: 5, first_at: "2026-12-17T14:52:18Z", last_at: AT, waves: { current: null, built: [], closed_out: 5, mode: "off" },
  lane_runs: [...DONE_ITEMS.map((p, i) => laneRow(i + 1, p)), laneRow(7, "pin-actions", { status: "paused", pause_reason: "awaiting_merge", check: "open", current_status: "awaiting_merge" })],
};

const LANE_STATES = [
  ...DONE_ITEMS.map((p, i) => ({ lane: `L${i + 1}`, item: `${REQ}/${p}.md`, state: "done", pr: pr(401 + i) })),
  { lane: "L6", item: `${REQ}/rate-limits.md`, state: "abandoned", pr: null, put_off: { item: "retried" as const, retried_as: "L8", reason: "It changes the same file as L5: src/search.ts." } },
  { lane: "L7", item: `${REQ}/pin-actions.md`, state: "awaiting_merge", pr: pr(407) },
  { lane: "L8", item: `${REQ}/rate-limits.md`, state: "running", pr: null },
  { lane: "L9", item: `${REQ}/import-csv.md`, state: "running", pr: null },
  { lane: "L10", item: `${REQ}/search-ranking.md`, state: "awaiting_input", pr: null },
];

/** The kernel's listing of the live run: its coordinator ended its turn, its lanes work on. */
export const livePaused: PausedRunView = {
  agent: "lw-manager", checkout: CHECKOUT, repo: REPO, run_id: LIVE_RUN, title: liveRun.title, pause_reason: null, item: null, pr: null, stranded: false,
  lanes: [{ lane: "L8", state: "running" }, { lane: "L9", state: "running" }, { lane: "L10", state: "awaiting_input" }],
  lane_counts: { total: 10, running: 2, waiting: 1, done: 5, closing: 0, abandoned: 1, stopped: 1, retried: 1, deferred: 0 },
  lane_runs: LANE_STATES.map((l) => ({ run_id: `${LIVE_RUN}-${l.lane}`, ...l })),
  parked_lanes: [{ lane: "L7", state: "awaiting_merge" }], workspace_id: 1, blocked: "lanes_running", resume_at: null,
  last_session: { id: 88, status: "completed", message: "Two lanes work on; L7 waits for its merge and L10 asks you something." }, reply_blocked: null, board_column: "parked",
};

export const liveLanes: LaneRunView = {
  lane_run: 3, parent_run_id: LIVE_RUN, coordinator_session: 88, agent: "lw-manager", settled: false, coordinator_tokens: 120_000, lane_tokens: 940_000,
  // This read passes on Loomwright's own word: a merged lane whose folder is cleaned up is `removed`, not `done`.
  lanes: LANE_STATES.map((l) => ({ reason: null, questions: l.state === "awaiting_input" ? 1 : 0, counted_tokens: 90_000, partial: false, ...l, state: l.state === "done" ? "removed" : l.state })),
  questions: [{ lane: "L10", tool_use_id: "tool-10", question: "Rank by date or by match?", header: "LP-APPROACH", options: ["Date", "Match"], asked_at: AT }],
  read_error: null, not_cli_login: [], last_stop: null, fill: null,
};

export const laneCard: Approval = {
  id: 61, requesting_agent: "lw-manager", requesting_session: null, action: "Lane L10 asks: LP-APPROACH",
  payload: {
    kind: "owner_question", tool: "AskUserQuestion", source: "lane-question", lane_run: 3, parent_run_id: LIVE_RUN, lane: "L10", tool_use_id: "tool-10",
    questions: [{ question: "Rank by date or by match?", header: "LP-APPROACH", multiSelect: false, options: [{ label: "Date", description: "Newest first." }, { label: "Match", description: "Best match first." }] }],
  },
  requested_at: AT, status: "pending", decision: null, decided_by: null, decided_at: null, playbook: null,
};

/** A run of one item at a time, parked on its item's PR. */
export const parkedRun: Run = {
  kind: "run", origin: "checkout", run_id: PARKED_RUN, title: "billing cleanup", status: "paused", pause_reason: "awaiting_merge", source: { kind: "folder", value: `${REQ}/billing` }, parallel: null,
  items: [doneItem("billing/01-rounding", 380), item("billing/02-currency", { current: true, current_status: "awaiting_merge", branch: "feature/02-currency", prs: [{ url: pr(381), number: 381, kind: "item" }] }), item("billing/03-refunds")],
  checked: 1, first_at: "2026-12-20T02:45:00Z", last_at: "2026-12-20T05:10:00Z", lane_runs: [], waves: null,
};
export const parkedPaused: PausedRunView = {
  agent: "lw-manager", checkout: CHECKOUT, repo: REPO, run_id: PARKED_RUN, title: parkedRun.title, pause_reason: "awaiting_merge", item: `${REQ}/billing/02-currency.md`, pr: pr(381), stranded: false,
  lanes: [], lane_counts: null, lane_runs: [], parked_lanes: [], workspace_id: 1, blocked: null, resume_at: null, last_session: { id: 71, status: "completed", message: "PR #381 is ready for your merge." }, reply_blocked: null, board_column: "parked",
};

/** `n` finished runs, newest first, one a day back from 2026-12-16. Every tenth was read from the meta branch. */
export function finishedRuns(n: number): Run[] {
  const topics = ["report filters", "login redirects", "nightly export", "webhook retries", "invoice totals", "audit trail", "empty states", "slow queries"];
  return Array.from({ length: n }, (_, i) => {
    const day = new Date(Date.parse("2026-12-16T09:00:00Z") - i * 86_400_000).toISOString();
    const id = `automate-${day.slice(0, 10)}-090000`;
    const items = Array.from({ length: (i % 4) + 1 }, (_x, k) => doneItem(`done/${day.slice(0, 10)}-${k + 1}`, 1000 - i * 4 - k));
    return {
      kind: "run" as const, origin: i % 10 === 9 ? ("meta" as const) : ("checkout" as const), run_id: id, title: `${id} — ${topics[i % topics.length] as string}`, status: "done", pause_reason: null,
      source: { kind: "backlog" as const, value: `${REQ}/_BACKLOG-${day.slice(0, 10)}.md` }, parallel: i % 3 === 0 ? 3 : null, items, checked: items.length, first_at: day, last_at: new Date(Date.parse(day) + 5_400_000).toISOString(), waves: null, lane_runs: [],
    };
  });
}

const plan = (path: string, title: string, items: LoomwrightBacklogPlan["items"], runs: LoomwrightBacklogPlan["runs"] = []): LoomwrightBacklogPlan => ({ kind: "plan", path, origin: "checkout", title, status: "pending", index: false, items, runs });
const openItem = (path: string, queued: string | null = null): LoomwrightBacklogPlan["items"][number] => ({ path: `${REQ}/${path}.md`, checked: false, run_check: queued === null ? null : "open", status: "open", queued_in: queued });
const settledItem = (path: string): LoomwrightBacklogPlan["items"][number] => ({ path: `${REQ}/${path}.md`, checked: true, run_check: "done", status: "done", queued_in: null });
const inLive = (own: boolean, shared: number): LoomwrightBacklogPlan["runs"][number] => ({ run_id: LIVE_RUN, status: "running", origin: "checkout", parallel: 5, waves: liveRun.waves ?? null, own, shared_items: shared });

export const livePlan = plan(PLAN_LIVE, "All open items, one parallel run", [...DONE_ITEMS.map(settledItem), ...["pin-actions", "rate-limits", "import-csv", "search-ranking"].map((p) => openItem(p, LIVE_RUN))], [inLive(true, 9)]);
export const insidePlan = plan(PLAN_INSIDE, "Archive gaps", [openItem("archive-gaps/unread-diff", LIVE_RUN), openItem("archive-gaps/pin-hooks", LIVE_RUN)], [inLive(false, 2)]);
export const readyPlan = plan(PLAN_READY, "Docs for the public API", [openItem("docs/errors"), openItem("docs/paging"), openItem("docs/webhooks")]);
const settledPlans = Array.from({ length: 4 }, (_, i) => plan(`${REQ}/_BACKLOG-2026-11-0${i + 1}.md`, `November batch ${i + 1}`, [settledItem(`november/${i + 1}`)]));
const folderPlan: LoomwrightBacklogPlan = { ...plan(`${REQ}/billing`, "billing", [openItem("billing/03-refunds")]), kind: "folder" };
export const PLANS: readonly LoomwrightBacklogPlan[] = [insidePlan, readyPlan, livePlan, ...settledPlans, folderPlan];

/** The backlog report's body, a day old: it still reads every plan item open or done as the plan docs do. */
export function boardOf(plans: readonly LoomwrightBacklogPlan[]): unknown {
  const items = plans.flatMap((p) => p.items).map((i) => ({ item: i.path.slice(`${REQ}/`.length, -3), path: i.path, state: i.checked ? "done" : "open", evidence: "", run: null, lane: null, pr: null, pr_state: null }));
  return { schema_version: 1, item_count: items.length, totals: { open: items.filter((i) => i.state === "open").length, done: items.filter((i) => i.state === "done").length }, items, stale_runs: [] };
}

const action = (name: string, over: Partial<LoomwrightCatalogueEntry> = {}): LoomwrightCatalogueEntry => ({
  name, kind: "command", description: `${name} does its thing`, effect: "outward", exclusive: true, needs_input: [], secret_input: false, refuses: null, report: null, source: "pinned", mode: "ask", forced_manual: null, handled_by: null,
  changes: "It may push branches and open or update pull requests.", last_run: null, unavailable: null, ...over,
});
const lastRun = (id: number, name: string, started: string, outcome: string): LoomwrightCatalogueEntry["last_run"] => ({ id, workspace_id: 1, action: name, args: null, started_by: "owner", mode_at_start: "ask", approval_id: null, session_id: null, status: "done", outcome, started_at: started, finished_at: started });
export const ACTIONS: readonly LoomwrightCatalogueEntry[] = [
  action("automate", { last_run: lastRun(22, "automate", "2026-12-24T09:31:52Z", `already: Both of its open items are already in the running run ${LIVE_RUN}; nothing new was started.`) }),
  action("automation-profile.set", { kind: "action", last_run: lastRun(18, "automation-profile.set", "2026-12-18T05:23:26Z", "the script ran; it acts on no rows") }),
  action("janitor-act", { kind: "action", last_run: lastRun(8, "janitor-act", "2026-12-08T13:38:15Z", "done 1 of 1 rows") }),
];

const backlogReport: LoomwrightReportState = {
  report: "backlog", source: "pinned", plugin_version: "19.1.0", status: "ok", reason: null, started_at: AT, finished_at: "2026-12-23T04:34:23.044Z", age_seconds: 104_000, has_result: true, stale: false, running: false,
  host_mode_unsafe: false, declared: true, retry: null, scope: null,
};

/** What one scene serves; `routes` reads it again on every request, so a spec can change it under an open window. */
export interface RunsScene {
  runs: readonly LoomwrightAutomateRun[];
  plans: readonly LoomwrightBacklogPlan[];
  paused: readonly PausedRunView[];
  lanes: readonly LaneRunView[];
  approvals: readonly Approval[];
  running: LoomwrightWorkspaceResponse["running"];
  actions: readonly LoomwrightCatalogueEntry[];
  /** The backlog report's body, or undefined for a project whose board has not been read. */
  board: unknown;
  meta: Pick<LoomwrightAutomateRunsResponse, "meta" | "meta_freshness">;
  /** Set: the runs read answers this instead. */
  runsAnswer?: FixtureAnswer;
  /** Rows on the ready check that want a look. */
  attention: number;
  /** D194: what a start would do now; by default the live run takes items and its limit leaves room for 3. */
  start?: RequirementsResponse["start"];
  /** D194: items waiting in a queued run. */
  waiting?: RequirementsResponse["waiting"];
}

/** No run is going: a start makes one. */
export const NEW_RUN = { how: "new", run_id: null, limit: null, room: null, why: null } as const;

export const idle: LoomwrightWorkspaceResponse["running"] = { loomwright: { state: "idle", run_ids: [] }, sessions: [] };
const META = { meta: { branch: "loomwright-meta", commit: "b2a0081186b5dee5920fc6a40a096d60e9387779" }, meta_freshness: { source: "mirror" as const, fetched_at: "2026-12-23T04:32:02.665Z", last_failure: null } };

/** The busy project: a live parallel run, a plan wholly inside it, a plan ready to start, and 94 finished runs. */
export function liveScene(over: Partial<RunsScene> = {}): RunsScene {
  return {
    runs: [liveRun, ...finishedRuns(94)], plans: PLANS, paused: [livePaused], lanes: [liveLanes], approvals: [laneCard],
    running: { loomwright: { state: "live", run_ids: [LIVE_RUN, `${LIVE_RUN}-L8`, `${LIVE_RUN}-L9`, `${LIVE_RUN}-L10`] }, sessions: [{ id: 91, agent: "lw-manager", status: "running" }] },
    actions: ACTIONS, board: boardOf(PLANS), meta: META, attention: 3, ...over,
  };
}

/**
 * A long run late in its work, with the lane states seen live on 2026-12-24: 31 lanes, 21 `removed`, 7 `abandoned` (all
 * tried again by a later lane), L29 `done` (merged, not closed out yet, so its item is not checked off) and two running.
 */
export function longScene(): RunsScene {
  const RETRIED: Readonly<Record<number, number>> = { 16: 17, 18: 26, 19: 26, 20: 26, 21: 26, 25: 31, 27: 31 };
  const lanes = Array.from({ length: 31 }, (_, i) => {
    const n = i + 1;
    const later = RETRIED[n];
    const state = later !== undefined ? "abandoned" : n === 29 ? "done" : n >= 30 ? "running" : "removed";
    return {
      lane: `L${n}`, item: `${REQ}/item-${later ?? n}.md`, state, reason: null, pr: later !== undefined || n >= 30 ? null : pr(500 + n), questions: 0, counted_tokens: 90_000, partial: false,
      ...(later === undefined ? {} : { put_off: { item: "retried" as const, retried_as: `L${later}`, reason: "It changes the same file as another lane." } }),
    };
  });
  const closed = lanes.filter((l) => l.state === "removed");
  const left = [29, 30, 31, 32, 33, 34, 35, 36].map((n) => item(`item-${n}`));
  const run: Run = { ...liveRun, items: [...closed.map((l) => doneItem(l.item.slice(`${REQ}/`.length, -3), Number(l.pr?.split("/").pop()))), ...left], checked: closed.length, waves: { current: null, built: [], closed_out: closed.length, mode: "off" }, lane_runs: [] };
  return liveScene({
    runs: [run, ...finishedRuns(3)], paused: [], lanes: [{ ...liveLanes, lanes, questions: [] }], approvals: [], plans: [readyPlan], board: boardOf([readyPlan]),
    running: { loomwright: { state: "live", run_ids: [LIVE_RUN, `${LIVE_RUN}-L30`, `${LIVE_RUN}-L31`] }, sessions: [{ id: 91, agent: "lw-manager", status: "running" }] },
  });
}

export const CONTACTS_RUN = "automate-2026-12-22-101500";
export const DOCS_RUN = "automate-2026-12-18-140000";
/**
 * D295: items in more than one run. A parked run holds two of the live run's items and skipped a third, a queued run
 * waits with one of them, and a finished run built a requirement that is still open.
 */
export function sharedScene(): RunsScene {
  const contacts: Run = {
    ...parkedRun, run_id: CONTACTS_RUN, title: "contacts and search", source: { kind: "folder", value: `${REQ}/contacts` },
    items: [
      item("audit-log-filter", { check: "skipped", reason: `done in ${LIVE_RUN}, PR 404` }),
      item("contacts/merge-duplicates", { current: true, current_status: "awaiting_merge", branch: "feature/merge-duplicates", prs: [{ url: pr(412), number: 412, kind: "item" }] }),
      item("import-csv"), item("search-ranking"),
    ],
    checked: 1, first_at: "2026-12-22T04:45:00Z", last_at: "2026-12-22T06:10:00Z",
  };
  const docs: Run = { ...(finishedRuns(1)[0] as Run), run_id: DOCS_RUN, title: "docs, first pass", items: [doneItem("docs/errors", 398)], checked: 1 };
  const base = liveScene();
  return {
    ...base, runs: [contacts, liveRun, docs, ...finishedRuns(6)],
    paused: [{ ...parkedPaused, run_id: CONTACTS_RUN, title: contacts.title, item: `${REQ}/contacts/merge-duplicates.md`, pr: pr(412), last_session: { id: 72, status: "completed", message: "PR #412 is ready for your merge." } }, livePaused],
    waiting: [{ path: `${REQ}/import-csv.md`, queue_id: 7, title: "Contacts, second part" }],
  };
}

/** Whether a run holds every term, over the text the kernel searches. */
function runHas(run: LoomwrightAutomateRun, q: string): boolean {
  const text = JSON.stringify(run.kind === "problem" ? [run.run_id, run.message] : [run.run_id, run.title, run.status, run.pause_reason, run.source?.value, run.items.map((i) => [i.path, i.prs.map((p) => `#${p.number}`)])]).toLowerCase();
  return q.toLowerCase().split(/\s+/).every((t) => text.includes(t));
}

const FACTS: RequirementFacts = { run_check: null, run_checked_in: null, status: "open", queued_in: null, note: false, lacks: [], built_by: null, draft: null };
const TITLES: Readonly<Record<string, string>> = { "docs/errors": "Every API error has a documented code", "docs/paging": "The paging guide shows a full example", "docs/webhooks": "Webhook retries are documented", "billing/03-refunds": "A refund shows on the invoice", "search-ranking": "Search ranks the best match first", "import-csv": "People can import contacts from a CSV file", "rate-limits": "The API answers 429 with a retry time", "pin-actions": "CI actions are pinned to a commit", "archive-gaps/unread-diff": "A review that could not read the diff says so", "archive-gaps/pin-hooks": "Hook versions are pinned" };

const requirement = (path: string, facts: Partial<RequirementFacts> = {}, over: Partial<RequirementFile> = {}): RequirementFile => {
  const name = path.slice(`${REQ}/`.length, -3);
  return { path, title: TITLES[name] ?? name, place: "meta", local: "same", size: 900, board: null, facts: { ...FACTS, ...facts }, ...over };
};

/** Files no plan names: one that looks built, one a live run can't take, a parked one, drafts and an overview. */
const EXTRA: readonly RequirementFile[] = [
  requirement(`${REQ}/search/saved-filters.md`, { built_by: { number: 398, title: "Saved filters" } }, { title: "A search can be saved as a filter" }),
  requirement(`${REQ}/reports/export-limits.md`, { lacks: ["touches"] }, { title: "Large report exports say when they were cut" }),
  requirement(`${REQ}/00-overview.md`, { note: true }, { title: "Widgets: overview" }),
];
const DRAFT_FROM = { item: `${REQ}/audit-log-filter.md`, item_title: "The audit log can be filtered", run: LIVE_RUN, pr: 404, decision: "drop", findings: 1 };
const DRAFTS: readonly RequirementFile[] = [
  requirement(`${REQ}/proposed/audit-log-filter--dismissed-1.md`, { draft: DRAFT_FROM }, { title: "Dismissed finding: the filter forgets its date range on reload" }),
  requirement(`${REQ}/proposed/audit-log-filter--dismissed-2.md`, { draft: DRAFT_FROM }, { title: "Dismissed finding: an empty filter runs a full scan" }),
  requirement(`${REQ}/proposed/dark-invoices.md`, {}, { title: "Invoices in dark mode" }),
];

/** D295: the runs that hold the scene's items, by the kernel's own rule (`readHoldingRuns`). */
function holdingOf(scene: RunsScene, facts: ReadonlyMap<string, Partial<RequirementFacts>>): NonNullable<RequirementsResponse["holding_runs"]> {
  return scene.runs.flatMap((r) => {
    if (r.kind !== "run") return [];
    const unfinished = r.origin === "checkout" && r.status !== "done";
    const items = r.items.flatMap((i, n) => {
      if (!unfinished && !(r.status === "done" && i.check === "done" && facts.get(i.path)?.status === "open")) return [];
      return [{ path: i.path, check: i.check, reason: i.reason, current: i.current, current_status: i.current_status, place: n + 1, pr: i.prs.at(-1) ?? null }];
    });
    return items.length === 0 ? [] : [{ run_id: r.run_id, title: r.title, status: r.status, origin: r.origin, total: r.items.length, items }];
  });
}

/** The scene's requirement files, as the kernel reads them beside the same runs and plans. */
export function requirementsOf(scene: RunsScene): RequirementsResponse {
  const facts = new Map<string, Partial<RequirementFacts>>();
  for (const i of scene.plans.flatMap((p) => p.items)) facts.set(i.path, { run_check: i.run_check ?? null, status: i.status ?? "open" });
  for (const r of scene.runs) {
    if (r.kind !== "run" || r.origin !== "checkout" || r.status === "done") continue;
    for (const i of r.items) facts.set(i.path, i.check === "open" ? { run_check: "open", queued_in: r.run_id } : { run_check: i.check, run_checked_in: r.run_id, status: "done" });
  }
  const none = scene.plans.length === 0;
  return {
    workspace_id: 1, meta: { branch: "loomwright-meta", commit: "b2a0081", freshness: { source: "mirror", fetched_at: AT, last_failure: null }, error: null },
    requirements: [...[...facts].map(([path, f]) => requirement(path, f)), ...(none ? [] : EXTRA)],
    plans: scene.plans.filter((p) => p.kind === "plan").map((p) => requirement(p.path, {}, { title: p.title, plan_items: p.items })),
    proposed: none ? [] : DRAFTS, drafts: [], checkout_error: null, truncated: false, board_read: scene.board !== undefined, threads: [],
    start: scene.start ?? ("state" in scene.running.loomwright && scene.running.loomwright.state === "live" ? { how: "join", run_id: LIVE_RUN, limit: 14, room: 3, why: null } : NEW_RUN), waiting: scene.waiting ?? [], holding_runs: holdingOf(scene, facts),
  };
}

const ok = (body: unknown): FixtureAnswer => ({ status: 200, body });

export function runsRoutes(scene: RunsScene): Record<string, FixtureAnswer | ((req: FixtureRequest) => FixtureAnswer)> {
  const workspace = (): LoomwrightWorkspaceResponse => ({
    workspace_id: 1, path: CHECKOUT, repo: REPO, state: "ready", loomwright: { plugin_version: "19.1.0" }, reports: [scene.board === undefined ? { ...backlogReport, status: "never" as never, finished_at: null, has_result: false } : backlogReport], signals: [], schedule: null,
    readiness: { running: false, result: null }, catch_up: { plugin_version: "19.1.0", from_version: null, pending: [], withheld: [], effects: "pinned" },
    running: scene.running, actions: scene.actions, bodies: scene.board === undefined ? {} : { backlog: scene.board }, stale_bodies: {},
  });
  const runs = (req: FixtureRequest): FixtureAnswer => {
    if (scene.runsAnswer !== undefined) return scene.runsAnswer;
    const offset = Number(req.query.offset ?? "0");
    const limit = Number(req.query.limit ?? "50");
    const q = (req.query.q ?? "").trim();
    const matching = scene.runs.filter((r) => q === "" || runHas(r, q));
    const open = (r: LoomwrightAutomateRun): boolean => r.kind === "run" && r.origin === "checkout" && r.status !== "done";
    const rows = [...matching.filter(open), ...matching.filter((r) => !open(r))];
    return ok({ workspace_id: 1, total: rows.length, offset, limit, runs: rows.slice(offset, offset + limit), ...scene.meta, plans: scene.plans } satisfies LoomwrightAutomateRunsResponse);
  };
  const detail = (req: FixtureRequest): FixtureAnswer => {
    const run = scene.runs.find((r) => r.run_id === req.params.run_id);
    if (run === undefined || run.kind !== "run") return { status: 404, body: { error: "not_found" } };
    return ok({ workspace_id: 1, run, meta: null, config: ["- limit: 50"], current: [], progress: [{ at: run.first_at, text: "run started" }, { at: run.last_at, text: "closeout: checked" }], progress_cut: 0 });
  };
  const queue: RunQueueResponse = { limit: { state: "unset", runs_at_once: null, effective: 1 }, running: [], queued: [], checkouts: [{ checkout: CHECKOUT, running: null, queued: [], busy: null, blocked_by: [] }] };
  return {
    ...quietReads,
    "GET /status": ok(cannedStatus()),
    "GET /agents": ok({ agents: [{ id: "lw-manager", display_name: "LW Manager", avatar: { shape: "octopus", hue: "crew-teal" }, status: "active" }] }),
    "GET /approvals": () => ok({ approvals: scene.approvals }),
    "GET /loomwright/overview": () => ok({ workspaces: [workspace()] }),
    "GET /loomwright/workspaces/:id": () => ok(workspace()),
    "GET /loomwright/workspaces/:id/requirements": () => ok(requirementsOf(scene)),
    "GET /loomwright/workspaces/:id/automate-runs": runs,
    "GET /loomwright/workspaces/:id/automate-runs/:run_id": detail,
    "GET /loomwright/workspaces/:id/ready-check": () => ok({ workspace_id: 1, base_branch: "main", base_source: "config", attention: scene.attention, rows: [], remote: null, remote_running: false }),
    "GET /loomwright/workspaces/:id/manager": ok({ workspace_id: 1, manager: "lw-manager", set_at: AT, status: { state: "assigned", manager: "lw-manager", set_at: AT } }),
    "GET /loomwright/workspaces/:id/manager/answers": ok({ workspace_id: 1, answers: [], suggestions: [] }),
    "GET /loomwright/workspaces/:id/lanes": () => ok({ workspace_id: 1, runs: scene.lanes }),
    "GET /automate/run-queue": ok(queue),
    "GET /automate/paused-runs": () => ok({ runs: scene.paused, unreadable: [] }),
  };
}
