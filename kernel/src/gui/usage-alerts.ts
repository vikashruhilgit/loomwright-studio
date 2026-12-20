// The `gui` feature's `usage-alerts` part (D161): the owner's unusual-use checks and their alerts, behind Budget &
// audit's "Unusual use" section (`#/budget/unusual`) and the Dock's badge. Mechanism only (invariant 1): the owner sets
// every threshold; Wright's proposal is a draft. Every route needs the API token; the writes are the owner's and the API
// server refuses them to a kernel-started session (`isUsageChecksWrite`, `403 session_refused`).
//
//   GET  /budget/alerts                 {setting, proposal, alerts, recent}: the owner's checks as read, Wright's draft
//                                       from the week, every open alert (newest first) and the last 20 cleared
//   PUT  /budget/usage-checks           {checks}: the owner's checks (null: unset, no check runs)
//   POST /budget/alerts/:id/dismiss     the owner acted on the alert: it clears
//   POST /budget/alerts/:id/mute        mute the alert's rule (in the owner's file): its open alerts clear
//   POST /budget/alerts/dismiss-all     D165: the owner dismissed every open alert at once ({cleared: n})
//
// Its due work is the periodic pass (`usageChecksDue`). It imports no SDK (the `studio` CLI loads the gui feature).
import type { ContributedRoute, ContributedRouteRequest, ContributedRouteResponse } from "../features/contribution.js";
import type { DueWorkContext } from "../loop/types.js";
import {
  DISMISS_ALL_PATH,
  USAGE_RULES,
  clearAlert,
  dismissAll,
  isBurning,
  openAlerts,
  proposeUsageChecks,
  readUsageChecks,
  usageChecksDue,
  writeUsageChecks,
} from "../budget/usage-checks.js";
import type { UsageAlertRow, UsageRule } from "../budget/usage-checks.js";
import type { Store } from "../store/store.js";
import type { GuiPart } from "./types.js";

/** One alert as the contract's `UsageAlert`. `evidence` is the kernel's own record, returned as stored. */
export interface UsageAlertView {
  readonly id: number;
  readonly rule: string;
  readonly title: string;
  readonly status: "open" | "cleared";
  /** `burning` when a session the alert names is running now, else `unusual`. */
  readonly severity: "unusual" | "burning";
  readonly evidence: unknown;
  /** The saved project the alert's checkout is, for its "Pause the run" link; null when none. */
  readonly workspace_id: number | null;
  readonly opened_at: string;
  readonly cleared_at: string | null;
  readonly cleared_by: string | null;
}

function viewOf(store: Store, a: UsageAlertRow): UsageAlertView {
  let evidence: unknown = null;
  try {
    evidence = JSON.parse(a.evidence_json);
  } catch {
    // A damaged record reads as none.
  }
  const checkout = typeof (evidence as { checkout?: unknown } | null)?.checkout === "string" ? (evidence as { checkout: string }).checkout : null;
  const workspace = checkout === null ? undefined : store.prepare<[string], number>("SELECT id FROM saved_workspaces WHERE path = ?").pluck().get(checkout);
  return {
    id: a.id,
    rule: a.rule,
    title: a.title,
    status: a.status,
    severity: a.status === "open" && isBurning(store, a.evidence_json) ? "burning" : "unusual",
    evidence,
    workspace_id: workspace ?? null,
    opened_at: a.opened_at,
    cleared_at: a.cleared_at,
    cleared_by: a.cleared_by,
  };
}

/** The Dock's summary, carried on `GET /budget/usage`: how many are open, whether any burns now, and the newest. */
export function alertSummaryOf(store: Store): { readonly open: number; readonly burning: number; readonly newest: { readonly id: number; readonly rule: string; readonly title: string; readonly opened_at: string } | null } {
  const open = openAlerts(store);
  const newest = open[0];
  return {
    open: open.length,
    burning: open.filter((a) => isBurning(store, a.evidence_json)).length,
    newest: newest === undefined ? null : { id: newest.id, rule: newest.rule, title: newest.title, opened_at: newest.opened_at },
  };
}

const RECENT = 20;

function list(req: ContributedRouteRequest): Promise<ContributedRouteResponse> {
  const store = req.store;
  const recent = store.prepare<[number], UsageAlertRow>("SELECT * FROM usage_alerts WHERE status = 'cleared' ORDER BY id DESC LIMIT ?").all(RECENT);
  return Promise.resolve({
    status: 200,
    body: {
      setting: readUsageChecks(store.dataDir),
      proposal: proposeUsageChecks(store, req.now()),
      alerts: openAlerts(store).map((a) => viewOf(store, a)),
      recent: recent.map((a) => viewOf(store, a)),
    },
  });
}

function put(req: ContributedRouteRequest): Promise<ContributedRouteResponse> {
  const body = req.body as { checks?: unknown } | undefined;
  if (typeof body !== "object" || body === null || !("checks" in body)) return Promise.resolve({ status: 400, body: { error: "invalid_body", message: "send {checks}, or {checks: null} to unset" } });
  try {
    return Promise.resolve({ status: 200, body: { setting: writeUsageChecks(req.store, body.checks, req.now()) } });
  } catch (err) {
    if (err instanceof RangeError) return Promise.resolve({ status: 400, body: { error: "invalid_checks", message: err.message } });
    throw err;
  }
}

function alertOf(req: ContributedRouteRequest): UsageAlertRow | undefined {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) return undefined;
  return req.store.prepare<[number], UsageAlertRow>("SELECT * FROM usage_alerts WHERE id = ?").get(id);
}

function dismiss(req: ContributedRouteRequest): Promise<ContributedRouteResponse> {
  const a = alertOf(req);
  if (a === undefined) return Promise.resolve({ status: 404, body: { error: "not_found" } });
  req.store.transaction(() => clearAlert(req.store, a.id, "owner_dismissed", req.now()));
  return Promise.resolve({ status: 200, body: { alert: viewOf(req.store, req.store.prepare<[number], UsageAlertRow>("SELECT * FROM usage_alerts WHERE id = ?").get(a.id) as UsageAlertRow) } });
}

function dismissEvery(req: ContributedRouteRequest): Promise<ContributedRouteResponse> {
  return Promise.resolve({ status: 200, body: { cleared: dismissAll(req.store, req.now()) } });
}

function mute(req: ContributedRouteRequest): Promise<ContributedRouteResponse> {
  const a = alertOf(req);
  if (a === undefined) return Promise.resolve({ status: 404, body: { error: "not_found" } });
  const setting = readUsageChecks(req.store.dataDir);
  if (setting.checks === null || !(USAGE_RULES as readonly string[]).includes(a.rule)) return Promise.resolve({ status: 409, body: { error: "no_setting", message: "there is no owner setting to mute this rule in" } });
  const muted = [...new Set([...(setting.checks.muted ?? []), a.rule as UsageRule])];
  return Promise.resolve({ status: 200, body: { setting: writeUsageChecks(req.store, { ...setting.checks, muted }, req.now()) } });
}

export const usageAlertRoutes: readonly ContributedRoute[] = Object.freeze([
  { method: "GET", path: "/budget/alerts", handler: list },
  { method: "PUT", path: "/budget/usage-checks", handler: put },
  { method: "POST", path: "/budget/alerts/:id/dismiss", handler: dismiss },
  { method: "POST", path: "/budget/alerts/:id/mute", handler: mute },
  { method: "POST", path: DISMISS_ALL_PATH, handler: dismissEvery },
]);

export const usageAlertsPart: GuiPart = Object.freeze({
  name: "usage-alerts",
  tools: Object.freeze([]),
  routes: usageAlertRoutes,
  subcommands: Object.freeze([]),
  handlers: Object.freeze({}),
  dueWork: Object.freeze([(ctx: DueWorkContext) => usageChecksDue(ctx.store, ctx.now())]),
});
