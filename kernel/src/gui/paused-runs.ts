// The `gui` feature's `paused-runs` part (phase 8 item 23j): the owner's Resume for
// a paused Loomwright run, the read and write routes behind the Tasks screen's
// "Parked run" card, on the loopback API (bearer token, like every gui route).
// It lives here, not under `automate/`, which holds no write route (its merge-scan
// test refuses one):
//
//   GET  /automate/paused-runs                  {runs, going, unreadable}: every paused run
//                                               file in a crew member's workspaces
//   POST /automate/paused-runs/:run_id/resume   {agent, checkout} → {queue_id}: queue
//                                               the kernel's resume run for it
//   POST /automate/paused-runs/:run_id/reply    {agent, checkout, text} → {queue_id,
//                                               session}: continue the run's newest
//                                               session with the owner's reply
//   POST /automate/paused-runs/:run_id/retire   {agent, checkout} → {run_id, items,
//                                               loomwright, loomwright_closed, note}:
//                                               close it for Loomwright through its
//                                               own abandon path, and record that
//                                               the owner retired it
// The Discard attempt routes (23s) are `discard-attempt.ts`'s part, built on this file's exported read helpers.
//
// Retire (phase 8 item 27b): the supported way to set an old paused or stranded
// run aside, so its card goes and its unfinished items are never carried into a
// later handover's backlog (`../automate/tickets-to-items.ts`, reason
// `run_retired`). It appends one `automate_run_retired` event to the kernel's own
// append-only `events` table (`../automate/retired-runs.ts`) with the studio item
// names the run file names at that moment, so the record holds even after the
// file is moved or removed. The kernel never writes, moves or deletes the run file
// itself (invariant 4: the file is Loomwright's). A retired run is no longer
// listed, so Resume, Reply and a second Retire answer 404 for it.
//
// 28c: Retire also closes the run for Loomwright, through Loomwright's own
// documented abandon path only (`../loomwright/run-close.ts`): `queue-checkoff …
// abandoned` for each unchecked queue item, then its driver `automate-next-step.sh
// --resume` once, which terminates a run with nothing left (`## Status: done`).
// Before 28c the file kept reading unfinished, so Loomwright's next start asked
// AUT-RESUME (or failed closed where it can't ask). Order: the checkout's owner-work
// mark (`beginCheckoutWork(…, "retire")`) first, so a second Retire or a Discard
// answers 409 and Resume, Reply and every launch in the checkout wait; then one
// short transaction makes every existing check and reads the items and the install;
// then, outside any transaction, Loomwright's scripts run (the driver took ~50 s on
// the owner's sandbox); then the one `automate_run_retired` event is appended with
// their outcome. The record comes last because the `events` table is append-only
// and the outcome belongs on the one record; the mark keeps the window safe, and a
// kernel stopped mid-way records nothing, so the run is still listed and the owner
// can Retire it again (each Loomwright step is idempotent). The retire is recorded
// whatever Loomwright's outcome, and the answer says plainly (`note`) when
// Loomwright did not close the run.
//
// Reply: a run session can end its turn on a question to the owner (live: session
// 235 asked "redo, reopen or drop?" after the owner closed its PR). A Resume starts
// a new session that sees the same facts and asks again, so the question could
// never be answered. Each listed run carries its newest kernel run session and that
// session's last message (`last_session`, model text: untrusted, shown as data);
// the reply continues THAT session (the same `continue` event an approval decision
// queues, 23o), with the owner's words framed by the kernel (`runReplyPrompt`).
// The launch refuses a gone, live or superseded session as it does for a decision.
//
// Why: a run that parks (here `trail_pr_open`, the 23h cause, at its first step)
// could only start again through a crew session's `kernel_automate_prepare`, and a
// crew session wakes only for a poll item that is not a duplicate, so nothing in
// Studio could ever continue it. Resume queues the same kind of kernel event
// prepare queues (`../automate/launch.ts`), with `kind: "resume"`: the kernel starts
// `/loomwright:automate --resume <run_id> --inline-phases` (safe mode) as its own
// session, with every launch check (playbook live, crew member on, the source
// session's model, the workspace, single drain, the run still paused).
//
// Attribution: the run is the crew member's whose kernel run last drained the
// checkout (the newest `automate_run` event for that checkout among the crew
// members that list it as a workspace): its repo, playbook, playbook version,
// task and source session. A checkout several crew members list is read once, so
// each run is listed once. A paused run Studio
// never started a run for (no such event) is listed and not resumable
// (`no_kernel_run`). Mechanism only (invariant 1): when to resume is the owner's.
// Run-file text (a title, a pause reason, an item path) is untrusted data,
// returned as `run-state.ts` cleaned it, never interpreted (invariant 3).
//
// The `studio` CLI loads it through the feature registry, so it imports no SDK,
// session manager or `kernel.ts`.
import { readRunText } from "../fence/read-plain.js";
import { lstatSync } from "node:fs";
import { join, resolve } from "node:path";
import { listAgents } from "../agents/registry.js";
import { readAgentSettings } from "../agents/settings.js";
import { isKillSwitchEngaged } from "../api/kill-switch.js";
import type { ContributedRoute, ContributedRouteRequest, ContributedRouteResponse } from "../features/contribution.js";
import { enqueueEvent } from "../loop/queue.js";
import { resolvedPath } from "../protected-paths.js";
import { ENDED_STATUSES } from "../sessions/types.js";
import { prClaimOf } from "../playbooks/types.js";
import { claimOwnersFor } from "../sessions/kernel-env.js";
import type { Store } from "../store/index.js";
import { AUTOMATE_RUN_KEY, pausedPlaybook, type ResumeRunPayload } from "../automate/launch.js";
import { deadLockOf } from "../loomwright/run-lock.js";
import { pageRunRefusal } from "../loomwright/project-crew.js";
import { latestRetiredRecords, readActiveRunState, recordRunRetired } from "../automate/retired-runs.js";
import { MAX_RUN_FILE_BYTES, goingRun, isRunId, pausedRuns, readRunState, resumeWouldDoubleDrain, runWithLanes } from "../automate/run-state.js";
import type { PausedRun, RunLane } from "../automate/run-state.js";
import { shownLaneState } from "../loomwright/lanes.js";
import type { LaneCounts, LiveLane } from "../loomwright/lanes.js";
import { MAX_BACKLOG_ITEMS, STUDIO_ITEMS_DIR, isItemName } from "../automate/tickets-to-items.js";
import { AUTOMATE_RUN_SESSION_IDS, RUN_REPLY_MAX, continuePayloadOf, lastSessionMessage, latestRunSessionOf, runLaunchOf, runReplyPrompt } from "../automate/run-sessions.js";
import type { RunLaunch } from "../automate/run-sessions.js";
// While a Discard (23s, `discard-attempt.ts`) clears a checkout, or a Retire (28c) closes a run in it, Resume and Reply
// answer 409 `discard_running` or `retire_running`, and the list reports every run in it as blocked so.
import { beginCheckoutWork, checkoutWorkBlockIn, endDiscard } from "../automate/discard-guard.js";
import { closeRunForLoomwright } from "../loomwright/run-close.js";
import type { LoomwrightRetire } from "../loomwright/run-close.js";
import type { HeldElsewhere } from "../automate/held-elsewhere.js";
import type { SetupStop } from "../automate/setup-stop.js";
import { SETUP_APPROVAL_CARD_SOURCE } from "../approvals/store.js";
import type { GuiPart } from "./types.js";
import { sinceWrite } from "../store/since-write.js";

/** The newest kernel run events read per agent when looking for a checkout's attribution. */
const SOURCE_SCAN_LIMIT = 500;

/**
 * Why a listed paused run cannot be resumed now, or `null` when it can. The list names one block, the first that
 * holds, in this order (`blockOf`): `discard_running` or `retire_running` (a Discard of the run's checkout, 23s, or a
 * Retire of a run in it, 28c, is running; every run in that checkout reads it), `lanes_running` (a parallel run in the
 * checkout has lanes in flight: its coordinator ended, its lanes did not), `no_kernel_run`, `kill_switch_engaged`, `agent_not_active`, `playbook_not_live`,
 * `run_live`, `resume_queued`, `continuation_queued`, `lock_settling`. Since lq1 (D55) `run_live` means only the run's own
 * newest session has not ended; another run live in the checkout does not block a Resume, which is queued behind it.
 */
export type ResumeBlock = "discard_running" | "retire_running" | "lanes_running" | "no_kernel_run" | "run_live" | "resume_queued" | "continuation_queued" | "playbook_not_live" | "manager_not_assigned" | "agent_not_active" | "kill_switch_engaged" | "lock_settling" | null;

/** One paused run as `GET /automate/paused-runs` serves it. */
export interface PausedRunView {
  readonly agent: string;
  readonly checkout: string;
  /** The repo of the kernel run that last drained the checkout, or `null` without one. */
  readonly repo: string | null;
  readonly run_id: string;
  readonly title: string;
  readonly pause_reason: string | null;
  readonly item: string | null;
  readonly pr: string | null;
  /**
   * True when the run file still reads `running` with no live lock holder, no lane in flight and no lane parked (23l,
   * D97): its session ended mid-item. A parallel run whose lanes are parked is not stranded (`parked_lanes`).
   */
  readonly stranded: boolean;
  /** The run's own lanes in flight (`[]` when none): with any, the run is going, reads `blocked: "lanes_running"`, and is `board_column: "working"` unless it waits on the owner (D129). */
  readonly lanes: readonly LiveLane[];
  /** Every lane of a parallel run counted by where it stands (running, waiting on the owner, done, …), or `null` for a run with no lane. */
  readonly lane_counts: LaneCounts | null;
  /**
   * Every lane of a parallel run as a row of its card (lane, state, PR; `RunLane`), `[]` for none. A lane's own run
   * file in the checkout is part of this run, never listed as a paused run of its own (one drain: the run's Resume).
   */
  readonly lane_runs: readonly RunLane[];
  /** D97: the lanes neither in flight, done nor abandoned (`parkedLanesOf`), each with its row's state; `[]` for none. */
  readonly parked_lanes: readonly { readonly lane: string; readonly state: string }[];
  /** The saved Loomwright workspace whose folder is the checkout (the card links to its lanes there), or `null` when none is saved. */
  readonly workspace_id: number | null;
  readonly blocked: ResumeBlock;
  /**
   * With `blocked: "lock_settling"` (D46): when Loomwright reclaims the dead holder's run lock (ISO 8601), or
   * `null` when the lock's age cannot be read. A lock left by one of the kernel's own ended run sessions never
   * blocks: the launch releases it first.
   */
  readonly resume_at: string | null;
  /**
   * The run's newest kernel run session and the last thing it said, or `null` when the kernel started none for this
   * run id (a backlog launch names none). `message` is model text: untrusted data, never interpreted.
   */
  readonly last_session: { readonly id: number; readonly status: string; readonly message: string | null } | null;
  /**
   * Why the owner can't reply to `last_session` now, or `null` when a reply would be queued (`replyBlockOf`). Unlike
   * `blocked`, the run's OWN lanes in flight don't block a reply: it continues the run's own coordinator session, the
   * one Loomwright's lane protocol has handle its lanes (D63's wake resumes it the same way). A held run lock, any live
   * run session in the checkout, another running run and another run's lanes still do (single drain, invariant 4).
   */
  readonly reply_blocked: ResumeBlock;
  /**
   * D129: where the Tasks board shows the run, decided here so the app never guesses (`boardColumnOf`). `working`: its
   * file reads `running` and its own lanes are in flight, none waits on the owner's answer and no held call of its
   * sessions waits for a decision; the coordinator ended and the lanes work on, so the run is going, not parked.
   * `parked` for every other listed run: it waits on the owner, or every lane has settled and the run needs a Resume.
   */
  readonly board_column: BoardColumn;
  /** D298: only while every item the run has left is in another run: which run has what (run-file text, untrusted), and what that run is doing. */
  readonly held_elsewhere?: HeldElsewhere;
  /** D304: only while Loomwright stopped the run itself for its setup (a lane's is in `lane_runs`). */
  readonly setup_stop?: SetupStop;
  /** D304: the cards in Approvals that end a setup stop of this run (`lane` null) and of its lanes: each may have its own. */
  readonly setup_cards?: readonly { readonly lane: string | null; readonly card: number }[];
}

/** D129: the Tasks board column a listed run belongs in (`PausedRunView.board_column`). */
export type BoardColumn = "working" | "parked";

/**
 * D129: the board column of a listed run. `working` only when nothing waits on the owner and the run is still going
 * without its coordinator: its file reads `running` (a `paused` file waits on the owner), its own lanes are in flight
 * (`lanes`), none of them `awaiting_input` (a lane question waits on the owner's answer; not one Loomwright keeps an
 * answer to, D190), and no held call of a run
 * session in its checkout waits for a decision (`approvalPending`). Every other run is `parked`, including a parallel
 * run whose every lane has settled. Pure: mechanism, read from the run file and the store, never a playbook's policy.
 */
export function boardColumnOf(run: { readonly status: string; readonly lanes: readonly LiveLane[] }, approvalPending: boolean): BoardColumn {
  if (run.status !== "running" || run.lanes.length === 0) return "parked";
  return waitsOnOwner(run.lanes, approvalPending) ? "parked" : "working";
}

/** A lane asks the owner, or a held call of the run waits for a decision (D129). */
function waitsOnOwner(lanes: readonly LiveLane[], approvalPending: boolean): boolean {
  return approvalPending || lanes.some((l) => l.state === "awaiting_input" && l.answer_held !== true);
}

/**
 * A run the owner retired whose Loomwright close did not reach `done` (its newest `automate_run_retired` record says
 * `parked`, `failed` or `unsupported`) while its run file is still there and does not read `done`: Loomwright still
 * counts it unfinished, so the Tasks screen keeps it, with "Try closing again" (`POST …/:run_id/close`). `reason` and
 * `pause_reason` are the recorded close's short cleaned fields: script-derived, untrusted.
 */
export interface UnclosedRunView {
  readonly agent: string;
  readonly checkout: string;
  readonly run_id: string;
  readonly title: string;
  readonly outcome: "parked" | "failed" | "unsupported";
  readonly reason: string | null;
  readonly pause_reason: string | null;
}

/** The runs retired in `checkout` that Loomwright has not closed (`UnclosedRunView`), listed under `agent`. Reads only. */
export function unclosedRetiredRuns(store: Store, agent: string, checkout: string): UnclosedRunView[] {
  const latest = latestRetiredRecords(store, checkout);
  // Loomwright closed them all: no run file need be read.
  if (![...latest.values()].some((r) => r.loomwright?.close !== undefined && r.loomwright.close.outcome !== "done")) return [];
  const raw = readRunState(checkout);
  if (!raw.ok) return [];
  const out: UnclosedRunView[] = [];
  for (const run of raw.runs) {
    const close = latest.get(run.run_id)?.loomwright?.close;
    // A record written before 28c (no close) and a run Loomwright did close are not listed.
    if (close === undefined || close.outcome === "done" || run.status === "done") continue;
    out.push({ agent, checkout, run_id: run.run_id, title: run.title, outcome: close.outcome, reason: close.reason ?? null, pause_reason: close.pause_reason ?? null });
  }
  return out;
}

/** The attribution a resume copies: the newest kernel run event's for the agent and checkout. */
type Source = Omit<ResumeRunPayload, "kind" | "run_id">;

/** The newest `automate_run` event's attribution for `agent` in `checkout` (realpath-free `resolve` compare), with its queue id, or `undefined`. */
function sourceOf(store: Store, agent: string, checkout: string): { readonly source: Readonly<Source>; readonly id: number } | undefined {
  // Every queued message there ever was is searched, and the app asks every few seconds for each project's crew.
  return sinceWrite(store, `run-source:${agent}\0${checkout}`, () => readSourceOf(store, agent, checkout));
}

function readSourceOf(store: Store, agent: string, checkout: string): { source: Source; id: number } | undefined {
  const rows = store
    .prepare<[string, number], { id: number; payload_json: string }>(
      `SELECT id, payload_json FROM event_queue
       WHERE kind = 'message' AND json_valid(payload_json) AND json_extract(payload_json, '$.agent') = ?
         AND json_type(payload_json, '$.${AUTOMATE_RUN_KEY}') = 'object'
       ORDER BY id DESC LIMIT ?`,
    )
    .all(agent, SOURCE_SCAN_LIMIT);
  const want = resolve(checkout);
  for (const row of rows) {
    const run = (JSON.parse(row.payload_json) as Record<string, unknown>)[AUTOMATE_RUN_KEY] as Record<string, unknown>;
    if (typeof run.checkout !== "string" || resolve(run.checkout) !== want) continue;
    if (typeof run.repo !== "string") continue;
    // lq2 (D56): a page run's attribution is its saved workspace, with no playbook or source session; a resume of it is
    // the Manager's page run too.
    if (typeof run.workspace_id === "number") {
      const page: Source = { repo: run.repo, checkout: run.checkout, playbook: null, playbook_version: null, task: null, source_session: null, workspace_id: run.workspace_id, started_by: "owner" };
      return { source: page, id: row.id };
    }
    if (typeof run.playbook !== "number" || typeof run.source_session !== "number") continue;
    const source: Source = {
      repo: run.repo,
      checkout: run.checkout,
      playbook: run.playbook,
      playbook_version: typeof run.playbook_version === "number" ? run.playbook_version : null,
      task: typeof run.task === "number" ? run.task : null,
      source_session: run.source_session,
    };
    return { source, id: row.id };
  }
  return undefined;
}

/**
 * 28l: the claim scope the retire close runs in (`claimOwnersFor`): the newest kernel run event for `agent` in
 * `checkout` names a playbook (`sourceOf`), and its `pr_claim` as read (`prClaimOf`: unset is off) gives
 * `studio.claim-off` for off or `repo`'s owner for on, as the run's sessions had. A page run, no event naming a
 * playbook, or a playbook gone: `undefined`, so no scope is set.
 */
function claimOwnersOfClose(store: Store, agent: string, checkout: string, repo: string | null): string | undefined {
  const playbook = sourceOf(store, agent, checkout)?.source.playbook;
  if (typeof playbook !== "number") return undefined;
  const row = store.prepare<[number], { pr_claim: string | null }>("SELECT pr_claim FROM playbooks WHERE id = ?").get(playbook);
  return row === undefined ? undefined : claimOwnersFor(prClaimOf(row.pr_claim), repo);
}

/**
 * Which kernel launch of `runId` in `checkout` is already queued and not yet handled: a `resume`, or a `continue` (an
 * owner's reply, or a decision on a held call, 23o). A run id is a date and a sequence per checkout, so another
 * checkout's run can share it: the checkout is compared too, as `sourceOf` compares it (`resolve`). PR #291 review.
 * A queued continuation blocks a second reply and a Resume (23u): either would start a later session of the run first,
 * and the launch then skips the continuation as superseded, dropping the owner's words.
 */
export function queuedLaunchOf(store: Store, runId: string, checkout: string): "resume" | "continue" | undefined {
  const want = resolve(checkout);
  const rows = store
    .prepare<[string], { kind: string; checkout: string | null }>(
      `SELECT json_extract(payload_json, '$.${AUTOMATE_RUN_KEY}.kind') AS kind, json_extract(payload_json, '$.${AUTOMATE_RUN_KEY}.checkout') AS checkout
         FROM event_queue WHERE status = 'pending' AND json_valid(payload_json)
         AND json_extract(payload_json, '$.${AUTOMATE_RUN_KEY}.kind') IN ('resume', 'continue')
         AND json_extract(payload_json, '$.${AUTOMATE_RUN_KEY}.run_id') = ?`,
    )
    .all(runId)
    .filter((row) => typeof row.checkout === "string" && resolve(row.checkout) === want);
  if (rows.some((row) => row.kind === "resume")) return "resume";
  return rows.length > 0 ? "continue" : undefined;
}

/**
 * Whether a run session the kernel started (an `automate-run` step's stored
 * `session_id`) for `agent` in `checkout` has not ended. Loomwright rewrites the
 * run file's status only after its session starts, so a just-resumed run still
 * reads `paused` for a while; the launch refuses a second start then
 * (`run_session_live`), and the list says `run_live` so no second Resume is
 * offered. `sessions.cwd` is a realpath, so both sides are compared resolved.
 */
export function runSessionLive(store: Store, agent: string, checkout: string): boolean {
  const placeholders = ENDED_STATUSES.map(() => "?").join(", ");
  const cwds = store
    .prepare<unknown[], string | null>(
      `SELECT s.cwd FROM sessions s WHERE s.agent = ? AND s.status NOT IN (${placeholders}) AND s.id IN (
         ${AUTOMATE_RUN_SESSION_IDS})`,
    )
    .pluck()
    .all(agent, ...ENDED_STATUSES);
  const want = resolvedPath(checkout);
  return cwds.some((cwd) => cwd !== null && resolvedPath(cwd) === want);
}

/**
 * Why `run_id` in `checkout` can't be resumed now (the launch checks it all again), or `null`: the first block that
 * holds, in `ResumeBlock`'s order. A running Discard comes first, so no other block hides it, as the Resume and Reply
 * routes test `checkoutWorkBlockIn` before `view.blocked`. The list's `blocked` is a convenience for the board; each POST
 * keeps its own check, and no Discard path reads it (`runActivityBlockOf` stays mark-free).
 */
function blockOf(store: Store, agent: string, agentStatus: string, live: boolean, settling: boolean, laned: boolean, runId: string, checkout: string, source: Source | undefined): ResumeBlock {
  const work = checkoutWorkBlockIn(checkout);
  if (work !== undefined) return work;
  if (laned) return "lanes_running";
  if (source === undefined) return "no_kernel_run";
  if (isKillSwitchEngaged(store)) return "kill_switch_engaged";
  if (agentStatus !== "active") return "agent_not_active";
  if (typeof source.workspace_id === "number") {
    // lq2: a page run's launch checks the project's Manager slot in place of a playbook (`pageRunRefusal`).
    if (pageRunRefusal(store, source.workspace_id, agent, checkout) !== undefined) return "manager_not_assigned";
  } else {
    // Live, and neither turned off nor a change waiting for review, as the launch needs (`pausedPlaybook`).
    const pb = store.prepare<[number], { mode: string; status: string; version: number }>("SELECT mode, status, version FROM playbooks WHERE id = ?").get(source.playbook as number);
    if (pb === undefined || pb.mode !== "live" || pausedPlaybook(pb, source.playbook_version) !== undefined) return "playbook_not_live";
  }
  if (live) return "run_live";
  const queued = queuedLaunchOf(store, runId, checkout);
  if (queued === "resume") return "resume_queued";
  if (queued === "continue") return "continuation_queued";
  if (settling) return "lock_settling";
  return null;
}

/**
 * Why the owner can't reply to run `runId`'s newest session now, or `null`: `blockOf`'s order, with two differences.
 * Only ANOTHER run's lanes in flight block (`lanes_running`): a reply continues this run's own coordinator, which
 * Loomwright has handle its own lanes (the same exception D63's coordinator wake gets, `ResumeAs.coordinator`). And a
 * settling lock does not block, since the continuation's own launch releases or waits on it. Then single drain: any
 * live kernel run session of `agent` in the checkout, a run lock with a live holder, or another `running` run file
 * reads `run_live`, so a reply never starts a second coordinator (invariant 4).
 */
function replyBlockOf(store: Store, read: Extract<ReturnType<typeof readActiveRunState>, { ok: true }>, agent: string, agentStatus: string, live: boolean, runId: string, checkout: string, source: Source | undefined): ResumeBlock {
  const otherLaned = runWithLanes({ ...read, runs: read.runs.filter((r) => r.run_id !== runId) }) !== undefined;
  const block = blockOf(store, agent, agentStatus, live, false, otherLaned, runId, checkout, source);
  if (block !== null) return block;
  if (runSessionLive(store, agent, checkout) || resumeWouldDoubleDrain(read, runId, { coordinator: true })) return "run_live";
  return null;
}

/** Every crew member's workspaces, as their settings list them (an unreadable settings file lists none). */
/** Every checkout a crew member works in. */
export function crewCheckouts(store: Store): { agent: string; status: string; checkout: string }[] {
  const out: { agent: string; status: string; checkout: string }[] = [];
  for (const agent of listAgents(store)) {
    const read = readAgentSettings(store.dataDir, agent.id);
    if (!read.ok) continue;
    for (const checkout of read.settings.workspaces ?? []) out.push({ agent: agent.id, status: agent.status, checkout });
  }
  // lq2 (D56): a project's Manager runs there by its slot, not by its settings' workspaces (owner, 2026-12-06).
  const status = new Map(listAgents(store).map((a) => [a.id, a.status]));
  const slots = store.prepare<[], { manager: string; path: string }>("SELECT c.manager, w.path FROM loomwright_project_crew c JOIN saved_workspaces w ON w.id = c.workspace_id ORDER BY c.workspace_id").all();
  for (const slot of slots) {
    if (out.some((o) => o.agent === slot.manager && resolve(o.checkout) === resolve(slot.path))) continue;
    out.push({ agent: slot.manager, status: status.get(slot.manager) ?? "off", checkout: slot.path });
  }
  return out;
}

/** The saved workspace whose folder is `checkout` (compared resolved), or `null`. */
function savedWorkspaceOf(store: Store, checkout: string): number | null {
  const want = resolve(checkout);
  const rows = store.prepare<[], { id: number; path: string }>("SELECT id, path FROM saved_workspaces ORDER BY id").all();
  return rows.find((w) => resolve(w.path) === want)?.id ?? null;
}

/**
 * The paused runs and the workspaces whose run state could not be read. `opts` reaches `readRunState` (a test's `ps`).
 * `going` (D196) is the runs whose own coordinator holds the run lock now: only to show that they work. They stay out of
 * `runs`, which is what may be resumed, replied to, retired or discarded.
 */
export function listPausedRuns(store: Store, opts: Parameters<typeof readActiveRunState>[2] = {}): { runs: PausedRunView[]; going: PausedRunView[]; unreadable: { agent: string; checkout: string; reason: string }[]; unclosed: UnclosedRunView[] } {
  const runs: PausedRunView[] = [];
  const going: PausedRunView[] = [];
  const unclosed: UnclosedRunView[] = [];
  const unreadable: { agent: string; checkout: string; reason: string }[] = [];
  // One checkout can be several crew members' workspace; its run files are listed once, under the crew member whose
  // kernel run last drained it (the newest `automate_run` event among them), else under the first that lists it.
  const byCheckout = new Map<string, { checkout: string; members: { agent: string; status: string }[] }>();
  for (const { agent, status, checkout } of crewCheckouts(store)) {
    const key = resolve(checkout);
    const entry = byCheckout.get(key) ?? { checkout, members: [] };
    entry.members.push({ agent, status });
    byCheckout.set(key, entry);
  }
  for (const { checkout, members } of byCheckout.values()) {
    const owner = newestSource(store, members, checkout) ?? { member: members[0] as { agent: string; status: string }, source: undefined };
    const { agent, status } = owner.member;
    // 27b and 28c: a run the owner retired is set aside: never listed (so never resumed or replied to), and never a
    // second drain that blocks another run's Resume, whatever its file still reads.
    const read = readActiveRunState(store, checkout, opts);
    if (!read.ok) {
      unreadable.push({ agent, checkout, reason: read.reason });
      continue;
    }
    unclosed.push(...unclosedRetiredRuns(store, agent, checkout));
    const listed = pausedRuns(read);
    const driven = goingRun(read);
    // D46: a dead holder's lock that is not the kernel's own waits out Loomwright's reclaim age (read only here).
    const dead = listed.length === 0 ? ({ kind: "none" } as const) : deadLockOf(store, checkout);
    const settling = dead.kind === "foreign" && (dead.reclaimAt === null || Date.now() / 1000 < dead.reclaimAt);
    // A parallel run's lanes in flight block every run's Resume in the checkout, as the launch refuses it.
    const laned = runWithLanes(read) !== undefined;
    const workspaceId = listed.length === 0 && driven === undefined ? null : savedWorkspaceOf(store, checkout);
    // What a listed and a going run share: whose it is and where, with its lanes as they are shown.
    const viewOf = (run: PausedRun) => ({ agent, checkout, repo: owner.source?.repo ?? null, ...run, lanes: run.lanes.map((l) => ({ lane: l.lane, state: shownLaneState(l) })), workspace_id: workspaceId, last_session: lastSessionOf(store, checkout, run.run_id) });
    if (driven !== undefined) {
      going.push({ ...viewOf(driven), blocked: driven.lanes.length > 0 ? "lanes_running" : "run_live", resume_at: null, reply_blocked: "run_live", board_column: waitsOnOwner(driven.lanes, runApprovalPending(store, agent, checkout)) ? "parked" : "working" });
    }
    const resumeAt = dead.kind === "foreign" && dead.reclaimAt !== null ? new Date(dead.reclaimAt * 1000).toISOString() : null;
    for (const run of listed) {
      // lq1 (D55): only the run's own live session blocks its Resume (a second Resume of a run already resuming);
      // another run live in the checkout no longer does: the Resume is queued behind it (`automate/run-queue.ts`).
      const live = ownSessionLive(store, checkout, run.run_id);
      const blocked = blockOf(store, agent, status, live, settling, laned, run.run_id, checkout, owner.source);
      const replyBlocked = replyBlockOf(store, read, agent, status, live, run.run_id, checkout, owner.source);
      // D129: a run whose own lanes work on with nothing waiting on the owner is Working on the board, not Parked.
      const fileStatus = read.runs.find((r) => r.run_id === run.run_id)?.status ?? "unknown";
      const column = run.lanes.length === 0 ? "parked" : boardColumnOf({ status: fileStatus, lanes: run.lanes }, runApprovalPending(store, agent, checkout));
      runs.push({ ...viewOf(run), blocked, resume_at: blocked === "lock_settling" ? resumeAt : null, reply_blocked: replyBlocked, board_column: column });
    }
  }
  return { runs, going, unreadable, unclosed };
}

/** Whether run `runId`'s own newest kernel run session (a resume's or a continuation's) in `checkout` has not ended. */
function ownSessionLive(store: Store, checkout: string, runId: string): boolean {
  const id = latestRunSessionOf(store, checkout, runId);
  if (id === undefined) return false;
  const status = store.prepare<[number], string>("SELECT status FROM sessions WHERE id = ?").pluck().get(id);
  return status !== undefined && !(ENDED_STATUSES as readonly string[]).includes(status);
}

/** The run's newest kernel run session, its status and last message (`last_session`), or `null`. */
function lastSessionOf(store: Store, checkout: string, runId: string): PausedRunView["last_session"] {
  const id = latestRunSessionOf(store, checkout, runId);
  if (id === undefined) return null;
  const status = store.prepare<[number], string>("SELECT status FROM sessions WHERE id = ?").pluck().get(id);
  if (status === undefined) return null;
  return { id, status, message: lastSessionMessage(store, id) };
}

/** Among `members`, the one whose kernel run event for `checkout` is newest, with that event's attribution. */
function newestSource(
  store: Store,
  members: readonly { agent: string; status: string }[],
  checkout: string,
): { member: { agent: string; status: string }; source: Source; id: number } | undefined {
  let best: { member: { agent: string; status: string }; source: Source; id: number } | undefined;
  for (const member of members) {
    const found = sourceOf(store, member.agent, checkout);
    if (found !== undefined && (best === undefined || found.id > best.id)) best = { member, source: found.source, id: found.id };
  }
  return best;
}

export function isBodyObject(body: unknown): body is Record<string, unknown> {
  return typeof body === "object" && body !== null && !Array.isArray(body);
}

/** Queue the owner's Resume of a listed run, or say why not. Also what an approved setup starts (D304, `../loomwright/setup-card.ts`). */
export function queueRunResume(store: Store, of: { readonly agent: string; readonly checkout: string; readonly run_id: string }, now: Date): { readonly queue_id: number } | { readonly blocked: "not_found" | NonNullable<ResumeBlock> } {
  const { agent, checkout, run_id: runId } = of;
  return store.transaction(() => {
    // Read again now: only a run the list would show as resumable is queued.
    const view = listPausedRuns(store).runs.find((r) => r.agent === agent && r.checkout === checkout && r.run_id === runId);
    if (view === undefined) return { blocked: "not_found" as const };
    const work = checkoutWorkBlockIn(checkout);
    if (work !== undefined) return { blocked: work };
    if (view.blocked !== null) return { blocked: view.blocked };
    const source = (sourceOf(store, agent, checkout) as { source: Source }).source;
    const run: ResumeRunPayload = { kind: "resume", run_id: runId, ...source };
    return { queue_id: enqueueEvent(store, { kind: "message", payload: { agent, [AUTOMATE_RUN_KEY]: run } }, now).id };
  });
}

/** `POST /automate/paused-runs/:run_id/resume`: 200 `{queue_id}`, or why not (400, 404, 409). */
async function resumeRoute(req: ContributedRouteRequest): Promise<ContributedRouteResponse> {
  const runId = req.params.run_id ?? "";
  if (!isRunId(runId)) return { status: 400, body: { error: "invalid_run_id" } };
  const body = req.body;
  if (!isBodyObject(body) || typeof body.agent !== "string" || typeof body.checkout !== "string" || Object.keys(body).length !== 2) {
    return { status: 400, body: { error: "invalid_body", message: "the body is {agent, checkout}" } };
  }
  const { agent, checkout } = body as { agent: string; checkout: string };
  const queued = queueRunResume(req.store, { agent, checkout, run_id: runId }, req.now());
  if ("queue_id" in queued) return { status: 200, body: { queue_id: queued.queue_id, run_id: runId, agent, checkout } };
  if (queued.blocked === "not_found") return { status: 404, body: { error: "not_found", message: `no paused run ${runId} for ${agent} in ${checkout}` } };
  return { status: 409, body: { error: queued.blocked } };
}

/**
 * `POST /automate/paused-runs/:run_id/reply {agent, checkout, text}`: 200 `{queue_id, session}`, or why not. 400
 * `invalid_run_id` / `invalid_body` (text 1 to `RUN_REPLY_MAX` characters after trimming); 404 `not_found`; 409 the
 * list's `reply_blocked` (`replyBlockOf`: Resume's blocks except the run's own lanes in flight and a settling lock, then
 * `run_live` for a held run lock or a live run session), `no_run_session` (the kernel started no session for this run)
 * or `not_kernel_run` (that session's launch is unreadable). So the owner can answer a parallel run's coordinator
 * while its lanes work (live, 2026-12-09: session 368 ended its turn asking how to handle a stalled lane).
 */
async function replyRoute(req: ContributedRouteRequest): Promise<ContributedRouteResponse> {
  const runId = req.params.run_id ?? "";
  if (!isRunId(runId)) return { status: 400, body: { error: "invalid_run_id" } };
  const body = req.body;
  if (!isBodyObject(body) || typeof body.agent !== "string" || typeof body.checkout !== "string" || typeof body.text !== "string" || Object.keys(body).length !== 3) {
    return { status: 400, body: { error: "invalid_body", message: "the body is {agent, checkout, text}" } };
  }
  const text = body.text.trim();
  if (text === "" || text.length > RUN_REPLY_MAX) return { status: 400, body: { error: "invalid_body", message: `the reply is 1 to ${RUN_REPLY_MAX} characters` } };
  const { agent, checkout } = body as { agent: string; checkout: string };
  return req.store.transaction((): ContributedRouteResponse => {
    const view = listPausedRuns(req.store).runs.find((r) => r.agent === agent && r.checkout === checkout && r.run_id === runId);
    if (view === undefined) return { status: 404, body: { error: "not_found", message: `no paused run ${runId} for ${agent} in ${checkout}` } };
    const work = checkoutWorkBlockIn(checkout);
    if (work !== undefined) return { status: 409, body: { error: work } };
    // A reply continues a session, which is never queued (lq1): while a run lock is held, a run session is live or
    // another run drains the checkout, the continuation would only be refused, dropping the owner's words, so the reply
    // is refused instead. The run's own lanes in flight don't block it: it reaches the run's own coordinator.
    if (view.reply_blocked !== null) return { status: 409, body: { error: view.reply_blocked } };
    if (view.last_session === null) return { status: 409, body: { error: "no_run_session" } };
    const session = view.last_session.id;
    const launch = runLaunchOf(req.store, session);
    if (launch === undefined) return { status: 409, body: { error: "not_kernel_run" } };
    const payload = { agent: launch.agent, [AUTOMATE_RUN_KEY]: continuePayloadOf(launch, session, runReplyPrompt(text)) };
    const queued = enqueueEvent(req.store, { kind: "message", payload }, req.now());
    req.store
      .prepare("INSERT INTO events (at, kind, actor, session_id, payload_json) VALUES (?, 'run_reply_sent', 'api', ?, ?)")
      .run(req.now().toISOString(), session, JSON.stringify({ run_id: runId, checkout, queue_id: queued.id, chars: text.length }));
    return { status: 200, body: { queue_id: queued.id, session, run_id: runId, agent, checkout } };
  });
}

/** Why a listed run can't be retired now: it is live, a launch of it is queued, or a decision would continue it. */
type RetireBlock = "lanes_running" | "run_live" | "resume_queued" | "continuation_queued" | "approval_pending" | "run_state_unreadable";

/**
 * Whether a continuation of a kernel run session of `agent` in `checkout` whose launch names no run id (a backlog
 * launch's, D47) is queued. `queuedLaunchOf` matches by run id, which such a launch never carries (the 23s limit), so
 * a retire counts it as this run's: one checkout drains one run at a time.
 */
export function unnamedContinuationQueued(store: Store, agent: string, checkout: string): boolean {
  const want = resolve(checkout);
  return store
    .prepare<[string], string | null>(
      `SELECT json_extract(payload_json, '$.${AUTOMATE_RUN_KEY}.checkout') FROM event_queue WHERE status = 'pending' AND json_valid(payload_json)
         AND json_extract(payload_json, '$.agent') = ? AND json_extract(payload_json, '$.${AUTOMATE_RUN_KEY}.kind') = 'continue'
         AND json_extract(payload_json, '$.${AUTOMATE_RUN_KEY}.run_id') IS NULL`,
    )
    .pluck()
    .all(agent)
    .some((c) => typeof c === "string" && resolve(c) === want);
}

/**
 * The pending approvals held by a kernel run session of `agent` in `checkout` (one an `automate-run` step started,
 * `runLaunchOf`), oldest first, each with the launch that started its session. Retire reads whether there is any
 * (`runApprovalPending`); the Discard (23s) keeps those of its own run and withdraws them.
 */
export function runApprovals(store: Store, agent: string, checkout: string): { id: number; launch: RunLaunch }[] {
  const want = resolvedPath(checkout);
  const out: { id: number; launch: RunLaunch }[] = [];
  const rows = store
    .prepare<[string], { id: number; session: number; cwd: string | null }>(
      "SELECT a.id, a.requesting_session AS session, s.cwd FROM approvals a JOIN sessions s ON s.id = a.requesting_session WHERE a.status = 'pending' AND s.agent = ? ORDER BY a.id",
    )
    .all(agent);
  for (const r of rows) {
    if (r.cwd === null || resolvedPath(r.cwd) !== want) continue;
    const launch = runLaunchOf(store, r.session);
    if (launch !== undefined) out.push({ id: r.id, launch });
  }
  return out;
}

/**
 * Whether a kernel run session of `agent` in `checkout` holds a pending approval (`runApprovals`). The owner's
 * decision on it would queue a `continue` of that session (D47), so a retired run would carry on; a retire waits
 * until the owner has decided it and the continuation has ended. A session that has not ended is already
 * `run_live`, and no ended session asks for a new approval, so nothing pending can appear after a retire passes
 * this check.
 */
function runApprovalPending(store: Store, agent: string, checkout: string): boolean {
  return runApprovals(store, agent, checkout).length > 0;
}

/**
 * Whether `runId` could still run: live, a launch of it queued, or its run state unreadable, read directly rather
 * than from the list's `blocked`, which names only its first block: a run Studio never started (`no_kernel_run`) or
 * one under a stopped kill switch can be live too. Retire and the Discard (23s) both refuse such a run.
 */
export function runActivityBlockOf(store: Store, agent: string, checkout: string, runId: string): Exclude<RetireBlock, "approval_pending"> | null {
  // 28c: another run the owner retired is not a second drain, whatever its file still reads.
  const read = readActiveRunState(store, checkout);
  if (!read.ok) return "run_state_unreadable";
  if (runWithLanes(read) !== undefined) return "lanes_running";
  if (runSessionLive(store, agent, checkout) || resumeWouldDoubleDrain(read, runId)) return "run_live";
  const queued = queuedLaunchOf(store, runId, checkout);
  if (queued === "resume") return "resume_queued";
  if (queued === "continue" || unnamedContinuationQueued(store, agent, checkout)) return "continuation_queued";
  return null;
}

/** `runActivityBlockOf`, then a pending decision that would continue the run: retiring a draining run would drop items it is building. */
function retireBlockOf(store: Store, agent: string, checkout: string, runId: string): RetireBlock | null {
  return runActivityBlockOf(store, agent, checkout, runId) ?? (runApprovalPending(store, agent, checkout) ? "approval_pending" : null);
}

/**
 * The studio item file names `runId`'s run file in `checkout` names (each once, in order), or `undefined` when the
 * file is no longer a regular file within `MAX_RUN_FILE_BYTES` (it moved since the list read it). Reads only: the
 * file is Loomwright's, never written, moved or deleted here.
 */
function runFileItems(checkout: string, runId: string): string[] | undefined {
  const path = join(checkout, ".supervisor", "automate", `${runId}.md`);
  let text: string;
  try {
    const st = lstatSync(path);
    if (!st.isFile() || st.size > MAX_RUN_FILE_BYTES) return undefined;
    text = readRunText(path);
  } catch {
    return undefined;
  }
  const names: string[] = [];
  const prefix = `${STUDIO_ITEMS_DIR}/`;
  for (let at = text.indexOf(prefix); at >= 0; at = text.indexOf(prefix, at + prefix.length)) {
    const name = /^[^\s|`)\]"',;]+/.exec(text.slice(at + prefix.length, at + prefix.length + 80))?.[0];
    if (isItemName(name) && !names.includes(name)) names.push(name);
  }
  return names;
}

/** The `loomwright_path` of the newest kernel run session in `checkout` (one an `automate-run` step started), or `null`. */
export function newestLoomwrightPath(store: Store, checkout: string): string | null {
  const want = resolvedPath(checkout);
  const rows = store
    .prepare<[], { cwd: string | null; loomwright_path: string }>(
      `SELECT s.cwd, s.loomwright_path FROM sessions s WHERE s.loomwright_path IS NOT NULL AND s.id IN (
         ${AUTOMATE_RUN_SESSION_IDS})
       ORDER BY s.id DESC`,
    )
    .all();
  return rows.find((r) => r.cwd !== null && resolvedPath(r.cwd) === want)?.loomwright_path ?? null;
}

/**
 * Wake every queue row owner work on a checkout deferred (a Discard, 23s, or a Retire, 28c): each `pending` row whose
 * latest `event_parked` has `reason: "discard_running"` and whose `not_before` is later than `at` gets `not_before =
 * at`, so it runs on the next tick, as `releasePause` wakes the rows a pause parked. A row of another checkout whose
 * work still runs is parked again by its launch (the mark is per checkout). Returns how many rows it woke.
 */
export function wakeDiscardDeferred(store: Store, at: string): number {
  return store
    .prepare<[string, string]>(
      `UPDATE event_queue SET not_before = ?
        WHERE status = 'pending' AND not_before IS NOT NULL AND not_before > ?
          AND (SELECT json_extract(e.payload_json, '$.reason') FROM events e
                WHERE e.kind = 'event_parked' AND json_valid(e.payload_json) AND json_extract(e.payload_json, '$.queue_id') = event_queue.id
                ORDER BY e.id DESC LIMIT 1) = 'discard_running'`,
    )
    .run(at, at).changes;
}

/**
 * The plain words a retire answers when Loomwright did not close the run, or `null` when it did. Only kernel words and
 * `close`'s token fields and short cleaned reason, never raw script output.
 */
export function retireNote(lw: LoomwrightRetire): string | null {
  const still = "Loomwright's run file is still open, so Loomwright's next /automate start in this workspace will ask about it (or refuse to start where it can't ask).";
  const { close } = lw;
  switch (close.outcome) {
    case "done":
      return null;
    case "parked":
      return `Studio retired the run, but Loomwright did not close it: it paused the run (${close.pause_reason ?? "no reason given"}). ${still}`;
    case "unsupported":
      return `Studio retired the run, but could not close it for Loomwright (${close.reason ?? "unsupported"}). ${still}`;
    case "failed":
      return `Studio retired the run, but closing it for Loomwright failed (${close.reason ?? "no reason given"}). ${still}`;
  }
}

/**
 * `POST /automate/paused-runs/:run_id/retire {agent, checkout}` (27b, 28c): 200 `{run_id, agent, checkout, items,
 * loomwright, loomwright_closed, note}` after closing the run for Loomwright (`loomwright: {abandoned, close}`,
 * `../loomwright/run-close.ts`) and one `automate_run_retired` event holding that outcome, or why not. The retire is
 * recorded whatever the close's outcome; `loomwright_closed` is true only when Loomwright reached `done`, and `note`
 * says plainly otherwise (`null` when it did). 400 `invalid_run_id` / `invalid_body`; 404 `not_found` (not listed for
 * that agent and checkout, a run already retired included); 409 `discard_running` or `retire_running` (owner work on
 * the checkout is running), `lanes_running`, `run_live`, `resume_queued`, `continuation_queued` or `approval_pending` (a held call of a
 * run session in the checkout), `run_state_unreadable` or `run_file_unreadable` (it changed since the list read it),
 * or `too_many_items`: each with no Loomwright script run and nothing recorded. Any other block (no kernel run, a
 * playbook or crew member off, the kill switch, a settling lock) does not stop a retire: it starts no session.
 */
async function retireRoute(req: ContributedRouteRequest): Promise<ContributedRouteResponse> {
  const runId = req.params.run_id ?? "";
  if (!isRunId(runId)) return { status: 400, body: { error: "invalid_run_id" } };
  const body = req.body;
  if (!isBodyObject(body) || typeof body.agent !== "string" || typeof body.checkout !== "string" || Object.keys(body).length !== 2) {
    return { status: 400, body: { error: "invalid_body", message: "the body is {agent, checkout}" } };
  }
  const { agent, checkout } = body as { agent: string; checkout: string };
  // The mark first: a second click, a Discard, Resume, Reply and every launch in the checkout wait for this retire.
  const mark = beginCheckoutWork(checkout, "retire");
  if (mark === null) return { status: 409, body: { error: checkoutWorkBlockIn(checkout) ?? "retire_running" } };
  try {
    const checked = req.store.transaction((): ContributedRouteResponse | { items: string[]; install: string | null; repo: string | null; claimOwners: string | undefined } => {
      // Read again now, as Resume does: only a run the list shows is retired.
      const view = listPausedRuns(req.store).runs.find((r) => r.agent === agent && r.checkout === checkout && r.run_id === runId);
      if (view === undefined) return { status: 404, body: { error: "not_found", message: `no paused run ${runId} for ${agent} in ${checkout}` } };
      const block = retireBlockOf(req.store, agent, checkout, runId);
      if (block !== null) return { status: 409, body: { error: block } };
      const items = runFileItems(checkout, runId);
      if (items === undefined) return { status: 409, body: { error: "run_file_unreadable" } };
      if (items.length > MAX_BACKLOG_ITEMS) return { status: 409, body: { error: "too_many_items", message: `the run file names ${items.length} items, over ${MAX_BACKLOG_ITEMS}` } };
      return { items, install: newestLoomwrightPath(req.store, checkout), repo: view.repo, claimOwners: claimOwnersOfClose(req.store, agent, checkout, view.repo) };
    });
    if ("status" in checked) return checked;
    // Outside any transaction: Loomwright's own scripts, slow (the driver took ~50 s on the owner's sandbox).
    const loomwright = await closeRunForLoomwright(checked.install, checkout, runId, checked.repo, checked.claimOwners);
    const record = recordRunRetired(req.store, { checkout, run_id: runId, items: checked.items, loomwright }, req.now().toISOString());
    return {
      status: 200,
      body: { run_id: runId, agent, checkout, items: record.items, loomwright, loomwright_closed: loomwright.close.outcome === "done", note: retireNote(loomwright) },
    };
  } finally {
    endDiscard(mark);
    // Wake the launches the retire deferred; a failure here leaves them to their own short `not_before`.
    try {
      wakeDiscardDeferred(req.store, req.now().toISOString());
    } catch {
      // The parked rows still run at `not_before`: never mask the retire's answer.
    }
  }
}

/**
 * `POST /automate/paused-runs/:run_id/close {agent, checkout}`: runs a retired run's Loomwright close again
 * (`closeRunForLoomwright`, the same steps Retire runs) for a run `listPausedRuns` lists `unclosed`, then appends one
 * newer `automate_run_retired` event with the same items and the new outcome. 200 as Retire answers; 400
 * `invalid_run_id` / `invalid_body`; 404 `not_found` (not listed unclosed for that agent and checkout: Loomwright closed
 * it, or it was never retired); 409 `discard_running` / `retire_running` (owner work on the checkout is running) or a
 * `RetireBlock` (a run live in the checkout: the close would race it). Nothing runs on a refusal.
 */
async function closeAgainRoute(req: ContributedRouteRequest): Promise<ContributedRouteResponse> {
  const runId = req.params.run_id ?? "";
  if (!isRunId(runId)) return { status: 400, body: { error: "invalid_run_id" } };
  const body = req.body;
  if (!isBodyObject(body) || typeof body.agent !== "string" || typeof body.checkout !== "string" || Object.keys(body).length !== 2) {
    return { status: 400, body: { error: "invalid_body", message: "the body is {agent, checkout}" } };
  }
  const { agent, checkout } = body as { agent: string; checkout: string };
  const mark = beginCheckoutWork(checkout, "retire");
  if (mark === null) return { status: 409, body: { error: checkoutWorkBlockIn(checkout) ?? "retire_running" } };
  try {
    const checked = req.store.transaction((): ContributedRouteResponse | { items: readonly string[]; install: string | null; repo: string | null; claimOwners: string | undefined } => {
      const view = listPausedRuns(req.store).unclosed.find((r) => r.agent === agent && r.checkout === checkout && r.run_id === runId);
      if (view === undefined) return { status: 404, body: { error: "not_found", message: `no retired run ${runId} left unclosed for ${agent} in ${checkout}` } };
      const block = retireBlockOf(req.store, agent, checkout, runId);
      if (block !== null) return { status: 409, body: { error: block } };
      const items = latestRetiredRecords(req.store, checkout).get(runId)?.items ?? [];
      const repo = sourceOf(req.store, agent, checkout)?.source.repo ?? null;
      return { items, install: newestLoomwrightPath(req.store, checkout), repo, claimOwners: claimOwnersOfClose(req.store, agent, checkout, repo) };
    });
    if ("status" in checked) return checked;
    const loomwright = await closeRunForLoomwright(checked.install, checkout, runId, checked.repo, checked.claimOwners);
    const record = recordRunRetired(req.store, { checkout, run_id: runId, items: [...checked.items], loomwright }, req.now().toISOString());
    return {
      status: 200,
      body: { run_id: runId, agent, checkout, items: record.items, loomwright, loomwright_closed: loomwright.close.outcome === "done", note: retireNote(loomwright) },
    };
  } finally {
    endDiscard(mark);
    try {
      wakeDiscardDeferred(req.store, req.now().toISOString());
    } catch {
      // The parked rows still run at `not_before`.
    }
  }
}

/** D304: each listed run that a waiting setup card names, with the card of each of its stops. */
function withSetupCards(store: Store, list: ReturnType<typeof listPausedRuns>): ReturnType<typeof listPausedRuns> {
  const rows = store
    .prepare<[string], { id: number; run: string; lane: string | null; workspace: number }>(
      // A lane's own card comes last, so it is the one kept: the project's card doesn't answer what only that lane's has.
      `SELECT a.id, json_extract(w.value, '$.run_id') AS run, json_extract(w.value, '$.lane') AS lane, json_extract(a.payload_json, '$.workspace_id') AS workspace FROM approvals a, json_each(a.payload_json, '$.waiting') w
        WHERE a.status = 'pending' AND a.requesting_session IS NULL AND json_valid(a.payload_json) AND json_extract(a.payload_json, '$.source') = ?
        ORDER BY json_extract(a.payload_json, '$.lane') IS NOT NULL, a.id`,
    )
    .all(SETUP_APPROVAL_CARD_SOURCE);
  if (rows.length === 0) return list;
  const named = (r: PausedRunView): PausedRunView => {
    const cards = new Map(rows.filter((c) => c.workspace === r.workspace_id && c.run === r.run_id).map((c) => [c.lane, c.id]));
    return cards.size === 0 ? r : { ...r, setup_cards: [...cards].map(([lane, card]) => ({ lane, card })) };
  };
  return { ...list, runs: list.runs.map(named), going: list.going.map(named) };
}

export const resumeRoutes: readonly ContributedRoute[] = Object.freeze([
  { method: "GET", path: "/automate/paused-runs", handler: async (req: ContributedRouteRequest) => ({ status: 200, body: withSetupCards(req.store, listPausedRuns(req.store)) }) },
  { method: "POST", path: "/automate/paused-runs/:run_id/resume", handler: resumeRoute },
  { method: "POST", path: "/automate/paused-runs/:run_id/reply", handler: replyRoute },
  { method: "POST", path: "/automate/paused-runs/:run_id/retire", handler: retireRoute },
  { method: "POST", path: "/automate/paused-runs/:run_id/close", handler: closeAgainRoute },
]);

/** The paused-runs part (23j): five owner routes (list, resume, reply, retire, close again), no tool, no handler. */
export const pausedRunsPart: GuiPart = Object.freeze({
  name: "paused-runs",
  tools: Object.freeze([]),
  routes: resumeRoutes,
  handlers: Object.freeze({}),
});
