// The `gui` feature's `token-limits` part (D327): what the app shows of the token limits, and the owner's presses on them.
// The API server refuses every write here to a kernel-started session (`isTokenLimitWrite`, `403 session_refused`).
//
//   GET  /budget/limits                       {limits, notices, suggestion}
//   PUT  /budget/limits/choice                {scope, key, choice: "tell" | "wait"}
//   POST /budget/limits/notices/:id/ok        the owner has seen it
//   POST /budget/limits/notices/:id/start     "Start now": the number counts anew from here today
//   POST /budget/limits/suggestion            {scope, key, number, suggested, answer: "set" | "keep"}: refused when it is
//                                             no longer what Studio would suggest
//
// Its due work acts on the owner's answer to a stop whose session is gone (`settleStops`).
import type { ContributedRoute, ContributedRouteRequest, ContributedRouteResponse } from "../features/contribution.js";
import { setTokenNumber } from "../agents/number-write.js";
import { clockOf } from "../budget/internal.js";
import { ENOUGH, everyLimit, openSuggestion, recordAnswer, usesOf } from "../budget/limit-suggestions.js";
import { LIMIT_SCOPES, STOP_TIMES, allowedFrom, endedToday, goesOn, nameOf, numberOf, openStop, saveChoice, savedChoice, settleStops, startNow, usedToday } from "../budget/token-limits.js";
import type { LimitChoice, LimitOf, LimitScope } from "../budget/token-limits.js";
import { syncMirror } from "../playbooks/drafts.js";
import { setPlaybookTokenNumber } from "../playbooks/store.js";
import type { Store } from "../store/store.js";
import type { GuiPart } from "./types.js";

const NOTICES_FOR_DAYS = 7;

interface NoticeRow {
  readonly id: number;
  readonly scope: LimitScope;
  readonly key: string;
  readonly day: string;
  readonly limit_tokens: number;
  readonly used: number;
  readonly choice: LimitChoice;
  readonly at: string;
  readonly closed_at: string | null;
}

const refusal = (status: number, error: string, message: string): ContributedRouteResponse => ({ status, body: { error, message } });

/**
 * What is so now, whatever was when the number was reached. `asks`: held at five times, with a card in Approvals.
 * `stopped`: the owner ended that. `waits`: at its number under `wait`. The last two have "Start now".
 */
type NoticeState = "asks" | "stopped" | "waits" | "working" | "over" | "unreported";

function stateOf(store: Store, n: NoticeRow, today: string): NoticeState {
  const stop = openStop(store, n);
  if (n.scope === "browser") {
    if (stop?.day === n.day) return "asks";
    const status = store.prepare<[number], string>("SELECT status FROM browser_tasks WHERE id = ?").pluck().get(Number(n.day.slice(5)));
    return status === "running" ? "working" : status === "done" ? "over" : "unreported";
  }
  if (stop !== undefined) return "asks";
  if (n.day !== today) return "over";
  if (endedToday(store, n, today)) return "stopped";
  const number = numberOf(store, n) ?? null;
  if (number !== null && !goesOn(store, n) && usedToday(store, n, today) >= allowedFrom(store, n, today) + number) return "waits";
  const column = n.scope === "playbook" ? "playbook" : "agent";
  return store.prepare<[string | number], number>(`SELECT 1 FROM sessions WHERE ${column} = ? AND status IN ('starting', 'running') LIMIT 1`).pluck().get(n.scope === "playbook" ? Number(n.key) : n.key) === undefined ? "over" : "working";
}

/** The newest message of each limit, a week back: the open ones, and one put away while "Start now" is still needed. */
function noticesOf(store: Store, now: Date): (NoticeRow & { readonly state: NoticeState })[] {
  const from = new Date(now.getTime() - NOTICES_FOR_DAYS * 24 * 60 * 60_000).toISOString();
  const today = clockOf({ now: () => now }).dayOf(now);
  return store
    .prepare<[string], NoticeRow>("SELECT * FROM token_limit_notices WHERE id IN (SELECT MAX(id) FROM token_limit_notices WHERE at >= ? GROUP BY scope, key) ORDER BY id DESC")
    .all(from)
    .map((n) => ({ ...n, state: stateOf(store, n, today) }))
    .filter((n) => n.closed_at === null || ((n.state === "stopped" || n.state === "waits") && numberOf(store, n) === n.limit_tokens));
}

function noticeView(store: Store, n: NoticeRow & { readonly state: NoticeState }, today: string): Record<string, unknown> {
  const used = n.scope === "browser" ? (store.prepare<[number], number>("SELECT tokens FROM browser_tasks WHERE id = ?").pluck().get(Number(n.day.slice(5))) ?? 0) : usedToday(store, n, n.day);
  return {
    id: n.id, scope: n.scope, key: n.key, name: nameOf(store, n), at: n.at, today: n.scope === "browser" || n.day === today, limit: n.limit_tokens, used: Math.max(n.used, used), choice: n.choice, state: n.state,
    // Whether it starts by itself again: a playbook that is off doesn't.
    on: n.scope !== "playbook" || store.prepare<[number], number>("SELECT 1 FROM playbooks WHERE id = ? AND status = 'enabled' AND trigger_id IS NOT NULL").pluck().get(Number(n.key)) !== undefined,
  };
}

/** The limits, as `scope:key`, that have a message now. */
export const limitsWithMessage = (store: Store, now: Date): ReadonlySet<string> => new Set(noticesOf(store, now).map((n) => `${n.scope}:${n.key}`));

/** For the Dock's badge, on `GET /budget/usage`. */
export function limitMessagesOf(store: Store, now: Date): number {
  return noticesOf(store, now).length + (openSuggestion(store, now) === undefined ? 0 : 1);
}

function list(req: ContributedRouteRequest): Promise<ContributedRouteResponse> {
  const { store } = req;
  const now = req.now();
  const clock = clockOf({ now: req.now });
  const today = clock.dayOf(now);
  const limits = everyLimit(store).map((of) => {
    const number = numberOf(store, of) ?? null;
    return { ...of, name: nameOf(store, of), number, choice: savedChoice(store, of) ?? (number === null ? null : "wait"), stop_at: number !== null && goesOn(store, of) ? number * STOP_TIMES : null, learned: Math.min(ENOUGH, usesOf(store, of, now).count), learns_from: ENOUGH };
  });
  return Promise.resolve({ status: 200, body: { limits, notices: noticesOf(store, now).map((n) => noticeView(store, n, today)), suggestion: openSuggestion(store, now) ?? null } });
}

const isBody = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** The limit a body names, when it exists. */
function limitIn(store: Store, body: unknown): LimitOf | undefined {
  if (!isBody(body) || typeof body.key !== "string" || !(LIMIT_SCOPES as readonly unknown[]).includes(body.scope)) return undefined;
  return everyLimit(store).find((of) => of.scope === body.scope && of.key === body.key);
}

async function choose(req: ContributedRouteRequest): Promise<ContributedRouteResponse> {
  const of = limitIn(req.store, req.body);
  const choice = isBody(req.body) ? req.body.choice : undefined;
  if (choice !== "tell" && choice !== "wait") return refusal(400, "invalid_body", 'the body is {scope, key, choice: "tell" | "wait"}');
  if (of === undefined) return refusal(404, "not_found", "there is no such limit");
  if ((numberOf(req.store, of) ?? null) === null) return refusal(409, "no_number", "that limit has no number yet, so there is nothing to choose");
  const clock = clockOf({ now: req.now });
  saveChoice(req.store, of, choice, req.now().toISOString());
  settleStops(req.store, clock);
  return { status: 200, body: { ...of, choice } };
}

function noticeRoute(start: boolean): (req: ContributedRouteRequest) => Promise<ContributedRouteResponse> {
  return async (req) => {
    const { store } = req;
    const n = store.prepare<[number], NoticeRow>("SELECT * FROM token_limit_notices WHERE id = ?").get(Number(req.params.id));
    if (n === undefined) return refusal(404, "not_found", "there is no such message");
    const clock = clockOf({ now: req.now });
    if (start) {
      if (n.scope === "browser" || n.day !== clock.dayOf(req.now())) return refusal(409, "over", "that day is over, so nothing waits for it");
      startNow(store, clock, n);
    } else store.prepare("UPDATE token_limit_notices SET closed_at = ? WHERE scope = ? AND key = ? AND closed_at IS NULL").run(req.now().toISOString(), n.scope, n.key);
    return { status: 200, body: { id: n.id } };
  };
}

async function answerSuggestion(req: ContributedRouteRequest): Promise<ContributedRouteResponse> {
  const { store } = req;
  const now = req.now();
  const body = req.body;
  if (!isBody(body) || (body.answer !== "set" && body.answer !== "keep")) return refusal(400, "invalid_body", 'the body is {scope, key, number, suggested, answer: "set" | "keep"}');
  const s = openSuggestion(store, now);
  // Only what the owner was shown: a figure that moved since is shown to them first.
  if (s === undefined || s.scope !== body.scope || s.key !== body.key || s.number !== body.number || s.suggested !== body.suggested) return refusal(409, "changed", "this suggestion is no longer up to date; nothing was changed");
  if (body.answer === "keep") {
    recordAnswer(store, s, "keep", now.toISOString());
    return { status: 200, body: { answer: "keep", number: s.number } };
  }
  const problem = s.scope === "playbook" ? setPlaybookTokenNumber(store, Number(s.key), s.suggested, now) : setTokenNumber(store, s.scope, s.key, s.suggested, now);
  if (problem !== undefined) return refusal(409, "not_saved", problem);
  if (s.scope === "playbook") syncMirror(store, Number(s.key));
  recordAnswer(store, s, "set", now.toISOString());
  settleStops(store, clockOf({ now: req.now }));
  return { status: 200, body: { answer: "set", number: s.suggested } };
}

export const tokenLimitRoutes: readonly ContributedRoute[] = Object.freeze([
  { method: "GET", path: "/budget/limits", handler: list },
  { method: "PUT", path: "/budget/limits/choice", handler: choose },
  { method: "POST", path: "/budget/limits/notices/:id/ok", handler: noticeRoute(false) },
  { method: "POST", path: "/budget/limits/notices/:id/start", handler: noticeRoute(true) },
  { method: "POST", path: "/budget/limits/suggestion", handler: answerSuggestion },
]);

export const tokenLimitsPart: GuiPart = Object.freeze({
  name: "token-limits",
  tools: Object.freeze([]),
  routes: tokenLimitRoutes,
  subcommands: Object.freeze([]),
  handlers: Object.freeze({}),
  dueWork: Object.freeze([(ctx) => settleStops(ctx.store, clockOf({ now: ctx.now }))]),
} satisfies GuiPart);
