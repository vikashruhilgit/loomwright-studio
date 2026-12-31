// The `automate` feature's launch (phase 8 item 20b, D44, which supersedes D43's
// "the playbook's own run session runs `/automate`; no kernel tool or approval
// starts a session"): the KERNEL starts Loomwright's commands for a live
// playbook's crew member, as ordinary kernel-owned SDK sessions. Four kinds
// (D44, extended by D45 to `review_pr` and `merge_parked`; phase 8
// item 22g; `resume`, item 23j), one path, one payload key and one work step:
//   - `backlog`: `/automate` over the tickets `kernel_automate_prepare` wrote
//     (the default when the payload names no `kind`, so an event queued before
//     the kinds existed still launches);
//   - `review_pr`: `/loomwright:review-pr <pr url>`, queued by `kernel_pr_route`
//     on an `automate_fix` or `review_pr` answer (`./routing.ts`);
//   - `merge_parked`: `/loomwright:automate --merge-parked <run_id>`, queued by
//     `kernel_automate_merge_check` on a `go` (`./runner.ts`);
//   - `resume`: `/loomwright:automate --resume <run_id> --inline-phases`, queued
//     by the owner's Resume on a paused or stranded run (`../gui/paused-runs.ts`),
//     attributed to the kernel run that last drained the checkout; it starts only
//     while that run is still `paused`, or `running` with no live lock holder
//     (23l, `run_not_paused`), and no other run is live (`run_live`).
//
// The path, end to end:
//   1. a crew session's kernel tool (for `resume`, the owner's route) queues ONE `message` event whose payload is
//      `{agent, automate_run: KernelRunPayload}`: the kind, the repo, the
//      checkout, the attribution and, per kind, the backlog path, the PR number
//      (and, for a fix, at most one owner comment by kind, id and kernel-built URL)
//      or the run id. No text from a ticket, a comment or a PR is in it;
//   2. the brain's `message` handler routes a payload with `automate_run` here
//      (`handleAutomateRun`), beside its `playbook` route (a plain message never
//      carries the key); it routes on the key, never on the kind;
//   3. the handler starts the session through the session manager the loop gave
//      it (`EventContext.sessions`, never imported). The prompt is kernel-built
//      from checked fields only: `/loomwright:automate --backlog <path>
//      --inline-phases` (safe mode: no auto merge, no fan out); or
//      `/loomwright:review-pr <url>` with the URL built from the repo and number
//      (`pullUrlOf`), followed, when the payload names the owner's comment and
//      the launch's own re-read finds it still the owner's, by the kernel's fixed
//      instruction line and that comment's body wrapped as data and bounded
//      (`./owner-comment.ts`, phase 8 item 26a); or the merge command with the run id and, only where
//      `loomwrightMergeFlags` returns it for the repo at launch, the owner's
//      recorded trust flag (never a flag from the payload). cwd the crew member's
//      checkout, agent the crew member, playbook, version and task the calling
//      session's, model the calling session's (the playbook version's model:
//      invariant 1, never the crew member's settings model), and the kind's run
//      policy with the crew member's own `never` list. The session is therefore
//      one of the playbook's: Stop and Kill, the budget and the cap, the rail and
//      the approval gate all apply (invariants 2 and 3), and its events and
//      tokens count against the crew member and the playbook.
//
// The run policies (`AUTOMATE_RUN_POLICY`, `REVIEW_PR_RUN_POLICY`,
// `MERGE_PARKED_RUN_POLICY`) are frozen kernel constants. None is ever read
// from, or written into, a charter or a settings file, and the crew member's
// own policy holds none of them (the crew session has no `Skill` and no shell
// grant). The kernel never merges (invariant 4): the only merge is Loomwright's
// own gate inside the merge command, which its driver script runs and the rail
// sees only as `bash <driver>`; a direct merge stays `merge_blocked`. All
// three grant the same Claude tools and the same subcommand prefixes, what
// `/automate --inline-phases` and `/review-pr` need to ask for (never bare `git`
// or `gh`: `git config core.fsmonitor`, `git -c`,
// `gh release`, `gh secret`, `gh workflow` and `gh repo edit` would run or write
// past the rail in a session that reads untrusted ticket or PR text), and differ
// only in their driver script names. None changes
// the rail or the gate: a push is held, a merge denied, the crew
// member's `never` boundary applies. What each DOES allow is exactly its list. Three
// exposures remain, all for the rail and not for these policies: `gh api` is
// matched on the prefix, so `gh api -X POST ...` is allowed and the rail does not
// hold it; `gh pr ready|reopen|update-branch|lock` and `gh issue` writes are
// not in the rail's outward set; and a listed git subcommand still has forms that
// run a program or write a file the rail does not read (`git fetch --upload-pack=<cmd>`,
// `git diff --output=<path>`, hooks on `git commit` / `git checkout`). `git fetch`
// stays listed because Loomwright's Supervisor ACQUIRE runs `git fetch origin <base>`.
// The rail would have to read arguments (follow-up). See the open points in
// `docs/architecture/automate.md`. The rail still denies any Bash command with a
// shell metacharacter, which a real run may hit (also an open point there).
// Loomwright's own driver and helper scripts are admitted by exact path only
// (`loomwrightScripts`, phase 8 item 22g): the session manager builds the paths
// under the install the session loads, so this module never resolves an install.
// When that install cannot be resolved, or its `scripts/` cannot be read, the
// manager refuses the start with a Loomwright `SessionError` (a code starting
// `loomwright_`, no row); the step stores `loomwright_unresolved: <code>:
// <message>` and starts nothing (fail closed, never a broader grant). Every
// other error, an admission (budget or cap) refusal among them, is rethrown.
//
// Single drain (invariant 4): the handler starts nothing while Loomwright's run
// state reads live or cannot be read, or while a run session it started (of any
// kind) for the same crew member and checkout has not ended (Loomwright's lock
// lags the start), and stores why. It is idempotent: ONE work step, so a
// redelivery returns the stored result and starts no second session.
// While the owner's Discard attempt clears the checkout (23s) it stores nothing: the launch is deferred
// (`deferForDiscard`), parked like an admission refusal, and runs once the Discard ends.
//
// Declared checks (phase 8 item 25d): a `backlog`, `resume` or `review_pr` run's policy carries the checks the repo
// declares on its base branch (`declaredChecks`, `./declared-checks.ts`), read at each launch or continuation from the
// base commit current then through the checkout's committed reads (`committedReads`,
// `loomwright/run-state-checkout.ts`), never the working tree. The session gate admits exactly those command lines
// (`declared_check`); the merge kinds get none. Each start appends one `run_declared_checks` event for the run session,
// which also names each admitted check whose executable the kernel's own PATH (the env every run session inherits)
// cannot find (`unrunnable`, phase 8 item 27a): the check stays admitted, the owner reads the gap before the run hits it.
//
// This module starts no process and merges nothing. Its one GitHub call is a
// read: a `review_pr` run whose payload names the owner's comment reads that one
// comment through the loop's client (`EventContext.github`, never built here) in
// the step, before the start call; its body goes into the prompt only wrapped as
// data and bounded, and into nothing stored. Its only effect is one start call on
// the session manager the loop passes in, then the run's
// `run_declared_checks` event, which cannot fail the step. D111: a superseded stop answer's start also appends one
// `run_answer_retargeted` event and one notification, and one it cannot deliver stores its skip with one
// `run_answer_undelivered` event and one notification (`retargetAnswer`). The `studio` CLI loads it
// through the brain's handler, so it imports only types, the status helpers,
// `SessionError` and `AdmissionRefusedError` (the 23s Discard deferral) in `sessions/types.ts`, the loop's
// `internal.ts` leaf, the notification recorder (`../notifications/record.ts`, D111), node `path` and `os` (the host name), `sessions/kernel-env.ts`'s claim holder (28g), the agent readers, the repo-policy module (`isRepoName`,
// `loomwrightMergeFlags`, `getRepoPolicy`), the Loomwright checkout readers and this feature's files
// (`./owner-comment.ts` among them, which brings the GitHub connector row and the brain's
// `wrapUntrusted` and `cutChars`): never the Agent SDK, the session manager or `kernel.ts`.
import { readRunText } from "../fence/read-plain.js";
import { join, resolve, sep } from "node:path";
import { PARALLEL_AUTH_PROVIDER, isParallel, runFileParallel, runFlagWords, runFlagsOf } from "./run-flags.js";
import type { RunFlags } from "./run-flags.js";
import { getAgent } from "../agents/registry.js";
import { readAgentSettings } from "../agents/settings.js";
import { host } from "../host/current.js";
import { getRepoPolicy, isRepoName, loomwrightMergeFlags, TRUST_UNPROTECTED_FLAG } from "../integrations/github/repo-policy.js";
import { handRequiredChecks } from "../loomwright/required-checks.js";
import { linkCoordinator, runsAtStart } from "../loomwright/coordinator-link.js";
import { versionModelOf } from "../playbooks/runs.js";
import type { Store } from "../store/index.js";
import { appendEvent, isPositiveId, messageOf } from "../loop/internal.js";
import type { EventContext, EventSessions } from "../loop/types.js";
import { resolvedPath } from "../protected-paths.js";
import { AdmissionRefusedError, ENDED_STATUSES, RUN_WAKE_NOTE_MAX, SessionError, hasEnded, isContinuableStatus } from "../sessions/types.js";
import type { SessionHandle, ToolPolicy } from "../sessions/types.js";
import { claimOwnersFor, studioClaimHolder } from "../sessions/kernel-env.js";
import { prClaimOf } from "../playbooks/types.js";
import type { PrClaim } from "../playbooks/types.js";
import { doubleDrainReason, isRunId, pausedRuns, summarizeRuns } from "./run-state.js";
import { readActiveRunState } from "./retired-runs.js";
import { deadLockOf, releaseKernelLock } from "../loomwright/run-lock.js";
import { discardRunningIn } from "./discard-guard.js";
import { RUN_QUEUE_RECHECK_MS, RUN_QUEUED, checkoutBusy, queueGate } from "./run-queue.js";
import { committedReads } from "../loomwright/run-state-checkout.js";
import { wakeReasonNote, wakeStartReason } from "../loomwright/coordinator-wake.js";
import { ownerStoppedIn, ownerStoppedNote } from "../loomwright/lane-owner-stop.js";
import type { StartReason } from "../sessions/start-reason.js";
import { pageRunRefusal } from "../loomwright/project-crew.js";
import { NOTHING_LEFT, planAtTurn } from "../loomwright/plan-turn.js";
import { declaredCheckWords, readDeclaredChecks, unrunnableDeclaredChecks } from "./declared-checks.js";
import type { DeclaredChecksRead } from "./declared-checks.js";
import { automateInvocation } from "./tickets-to-items.js";
import { commentUrlOf, fixCommentPrompt, identityOf, isFixCommentKind, readOwnerComment } from "./owner-comment.js";
import type { FixCommentOutcome, FixCommentRef } from "./owner-comment.js";

// The payload key that marks a `message` event as a kernel-started Loomwright run (any kind); it lives in the
// SQL-only leaf `./run-sessions.ts` so the approvals store can name it without importing this module.
import { AUTOMATE_RUN_KEY, AUTOMATE_RUN_SESSION_IDS, isStopAnswerPayload, lastSessionMessage, laterRunSessionOf, laterRunSessionsOf, queuedStopAnswerOf, retargetedAnswerPrompt, runLaunchOf } from "./run-sessions.js";
import type { RunLaunch } from "./run-sessions.js";
import { stepWakeNote } from "../sessions/run-steps.js";
import { continueWakeNote, recoveryWakeNote } from "../loomwright/coordinator-recovery.js";
import { MAX_NOTIFICATION_BODY, MAX_NOTIFICATION_TITLE, recordNotification } from "../notifications/record.js";
export { AUTOMATE_RUN_KEY };

/** The kinds of kernel-started run, closed in code. An `automate_run` payload with no `kind` is a `backlog` run. */
export const AUTOMATE_RUN_KINDS = Object.freeze(["backlog", "review_pr", "merge_parked", "resume"] as const);

/** One of `AUTOMATE_RUN_KINDS`. */
export type AutomateRunKind = (typeof AUTOMATE_RUN_KINDS)[number];

/**
 * What every kind carries: the repo, the cwd and who the session is attributed to. A playbook run (D44) names its
 * playbook and the crew session whose tool call queued it; a page run (lq2, D56: the project's Manager's run, started
 * from the Loomwright page) names its saved workspace instead, and no playbook or source session.
 */
interface RunAttribution {
  readonly repo: string;
  /** The crew member's checkout of the repo (the run's cwd). */
  readonly checkout: string;
  /** The playbook, or `null` for a page run. */
  readonly playbook: number | null;
  readonly playbook_version: number | null;
  readonly task: number | null;
  /** The crew session whose tool call queued the run (its row names the model the run uses), or `null` for a page run. */
  readonly source_session: number | null;
  /** lq2: a page run's saved workspace (its Manager slot is the run's grant); absent or `null` for a playbook run. */
  readonly workspace_id?: number | null;
  /** lq2: who started a page run (the owner, through the cockpit's `automate` action). */
  readonly started_by?: "owner";
}

/** What `kernel_automate_prepare` queues under `AUTOMATE_RUN_KEY`. Kernel-built; ticket text is never in it. */
export interface AutomateRunPayload extends RunAttribution {
  /** Absent (an event queued before the kinds existed) or `backlog`. */
  readonly kind?: "backlog";
  /** Absolute path of the `_BACKLOG.md` the run reads. */
  readonly backlog: string;
  /** lq8 (D60): a page run's Loomwright flags, checked numbers (`./run-flags.ts`); absent for a playbook run. */
  readonly flags?: RunFlags;
}

/**
 * What `kernel_pr_route` queues for a fix: the PR by repo and number and, when the
 * route found the owner's triaged comment (phase 8 item 26a), that comment by kind,
 * id and kernel-built URL. Comment and PR text are never in it: the launch re-reads
 * the comment (`./owner-comment.ts`).
 */
export interface ReviewPrRunPayload extends RunAttribution {
  readonly kind: "review_pr";
  readonly pr: number;
  readonly comment?: FixCommentRef;
}

/** What `kernel_automate_merge_check` queues on `go`: the parked run's id (`isRunId`). No flag: the trust flag is read again at launch. */
export interface MergeParkedRunPayload extends RunAttribution {
  readonly kind: "merge_parked";
  readonly pr: number;
  readonly run_id: string;
}

/**
 * What the owner's Resume queues (phase 8 item 23j): one paused run by its id
 * (`isRunId`), attributed to the crew member, playbook and source session of the
 * kernel run that last drained the checkout (`./resume.ts`). The run continues
 * with `/loomwright:automate --resume <run_id> --inline-phases`, safe mode.
 */
export interface ResumeRunPayload extends RunAttribution {
  readonly kind: "resume";
  readonly run_id: string;
  /**
   * D63: set only by the kernel's coordinator wake (`../loomwright/coordinator-wake.ts`), never by an owner route: the
   * linked parallel run (`lane_runs.id`) whose coordinator this resume brings back for its lanes' events. Such a resume
   * runs under the run's own lanes in flight (`ResumeAs.coordinator`), and only while that run still reads `running`.
   */
  readonly coordinator_wake?: number;
  /**
   * D114: set only with `coordinator_wake`, by a kernel run step's end (`../sessions/run-steps.ts` `settle`): the step's
   * id, never its words. The launch re-reads that step's end from the kernel's ledger (`stepWakeNote`) and, when it
   * failed or reported STOPPED, gives the session the reason in its system prompt.
   */
  readonly wake_step?: string;
  /**
   * D123: set only with `coordinator_wake`, by a recovery wake (`../loomwright/coordinator-recovery.ts`): the coordinator
   * session whose CLI died mid-turn, never its words. The launch re-reads that death from the ledger (`recoveryWakeNote`).
   */
  readonly wake_recovery?: number;
  /** D123: set only with `coordinator_wake`, by the owner's Continue: its `lane_continue_requested` event (`continueWakeNote`). */
  readonly wake_continue?: number;
}

/** Any `automate_run` payload. */
export type KernelRunPayload = AutomateRunPayload | ReviewPrRunPayload | MergeParkedRunPayload | ResumeRunPayload;

/** A checked payload: its kind always set, and the event's agent. */
type Run =
  | (Omit<AutomateRunPayload, "kind"> & { readonly kind: "backlog"; readonly agent: string })
  | (ReviewPrRunPayload & { readonly agent: string })
  | (MergeParkedRunPayload & { readonly agent: string })
  | (ResumeRunPayload & { readonly agent: string });

/** The web URL of a pull request, built from a checked repo name and number (never taken from GitHub's answer or a comment). */
export function pullUrlOf(repo: string, pr: number): string {
  return `https://github.com/${repo}/pull/${pr}`;
}

/** The Bash prefixes every run policy grants (never bare `git` or `gh`; see the module comment). */
const RUN_BASH_PREFIXES: readonly string[] = Object.freeze([
  // git: the subcommands the run uses and the rail reads. A prefix matches on a
  // word boundary (`git commit` admits `git commit -m x`, not `git commit-tree`).
  "git status", "git diff", "git log", "git show", "git add", "git commit", "git checkout", "git switch", "git branch", "git fetch",
  "git push", "git rev-parse", "git worktree", "git stash", "git merge-base", "git ls-files",
  // 25c: reads (`git remote -v` only as the whole command, `EXACT_RUN_PREFIXES`), and the confined forms: `git rm` /
  // `git mv` inside the checkout and its worktrees, `git merge <local-branch> [--no-ff] [-m <msg>]`
  // (`sessions/run-confinement.ts`, checked by the session gate). `git -C <dir>` is no prefix: the policy judges
  // `git -C <dir> <rest>` as `git <rest>` with `<dir>` confined.
  "git ls-tree", "git ls-remote", "git remote -v", "git merge", "git rm", "git mv",
  // gh: reads and the PR / issue work; no release, secret, workflow or repo edit / delete.
  "gh pr", "gh issue", "gh api", "gh repo view", "gh auth status", "gh run view",
  "ls", "cat", "pwd", "date", "mkdir", "test", "wc", "head", "tail", "grep", "sleep", "jq", "od",
  // 25c: file operations, each confined to the checkout and its worktrees with a closed option set.
  "rm", "mv", "chmod",
  // 28q (owner-approved 2026-12-06, Loomwright 18.9.1): `cp` with no option, every operand confined as `mv`'s; and the
  // worker's syntax check `bash -n <file>`, exactly three words (`syntaxCheckShape`, `sessions/run-confinement.ts`).
  // `bash` alone is never a prefix: `bash -c`, `bash -x` and `bash <file>` match nothing here.
  "cp", "bash -n",
]);

/**
 * The Claude tools every run policy grants. 25c: `TaskOutput` (the Execute Manager waits on a background worker)
 * and `Monitor`, admitted only as a shell watch whose `command` is decided as a Bash call (`ws`, an outward
 * WebSocket, is refused). `SendMessage` is not granted (`RUN_TOOL_DENIALS_OBSERVED`, `run-exclusions.ts`).
 */
const RUN_TOOLS: readonly string[] = Object.freeze(["Skill", "Read", "Write", "Edit", "Glob", "Grep", "Bash", "Agent", "AskUserQuestion", "TaskOutput", "Monitor"]);

/**
 * The Loomwright driver and helper scripts the `/automate` run calls, by basename
 * under the active install's `scripts/` (phase 8 item 22g, AC15). Derived from the
 * 17.38.0 install with `grep -ohE 'scripts/[A-Za-z0-9_.-]+\.sh'` over
 * `commands/automate.md`, `skills/automate-loop/` and `scripts/automate-next-step.sh`,
 * leaving out `test-*.sh`, the Loomwright-repo-only scripts (`bump-version.sh`,
 * `release-refold.sh`, `check-doc-currency.sh`, `build-capabilities.sh`) and the
 * host project's `ci-local.sh`; plus `review-heal-next-step.sh`, which the run's
 * review-heal drain calls. Also left out, because each acts past the kernel when
 * the session calls it directly and safe mode (inline phases, no lanes)
 * never needs it: `automate-lanes.sh` (`lane-launch` starts headless `claude -p`
 * lanes, invariant 2; 25c admits its read-only `scope-outside` alone, to the inline
 * phases only, `INLINE_PHASE_SCRIPTS`), `automate-wave.sh` (`wave-build` pushes and opens a PR
 * past the approval gate), `automate-merge-watch.sh` (a detached
 * watcher whose close-out pushes a trail PR and posts a webhook; the driver arms
 * it itself) and `lane-sampler.sh` (a `--parallel` wave's sampler: only the
 * coordinator runs it, `AUTOMATE_PARALLEL_SCRIPTS`). An admitted script's own merging, pushing or spawning subcommands are
 * refused too (`LOOMWRIGHT_DENIED_SUBCOMMANDS`, `sessions/loomwright-scripts.ts`).
 * A script the run calls by another path, or that is not listed, stays denied (a
 * live-run finding, never a wider grant).
 */
const AUTOMATE_SCRIPTS: readonly string[] = Object.freeze([
  "automate-dismissed.sh", "automate-helpers.sh", "automate-next-step.sh", "classify-risk.sh", "fix-floor.sh",
  "guard-lane-wait-armed.sh", "lane-policy.sh", "meta-sync.sh", "progress-line-match.sh", "read-token-ledger.sh",
  "resolve-base-branch.sh", "review-heal-next-step.sh", "rules-gate-verdict.sh", "run-lock.sh",
  // 28j: Loomwright 18.2.0's PR claim (the drain's fix worker asserts it before each push) and the structural guard's
  // restore, each allow-only (`LOOMWRIGHT_ALLOWED_SUBCOMMANDS`).
  "adapters/pr-claim.sh", "guard-backstop.sh",
]);

/**
 * The scripts the inline phases call (phase 8 item 23k, owner-approved 2026-11-17).
 * Under `--inline-phases` the run executes `/autonomous --single-iteration`, which
 * runs `/launch-pad` and `/supervisor` in the same session; the first live resume
 * was denied `supervisor-next-step.sh` and `launch-pad-phase.sh`. Derived from the
 * 17.38.0 install with the same grep over `commands/{autonomous,launch-pad,supervisor}.md`,
 * `agents/{supervisor,launch-pad,execute-manager,worker,context-keeper,code-reviewer,plan-reviewer,orchestrator,rubric-grader}.md`,
 * `skills/{autonomous-loop,async-orchestration,supervisor-readiness,state-management,workflow-management,supervisor-config,qa-gates}/`,
 * `scripts/supervisor-next-step.sh` and `scripts/launch-pad-phase.sh` (44 names
 * beyond `AUTOMATE_SCRIPTS`), each read one by one. Admitted: local bookkeeping
 * under `.supervisor/`, readers, local checks, and the Supervisor driver, which
 * only checks out branches locally and hands `git push` / `gh pr create` back to
 * the session, where the rail and the approval gate see them. Left out, each for
 * its reason (a kernel-owned path for each is 23m):
 * - start a `claude` process the kernel does not own (invariant 2):
 *   `dispatch-pr-review.sh`, `hook-dispatch-on-pr-create.sh`, and every `automate-lanes.sh`
 *   subcommand but `scope-outside` (`lane-launch`, `phase-launch`; the allow-only
 *   `LOOMWRIGHT_ALLOWED_SUBCOMMANDS` admits `scope-outside` alone, 25c);
 * - post outward past the approval gate (invariant 3): `send-webhook.sh`;
 * - run shell command lines read from files the session can write (the brief, the
 *   rules), which the per-command rail never sees (invariant 3): `run-ground-truth.sh`
 *   (`bash -c` of the brief's lines), `rules-check.sh` and `worker-rule-selfcheck.sh`
 *   (`bash -c` of each rule's check);
 * - run project code (25d's class, not admitted here): `run-pin-mutations.sh` runs the
 *   pinned test files (`bash "$1"`), no `eval` or `bash -c` (corrected in 25c);
 * - not needed by any step a kernel run takes: `run-benchmark.sh`, which runs no `claude`
 *   and no file-borne command line (18.1.2 validates a fixed corpus with `jq`; corrected
 *   in 25c), and only feeds an advisory `benchmark_result`;
 * - persistent memory and contract writes Loomwright keeps for a human-approved
 *   fact (invariant 3): `write-project-memory.sh`, `write-agent-memory.sh`, `write-system-contract.sh`;
 * - a hook the harness fires, never the session: `reproject-state-on-terminal.sh`;
 * - repo-only, or not in the install: `bump-version.sh`, `check-doc-currency.sh`, `ci-local.sh`, `validate-version.sh`.
 * `release-refold.sh` was left out here until 23q on the belief that the driver runs it; it does not: FINALIZE
 * tells the session to run it before any push (seen live in session 224, `release_refold_refused`). It is admitted
 * now, and the session gate refuses it while the project has a `scripts/bump-version.sh` for it to run
 * (`loomwright/release-refold-gate.ts`).
 * A session's own `--skip-children-check` or `--skip-preflight-sync` is refused
 * (`LOOMWRIGHT_DENIED_SUBCOMMANDS`): those are the owner's flags, never the run's.
 *
 * 25c (read from 18.1.2, 2026-11-22) adds four the inline Launch Pad and Supervisor call,
 * for the backlog and resume kinds only (they run those phases; `review_pr` and the merge
 * kinds do not):
 * - `gate-auto.sh` `decide|record|list` only (`LOOMWRIGHT_ALLOWED_SUBCOMMANDS`): it starts
 *   no `claude`; it answers a lane-catalog `auto` gate from fixed reads and records the
 *   answer through `automate-helpers.sh progress-append` (live: LP-SAVE answered by the
 *   model instead, event 37984);
 * - `phase45-ci-read.sh`: one read of a PR's required checks (gh reads, no write);
 * - `reconcile-jobs.sh`: moves a stranded brief within `.supervisor/jobs/` (in-progress to
 *   done or failed) and reads `.supervisor/automate/` run files; it writes nothing under
 *   `.supervisor/automate/`, never stamps a requirement, pushes nothing and starts no
 *   `claude` (its base-branch lookup is `resolve-base-branch.sh`, already admitted);
 * - `automate-lanes.sh` `scope-outside` only (`LOOMWRIGHT_ALLOWED_SUBCOMMANDS`): Launch Pad's
 *   LP-SCOPE read of a brief's paths outside the item's Touches.
 */
const INLINE_PHASE_SCRIPTS: readonly string[] = Object.freeze([
  "supervisor-next-step.sh", "launch-pad-phase.sh",
  // 25c: allow-only subcommands for the first and last (`LOOMWRIGHT_ALLOWED_SUBCOMMANDS`).
  "gate-auto.sh", "phase45-ci-read.sh", "reconcile-jobs.sh", "automate-lanes.sh",
  "build-state.sh", "emit-progress-event.sh", "check-children-settled.sh", "guard-finalize-publish.sh",
  "reconcile-resume-state.sh", "heal-review-scope.sh", "checkpoint.sh", "worktree-audit.sh", "worktree-salvage.sh",
  // 23q: FINALIZE runs it before any push; the session gate admits it only while the project has no bump script.
  "release-refold.sh",
  "verify-provides.sh", "exec-acceptance-hash.sh", "module-shape-facts.sh",
  "read-lessons.sh", "read-orientation.sh", "read-postmortem.sh", "read-project-memory.sh", "read-rules.sh", "read-system-contract.sh",
  "twin-graph.sh", "build-repo-map.sh", "build-context-digest.sh", "build-insights.sh",
  // 28j: Loomwright 18.3.0's Execute Manager links each worker worktree to the run root (allow-only).
  "run-root.sh",
  // 28q (owner-approved 2026-12-06, Loomwright 18.9.1): Phase 4.5's rules-store audit line, which never writes and whose
  // engine (audit-rules.sh) lints each rule's check as text without running it; and the per-seat provider resolver,
  // allow-only `seat|seats|write-seats` (`LOOMWRIGHT_ALLOWED_SUBCOMMANDS`), which reads routing config and never runs
  // a provider (a routed seat's provider call, `lens-run.sh`, stays unlisted).
  "rules-audit-line.sh", "resolve-routing.sh",
]);

/** A `/automate --inline-phases` run's scripts: the engine's and its inline phases' (23k). */
const AUTOMATE_RUN_SCRIPTS: readonly string[] = Object.freeze([...AUTOMATE_SCRIPTS, ...INLINE_PHASE_SCRIPTS]);

/**
 * The run session's policy: what `/automate --inline-phases` is allowed to ask for.
 * Frozen, and never written into a charter. The rail and the approval gate run on
 * top of it unchanged, and the crew member's `never` list is added at the start.
 * Bash is gated by the prefixes and by `loomwrightScripts`: the session manager
 * admits `bash <path>` for each listed script only at its exact path under the
 * install the session loads (`sessions/loomwright-scripts.ts`), never `bash` as a
 * prefix (that would let `bash -c` run anything past the rail), and refuses the
 * start when that install's `scripts/` cannot be read.
 */
export const AUTOMATE_RUN_POLICY: ToolPolicy = Object.freeze({
  allowedTools: RUN_TOOLS,
  allowedBashPrefixes: RUN_BASH_PREFIXES,
  loomwrightScripts: AUTOMATE_RUN_SCRIPTS,
  // Safe mode (D44): the driver never takes `--merge-parked`, the trust flag or a mode but `safe` (`LOOMWRIGHT_DRIVER_ARGUMENTS`).
  loomwrightDriverProfile: "automate_run",
});

/**
 * The scripts `/loomwright:review-pr` calls, by basename (AC15). Derived from the
 * 17.38.0 install with the same `grep -ohE 'scripts/[A-Za-z0-9_.-]+\.sh'` over
 * `commands/review-pr.md`, `skills/review-heal/` and
 * `scripts/review-heal-next-step.sh`, leaving out the repo-only scripts
 * (`bump-version.sh`, `release-refold.sh`) and three that act past the kernel:
 * `dispatch-pr-review.sh` and `dispatch-pr-postmortem.sh` each start a detached
 * headless `claude` process (a session the kernel does not own, invariant 2),
 * and `send-webhook.sh` posts outward past the approval gate (invariant 3).
 * `automate-helpers.sh`'s merging, pushing and spawning subcommands are refused
 * here as in every run policy (`LOOMWRIGHT_DENIED_SUBCOMMANDS`).
 */
const REVIEW_PR_RUN_SCRIPTS: readonly string[] = Object.freeze([
  "automate-helpers.sh", "ci-run-probe.sh", "classify-bot-review.sh", "drain-gh-read.sh", "drain-rounds.sh",
  "drain-subfloor-decision.sh", "fix-floor.sh", "guard-arm.sh", "notify-desktop.sh", "pr-postmortem-gather.sh",
  "review-heal-next-step.sh", "rules-gate-verdict.sh", "wait-for-checks.sh", "wrap-external-text.sh",
  // 23q: the drain runs it before each push; the session gate admits it only while the project has no bump script.
  "release-refold.sh",
  // 28j: the default `/review-pr` loop's PR claim calls and the structural guard's restore, each allow-only.
  "adapters/pr-claim.sh", "guard-backstop.sh",
  // 28q: the per-seat provider resolver, allow-only `seat|seats|write-seats`, as for the inline phases.
  "resolve-routing.sh",
]);

/**
 * The `review_pr` run session's policy: what `/loomwright:review-pr <url>` (the
 * triage fix: it heals and never merges) is allowed to ask for. The same tools and
 * prefixes as `AUTOMATE_RUN_POLICY`; its own driver scripts. Frozen, never written
 * into a charter; the rail, the gate and the crew member's `never` list apply.
 */
export const REVIEW_PR_RUN_POLICY: ToolPolicy = Object.freeze({
  allowedTools: RUN_TOOLS,
  allowedBashPrefixes: RUN_BASH_PREFIXES,
  loomwrightScripts: REVIEW_PR_RUN_SCRIPTS,
});

/**
 * The scripts `/loomwright:automate --merge-parked <run_id>` calls, by basename
 * (AC15). `AUTOMATE_SCRIPTS` (the same command file, skill and driver, and the
 * same exclusions) without `review-heal-next-step.sh` (a merge runs no drain) and
 * without the inline phases' scripts (a merge runs no phase). The
 * merge itself is Loomwright's `gate-eval` inside the driver; the session's own
 * `automate-helpers.sh gate-eval` is refused (`LOOMWRIGHT_DENIED_SUBCOMMANDS`).
 */
const MERGE_PARKED_RUN_SCRIPTS: readonly string[] = Object.freeze(
  AUTOMATE_SCRIPTS.filter((name) => name !== "review-heal-next-step.sh"),
);

/**
 * The `merge_parked` run session's policy: what Loomwright's merge of ONE parked
 * item through its own gate is allowed to ask for. The same tools and prefixes as
 * `AUTOMATE_RUN_POLICY`; its own driver scripts. The gate's merge runs inside the
 * driver; a direct merge is still `merge_blocked` (D40). Frozen, never written into
 * a charter; the rail, the gate and the crew member's `never` list apply.
 */
export const MERGE_PARKED_RUN_POLICY: ToolPolicy = Object.freeze({
  allowedTools: RUN_TOOLS,
  allowedBashPrefixes: RUN_BASH_PREFIXES,
  loomwrightScripts: MERGE_PARKED_RUN_SCRIPTS,
  // The driver's `--merge-parked` entry only: no `--start` / `--resume`, no mode, no trust flag (`LOOMWRIGHT_DRIVER_ARGUMENTS`).
  loomwrightDriverProfile: "merge_parked",
});

/**
 * `MERGE_PARKED_RUN_POLICY` for a repo whose owner recorded the trust-unprotected
 * choice: the same, except the driver may take the trust flag, which the skill
 * passes on as the command received it. The launch picks it only when the
 * prompt it builds carries the flag (`loomwrightMergeFlags`, read at launch), so
 * a session can never add the flag the owner did not record (AC2).
 */
export const MERGE_PARKED_TRUSTED_RUN_POLICY: ToolPolicy = Object.freeze({
  ...MERGE_PARKED_RUN_POLICY,
  loomwrightDriverProfile: "merge_parked_trust_unprotected",
});

/**
 * lq8 (D60): the scripts a parallel run's coordinator calls (Loomwright 18.11.0, `skills/automate-loop/lanes.md`): the
 * backlog run's (`AUTOMATE_RUN_SCRIPTS`: the coordinator runs the same start, intake, gates and resume reconcile), plus
 * `automate-lanes.sh` (the lanes; `COORDINATOR_ALLOWED_SUBCOMMANDS` lists which subcommands), `automate-wave.sh`
 * (`wave-build` only: pushes the wave branch and opens the wave PR, owner question e), `automate-budget.sh` (`fit`
 * only, the wave's usage-budget check), `automate-trail.sh` (the trail PR helper the close-out names) and
 * `lane-sampler.sh` (step 7, Loomwright 18.16.1: the wave's fleet sampler, which runs the owner's machine hold rule each
 * sample, `automate-hold.sh tick-run`, D70). The sampler is admitted only as `--parent-run-id <this run> --parent-pid
 * <digits>` (`LANE_SAMPLER`, `sessions/loomwright-scripts.ts`). It was left out until 2026-12-12 as "posts a webhook
 * past the approval gate", which did not hold: its notifications go through `send-webhook.sh`, which posts only to the
 * webhook URL the owner set in user-scope `egress.json` (or `LOOMWRIGHT_WEBHOOK_URL`), the same path the admitted
 * `automate-lanes.sh` takes (`automate-lanes.d/notify-guards.sh`). Refusing it meant D70's hold never ran mid-wave
 * (events 98411, 98860, 108450).
 *
 * Hand-kept, not derived: `capabilities.json` declarations drive only cockpit starts (#432, `loomwright/action-policy.ts`),
 * Loomwright 18.16.1 declares no scripts, and Loomwright main's `/automate` declaration (#1162) is keyed to
 * `commands/automate.md`'s text, so it names none of `lanes.md`'s coordinator scripts (this one, `automate-wave.sh`,
 * `automate-budget.sh`, `automate-trail.sh`).
 */
const AUTOMATE_PARALLEL_SCRIPTS: readonly string[] = Object.freeze([
  ...AUTOMATE_RUN_SCRIPTS,
  "automate-wave.sh", "automate-budget.sh", "automate-trail.sh", "lane-sampler.sh",
  // D84 (Loomwright 18.17.0, lanes.md INIT): `set <parent_runfile> pause_after_wave on` when the owner passed
  // `--pause-after-wave`. Allow-only `set` (`COORDINATOR_ALLOWED_SUBCOMMANDS`): `fire` and `scan` start `claude`.
  "automate-auto-resume.sh",
]);

/**
 * lq8 (D60): a parallel run's coordinator policy. The same tools and prefixes as `AUTOMATE_RUN_POLICY` (a push or PR
 * write the coordinator types itself is still held by the gate), its own scripts, safe mode's driver profile (no merge
 * option), and the coordinator's subcommand rules (`loomwrightLaneCoordinator`). Frozen, never written into a charter.
 */
export const AUTOMATE_PARALLEL_RUN_POLICY: ToolPolicy = Object.freeze({
  allowedTools: RUN_TOOLS,
  allowedBashPrefixes: RUN_BASH_PREFIXES,
  loomwrightScripts: AUTOMATE_PARALLEL_SCRIPTS,
  loomwrightDriverProfile: "automate_run",
  loomwrightLaneCoordinator: true,
});

/** Each kind's run policy. */
const RUN_POLICIES: Readonly<Record<AutomateRunKind, ToolPolicy>> = Object.freeze({
  backlog: AUTOMATE_RUN_POLICY,
  review_pr: REVIEW_PR_RUN_POLICY,
  merge_parked: MERGE_PARKED_RUN_POLICY,
  // The same `/automate` command, scripts and safe-mode driver profile as a backlog run: only the entry differs.
  resume: AUTOMATE_RUN_POLICY,
});

/** The command the run starts with: Loomwright's `/automate` over the backlog, inline phases, safe mode. */
export const AUTOMATE_RUN_COMMAND = "/loomwright:automate";

/** The command a `review_pr` run starts with: Loomwright's `/review-pr`, which heals and never merges. */
export const REVIEW_PR_RUN_COMMAND = "/loomwright:review-pr";

/** The prompt a `review_pr` run starts with: exactly `/loomwright:review-pr <url>`, the URL built from the repo and number, no flag. */
export function reviewPrRunPrompt(repo: string, pr: number): string {
  return `${REVIEW_PR_RUN_COMMAND} ${pullUrlOf(repo, pr)}`;
}

/** The merge command for `runId`: `/loomwright:automate --merge-parked <run_id>`, then `flags` (only `loomwrightMergeFlags`' answer for the repo). */
export function mergeParkedRunPrompt(runId: string, flags: readonly string[]): string {
  return [AUTOMATE_RUN_COMMAND, "--merge-parked", runId, ...flags].join(" ");
}

/**
 * 23o: a continuation of a run session, queued when the owner decides an
 * approval that session asked for (`approvals/store.ts`): the payload is the
 * session's own launch with `kind: "continue"`, `of` (the kind it was launched
 * as, whose policy it keeps), `session` (the run session to continue) and
 * `prompt` (the kernel's decision text). It starts that session's SDK
 * conversation again (`StartSessionParams.continueFrom`), so the Supervisor
 * carries on from the held step instead of the item restarting.
 */
interface Continuation {
  readonly session: number;
  readonly prompt: string;
}

/** The longest decision text a continuation carries (the kernel writes it; a longer one is refused, never cut). */
const CONTINUE_PROMPT_MAX = 8000;

/**
 * What became of a `review_pr` run's named comment at launch (26a): the comment, the
 * outcome of the launch's own read (`carried`, `comment_gone`, `comment_not_owner` or
 * `comment_unreadable`) and, when the body was over the bound, how many characters were cut.
 */
export interface LaunchCommentRecord extends FixCommentRef {
  readonly outcome: FixCommentOutcome;
  readonly cut_chars?: number;
}

/** What the `automate-run` step stores: the run session's id, or no session and why. */
export type AutomateRunResult =
  /** `released_lock_of`: the ended kernel session whose run lock the launch released first (D46). `comment`: a `review_pr` run's named comment (26a). */
  | { readonly session_id: number; readonly released_lock_of?: number; readonly comment?: LaunchCommentRecord }
  | { readonly session_id: null; readonly skipped: string };

/** The event's `automate_run` payload, checked; a `TypeError` names what is wrong (the loop fails the event, one notify). */
function automateRunOf(eventId: number, payload: Readonly<Record<string, unknown>>): Run {
  const bad = (what: string): TypeError => new TypeError(`event ${eventId}: an automate run needs ${what}`);
  const raw = payload[AUTOMATE_RUN_KEY];
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) throw bad("automate_run, an object");
  const r = raw as Record<string, unknown>;
  // Only an absent `kind` is a backlog run (an event queued before the kinds existed); `null` or any other value is malformed.
  const kind = r.kind === undefined ? "backlog" : r.kind;
  if (typeof kind !== "string" || !(AUTOMATE_RUN_KINDS as readonly string[]).includes(kind)) throw bad(`kind, absent or one of ${AUTOMATE_RUN_KINDS.join(", ")}`);
  if (typeof payload.agent !== "string" || payload.agent === "") throw bad("agent, a string");
  if (typeof r.repo !== "string" || r.repo === "") throw bad("repo, a string");
  if (typeof r.checkout !== "string" || !r.checkout.startsWith("/")) throw bad("checkout, an absolute path");
  // lq2 (D56): a page run names its saved workspace and no playbook, version, task or source session; only a backlog
  // or a resume, and only a checked repo name (its claim holder and a resume's prompt use it).
  if (r.workspace_id !== undefined && r.workspace_id !== null) {
    if (!isPositiveId(r.workspace_id)) throw bad("workspace_id, a positive integer");
    if (kind !== "backlog" && kind !== "resume") throw bad("kind backlog or resume for a page run");
    for (const k of ["playbook", "playbook_version", "task", "source_session"] as const) if (r[k] !== null && r[k] !== undefined) throw bad(`${k}, null for a page run`);
    if (!isRepoName(r.repo)) throw bad("repo, <owner>/<name>");
    const page = { agent: payload.agent, repo: r.repo, checkout: r.checkout, playbook: null, playbook_version: null, task: null, source_session: null, workspace_id: r.workspace_id, started_by: "owner" as const };
    if (kind === "backlog") {
      if (typeof r.backlog !== "string" || !r.backlog.startsWith("/")) throw bad("backlog, an absolute path");
      const flags = runFlagsOf(r.flags, bad);
      return { kind, ...page, backlog: r.backlog, ...(Object.keys(flags).length === 0 ? {} : { flags }) };
    }
    if (!isRunId(r.run_id)) throw bad("run_id, a Loomwright run id");
    return { kind: "resume", ...page, run_id: r.run_id, ...coordinatorWakeOf(r, bad), ...wakeStepOf(r, bad), ...wakeReasonOf(r, bad) };
  }
  if (!isPositiveId(r.playbook)) throw bad("playbook, a positive integer");
  if (r.playbook_version !== null && r.playbook_version !== undefined && !isPositiveId(r.playbook_version)) throw bad("playbook_version, absent, null or a positive integer");
  if (r.task !== null && r.task !== undefined && !isPositiveId(r.task)) throw bad("task, absent, null or a positive integer");
  if (!isPositiveId(r.source_session)) throw bad("source_session, a positive integer");
  const common = {
    agent: payload.agent,
    repo: r.repo,
    checkout: r.checkout,
    playbook: r.playbook,
    playbook_version: r.playbook_version ?? null,
    task: r.task ?? null,
    source_session: r.source_session,
    workspace_id: null,
  };
  if (kind === "backlog") {
    if (typeof r.backlog !== "string" || !r.backlog.startsWith("/")) throw bad("backlog, an absolute path");
    return { kind, ...common, backlog: r.backlog };
  }
  // The PR's repo and number go into a prompt: a checked `<owner>/<name>` and a positive integer, nothing else.
  if (!isRepoName(r.repo)) throw bad("repo, <owner>/<name>");
  // A resume names the run, never a PR.
  if (kind === "resume") {
    if (!isRunId(r.run_id)) throw bad("run_id, a Loomwright run id");
    return { kind, ...common, run_id: r.run_id, ...coordinatorWakeOf(r, bad), ...wakeStepOf(r, bad), ...wakeReasonOf(r, bad) };
  }
  if (!isPositiveId(r.pr)) throw bad("pr, a positive integer");
  if (kind === "review_pr") {
    if (r.comment === undefined) return { kind, ...common, pr: r.pr };
    return { kind, ...common, pr: r.pr, comment: commentRefOf(r.comment, r.repo, r.pr, bad) };
  }
  if (!isRunId(r.run_id)) throw bad("run_id, a Loomwright run id");
  return { kind: "merge_parked", ...common, pr: r.pr, run_id: r.run_id };
}

/**
 * Why a coordinator wake (D63) of run `runId` for linked run `laneRun` is stale, or `undefined`: the linked run is gone,
 * settled, or names another run or checkout, or the run no longer reads `running` (it parked, finished or was retired:
 * the owner's to resume then, never the wake's).
 */
function staleCoordinatorWake(store: Store, read: Extract<ReturnType<typeof readActiveRunState>, { ok: true }>, laneRun: number, runId: string, checkout: string): string | undefined {
  const row = store
    .prepare<[number], { checkout: string; parent_run_id: string; settled_at: string | null }>("SELECT checkout, parent_run_id, settled_at FROM lane_runs WHERE id = ?")
    .get(laneRun);
  if (row === undefined || row.parent_run_id !== runId || resolvedPath(row.checkout) !== resolvedPath(checkout)) return `coordinator_wake_stale: no linked run ${laneRun} for ${runId}`;
  if (row.settled_at !== null) return `coordinator_wake_stale: linked run ${laneRun} settled`;
  const status = read.runs.find((r) => r.run_id === runId)?.status ?? "gone";
  if (status !== "running") return `coordinator_wake_stale: ${runId} reads ${status}`;
  return undefined;
}

/**
 * The owner's stopped lanes, then the launch's own note. D124: a step end's note (D114) and the reasons of the other wakes that joined its launch, one note within the policy's
 * ceiling (the step's own note first, so it is never cut for the others).
 */
function joinNotes(step: string | undefined, others: string | undefined): string | undefined {
  if (step === undefined) return others;
  if (others === undefined) return step;
  return `${step}\n\nAlso joined to this session: ${others}`.slice(0, RUN_WAKE_NOTE_MAX);
}

/** A resume payload's `coordinator_wake`, checked: absent, or a positive integer (a `lane_runs` id). */
function coordinatorWakeOf(r: Readonly<Record<string, unknown>>, bad: (what: string) => TypeError): { readonly coordinator_wake?: number } {
  if (r.coordinator_wake === undefined) return {};
  if (!isPositiveId(r.coordinator_wake)) throw bad("coordinator_wake, absent or a positive integer");
  return { coordinator_wake: r.coordinator_wake };
}

/** D114: a resume payload's `wake_step`, checked: absent, or a run step id beside a `coordinator_wake`. */
function wakeStepOf(r: Readonly<Record<string, unknown>>, bad: (what: string) => TypeError): { readonly wake_step?: string } {
  if (r.wake_step === undefined) return {};
  if (r.coordinator_wake === undefined || typeof r.wake_step !== "string" || !/^[A-Za-z0-9-]{1,64}$/.test(r.wake_step)) throw bad("wake_step, absent or a run step id beside coordinator_wake");
  return { wake_step: r.wake_step };
}

/** D123: a resume payload's `wake_recovery` and `wake_continue`, checked: each absent, or a positive id beside a `coordinator_wake`. */
function wakeReasonOf(r: Readonly<Record<string, unknown>>, bad: (what: string) => TypeError): { readonly wake_recovery?: number; readonly wake_continue?: number } {
  const out: { wake_recovery?: number; wake_continue?: number } = {};
  for (const k of ["wake_recovery", "wake_continue"] as const) {
    if (r[k] === undefined) continue;
    const v = r[k];
    if (r.coordinator_wake === undefined || !isPositiveId(v)) throw bad(`${k}, absent or a positive integer beside coordinator_wake`);
    out[k] = v;
  }
  return out;
}

/**
 * A `review_pr` payload's `comment`, checked: exactly `kind` (one of the comment
 * kinds), `id` (a positive integer) and `url` (the URL the kernel builds from the
 * repo, number, kind and id). Anything else, a body among them, is malformed.
 */
function commentRefOf(raw: unknown, repo: string, pr: number, bad: (what: string) => TypeError): FixCommentRef {
  const what = "comment, absent or exactly {kind, id, url} naming a comment on the pull request";
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) throw bad(what);
  const c = raw as Record<string, unknown>;
  if (Object.keys(c).some((k) => k !== "kind" && k !== "id" && k !== "url")) throw bad(what);
  if (!isFixCommentKind(c.kind) || !isPositiveId(c.id)) throw bad(what);
  if (c.url !== commentUrlOf(pullUrlOf(repo, pr), c.kind, c.id)) throw bad(what);
  return { kind: c.kind, id: c.id, url: c.url };
}

/** The prompt a `resume` run starts with: `/loomwright:automate --resume <run_id> --inline-phases`, and nothing else (safe mode). */
export function resumeRunPrompt(runId: string): string {
  return [AUTOMATE_RUN_COMMAND, "--resume", runId, "--inline-phases"].join(" ");
}

/**
 * The prompt the run starts with: `/loomwright:automate --backlog <path> [flags] --inline-phases`, or, with
 * `--parallel` (D60: Loomwright refuses `--inline-phases` in a lane), the same with the flags and no
 * `--inline-phases`. The flag words come from checked numbers only (`runFlagWords`). Throws `RangeError` for a path
 * that cannot be quoted.
 */
export function automateRunPrompt(backlog: string, flags: RunFlags = {}): string {
  const base = automateInvocation(backlog).replace(/^\/automate /, `${AUTOMATE_RUN_COMMAND} `).replace(/ --inline-phases$/, "");
  return [base, ...runFlagWords(flags), ...(isParallel(flags) ? [] : ["--inline-phases"])].join(" ");
}

/** lq8 (D60): a parallel run's resume: `/loomwright:automate --resume <run_id>`, bare (its `## Run Config` keeps the flags, Loomwright re-plans its waves). */
export function parallelResumePrompt(runId: string): string {
  return [AUTOMATE_RUN_COMMAND, "--resume", runId].join(" ");
}

/** Whether run `runId`'s file in `checkout` says `- parallel: N` in its `## Run Config` (unreadable: no). */
function runIsParallel(checkout: string, runId: string): boolean {
  try {
    return runFileParallel(readRunText(join(checkout, ".supervisor", "automate", `${runId}.md`))) !== null;
  } catch {
    return false;
  }
}

/** The id of a session this handler started that has not ended (`ENDED_STATUSES`: an interrupted one has, D87) (an `automate-run` step's stored `session_id`) for `agent` in `checkout`, if any. */
function liveRunSession(store: EventContext["store"], sessions: EventSessions, agent: string, checkout: string, except?: number): number | undefined {
  // `sessions.cwd` is the REALPATH of the start cwd (the manager's `resolvedPath`), so compare realpaths: a symlinked
  // workspace (or macOS /tmp, /var) never matches on `resolve()` alone. `resolvedPath` never throws (a missing path
  // resolves as far as it exists), so a deleted checkout compares lexically instead of wedging the event.
  const want = resolvedPath(checkout);
  // The candidates are scoped in SQL, so the answer never depends on how many other `automate-run` steps exist: the
  // run sessions this handler started (the steps' stored `session_id`) that are this agent's and have not ended
  // (`AUTOMATE_RUN_SESSION_IDS`, whose index holds only steps with valid JSON, so a malformed `result_json` is never
  // parsed). The cwd (a realpath compare) and the terminal check are then made on the session row itself.
  const placeholders = ENDED_STATUSES.map(() => "?").join(", ");
  const ids = store
    .prepare<unknown[], number>(
      `SELECT s.id FROM sessions s WHERE s.agent = ? AND s.status NOT IN (${placeholders}) AND s.id IN (
         ${AUTOMATE_RUN_SESSION_IDS})
       ORDER BY s.id DESC`,
    )
    .pluck()
    .all(agent, ...ENDED_STATUSES);
  for (const id of ids) {
    if (!isPositiveId(id) || id === except) continue;
    const row = sessions.getSession(id);
    if (row === undefined || row.agent !== agent || row.cwd === null || resolvedPath(row.cwd) !== want) continue;
    if (!hasEnded(row.status)) return id;
  }
  return undefined;
}

/**
 * The kind's kernel-built prompt and its run policy, or why there is none. A
 * merge's policy follows the flags its prompt carries, read once here: the
 * trust flag in the prompt ⇔ `MERGE_PARKED_TRUSTED_RUN_POLICY`. Only checked fields go in:
 * the backlog path (inside the checkout), the repo and number, the run id, and the
 * repo's merge flags read from the store now (`loomwrightMergeFlags`), never from
 * the payload. Comment, PR and ticket text are in none of them (invariant 3): a
 * fix's owner comment is added after this, from the launch's own read, wrapped as
 * data (`startRun`, 26a).
 */
function promptOf(store: EventContext["store"], run: Run, checkout: string): { readonly prompt: string; readonly policy: ToolPolicy } | { readonly skipped: string } {
  switch (run.kind) {
    case "backlog":
      if (!resolve(run.backlog).startsWith(`${checkout}${sep}`)) return { skipped: "backlog_outside_checkout" };
      try {
        const flags = run.flags ?? {};
        return { prompt: automateRunPrompt(run.backlog, flags), policy: isParallel(flags) ? AUTOMATE_PARALLEL_RUN_POLICY : RUN_POLICIES.backlog };
      } catch (err) {
        return { skipped: messageOf(err) };
      }
    case "review_pr":
      return { prompt: reviewPrRunPrompt(run.repo, run.pr), policy: RUN_POLICIES.review_pr };
    case "resume":
      // lq8 (D60): a parallel run resumes bare, never re-passing `--parallel` or `--inline-phases`.
      // Pinned to the resumed run: the coordinator's sampler may watch no other run (`ToolPolicy.loomwrightRunId`).
      if (runIsParallel(checkout, run.run_id)) {
        return { prompt: parallelResumePrompt(run.run_id), policy: Object.freeze({ ...AUTOMATE_PARALLEL_RUN_POLICY, loomwrightRunId: run.run_id }) };
      }
      return { prompt: resumeRunPrompt(run.run_id), policy: RUN_POLICIES.resume };
    case "merge_parked": {
      const flags = loomwrightMergeFlags(store, run.repo);
      const base = flags.includes(TRUST_UNPROTECTED_FLAG) ? MERGE_PARKED_TRUSTED_RUN_POLICY : RUN_POLICIES.merge_parked;
      // Pinned to the checked run id: the session's driver calls may name no other run (`ToolPolicy.loomwrightRunId`).
      return { prompt: mergeParkedRunPrompt(run.run_id, flags), policy: Object.freeze({ ...base, loomwrightRunId: run.run_id }) };
    }
  }
}

/**
 * Why a live playbook may not launch a run now, or `undefined`: turned off
 * (`disabled`), or a `draft` at a newer version than the session the launch
 * came from, which is a change waiting for the owner's review (any change
 * makes the playbook a draft until its version is enabled again, and a
 * playbook's own runs skip it then, `playbooks/runs.ts`). A launch a draft
 * blocks waits for the enable (28m, `deferForDraft`); a turned-off playbook's
 * is dropped. A draft at the same
 * version is how a playbook the owner's ask starts runs (the phase 8 exit
 * flow), and is not refused. Seen live 2026-11-17: the owner raised playbook
 * 18's limit, version 3 became a draft, and a Resume queued from version 2's
 * run waited behind it. Pure.
 */
export function pausedPlaybook(pb: { readonly status: string; readonly version: number }, fromVersion: number | null | undefined): string | undefined {
  if (pb.status === "disabled") return "turned off";
  if (pb.status === "draft" && typeof fromVersion === "number" && pb.version > fromVersion) return `a draft at version ${pb.version} waiting for review`;
  return undefined;
}

/** Whether `err` is the session manager's refusal of a Loomwright it cannot run with (`loomwright_not_found`, `loomwright_contract`, ...: no row was written). */
function isLoomwrightRefusal(err: unknown): err is SessionError {
  return err instanceof SessionError && err.code.startsWith("loomwright_");
}

/** How long a launch a Discard deferred waits before it asks again (23s); the Discard's own end wakes it sooner. */
export const DISCARD_RECHECK_MS = 15_000;

/**
 * Defer the launch while the owner's Discard attempt clears its checkout (23s): an `AdmissionRefusedError` with
 * reason `discard_running`, thrown before the start call, so the loop releases the `automate-run` step (no effect)
 * and parks the event, unconsumed, until `DISCARD_RECHECK_MS` from now (no hot retry). The Discard's end wakes the
 * rows it parked (`wakeDiscardDeferred`, `../gui/discard-attempt.ts`), and the redelivery runs the step once, as any
 * parked event's does. The mark is in memory, so after a kernel restart the parked row simply runs at `not_before`.
 */
function deferForDiscard(): never {
  throw new AdmissionRefusedError(
    "discard_running",
    new Date(Date.now() + DISCARD_RECHECK_MS).toISOString(),
    "discard_running: the owner's Discard attempt or Retire is acting on this checkout; the launch waits for it to end",
  );
}

/**
 * Queue the launch (lq1, D55): an `AdmissionRefusedError` with reason `run_queued`, thrown before any effect, so the
 * loop releases the `automate-run` step and parks the event, unconsumed, for `RUN_QUEUE_RECHECK_MS` (the owner's
 * reorder, limit change or removal wakes it sooner, `./run-queue.ts`). The loop records the first such park only.
 */
function deferForQueue(why: string): never {
  throw new AdmissionRefusedError(RUN_QUEUED, new Date(Date.now() + RUN_QUEUE_RECHECK_MS).toISOString(), `${RUN_QUEUED}: ${why}`);
}

/**
 * Hold the launch while its playbook is a draft waiting for the owner's review (28m): an `AdmissionRefusedError` with
 * reason `playbook_draft` and no retry time, thrown before any effect, so the loop releases the `automate-run` step
 * and parks the event, unconsumed, for `DEFAULT_PARK_MS` (`../loop/loop.ts`), when the launch asks again. The owner's
 * enable wakes it at once (`wakeDraftHeld`, `../playbooks/store.ts`).
 */
function deferForDraft(playbook: number, paused: string): never {
  throw new AdmissionRefusedError("playbook_draft", null, `playbook_draft: playbook ${playbook} is ${paused}; the launch waits for the owner to enable it`);
}

/** D111: the events a superseded stop answer leaves: given to the run's newest session, or not deliverable. */
export const RUN_ANSWER_RETARGETED_EVENT = "run_answer_retargeted";
export const RUN_ANSWER_UNDELIVERED_EVENT = "run_answer_undelivered";
/** D111: the notification source of both. */
const RUN_ANSWER_SOURCE = "kernel:run-answer";

type Retarget =
  | { readonly continuation: Continuation; readonly interrupted: boolean; readonly resumed?: { readonly playbook_version?: number | null; readonly model?: string | null } }
  | { readonly skipped: string };

/**
 * D111 (live: run automate-2026-12-09-005520, 2026-12-16): an answer to session `from.session`'s stop question (the
 * owner's Reply, the Manager's answer or an escalation card's reply) that reached the launch after a later session of
 * the same run started (a coordinator wake parked behind the same admission limit started first) goes to the run's
 * newest session, carrying the same answer with the earlier question (`retargetedAnswerPrompt`). While that session is
 * live the launch waits (`deferForQueue`): it runs again once the session ends. When the newest session can't be
 * continued (gone, another crew member's or checkout's, or `orphaned`/`abandoned`), the answer is stored undelivered:
 * one `run_answer_undelivered` event and one owner notification with the answer, so the owner can Reply on the run.
 * Before D111 every such answer was skipped `continue_session_superseded`, with no event and no notice.
 */
function retargetAnswer(store: Store, sessions: EventSessions, eventId: number, run: Run, checkout: string, from: Continuation, launch: RunLaunch, superseded: string): Retarget {
  const laters = laterRunSessionsOf(store, from.session, launch);
  const newest = laters[laters.length - 1] as number;
  const runId = typeof launch.run.run_id === "string" ? launch.run.run_id : null;
  const undelivered = (why: string): Retarget => {
    const at = new Date();
    appendEvent(store, RUN_ANSWER_UNDELIVERED_EVENT, { sessionId: from.session, taskId: null }, { run_id: runId, checkout, from_session: from.session, newest_session: newest, queue_id: eventId, why }, at.toISOString());
    recordNotification(
      store,
      {
        source: RUN_ANSWER_SOURCE,
        title: `An answer to run ${runId ?? "?"}'s question could not be delivered`.slice(0, MAX_NOTIFICATION_TITLE),
        body: [`Session ${from.session} was answered after the run went on in session ${newest}, and ${why}.`, "Reply on the run with the answer if it still applies. The answer:", from.prompt].join("\n").slice(0, MAX_NOTIFICATION_BODY),
        about: { checkout, run: runId },
      },
      at,
    );
    return { skipped: `${superseded}; answer_undelivered: ${why}` };
  };
  const row = sessions.getSession(newest);
  if (row === undefined) return undelivered(`session ${newest} is gone`);
  if (row.agent !== run.agent || row.cwd === null || row.cwd === undefined || resolvedPath(row.cwd) !== resolvedPath(checkout)) {
    return undelivered(`session ${newest} is not this crew member's session in this checkout`);
  }
  if (row.status === "orphaned" || row.status === "abandoned") return undelivered(`session ${newest} is ${row.status} and may still be running`);
  const interrupted = row.status === "interrupted";
  if (!interrupted && !isContinuableStatus(row.status)) {
    deferForQueue(`answer_waits: session ${from.session}'s answer goes to session ${newest}, the run's newest, once it ends`);
  }
  const continuation = { session: newest, prompt: retargetedAnswerPrompt(from.session, lastSessionMessage(store, from.session), from.prompt) };
  return interrupted ? { continuation, interrupted, resumed: { playbook_version: row.playbook_version, model: row.model } } : { continuation, interrupted };
}

/** D111: one `run_answer_retargeted` event and one owner notification for a started re-target. It never throws: the session has started. */
function recordRetargeted(store: Store, eventId: number, sessionId: number, taskId: number | null, r: { readonly from: number; readonly to: number; readonly run_id: string | null; readonly checkout: string }): void {
  try {
    const at = new Date();
    appendEvent(store, RUN_ANSWER_RETARGETED_EVENT, { sessionId, taskId }, { run_id: r.run_id, from_session: r.from, to_session: r.to, queue_id: eventId, session: sessionId }, at.toISOString());
    recordNotification(
      store,
      { source: RUN_ANSWER_SOURCE, title: `Run ${r.run_id ?? "?"}: an answer went to its newest session`.slice(0, MAX_NOTIFICATION_TITLE), body: `The answer to session ${r.from}'s question arrived after the run went on in session ${r.to}, so it continues session ${r.to} (now session ${sessionId}).`, about: { checkout: r.checkout, run: r.run_id } },
      at,
    );
  } catch {
    // The session runs either way; the record is what is lost.
  }
}

/**
 * The `automate-run` step: decide whether the run may start, and start it. Every
 * refusal of ours is a return that stores why, so a redelivery replays it and
 * decides nothing again. So is the manager's Loomwright refusal (an install it
 * cannot resolve, or whose `scripts/` it cannot read): `loomwright_unresolved:
 * <code>: <message>`, the start having written no row. An admission refusal
 * (budget or cap) is not caught here: it comes out of the start call inside the
 * step, so the loop parks the event and releases the step for the redelivery.
 */
async function startRun(ctx: EventContext, run: Run, queuedContinuation?: Continuation): Promise<AutomateRunResult> {
  let continuation = queuedContinuation;
  const { store } = ctx;
  const skip = (why: string): AutomateRunResult => ({ session_id: null, skipped: why });
  const sessions = ctx.sessions;
  if (sessions === undefined) return skip("no_session_manager");

  // A playbook run (D44): the playbook is still live, the calling session still names its model. A page run (lq2, D56)
  // has neither: its checks are the Manager slot's (`pageRunRefusal`), and its slot is its workspace grant.
  let played: { readonly playbook: number; readonly pb: { mode: string; status: string; version: number }; readonly caller: NonNullable<ReturnType<EventSessions["getSession"]>> } | undefined;
  if (run.workspace_id === null || run.workspace_id === undefined) {
    const playbook = run.playbook as number;
    const source = run.source_session as number;
    // The playbook is still live and the crew member still on: either may have changed since the event was queued.
    const pb = store.prepare<[number], { mode: string; status: string; version: number }>("SELECT mode, status, version FROM playbooks WHERE id = ?").get(playbook);
    if (pb === undefined) return skip("playbook_gone");
    if (pb.mode !== "live") return skip(`playbook_not_live: playbook ${playbook} is in ${pb.mode} mode`);
    if (getAgent(store, run.agent)?.status !== "active") return skip(`agent_not_active: ${run.agent}`);

    // The calling session: its row names the model (the playbook version's), the playbook version and the task.
    const caller = sessions.getSession(source);
    if (caller === undefined) return skip("source_session_gone");
    if (caller.agent !== run.agent || caller.playbook !== playbook) return skip("source_session_mismatch");
    if (caller.model === null || caller.model === "") return skip("model_unset: the calling session has no model");
    // Not turned off, and not a change waiting for the owner's review (`pausedPlaybook`).
    const paused = pausedPlaybook(pb, caller.playbook_version);
    // 28m: a draft waiting for review holds the launch, never drops it: a continuation carries an approval the owner
    // already decided, and a dropped one leaves its run with nothing to continue it (live: approval 74's continuation,
    // queue 4189, skipped at 15:14 on 2026-12-03; the owner enabled the draft at 15:18). Turned off still drops it.
    if (paused !== undefined && pb.status === "draft") deferForDraft(playbook, paused);
    if (paused !== undefined) return skip(`playbook_not_enabled: playbook ${playbook} is ${paused}`);
    played = { playbook, pb, caller };
  } else {
    const refused = pageRunRefusal(store, run.workspace_id, run.agent, run.checkout);
    if (refused !== undefined) {
      // D313: the owner decided a card of a removed project's run: say that nothing came of it.
      if (queuedContinuation !== undefined && refused.startsWith("workspace_not_saved:")) {
        const { path } = store.prepare<[number], { path: string }>("SELECT path FROM removed_workspaces WHERE id = ?").get(run.workspace_id) ?? { path: run.checkout };
        recordNotification(
          store,
          { source: RUN_ANSWER_SOURCE, title: "Your decision changed nothing: its project was removed", body: `Session ${queuedContinuation.session} waited for it, but its run can't go on while ${path} is removed from Studio.`.slice(0, MAX_NOTIFICATION_BODY) },
          new Date(),
        );
      }
      return skip(refused);
    }
  }

  const read = readAgentSettings(store.dataDir, run.agent);
  if (!read.ok) return skip(`${read.error}: ${read.message}`);
  const settings = read.settings;

  // The checkout is one of the crew member's workspaces (and a backlog run's backlog is inside it). A page run's grant
  // is the project's Manager slot, checked above (owner, 2026-12-06: the launch reads the slot).
  const checkout = resolve(run.checkout);
  if (played !== undefined && !(settings.workspaces ?? []).some((w) => resolve(w) === checkout)) return skip(`workspace_not_listed: ${run.checkout}`);
  // 23s: the owner's Discard attempt is deleting this checkout's attempt branch and clearing its leftovers; no launch
  // (scheduled, backlog, review, merge or continuation) starts a session here until it ends. Deferred, never skipped:
  // the event is parked, not consumed (`deferForDiscard`), so a launch queued meanwhile (an approval of another run's
  // session decided during the Discard among them) still runs once, after it. Before any effect below.
  if (discardRunningIn(checkout)) deferForDiscard();
  let built = promptOf(store, run, checkout);
  if ("skipped" in built) return skip(built.skipped);
  const { policy: runPolicy } = built;
  // lq8 (D60, owner question b revised 2026-12-07): a lane inherits the coordinator's env, so a parallel run starts only
  // while Loomwright runs run on the `cli-login` run provider (no credential in the env: the CLI's own login).
  if (runPolicy.loomwrightLaneCoordinator === true && sessions.runAuthProviderId !== PARALLEL_AUTH_PROVIDER) {
    return skip(`parallel_needs_cli_login: Loomwright runs run on the ${sessions.runAuthProviderId ?? "unknown"} provider; a parallel run's lanes must use the CLI login, never Studio's key`);
  }
  // A continuation keeps its launch kind's policy (and a merge's run-id pin) and says only the owner's decision: its
  // prompt is set below, with a fix's comment (26a), just before the start.

  // 23o: the session to continue is this crew member's, in this checkout, and has ended (a live one can repeat the
  // held call itself: a `once` grant matches its next identical call). One the kernel's own restart ended is
  // `interrupted`, its group confirmed dead: `continueFrom` does not take it, so it is resumed in place instead
  // (the manager's resume, as the brain resumes an interrupted crew session). An `orphaned` one, or an `abandoned` one
  // (the owner released an orphaned row the kernel could not verify), may still be running, so nothing continues it
  // (PR #291 reviews). "Ended" is the manager's own list (`isContinuableStatus`), so the two cannot disagree.
  let resumeInterrupted = false;
  // The session resumed in place, as a version and model pair: a resume keeps its session's model, so the version it
  // records is paired with that session, not with the run's source session (unchanged along a continuation chain).
  let resumed: { readonly playbook_version?: number | null; readonly model?: string | null } | undefined;
  // D111: the session a superseded stop answer was given to instead (`retargetAnswer`), recorded once the start succeeds.
  let retargeted: { readonly from: number; readonly to: number; readonly run_id: string | null } | undefined;
  if (continuation !== undefined) {
    const earlier = sessions.getSession(continuation.session);
    if (earlier === undefined) return skip(`continue_session_gone: session ${continuation.session}`);
    if (earlier.agent !== run.agent || earlier.cwd === null || earlier.cwd === undefined || resolvedPath(earlier.cwd) !== resolvedPath(checkout)) {
      return skip(`continue_session_mismatch: session ${continuation.session}`);
    }
    if (earlier.status === "orphaned" || earlier.status === "abandoned") {
      return skip(`continue_session_${earlier.status}: session ${continuation.session} may still be running; the kernel settles it before anything continues it`);
    }
    resumeInterrupted = earlier.status === "interrupted";
    if (resumeInterrupted) resumed = { playbook_version: earlier.playbook_version, model: earlier.model };
    if (!resumeInterrupted && !isContinuableStatus(earlier.status)) return skip(`continue_session_live: session ${continuation.session} can repeat the call itself`);
    // 23s gap 3: a later run session of the same run (a later Resume, or a continuation already carrying it) means the
    // run moved on; continuing this one again would fork it from a stale point (live: approval 56 of session 226).
    const launch = runLaunchOf(store, continuation.session);
    const later = launch === undefined ? undefined : laterRunSessionOf(store, continuation.session, launch);
    if (later !== undefined) {
      const superseded = `continue_session_superseded: session ${continuation.session}'s run went on in session ${later}`;
      // An approval decision answers one held call of the session it names: a later session does not hold it.
      if (!isStopAnswerPayload(ctx.event.payload) || launch === undefined) return skip(superseded);
      // D111: an answer to the session's stop question never vanishes: it goes to the run's newest session.
      const target = retargetAnswer(store, sessions, ctx.event.id, run, checkout, continuation, launch, superseded);
      if ("skipped" in target) return skip(target.skipped);
      retargeted = { from: continuation.session, to: target.continuation.session, run_id: typeof launch.run.run_id === "string" ? launch.run.run_id : null };
      continuation = target.continuation;
      resumeInterrupted = target.interrupted;
      resumed = target.interrupted ? target.resumed : undefined;
    }
  }

  // D46 (23n): a run lock whose holder is dead. The kernel's own (a run session of ours that has ended) is released
  // here with Loomwright's `run-lock.sh` (host mode's SessionEnd close-out never releases it); any other is left to
  // Loomwright's reclaim age, and no run starts before it, since Loomwright would only park it `run_lock_held`.
  const dead = deadLockOf(store, checkout);
  let releasedLockOf: number | undefined;
  if (dead.kind === "kernel") {
    if (!releaseKernelLock(checkout, dead)) return skip(`lock_release_failed: session ${dead.session}'s run lock`);
    releasedLockOf = dead.session;
  } else if (dead.kind === "foreign" && (dead.reclaimAt === null || Date.now() / 1000 < dead.reclaimAt)) {
    return skip(`lock_settling: ${dead.reclaimAt === null ? "the lock's age cannot be read" : `Loomwright reclaims it at ${new Date(dead.reclaimAt * 1000).toISOString()}`}`);
  }

  // lq1 (D55): a backlog or resume launch whose checkout is busy, or that must wait its turn, is queued, never
  // skipped: `deferForQueue` parks the event before any effect (the one before it, a dead kernel lock released, is
  // one the redelivery repeats harmlessly) and the redelivery asks again. A resume of a run that is no longer paused
  // is still a stored skip (`run_not_paused`): nothing would ever start it.
  if (continuation === undefined && (run.kind === "backlog" || run.kind === "resume")) {
    if (run.kind === "resume") {
      const read = readActiveRunState(store, checkout);
      if (!read.ok) deferForQueue(`run_state_unreadable: ${read.reason}`);
      if (!pausedRuns(read).some((p) => p.run_id === run.run_id)) return skip(`run_not_paused: ${run.run_id}`);
      if (run.coordinator_wake !== undefined) {
        const stale = staleCoordinatorWake(store, read, run.coordinator_wake, run.run_id, checkout);
        if (stale !== undefined) return skip(stale);
      }
    }
    const busy = checkoutBusy(store, checkout, run);
    if (busy !== undefined) deferForQueue(busy);
    const turn = queueGate(store, ctx.event.id, checkout, new Date());
    if (turn !== undefined) deferForQueue(turn);
  }

  // Single drain: Loomwright's run state is the authority, and an unreadable one reads as live.
  const state = readActiveRunState(store, checkout);
  if (!state.ok) return skip(`run_state_unreadable: ${state.reason}`);
  if (continuation !== undefined) {
    // The run file still reads `running` (the session ended its turn mid-item, holding the approval, or a parallel
    // run's coordinator ended its turn while its lanes work): that is this run, not a second drain. A run lock with a
    // live holder is: something else drives the checkout, so the continuation would be a second coordinator (single
    // drain, invariant 4; the owner's reply route refuses it first). Another live kernel run session still blocks it (below).
    if (state.lock.held) return skip("run_live: run lock held");
  } else if (run.kind === "resume") {
    // 23j: a resume continues exactly the run the owner chose, paused or stranded (23l); one that has since
    // finished or gone, or that a live lock holder is running, is not resumed. Its own stranded `running` status
    // is not a second drain; a held lock or another `running` run file is.
    if (!pausedRuns(state).some((p) => p.run_id === run.run_id)) return skip(`run_not_paused: ${run.run_id}`);
    if (run.coordinator_wake !== undefined) {
      // D63: the kernel's coordinator wake resumes the run's own coordinator under its lanes, only while the run still
      // reads `running` and is the linked run the wake names; anything else is a stale wake, never a resume.
      const stale = staleCoordinatorWake(store, state, run.coordinator_wake, run.run_id, checkout);
      if (stale !== undefined) return skip(stale);
      // D111: a queued answer to the run's stop question goes first (both may be parked behind the same admission
      // limit, and a wake started first supersedes the session the answer continues). The wake asks again after it.
      const answer = queuedStopAnswerOf(store, { agent: run.agent, run: { checkout: run.checkout, run_id: run.run_id } }, ctx.event.id);
      if (answer !== undefined) deferForQueue(`stop_answer_first: queue ${answer} answers this run's stop question; the wake waits for it`);
    }
    // A parallel run whose coordinator ended while its lanes go on is not stranded: nothing resumes under them, except
    // its own coordinator's wake (D63).
    const busy = doubleDrainReason(state, run.run_id, { coordinator: run.coordinator_wake !== undefined });
    if (busy !== undefined) return skip(busy);
  } else {
    const summary = summarizeRuns(state);
    if (summary.state === "live") return skip(`run_live: ${summary.run_id ?? "run lock held"}`);
  }

  // Loomwright writes its lock after the session starts, so the run state lags: also refuse while a run session
  // this handler started for the same crew member and checkout is still live. The `automate-run` steps are the
  // record of those sessions (the sessions table keeps no prompt), and a session that has ended no longer blocks.
  // The interrupted session being resumed is not another live run: its group is confirmed dead.
  const live = liveRunSession(store, sessions, run.agent, checkout, resumeInterrupted ? continuation?.session : undefined);
  if (live !== undefined) return skip(`run_session_live: session ${live}`);

  // D293: a page run's turn has come. What another unfinished run took, or finished, while it waited is left out.
  if (run.kind === "backlog" && continuation === undefined && typeof run.workspace_id === "number") {
    const plan = planAtTurn(store, ctx.event.id, { workspace_id: run.workspace_id, checkout, backlog: run.backlog }, new Date());
    if (plan.kind === "nothing") return skip(`${NOTHING_LEFT}: ${plan.why}`);
    if (plan.kind === "list") {
      built = promptOf(store, { ...run, backlog: plan.backlog }, checkout);
      if ("skipped" in built) return skip(built.skipped);
    }
  }

  // 26a: a fix naming the owner's comment re-reads it now through the loop's client (it may have been edited or
  // deleted since the route) and re-checks its author; only the owner's own is carried, as data, into the prompt.
  // Any other outcome launches the plain command. A continuation keeps its own prompt and reads nothing.
  let prompt = continuation?.prompt ?? built.prompt;
  let comment: LaunchCommentRecord | undefined;
  if (run.kind === "review_pr" && run.comment !== undefined && continuation === undefined) {
    const ref = run.comment;
    const read = await readOwnerComment(ctx.github, identityOf(store), { repo: run.repo, pr: run.pr, kind: ref.kind, id: ref.id }, "comment_gone");
    if (read.outcome === "carried") {
      const carried = fixCommentPrompt(built.prompt, { url: ref.url, body: read.comment.body });
      prompt = carried.prompt;
      comment = { ...ref, outcome: "carried", ...(carried.cut_chars > 0 ? { cut_chars: carried.cut_chars } : {}) };
    } else {
      comment = { ...ref, outcome: read.outcome };
    }
  }

  // 23s: read the Discard mark again right after the launch's only await before the start (the owner's comment read
  // above), so a Discard the owner began meanwhile is not raced: nothing from here to the start call awaits, so this
  // one check covers it, and the checkout's Loomwright config is not written below while the Discard clears it.
  // Deferred as above: the one effect before this point (a dead kernel lock released) is one the redelivery repeats
  // harmlessly, so the released step is safe to run again.
  if (discardRunningIn(checkout)) deferForDiscard();

  // 23t: the repo's required checks, which the session's down-scoped token can't read from branch protection, handed to
  // the run's drain through the checkout's own Loomwright config (`required-checks.ts`, which records the outcome). It
  // runs before admission: a launch refused below leaves the current detected list, which the next launch writes anyway
  // (23u: the kernel's own list follows the detection, so it is never left stale).
  handRequiredChecks(store, run.repo, checkout);

  // 25d: the checks the repo declares on its base branch, read now from the base commit (a continuation re-reads them),
  // for the kinds whose sessions run project work; a merge run gets none, so its policy and prompt are as before.
  const declared = DECLARED_CHECK_KINDS.includes(run.kind) ? readDeclaredChecks(defaultBranchOf(store, run.repo), committedReads(checkout)) : undefined;

  // The session is the step's last effectful call, so an admission refusal leaves nothing to repeat; the
  // `run_declared_checks` event follows it and cannot fail the step (`recordDeclaredChecks`). The manager's
  // Loomwright refusal (no install, or no readable `scripts/`) wrote no row, so it is stored, never retried as is.
  let handle: SessionHandle;
  // D114: a coordinator woken by a kernel step that failed or reported STOPPED is told why, read now from the ledger.
  // D118: any other coordinator wake is told which lane events it was woken for (the kernel's words, never Loomwright's).
  // D123: a coordinator woken after its predecessor's CLI died mid-turn, or by the owner's Continue on a lane, is told so.
  const eventNote =
    run.kind !== "resume" || continuation !== undefined || run.coordinator_wake === undefined
      ? undefined
      : run.wake_step !== undefined
        ? joinNotes(stepWakeNote(store, run.wake_step, run.run_id), wakeReasonNote(store, ctx.event.id, { exceptStep: run.wake_step }))
        : run.wake_recovery !== undefined
          ? recoveryWakeNote(store, run.wake_recovery, run.run_id)
          : run.wake_continue !== undefined
            ? continueWakeNote(store, run.wake_continue, run.run_id)
            : wakeReasonNote(store, ctx.event.id);
  // Every session that drives a run hears which of its lanes the owner stopped, whatever it was started for.
  const wakeNote = joinNotes(ownerStoppedNote(ownerStoppedIn(store, run.checkout ?? checkout)), eventNote);
  const policy = {
    ...runPolicy,
    ...(settings.never !== undefined ? { never: settings.never } : {}),
    ...(wakeNote === undefined ? {} : { runWakeNote: wakeNote }),
    ...(declared === undefined ? {} : { declaredChecks: declaredCheckWords(declared), ...(declared.base_sha === null ? {} : { declaredChecksBase: declared.base_sha }) }),
  };
  // An enabled playbook's run runs under the version the owner enabled, not the one the run was first prepared under: a
  // resume or continuation carried the source session's version forward, so after the owner re-enabled playbook 18 at
  // v3 its run sessions were still v2, and "always" on their held calls was refused as not the current version (live:
  // approval 62, 2026-11-18). A draft keeps the source session's version (`pausedPlaybook` already refused a newer one).
  // The version and its model are one pair (23u): a newer version runs on its own snapshot's model, as a playbook run
  // does. With no readable snapshot model, the source session's pair is kept. A resume in place can't change its
  // session's model, so it keeps the resumed session's own pair, not the source session's (review of PR #294: asked
  // under v1, continued on v2, interrupted, resumed after v3: it recorded v1), unless the newer version's model is its own.
  // lq2 (D56, owner 2026-12-06): a page run has no playbook version, so it runs on the Manager's own settings model (a
  // resume in place keeps its session's own model), and counts against the Manager's limits.
  const { version, model } =
    played === undefined ? { version: undefined, model: resumed?.model ?? settings.model } : runVersionOf(store, played.playbook, played.pb, played.caller, resumed);
  // A page run that starts a session needs the Manager's model (a resume in place keeps its own session's).
  if (played === undefined && !resumeInterrupted && (model === null || model === undefined || model === "")) return skip("model_unset: the crew member's settings name no model");
  // D197: the effort goes with the model it was saved for: a page run is on the agent's own, a playbook's run on the playbook's.
  const effortOf = played === undefined ? { effort: settings.effort } : {};
  const playbookVersion = version === null || version === undefined ? {} : { playbookVersion: version };
  const playbookOf = played === undefined ? {} : { playbook: played.playbook };
  const taskId = played?.caller.task_id ?? null;
  // 28g: Loomwright's PR claim holder, which its --inline-phases drain needs in the session's own env (`studioClaimHolder`).
  const claimHolder = studioClaimHolder(run.repo, host().computerName());
  // 28l: the playbook's PR claim, read now, so the owner's latest value applies to a resume or continuation too. Off
  // (the default: unset reads off) runs out of Loomwright's claim scope; on names the run's repo owner, since
  // Loomwright 19 has no default scope (unset is out of scope). A page run has no playbook: no scope set.
  const claim = played === undefined ? undefined : playbookClaimOf(store, played.playbook);
  const claimOff = claim?.pr_claim === "off" ? claim : undefined;
  const owners = claim === undefined ? undefined : claimOwnersFor(claim.pr_claim, run.repo);
  const claimOwners = owners === undefined ? {} : { claimOwners: owners };
  // D160: why this session starts. A wake's resume names the wake's keys and owners; every other launch is run work.
  const startReason: StartReason =
    continuation === undefined && run.kind === "resume" && run.coordinator_wake !== undefined
      ? wakeStartReason(store, ctx.event.id, run.coordinator_wake, run.run_id, {
          ...(run.wake_step === undefined ? {} : { wake_step: run.wake_step }),
          ...(run.wake_recovery === undefined ? {} : { wake_recovery: run.wake_recovery }),
          ...(run.wake_continue === undefined ? {} : { wake_continue: run.wake_continue }),
        })
      : { kind: "run_work", detail: { run_kind: run.kind, ...("run_id" in run && typeof run.run_id === "string" ? { run_id: run.run_id } : {}), ...(continuation === undefined ? {} : { via: "continue", continues: continuation.session }) } };
  try {
    handle = resumeInterrupted && continuation !== undefined
      ? await sessions.resumeSession(continuation.session, { prompt, ...effortOf, permissionMode: settings.permissionMode, cwd: checkout, policy, ...playbookOf, ...playbookVersion, claimHolder, ...claimOwners })
      : await sessions.startSession({
      agent: run.agent,
      prompt,
      model,
      ...effortOf,
      permissionMode: settings.permissionMode,
      cwd: checkout,
      policy,
      ...playbookOf,
      ...playbookVersion,
      claimHolder,
      ...claimOwners,
      // lq8 (D60): Loomwright's work runs on the owner's run provider (the CLI login), Studio's own sessions on theirs.
      authUse: "run",
      ...(taskId === null ? {} : { task: taskId }),
      ...(continuation === undefined ? {} : { continueFrom: continuation.session }),
      startReason,
    });
  } catch (err) {
    if (isLoomwrightRefusal(err)) return skip(`loomwright_unresolved: ${err.code}: ${err.message}`);
    // The manager re-checks a continuation's session (a status the gate above passed can still be refused, e.g. a
    // `stopped` row whose kill was never confirmed): its refusal is the answer, stored, never a failed event.
    if (continuation !== undefined && err instanceof SessionError && err.code === "not_resumable") return skip(`continue_session_refused: ${err.message}`);
    throw err;
  }
  // D82: a parallel run's coordinator is linked to its run here, at its start, by every path that starts one (the owner's
  // Resume, the D63 wake, a continuation carrying an owner, Manager or approval answer), so every coordinator-scoped
  // admission and relay reads this session. Synchronous with the start's return: the session's first tool call reaches
  // the gate from an I/O callback, which cannot run before this.
  if (runPolicy.loomwrightLaneCoordinator === true) linkAtStart(store, run, checkout, continuation?.session, handle.id, taskId);
  // 28l: one event per run session started or resumed with the claim off (a resume or continuation records its own), so Tasks reads a skipped claim, never a broken one.
  if (claimOff !== undefined) recordClaimSkipped(store, handle.id, taskId, run.repo, claimOff);
  if (retargeted !== undefined) recordRetargeted(store, ctx.event.id, handle.id, taskId, { ...retargeted, checkout });
  // 27a: the run session inherits the kernel's env (the manager sets no PATH of its own), so the kernel's PATH is the run's.
  if (declared !== undefined) recordDeclaredChecks(store, handle.id, taskId, run, checkout, declared, process.env.PATH);
  return { session_id: handle.id, ...(releasedLockOf === undefined ? {} : { released_lock_of: releasedLockOf }), ...(comment === undefined ? {} : { comment }) };
}

/** 28l: the event a run session started out of Loomwright's PR claim scope appends (its playbook has `pr_claim` off). */
export const PR_CLAIM_SKIPPED_EVENT = "pr_claim_skipped";

/** The playbook's id, name and `pr_claim` as read (`prClaimOf`: unset is off), else `undefined` (gone). */
function playbookClaimOf(store: Store, playbook: number): { readonly playbook: number; readonly name: string; readonly pr_claim: PrClaim } | undefined {
  const row = store.prepare<[number], { name: string; pr_claim: string | null }>("SELECT name, pr_claim FROM playbooks WHERE id = ?").get(playbook);
  if (row === undefined) return undefined;
  return { playbook, name: row.name, pr_claim: prClaimOf(row.pr_claim) };
}

/**
 * Appends the run session's ONE `pr_claim_skipped` event (28l): `{playbook, playbook_name, repo, session}`. It never
 * throws: the session has started, so a failed append loses only the record.
 */
function recordClaimSkipped(store: Store, sessionId: number, taskId: number | null, repo: string, off: { readonly playbook: number; readonly name: string }): void {
  try {
    appendEvent(store, PR_CLAIM_SKIPPED_EVENT, { sessionId, taskId }, { playbook: off.playbook, playbook_name: off.name, repo, session: sessionId }, new Date().toISOString());
  } catch {
    // The session runs either way; the audit row is what is lost.
  }
}

/** The `coordinator_link_failed` event: the start's link could not be written (the lane watch links a resume on its next pass). */
export const COORDINATOR_LINK_FAILED_EVENT = "coordinator_link_failed";

/**
 * Link coordinator session `sessionId` to each run it coordinates from its start (`runsAtStart`, D82). It never throws:
 * the session has started, so a failed write is one `coordinator_link_failed` event and the step still stores the id.
 */
function linkAtStart(store: Store, run: Run, checkout: string, continuedFrom: number | undefined, sessionId: number, taskId: number | null): void {
  try {
    const at = new Date();
    for (const r of runsAtStart(store, checkout, run.kind === "resume" ? run.run_id : undefined, continuedFrom)) {
      linkCoordinator(store, checkout, r, sessionId, run.agent, at);
    }
  } catch (err) {
    try {
      appendEvent(store, COORDINATOR_LINK_FAILED_EVENT, { sessionId, taskId }, { checkout, error: messageOf(err) }, new Date().toISOString());
    } catch {
      // A closed store (the kernel stopping) loses only the record.
    }
  }
}

/** The run kinds whose policy carries the repo's declared checks (25d): never a merge. */
const DECLARED_CHECK_KINDS: readonly AutomateRunKind[] = Object.freeze(["backlog", "resume", "review_pr"]);

/** The stored repo policy's detected default branch (`getRepoPolicy`), or `null` when none is recorded. */
function defaultBranchOf(store: Store, repo: string): string | null {
  const branch = getRepoPolicy(store, repo).detected?.["default_branch"];
  return typeof branch === "string" && branch !== "" ? branch : null;
}

/** The most admitted checks, skipped lines and unrunnable checks one `run_declared_checks` event lists (the counts are always whole). */
const MAX_EVENT_DECLARATIONS = 100;

/**
 * Appends the run session's ONE `run_declared_checks` event (25d): the repo, the checkout, the base ref and commit
 * (or `null` and the reason), the admitted checks (command text and source) and the skipped lines (text, source and
 * reason), and the admitted checks whose executable `runPath` cannot find (command, executable and the owner's line,
 * 27a). It never throws: the session has started, so a failed append is swallowed and the step still stores the
 * session's id.
 */
function recordDeclaredChecks(store: Store, sessionId: number, taskId: number | null, run: Run, checkout: string, read: DeclaredChecksRead, runPath: string | undefined): void {
  try {
    const unrunnable = unrunnableDeclaredChecks(read, runPath);
    appendEvent(
      store,
      "run_declared_checks",
      { sessionId, taskId },
      {
        repo: run.repo,
        checkout,
        kind: run.kind,
        base_ref: read.base_ref,
        base_sha: read.base_sha,
        ...(read.reason === undefined ? {} : { reason: read.reason }),
        admitted: read.admitted.slice(0, MAX_EVENT_DECLARATIONS).map((c) => ({ command: c.command, source: c.source })),
        admitted_count: read.admitted.length,
        skipped: read.skipped.slice(0, MAX_EVENT_DECLARATIONS).map((s) => ({ text: s.text, source: s.source, reason: s.reason })),
        skipped_count: read.skipped.length,
        unrunnable: unrunnable.slice(0, MAX_EVENT_DECLARATIONS).map((u) => ({ command: u.command, executable: u.executable, line: u.line })),
        unrunnable_count: unrunnable.length,
      },
      new Date().toISOString(),
    );
  } catch {
    // The session runs either way; the audit row is what is lost (fail open on the record, never on the grant).
  }
}

/**
 * The playbook version a run session records and the model it runs on, chosen together (see the call site). The base
 * pair is the session resumed in place, when there is one, else the source session (`caller`).
 */
function runVersionOf(
  store: Store,
  playbook: number,
  pb: { readonly status: string; readonly version: number },
  caller: { readonly playbook_version?: number | null; readonly model?: string | null },
  resumed: { readonly playbook_version?: number | null; readonly model?: string | null } | undefined,
): { version: number | null | undefined; model: string } {
  const base = resumed ?? caller;
  const kept = { version: base.playbook_version, model: base.model as string };
  if (pb.status !== "enabled") return kept;
  if (pb.version === base.playbook_version) return { ...kept, version: pb.version };
  const model = versionModelOf(store, playbook, pb.version);
  // A resume in place runs on its session's own model: the newer version only when that model is the version's.
  if (resumed !== undefined) return model !== undefined && model === kept.model ? { version: pb.version, model } : kept;
  // A source session that records no version: the enabled one, on its model when the snapshot names one.
  if (base.playbook_version === null || base.playbook_version === undefined) return { version: pb.version, model: model ?? kept.model };
  if (model === undefined) return kept;
  return { version: pb.version, model };
}

/**
 * The brain's route for a `message` event whose payload carries `automate_run`:
 * start the kind's run session once for the event (see the module comment).
 * Resolves when the step is stored; it never awaits the session itself.
 */
export async function handleAutomateRun(ctx: EventContext): Promise<void> {
  const { run, continuation } = launchOf(ctx.event.id, ctx.event.payload);
  await ctx.runStepAsync("automate-run", () => startRun(ctx, run, continuation));
}

/** The event's run, and for a `continue` payload (23o) the session to continue and its prompt; the run is the launch's own kind (`of`). */
function launchOf(eventId: number, payload: Readonly<Record<string, unknown>>): { run: Run; continuation?: Continuation } {
  const raw = payload[AUTOMATE_RUN_KEY];
  if (typeof raw !== "object" || raw === null || Array.isArray(raw) || (raw as Record<string, unknown>).kind !== "continue") {
    return { run: automateRunOf(eventId, payload) };
  }
  const r = raw as Record<string, unknown>;
  const bad = (what: string): TypeError => new TypeError(`event ${eventId}: a run continuation needs ${what}`);
  if (!isPositiveId(r.session)) throw bad("session, a positive integer");
  if (typeof r.prompt !== "string" || r.prompt === "" || r.prompt.length > CONTINUE_PROMPT_MAX) throw bad(`prompt, a string of 1 to ${CONTINUE_PROMPT_MAX} characters`);
  if (typeof r.of !== "string" || !(AUTOMATE_RUN_KINDS as readonly string[]).includes(r.of)) throw bad(`of, one of ${AUTOMATE_RUN_KINDS.join(", ")}`);
  return { run: automateRunOf(eventId, { ...payload, [AUTOMATE_RUN_KEY]: { ...r, kind: r.of } }), continuation: { session: r.session, prompt: r.prompt } };
}
