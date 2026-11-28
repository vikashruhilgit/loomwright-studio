// The `gui` feature's `discard-attempt` part (phase 8 item 23s): the owner's "Discard attempt" for a Parked or
// stranded run, on the loopback API (bearer token, like every gui route; no tool, so no agent session can call it):
//
//   GET  /automate/paused-runs/:run_id/discard-plan?agent=&checkout=   the plan: exactly what a Discard would
//                                                                      remove, and what it would not; changes nothing
//   POST /automate/paused-runs/:run_id/discard   {agent, checkout, plan_id, remote} → the per-step outcomes
//
// Why: after a failed attempt (23r), starting the run cleanly took hand steps in an agent shell: delete the
// attempt's branch locally and on origin, leave a stale approval undecided (deciding it would continue a superseded
// session, the stray session 229), remove a scratch file, and live with a stale Supervisor `state.md`.
//
// What a Discard does, and only that (the owner's conditions, 2026-11-28):
// - It deletes only the attempt's own recorded branch: the run file's `## Current` `branch:`, locally only when
//   `refs/heads/<b>` exists. Never the base branch, `main`, the branch `origin/HEAD` names, a branch checked out here
//   or in any worktree, a branch the run file names a PR for (Studio cannot tell that PR is closed without a
//   connector, so it refuses: `pr_named`), or a branch whose local or origin tip is a `refs/pull/<n>/head` on origin
//   (`pr_at_tip`; unreadable PR heads refuse it, `pr_heads_unreadable`). An open `state.md`'s different branch is
//   never deleted: it may be another Supervisor session's and names no PR, so it is shown `not_run_file_branch`.
//   Those are listed under `refused` with their reason (`../loomwright/attempt-branch.ts`).
// - The remote branch goes only with `remote: true`, which the card sends only after its own second confirm, and
//   only the exact name the plan showed. A failed push is that step's `failed:` outcome; the local steps stand.
// - Every branch delete, local or on origin, is conditional on the tip sha the plan showed (`local_tips`,
//   `remote_branch.sha`, both in `plan_id`): a tip that moved after the plan is not deleted, and its step and the
//   `automate_attempt_discarded` record say `failed: tip_moved: …` with the planned and the current sha.
// - It withdraws the pending approvals held by the run's kernel run sessions (`withdrawForDiscard`): denied by the
//   kernel, with no message and no `continue` queued, so withdrawing starts no session.
// - It clears Loomwright leftovers only through Loomwright's own `janitor-report.sh act`, and only the per-row
//   actions in `DISCARD_ACTIONS` (`../loomwright/attempt-leftovers.ts`). Everything else is shown under
//   `unsupported`, never touched: whole-set janitor rows, janitor's own `none` rows, a non-terminal `state.md`
//   (`no_sanctioned_step`: Loomwright has no sanctioned close for it, gap 2, so a finding is filed), and untracked
//   paths outside `.supervisor/` (Studio deletes no file it did not create).
// - Every withdraw writes its `approval_decided` event, every finding a `loomwright_finding_filed` event, and the
//   whole Discard one `automate_attempt_discarded` event with every delete's and janitor act's outcome.
//
// Order (AC2): the plan is recomputed outside the store transaction (git and janitor are slow). One short
// transaction then re-checks the run (listed, not live, nothing queued, its state readable), compares `plan_id`
// and withdraws the approvals. Only after that commit do the slow steps run: janitor, local branch, remote branch,
// findings, then the record. While they run, Resume, Reply and a second Discard of the checkout answer 409
// `discard_running`, and the event loop's `automate-run` launch is deferred, parked `discard_running` and never
// consumed (`../automate/discard-guard.ts`); the Discard's end wakes those rows (`wakeDiscardDeferred`), so each
// runs once after it.
// Honest limit: a kernel stopped mid-way leaves the steps it had done unrecorded
// in `automate_attempt_discarded` (each git or janitor step is its own; the withdrawals are already recorded).
//
// Mechanism only (invariant 1): when to discard is the owner's. The run file and `state.md` are Loomwright's: read,
// never written, moved or deleted (invariant 4). Text read from them or from janitor is untrusted data.
import { createHash } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { withdrawForDiscard } from "../approvals/replace.js";
import { isRunId, readRunState } from "../automate/run-state.js";
import type { ContributedRoute, ContributedRouteRequest, ContributedRouteResponse } from "../features/contribution.js";
import { getRepoPolicy } from "../integrations/github/repo-policy.js";
import { NO_REF, appendEvent } from "../loop/internal.js";
import { resolvedPath } from "../protected-paths.js";
import type { Store } from "../store/index.js";
import {
  deleteLocalBranch,
  deleteRemoteBranch,
  hasLocalBranch,
  isBranchName,
  localTip,
  originHeadBranch,
  pullHeads,
  refusalOf,
  remoteHasBranch,
  untrackedOutsideSupervisor,
  worktreeBranches,
} from "../loomwright/attempt-branch.js";
import type { BranchRefusal, StepOutcome } from "../loomwright/attempt-branch.js";
import { actJanitor, janitorScriptOf, readJanitor, readSupervisorState, sortJanitorRows, supervisorRunOpen } from "../loomwright/attempt-leftovers.js";
import type { Leftover, Unsupported } from "../loomwright/attempt-leftovers.js";
import { beginDiscard, endDiscard } from "../automate/discard-guard.js";
import { isBodyObject, listPausedRuns, runActivityBlockOf, runApprovals } from "./paused-runs.js";
import type { GuiPart } from "./types.js";

/** The event kind of one Discard (its one writer is `discardRoute`). */
export const ATTEMPT_DISCARDED_EVENT = "automate_attempt_discarded";

/** The event kind of a Loomwright finding the kernel filed (its one writer is `fileFinding`). */
export const FINDING_FILED_EVENT = "loomwright_finding_filed";

/** The folder under the Studio data dir that holds the findings: inspectable markdown (invariant 8), never sent anywhere. */
export const FINDINGS_DIR = "loomwright-findings";

/** The most untracked paths a plan names; the rest are counted in one more entry. */
const MAX_UNTRACKED = 50;

/** Why a listed run can't be discarded now. A pending approval is no block: the Discard withdraws it. */
export type DiscardBlock = "run_live" | "resume_queued" | "continuation_queued" | "run_state_unreadable";

/** What `GET …/discard-plan` serves, and what `POST …/discard` must name by `plan_id`. */
export interface DiscardPlan {
  readonly run_id: string;
  readonly agent: string;
  readonly checkout: string;
  /** The attempt's local branches that exist and may go (deleted only while still at their `local_tips` sha). */
  readonly local_branch: readonly string[];
  /** Each `local_branch` entry's tip when the plan was read: the Discard deletes it only while it still points there. */
  readonly local_tips: readonly { readonly name: string; readonly sha: string }[];
  /**
   * The attempt branch `origin` has and its tip there (`sha`), deleted only with `remote: true` after the card's second
   * confirm and only while origin's tip is still `sha`, else `null`.
   */
  readonly remote_branch: { readonly name: string; readonly sha: string; readonly needs_separate_confirm: true } | null;
  /** The pending approvals of this run's kernel run sessions, withdrawn (never decided). */
  readonly approvals: readonly number[];
  /** The janitor rows acted on (`DISCARD_ACTIONS`). */
  readonly leftovers: readonly Leftover[];
  /** What the Discard does not clear, with its reason. */
  readonly unsupported: readonly Unsupported[];
  /** The attempt's branch names that are never deleted, with their reason. */
  readonly refused: readonly { readonly name: string; readonly reason: BranchRefusal }[];
  /** A hash of everything above: a POST naming another plan answers 409 `plan_changed`. */
  readonly plan_id: string;
}

/** One step of a Discard and its outcome. */
export interface DiscardStep {
  readonly step: "withdraw" | "janitor" | "local_branch" | "remote_branch" | "finding";
  readonly target: string;
  readonly outcome: StepOutcome;
}

/** Why no plan: the run is not listed for that agent and checkout, or its run state can't be read. */
type PlanError = { readonly error: "not_found" | "run_state_unreadable" };

/** The `loomwright_path` of the newest kernel run session in `checkout` (one an `automate-run` step started), or `null`. */
function newestLoomwrightPath(store: Store, checkout: string): string | null {
  const want = resolvedPath(checkout);
  const rows = store
    .prepare<[], { cwd: string | null; loomwright_path: string }>(
      `SELECT s.cwd, s.loomwright_path FROM sessions s WHERE s.loomwright_path IS NOT NULL AND s.id IN (
         SELECT CASE WHEN json_valid(w.result_json) THEN json_extract(w.result_json, '$.session_id') END
         FROM work_steps w WHERE w.key LIKE 'event:%:automate-run' AND w.status = 'done' AND w.result_json IS NOT NULL)
       ORDER BY s.id DESC`,
    )
    .all();
  return rows.find((r) => r.cwd !== null && resolvedPath(r.cwd) === want)?.loomwright_path ?? null;
}

/** The pending approvals of `runId`'s kernel run sessions in `checkout`: a launch naming a run id must name this one; a backlog launch (none) counts by checkout. */
function discardApprovals(store: Store, agent: string, checkout: string, runId: string): number[] {
  return runApprovals(store, agent, checkout)
    .filter(({ launch }) => typeof launch.run.run_id !== "string" || launch.run.run_id === runId)
    .map((a) => a.id);
}

/** The stored repo policy's default branch, else `null` (no repo, none recorded). */
function storedDefaultBranch(store: Store, repo: string | null): string | null {
  if (repo === null) return null;
  const branch = getRepoPolicy(store, repo).detected?.["default_branch"];
  return typeof branch === "string" && branch !== "" ? branch : null;
}

/** The part of the plan `plan_id` hashes: stable fields only (a janitor row by its id, which carries its state; no free-text reason that can change between reads). */
function planKey(plan: Omit<DiscardPlan, "plan_id">): string {
  const unsupported = plan.unsupported.map((u) => (u.id !== undefined ? `row:${u.id}:${u.reason.split(":")[0] ?? ""}` : `${u.reason.split(":")[0] ?? ""}:${u.what}`));
  return JSON.stringify([plan.run_id, resolvedPath(plan.checkout), plan.local_branch, plan.local_tips, plan.remote_branch === null ? null : [plan.remote_branch.name, plan.remote_branch.sha], plan.approvals, plan.leftovers.map((l) => l.id), unsupported, plan.refused]);
}

/** The plan and the janitor script it read (the POST acts with the same one). */
async function computePlan(store: Store, agent: string, checkout: string, runId: string): Promise<{ plan: DiscardPlan; script: string | undefined } | PlanError> {
  const list = listPausedRuns(store);
  if (list.unreadable.some((u) => u.agent === agent && u.checkout === checkout)) return { error: "run_state_unreadable" };
  const view = list.runs.find((r) => r.agent === agent && r.checkout === checkout && r.run_id === runId);
  if (view === undefined) return { error: "not_found" };
  const read = readRunState(checkout);
  if (!read.ok) return { error: "run_state_unreadable" };
  const current = read.runs.find((r) => r.run_id === runId)?.current ?? null;
  const state = readSupervisorState(checkout);

  // The attempt's own recorded branch is the run file's `## Current` `branch:` alone. `state.md` may be another
  // Supervisor session's (a manual /supervisor in the same checkout) and names no PR, so its branch, when it differs
  // and exists here, is only shown under `refused` (`not_run_file_branch`), never deleted.
  const candidate = current?.branch ?? null;
  const stateBranch = typeof state === "object" && supervisorRunOpen(state) && state.branch !== null && state.branch !== candidate ? state.branch : null;

  const local: string[] = [];
  const localTips: { name: string; sha: string }[] = [];
  const refused: { name: string; reason: BranchRefusal }[] = [];
  const unsupported: Unsupported[] = [];
  let remote: DiscardPlan["remote_branch"] = null;
  const kept: string[] = [];
  if (candidate !== null) {
    const name = candidate;
    const originHead = await originHeadBranch(checkout);
    const base = storedDefaultBranch(store, view.repo) ?? originHead;
    const worktrees = await worktreeBranches(checkout);
    let reason: BranchRefusal | null = !(await isBranchName(checkout, name))
      ? "not_a_branch_name"
      : (refusalOf(name, base, originHead, worktrees, checkout) ?? (current?.pr != null ? "pr_named" : null));
    let there: Awaited<ReturnType<typeof remoteHasBranch>> | null = null;
    let tip: string | null = null;
    if (reason === null) {
      // Never a branch a PR's head points at, here or on origin (owner condition 1); unreadable PR heads refuse it.
      there = await remoteHasBranch(checkout, name);
      const heads = await pullHeads(checkout);
      tip = await localTip(checkout, name);
      const tips = [tip, there.ok ? there.sha : null].filter((t): t is string => t !== null);
      if (!heads.ok) reason = "pr_heads_unreadable";
      else if (tips.some((t) => heads.shas.has(t))) reason = "pr_at_tip";
    }
    if (reason !== null) refused.push({ name, reason });
    else {
      kept.push(name);
      // Each delete is conditional on the tip read here, the one the owner is shown (`local_tips`, `remote_branch.sha`).
      if (tip !== null && hasLocalBranch(checkout, name)) {
        local.push(name);
        localTips.push({ name, sha: tip });
      }
      if (there !== null && !there.ok) unsupported.push({ what: `origin ${name}`, reason: `remote_unreadable: ${there.why}` });
      else if (there !== null && there.present && there.sha !== null) remote = { name, sha: there.sha, needs_separate_confirm: true };
    }
  }
  if (stateBranch !== null && hasLocalBranch(checkout, stateBranch)) refused.push({ name: stateBranch, reason: "not_run_file_branch" });

  const script = janitorScriptOf(newestLoomwrightPath(store, checkout));
  const leftovers: Leftover[] = [];
  if (script === undefined) {
    unsupported.push({ what: "janitor-report.sh --json", reason: "janitor_unreadable: no Loomwright install recorded for a kernel run session in this checkout" });
  } else {
    const rows = await readJanitor(script, checkout);
    if (!rows.ok) unsupported.push({ what: "janitor-report.sh --json", reason: `janitor_unreadable: ${rows.why}` });
    else {
      const sorted = sortJanitorRows(rows.rows, [runId, ...kept]);
      leftovers.push(...sorted.leftovers);
      unsupported.push(...sorted.unsupported);
    }
  }
  if (state === "unreadable") unsupported.push({ what: ".supervisor/state.md", reason: "state_unreadable" });
  else if (state !== "absent" && supervisorRunOpen(state)) {
    unsupported.push({ what: `.supervisor/state.md (status: ${state.status ?? "none"}, branch: ${state.branch ?? "none"}, session: ${state.session_id ?? "none"})`, reason: "no_sanctioned_step" });
  }
  const untracked = await untrackedOutsideSupervisor(checkout);
  if (!untracked.ok) unsupported.push({ what: "git status", reason: `untracked_unreadable: ${untracked.why}` });
  else {
    for (const path of untracked.paths.slice(0, MAX_UNTRACKED)) unsupported.push({ what: path, reason: "untracked_not_removed" });
    if (untracked.paths.length > MAX_UNTRACKED) unsupported.push({ what: `${untracked.paths.length - MAX_UNTRACKED} more untracked paths`, reason: "untracked_not_removed" });
  }

  const approvals = discardApprovals(store, agent, checkout, runId);
  const body: Omit<DiscardPlan, "plan_id"> = { run_id: runId, agent, checkout, local_branch: local, local_tips: localTips, remote_branch: remote, approvals, leftovers, unsupported, refused };
  const planId = createHash("sha256").update(planKey(body)).digest("hex").slice(0, 32);
  return { plan: { ...body, plan_id: planId }, script };
}

/**
 * The Discard plan for `runId` (AC1): what a Discard would remove and what it would not, and its `plan_id`, or why
 * there is none. Reads only: git, janitor's `--json` report, the run file and `state.md`. Never throws.
 */
export async function discardPlanOf(store: Store, agent: string, checkout: string, runId: string): Promise<DiscardPlan | PlanError> {
  const computed = await computePlan(store, agent, checkout, runId);
  return "error" in computed ? computed : computed.plan;
}

/** The finding text: what Studio found, why it left it, as inspectable markdown. `what` is one cleaned line, shown as code. */
function findingText(runId: string, checkout: string, what: string, at: string): string {
  return [
    "# Loomwright finding: no sanctioned step (no_sanctioned_step)",
    "",
    `- filed: ${at}`,
    `- by: Loomwright Studio, when the owner discarded the attempt of run ${runId}`,
    `- checkout: ${checkout}`,
    "",
    "## What Studio found",
    "",
    `    ${what}`,
    "",
    "## Why Studio left it as it is",
    "",
    "Loomwright has no sanctioned step that closes a stranded Supervisor run: `close-stranded-run.sh` runs only as its",
    "session's SessionEnd hook, `supervisor-next-step.sh` has no close or abandon flag, and `janitor-report.sh` lists no",
    "stale `running` `state.md`. Studio never edits Loomwright's files, and writing a `session_end` would forge",
    "Loomwright's log, so the file is unchanged.",
    "",
    "## What would close it",
    "",
    "A Loomwright step the owner can run for it, for example a janitor row for a stale `running` `state.md`.",
    "",
  ].join("\n");
}

/**
 * Files one finding: `<dataDir>/loomwright-findings/<YYYY-MM-DD>-<run_id>-no_sanctioned_step.md`, written once and
 * never overwritten (one already there is `skipped`), and one `loomwright_finding_filed` event naming its path.
 */
function fileFinding(store: Store, runId: string, checkout: string, what: string, at: string): { path: string; outcome: StepOutcome } {
  const kind = "no_sanctioned_step";
  const path = join(store.dataDir, FINDINGS_DIR, `${at.slice(0, 10)}-${runId}-${kind}.md`);
  try {
    mkdirSync(join(store.dataDir, FINDINGS_DIR), { recursive: true });
    writeFileSync(path, findingText(runId, checkout, what, at), { flag: "wx" });
  } catch (err) {
    const code = (err as { code?: unknown }).code;
    return { path, outcome: code === "EEXIST" ? "skipped" : `failed: ${typeof code === "string" ? code : "write_failed"}` };
  }
  appendEvent(store, FINDING_FILED_EVENT, NO_REF, { path, run_id: runId, checkout, kind }, at);
  return { path, outcome: "done" };
}

/** `GET /automate/paused-runs/:run_id/discard-plan?agent=&checkout=`: 200 the plan with its current `blocked`, or 400, 404, 409 `run_state_unreadable`. */
async function planRoute(req: ContributedRouteRequest): Promise<ContributedRouteResponse> {
  const runId = req.params.run_id ?? "";
  if (!isRunId(runId)) return { status: 400, body: { error: "invalid_run_id" } };
  const agent = req.query.agent;
  const checkout = req.query.checkout;
  if (typeof agent !== "string" || agent === "" || typeof checkout !== "string" || checkout === "") {
    return { status: 400, body: { error: "invalid_query", message: "the query is ?agent=&checkout=" } };
  }
  const plan = await discardPlanOf(req.store, agent, checkout, runId);
  if ("error" in plan) return plan.error === "not_found" ? notFound(runId, agent, checkout) : { status: 409, body: { error: plan.error } };
  const blocked: DiscardBlock | null = runActivityBlockOf(req.store, agent, checkout, runId);
  return { status: 200, body: { ...plan, blocked } };
}

function notFound(runId: string, agent: string, checkout: string): ContributedRouteResponse {
  return { status: 404, body: { error: "not_found", message: `no paused run ${runId} for ${agent} in ${checkout}` } };
}

/** The POST body, once checked. */
interface DiscardBody {
  readonly agent: string;
  readonly checkout: string;
  readonly plan_id: string;
  readonly remote: boolean;
}

/**
 * `POST /automate/paused-runs/:run_id/discard {agent, checkout, plan_id, remote}` (AC2-AC4): 200 `{run_id, agent,
 * checkout, steps}`, or why not: 400 `invalid_run_id` / `invalid_body`; 404 `not_found` (not listed, a retired run
 * included); 409 `run_live`, `resume_queued`, `continuation_queued`, `run_state_unreadable`, `discard_running` or
 * `plan_changed`, each with nothing deleted, withdrawn, acted on or written.
 */
async function discardRoute(req: ContributedRouteRequest): Promise<ContributedRouteResponse> {
  const runId = req.params.run_id ?? "";
  if (!isRunId(runId)) return { status: 400, body: { error: "invalid_run_id" } };
  const raw = req.body;
  if (
    !isBodyObject(raw) ||
    typeof raw.agent !== "string" ||
    typeof raw.checkout !== "string" ||
    typeof raw.plan_id !== "string" ||
    typeof raw.remote !== "boolean" ||
    Object.keys(raw).length !== 4
  ) {
    return { status: 400, body: { error: "invalid_body", message: "the body is {agent, checkout, plan_id, remote}" } };
  }
  const body = raw as unknown as DiscardBody;
  const { agent, checkout } = body;
  const pushRemote = body.remote === true;
  const mark = beginDiscard(checkout);
  if (mark === null) return { status: 409, body: { error: "discard_running" } };
  try {
    // Outside the transaction: git, ls-remote and the janitor report are slow.
    const computed = await computePlan(req.store, agent, checkout, runId);
    const at = req.now().toISOString();
    const settled = req.store.transaction((): ContributedRouteResponse | { plan: DiscardPlan; script: string | undefined; withdrawn: number[] } => {
      // Read again now, as Resume does: only a run the list shows is discarded.
      const list = listPausedRuns(req.store);
      const unreadable = list.unreadable.some((u) => u.agent === agent && u.checkout === checkout);
      if (!unreadable && !list.runs.some((r) => r.agent === agent && r.checkout === checkout && r.run_id === runId)) return notFound(runId, agent, checkout);
      const block: DiscardBlock | null = runActivityBlockOf(req.store, agent, checkout, runId);
      if (block !== null) return { status: 409, body: { error: block } };
      if ("error" in computed) return computed.error === "not_found" ? notFound(runId, agent, checkout) : { status: 409, body: { error: computed.error } };
      const fresh = computed.plan;
      if (body.plan_id !== fresh.plan_id) return { status: 409, body: { error: "plan_changed" } };
      const withdrawn = withdrawForDiscard(req.store, fresh.approvals, runId, at);
      return { plan: fresh, script: computed.script, withdrawn };
    });
    if ("status" in settled) return settled;
    const { plan, script, withdrawn } = settled;
    const steps: DiscardStep[] = plan.approvals.map((id) => ({ step: "withdraw", target: String(id), outcome: withdrawn.includes(id) ? "done" : "skipped" }));

    // Janitor, then the local branch, then (only with the owner's second confirm) the remote one.
    const acted = script === undefined || plan.leftovers.length === 0 ? [] : await actJanitor(script, checkout, plan.leftovers.map((l) => l.id));
    for (const { id, outcome } of acted) steps.push({ step: "janitor", target: id, outcome });
    const branches: { name: string; sha: string; outcome: StepOutcome }[] = [];
    // Each delete is conditional on the sha the plan showed: a tip that moved since is refused (`tip_moved`), not deleted.
    for (const { name, sha } of plan.local_tips) {
      const outcome = await deleteLocalBranch(checkout, name, sha);
      branches.push({ name, sha, outcome });
      steps.push({ step: "local_branch", target: name, outcome });
    }
    let remote: { name: string; sha: string; outcome: StepOutcome } | null = null;
    if (plan.remote_branch !== null) {
      const { name, sha } = plan.remote_branch;
      remote = { name, sha, outcome: pushRemote ? await deleteRemoteBranch(checkout, name, sha) : "skipped" };
      steps.push({ step: "remote_branch", target: remote.name, outcome: remote.outcome });
    }

    // Findings: one per thing Loomwright has no sanctioned step for. Shown-only items are never filed.
    const doneAt = req.now().toISOString();
    const findings: string[] = [];
    for (const item of plan.unsupported.filter((u) => u.reason === "no_sanctioned_step")) {
      const filed = fileFinding(req.store, runId, checkout, item.what, doneAt);
      if (filed.outcome === "done") findings.push(filed.path);
      steps.push({ step: "finding", target: filed.path, outcome: filed.outcome });
    }

    appendEvent(
      req.store,
      ATTEMPT_DISCARDED_EVENT,
      NO_REF,
      {
        checkout,
        run_id: runId,
        branch: branches,
        remote_deleted: remote !== null && remote.outcome === "done" ? remote.name : null,
        remote,
        approvals: withdrawn,
        leftovers: acted,
        findings,
      },
      doneAt,
    );
    return { status: 200, body: { run_id: runId, agent, checkout, steps } };
  } finally {
    endDiscard(mark);
    // Wake the launches the Discard deferred; a failure here leaves them to their own short `not_before`.
    try {
      wakeDiscardDeferred(req.store, req.now().toISOString());
    } catch {
      // The parked rows still run at `not_before` (`DISCARD_RECHECK_MS`): never mask the Discard's answer.
    }
  }
}

/**
 * Wake every queue row a Discard deferred (23s): each `pending` row whose latest `event_parked` has `reason:
 * "discard_running"` and whose `not_before` is later than `at` gets `not_before = at`, so it runs on the next tick, as
 * `releasePause` wakes the rows a pause parked. A row of another checkout whose Discard still runs is parked again by
 * its launch (the mark is per checkout). Returns how many rows it woke.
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

export const discardAttemptRoutes: readonly ContributedRoute[] = Object.freeze([
  { method: "GET", path: "/automate/paused-runs/:run_id/discard-plan", handler: planRoute },
  { method: "POST", path: "/automate/paused-runs/:run_id/discard", handler: discardRoute },
]);

/** The discard-attempt part (23s): two owner routes (the plan, the discard), no tool, no handler. */
export const discardAttemptPart: GuiPart = Object.freeze({
  name: "discard-attempt",
  tools: Object.freeze([]),
  routes: discardAttemptRoutes,
  handlers: Object.freeze({}),
});
