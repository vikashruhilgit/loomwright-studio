// The `gui` feature's `tasks` part (phase 7, item 03): the read routes behind
// the Tasks screen, on the loopback API (bearer token, like every route):
//
//   GET /tasks[?limit=][&before=][&skipped_since=]
//                                   {groups, next_before, skipped}: tasks, playbook
//                                   runs and sessions, newest first, grouped by
//                                   state. With `skipped_since`, a skipped run
//                                   (`skipped_duplicate`, `skipped_not_enabled`)
//                                   is not a card: `skipped` counts those since
//                                   that time instead (`null` without it). The
//                                   rows stay in the store as the audit trail.
//   GET /tasks/:kind/:id            {item, events, runs, sessions, approvals}: one
//                                   card and everything that names it
//
// The routes live in one named array. Mechanism only (invariant 1): every
// card carries its source's own state word, verbatim, and the kernel never
// maps a state to a column (the app does). Every gui route is an owner route
// that needs the API token: none sets `unauthenticated`. A stored string (a
// task title, a run's `item_ref`, an event payload) is untrusted data
// (invariant 3): it is returned as stored, never interpreted.
//
// The `studio` CLI loads it, so it imports only types, the feature seam and
// helpers that load no SDK (`../console/events.js`, `../approvals/store.js`, the
// automate tracker's closed sets and approvals wording, the repo-policy reader,
// the session titles of `../brain/titles.js`, a deferred run's reason from
// `../playbooks/deferral.js`):
// never the Agent SDK, the session manager or `kernel.ts`
// (`kernel/test/feature-seams.test.ts` pins the registry's module graph).
import { approvalView } from "../approvals/store.js";
import { withSessionTitles } from "../brain/titles.js";
import type { ApprovalRow } from "../approvals/store.js";
import { PR_OWNER_KINDS, PR_TRACK_STATES, approvalsWordOf } from "../automate/tracker.js";
import type { PrOwnerKind, PrTrackState } from "../automate/tracker.js";
import { pullUrlOf } from "../automate/routing.js";
import { eventFrameOf } from "../console/events.js";
import type { EventRow } from "../console/events.js";
import type { ContributedRoute, ContributedRouteRequest, ContributedRouteResponse } from "../features/contribution.js";
import { getRepoPolicy } from "../integrations/github/repo-policy.js";
import { deferredReasonOf } from "../playbooks/deferral.js";
import { runWhy } from "../playbooks/run-why.js";
import type { RunFacts } from "../playbooks/run-why.js";
import { GITHUB_CI_STATES, type GitHubCiState } from "../integrations/types.js";
import { positiveIntegerOf } from "./query.js";
import type { Store } from "../store/index.js";
import type { GuiPart } from "./types.js";

/** `GET /tasks`' `limit`: default and ceiling. */
const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 200;

/** A history keeps at most this many events (the newest). */
const MAX_HISTORY_EVENTS = 500;

/** The kinds a card can be, and the `:kind` a history route accepts. Sorted as the board's tie-break sorts them. */
const KINDS = ["playbook_run", "session", "task"] as const;
type BoardKind = (typeof KINDS)[number];

/** One card as the union query reads it: the contract's `TaskBoardItem` up to `updated`, in its field order. */
interface SelectedRow {
  readonly kind: BoardKind;
  readonly id: number;
  readonly title: string | null;
  readonly state: string;
  readonly agent: string | null;
  readonly playbook: number | null;
  readonly item_ref: string | null;
  readonly session: number | null;
  readonly tokens: number | null;
  readonly started: string | null;
  readonly ended: string | null;
  readonly updated: string;
}

/** A selected card with the creator of a task (`withCreators`). */
interface CreatedRow extends SelectedRow {
  readonly creator_agent: string | null;
  readonly creator_session: number | null;
}

/**
 * A ticket's pull request as served (the contract's `TaskTicketPr`, in its field
 * order), every value from the kernel-written `pr_tracks` row.
 */
interface TicketPr {
  readonly ticket: string | null;
  readonly repo: string;
  readonly number: number;
  readonly url: string;
  readonly state: PrTrackState;
  readonly head_sha: string | null;
  readonly approvals: string;
  readonly ci: GitHubCiState | null;
  readonly owner_kind: PrOwnerKind | null;
  readonly merged_by_gate: boolean;
  readonly updated: string;
}

/**
 * One card as served (the contract's `TaskBoardItem`, in its field order): the
 * selected columns, then the creator of a task, then its pull request. Not
 * columns of the union: they are read once per request for the page's tasks
 * (`withCreators`, `withTicketPrs`), `null` for a run and a session.
 */
interface TicketedRow extends CreatedRow {
  readonly ticket_pr: TicketPr | null;
}

/**
 * A served card: a ticketed row, then `auth_recovered_by`. For a `failed:auth`
 * session card, that is the id of the first session that started after it
 * ended and ended `completed`. Such a session proves the auth then in use
 * worked again, so the failure no longer waits on the owner. It is `null`
 * while no such session exists, and for every other card. It is a fact the
 * kernel recorded, not a state: the card keeps its `failed:auth` word.
 */
interface BoardRow extends TicketedRow {
  readonly auth_recovered_by: number | null;
  /**
   * D128: for an `abandoned` session card, why it was settled, from its newest `session_status` event to `abandoned`:
   * the reason (`run_finished`, `dismissed_by_owner`, `abandoned_by_owner`, or whatever a newer kernel writes), who
   * (`kernel` / `owner`) and, for `run_finished`, the run and how the kernel knew it was over. `null` for every other card.
   */
  readonly settled: SessionSettled | null;
}

/** Why an `abandoned` session was settled (`BoardRow.settled`). Every field is the event's own text, or `null`. */
export interface SessionSettled {
  readonly reason: string | null;
  readonly by: string | null;
  readonly run_id: string | null;
  readonly run: string | null;
}

/** The columns every source SELECT answers, in `BoardRow`'s order. */
const TASK_SELECT = `SELECT 'task' AS kind, t.id AS id, t.title AS title,
       t.state AS state,
       t.assignee_agent AS agent, NULL AS playbook, NULL AS item_ref, t.owner_session_id AS session,
       NULL AS tokens, t.created_at AS started, NULL AS ended, t.updated_at AS updated
  FROM tasks t`;

const RUN_SELECT = `SELECT 'playbook_run' AS kind, r.id AS id, p.name AS title, r.status AS state,
       p.owning_agent AS agent, r.playbook AS playbook, r.item_ref AS item_ref, r.session_id AS session,
       r.tokens AS tokens, r.started_at AS started, r.ended_at AS ended, coalesce(r.ended_at, r.started_at) AS updated
  FROM playbook_runs r JOIN playbooks p ON p.id = r.playbook`;

const SESSION_SELECT = `SELECT 'session' AS kind, s.id AS id, NULL AS title, s.status AS state,
       s.agent AS agent, s.playbook AS playbook, NULL AS item_ref, NULL AS session,
       (SELECT sum(b.counted_tokens) FROM budget b WHERE b.session_id = s.id) AS tokens,
       s.started_at AS started, s.ended_at AS ended, s.updated_at AS updated
  FROM sessions s`;

/** The board's sessions: one a task or a playbook run owns is part of that card, not its own. */
const BOARD_SESSION_SELECT = `${SESSION_SELECT}
 WHERE 1 = 1
   AND s.task_id IS NULL AND s.id NOT IN (SELECT owner_session_id FROM tasks WHERE owner_session_id IS NOT NULL)
   AND s.id NOT IN (SELECT session_id FROM playbook_runs WHERE session_id IS NOT NULL)`;

const invalidQuery = (message: string): ContributedRouteResponse => ({ status: 400, body: { error: "invalid_query", message } });

const isKind = (value: string): value is BoardKind => (KINDS as readonly string[]).includes(value);

// ---- The cursor ----------------------------------------------------------------

/** The keyset position of a page's last row. The format is the kernel's own: the app treats it as opaque. */
interface Cursor {
  readonly updated: string;
  readonly kind: BoardKind;
  readonly id: number;
}

/** The cursor naming `row` (the last row of a page), or null for none. */
function cursorOf(row: SelectedRow | undefined): string | null {
  if (row === undefined) return null;
  return Buffer.from(JSON.stringify([row.updated, row.kind, row.id]), "utf8").toString("base64url");
}

/** The cursor `text` names, or undefined when it is not one `cursorOf` wrote. */
function parseCursor(text: string): Cursor | undefined {
  if (text === "" || text.length > 512 || !/^[A-Za-z0-9_-]+$/.test(text)) return undefined;
  let value: unknown;
  try {
    value = JSON.parse(Buffer.from(text, "base64url").toString("utf8"));
  } catch {
    return undefined;
  }
  if (!Array.isArray(value) || value.length !== 3) return undefined;
  const [updated, kind, id] = value as unknown[];
  if (typeof updated !== "string" || typeof kind !== "string" || !isKind(kind)) return undefined;
  if (typeof id !== "number" || !Number.isSafeInteger(id) || id < 1) return undefined;
  return { updated, kind, id };
}

// ---- The creator of a task ---------------------------------------------------------

/**
 * The creators of `rows`' tasks, merged in: `creator_agent` / `creator_session`
 * are the agent / session of the task's FIRST `task_created` event (lowest
 * `events.id`), and `null` for a run, a session, a task with no such event, an
 * event with no session, or a session row that is gone. The store has no index
 * on `events.task_id`, so this is ONE query per request for the page's task ids,
 * never a subquery per row. The creator is a fact about the card only: its
 * session never joins a history's `sessions`, and its events never join the
 * task's history.
 */
function withCreators(store: Store, rows: readonly SelectedRow[]): CreatedRow[] {
  const taskIds = rows.filter((row) => row.kind === "task").map((row) => row.id);
  const creators = new Map<number, { agent: string | null; session: number | null }>();
  if (taskIds.length > 0) {
    const found = store
      .prepare<[string], { task_id: number; session_id: number | null; agent: string | null }>(
        `SELECT e.task_id AS task_id, e.session_id AS session_id, s.agent AS agent
           FROM events e LEFT JOIN sessions s ON s.id = e.session_id
          WHERE e.id IN (SELECT min(id) FROM events
                          WHERE kind = 'task_created' AND task_id IN (SELECT value FROM json_each(?))
                          GROUP BY task_id)`,
      )
      .all(JSON.stringify(taskIds));
    for (const row of found) creators.set(row.task_id, { agent: row.agent, session: row.session_id });
  }
  return rows.map((row) => {
    const creator = row.kind === "task" ? creators.get(row.id) : undefined;
    return { ...row, creator_agent: creator?.agent ?? null, creator_session: creator?.session ?? null };
  });
}

// ---- The pull request of a ticket ---------------------------------------------------

/** One `pr_tracks` row as the card reads it. */
interface TrackRead {
  readonly repo: string;
  readonly number: number;
  readonly head_sha: string | null;
  readonly state: string;
  readonly ticket_ref: string | null;
  readonly approvals: number;
  readonly required: number | null;
  readonly ci_state: string | null;
  readonly owner_kind: string | null;
  readonly merged_by_gate: number;
  readonly updated: string;
}

const keyOf = (repo: string, number: number): string => `${repo.toLowerCase()}#${number}`;

/**
 * The `[repo, number]` a task's `links_json.pr` names, or undefined. `links_json`
 * is agent-writable (invariant 3): it is parsed defensively and only LOCATES a
 * `pr_tracks` row, never supplies a value.
 */
function namedPr(linksJson: string | null): [string, number] | undefined {
  if (linksJson === null) return undefined;
  let links: unknown;
  try {
    links = JSON.parse(linksJson);
  } catch {
    return undefined;
  }
  if (typeof links !== "object" || links === null) return undefined;
  const pr = (links as Record<string, unknown>)["pr"];
  if (typeof pr !== "object" || pr === null) return undefined;
  const { repo, number } = pr as Record<string, unknown>;
  if (typeof repo !== "string" || typeof number !== "number" || !Number.isSafeInteger(number)) return undefined;
  return [repo, number];
}

/**
 * Merges in each task's `ticket_pr`: the `pr_tracks` row its `links_json.pr`
 * names, served as the contract's `TaskTicketPr`. `null` for a run, a session, a
 * task whose links name no tracked PR (an untracked PR the agent wrote is not
 * served), and a row whose state is outside the closed set (an owner kind or CI state outside its set reads `null`). Every
 * value is the kernel-written row's (the approvals word is the repo policy's
 * wording over the row's counts). Two queries per request for the page's tasks,
 * never one per row.
 */
function withTicketPrs(store: Store, rows: readonly CreatedRow[]): TicketedRow[] {
  const taskIds = rows.filter((row) => row.kind === "task").map((row) => row.id);
  const named = new Map<number, [string, number]>();
  if (taskIds.length > 0) {
    const links = store
      .prepare<[string], { id: number; links_json: string | null }>("SELECT id, links_json FROM tasks WHERE id IN (SELECT value FROM json_each(?))")
      .all(JSON.stringify(taskIds));
    for (const { id, links_json } of links) {
      const at = namedPr(links_json);
      if (at !== undefined) named.set(id, at);
    }
  }
  const tracks = new Map<string, TrackRead>();
  if (named.size > 0) {
    const pairs = JSON.stringify([...named.values()]);
    const found = store
      .prepare<[string], TrackRead>(
        `SELECT p.repo AS repo, p.number AS number, p.head_sha AS head_sha, p.state AS state, p.ticket_ref AS ticket_ref, p.approvals AS approvals,
                p.required AS required, p.ci_state AS ci_state, p.owner_kind AS owner_kind, p.merged_by_gate AS merged_by_gate, p.updated AS updated
           FROM pr_tracks p
          WHERE EXISTS (SELECT 1 FROM json_each(?) j
                         WHERE lower(json_extract(j.value, '$[0]')) = lower(p.repo) AND json_extract(j.value, '$[1]') = p.number)`,
      )
      .all(pairs);
    for (const track of found) tracks.set(keyOf(track.repo, track.number), track);
  }
  const policies = new Map<string, ReturnType<typeof getRepoPolicy>>();
  return rows.map((row) => {
    const at = row.kind === "task" ? named.get(row.id) : undefined;
    const track = at === undefined ? undefined : tracks.get(keyOf(at[0], at[1]));
    if (track === undefined) return { ...row, ticket_pr: null };
    const state = (PR_TRACK_STATES as readonly string[]).includes(track.state) ? (track.state as PrTrackState) : undefined;
    if (state === undefined) return { ...row, ticket_pr: null };
    const owner = (PR_OWNER_KINDS as readonly string[]).includes(track.owner_kind ?? "") ? (track.owner_kind as PrOwnerKind) : null;
    const ci = (GITHUB_CI_STATES as readonly string[]).includes(track.ci_state ?? "") ? (track.ci_state as GitHubCiState) : null;
    let policy = policies.get(track.repo.toLowerCase());
    if (policy === undefined) {
      policy = getRepoPolicy(store, track.repo);
      policies.set(track.repo.toLowerCase(), policy);
    }
    const ticket_pr: TicketPr = {
      ticket: track.ticket_ref,
      repo: track.repo,
      number: track.number,
      url: pullUrlOf(track.repo, track.number),
      state,
      head_sha: track.head_sha,
      approvals: approvalsWordOf(policy.kind, track.approvals, track.required),
      ci,
      owner_kind: owner,
      merged_by_gate: track.merged_by_gate === 1,
      updated: track.updated,
    };
    return { ...row, ticket_pr };
  });
}

// ---- A failed auth that worked again --------------------------------------------------

/**
 * Merges in `auth_recovered_by` (see `BoardRow`). One query per request for
 * the page's `failed:auth` session cards, never one per row. A session that
 * started before the failure ended, or that has not ended `completed`, proves
 * nothing about the auth and is never named.
 */
function withAuthRecovery(store: Store, rows: readonly TicketedRow[]): BoardRow[] {
  const failed = rows.filter((row) => row.kind === "session" && row.state === "failed:auth" && row.ended !== null).map((row) => [row.id, row.ended]);
  const recovered = new Map<number, number>();
  if (failed.length > 0) {
    const found = store
      .prepare<[string], { id: number; by: number | null }>(
        `SELECT json_extract(j.value, '$[0]') AS id,
                (SELECT min(s.id) FROM sessions s
                  WHERE s.status = 'completed' AND s.started_at > json_extract(j.value, '$[1]')) AS by
           FROM json_each(?) j`,
      )
      .all(JSON.stringify(failed));
    for (const { id, by } of found) if (by !== null) recovered.set(id, by);
  }
  return rows.map((row) => ({ ...row, auth_recovered_by: row.kind === "session" ? (recovered.get(row.id) ?? null) : null, settled: null }));
}

// ---- A settled session ----------------------------------------------------------------

/** Merges in `settled` (see `BoardRow`). One query per request for the page's `abandoned` session cards. */
function withSettled(store: Store, rows: readonly BoardRow[]): BoardRow[] {
  const ids = rows.filter((row) => row.kind === "session" && row.state === "abandoned").map((row) => row.id);
  if (ids.length === 0) return [...rows];
  const found = store
    .prepare<[string], { session_id: number; payload_json: string | null }>(
      `SELECT e.session_id AS session_id, e.payload_json AS payload_json FROM events e
        WHERE e.id IN (SELECT max(x.id) FROM events x
                        WHERE x.kind = 'session_status' AND x.session_id IN (SELECT value FROM json_each(?))
                          AND json_valid(x.payload_json) AND json_extract(x.payload_json, '$.to') = 'abandoned'
                        GROUP BY x.session_id)`,
    )
    .all(JSON.stringify(ids));
  const text = (v: unknown): string | null => (typeof v === "string" && v !== "" ? v : null);
  const settled = new Map<number, SessionSettled>();
  for (const row of found) {
    const p = JSON.parse(row.payload_json ?? "{}") as Record<string, unknown>;
    settled.set(row.session_id, { reason: text(p.reason), by: text(p.by), run_id: text(p.run_id), run: text(p.run) });
  }
  return rows.map((row) => (row.kind === "session" && row.state === "abandoned" ? { ...row, settled: settled.get(row.id) ?? null } : row));
}

/** The cards `rows` are, as served: each with its creator, its ticket's pull request, for a failed auth the session that worked after it, and for an abandoned session why. */
const boardRows = (store: Store, rows: readonly SelectedRow[]): BoardRow[] => withSettled(store, withAuthRecovery(store, withTicketPrs(store, withCreators(store, rows))));

// ---- Skipped runs ------------------------------------------------------------------------

/** The run statuses that start nothing: a poll or a fire that found its work already done, or its playbook off. */
const SKIPPED_RUN_STATUSES = ["skipped_duplicate", "skipped_not_enabled"] as const;

/** A `skipped_since`: exactly the form the store writes (`Date#toISOString`), so it compares as text with stored times. */
function sinceOf(raw: string): string | undefined {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(raw)) return undefined;
  const at = new Date(raw);
  return !Number.isNaN(at.getTime()) && at.toISOString() === raw ? raw : undefined;
}

/** The skipped runs since `since` (by when each ended, else started), counted per status that has any. */
function skippedSince(store: Store, since: string): { since: string; count: number; by_status: Record<string, number> } {
  const found = store
    .prepare<[string], { status: string; n: number }>(
      `SELECT status, count(*) AS n FROM playbook_runs
        WHERE status IN (${SKIPPED_RUN_STATUSES.map((status) => `'${status}'`).join(", ")})
          AND coalesce(ended_at, started_at) >= ?
        GROUP BY status ORDER BY status`,
    )
    .all(since);
  const by_status: Record<string, number> = {};
  let count = 0;
  for (const { status, n } of found) {
    by_status[status] = n;
    count += n;
  }
  return { since, count, by_status };
}

// ---- GET /tasks ----------------------------------------------------------------

/** `GET /tasks`: validate the query, read one page of the union, group it by state. */
function listHandler(req: ContributedRouteRequest): Promise<ContributedRouteResponse> {
  const { limit: rawLimit, before: rawBefore, skipped_since: rawSince } = req.query;
  let limit = DEFAULT_LIMIT;
  if (rawLimit !== undefined) {
    const n = positiveIntegerOf(rawLimit);
    if (n === undefined || n > MAX_LIMIT) return Promise.resolve(invalidQuery(`limit must be an integer from 1 to ${MAX_LIMIT}`));
    limit = n;
  }
  let cursor: Cursor | undefined;
  if (rawBefore !== undefined) {
    cursor = parseCursor(rawBefore);
    if (cursor === undefined) return Promise.resolve(invalidQuery("before must be a cursor from next_before"));
  }
  let since: string | undefined;
  if (rawSince !== undefined) {
    since = sinceOf(rawSince);
    if (since === undefined) return Promise.resolve(invalidQuery("skipped_since must be a time as Date#toISOString writes it"));
  }
  const skippedList = SKIPPED_RUN_STATUSES.map((status) => `'${status}'`).join(", ");
  // With `skipped_since`, a skipped run is not a card: it is counted instead (below).
  const runs = since === undefined ? RUN_SELECT : `${RUN_SELECT} WHERE r.status NOT IN (${skippedList})`;
  // The keyset for `updated DESC, kind ASC, id DESC`: the rows after the cursor's.
  const after = cursor === undefined ? "" : "WHERE updated < ? OR (updated = ? AND kind > ?) OR (updated = ? AND kind = ? AND id < ?)";
  const rows = req.store
    .prepare<unknown[], SelectedRow>(
      `SELECT * FROM (
         ${TASK_SELECT}
         UNION ALL
         ${runs}
         UNION ALL
         ${BOARD_SESSION_SELECT}
       ) ${after}
       ORDER BY updated DESC, kind, id DESC LIMIT ${limit + 1}`,
    )
    .all(...(cursor === undefined ? [] : [cursor.updated, cursor.updated, cursor.kind, cursor.updated, cursor.kind, cursor.id]));
  const selected = rows.slice(0, limit);
  const page = boardRows(req.store, selected);
  // Rows are already newest first; a state's group opens where its first row appears.
  const byState = new Map<string, BoardRow[]>();
  const groups: { state: string; items: BoardRow[] }[] = [];
  for (const row of page) {
    let items = byState.get(row.state);
    if (items === undefined) {
      items = [];
      byState.set(row.state, items);
      const group = { state: row.state, items };
      groups.push(group);
    }
    items.push(row);
  }
  return Promise.resolve({
    status: 200,
    body: {
      groups,
      next_before: rows.length > limit ? cursorOf(selected[selected.length - 1]) : null,
      skipped: since === undefined ? null : skippedSince(req.store, since),
    },
  });
}

// ---- GET /tasks/:kind/:id --------------------------------------------------------

/** A session as the contract's `SessionSummary` (the same columns `GET /sessions` reads; `withSessionTitles` adds `title` last). */
const SESSION_SUMMARY = `SELECT s.id AS id, s.agent AS agent, s.status AS status, s.model AS model,
       s.started_at AS started, s.ended_at AS ended,
       (SELECT sum(b.counted_tokens) FROM budget b WHERE b.session_id = s.id) AS tokens,
       s.cwd AS cwd, s.playbook AS playbook
  FROM sessions s`;

/** A run as the contract's `PlaybookRun`, in its field order, then its `result_json` (read for `runView`, never served). */
const RUN_VIEW = `SELECT r.id AS id, r.playbook AS playbook, r.version AS version, r.kind AS kind, r.status AS status,
       r.item_ref AS item_ref, r.item_revision AS item_revision, r.tokens AS tokens, r.session_id AS session,
       r.started_at AS started, r.ended_at AS ended, r.result_json AS result_json
  FROM playbook_runs r`;

/** A `RUN_VIEW` row as served: `result_json` dropped; a `deferred` run (28d) adds only its `deferred_reason`, and one that failed, parked or waits its `why` and `again` (D313). */
function runView(store: Store, row: Record<string, unknown> & RunFacts): Record<string, unknown> {
  const { result_json: resultJson, ...run } = row;
  const reason = deferredReasonOf(row.status, resultJson);
  return { ...run, ...(reason === undefined ? {} : { deferred_reason: reason }), ...runWhy(store, row) };
}

const APPROVAL_COLUMNS = "id, requesting_agent, requesting_session, action, payload_json, requested_at, status, decision, decided_by, decided_at, playbook";

/**
 * `GET /tasks/:kind/:id`: the card (owned or not), its sessions (a task's own
 * and its owner session, a run's session, or the session itself), the events
 * that name the item or one of its sessions (oldest first, the newest
 * `MAX_HISTORY_EVENTS`, never `session_output_appended`: the log shows output),
 * its playbook runs (a run's own row, or its sessions' runs), and the approvals
 * whose `requesting_session` is one of its sessions, pending first. An approval
 * named only by playbook is left out: a playbook spans many runs.
 */
function historyHandler(req: ContributedRouteRequest): Promise<ContributedRouteResponse> {
  const kind = req.params["kind"] ?? "";
  if (!isKind(kind)) return Promise.resolve({ status: 400, body: { error: "invalid_kind", message: `kind must be one of ${KINDS.join(", ")}` } });
  const id = positiveIntegerOf(req.params["id"] ?? "");
  if (id === undefined) return Promise.resolve({ status: 400, body: { error: "invalid_id", message: "id must be a positive integer" } });

  const { store } = req;
  const source = kind === "task" ? TASK_SELECT : kind === "playbook_run" ? RUN_SELECT : SESSION_SELECT;
  const alias = kind === "task" ? "t" : kind === "playbook_run" ? "r" : "s";
  const selectedItem = store.prepare<[number], SelectedRow>(`${source} WHERE ${alias}.id = ?`).get(id);
  if (selectedItem === undefined) return Promise.resolve({ status: 404, body: { error: "not_found" } });
  const item = boardRows(store, [selectedItem])[0];

  const sessionRows =
    kind === "task"
      ? store
          .prepare<[number, number], Record<string, unknown> & { id: number }>(
            `${SESSION_SUMMARY} WHERE s.task_id = ? OR s.id = (SELECT owner_session_id FROM tasks WHERE id = ?) ORDER BY s.id DESC`,
          )
          .all(id, id)
      : kind === "playbook_run"
        ? store
            .prepare<[number], Record<string, unknown> & { id: number }>(`${SESSION_SUMMARY} WHERE s.id = (SELECT session_id FROM playbook_runs WHERE id = ?)`)
            .all(id)
        : store.prepare<[number], Record<string, unknown> & { id: number }>(`${SESSION_SUMMARY} WHERE s.id = ?`).all(id);
  // `title` last, as `GET /sessions` adds it: the one derivation (`../brain/titles.ts`), never a SQL copy.
  const sessions = withSessionTitles(store, sessionRows);
  // The ids go in as one JSON array, so a task with many sessions never hits the bound-variable limit.
  const sessionIds = JSON.stringify(sessions.map((s) => s.id));

  const events = store
    .prepare<[number | null, string, number], EventRow>(
      `SELECT id, at, kind, session_id, task_id, payload_json FROM events
        WHERE (task_id = ? OR session_id IN (SELECT value FROM json_each(?)))
          AND kind <> 'session_output_appended'
        ORDER BY id DESC LIMIT ?`,
    )
    .all(kind === "task" ? id : null, sessionIds, MAX_HISTORY_EVENTS)
    .reverse()
    .map(eventFrameOf);

  type RunViewRow = Record<string, unknown> & RunFacts;
  const runs = (
    kind === "playbook_run"
      ? store.prepare<[number], RunViewRow>(`${RUN_VIEW} WHERE r.id = ?`).all(id)
      : store.prepare<[string], RunViewRow>(`${RUN_VIEW} WHERE r.session_id IN (SELECT value FROM json_each(?)) ORDER BY r.id DESC`).all(sessionIds)
  ).map((row) => runView(store, row));

  const approvals = store
    .prepare<[string], ApprovalRow>(
      `SELECT ${APPROVAL_COLUMNS} FROM approvals
        WHERE requesting_session IN (SELECT value FROM json_each(?))
        ORDER BY status = 'pending' DESC, id DESC`,
    )
    .all(sessionIds)
    .map((row) => approvalView(store, row));

  return Promise.resolve({ status: 200, body: { item, events, runs, sessions, approvals } });
}

export const tasksRoutes: readonly ContributedRoute[] = Object.freeze([
  { method: "GET", path: "/tasks", handler: listHandler },
  { method: "GET", path: "/tasks/:kind/:id", handler: historyHandler },
] satisfies ContributedRoute[]);

export const tasksPart: GuiPart = Object.freeze({
  name: "tasks",
  tools: Object.freeze([]),
  routes: tasksRoutes,
  subcommands: Object.freeze([]),
  handlers: Object.freeze({}),
  dueWork: Object.freeze([]),
});
