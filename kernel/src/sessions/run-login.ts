// D102: a Loomwright run session that fails `failed:auth` on the `cli-login` run provider (D60) raises ONE owner card,
// holds the kernel's later wakes on that provider, and retries the stalled runs on the owner's yes.
//
// Live case, run automate-2026-12-09-005520, 2026-12-16 02:21Z (owner's store, read only; events 126551–126587). A
// `lane-wait` step ended and the kernel woke coordinator 651 on `cli-login`, as D60 intends. 651 failed at once:
// "Failed to authenticate: OAuth session expired and could not be refreshed" (`failed:auth`). Two minutes later the
// next step end found the coordinator failed and settled `told_owner` with a card titled "Run step ended: …", the cause
// last in its body (`coordinator_failed:auth`). The Manager (on the API key) was woken for 651's stop and did nothing,
// and nothing would ever retry. At 02:28Z the CLI's own `claude auth status` still read `loggedIn: true`,
// `authMethod: "claude.ai"` and a `loginExpiresAt` four weeks ahead: the stored login was valid while the isolated
// session (no user settings, `settingSources: []`) could not refresh its expired access token. So the CLI has no
// read that tells an expired run login from a good one without spending tokens or reading the token, which Studio
// never does (invariant 6, D29). The kernel therefore cannot notice the login working again by a probe; it asks.
//
// Mechanism only (invariant 1). A run session is a `failed:auth` session on `cli-login` (`isRunLoginFailure`). Each pass:
// - `noticeRunLoginFailures`: every such session not yet recorded gets one `run_login_expired` event. While no card is
//   pending, the first one raises the card (`RUN_LOGIN_CARD_SOURCE`) and one notification naming the cause and the one
//   thing only the owner can do: open Terminal and sign in to Claude again. Later failures while it is pending join it
//   (`card: "pending"`): one card per expiry, never one per step or session. A session that is no longer its run's
//   newest is recorded `superseded` and raises nothing (a later session of the run already ran).
// - While the card is pending, `wakeBlock` answers `run_login_expired` for any run whose coordinator ran on `cli-login`
//   (`runLoginHold`), so no coordinator is woken to fail the same way; a run step's end settles `held` silently (the card
//   is the notice) and is retried with the card.
// - `settleRunLoginCards`: a yes (Retry) queues one coordinator wake of each open linked run the card covers (its
//   coordinator failed on the login, or a step end was held under the card) unless a launch of it is already queued; a
//   no (Leave it) lifts the hold and wakes nothing. A run session on `cli-login` that started after the card and ended
//   `completed` (the owner resumed a run by hand once signed in) proves the login works: the card is withdrawn and the
//   same retry is made. Once per card (`run_login_settled`).
// Studio never offers a sign-in flow (invariant 6) and never moves Loomwright work to Studio's API key (D60): the
// card tells the owner where to sign in, and that is all. Lifecycle stays the kernel's (invariant 2).

import { RUN_LOGIN_CARD_SOURCE, requestApproval } from "../approvals/store.js";
import { PARALLEL_AUTH_PROVIDER as CLI_LOGIN_ID } from "../automate/run-flags.js";
import { latestRunSessionOf, runLaunchOf } from "../automate/run-sessions.js";
import { appendEvent } from "../loop/internal.js";
import { requestWake } from "../loomwright/wake-supervisor.js";
import { openLaneRuns } from "../loomwright/lane-watch.js";
import type { LaneRunRow } from "../loomwright/lane-watch.js";
import { recordNotification } from "../notifications/record.js";
import { resolvedPath } from "../protected-paths.js";
import type { Store } from "../store/store.js";

export { RUN_LOGIN_CARD_SOURCE };

/** One run session's `failed:auth` on `cli-login`, recorded: `{session, run_id, checkout, lane_run, approval_id, card}`. */
export const RUN_LOGIN_EXPIRED_EVENT = "run_login_expired";
/** A run-login card's decision acted on, or the card withdrawn: `{approval_id, outcome, runs}`. Once per card. */
export const RUN_LOGIN_SETTLED_EVENT = "run_login_settled";
/** The notification source of a run-login card. */
export const RUN_LOGIN_SOURCE = "kernel:run-login";
/** The `wakeBlock` reason while a run-login card is pending, and the `why` of a step end held under it. */
export const RUN_LOGIN_BLOCK = "run_login_expired";
/** The `by` of the coordinator wake the card's retry queues. */
export const RUN_LOGIN_WAKE_BY = "run_login_card";

/** Whether session `id` ended `failed:auth` on the `cli-login` run provider. Reads only. */
export function isRunLoginFailure(store: Store, id: number): boolean {
  const row = store.prepare<[number], { status: string; auth_provider: string | null }>("SELECT status, auth_provider FROM sessions WHERE id = ?").get(id);
  return row !== undefined && row.status === "failed:auth" && row.auth_provider === CLI_LOGIN_ID;
}

/** The pending run-login card, if any: its approval id and when it was asked. Reads only. */
export function pendingRunLoginCard(store: Store): { readonly id: number; readonly requested_at: string } | undefined {
  return store
    .prepare<[string], { id: number; requested_at: string }>(
      "SELECT id, requested_at FROM approvals WHERE status = 'pending' AND requesting_session IS NULL AND json_valid(payload_json) AND json_extract(payload_json, '$.source') = ? ORDER BY id LIMIT 1",
    )
    .get(RUN_LOGIN_CARD_SOURCE);
}

/** The pending card that holds a wake of `run` (its coordinator ran on `cli-login`), or `undefined`. Reads only. */
export function runLoginHold(store: Store, run: Pick<LaneRunRow, "coordinator_session">): number | undefined {
  const card = pendingRunLoginCard(store);
  if (card === undefined) return undefined;
  const provider = store.prepare<[number], string | null>("SELECT auth_provider FROM sessions WHERE id = ?").pluck().get(run.coordinator_session);
  return provider === CLI_LOGIN_ID ? card.id : undefined;
}

/** The card's display: the cause, the one owner step, what Retry and Leave it do. Pure. */
export function runLoginDisplay(session: number, runId: string | null, error: string | null): string {
  return [
    "Loomwright runs' sign-in on this Mac has expired.",
    `Loomwright work runs on this Mac's own Claude login (not Studio's API key), and ${runId === null ? `session ${session}` : `run ${runId}'s session ${session}`} could not sign in with it${error === null ? "" : `: "${error}"`}.`,
    "The kernel has stopped waking Loomwright runs on that login, so each one doesn't fail the same way.",
    "What only you can do: open Terminal on this Mac, run `claude`, and sign in again if it asks (type /login). Studio can't sign in for you, and it won't switch Loomwright work to Studio's API key.",
    "Approve (Retry): once you have signed in, the kernel resumes each run it held.",
    "Deny (Leave it): the runs stay where they are, on the Tasks page; resume them there when you're ready.",
  ].join("\n");
}

/** Session `id`'s last words: the CLI's auth error line, when it left one. Reads only. */
function errorLineOf(store: Store, id: number): string | null {
  const text = store
    .prepare<[number], string | null>("SELECT json_extract(payload_json, '$.text') FROM session_output WHERE session_id = ? AND kind = 'assistant_text' AND json_valid(payload_json) ORDER BY seq DESC LIMIT 1")
    .pluck()
    .get(id);
  return typeof text === "string" && text.trim() !== "" ? text.trim().split("\n")[0]?.slice(0, 300) ?? null : null;
}

/** What `noticeRunLoginFailures` did for one session. */
export interface RunLoginNotice {
  readonly session: number;
  readonly approval_id: number | null;
  readonly card: "raised" | "pending" | "superseded";
}

/** Record each `failed:auth` run session on `cli-login` not yet recorded, raising one card while none is pending. */
export function noticeRunLoginFailures(store: Store, now: Date): RunLoginNotice[] {
  const ids = store
    .prepare<[string, string], number>(
      `SELECT s.id FROM sessions s WHERE s.status = 'failed:auth' AND s.auth_provider = ?
         AND NOT EXISTS (SELECT 1 FROM events e WHERE e.kind = ? AND json_valid(e.payload_json) AND json_extract(e.payload_json, '$.session') = s.id)
       ORDER BY s.id`,
    )
    .pluck()
    .all(CLI_LOGIN_ID, RUN_LOGIN_EXPIRED_EVENT);
  const out: RunLoginNotice[] = [];
  const at = now.toISOString();
  for (const id of ids) {
    store.transaction(() => {
      const launch = runLaunchOf(store, id);
      const runId = typeof launch?.run.run_id === "string" ? launch.run.run_id : null;
      const checkout = typeof launch?.run.checkout === "string" ? launch.run.checkout : null;
      const laneRun = runId === null || checkout === null ? undefined : openLaneRuns(store).find((r) => r.parent_run_id === runId && resolvedPath(r.checkout) === resolvedPath(checkout));
      const newest = runId === null || checkout === null ? id : Math.max(id, latestRunSessionOf(store, checkout, runId) ?? 0, laneRun?.coordinator_session ?? 0);
      let notice: RunLoginNotice;
      if (newest !== id) notice = { session: id, approval_id: null, card: "superseded" };
      else {
        const pending = pendingRunLoginCard(store);
        if (pending !== undefined) notice = { session: id, approval_id: pending.id, card: "pending" };
        else {
          const error = errorLineOf(store, id);
          const agent = store.prepare<[number], string | null>("SELECT agent FROM sessions WHERE id = ?").pluck().get(id) ?? launch?.agent ?? null;
          const card = requestApproval(
            store,
            {
              agent,
              sessionId: null,
              action: "Loomwright runs' sign-in on this Mac has expired: sign in to Claude again in Terminal, then Retry",
              payload: { source: RUN_LOGIN_CARD_SOURCE, provider: CLI_LOGIN_ID, session: id, run_id: runId, checkout, lane_run: laneRun?.id ?? null, error },
              source: "tool",
              notify: false,
              display: runLoginDisplay(id, runId, error),
            },
            now,
          );
          recordNotification(
            store,
            {
              source: RUN_LOGIN_SOURCE,
              title: "Loomwright runs' sign-in on this Mac has expired",
              body: `${runId === null ? `Session ${id}` : `Run ${runId}'s session ${id}`} couldn't sign in with this Mac's Claude login. Open Terminal, run claude and sign in again if it asks, then press Retry on card ${card.id} in Approvals. Until then the kernel holds Loomwright runs on that login.`,
              sessionId: id,
              about: { card: card.id },
            },
            now,
          );
          notice = { session: id, approval_id: card.id, card: "raised" };
        }
      }
      appendEvent(store, RUN_LOGIN_EXPIRED_EVENT, { sessionId: id, taskId: null }, { session: id, run_id: runId, checkout, lane_run: laneRun?.id ?? null, approval_id: notice.approval_id, card: notice.card }, at);
      out.push(notice);
    });
  }
  return out;
}

/** One run the card's retry acted on. */
interface RetryOutcome {
  readonly lane_run: number;
  readonly parent_run_id: string;
  readonly outcome: "woke" | "joined" | "not_woken";
  readonly queue_id?: number;
}

/** Whether `run` is the card's to retry: its newest session failed on the login, or a step end of it was held under the card. */
function coveredBy(store: Store, run: LaneRunRow, approvalId: number): boolean {
  const newest = Math.max(run.coordinator_session, latestRunSessionOf(store, run.checkout, run.parent_run_id) ?? 0);
  if (isRunLoginFailure(store, newest)) return true;
  const held = store
    .prepare<[number, string], number>(
      "SELECT 1 FROM events WHERE kind = 'run_step_settled' AND json_valid(payload_json) AND json_extract(payload_json, '$.settled') = 'held' AND json_extract(payload_json, '$.approval_id') = ? AND json_extract(payload_json, '$.run_id') = ? LIMIT 1",
    )
    .pluck()
    .get(approvalId, run.parent_run_id);
  return held !== undefined;
}

/** Queue one coordinator wake of each open linked run the card covers. Call inside a transaction. */
function retryRuns(store: Store, approvalId: number, now: Date): RetryOutcome[] {
  const out: RetryOutcome[] = [];
  for (const run of openLaneRuns(store)) {
    if (!coveredBy(store, run, approvalId)) continue;
    // D124: through the supervisor (joined to a queued launch, or one wake that says why).
    const w = requestWake(store, run, { owner: "run_login_card", transition: `card ${approvalId}`, reasons: [`the run login works again or the owner chose Retry on card #${approvalId}`], now, extra: { approval_id: approvalId } });
    if (w.woke) out.push({ lane_run: run.id, parent_run_id: run.parent_run_id, outcome: "woke", queue_id: w.queue_id });
    else if (w.why === "joined") out.push({ lane_run: run.id, parent_run_id: run.parent_run_id, outcome: "joined", queue_id: w.queue_id });
    else out.push({ lane_run: run.id, parent_run_id: run.parent_run_id, outcome: "not_woken" });
  }
  return out;
}

/** A run session on `cli-login` that started after `since` and ended `completed`: the login works again. Reads only. */
function loginWorkedSince(store: Store, since: string): number | undefined {
  return store
    .prepare<[string, string], number>("SELECT id FROM sessions WHERE auth_provider = ? AND status = 'completed' AND started_at > ? ORDER BY id LIMIT 1")
    .pluck()
    .get(CLI_LOGIN_ID, since);
}

/**
 * Act on each run-login card not yet settled: a yes retries the runs it covers, a no leaves them, and a pending one is
 * withdrawn (and retried) once a run session on the login has completed since it was asked. Answers the settlements.
 */
export function settleRunLoginCards(store: Store, now: Date): { readonly approval_id: number; readonly outcome: string }[] {
  const rows = store
    .prepare<[string, string], { id: number; status: string; action: string; decided_by: string | null; requested_at: string }>(
      `SELECT a.id, a.status, a.action, a.decided_by, a.requested_at FROM approvals a WHERE a.requesting_session IS NULL AND json_valid(a.payload_json)
         AND json_extract(a.payload_json, '$.source') = ?
         AND NOT EXISTS (SELECT 1 FROM events e WHERE e.kind = ? AND json_valid(e.payload_json) AND json_extract(e.payload_json, '$.approval_id') = a.id) ORDER BY a.id`,
    )
    .all(RUN_LOGIN_CARD_SOURCE, RUN_LOGIN_SETTLED_EVENT);
  const out: { approval_id: number; outcome: string }[] = [];
  const at = now.toISOString();
  for (const row of rows) {
    store.transaction(() => {
      let outcome: string;
      let runs: RetryOutcome[] = [];
      let worked: number | undefined;
      if (row.status === "pending") {
        worked = loginWorkedSince(store, row.requested_at);
        if (worked === undefined) return;
        if (store.prepare("UPDATE approvals SET status = 'denied', decision = 'deny', decided_by = 'kernel', decided_at = ? WHERE id = ? AND status = 'pending'").run(at, row.id).changes !== 1) return;
        appendEvent(store, "approval_decided", { sessionId: null, taskId: null }, { id: row.id, decision: "deny", by: "kernel", action: row.action, withdrawn_question: `run_login_works: session ${worked} completed` }, at);
        outcome = "login_works";
        runs = retryRuns(store, row.id, now);
      } else if (row.status === "approved") {
        outcome = "retried";
        runs = retryRuns(store, row.id, now);
      } else outcome = "left";
      appendEvent(store, RUN_LOGIN_SETTLED_EVENT, { sessionId: null, taskId: null }, { approval_id: row.id, outcome, decided_by: row.status === "pending" ? "kernel" : row.decided_by, ...(worked === undefined ? {} : { session: worked }), runs }, at);
      out.push({ approval_id: row.id, outcome });
    });
  }
  return out;
}

/** One pass: settle decided cards first (a yes lifts the hold before new failures are read), then notice new failures. */
export function checkRunLogin(store: Store, now: Date): void {
  settleRunLoginCards(store, now);
  noticeRunLoginFailures(store, now);
}
