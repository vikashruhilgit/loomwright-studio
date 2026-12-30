// D136: a page-started `/automate` (Loomwright, Actions, automate, Run; or Start on a plan) is settled from what its
// session did, never from the queueing alone.
//
// A page start closes its cockpit row `done` with `queued: run queue <id>, <manager>'s run` the moment the kernel
// queues the Manager's backlog launch (lq2, D56: `../loomwright/actions.ts` `queuePage`). Nothing ever looked at the
// row again, so a start whose launch was refused, or whose session ended without creating the run, read "done" and
// raised nothing (live, 2026-12-17: cards #224 and #225, sessions 733 and 734. 733 stopped on a metadata-branch
// conflict before intake, and 734's first run-file Write was refused `loomwright_run_state`, the gap D127 fixed. Both
// sessions ended `completed`, and the owner believed the run had started until the third try, #226, session 735).
//
// This due work reads every such `queued:` row and settles it once its launch has an answer:
// - the launch step (`event:<queue>:automate-run`) stored a skip, or the loop failed the launch event: the start failed
//   (`launch_refused`);
// - the launch's session, or a continuation of it (an approval or a reply the owner decided mid-start), recorded the
//   kernel's one first-run-file Write allow (`tool_decision` reason `loomwright_run_file_created`, the only way a run
//   session creates its run file): the run started, and the row's outcome says so (`started: …`), status still `done`;
// - every session of the start has ended (terminal), none created the run file, and nothing is pending (no queued
//   continuation, no pending card of one of its sessions): the start failed. Why, mechanically: a session that did
//   not end `completed` (`session_ended`), a run-file Write the rail refused (`run_file_refused`), or else the
//   coordinator stopped before creating the run (`no_run_file`), with its own words in owner words (D137).
// A failed start moves the row to `failed` (one conditional UPDATE on the `queued:` outcome, so it settles once) with
// one `page_start_settled` event, and raises one owner notification saying why in plain words and what to do next
// (Start again from the plan; or, for a rail refusal, that it is a Studio fault Retry won't fix). A start whose
// session ended more than `NOTICE_WINDOW_MS` before this pass first saw it (a row from before this pass existed, or a
// kernel that was down) is settled without a notification: the card says it, and a stale notice is noise.
//
// Mechanism only (invariant 1): it reads the kernel's own records, decides nothing for the run, and starts nothing.
// Throttled to once per `PAGE_START_SWEEP_MS` per store.
import type { DueWorkFn } from "../features/contribution.js";
import { NO_REF, appendEvent } from "../loop/internal.js";
import { MAX_NOTIFICATION_BODY, recordNotification } from "../notifications/record.js";
import { ENDED_STATUSES } from "../sessions/types.js";
import type { Store } from "../store/index.js";
import { NOTHING_LEFT } from "../loomwright/plan-turn.js";
import { ownerMessage } from "./owner-words.js";
import { AUTOMATE_RUN_KEY, lastSessionMessage } from "./run-sessions.js";

/** The event a settled page start appends. */
export const PAGE_START_SETTLED_EVENT = "page_start_settled";
/** Its notification source. */
export const PAGE_START_SOURCE = "kernel:page-start";
/** The tool decision reason the kernel records when it allows a run's first run-file Write (`../sessions/policy.ts`). */
export const RUN_FILE_CREATED_REASON = "loomwright_run_file_created";
/** The tool decision reason of a refused run-state write. */
export const RUN_STATE_REFUSED_REASON = "loomwright_run_state";
/** At most this often per store. */
export const PAGE_START_SWEEP_MS = 10_000;
/** A failed start whose session ended longer ago than this is settled with no notification. */
export const NOTICE_WINDOW_MS = 60 * 60_000;
/** The most continuations followed from one start (a start that asked more than this is still waiting). */
const MAX_CHAIN = 20;

/** Why a start failed (the outcome's code). */
export type StartFailure = "launch_refused" | "session_ended" | "run_file_refused" | "no_run_file";

/** One start this pass settled. */
export interface SettledStart {
  readonly run: number;
  readonly outcome: "started" | "failed";
  readonly why?: StartFailure;
  readonly session: number | null;
  readonly notified: boolean;
}

/** A launch refusal's code in the owner's words; an unknown one says only that the launch checks refused it. */
const LAUNCH_REFUSALS: Readonly<Record<string, string>> = Object.freeze({
  run_live: "Another run was already working in this project, and Studio runs one at a time per checkout.",
  run_session_live: "Another run session was still working in this project, and Studio runs one at a time per checkout.",
  lock_settling: "An earlier run's lock had not been released yet.",
  manager_not_assigned: "The project's Manager changed before the run's turn came.",
  agent_not_active: "The project's Manager is turned off or archived.",
  workspace_not_saved: "The project's folder is no longer a saved project.",
  manager_scope_too_broad: "The Manager's charter grants more than a Manager may have, so Studio won't run as it.",
  model_unset: "The Manager's settings name no model.",
  parallel_needs_cli_login: "Parallel runs need Loomwright runs on the CLI login (Settings).",
  loomwright_unresolved: "Studio couldn't find a usable Loomwright install.",
  run_state_unreadable: "Studio couldn't read this project's run files.",
  lock_release_failed: "Studio couldn't release a finished run's lock.",
});

/** The code before the first `:` of a stored skip. */
function codeOf(skip: string): string {
  const i = skip.indexOf(":");
  return (i < 0 ? skip : skip.slice(0, i)).trim();
}

/** The status words of a session that ended other than `completed`. */
const ENDED_WORDS: Readonly<Record<string, string>> = Object.freeze({
  failed: "failed",
  "failed:auth": "couldn't sign in",
  stopped: "was stopped",
  abandoned: "was abandoned",
  interrupted: "was cut off when Studio restarted",
});

interface Candidate {
  readonly id: number;
  readonly workspace_id: number;
  readonly outcome: string;
}

/** The sessions of a start: its launch's session, then every continuation of one of them, oldest first. */
function chainOf(store: Store, first: number): number[] {
  const chain = [first];
  const next = store.prepare<[number], number>(
    `SELECT json_extract(w.result_json, '$.session_id') FROM event_queue q JOIN work_steps w ON w.key = 'event:' || q.id || ':automate-run'
      WHERE q.kind = 'message' AND json_valid(q.payload_json) AND json_extract(q.payload_json, '$.${AUTOMATE_RUN_KEY}.kind') = 'continue'
        AND json_extract(q.payload_json, '$.${AUTOMATE_RUN_KEY}.session') = ?
        AND w.status = 'done' AND json_valid(w.result_json) AND json_type(w.result_json, '$.session_id') = 'integer'
      ORDER BY q.id`,
  );
  for (let i = 0; i < chain.length && chain.length < MAX_CHAIN; i++) {
    for (const s of next.pluck().all(chain[i] as number)) if (!chain.includes(s)) chain.push(s);
  }
  return chain;
}

/** Whether the start still has something coming: a live session, a queued continuation, or a pending card of one of its sessions. */
function pending(store: Store, chain: readonly number[]): boolean {
  // A chain cut at its cap may have a later session still going: it is left waiting, never failed (review of #522).
  if (chain.length >= MAX_CHAIN) return true;
  const ids = JSON.stringify(chain);
  // An interrupted session (a kernel restart cut it off) has ended too: nothing reads it as live (D87, `ENDED_STATUSES`).
  const live = store
    .prepare<[string, string], number>("SELECT COUNT(*) FROM sessions WHERE id IN (SELECT value FROM json_each(?)) AND status NOT IN (SELECT value FROM json_each(?))")
    .pluck()
    .get(ids, JSON.stringify(ENDED_STATUSES)) as number;
  if (live > 0) return true;
  const queued = store
    .prepare<[string], number>(
      `SELECT COUNT(*) FROM event_queue WHERE kind = 'message' AND status = 'pending' AND json_valid(payload_json)
        AND json_extract(payload_json, '$.${AUTOMATE_RUN_KEY}.kind') = 'continue' AND json_extract(payload_json, '$.${AUTOMATE_RUN_KEY}.session') IN (SELECT value FROM json_each(?))`,
    )
    .pluck()
    .get(ids) as number;
  if (queued > 0) return true;
  // A Manager-escalation card of a chain session's stop question has no requesting session (`escalation-card.ts`): it is
  // matched by its target, as run-stall's `pendingCardOf` does (review of #522).
  return (
    (store
      .prepare<[string, string], number>(
        `SELECT COUNT(*) FROM approvals WHERE status = 'pending' AND (requesting_session IN (SELECT value FROM json_each(?))
          OR (requesting_session IS NULL AND json_valid(payload_json) AND json_extract(payload_json, '$.target.kind') = 'stop'
            AND json_extract(payload_json, '$.target.session') IN (SELECT value FROM json_each(?))))`,
      )
      .pluck()
      .get(ids, ids) as number) > 0
  );
}

/**
 * Whether any of `chain` has a run-file Write decided `decision` with `reason`: the decision's `run_file` is true, or, on a
 * decision recorded before `run_file` existed, the tool is Write. A refused Edit, Bash command or sidecar write of other run
 * state is not a refused start (review of #522).
 */
function decided(store: Store, chain: readonly number[], reason: string, decision: "allow" | "deny"): boolean {
  return (
    (store
      .prepare<[string, string, string], number>(
        `SELECT COUNT(*) FROM events WHERE kind = 'tool_decision' AND session_id IN (SELECT value FROM json_each(?)) AND json_valid(payload_json)
          AND json_extract(payload_json, '$.reason') = ? AND json_extract(payload_json, '$.decision') = ?
          AND (json_extract(payload_json, '$.run_file') = 1 OR (json_type(payload_json, '$.run_file') IS NULL AND json_extract(payload_json, '$.tool') = 'Write'))`,
      )
      .pluck()
      .get(JSON.stringify(chain), reason, decision) as number) > 0
  );
}

/** What a failed start tells the owner: the title, why in plain words, and the next step. Pure. */
export function failureNotice(why: StartFailure, detail: { readonly refusal?: string; readonly ended?: string; readonly said?: string | null; readonly nothingLeft?: string }): { readonly title: string; readonly body: string; readonly outcome: string } {
  const again = "To try again, use Start on the plan in the project's Runs tab once the cause is dealt with.";
  let reason: string;
  let next = again;
  switch (why) {
    case "launch_refused":
      if (detail.nothingLeft !== undefined) {
        // D293: its items went somewhere else while the run waited its turn.
        reason = detail.nothingLeft;
        next = "There is nothing for you to do.";
        break;
      }
      reason = `Studio didn't launch it. ${detail.refusal ?? "Studio's launch checks refused it."}`;
      break;
    case "session_ended":
      reason = `The run's session ${detail.ended ?? "ended"} before it created the run.`;
      break;
    case "run_file_refused":
      reason = "Studio's safety rail refused the run's first file, so the run never began.";
      next = "This is a Studio fault, not something you can fix in the project, and starting again will likely fail the same way until Studio is fixed. Report it to whoever maintains your Studio.";
      break;
    case "no_run_file":
      reason = "The run's coordinator stopped before it created the run.";
      break;
  }
  const said = detail.said === undefined || detail.said === null || detail.said.trim() === "" ? "" : ownerMessage(detail.said);
  const words = said === "" ? "" : `\n\nWhat the coordinator said, in plain words:\n${said}`;
  const body = `${reason} Nothing was queued or launched.\n${next}${words}`;
  return {
    title: "The run you started did not start",
    body: body.length <= MAX_NOTIFICATION_BODY ? body : `${body.slice(0, MAX_NOTIFICATION_BODY - 1)}…`,
    outcome: `start_failed: ${why}: ${reason}`.slice(0, 500),
  };
}

/** Settle every page start whose launch has an answer (see the header). Returns what it settled. */
export function settlePageStarts(store: Store, now: Date): SettledStart[] {
  const rows = store
    .prepare<[], Candidate>("SELECT id, workspace_id, outcome FROM loomwright_action_runs WHERE action = 'automate' AND status = 'done' AND outcome GLOB 'queued: run queue *' ORDER BY id")
    .all();
  const out: SettledStart[] = [];
  for (const row of rows) {
    const m = /^queued: run queue (\d+)/.exec(row.outcome);
    if (m === null) continue;
    const queueId = Number(m[1]);
    const step = store.prepare<[string], { status: string; result_json: string | null }>("SELECT status, result_json FROM work_steps WHERE key = ?").get(`event:${queueId}:automate-run`);
    const at = now.toISOString();
    if (step === undefined || step.status !== "done" || step.result_json === null) {
      // The loop failed the launch event itself (a bad payload, a throw): nothing will start it.
      const queued = store.prepare<[number], string>("SELECT status FROM event_queue WHERE id = ?").pluck().get(queueId);
      if (queued === "failed") {
        const settled = settle(store, row, "failed", failureNotice("launch_refused", {}), { why: "launch_refused", session: null, skip: "launch_failed" }, at, true, now);
        if (settled !== undefined) out.push(settled);
      }
      continue;
    }
    let result: { session_id?: unknown; skipped?: unknown };
    try {
      result = JSON.parse(step.result_json) as typeof result;
    } catch {
      continue;
    }
    if (typeof result.skipped === "string") {
      const nothing = codeOf(result.skipped) === NOTHING_LEFT ? result.skipped.slice(NOTHING_LEFT.length + 1).trim() : undefined;
      const notice = failureNotice("launch_refused", { ...(nothing === undefined ? {} : { nothingLeft: nothing }), refusal: LAUNCH_REFUSALS[codeOf(result.skipped)] });
      const settled = settle(store, row, "failed", notice, { why: "launch_refused", session: null, skip: codeOf(result.skipped) }, at, true, now);
      if (settled !== undefined) out.push(settled);
      continue;
    }
    if (typeof result.session_id !== "number") continue;
    const first = result.session_id;
    const chain = chainOf(store, first);
    if (decided(store, chain, RUN_FILE_CREATED_REASON, "allow")) {
      const settled = settle(store, row, "started", { outcome: `started: run session ${first} created its run file` }, { session: first }, at, false, now);
      if (settled !== undefined) out.push(settled);
      continue;
    }
    if (pending(store, chain)) continue;
    const last = chain[chain.length - 1] as number;
    const ended = store.prepare<[number], { status: string; ended_at: string | null }>("SELECT status, COALESCE(ended_at, updated_at) AS ended_at FROM sessions WHERE id = ?").get(last);
    if (ended === undefined || !(ENDED_STATUSES as readonly string[]).includes(ended.status)) continue;
    const why: StartFailure = ended.status !== "completed" ? "session_ended" : decided(store, chain, RUN_STATE_REFUSED_REASON, "deny") ? "run_file_refused" : "no_run_file";
    const notice = failureNotice(why, { ended: ENDED_WORDS[ended.status], said: lastSessionMessage(store, last) });
    const endedMs = ended.ended_at === null ? Number.NaN : Date.parse(ended.ended_at);
    const fresh = Number.isFinite(endedMs) && now.getTime() - endedMs <= NOTICE_WINDOW_MS;
    const settled = settle(store, row, "failed", notice, { why, session: last }, at, fresh, now);
    if (settled !== undefined) out.push(settled);
  }
  return out;
}

/** One conditional settle (the row must still read its `queued:` outcome), its event, and (when `notify`) one notification. */
function settle(
  store: Store,
  row: Candidate,
  outcome: "started" | "failed",
  notice: { readonly outcome: string; readonly title?: string; readonly body?: string },
  facts: { readonly why?: StartFailure; readonly session: number | null; readonly skip?: string },
  at: string,
  notify: boolean,
  now: Date,
): SettledStart | undefined {
  return store.transaction(() => {
    const changed = store
      .prepare("UPDATE loomwright_action_runs SET status = ?, outcome = ? WHERE id = ? AND status = 'done' AND outcome = ?")
      .run(outcome === "failed" ? "failed" : "done", notice.outcome, row.id, row.outcome).changes;
    if (changed !== 1) return undefined;
    const notified = notify && notice.title !== undefined && notice.body !== undefined;
    const note = notified ? recordNotification(store, { source: PAGE_START_SOURCE, title: notice.title as string, body: notice.body as string, sessionId: facts.session, about: { project: row.workspace_id } }, now) : undefined;
    appendEvent(
      store,
      PAGE_START_SETTLED_EVENT,
      { ...NO_REF, sessionId: facts.session },
      { run_id: row.id, workspace_id: row.workspace_id, outcome, ...(facts.why === undefined ? {} : { why: facts.why }), ...(facts.skip === undefined ? {} : { skip: facts.skip }), notification_id: note?.id ?? null },
      at,
    );
    return { run: row.id, outcome, ...(facts.why === undefined ? {} : { why: facts.why }), session: facts.session, notified };
  });
}

const lastSweep = new WeakMap<Store, number>();

/** The due work: `settlePageStarts` at most once per `PAGE_START_SWEEP_MS` per store. */
export const pageStartOutcomeDueWork: DueWorkFn = (ctx) => {
  const nowMs = ctx.now().getTime();
  const last = lastSweep.get(ctx.store);
  if (last !== undefined && nowMs - last < PAGE_START_SWEEP_MS && nowMs >= last) return;
  lastSweep.set(ctx.store, nowMs);
  settlePageStarts(ctx.store, ctx.now());
};
