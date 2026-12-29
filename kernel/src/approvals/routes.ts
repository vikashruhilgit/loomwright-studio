// The owner's approval decisions, on the loopback API (bearer token, like
// every route): what `studio approvals` / `approve` / `deny` call.
//
//   GET  /approvals[?all=1]           {approvals: [...]}: pending first (oldest first); all=1 adds decided ones (newest first)
//   POST /approvals/:id/approve       body {decision: "once" | "always", owner_grant?: {kind: "jira" | "clickup", tools: [...]}, mode?: "draft" | "live"};
//                                     "always" only for a rail approval from a playbook session; owner_grant only with "once", for
//                                     a held kernel_agent_create / kernel_agent_update (item 21b); mode only with "once", for a held
//                                     kernel_playbook_enable (D50: the owner's Draft / Live choice on the enable card);
//                                     answers?: {<question text>: "<label>" | ["<label>", ...]}, notes?: {<question text>: "<note>"}
//                                     only with "once", and required then, for an owner question (28o: a run's AskUserQuestion);
//                                     recommended?: true (D169) when those answers are the card's "Use recommended" click: taken
//                                     only if they equal the one-click recommendation and it still passes D105 and D120's words
//   POST /approvals/:id/deny
//   POST /approvals/:id/hold          {approval}: D90, the owner keeps a pending question card ("Leave for me"); no automatic
//                                     answer path answers it while held. 409 not_a_question for an approval card
//   POST /approvals/:id/release       {approval}: D90, the owner lifts that hold
//   POST /approvals/:id/help          {help}: D206, "Help me decide": start the read-only check of a pending question card
//                                     and hold the card from the Manager for a time. 409 with the reason when it can't start
//   POST /approvals/:id/help/stop     {help}: stop that check
//   GET  /approvals/:id/help          {help}: the check, what it has read, and the hold; {help: null} when none was asked for
//   GET  /approvals/grants            {grants: [...]}: every standing grant not revoked (oldest first)
//   POST /approvals/grants/:id/revoke {grant}: the grant, now revoked
//
// A decision or revoke is the owner's (`by: "owner"`). A decision gets the
// kernel's applier (`req.approvalApplier`), so an approved kernel-applied
// action is applied in the decision's transaction (`decideApproval`); its
// answer's approval then carries `applied` or `apply_refused` / `apply_detail`.
// `owner_grant` is the owner's own tracker grant, ticked on the held card: only this
// route reads it (Wright's charter can never carry one, `charter-files.ts`), the kernel
// checks every tool against the connection's stored tool list and applies it inside the
// decision, recorded as the owner's. `mode` is the owner's Draft / Live choice on a held
// enable (D50): only this route reads it (the enable tool's shape has none), and the kernel
// applies Live inside the decision, after every enable check, as the owner's (`mode_set_by`).
// Refusals write nothing:
// `400 invalid_id` / `invalid_body` (a malformed `decision`, an `owner_grant` that is not
// `{kind, tools}` of a jira or clickup tool list, or a `mode` that is not "draft" or "live") /
// `invalid_approval` (an `owner_grant` or `mode` the kernel refuses: a tool the connection does
// not list, an approval it can't ride on, or a `mode` with "always"),
// `404 no_such_approval`,
// `409 approval_not_pending` (with the current `status`),
// `409 always_not_supported` (with a message saying which condition failed),
// `409 recommendation_refused` (D169: a "Use recommended" click that is not, or no longer is, the one-click recommendation),
// `404 no_such_grant`, `409 grant_revoked`.
import { recommendedClickProblem } from "../automate/card-advice.js";
import type { ContributedRoute, ContributedRouteRequest, ContributedRouteResponse } from "../features/contribution.js";
import { parseConnectorsGrant } from "../agents/settings.js";
import { isMcpKind } from "../integrations/mcp/rows.js";
import { ApprovalError, OWNER, approvalView, decideApproval, getApproval, isOwnerMode, listApprovals, listGrants, revokeGrant, withoutEmail } from "./store.js";
import type { ApprovalDecision, OwnerGrant, OwnerMode } from "./store.js";
import { cardHelpOf, startCardCheck, stopCardCheck, withHelp } from "../loomwright/card-check.js";
import { holdApproval, liftApprovalHold } from "./hold.js";
import { foldedLaneTwins } from "../automate/lane-twin.js";

const ID = /^[1-9]\d{0,15}$/;

function idOf(req: ContributedRouteRequest): number | undefined {
  const raw = req.params.id ?? "";
  const id = Number(raw);
  return ID.test(raw) && Number.isSafeInteger(id) ? id : undefined;
}

/** Whether a body is absent or a plain object (what `deny` and `revoke` take). */
function objectOrAbsent(body: unknown): boolean {
  return body === undefined || (typeof body === "object" && body !== null && !Array.isArray(body));
}

/** The decision a request asks for, or `undefined` for a malformed body. `deny` takes no body (or an empty object). */
function decisionOf(req: ContributedRouteRequest, approve: boolean): ApprovalDecision | undefined {
  const body = req.body;
  if (!objectOrAbsent(body)) return undefined;
  if (!approve) return "deny";
  const decision = (body as { decision?: unknown } | undefined)?.decision;
  return decision === "once" || decision === "always" ? decision : undefined;
}

/** The owner's `mode` an approve body carries (D50): none when absent, a message when it is not exactly `"draft"` or `"live"`. */
function ownerModeOf(body: unknown): { readonly mode?: OwnerMode } | { readonly message: string } {
  const raw = (body as { mode?: unknown } | undefined)?.mode;
  if (raw === undefined) return {};
  return isOwnerMode(raw) ? { mode: raw } : { message: 'mode must be "draft" or "live"' };
}

/** The `owner_grant` an approve body carries: none when absent, a message when it is not `{kind, tools}` of a jira or clickup tool list. */
function ownerGrantOf(body: unknown): { readonly grant?: OwnerGrant } | { readonly message: string } {
  const raw = (body as { owner_grant?: unknown } | undefined)?.owner_grant;
  if (raw === undefined) return {};
  const bad = (why: string): { readonly message: string } => ({ message: `owner_grant must be {"kind": "jira" | "clickup" | "slack" | "gmail" | "google_calendar", "tools": ["<tool>", ...]}: ${why}` });
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return bad("it is not an object");
  const keys = Object.keys(raw);
  if (keys.length !== 2 || !keys.includes("kind") || !keys.includes("tools")) return bad("it takes exactly kind and tools");
  const { kind, tools } = raw as { kind: unknown; tools: unknown };
  if (!isMcpKind(kind)) return bad("kind is not an MCP tracker");
  // The settings reader's own rule for a kind's tool list (non-empty, bounded, named), so a tick that passes here is a grant the file can hold.
  const read = parseConnectorsGrant({ [kind]: tools });
  if (!read.ok) return bad(read.message);
  return { grant: { kind, tools: read.grant.mcp[kind] ?? [] } };
}

/** The `answers`, `notes`, typed `other` answers (C5) and Fix selected `findings` (D152) an approve body carries (28o), passed on unchecked; `decideApproval` checks them. */
function answersOf(body: unknown): { readonly answers?: unknown; readonly notes?: unknown; readonly other?: unknown; readonly findings?: unknown } {
  const b = body as { answers?: unknown; notes?: unknown; other?: unknown; findings?: unknown } | undefined;
  return {
    ...(b?.answers === undefined ? {} : { answers: b.answers }),
    ...(b?.notes === undefined ? {} : { notes: b.notes }),
    ...(b?.other === undefined ? {} : { other: b.other }),
    ...(b?.findings === undefined ? {} : { findings: b.findings }),
  };
}

/** D65: an approve or deny of one approval, (D90) a hold or its release, and (D206) help with it or its stop, which the API server refuses to a kernel-started session. */
export function isApprovalDecideWrite(method: string | undefined, path: string): boolean {
  return method === "POST" && /^\/approvals\/[^/]+\/(?:approve|deny|hold|release|help|help\/stop)$/.test(path);
}

/** D90: the owner's hold on a pending question card, or its release. Takes no body. */
function holdRoute(hold: boolean): (req: ContributedRouteRequest) => Promise<ContributedRouteResponse> {
  return async (req) => {
    const id = idOf(req);
    if (id === undefined) return { status: 400, body: { error: "invalid_id" } };
    if (!objectOrAbsent(req.body)) return { status: 400, body: { error: "invalid_body", message: `${hold ? "hold" : "release"} takes no body` } };
    const input = { id, ...(req.caller === undefined ? {} : { client: req.caller.client }) };
    try {
      const row = hold ? holdApproval(req.store, input, req.now()) : liftApprovalHold(req.store, input, req.now());
      return { status: 200, body: { approval: approvalView(req.store, row) } };
    } catch (err) {
      if (!(err instanceof ApprovalError)) throw err;
      if (err.code === "no_such_approval") return { status: 404, body: { error: "no_such_approval" } };
      if (err.code === "approval_not_pending") return { status: 409, body: { error: "approval_not_pending", status: getApproval(req.store, id)?.status ?? null } };
      return { status: 409, body: { error: err.code, message: err.message } };
    }
  };
}

/** D206: "Help me decide" on a pending question card, or its stop. Takes no body. */
function helpRoute(start: boolean): (req: ContributedRouteRequest) => Promise<ContributedRouteResponse> {
  return async (req) => {
    const id = idOf(req);
    if (id === undefined) return { status: 400, body: { error: "invalid_id" } };
    if (!objectOrAbsent(req.body)) return { status: 400, body: { error: "invalid_body", message: "help takes no body" } };
    if (getApproval(req.store, id) === undefined) return { status: 404, body: { error: "no_such_approval" } };
    if (req.sessions === undefined) return { status: 503, body: { error: "sessions_unavailable", message: "this kernel runs no sessions" } };
    const deps = { store: req.store, sessions: req.sessions, now: req.now };
    const r = start ? await startCardCheck(deps, id) : await stopCardCheck(deps, id);
    if (!r.ok) return { status: 409, body: { error: r.error, message: r.message } };
    return { status: 200, body: { help: cardHelpOf(req.store, id, req.now()) ?? null } };
  };
}

function decide(approve: boolean): (req: ContributedRouteRequest) => Promise<ContributedRouteResponse> {
  return async (req) => {
    const id = idOf(req);
    if (id === undefined) return { status: 400, body: { error: "invalid_id" } };
    const decision = decisionOf(req, approve);
    if (decision === undefined) return { status: 400, body: { error: "invalid_body", message: 'approve needs {"decision": "once"} or {"decision": "always"}' } };
    // Only an approve reads an owner_grant; a malformed one decides nothing.
    const owner = approve ? ownerGrantOf(req.body) : {};
    if ("message" in owner) return { status: 400, body: { error: "invalid_body", message: owner.message } };
    // Likewise only an approve reads the owner's mode (D50); a deny reads none.
    const chosen = approve ? ownerModeOf(req.body) : {};
    if ("message" in chosen) return { status: 400, body: { error: "invalid_body", message: chosen.message } };
    // D257: Gmail's own lasting answer, checked against the card by `decideApproval`.
    const always = approve ? (req.body as { gmail_always?: unknown } | undefined)?.gmail_always : undefined;
    if (always !== undefined && always !== true) return { status: 400, body: { error: "invalid_body", message: "gmail_always must be true" } };
    // D169: "Use recommended" is the owner's own answer, taken only when it is exactly the card's one-click recommendation
    // and that still passes D105 and D120's words now (`recommendedClickProblem`); otherwise nothing is decided.
    const recommended = approve && (req.body as { recommended?: unknown } | undefined)?.recommended === true;
    if (recommended) {
      const problem = recommendedClickProblem(req.store, id, answersOf(req.body));
      if (problem !== undefined) return { status: 409, body: { error: "recommendation_refused", message: `Nothing was sent: ${problem}.` } };
    }
    try {
      const input = {
        id,
        decision,
        by: OWNER,
        ...(recommended ? { via: "recommended" as const } : {}),
        // D65: the channel it came in on, recorded on `approval_decided` (a session's request never reaches here).
        ...(req.caller === undefined ? {} : { client: req.caller.client }),
        ...(owner.grant === undefined ? {} : { ownerGrant: owner.grant }),
        ...(chosen.mode === undefined ? {} : { ownerMode: chosen.mode }),
        ...(always === undefined ? {} : { gmailAlways: true as const }),
        // 28o: the owner's answers to a question card, checked by `decideApproval` against the card's own options.
        ...(approve ? answersOf(req.body) : {}),
      };
      return { status: 200, body: { approval: approvalView(req.store, decideApproval(req.store, input, req.now(), req.approvalApplier)) } };
    } catch (err) {
      if (!(err instanceof ApprovalError)) throw err;
      if (err.code === "no_such_approval") return { status: 404, body: { error: "no_such_approval" } };
      if (err.code === "approval_not_pending") return { status: 409, body: { error: "approval_not_pending", status: getApproval(req.store, id)?.status ?? null } };
      if (err.code === "always_not_supported") return { status: 409, body: { error: "always_not_supported", message: err.message } };
      return { status: 400, body: { error: err.code, message: err.message } };
    }
  };
}

async function revoke(req: ContributedRouteRequest): Promise<ContributedRouteResponse> {
  const id = idOf(req);
  if (id === undefined) return { status: 400, body: { error: "invalid_id" } };
  if (!objectOrAbsent(req.body)) return { status: 400, body: { error: "invalid_body", message: "revoke takes no body" } };
  try {
    return { status: 200, body: { grant: revokeGrant(req.store, { id, by: OWNER }, req.now()) } };
  } catch (err) {
    if (!(err instanceof ApprovalError)) throw err;
    if (err.code === "no_such_grant") return { status: 404, body: { error: "no_such_grant" } };
    if (err.code === "grant_revoked") return { status: 409, body: { error: "grant_revoked" } };
    return { status: 400, body: { error: err.code, message: err.message } };
  }
}

export const approvalRoutes: readonly ContributedRoute[] = Object.freeze([
  {
    method: "GET",
    path: "/approvals",
    // D100: a coordinator's copy of a lane question is folded into the lane's pending card (one card for one decision).
    handler: async (req) => {
      const folded = foldedLaneTwins(req.store);
      const shown = listApprovals(req.store, { all: req.query.all === "1" || req.query.all === "true" }).filter((a) => a.status !== "pending" || !folded.has(a.id));
      // D220: a session reads that an email waits, never the email.
      return { status: 200, body: { approvals: withHelp(req.store, req.caller?.client === "session" ? shown.map(withoutEmail) : shown) } };
    },
  },
  { method: "POST", path: "/approvals/:id/approve", handler: decide(true) },
  { method: "POST", path: "/approvals/:id/deny", handler: decide(false) },
  { method: "POST", path: "/approvals/:id/hold", handler: holdRoute(true) },
  { method: "POST", path: "/approvals/:id/release", handler: holdRoute(false) },
  { method: "POST", path: "/approvals/:id/help", handler: helpRoute(true) },
  { method: "POST", path: "/approvals/:id/help/stop", handler: helpRoute(false) },
  {
    method: "GET",
    path: "/approvals/:id/help",
    handler: async (req) => {
      const id = idOf(req);
      return id === undefined ? { status: 400, body: { error: "invalid_id" } } : { status: 200, body: { help: cardHelpOf(req.store, id, req.now()) ?? null } };
    },
  },
  { method: "GET", path: "/approvals/grants", handler: async (req) => ({ status: 200, body: { grants: listGrants(req.store) } }) },
  { method: "POST", path: "/approvals/grants/:id/revoke", handler: revoke },
]);
