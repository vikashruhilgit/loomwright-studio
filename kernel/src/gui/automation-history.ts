// The History of Automations (D326): every time a trigger fired or missed, newest first, each with what came of it.
//
//   GET /automations/history[?before=&limit=&state=&trigger=&q=]  {rows, newest, next_before}
//   GET /automations/history/:id                                  {row}: one, with everything it started
//
// It reads only what is stored already, and guesses nothing. A fire's event names the queue entry it made (a poll's one
// `poll_item_queued` per item, written just before it in the same transaction), and that entry's own step names the run
// or the session it became. A fire from before those were stored has no such name: `state` is then `unknown`.
//
// A result isn't stored with the fire, so a filtered page looks at no more than `MAX_LOOKED` fires at a time: it may
// come back short, or empty, with a `next_before` to go on from. That keeps one request from holding the event loop.
//
// `newest` and `next_before` are the two ends of what a page looked at, so a reader can tell whether two pages meet.
//
// Stored text (names, items, errors) is untrusted data, passed through as data.
import type { ContributedRoute, ContributedRouteRequest, ContributedRouteResponse } from "../features/contribution.js";
import { hasEnded } from "../sessions/types.js";
import type { Store } from "../store/store.js";
import { RUN_COLUMNS, runOf } from "./playbook-history.js";
import type { RunRow } from "./playbook-history.js";

const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 200;
const MAX_LOOKED = 1_000;
const MAX_QUERY = 200;

export const HISTORY_STATES = Object.freeze(["running", "waiting", "failed", "done", "missed", "unknown"] as const);
export type HistoryState = (typeof HISTORY_STATES)[number];

const ID = /^[1-9]\d{0,15}$/;
function idOf(raw: string | undefined): number | undefined {
  if (raw === undefined || !ID.test(raw)) return undefined;
  const n = Number(raw);
  return Number.isSafeInteger(n) ? n : undefined;
}

interface FireRow {
  readonly id: number;
  readonly at: string;
  readonly kind: "trigger_fired" | "trigger_missed";
  readonly payload_json: string | null;
}

type Payload = Readonly<Record<string, unknown>>;

function objectOf(json: string | null | undefined): Payload | undefined {
  if (json === null || json === undefined) return undefined;
  try {
    const parsed: unknown = JSON.parse(json);
    return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed) ? (parsed as Payload) : undefined;
  } catch {
    return undefined;
  }
}
const text = (v: unknown): string | null => (typeof v === "string" ? v : null);
const count = (v: unknown): number | undefined => (typeof v === "number" && Number.isSafeInteger(v) && v >= 0 ? v : undefined);

/** One thing a fire made: its run (with what happened to it), its session, or the queue entry that hasn't become either. */
type Made =
  | { readonly kind: "run"; readonly state: HistoryState; readonly run: RunRow }
  | { readonly kind: "session"; readonly state: HistoryState; readonly session: number; readonly status: string }
  | { readonly kind: "queued"; readonly state: HistoryState; readonly error: string | null };

function runState(run: RunRow): HistoryState {
  // A run with no free place yet is `running` with why it waits in its result.
  if (run.status === "running") return typeof objectOf(run.result_json)?.parked === "string" ? "waiting" : "running";
  if (run.status === "failed") return "failed";
  // Parked: it did nothing, and is looked at again. Deferred: it said itself that it isn't finished.
  return run.status === "parked" || run.status === "deferred" ? "waiting" : "done";
}

function sessionState(status: string): HistoryState {
  if (status === "completed" || status === "stopped") return "done";
  return hasEnded(status) ? "failed" : "running";
}

function madeOf(store: Store, queueId: number): Made {
  const step = store.prepare<[string], string | null>("SELECT result_json FROM work_steps WHERE key = ? AND status = 'done'").pluck();
  const runId = count(objectOf(step.get(`event:${queueId}:playbook-run`))?.run_id);
  const run = runId === undefined ? undefined : store.prepare<[number], RunRow>(`SELECT ${RUN_COLUMNS} FROM playbook_runs WHERE id = ?`).get(runId);
  if (run !== undefined) return { kind: "run", state: runState(run), run };
  const sessionId = count(objectOf(step.get(`event:${queueId}:start-session`))?.session_id);
  const status = sessionId === undefined ? undefined : store.prepare<[number], string>("SELECT status FROM sessions WHERE id = ?").pluck().get(sessionId);
  if (sessionId !== undefined && status !== undefined) return { kind: "session", state: sessionState(status), session: sessionId, status };
  const queued = store.prepare<[number], { status: string; last_error: string | null }>("SELECT status, last_error FROM event_queue WHERE id = ?").get(queueId);
  const state: HistoryState = queued?.status === "pending" ? "waiting" : queued?.status === "failed" ? "failed" : "unknown";
  return { kind: "queued", state, error: queued?.status === "failed" ? queued.last_error : null };
}

/** The queue entries of a fire, or undefined when it doesn't say. */
function queueIdsOf(store: Store, row: FireRow, p: Payload): readonly number[] | undefined {
  const one = count(p.queue_id);
  if (one !== undefined) return [one];
  const items = count(p.items);
  if (items === undefined) return undefined;
  if (items === 0) return [];
  return store
    .prepare<[number, number], string>("SELECT payload_json FROM events WHERE kind = 'poll_item_queued' AND id < ? ORDER BY id DESC LIMIT ?")
    .pluck()
    .all(row.id, items)
    .map(objectOf)
    .flatMap((item) => (item?.trigger_id === p.trigger_id && typeof item?.queue_id === "number" ? [item.queue_id] : []))
    .reverse();
}

/** The most telling of several: something still going, then something wrong. */
function stateOf(row: FireRow, p: Payload, made: readonly Made[] | undefined): HistoryState {
  if (row.kind === "trigger_missed") return "missed";
  if (p.action === "notify") return "done";
  if (made === undefined) return "unknown";
  return (["running", "failed", "waiting", "unknown"] as const).find((s) => made.some((m) => m.state === s)) ?? "done";
}

interface Names {
  readonly playbook: { readonly id: number; readonly slug: string; readonly name: string } | null;
  readonly name: string;
}

/** What fired, by the name it has now: a trigger or a playbook that is gone keeps what its event says. */
function namesOf(store: Store, p: Payload): Names {
  const trigger = typeof p.trigger_id === "number" ? store.prepare<[number], { playbook: string | null; action_payload: string | null }>("SELECT playbook, action_payload FROM triggers WHERE id = ?").get(p.trigger_id) : undefined;
  const slug = text(p.playbook) ?? trigger?.playbook ?? null;
  const playbook = slug === null ? undefined : store.prepare<[string], { id: number; slug: string; name: string }>("SELECT id, slug, name FROM playbooks WHERE slug = ?").get(slug);
  const own = [playbook?.name, trigger?.action_payload, slug].find((n) => typeof n === "string" && n.trim() !== "");
  return { playbook: playbook ?? null, name: own ?? "" };
}

/** `all`: everything it started, with why a run failed; else the first of them, for the list. */
function rowOf(store: Store, row: FireRow, p: Payload, names: Names, made: readonly Made[] | undefined, all: boolean) {
  const listed = (all ? made : made?.slice(0, 1)) ?? [];
  return {
    id: row.id,
    kind: row.kind,
    at: row.at,
    trigger_id: typeof p.trigger_id === "number" ? p.trigger_id : null,
    scheduled_at: text(p.scheduled_at),
    reason: row.kind === "trigger_missed" ? text(p.reason) : null,
    action: text(p.action),
    name: names.name,
    playbook: names.playbook,
    state: stateOf(row, p, made),
    /** How many things it started; `null` when it doesn't say. */
    count: made?.length ?? null,
    started: listed.map((m) =>
      m.kind === "run" ? { kind: m.kind, state: m.state, run: runOf(store, m.run) } : m.kind === "session" ? { kind: m.kind, state: m.state, session: m.session, status: m.status } : { kind: m.kind, state: m.state, error: m.error },
    ),
  };
}

function matches(q: string, names: Names, p: Payload, made: readonly Made[] | undefined): boolean {
  const words = [names.name, names.playbook?.slug, text(p.reason), ...(made ?? []).map((m) => (m.kind === "run" ? m.run.item_ref : null))];
  return words.some((w) => typeof w === "string" && w.toLowerCase().includes(q));
}

/** Up to `limit` fires older than `before`, newest first. One read per kind, each along its index, then put together. */
function firesBefore(store: Store, before: number, limit: number, trigger: number | undefined): FireRow[] {
  const of = trigger === undefined ? "" : "AND CASE WHEN json_valid(payload_json) THEN json_extract(payload_json, '$.trigger_id') END = ?";
  const read = store.prepare<unknown[], FireRow>(`SELECT id, at, kind, payload_json FROM events WHERE kind = ? AND id < ? ${of} ORDER BY id DESC LIMIT ?`);
  const args = trigger === undefined ? [before, limit] : [before, trigger, limit];
  return [...read.all("trigger_fired", ...args), ...read.all("trigger_missed", ...args)].sort((a, b) => b.id - a.id).slice(0, limit);
}

const invalid = (message: string): ContributedRouteResponse => ({ status: 400, body: { error: "invalid_query", message } });

function history(req: ContributedRouteRequest): Promise<ContributedRouteResponse> {
  const { store, query } = req;
  const before = query.before === undefined ? Number.MAX_SAFE_INTEGER : idOf(query.before);
  if (before === undefined) return Promise.resolve(invalid("before is the next_before of a previous page"));
  const asked = query.limit === undefined ? DEFAULT_LIMIT : idOf(query.limit);
  if (asked === undefined) return Promise.resolve(invalid("limit is a whole number from 1 to 200"));
  const limit = Math.min(asked, MAX_LIMIT);
  const trigger = query.trigger === undefined ? undefined : idOf(query.trigger);
  if (query.trigger !== undefined && trigger === undefined) return Promise.resolve(invalid("trigger is a trigger's id"));
  const state = query.state;
  if (state !== undefined && !(HISTORY_STATES as readonly string[]).includes(state)) return Promise.resolve(invalid(`state is one of ${HISTORY_STATES.join(", ")}`));
  const q = (query.q ?? "").trim().toLowerCase();
  if (q.length > MAX_QUERY) return Promise.resolve(invalid(`q is at most ${MAX_QUERY} characters`));

  const looks = state === undefined && q === "" ? limit : MAX_LOOKED;
  // One past the last says whether there are older ones.
  const fires = firesBefore(store, before, looks + 1, trigger);
  const rows: ReturnType<typeof rowOf>[] = [];
  let looked = 0;
  for (const fire of fires.slice(0, looks)) {
    if (rows.length === limit) break;
    looked += 1;
    const p = objectOf(fire.payload_json);
    if (p === undefined) continue;
    // The cheap half of the filter first: a fire of the other kind needs no look at what it made.
    if (state !== undefined && (state === "missed") !== (fire.kind === "trigger_missed")) continue;
    const ids = fire.kind === "trigger_fired" ? queueIdsOf(store, fire, p) : [];
    const made = ids?.map((id) => madeOf(store, id));
    if (state !== undefined && stateOf(fire, p, made) !== state) continue;
    const names = namesOf(store, p);
    if (q !== "" && !matches(q, names, p, made)) continue;
    rows.push(rowOf(store, fire, p, names, made, false));
  }
  const last = fires[looked - 1];
  return Promise.resolve({ status: 200, body: { rows, newest: fires[0]?.id ?? null, next_before: fires.length > looked && last !== undefined ? String(last.id) : null } });
}

function one(req: ContributedRouteRequest): Promise<ContributedRouteResponse> {
  const id = idOf(req.params.id);
  if (id === undefined) return Promise.resolve({ status: 400, body: { error: "invalid_id" } });
  const fire = req.store.prepare<[number], FireRow>("SELECT id, at, kind, payload_json FROM events WHERE id = ? AND kind IN ('trigger_fired', 'trigger_missed')").get(id);
  const p = objectOf(fire?.payload_json);
  if (fire === undefined || p === undefined) return Promise.resolve({ status: 404, body: { error: "not_found" } });
  const ids = fire.kind === "trigger_fired" ? queueIdsOf(req.store, fire, p) : [];
  return Promise.resolve({ status: 200, body: { row: rowOf(req.store, fire, p, namesOf(req.store, p), ids?.map((q) => madeOf(req.store, q)), true) } });
}

export const automationHistoryRoutes: readonly ContributedRoute[] = Object.freeze([
  { method: "GET", path: "/automations/history", handler: history },
  { method: "GET", path: "/automations/history/:id", handler: one },
]);
