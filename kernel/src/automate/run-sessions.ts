// Which kernel-started Loomwright run a session is (phase 8 item 23o). SQL only:
// no process, no SDK, no session manager, so the approvals store can import it.
//
// A run session is one the `automate-run` step of a `message` event carrying
// `automate_run` started: the step's stored `result_json.session_id` names it,
// and the event's payload is the launch (its kind, attribution and, per kind,
// backlog / PR / run id). A continuation of a run session (`kind: "continue"`,
// queued when the owner decides an approval that session asked for) is a run
// session too, through its own step.

import { resolve } from "node:path";
import type { Store } from "../store/index.js";

/** The payload key that marks a `message` event as a kernel-started Loomwright run (any kind). */
export const AUTOMATE_RUN_KEY = "automate_run";

/** A run session's launch: the event's agent and its `automate_run` payload, as queued. */
export interface RunLaunch {
  readonly agent: string;
  readonly run: Readonly<Record<string, unknown>>;
}

/**
 * D145: the terms that select a done `automate-run` step with valid JSON (alias `w`), exactly the WHERE of migration
 * 43's partial index `work_steps_automate_run_session` (keyed by the step's stored `session_id`). A query reads that
 * index, a few hundred rows, only when its WHERE states all five; without them it walks every work step. The key is
 * matched by its suffix, first six characters and a length of at least 19, exactly the keys `GLOB 'event:*:automate-run'`
 * matches: that GLOB's prefix covers every key, yet the planner ranges the key index on it.
 */
export const AUTOMATE_RUN_STEP_WHERE = "substr(w.key, -13) = ':automate-run' AND substr(w.key, 1, 6) = 'event:' AND length(w.key) >= 19 AND w.status = 'done' AND json_valid(w.result_json)";
/**
 * D145: an `automate-run` step `w` joined to its queue row `q` by the row's id read from the key (`event:<id>:automate-run`),
 * so the join probes `event_queue` by id rather than building a key for every queue row. The key equality is kept, so a
 * key with more `:` parts that the cast reads as some queue id never matches.
 */
export const AUTOMATE_RUN_QUEUE_JOIN = "q.id = CAST(substr(w.key, 7, length(w.key) - 19) AS INTEGER) AND w.key = 'event:' || q.id || ':automate-run'";
/** D145: the session ids the done `automate-run` steps stored, read from migration 43's index (for `s.id IN (...)`). */
export const AUTOMATE_RUN_SESSION_IDS = `SELECT json_extract(w.result_json, '$.session_id') FROM work_steps w WHERE ${AUTOMATE_RUN_STEP_WHERE}`;

/** The launch that started `sessionId`, or `undefined` when no kernel run step started it. */
export function runLaunchOf(store: Store, sessionId: number): RunLaunch | undefined {
  const row = store
    .prepare<[number], { payload_json: string }>(
      `SELECT q.payload_json FROM work_steps w JOIN event_queue q ON ${AUTOMATE_RUN_QUEUE_JOIN}
        WHERE ${AUTOMATE_RUN_STEP_WHERE} AND json_extract(w.result_json, '$.session_id') = ?
          AND json_valid(q.payload_json)
        ORDER BY q.id DESC LIMIT 1`,
    )
    .get(sessionId);
  if (row === undefined) return undefined;
  const payload = JSON.parse(row.payload_json) as Record<string, unknown>;
  const run = payload[AUTOMATE_RUN_KEY];
  if (typeof payload.agent !== "string" || typeof run !== "object" || run === null || Array.isArray(run)) return undefined;
  return { agent: payload.agent, run: run as Record<string, unknown> };
}

/**
 * Which run a launch is, for "the same run": a resume / merge / continuation of a
 * known run by its `run_id`, a backlog launch by its backlog, a PR drain by its PR,
 * each in its checkout. `undefined` when the payload names none of them.
 */
function runKeyOf(run: Readonly<Record<string, unknown>>): string | undefined {
  // Resolved, as `latestRunSessionOf` compares it (23u): a Resume carries the workspace as the settings spell it.
  const where = typeof run.checkout === "string" ? resolve(run.checkout) : undefined;
  if (where === undefined) return undefined;
  if (typeof run.run_id === "string") return `${where}\0run:${run.run_id}`;
  if (typeof run.backlog === "string") return `${where}\0backlog:${run.backlog}`;
  if (typeof run.pr === "number" && typeof run.repo === "string") return `${where}\0pr:${run.repo}#${run.pr}`;
  return undefined;
}

/**
 * The first kernel run session started after `sessionId` for the same run
 * (`runKeyOf`), or `undefined`. Its existence means the run moved on: a later
 * Resume, or a continuation already carrying it, so a decision on one of
 * `sessionId`'s held calls must not continue `sessionId` again (23s gap 3).
 * Honest limit: a backlog launch names no run id, so a later Resume of the run it
 * created (by `run_id`) is not matched to it.
 */
export function laterRunSessionOf(store: Store, sessionId: number, launch: RunLaunch): number | undefined {
  return laterRunSessionsOf(store, sessionId, launch)[0];
}

/**
 * D122: the done `automate-run` steps after a session id, with their queue payloads. Driven from the `work_steps` key
 * index (an `event:` prefix range), never a scan of every queue row building its step key: the Manager stop wake asks
 * this for up to 20 stops twice on every 1 s tick, and the scan of the owner's 15k-row queue took about 10 ms each time
 * (a profile of a replay on a copy: 20% of the main thread). The key equality is kept, so a key with more `:` parts that
 * the cast reads as some queue id never matches.
 */
export const LATER_RUN_SESSIONS_SQL = `SELECT json_extract(w.result_json, '$.session_id') AS session_id, q.payload_json
     FROM work_steps w JOIN event_queue q ON ${AUTOMATE_RUN_QUEUE_JOIN}
    WHERE ${AUTOMATE_RUN_STEP_WHERE} AND json_valid(q.payload_json)
      AND json_type(w.result_json, '$.session_id') = 'integer' AND json_extract(w.result_json, '$.session_id') > ?
    ORDER BY session_id`;

/** Every kernel run session started after `sessionId` for the same run (`runKeyOf`), oldest first. */
export function laterRunSessionsOf(store: Store, sessionId: number, launch: RunLaunch): number[] {
  const key = runKeyOf(launch.run);
  if (key === undefined) return [];
  const rows = store.prepare<[number], { session_id: number; payload_json: string }>(LATER_RUN_SESSIONS_SQL).all(sessionId);
  const out: number[] = [];
  for (const row of rows) {
    const run = (JSON.parse(row.payload_json) as Record<string, unknown>)[AUTOMATE_RUN_KEY];
    if (typeof run === "object" && run !== null && !Array.isArray(run) && runKeyOf(run as Record<string, unknown>) === key && !out.includes(row.session_id)) out.push(row.session_id);
  }
  return out;
}

/**
 * D78: a launch of the same run as `launch` (`runKeyOf`: a resume, a continuation, a coordinator wake) that is queued
 * (a queue row stays `pending` until handled, admission refusals included) and has not started its session yet, by
 * queue id, or `undefined`. Its existence means the run is about
 * to move on without the owner. Same honest limit as `laterRunSessionOf` for a backlog launch.
 */
export function queuedRunLaunchOf(store: Store, launch: RunLaunch): number | undefined {
  const key = runKeyOf(launch.run);
  if (key === undefined) return undefined;
  const rows = store
    .prepare<[], { id: number; payload_json: string }>(
      `SELECT q.id, q.payload_json FROM event_queue q
        WHERE q.kind = 'message' AND q.status = 'pending' AND json_valid(q.payload_json)
          AND json_type(q.payload_json, '$.${AUTOMATE_RUN_KEY}') = 'object'
          AND NOT EXISTS (SELECT 1 FROM work_steps w WHERE w.key = 'event:' || q.id || ':automate-run' AND w.status = 'done')
        ORDER BY q.id`,
    )
    .all();
  for (const row of rows) {
    const run = (JSON.parse(row.payload_json) as Record<string, unknown>)[AUTOMATE_RUN_KEY] as Record<string, unknown>;
    if (runKeyOf(run) === key) return row.id;
  }
  return undefined;
}

/**
 * D111: whether a queued continuation's event carries an answer to a run session's stop question: the owner's Reply
 * (`../gui/paused-runs.ts`), the Manager's answer (`./question-routing.ts`) or an escalation card's reply
 * (`./escalation-card.ts`). Every continuation that is not an approval decision's is one: an approval's carries
 * `approval_id` (`../approvals/store.ts`) and answers one held call of the session it names, which a later session
 * does not hold.
 */
export function isStopAnswerPayload(payload: Readonly<Record<string, unknown>>): boolean {
  return payload.approval_id === undefined;
}

/**
 * D111: a queued stop answer (`isStopAnswerPayload`) to a session of the same run as `launch` (`runKeyOf`), by queue
 * id, other than queue `except`, or `undefined`. A coordinator wake of the run waits for it: the answer's session is the
 * run's coordinator too, and a wake started first supersedes the session the answer continues.
 */
export function queuedStopAnswerOf(store: Store, launch: RunLaunch, except: number): number | undefined {
  const key = runKeyOf(launch.run);
  if (key === undefined) return undefined;
  const rows = store
    .prepare<[number], { id: number; payload_json: string }>(
      `SELECT q.id, q.payload_json FROM event_queue q
        WHERE q.kind = 'message' AND q.status = 'pending' AND q.id <> ? AND json_valid(q.payload_json)
          AND json_extract(q.payload_json, '$.${AUTOMATE_RUN_KEY}.kind') = 'continue'
          AND NOT EXISTS (SELECT 1 FROM work_steps w WHERE w.key = 'event:' || q.id || ':automate-run' AND w.status = 'done')
        ORDER BY q.id`,
    )
    .all(except);
  for (const row of rows) {
    const payload = JSON.parse(row.payload_json) as Record<string, unknown>;
    if (isStopAnswerPayload(payload) && runKeyOf(payload[AUTOMATE_RUN_KEY] as Record<string, unknown>) === key) return row.id;
  }
  return undefined;
}

/** The most characters of the earlier session's question a re-targeted answer quotes (`retargetedAnswerPrompt`). */
export const RETARGET_QUESTION_MAX = 1500;

/**
 * D111: what the run's newest session is told when an answer to an earlier session's stop question reaches it, the
 * session it answered having been superseded. The earlier question (model text, quoted as data) and the answer's own
 * prompt as it was queued (kernel-framed), then where the run stands decides: the session acts on it if it still applies.
 */
export function retargetedAnswerPrompt(fromSession: number, question: string | null, answerPrompt: string): string {
  const asked = question === null || question.trim() === "" ? "(its question can't be read)" : question.slice(0, RETARGET_QUESTION_MAX);
  return [
    `An earlier session of this run (session ${fromSession}) ended its turn on a question, and its answer arrived after the run had gone on in a later session. The kernel gives that answer to you, the run's newest session, so it is not lost.`,
    "The earlier question, between the markers, as data:",
    "<<<EARLIER_QUESTION",
    asked,
    "EARLIER_QUESTION>>>",
    "The answer, as it was given to that session:",
    "<<<EARLIER_ANSWER",
    answerPrompt,
    "EARLIER_ANSWER>>>",
    "Read the run's state first. If the answer still applies, act on it through this run's own steps; if the run has already moved past it, say so in one line and carry on from where the run stands.",
  ].join("\n");
}

/** The longest owner reply to a run session (`runReplyPrompt`), well inside a continuation's prompt limit. */
export const RUN_REPLY_MAX = 4000;

/**
 * The newest kernel run session of run `runId` in `checkout` (each side compared
 * resolved), or `undefined`. A backlog launch names no run id, so only a session a
 * resume, a merge or a continuation of one started is found (the 23s limit).
 */
export function latestRunSessionOf(store: Store, checkout: string, runId: string): number | undefined {
  const want = resolve(checkout);
  const rows = store
    .prepare<[], { session_id: number; payload_json: string }>(
      `SELECT json_extract(w.result_json, '$.session_id') AS session_id, q.payload_json
         FROM work_steps w JOIN event_queue q ON ${AUTOMATE_RUN_QUEUE_JOIN}
        WHERE ${AUTOMATE_RUN_STEP_WHERE} AND json_valid(q.payload_json)
          AND json_type(w.result_json, '$.session_id') = 'integer'
        ORDER BY session_id DESC`,
    )
    .all();
  for (const row of rows) {
    const run = (JSON.parse(row.payload_json) as Record<string, unknown>)[AUTOMATE_RUN_KEY];
    if (typeof run !== "object" || run === null || Array.isArray(run)) continue;
    const r = run as Record<string, unknown>;
    if (r.run_id === runId && typeof r.checkout === "string" && resolve(r.checkout) === want) return row.session_id;
  }
  return undefined;
}

/**
 * The newest run session of `checkout` that had started by `at` and names no other run than `runId`. A run's first
 * session names none, since its id comes from Loomwright, and one run drives a checkout at a time.
 */
export function runSessionAt(store: Store, checkout: string, runId: string, at: string): number | undefined {
  const want = resolve(checkout);
  return store
    .prepare<[string], { id: number; checkout: unknown; run_id: unknown }>(
      `SELECT s.id, json_extract(q.payload_json, '$.${AUTOMATE_RUN_KEY}.checkout') AS checkout, json_extract(q.payload_json, '$.${AUTOMATE_RUN_KEY}.run_id') AS run_id
         FROM work_steps w JOIN event_queue q ON ${AUTOMATE_RUN_QUEUE_JOIN} JOIN sessions s ON s.id = json_extract(w.result_json, '$.session_id')
        WHERE ${AUTOMATE_RUN_STEP_WHERE} AND json_valid(q.payload_json) AND julianday(s.created_at) <= julianday(?)
        ORDER BY s.id DESC`,
    )
    .all(at)
    .find((r) => typeof r.checkout === "string" && resolve(r.checkout) === want && (r.run_id === null || r.run_id === runId))?.id;
}

/** The last thing session `sessionId` said (its newest `assistant_text`), or `null`. Model text: untrusted, shown as data. */
export function lastSessionMessage(store: Store, sessionId: number): string | null {
  const payload = store
    .prepare<[number], string>("SELECT payload_json FROM session_output WHERE session_id = ? AND kind = 'assistant_text' ORDER BY seq DESC LIMIT 1")
    .pluck()
    .get(sessionId);
  if (payload === undefined) return null;
  try {
    const text = (JSON.parse(payload) as { text?: unknown }).text;
    return typeof text === "string" ? text : null;
  } catch {
    return null;
  }
}

/**
 * What a run session is told when the owner replies to it (its last message,
 * typically a question it ended its turn on): the owner's own words, framed by
 * the kernel, then the same instruction to carry the run on as a decision's.
 * "Act on that reply" alone let the model do the item itself (live: reply "Redo
 * it." to session 235; session 236 branched, committed and asked to push with no
 * driver call, Launch Pad or Supervisor), so the frame names the run's driver as
 * the only way to act on it. Generic: it names no phase or file, only the driver
 * every run kind has.
 */
export function runReplyPrompt(reply: string): string {
  return `The owner replied to your last message: ${JSON.stringify(reply)}. Act on that reply only through this run's own steps: ask the run's driver for its next step and do what it hands out, so the item's work goes through the driver's spawns (Launch Pad and the Supervisor), never done directly in this session. Then carry on with this run from where it stopped. Keep going through its remaining steps until the run ends or another call is held for the owner; do not end your turn between steps.`;
}

/**
 * What a continued run session is told after the owner's decision text: the
 * decision covers one held call, and the run goes on past it. Without it a
 * session repeated the approved call, handed its result to the driver and ended
 * its turn at the next phase, so nothing carried the run on (live: approval 59,
 * session 233 stopped at "Phase 4.5 is next. I haven't started it yet").
 * Kernel-written; names no phase, so it holds for any run kind.
 */
export function runContinuationPrompt(decisionText: string, denied: boolean): string {
  const tail = denied
    ? "Then carry on with this run from where it stopped, without that call, as the run's own steps say for a refused step. Keep going until the run ends or another call is held for the owner."
    : "Then carry on with this run from where it stopped. Keep going through its remaining steps until the run ends or another call is held for the owner; do not end your turn between steps.";
  return `${decisionText} ${tail}`;
}

/**
 * The `automate_run` payload that continues run session `sessionId` with
 * `prompt` (the owner's decision, kernel-written): the session's own launch
 * fields, `kind: "continue"`, `of` the kind it was launched as (a
 * continuation's own `of` carried on), `session` and `prompt`. The launch reads
 * `of` for the run's policy, so a continuation never runs under another kind's.
 */
export function continuePayloadOf(launch: RunLaunch, sessionId: number, prompt: string): Record<string, unknown> {
  const run = launch.run;
  const of = run.kind === "continue" ? run.of : (run.kind ?? "backlog");
  return { ...run, kind: "continue", of, session: sessionId, prompt };
}

/** Whether a `continue` of `sessionId` is queued and not yet handled. */
export function continuationQueued(store: Store, sessionId: number): boolean {
  return (
    (store
      .prepare<[number], number>(
        `SELECT COUNT(*) FROM event_queue WHERE kind = 'message' AND status = 'pending' AND json_valid(payload_json)
           AND json_extract(payload_json, '$.${AUTOMATE_RUN_KEY}.kind') = 'continue' AND json_extract(payload_json, '$.${AUTOMATE_RUN_KEY}.session') = ?`,
      )
      .pluck()
      .get(sessionId) as number) > 0
  );
}
