import type { HoldAnswer } from "../budget/token-limits.js";
import { randomUUID as nodeRandomUUID } from "node:crypto";
import { lstatSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { query as sdkQuery } from "@anthropic-ai/claude-agent-sdk";
import type {
  CanUseTool,
  EffortLevel,
  HookCallback,
  HookJSONOutput,
  Options,
  SDKMessage,
  SDKResultMessage,
  SDKUserMessage,
  SpawnOptions,
  SpawnedProcess,
} from "@anthropic-ai/claude-agent-sdk";
import { withQuiet } from "../notifications/switch.js";
import { holdForLaneSlot } from "../automate/lane-slots.js";
import { KERNEL_APPLIED_ACTIONS, MAX_APPROVAL_SUBJECT, getApproval, holdOrUseGrant, ownerAnswersOf, requestApproval } from "../approvals/store.js";
import { relayWithdrawText, withdrawOwnerQuestions, withdrawnNote } from "../approvals/replace.js";
import { OWNER_QUESTION_RELABELED_EVENT, OWNER_QUESTION_RELAYS_EVENT, laneCardOfTwin, relabelLaneCopies } from "../automate/lane-twin.js";
import type { HeldScope, Relabeled, RelayTarget } from "../automate/lane-twin.js";
import {
  DECLINED_TEXT,
  OWNER_QUESTION_TOOL,
  WITHDRAWN_TEXT,
  answeredInput,
  withKernelNote,
  ownerQuestionsEnabled,
  parseOwnerQuestions,
  questionAction,
  questionPayload,
} from "./owner-question.js";
import type { OwnerQuestion } from "./owner-question.js";
import { CUT_SHORT_REASON, cutShortOf, isSilent } from "./ending.js";
import { KeychainError } from "../auth/keychain.js";
import { clearCredentialRejected, recordCredentialRejected } from "../auth/metadata.js";
import { recordDraftOutput } from "../integrations/drafts.js";
import type { DraftRecord } from "../integrations/drafts.js";
import { CONNECTOR_KINDS } from "../integrations/types.js";
import type { ConnectorKind } from "../integrations/types.js";
import { PLAYBOOK_MODES, prClaimOf } from "../playbooks/types.js";
import type { PlaybookMode, PrClaim } from "../playbooks/types.js";
import { AuthProviderError } from "../auth/types.js";
import type { AuthProvider, BaseEnv, ChildEnv } from "../auth/types.js";
import { isInsideResolved, isProtectedPath, protectedLocationsText, resolvedPath } from "../protected-paths.js";
import { loomwrightAdapterStatus } from "../loomwright/active-install.js";
import { withoutGateOptout } from "../loomwright/gate-optout-env.js";
import { checkoutConfinement, refTracksRunState, writeTargetInGitConfig, writeTargetInGitDir } from "../loomwright/run-state-checkout.js";
import { refoldRunsRepoCode } from "../loomwright/release-refold-gate.js";
import { coordinatorLaneMerge } from "../loomwright/lane-integration-gate.js";
import { samplerPinnedPolicy } from "../loomwright/lane-sampler-pin.js";
import type { LoomwrightAdapterStatus } from "../loomwright/active-install.js";
import { hostSwitchNameProblem } from "../loomwright/contract.js";
import type { LoomwrightHostSwitch } from "../loomwright/contract.js";
import type { Store } from "../store/store.js";
import { LoomwrightSessionError, loomwrightSessionErrorCode, readSessionLoomwright, resolveSessionLoomwright } from "./loomwright-path.js";
import { admittedScriptForm, LANE_SAMPLER, LOOMWRIGHT_DRIVER_PROFILES, LOOMWRIGHT_RUN_ID, loomwrightScriptPaths } from "./loomwright-scripts.js";
import { userMessage } from "./prompt.js";
import type { SessionPicture } from "./prompt.js";
import { MCP_PROXY_SESSION_PREFIX, TOOL_SEARCH, builtInTools, listsOnlyAllowed, loadsOnDemand } from "./tool-list.js";
import { CLAIM_HOLDER_ENV, CLAIM_OWNERS_ENV, ONLY_THE_PROMPT, POWERSHELL_OFF, STUDIO_SESSION_ENV, TOOL_DEFERRAL_OFF, TOOL_DEFERRAL_ON, claimOwnersFor, isClaimHolder, isClaimOwnersValue } from "./kernel-env.js";
import { runLaunchOf } from "../automate/run-sessions.js";
import { isKillSwitchEngaged } from "../api/kill-switch.js";
import { GithubSessionAuth, GithubTokenUnavailableError } from "./github-session-auth.js";
import type { MintedGithubToken, TrackedProcess } from "./github-session-auth.js";
import { DRY_RUN_DENY_MESSAGE, classifyDryRunCall, dryRunUsage } from "./dry-run.js";
import { GITHUB_CLI_DENY_REASON, draftDecision, draftDenyReason, draftPayloadOf, githubCliDecision } from "./draft-mode.js";
import { latestOrphanReason } from "./orphans.js";
import { EFFORT_ENV, SESSION_EFFORT_EVENT, decideEffort } from "./effort.js";
import { SESSION_COMPACTED_EVENT, SESSION_CONTEXT_EVENT, contextTokensOf, contextWindowOf } from "./context-size.js";
import { readScopeVerdict, scopedGithubToolNames, searchToolOptIn } from "./read-scope.js";
import { talkVerdict } from "./talk-hold.js";
import { turnActed } from "./turn-acted.js";
import { ALWAYS_HELD_TOOLS, CALENDAR_READ_TOOLS, EMAIL_DRAFT_TOOL, EMAIL_READ_TOOLS, EMAIL_SEND_TOOL, GITHUB_WRITE_TOOLS, boundaryDecision, boundaryDenyReason, classifyToolCall, decideToolUse, freezePolicy, mayCreateRunFile, NEVER_CATEGORIES, runFileWrite, runGateView, runSystemPrompt, safeRunFileCreation, shellCommandOf, writeToolPath } from "./policy.js";
import type { NeverCategory, ToolCallClass, ToolDecision, ToolDecisionReason } from "./policy.js";
import { heldAnswerRelayDenial, laneAnswerRelayOf, optoutRelayDenial, ownerClaimDenial, recordLaneAnswerRelay, relayedCardOf, unreadLaneAnswerDenial } from "./lane-answer-relay.js";
import { QUESTION_NOTICE_DEFER_MS, managerAnswersInAutoMode } from "../automate/question-routing.js";
import type { LaneAnswerRelay } from "./lane-answer-relay.js";
import { holdCode, holdText } from "../approvals/hold.js";
import { storedStartReason } from "./start-reason.js";
import { recordNotification } from "../notifications/record.js";
import { platformFence } from "../fence/index.js";
import type { Fence } from "../fence/index.js";
import { credentialByPipe } from "./credential-pipe.js";
import { POWERSHELL_TOOL, unreadableFolder } from "./windows-names.js";
import { SESSION_UNFENCED_EVENT, canRunCommands, fenceLaunch, projectBoxLaunch, refuseWithoutStarter } from "./session-fence.js";
import type { FencedLaunch } from "./session-fence.js";
import { readFenceSetting } from "../fence/setting.js";
import { UNSEEN, inTheWay, notNow, openRuns, projectBusy, projectFolders, runningPrograms } from "./project-hold.js";
import type { ProjectWork, RunningFor, WorkKind } from "./project-hold.js";
import {
  KILL_GROUP_DEADLINE_MS,
  LEADER_EXIT_WAIT_MS,
  StderrTail,
  descendantGroups,
  isProcessGroupAlive,
  isValidPgid,
  killGroupUntilGone,
  killProcessGroup,
  leaderBasename,
  pidsHoldingEnv,
  readGroupLeader,
  readParentPid,
  isProcessAlive,
  readGroupLeaderAsync,
  snapshotProcessTable,
  spawnInNewProcessGroup,
} from "./spawner.js";
import {
  AdmissionRefusedError,
  admissionRefusalMessage,
  DEFAULT_RESUME_PROMPT,
  DEFAULT_STOP_GRACE_MS,
  MAX_RESUME_ATTEMPTS,
  RUN_WAKE_NOTE_MAX,
  SessionError,
  TERMINAL_STATUSES,
  isContinuableStatus,
  isTerminalStatus,
} from "./types.js";
import type {
  AdmissionDecision,
  AdmissionRequest,
  AllowedPermissionMode,
  CancelTimer,
  DryRunReport,
  GroupLeader,
  HeldToolCheck,
  HeldToolVerdict,
  ProcessEntry,
  ProcessTable,
  QueryFn,
  QueryHandle,
  ResumeSessionParams,
  SessionHandle,
  SessionManagerDeps,
  SessionManagerOptions,
  SessionRow,
  SessionStatus,
  SpawnFn,
  StartSessionParams,
  ToolPolicy,
  WouldDoEntry,
} from "./types.js";
import { forProject, runsOwn, workHome } from "./work-user.js";

/** Cap for a recorded stack or stderr tail. The error message itself is never truncated. */
const MAX_RECORDED_TEXT = 64 * 1024;
/** A Bash command in a `tool_decision` event is truncated to this many characters. */
const MAX_EVENT_COMMAND_CHARS = 500;

/**
 * One `tool_decision` event's payload: the Bash command (truncated), the approval id and the SDK's
 * `tool_use_id` (which call of the turn it decided, so two calls to one tool are told apart) and the
 * draft output id (a `draft_mode` deny) only when present.
 */
function toolDecisionPayload(
  tool: string | null,
  decision: "allow" | "deny",
  reason: string,
  command: string | undefined,
  approvalId: number | undefined,
  toolUseId: string | undefined,
  draftOutputId?: number,
): Record<string, unknown> {
  return {
    tool,
    decision,
    reason,
    ...(command === undefined ? {} : { command: command.slice(0, MAX_EVENT_COMMAND_CHARS) }),
    ...(approvalId === undefined ? {} : { approval_id: approvalId }),
    ...(toolUseId === undefined ? {} : { tool_use_id: toolUseId }),
    ...(draftOutputId === undefined ? {} : { draft_output_id: draftOutputId }),
  };
}

/** D90: thrown inside the gate to leave the decision chain with an `owner_hold` or `owner_help` deny already set (not a gate error). */
class OwnerHoldDeny extends Error {}

/** The gate-local `tool_decision` reasons, beside the public `ToolDecisionReason` (`policy.ts`). */
type GateReason = ToolDecisionReason | "kernel_gate_error" | "limit_stop" | "dry_run" | "held_refused" | "owner_hold" | "owner_help" | "not_the_owners_answer" | "lane_answer_unread" | "kernel_step" | "kernel_relay" | "talk_yes" | "talk_read_back" | "talk_needs_typing";
// D94 adds `not_gated`, recorded outside the gate (`#trackToolCalls`) for a call the CLI never asked the gate about.

/**
 * A pre-hold check's answer, checked for its exact shape (`HeldToolVerdict`):
 * `undefined`, `{refuse}` with a non-empty text, or `{display}` with an
 * optional positive-integer `subjectVersion`, an optional non-empty
 * `agentNote` and an optional `subject` of 1 to `MAX_APPROVAL_SUBJECT`
 * characters, and no other key. Anything else
 * (a promise included: the check is synchronous) throws, so the gate denies
 * the call `kernel_gate_error` (fail closed).
 */
function checkedVerdict(value: unknown): HeldToolVerdict | undefined {
  if (value === undefined) return undefined;
  if (typeof value === "object" && value !== null && !Array.isArray(value)) {
    const v = value as Record<string, unknown>;
    const keys = Object.keys(v);
    if (keys.length === 1 && isNonEmptyString(v.refuse)) return { refuse: v.refuse };
    const version = v.subjectVersion;
    const note = v.agentNote;
    const subject = v.subject;
    if (
      typeof v.display === "string" &&
      keys.every((k) => k === "display" || k === "subjectVersion" || k === "agentNote" || k === "subject") &&
      (version === undefined || (typeof version === "number" && Number.isSafeInteger(version) && version > 0)) &&
      (note === undefined || isNonEmptyString(note)) &&
      (subject === undefined || (isNonEmptyString(subject) && subject.length <= MAX_APPROVAL_SUBJECT))
    ) {
      return {
        display: v.display,
        ...(version === undefined ? {} : { subjectVersion: version as number }),
        ...(note === undefined ? {} : { agentNote: note as string }),
        ...(subject === undefined ? {} : { subject: subject as string }),
      };
    }
  }
  throw new TypeError("the held-tool check gave an answer that is not a verdict");
}
/**
 * The event a dry-run start writes with its row (payload `{}`). A resume reads
 * it back: a session that started as a dry run stays one on every resume.
 */
const DRY_RUN_EVENT = "session_dry_run";
/** D128: the `session_status` reason of an `interrupted` session the owner dismissed (`abandonSession`). */
export const DISMISSED_REASON = "dismissed_by_owner";
/** The bundled CLI's executable name; the reaper kills only groups led by it (or leaderless). */
const CLI_BASENAME = "claude";
/** What leads a session's group: its CLI, or in Studio's Linux the box around it (`fence/`, D235). */
const LEADER_BASENAMES: readonly string[] = [CLI_BASENAME, "bwrap"];
/**
 * The reaper treats a live leader as the session's own CLI only when its start
 * time is within this of the recorded one. `ps` prints whole seconds, so the
 * same process always reads the same value; the slack only absorbs rounding.
 */
const LEADER_START_TOLERANCE_MS = 1_000;
/**
 * How often the kernel walks every running CLI's descendants for the process
 * groups its tools started (H08, `session_groups`). One `ps -A` per tick for
 * all sessions, never more than one in flight.
 */
const TOOL_GROUP_POLL_MS = 1_000;

/**
 * Every permission mode the kernel accepts. The keys come from the SDK's
 * `PermissionMode` union (`@anthropic-ai/claude-agent-sdk` sdk.d.ts, verified on
 * 0.3.284) minus `bypassPermissions` (D5). `satisfies Record<AllowedPermissionMode, true>`
 * makes a mismatch a compile error in both directions: a mode the SDK adds is a
 * missing key, and one it drops (or a typo) is an excess key.
 */
const PERMISSION_MODE_SET = {
  default: true,
  acceptEdits: true,
  plan: true,
  dontAsk: true,
  auto: true,
} as const satisfies Record<AllowedPermissionMode, true>;

const ALLOWED_PERMISSION_MODES = Object.keys(PERMISSION_MODE_SET) as readonly AllowedPermissionMode[];

function isAllowedPermissionMode(mode: unknown): mode is AllowedPermissionMode {
  return typeof mode === "string" && Object.hasOwn(PERMISSION_MODE_SET, mode);
}

/** What the identity check found for a recorded group (shared by the reaper and resume). */
type GroupCheck = "no_pgid" | "group_gone" | "pgid_reused" | "leader_unverified" | "owner_alive" | "ours";

/**
 * One reaper decision: the row is now `status` for `reason`. The group is gone
 * or proven foreign ⇒ `interrupted`; it may still be the session's and alive
 * (`leader_unverified`, `kill_incomplete`, `reap_error`) ⇒ `orphaned`.
 */
export interface ReapResult {
  readonly sessionId: number;
  readonly pgid: number | null;
  readonly status: "interrupted" | "orphaned";
  readonly reason:
    | "no_pgid"
    | "group_gone"
    | "pgid_reused"
    | "leader_unverified"
    | "owner_alive"
    | "group_killed"
    | "kill_incomplete"
    | "reap_error";
}

/**
 * What `stopAll` did for one session: the status the stop returned, or
 * `stop_failed` when the stop call itself rejected. `stop_failed` labels the
 * call, never a session status: the row keeps whatever the manager recorded.
 *
 * `ended_on_its_own: true` (present only when true) marks a session that had
 * already ended before the stop (its stream had ended, or it was already
 * `failed:auth`) AND whose groups (the CLI's and every recorded tool group)
 * the stop settled: the stop stopped nothing that was running. Never on a
 * `failed` with reason `kill_incomplete`.
 */
export type StopAllOutcome =
  | { readonly id: number; readonly status: SessionStatus; readonly ended_on_its_own?: true }
  | { readonly id: number; readonly status: "stop_failed"; readonly error: string };

/** Who released an `orphaned` row with `abandonSession`: the CLI (through the API) or another API caller. */
export type AbandonVia = "cli" | "api";

/**
 * Why a session is being stopped. `stop` (a `stopSession` with no mode: the
 * kill switch, `kernel_request_stop`) ends it `stopped` (`stop_requested`).
 * `owner_stop` and `owner_kill` (the owner's `stopSession` modes `stop` and
 * `kill`, phase 5 item 04) end it `stopped` with that reason; `owner_kill`
 * skips the grace. `shutdown` (a graceful kernel stop) runs the same kill
 * but ends it `interrupted` (`kernel_shutdown`), so it is resumable after the
 * restart, exactly as a `kill -9` of the kernel would leave it once reaped.
 */
type StopIntent = "stop" | "owner_stop" | "owner_kill" | "hold_stop" | "replaced" | "shutdown";

/** The `stopped` reason each intent that ends a session `stopped` records. */
const STOPPED_REASON = {
  stop: "stop_requested",
  owner_stop: "owner_stop",
  owner_kill: "owner_kill",
  // D93: the owner's stop of a session only waiting on them, for the update hold; the run resumes when the hold lifts.
  hold_stop: "update_hold",
  // D280: the owner said more, and another session answers all of it (`replaceSession`).
  replaced: "turn_replaced",
} as const satisfies Record<Exclude<StopIntent, "shutdown">, string>;

/** What `stopSession` takes: no mode keeps the kill switch's stop (`stop_requested`). */
export interface StopSessionOptions {
  /**
   * The owner's stop (phase 5 item 04). `stop`: graceful, stdin EOF and the
   * grace, then the group kill; ends `stopped` (`owner_stop`). `kill`: no
   * grace, the CLI's group and every recorded tool group killed at once; ends
   * `stopped` (`owner_kill`). Absent: the kill switch's stop (`stop_requested`).
   */
  readonly mode?: "stop" | "kill";
  /**
   * D93: with `mode: "stop"`, the owner stopped it for the Loomwright update hold (`../loomwright/update-hold.ts`):
   * the same graceful stop, ending `stopped` with reason `update_hold` instead of `owner_stop`, so nothing reads it as
   * the owner's Stop of the run (its lanes are not stopped, and the Manager is not woken for it).
   */
  readonly reason?: "update_hold";
  /**
   * Called synchronously once the entry guards accept the stop (the session
   * runs in this manager and has not ended; a stop already in flight is
   * joined), before any step of it. Never called for a refusal (`not_found`,
   * `not_live`) or a session that already ended. A throw refuses the stop:
   * the promise rejects with it and nothing is stopped or changed. The owner's
   * routes record their `session_stop_requested` event here, so a refusal
   * records none.
   */
  readonly onAccepted?: () => void;
}

/**
 * Why a recorded tool group was not signalled. `ps_failed`: its ownership
 * could not be checked (the group stays flagged and is checked again by the
 * next reap). Every other reason settles the group for good: `group_gone`
 * (nothing left to kill), `leader_gone` (its leader exited, so nothing can
 * prove the pgid still names this group), `command_differs` and
 * `start_differs` (the pgid now names another process: never signalled).
 */
type GroupSkipReason = "group_gone" | "leader_gone" | "command_differs" | "start_differs" | "no_pgid" | "ps_failed";

/** One unsettled `session_groups` row. */
interface RecordedGroup {
  readonly pgid: number;
  readonly leader_command: string;
  readonly leader_started_at: string;
}

/** Reap reasons that leave a group that may still be the session's alive. */
const LEFT_ALIVE: ReadonlySet<ReapResult["reason"]> = new Set(["leader_unverified", "owner_alive", "kill_incomplete", "reap_error"]);

/**
 * The prompt channel: a push-based async iterable the SDK reads as streaming
 * input (required for in-process kernel tools, Q5). `close()` ends it; the SDK
 * then ends the CLI's stdin.
 */
class InputChannel implements AsyncIterable<SDKUserMessage> {
  readonly #queue: SDKUserMessage[] = [];
  readonly #waiters: ((r: IteratorResult<SDKUserMessage>) => void)[] = [];
  #closed = false;

  get closed(): boolean {
    return this.#closed;
  }

  push(message: SDKUserMessage): boolean {
    if (this.#closed) return false;
    const waiter = this.#waiters.shift();
    if (waiter !== undefined) waiter({ value: message, done: false });
    else this.#queue.push(message);
    return true;
  }

  close(): void {
    if (this.#closed) return;
    this.#closed = true;
    for (const waiter of this.#waiters.splice(0)) waiter({ value: undefined, done: true });
  }

  [Symbol.asyncIterator](): AsyncIterator<SDKUserMessage> {
    return {
      next: () => {
        const queued = this.#queue.shift();
        if (queued !== undefined) return Promise.resolve({ value: queued, done: false });
        if (this.#closed) return Promise.resolve({ value: undefined, done: true });
        return new Promise((resolve) => this.#waiters.push(resolve));
      },
      return: () => {
        this.close();
        return Promise.resolve({ value: undefined, done: true });
      },
    };
  }
}

/** One `query()` run: the start, or one resume attempt. */
interface Attempt {
  readonly number: number;
  readonly input: InputChannel;
  readonly abortController: AbortController;
  readonly stderrTail: StderrTail;
  readonly closeInputOnResult: boolean;
  /** D95: the env this attempt's CLI was launched with: a run step the gate hands to the kernel runs with it. */
  readonly env: ChildEnv;
  /** Resume attempts are not confirmed until assistant output or a successful result. */
  confirmed: boolean;
  query: QueryHandle | undefined;
  child: SpawnedProcess | undefined;
  pgid: number | undefined;
  /** The group was killed until `ESRCH`: it is gone and is never signalled again. */
  groupGone: boolean;
  /** The kill-until-gone in flight, shared by concurrent callers. */
  killing: Promise<void> | undefined;
  /** A kill of this group gave up or errored and flagged the row (`kill_incomplete_at`). */
  killFlagged: boolean;
  /** Node reaped the CLI (it emitted `exit`): its pid may be reused, so the tool-group poll stops walking it. */
  leaderExited: boolean;
  /** Every recorded tool group of the session is confirmed gone or proven not the session's (`session_groups`). */
  toolGroupsDone: boolean;
  readonly exited: Promise<void>;
  markExited: () => void;
  /**
   * Resolves once the group kill `onSpawn` started (a spawn that reported
   * after a stop was accepted, `#killLateSpawn`) has finished; never before.
   * `#stop` races it, with a limit, when it found no pgid.
   */
  readonly spawnKilled: Promise<void>;
  markSpawnKilled: () => void;
  /** Resolves once this attempt's stream has ended (`#consume` returned). */
  readonly streamEnded: Promise<void>;
  markStreamEnded: () => void;
  sawInit: boolean;
  /** A start that resumes an earlier session's SDK conversation (`StartSessionParams.continueFrom`): its gone-conversation ending is told apart. */
  readonly continuation: boolean;
  /**
   * D94: the uuid the kernel stamps on this attempt's prompt. The CLI names it on the result of the turn that answered
   * the prompt (`user_message_uuid(s)`), so a result the CLI made on its own (a resume's delivery of an earlier
   * session's unfinished background task) is told apart from the prompt's.
   */
  readonly promptUuid: string;
  /** The first result that answers the prompt (`answersPrompt`), not merely the stream's first. */
  firstResult: SDKResultMessage | undefined;
  lastResult: SDKResultMessage | undefined;
  /** The `result` text of this attempt's last successful `result` message (`SessionHandle.result`). */
  lastSuccessText: string | undefined;
  authTimer: CancelTimer | undefined;
  /**
   * Bug 7: the CLI's live background tasks (`system/background_tasks_changed`, REPLACE semantics, ambient ones left
   * out). While any is live, a result does not close the input: closing it makes the CLI kill them 5 s later.
   */
  backgroundTasks: readonly string[];
  /** The input is held open past a result for live background work; `releaseHeld` closes it. */
  inputHeld: boolean;
  /** The input was held at least once: the verdict is then the last result, not the first. */
  everHeld: boolean;
  /** The kernel's ceiling on a held input (`backgroundWaitCeilingMs`). */
  heldTimer: CancelTimer | undefined;
  /** The background work ended while held: close at the next result, or after `NOTIFICATION_TURN_GRACE_MS` if no turn starts. */
  heldGrace: CancelTimer | undefined;
  /** `credentialFingerprintOf` of the env this attempt was launched with: a server refusal is recorded against it. */
  readonly credentialFingerprint: string | undefined;
  /** The server answered this attempt (assistant output or a successful result): its credential works. Cleared once. */
  credentialAccepted: boolean;
  /** The model this attempt runs (its launch's), for reading the context window off a result's `modelUsage`. */
  readonly contextModel: string;
  /**
   * The context size of this attempt's newest main-loop API call (`contextTokensOf` of the last top-level assistant
   * message's `usage`), recorded as `session_context` at each result. A subagent's messages are its own context.
   */
  lastContextTokens: number | undefined;
}

/** The outcome computed from a finished stream, before the group cleanup. */
interface Verdict {
  readonly to: SessionStatus;
  readonly payload: Record<string, unknown>;
}

interface LiveSession {
  readonly id: number;
  sdkSessionId: string;
  readonly policy: ToolPolicy;
  /** `StartSessionParams.onText`: set before the first launch, dropped if it throws. */
  onText: ((text: string, fresh: boolean, whole?: boolean) => void) | undefined;
  /** D259: what it is to others in its project; none where the fence doesn't ask, or when it can start no program. */
  work: ProjectWork | undefined;
  /** The next piece of text starts a new block. */
  textFresh: boolean;
  status: SessionStatus;
  attempt: Attempt | undefined;
  stopping: boolean;
  /** D280: another session takes this one's place: the gate refuses every call from here on. */
  replaced: boolean;
  /** Tool calls the gate is deciding now. */
  deciding: number;
  stopPromise: Promise<SessionStatus> | undefined;
  /**
   * The intent of the stop in flight, read when it writes the status: an
   * owner's kill that arrives while it waits out its grace turns it into
   * `owner_kill` (a `shutdown` keeps its own).
   */
  stopIntent: StopIntent | undefined;
  /** Set only while the stop in flight waits out its grace: ends that wait at once (a kill arrived). */
  cutGrace: (() => void) | undefined;
  authFailed: boolean;
  /** lq8 (D60): the auth provider this session runs on (the session provider, or the run provider for a kernel run). */
  readonly auth: AuthProvider;
  /**
   * Set once the stream has ended and its outcome is computed, before the
   * group cleanup is awaited: a stop arriving during that cleanup finishes
   * with it instead of `stopped` (the session had already ended).
   */
  verdict: Verdict | undefined;
  settled: boolean;
  readonly done: Promise<SessionStatus>;
  resolveDone: (status: SessionStatus) => void;
  /**
   * How many results this session has had, across every attempt (a resume reuses this object): a CLI context
   * count answered after a newer result of the same session is dropped, even one from an attempt that has since
   * died and been resumed (PR #451 review).
   */
  results: number;
  /** `SessionHandle.result`: derived from `done`, never rejects. */
  readonly result: Promise<string | null>;
  /**
   * Set for a dry-run session (a dry-run start, a dry-run resume, or any
   * resume of a session that started as one), for every attempt: the gate
   * reads it on each call, so a launch can never drop it.
   */
  readonly dryRun: DryRunState | undefined;
  /** `SessionHandle.dryRun`: derived from `result`, never rejects; `null` for a real run. */
  readonly dryRunReport: Promise<DryRunReport | null>;
  /**
   * 28o: the tool use ids the gate allowed, for the kernel's `canUseTool` (present only when the policy allows
   * `AskUserQuestion`, `ownerQuestionsEnabled`): `canUseTool` lets through only a call whose id is here, so it can
   * never widen the gate. `questions` holds the ids it admitted as owner questions (`owner_question`).
   */
  readonly admitted: { readonly allowed: Set<string>; readonly questions: Set<string> } | undefined;
  /**
   * D94: the `tool_use_id` of every call that reached the gate and is waiting for its `tool_result`, and the tool name
   * of every streamed `tool_use` not yet answered. A `tool_result` for a call the gate never saw gets a `not_gated`
   * `tool_decision`, so no tool call is ever left without one.
   */
  readonly gatedToolUses: Set<string>;
  readonly pendingToolNames: Map<string, string>;
}

/**
 * A dry-run session's in-memory record (`DryRunReport`), across the launch
 * attempts of one `startSession`/`resumeSession` call. A resume starts a fresh
 * one; earlier entries survive only as `tool_decision` events (`dry_run`).
 */
interface DryRunState {
  /** Every would-do entry whose deny was recorded, in call order. */
  readonly wouldDo: WouldDoEntry[];
  /** The last `result` message's raw `modelUsage` (a cumulative total: replaced, never added). */
  lastModelUsage: unknown;
  /** A forced-draft dry run (`StartSessionParams.forceDraft`): the gate drafts an outward call instead of recording a would-do entry. */
  readonly forceDraft: boolean;
}

/** The frozen report of a dry-run session that ended with `finalText`. */
function dryRunReportOf(state: DryRunState, finalText: string | null): DryRunReport {
  return Object.freeze({ wouldDo: Object.freeze([...state.wouldDo]), finalText, usage: dryRunUsage(state.lastModelUsage) });
}

type ConsumeOutcome =
  | { readonly kind: "ended" }
  | { readonly kind: "rejected"; readonly error: unknown }
  /** A resume attempt failed before it was confirmed; the resume loop retries. */
  | { readonly kind: "attempt_failed"; readonly error: unknown };

interface LaunchConfig {
  readonly number: number;
  readonly prompt: string;
  /** Of a start alone: they are kept nowhere, so a resume has none. */
  readonly pictures?: readonly SessionPicture[];
  readonly model: string;
  /** The level to send (D197, `#effortOf`); null ⇒ one is saved but not sent; undefined ⇒ none is saved. */
  readonly effort: EffortLevel | null | undefined;
  readonly permissionMode: AllowedPermissionMode;
  readonly cwd: string;
  readonly env: ChildEnv;
  readonly loomwrightPath: string;
  readonly closeInputOnResult: boolean;
  /** `{sessionId}` for a start, `{resume}` for a resume. */
  readonly sessionOptions: Pick<Options, "sessionId" | "resume">;
  readonly resumeMode: boolean;
  /** The row's agent and task, for the `mcpServers` factory. */
  readonly agent: string | null;
  readonly task: number | null;
}

interface ResumeContext {
  readonly prompt: string;
  readonly model: string;
  /** The level every retry attempt sends (D197), decided once when the resume began. */
  readonly effort: EffortLevel | null | undefined;
  readonly permissionMode: AllowedPermissionMode;
  readonly cwd: string;
  readonly loomwrightPath: string;
  /** The host switch of the contract at `loomwrightPath`, read once when the resume began. */
  readonly hostSwitch: LoomwrightHostSwitch;
  readonly closeInputOnResult: boolean;
  readonly sdkSessionId: string;
  /** The row's agent, task and playbook, for the admission request of every retry attempt. */
  readonly agent: string | null;
  readonly taskId: number | null;
  readonly playbook: number | null;
  /** The live, write-granted session's GitHub env additions (`GithubSessionAuth.install`); `{}` for any other session. Every retry attempt launches with it. */
  readonly githubEnv: ChildEnv;
  /** Loomwright's PR claim holder (28g, `ResumeSessionParams.claimHolder`), or `undefined`. Every retry attempt launches with it. */
  readonly claimHolder: string | undefined;
  /** Loomwright's PR claim scope (28l, `ResumeSessionParams.claimOwners`), or `undefined`. Every retry attempt launches with it. */
  readonly claimOwners: string | undefined;
  /** D78: every retry attempt's admission is asked beside the agent's run sessions (`ResumeSessionParams.besideRuns`). */
  readonly besideRuns: boolean;
}

/** D78: the `besideRuns` part of an admission request: the key only when set, so every other request is unchanged. */
function besideRunsOf(besideRuns: boolean | undefined): { readonly besideRuns?: true } {
  return besideRuns === true ? { besideRuns: true } : {};
}

/**
 * The `playbook` part of an admission request: the key only for a playbook's
 * session, else nothing, so a request that is not a playbook's keeps exactly
 * its five fields. Any stored id is passed on as it is (a start's was checked
 * positive and existing), so a damaged one reaches the check, which refuses
 * an unknown playbook (fail closed), instead of reading as no playbook.
 */
function playbookOf(playbook: number | null | undefined): { readonly playbook?: number } {
  return typeof playbook === "number" ? { playbook } : {};
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function errorStack(err: unknown): string | undefined {
  return err instanceof Error && typeof err.stack === "string" ? err.stack.slice(0, MAX_RECORDED_TEXT) : undefined;
}

function errnoCode(err: unknown): string | undefined {
  return typeof err === "object" && err !== null ? (err as { code?: string }).code : undefined;
}

/** The last `MAX_RECORDED_TEXT` characters. */
function tail(text: string): string {
  return text.length > MAX_RECORDED_TEXT ? text.slice(text.length - MAX_RECORDED_TEXT) : text;
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.trim() !== "";
}

function isStringArray(value: unknown): value is readonly string[] {
  return Array.isArray(value) && value.every((v) => typeof v === "string");
}

/** Refuse `bypassPermissions` and any missing/unknown mode, before any row or spawn. */
function checkPermissionMode(mode: unknown): AllowedPermissionMode {
  if (mode === "bypassPermissions") {
    throw new SessionError("forbidden_permission_mode", "permissionMode bypassPermissions is never allowed (D5)");
  }
  if (!isAllowedPermissionMode(mode)) {
    throw new SessionError("invalid_params", `permissionMode is required and must be one of ${ALLOWED_PERMISSION_MODES.join(", ")}`);
  }
  return mode;
}

function checkPolicy(policy: unknown): ToolPolicy {
  const p = policy as Partial<ToolPolicy> | undefined;
  if (typeof p !== "object" || p === null || !isStringArray(p.allowedTools) || !isStringArray(p.allowedBashPrefixes)) {
    throw new SessionError("invalid_params", "policy must have string arrays allowedTools and allowedBashPrefixes");
  }
  if (p.never !== undefined) {
    const never: unknown = p.never;
    if (!Array.isArray(never)) throw new SessionError("invalid_params", "policy never must be an array of never categories");
    const at = never.findIndex((v: unknown) => !(NEVER_CATEGORIES as readonly unknown[]).includes(v));
    if (at !== -1) {
      const bad = never[at] as unknown;
      // The value is untrusted data: a string is quoted (and cut), anything else is named by its type only.
      const shown = typeof bad === "string" ? JSON.stringify(bad.slice(0, 64)) : bad === null || bad === undefined ? String(bad) : Array.isArray(bad) ? "an array" : typeof bad === "object" ? "an object" : `a ${typeof bad}`;
      throw new SessionError("invalid_params", `policy never[${at}] is ${shown}, not one of ${NEVER_CATEGORIES.join(", ")}`);
    }
  }
  if (p.loomwrightScripts !== undefined && !isStringArray(p.loomwrightScripts)) {
    throw new SessionError("invalid_params", "policy loomwrightScripts must be an array of script names");
  }
  if (
    p.heldLoomwrightSteps !== undefined &&
    (!Array.isArray(p.heldLoomwrightSteps) ||
      !p.heldLoomwrightSteps.every(
        (s: unknown) =>
          typeof s === "object" &&
          s !== null &&
          typeof (s as { script?: unknown }).script === "string" &&
          Array.isArray((s as { except?: unknown }).except) &&
          ((s as { except: unknown[] }).except).every((w) => typeof w === "string") &&
          typeof (s as { why?: unknown }).why === "string",
      ))
  ) {
    throw new SessionError("invalid_params", "policy heldLoomwrightSteps must be an array of {script, except, why}");
  }
  if (p.releasedLoomwrightSubcommands !== undefined) {
    const released: unknown = p.releasedLoomwrightSubcommands;
    const held = (p.heldLoomwrightSteps ?? []) as readonly { script: string; except: readonly string[] }[];
    // D135: a refused subcommand is released only as a held step: the same policy must hold that script for it.
    const heldFor = (script: string, subcommand: string): boolean => held.some((h) => (h.script === script || h.script.endsWith(`/${script}`)) && !h.except.includes(subcommand));
    if (
      !Array.isArray(released) ||
      !released.every(
        (r: unknown) =>
          typeof r === "object" &&
          r !== null &&
          typeof (r as { script?: unknown }).script === "string" &&
          typeof (r as { subcommand?: unknown }).subcommand === "string" &&
          heldFor((r as { script: string }).script, (r as { subcommand: string }).subcommand),
      )
    ) {
      throw new SessionError("invalid_params", "policy releasedLoomwrightSubcommands must be an array of {script, subcommand}, each held by the policy's heldLoomwrightSteps");
    }
  }
  if (p.loomwrightDriverProfile !== undefined && !(LOOMWRIGHT_DRIVER_PROFILES as readonly unknown[]).includes(p.loomwrightDriverProfile)) {
    throw new SessionError("invalid_params", `policy loomwrightDriverProfile must be one of ${LOOMWRIGHT_DRIVER_PROFILES.join(", ")}`);
  }
  if (p.loomwrightRunId !== undefined && (typeof p.loomwrightRunId !== "string" || !LOOMWRIGHT_RUN_ID.test(p.loomwrightRunId))) {
    throw new SessionError("invalid_params", "policy loomwrightRunId must be a Loomwright run id");
  }
  if (p.loomwrightLaneCoordinator !== undefined && typeof p.loomwrightLaneCoordinator !== "boolean") {
    throw new SessionError("invalid_params", "policy loomwrightLaneCoordinator must be a boolean");
  }
  // 25d: kernel-only, set by the launch from the base branch's declarations: each a non-empty list of non-empty words.
  if (p.declaredChecks !== undefined && (!Array.isArray(p.declaredChecks) || !p.declaredChecks.every((c: unknown) => isStringArray(c) && c.length > 0 && c.every((w) => w !== "")))) {
    throw new SessionError("invalid_params", "policy declaredChecks must be an array of non-empty word lists");
  }
  if (p.declaredChecksBase !== undefined && (typeof p.declaredChecksBase !== "string" || !/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(p.declaredChecksBase))) {
    throw new SessionError("invalid_params", "policy declaredChecksBase must be a commit id");
  }
  // D114: kernel-only, set by the launch for a coordinator wake whose step failed: one bounded note.
  if (p.runWakeNote !== undefined && (typeof p.runWakeNote !== "string" || p.runWakeNote === "" || p.runWakeNote.length > RUN_WAKE_NOTE_MAX)) {
    throw new SessionError("invalid_params", `policy runWakeNote must be a string of 1 to ${RUN_WAKE_NOTE_MAX} characters`);
  }
  // D96, D199: kernel-only, set by the brain handler for a Manager wake and by a card's check: absolute roots and owner/repo names.
  if (
    p.readScope !== undefined &&
    (typeof p.readScope !== "object" || p.readScope === null || !isStringArray(p.readScope.roots) || !isStringArray(p.readScope.repos) || !p.readScope.roots.every((r) => r.startsWith("/")))
  ) {
    throw new SessionError("invalid_params", "policy readScope must be {roots: absolute paths, repos: owner/repo names}");
  }
  // D232: kernel-only, set by the brain handler for a spoken message.
  if (p.talk !== undefined && (typeof p.talk !== "object" || p.talk === null)) throw new SessionError("invalid_params", "policy talk must be an object or absent");
  if (p.onlyAllowedTools !== undefined && p.onlyAllowedTools !== true) throw new SessionError("invalid_params", "policy onlyAllowedTools must be true or absent");
  if (p.looking !== undefined && (p.looking !== true || p.onlyAllowedTools !== true)) throw new SessionError("invalid_params", "policy looking must be true, with onlyAllowedTools, or absent");
  return freezePolicy(p as ToolPolicy);
}

/** What a log row keeps in place of anything a browsing session read, wrote or typed (D230). */
export const BROWSING_TEXT_NOT_KEPT = "browsing text not kept";

/** `message` with every text, tool input and tool result in it replaced: which tools ran, and nothing they carried. */
function withoutText(message: SDKMessage): SDKMessage {
  if (message.type !== "assistant" && message.type !== "user") return message;
  const inner = message.message as { readonly content?: unknown };
  const kept = (Array.isArray(inner.content) ? inner.content : []).flatMap((block: { readonly type?: unknown }): object[] =>
    block.type === "text"
      ? [{ ...block, text: BROWSING_TEXT_NOT_KEPT }]
      : block.type === "tool_use"
        ? [{ ...block, input: { note: BROWSING_TEXT_NOT_KEPT } }]
        : block.type === "tool_result"
          ? [{ ...block, content: BROWSING_TEXT_NOT_KEPT }]
          : [],
  );
  return { ...message, message: { ...inner, content: kept } } as unknown as SDKMessage;
}

/**
 * The hook's deny reason for a refused shell command that names one of the session's admitted Loomwright scripts in a
 * shape the rail does not admit (`bash_prefix_not_allowed`, `bash_shell_metacharacter`): the reason code, then the
 * admitted form (`admittedScriptForm`). Every other answer is the reason code alone. Only the text the session reads
 * changes: the recorded `tool_decision` keeps the bare code, and no decision changes (2026-12-11, sessions 455 to 457).
 */
function withAdmittedScriptForm(reason: string, decision: "allow" | "deny", tool: string | null, command: string | undefined, policy: ToolPolicy): string {
  if (decision !== "deny" || command === undefined || (tool !== "Bash" && tool !== "Monitor")) return reason;
  if (reason !== "bash_prefix_not_allowed" && reason !== "bash_shell_metacharacter") return reason;
  const form = admittedScriptForm(command, policy.admittedScriptPaths ?? []);
  return form === undefined ? reason : `${reason}: ${form}`;
}

/**
 * The exact script paths `policy.loomwrightScripts` admit under `installPath`
 * (`loomwrightScriptPaths`, AC15). A `scripts/` directory that cannot be read
 * while the policy names scripts throws a `LoomwrightSessionError` with the
 * existing reason `install_path_invalid` (code `loomwright_not_found`, AC16),
 * for `#refusingLoomwright` to refuse with: never a fallback to a broader grant.
 */
function sessionScriptPaths(installPath: string, policy: ToolPolicy): readonly string[] {
  const read = loomwrightScriptPaths(installPath, policy.loomwrightScripts);
  if (read.ok) return read.paths;
  throw new LoomwrightSessionError(loomwrightSessionErrorCode("install_path_invalid"), "install_path_invalid", read.path, read.message);
}

/**
 * Whether anything is at `path` (a file, a directory, or a symlink, dangling
 * included: `lstat`, never following a link). An error other than "no such
 * entry" reads as "something is there" (fail closed: the run-file creation
 * exception then does not apply).
 */
function pathEntryExists(path: string): boolean {
  try {
    lstatSync(path);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code !== "ENOENT";
  }
}

/**
 * The Loomwright host-mode state dirs live here, under the Studio data dir: `<dataDir>/loomwright-state/session-<root>`,
 * one per SDK conversation, named for its first session (phase 8 item 28i): a continuation (`continueFrom`) and every
 * resume attempt use the dir of the first row on their SDK session id, so Loomwright's host state (`state.md`, its
 * logs and gate files) carries across an approval's continuation instead of starting empty.
 */
export const LOOMWRIGHT_STATE_DIR = "loomwright-state";

/** The two variable names the contract's host switch gives the kernel to set. */
function hostSwitchNames(hostSwitch: LoomwrightHostSwitch): readonly [string, string] {
  return [hostSwitch.env, hostSwitch.state_dir_env];
}

/**
 * `base` without the host-switch names: the kernel owns those two variables,
 * so a value inherited from the daemon's own environment (for example
 * `LOOMWRIGHT_HOST_MODE` exported in the launching shell) never reaches the
 * auth provider or the child. Never mutates `base`.
 */
function withoutHostSwitch(base: BaseEnv, hostSwitch: LoomwrightHostSwitch): BaseEnv {
  const out: Record<string, string | undefined> = { ...base };
  for (const name of hostSwitchNames(hostSwitch)) delete out[name];
  return out;
}

/**
 * Why the host switch cannot be applied to the auth-built `env` (built from
 * `withoutHostSwitch(baseEnv)`), as `{name, why}`, or `undefined`. Refused
 * like any other bad contract (`loomwright_contract`, `contract_invalid`):
 *
 * - a name `hostSwitchNameProblem` refuses (a credential, billing-routing or
 *   process-control variable, or one the kernel sets in every session's
 *   environment, such as `TOOL_DEFERRAL_OFF`'s). Contract validation already refuses it; this is
 *   defence in depth, since `stripCredentialEnv` has emptied `env` of every
 *   credential name and a presence check alone would let the switch add one back;
 * - a name the auth provider itself put in `env` (D32: a contract may never
 *   overwrite an auth variable). An inherited one was dropped before `buildEnv`.
 *
 * Exported for its unit test only; the public `sessions/index.ts` does not re-export it.
 */
export function hostSwitchCollision(env: ChildEnv, hostSwitch: LoomwrightHostSwitch): { readonly name: string; readonly why: string } | undefined {
  for (const name of hostSwitchNames(hostSwitch)) {
    const problem = hostSwitchNameProblem(name);
    if (problem !== undefined) return { name, why: `${problem}, which a contract may never set` };
    if (Object.prototype.hasOwnProperty.call(env, name)) return { name, why: "which the auth provider sets in the session's environment" };
  }
  return undefined;
}

function hostSwitchCollisionError(installPath: string, collision: { readonly name: string; readonly why: string }): LoomwrightSessionError {
  return new LoomwrightSessionError(
    "loomwright_contract",
    "contract_invalid",
    installPath,
    `Loomwright at ${installPath}: capabilities.json host_switch names ${collision.name}, ${collision.why}`,
  );
}

/** The launch env: the auth-built env plus the contract's host switch on, with its state dir. */
function withHostSwitch(env: ChildEnv, hostSwitch: LoomwrightHostSwitch, stateDir: string): ChildEnv {
  return { ...env, [hostSwitch.env]: "1", [hostSwitch.state_dir_env]: stateDir };
}

/**
 * The env with Loomwright's PR claim holder (28g): `holder` set, or, with none, the
 * name dropped, so a holder inherited from the daemon's environment never reaches a
 * session the kernel gave none. Spread after the auth and GitHub env, so neither wins.
 */
function withClaimHolder(env: ChildEnv, holder: string | undefined, owners?: string): ChildEnv {
  // 28l: the claim scope likewise: the kernel's own value or none, never an inherited one.
  const { [CLAIM_HOLDER_ENV]: _inherited, [CLAIM_OWNERS_ENV]: _inheritedOwners, ...rest } = env;
  return { ...rest, ...(holder === undefined ? {} : { [CLAIM_HOLDER_ENV]: holder }), ...(owners === undefined ? {} : { [CLAIM_OWNERS_ENV]: owners }) };
}

/** A start's or resume's `claimHolder`: absent, or one Loomwright accepts (`invalid_params` otherwise). */
function checkClaimHolder(value: unknown): string | undefined {
  if (value === undefined) return undefined;
  if (!isClaimHolder(value)) throw new SessionError("invalid_params", "claimHolder must start with loomwright@ and match Loomwright's holder rule");
  return value;
}

/**
 * A start's or resume's `claimOwners` (28l): absent, or, on a run session (one with a `claimHolder`), `studio.claim-off`
 * or one GitHub login (the run's repo owner, `claimOwnersFor`); anything else is `invalid_params`.
 */
function checkClaimOwners(value: unknown, holder: string | undefined): string | undefined {
  if (value === undefined) return undefined;
  if (!isClaimOwnersValue(value)) throw new SessionError("invalid_params", "claimOwners must be studio.claim-off, one GitHub login, or absent");
  if (holder === undefined) throw new SessionError("invalid_params", "claimOwners is only for a run session, which has a claimHolder");
  return value;
}

/**
 * D94: whether `result` answers the prompt the kernel sent with `promptUuid`. A result that names the user messages it
 * answers (`user_message_uuid`, `user_message_uuids`) answers the prompt only when it names `promptUuid`. One that names
 * none answers it unless it is a success that ran no turn (`num_turns: 0`): the result a resume streams for its delivery
 * of an earlier session's unfinished background task, before the prompt's turn starts (probe p20, live session 605).
 * An error result naming none still counts, so a resume whose conversation is gone (p17) or fails stays a failure.
 */
export function answersPrompt(result: SDKResultMessage, promptUuid: string): boolean {
  const r = result as { user_message_uuid?: unknown; user_message_uuids?: unknown; num_turns?: unknown };
  const named = [
    ...(typeof r.user_message_uuid === "string" ? [r.user_message_uuid] : []),
    ...(Array.isArray(r.user_message_uuids) ? r.user_message_uuids.filter((u): u is string => typeof u === "string") : []),
  ];
  if (named.length > 0) return named.includes(promptUuid);
  return !(result.subtype === "success" && r.num_turns === 0);
}

/**
 * The attempt spawned a group and no kill has settled all of the session's
 * groups: the CLI's own group was not seen gone, or a recorded tool group
 * (H08) was neither confirmed gone nor proven not the session's (its kill gave
 * up or errored, or `ps` failed: flagged in `session_groups`). Either may
 * still be alive, so the session never reads as cleanly ended or stopped.
 */
function groupMayBeAlive(attempt: Attempt | undefined): attempt is Attempt {
  return attempt !== undefined && attempt.pgid !== undefined && (!attempt.groupGone || !attempt.toolGroupsDone);
}

function isSuccessResult(result: SDKResultMessage): boolean {
  return result.subtype === "success" && result.is_error !== true;
}

function resultErrorText(result: SDKResultMessage): string {
  const errors = "errors" in result ? result.errors.join("; ") : "";
  return `result ${result.subtype}${result.is_error ? " (is_error)" : ""}${errors === "" ? "" : `: ${errors}`}`;
}


/** The CLI's error when a resume names an SDK conversation it has no transcript for (docs/evidence/p17-resume-completed-session.md, case d). */
const CONVERSATION_GONE_PREFIX = "No conversation found with session ID:";

/**
 * The result text when a continuation's SDK conversation is gone: the
 * attempt is a continuation (`StartSessionParams.continueFrom`), it never saw
 * `system/init`, and its first `result` is `error_during_execution` with
 * `is_error` and an `errors[0]` beginning `CONVERSATION_GONE_PREFIX`: the
 * shape probe p17 recorded, which comes before any model turn and costs no
 * tokens. Anything else is `undefined` (an ordinary ending).
 */
function conversationGoneError(attempt: Attempt): string | undefined {
  const first = attempt.firstResult;
  if (!attempt.continuation || attempt.sawInit || first === undefined) return undefined;
  if (first.subtype !== "error_during_execution" || first.is_error !== true) return undefined;
  const errors: unknown = (first as { errors?: unknown }).errors;
  if (!Array.isArray(errors) || typeof errors[0] !== "string" || !errors[0].startsWith(CONVERSATION_GONE_PREFIX)) return undefined;
  return resultErrorText(first);
}

/**
 * Bug 7: how long the kernel holds a session's input open past a result for its CLI's background work. Live: a wave-build
 * ran 2761 s (its local CI); two hours covers that with room, and a stop, kill, budget or the kill switch ends it sooner.
 */
export const BACKGROUND_WAIT_CEILING_MS = 2 * 60 * 60_000;

/**
 * Bug 7: after a held session's background work ends, how long the kernel waits for the CLI to start the work's
 * notification turn before it closes the input anyway. The probe's turn started at once (its result 3.5 s later).
 */
export const NOTIFICATION_TURN_GRACE_MS = 60_000;

/** D95: the held-input ceiling counts awake time in steps of this length (`#scheduleAwake`). */
export const AWAKE_CHECK_MS = 30_000;
/** D95: a step whose wall time overran its length by more than this spanned a sleep. */
export const AWAKE_SLACK_MS = 30_000;

const defaultSleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** 28o: how often a waiting owner question reads its approval: a one-row read, so once a second costs nothing. */
const QUESTION_POLL_MS = 1_000;
/** D327: how long the CLI waits for the gate, 14 days: longer than it ever holds a call (`HOLD_MAX_MS`, `../budget/token-limits.ts`). */
const GATE_TIMEOUT_S = 14 * 24 * 60 * 60;

/**
 * D95: whether a call is a run session's background command, which the kernel runs as a detached step
 * (`./run-steps.ts`): `Bash` with `run_in_background: true`, in a session whose policy runs Loomwright
 * scripts, other than the lane sampler (tied to its coordinator's pid on purpose: it must end with it). Pure.
 */
export function isBackgroundRunCommand(policy: ToolPolicy, tool: string | null, command: string | undefined, input: unknown): boolean {
  if (tool !== "Bash" || command === undefined || (policy.loomwrightScripts ?? []).length === 0) return false;
  const ti = (input as { tool_input?: unknown }).tool_input;
  if (typeof ti !== "object" || ti === null || (ti as { run_in_background?: unknown }).run_in_background !== true) return false;
  return !new RegExp(`(^|[\\s/])${LANE_SAMPLER.replace(".", "\\.")}(\\s|$)`).test(command);
}

const defaultSchedule = (fn: () => void, ms: number): CancelTimer => {
  const timer = setTimeout(fn, ms);
  return () => clearTimeout(timer);
};

/**
 * Owns every Claude session's lifecycle (invariant 2): start, gate, stop,
 * reap, resume. Each session is an SDK `query()` whose CLI the kernel spawns
 * itself in a new process group, with:
 *
 * - isolation: `settingSources: []`, `strictMcpConfig: true` (no MCP server but
 *   the kernel's own, D189), one local Loomwright plugin, the auth
 *   provider's env with the SDK's tool deferral off (`TOOL_DEFERRAL_OFF`; on, for many connection tools, D248),
 *   explicit `model` and `permissionMode` (never
 *   `bypassPermissions`), streaming input, `includeHookEvents: true`;
 * - a kernel `PreToolUse` hook that decides every tool call from the
 *   session's frozen policy and records each decision (invariant 3);
 * - the group id written to `sessions.pgid` before the first message is
 *   awaited, and the SDK session id pre-assigned, so a kernel killed at any
 *   point leaves a reapable group and a resumable id.
 *
 * Every status change is written to the row and appended to `events`
 * (`session_status`) in one transaction.
 */
export class SessionManager {
  readonly #store: Store;
  readonly #auth: AuthProvider;
  /** lq8 (D60): the run provider for Loomwright's work, when configured and distinct from `#auth`. */
  readonly #runAuth: AuthProvider | undefined;
  readonly #configuredLoomwrightPath: string | undefined;
  readonly #installedPluginsPath: string | undefined;
  readonly #baseEnv: BaseEnv;
  readonly #stopGraceMs: number;
  readonly #authTimeoutMs: number;
  readonly #backgroundWaitCeilingMs: number;
  readonly #resumeBackoffMs: readonly number[];
  readonly #onMessage: ((sessionId: number, message: SDKMessage) => void) | undefined;
  readonly #onOutput: ((sessionId: number, message: SDKMessage) => void) | undefined;
  readonly #admission: ((request: AdmissionRequest) => AdmissionDecision) | undefined;
  readonly #mcpServers: SessionManagerOptions["mcpServers"];
  readonly #effortLevelsOf: SessionManagerOptions["effortLevelsOf"];
  readonly #heldToolCheck: HeldToolCheck | undefined;
  readonly #runSteps: SessionManagerOptions["runSteps"];
  readonly #questionAnswered: SessionManagerOptions["questionAnswered"];
  readonly #relayCardAnswer: SessionManagerOptions["relayCardAnswer"];
  readonly #heldScopesOf: SessionManagerOptions["heldScopesOf"];
  readonly #connectorsFor: SessionManagerOptions["connectorsFor"];
  readonly #mcpProxyToolsFor: SessionManagerOptions["mcpProxyToolsFor"];
  readonly #githubWriteFor: SessionManagerOptions["githubWriteFor"];
  /** The GitHub token of each live, write-granted session (`github-session-auth.ts`). */
  readonly #github: GithubSessionAuth;

  readonly #query: QueryFn;
  readonly #spawn: SpawnFn;
  readonly #killGroup: (pgid: number, signal: NodeJS.Signals) => boolean;
  readonly #isGroupAlive: (pgid: number) => boolean;
  readonly #readLeader: (pgid: number) => GroupLeader;
  readonly #readLeaderAsync: (pgid: number) => Promise<GroupLeader>;
  /** D123: a group leader's parent pid (`readParentPid`), or nothing when only a fake leader probe is injected. */
  readonly #readParentPid: ((pid: number) => number | undefined) | undefined;
  readonly #isProcessAlive: (pid: number) => boolean;
  readonly #sleep: (ms: number) => Promise<void>;
  /** 28o: how often a waiting owner question reads its approval (`#canUseTool`). */
  readonly #questionPollMs: number;
  readonly #beforeTool: SessionManagerOptions["beforeTool"];
  readonly #schedule: (fn: () => void, ms: number) => CancelTimer;
  readonly #now: () => Date;
  readonly #randomUUID: () => string;
  readonly #homeDir: string;
  /** `undefined`: no tool-group poll and no reaper walk (a test fake without a snapshot). */
  readonly #snapshot: (() => Promise<ProcessTable>) | undefined;

  readonly #live = new Map<number, LiveSession>();
  /** Incremented by every `stopAll`; a start or resume that awaited its token mint compares it to refuse after a stop. */
  #stopEpoch = 0;
  /** The pending tool-group poll tick, if any. */
  #pollTimer: CancelTimer | undefined;
  /** The `ps -A` snapshot walk in flight (never more than one). Never rejects. */
  #pollInFlight: Promise<void> | undefined;
  #reaping: Promise<ReapResult[]> | undefined;
  /** The orphan row `#reapAll` is examining or killing right now (reaps are sequential), for `abandonSession`. */
  #reapingRow: number | undefined;

  /** D235: the key fence, or none when a test injects its own `spawn` (nothing real starts then). */
  readonly #fence: Fence | undefined;
  readonly #runningPrograms: () => readonly RunningFor[];
  readonly #apiPort: (() => number | undefined) | undefined;
  readonly #runNotes: SessionManagerOptions["runNotes"];
  readonly #projectBox: SessionManagerOptions["projectBox"];

  constructor(options: SessionManagerOptions, deps: SessionManagerDeps = {}) {
    this.#fence = deps.fence ?? (deps.spawn === undefined ? platformFence() : undefined);
    this.#runningPrograms = deps.runningPrograms ?? (() => runningPrograms(this.#store.dataDir));
    this.#apiPort = options.apiPort;
    this.#runNotes = options.runNotes;
    this.#projectBox = options.projectBox;
    this.#store = options.store;
    this.#auth = options.authProvider;
    // lq8 (D60): a run provider with the session provider's own id is the session provider (no second provider).
    this.#runAuth = options.runAuthProvider !== undefined && options.runAuthProvider.id !== options.authProvider.id ? options.runAuthProvider : undefined;
    this.#configuredLoomwrightPath = options.loomwrightPath;
    this.#installedPluginsPath = options.installedPluginsPath;
    // D156: Loomwright's test-integrity guard opt-out never reaches a session or a lane command from the kernel's own
    // environment; only the owner's one-shot guard-off relaunch sets it, in that one child's env (`lane-guard-off.ts`).
    this.#baseEnv = withoutGateOptout(options.baseEnv ?? process.env);
    this.#stopGraceMs = options.stopGraceMs ?? DEFAULT_STOP_GRACE_MS;
    this.#authTimeoutMs = options.authTimeoutMs ?? 30_000;
    this.#backgroundWaitCeilingMs = options.backgroundWaitCeilingMs ?? BACKGROUND_WAIT_CEILING_MS;
    this.#resumeBackoffMs = options.resumeBackoffMs ?? [1_000, 2_000, 4_000];
    this.#onMessage = options.onMessage;
    this.#onOutput = options.onOutput;
    this.#admission = options.admission;
    this.#mcpServers = options.mcpServers;
    this.#effortLevelsOf = options.effortLevelsOf;
    this.#heldToolCheck = options.heldToolCheck;
    this.#runSteps = options.runSteps;
    this.#questionAnswered = options.questionAnswered;
    this.#relayCardAnswer = options.relayCardAnswer;
    this.#heldScopesOf = options.heldScopesOf;
    this.#connectorsFor = options.connectorsFor;
    this.#mcpProxyToolsFor = options.mcpProxyToolsFor;

    this.#query = deps.query ?? sdkQuery;
    this.#spawn = deps.spawn ?? spawnInNewProcessGroup;
    this.#killGroup = deps.killGroup ?? killProcessGroup;
    this.#isGroupAlive = deps.isGroupAlive ?? isProcessGroupAlive;
    this.#readLeader = deps.readGroupLeader ?? readGroupLeader;
    const injectedLeader = deps.readGroupLeader;
    // D123: like the snapshot, a test that injects only the sync probe never reads a real parent pid.
    this.#readParentPid = deps.readParentPid ?? (injectedLeader === undefined ? readParentPid : undefined);
    this.#isProcessAlive = deps.isProcessAlive ?? isProcessAlive;
    // A test that injects only the sync probe never reaches the real `ps`.
    this.#readLeaderAsync =
      deps.readGroupLeaderAsync ?? (injectedLeader === undefined ? readGroupLeaderAsync : async (pgid) => injectedLeader(pgid));
    // Like the async leader probe: a test that injects only the sync probe never reaches the real `ps`.
    this.#snapshot = deps.snapshotProcesses ?? (injectedLeader === undefined ? snapshotProcessTable : undefined);
    this.#sleep = deps.sleep ?? defaultSleep;
    this.#questionPollMs = deps.questionPollMs ?? QUESTION_POLL_MS;
    this.#beforeTool = options.beforeTool;
    this.#schedule = deps.schedule ?? defaultSchedule;
    this.#now = deps.now ?? (() => new Date());
    this.#randomUUID = deps.randomUUID ?? nodeRandomUUID;
    this.#homeDir = deps.homeDir ?? workHome();
    this.#githubWriteFor = options.githubWriteFor;
    // D88: like the other probes, a test that injects only the sync leader probe never reaches the real `ps`.
    const holders = deps.githubTokenHolders ?? (injectedLeader === undefined ? (ghDir: string) => pidsHoldingEnv("GH_CONFIG_DIR", ghDir) : undefined);
    this.#github = new GithubSessionAuth({
      dataDir: this.#store.dataDir,
      mint: options.sessionTokenMint,
      now: this.#now,
      schedule: this.#schedule,
      ...(holders === undefined ? {} : { holders }),
      ...(this.#snapshot === undefined ? {} : { snapshot: this.#snapshot }),
      // D88: the persisted switch, so a session that ends during or after a stop-all keeps nothing.
      killSwitchEngaged: () => isKillSwitchEngaged(this.#store),
      // D88: a retired directory is kept only while its session would still be given a token (a live session that had
      // one was not a dry run).
      stillGranted: (id) => {
        const row = this.getSession(id);
        return row !== undefined && this.#githubWriteQualifies(row.agent, row.playbook, false);
      },
    });
  }

  /** The stored row, or `undefined`. */
  getSession(id: number): SessionRow | undefined {
    return this.#store
      .prepare<[number], SessionRow>(
        `SELECT id, agent, task_id, sdk_session_id, status, model, pgid, auth_account, auth_provider, loomwright_path,
                leader_started_at, owner_pid, kill_incomplete_at, playbook, playbook_version, cwd, started_at, ended_at, updated_at
           FROM sessions WHERE id = ?`,
      )
      .get(id);
  }

  /** The auth provider every session runs on (`api-key`, `subscription`, ...): D60 offers `--parallel` only on `api-key`. */
  get authProviderId(): string {
    return this.#auth.id;
  }

  /** lq8 (D60): the provider a kernel run launch (`authUse: "run"`) runs on: the run provider when configured, else the session provider. */
  get runAuthProviderId(): string {
    return (this.#runAuth ?? this.#auth).id;
  }

  /** The provider a start with `use` runs on. */
  #providerFor(use: StartSessionParams["authUse"]): AuthProvider {
    if (use !== undefined && use !== "run") throw new SessionError("invalid_params", 'authUse must be "run" or absent');
    return use === "run" && this.#runAuth !== undefined ? this.#runAuth : this.#auth;
  }

  /**
   * The provider row `row` ran on (`sessions.auth_provider`; a row from before migration 33 has none and ran on the
   * session provider). A provider that is neither of this kernel's (the owner changed the choice since) refuses the
   * resume: a session never silently moves to another account.
   */
  #providerOfRow(row: { readonly id: number; readonly auth_provider?: string | null }): AuthProvider {
    const recorded = row.auth_provider ?? null;
    if (recorded === null || recorded === this.#auth.id) return this.#auth;
    if (this.#runAuth !== undefined && recorded === this.#runAuth.id) return this.#runAuth;
    throw new SessionError("not_resumable", `session ${row.id} ran on the ${recorded} provider, which this kernel no longer runs sessions on`);
  }

  /**
   * D259: why Loomwright's work can't start in `cwd` now, for the owner, or `undefined` when nothing with a box is there.
   * `look` also asks Linux for boxes that a session left.
   */
  runWaits(cwd: string, look = false): string | undefined {
    if (this.#fence?.alone !== true) return undefined;
    const mine = { kind: "open" as const, folders: projectFolders(cwd) };
    const other = inTheWay(mine, this.#liveWork()) ?? (look ? inTheWay(mine, this.#leftWork(undefined) ?? [{ kind: "box", folders: mine.folders, who: UNSEEN }]) : undefined);
    return other && notNow(other);
  }

  /**
   * lq8 (D60): the environment for a Loomwright lane command the kernel runs on behalf of kernel run session `id`
   * (`lane-answer`, which resumes a lane's `claude -p`): the env of the provider that session ran on (`#providerOfRow`;
   * for a run on `cli-login`, no credential at all, so the resumed lane uses the CLI's own login, never Studio's key),
   * plus that session's Loomwright host switch and state dir (the coordinator's own, which its lanes inherit), and no claim holder (Loomwright
   * resolves each lane's own). 28l: `LOOMWRIGHT_CLAIM_OWNERS` from the session's playbook's PR claim (read now,
   * `claimOwnersFor`): `studio.claim-off` when off; when on, the owner of the repo the session's own launch named
   * (`runLaunchOf`), as its coordinator runs; none for a page run's session (no playbook) or an on with no launch
   * record. Throws `SessionError` `not_found` for an unknown session, a Loomwright error for an install
   * that no longer reads, and the provider's error when it cannot build the env.
   */
  laneCommandEnv(id: number): ChildEnv {
    const row = this.getSession(id);
    if (row === undefined) throw new SessionError("not_found", `no session ${id}`);
    if (row.loomwright_path === null) throw new SessionError("not_found", `session ${id} ran with no Loomwright`);
    // D259: every command that starts a lane again asks here first.
    const busy = row.cwd == null ? undefined : this.runWaits(row.cwd);
    if (busy !== undefined) throw new SessionError("project_busy", busy);
    const loomwright = readSessionLoomwright(row.loomwright_path);
    // The provider that session ran on (D60: a run on the CLI login gives its lanes no key either).
    const env = this.#providerOfRow(row).buildEnv(withoutHostSwitch(this.#baseEnv, loomwright.hostSwitch));
    // 28l: a lane resumes in the claim scope its coordinator runs in: off out of it, on in its run's repo owner's.
    // The launch lookup runs only for on: the lane watch builds this env on every pass.
    const claim = row.playbook === null ? undefined : this.#storedPrClaim(row.playbook);
    const owners = claim === undefined ? undefined : claimOwnersFor(claim, claim === "on" ? this.#launchedRepoOf(id) : undefined);
    return runsOwn(withQuiet(withHostSwitch(withClaimHolder(env, undefined, owners), loomwright.hostSwitch, this.#makeLoomwrightStateDir(id)), this.#store.dataDir));
  }

  /**
   * The Loomwright adapter's state for `GET /status`: the configured path, else
   * the active install from `installed_plugins.json` (the user-scope view),
   * read fresh on every call. Never throws.
   */
  loomwrightStatus(): LoomwrightAdapterStatus {
    return loomwrightAdapterStatus({ configured: this.#configuredLoomwrightPath, installedPluginsPath: this.#installedPluginsPath });
  }

  /**
   * Start a session (AC1, AC2, AC8). Throws `SessionError` before any row or
   * spawn for invalid params, `bypassPermissions`, a `cwd` in a protected
   * folder (`protected_cwd`, D31: one `session_refused` event, no row) or a
   * Loomwright the session cannot run with (D32, each with one
   * `session_refused` event `{reason: <code>, detail: <adapter reason>, path}`
   * and no row: no install found, or, for a policy that names
   * `loomwrightScripts`, an install whose `scripts/` directory cannot be read
   * (detail `install_path_invalid`), `loomwright_not_found`; a missing or bad
   * `capabilities.json`, or a host switch naming a credential or
   * process-control variable or one the auth provider sets,
   * `loomwright_contract`; a contract without a host switch,
   * `loomwright_no_host_switch`), and `AdmissionRefusedError` when the `admission` check refuses
   * (budget or cap, item 06; a playbook's session's request names its
   * playbook, so the kernel's check can refuse `playbook_daily_limit`). An
   * auth failure while building the env spawns nothing: the row is inserted as `failed:auth` with one `notify` event, and
   * the error is rethrown. The session runs in Loomwright's host mode: its env
   * gets the contract's `host_switch.env=1` and `host_switch.state_dir_env` set
   * to `<dataDir>/loomwright-state/session-<root>` (the first session on its SDK conversation, 28i: a continuation shares it), created (mode 0700) before
   * the spawn. A `dryRun: true` start writes one `session_dry_run` event with
   * its row and runs as a dry run (`#gate`, `SessionHandle.dryRun`). The row
   * (the `failed:auth` one too) records the cwd's realpath (`resolvedPath`) in
   * `sessions.cwd`, in the insert that creates it; the SDK gets `cwd` as given.
   *
   * A live playbook's real session whose agent holds `github: write` gets a
   * down-scoped GitHub token (phase 8 item 04, `github-session-auth.ts`),
   * minted after admission and before the row insert; its files and env
   * (`GH_CONFIG_DIR`, git's credential helper) are written after the insert and
   * before the spawn. When no token can be had (no minter wired, no repos, a
   * failed mint) the start is refused `github_token_unavailable`: one
   * `session_refused` event `{reason, detail}`, no row, no spawn. A resume
   * mints again on the same terms, and its refusal leaves the row unchanged.
   *
   * A continuation (`params.continueFrom`, thread continuity) is this same
   * start, admitted as a `start`: a NEW row whose SDK options carry
   * `resume: <the earlier row's sdk_session_id>` instead of a fresh
   * `sessionId`, and which records that id. The earlier row must qualify
   * (`#continuableRow`, before Loomwright, admission or any row, the
   * recorded-cwd check included; when a GitHub token was awaited, asked again
   * after the mint, `#recheckContinuable`, synchronously with the insert: one
   * CLI per conversation holds across the await), and is never changed. It is one attempt,
   * never retried. A continuation whose SDK conversation is gone (its first
   * message an error result `No conversation found with session ID: …`,
   * before `system/init`: probe p17) ends `failed` with reason
   * `conversation_gone`; what to do then is the caller's (the brain replays
   * the thread once).
   */
  async startSession(params: StartSessionParams): Promise<SessionHandle> {
    const permissionMode = checkPermissionMode(params.permissionMode);
    if (!isNonEmptyString(params.model)) throw new SessionError("invalid_params", "model is required (no default: the CLI default is Opus, Q1)");
    if (!isNonEmptyString(params.agent)) throw new SessionError("invalid_params", "agent is required");
    if (!isNonEmptyString(params.cwd)) throw new SessionError("invalid_params", "cwd is required");
    const claimHolder = checkClaimHolder(params.claimHolder);
    const claimOwners = checkClaimOwners(params.claimOwners, claimHolder);
    this.#refuseUnreadableFolders(params.cwd, null);
    this.#refuseProtectedCwd(params.cwd, null);
    if (!isNonEmptyString(params.prompt)) throw new SessionError("invalid_params", "prompt is required");
    if (params.task !== undefined && !Number.isInteger(params.task)) throw new SessionError("invalid_params", "task must be an integer id");
    this.#checkPlaybookParams(params);
    // D160: a malformed start reason is refused here, before admission or any row.
    storedStartReason(params.startReason);
    const policy = checkPolicy(params.policy);
    // Only where the program writes no session file: that would keep them.
    if (params.pictures !== undefined && (policy.looking !== true || params.prompt.startsWith("/"))) throw new SessionError("invalid_params", "pictures go only to a session that looks, beside words");
    // A continuation (`continueFrom`): the earlier session's checks, before Loomwright, admission or any row.
    const from = params.continueFrom === undefined ? undefined : this.#continuableRow(params);

    const loomwright = this.#refusingLoomwright(null, () =>
      resolveSessionLoomwright({
        configured: this.#configuredLoomwrightPath,
        installedPluginsPath: this.#installedPluginsPath,
        projectPath: params.cwd,
      }),
    );
    const loomwrightPath = loomwright.installPath;
    // AC15/AC16: the policy's driver scripts by exact path under the install this session loads, before admission and
    // any row; a `scripts/` directory that cannot be read is refused like any other Loomwright it cannot run with.
    const scriptPaths = this.#refusingLoomwright(null, () => sessionScriptPaths(loomwrightPath, policy));

    // lq8 (D60): a kernel run launch runs on the run provider; every other session on the session provider.
    const auth = this.#providerFor(params.authUse);
    const startRequest: AdmissionRequest = { kind: "start", agent: params.agent, account: auth.account, provider: auth.id, task: params.task ?? null, ...playbookOf(params.playbook), ...besideRunsOf(params.besideRuns), cwd: params.cwd };
    this.#admit(startRequest);

    let env: ChildEnv;
    try {
      env = auth.buildEnv(withoutHostSwitch(this.#baseEnv, loomwright.hostSwitch));
    } catch (err) {
      const at = this.#nowIso();
      this.#store.transaction(() => {
        const id = this.#insertRow(params, loomwrightPath, null, "failed:auth", at, auth);
        this.#appendStatusEvent(id, null, "failed:auth", { reason: "auth_failed", code: authErrorCode(err) }, at);
        this.#appendNotify(id, { reason: "auth_failed", code: authErrorCode(err) }, at, auth);
      });
      throw err;
    }
    // A credential / process-control / kernel-set name, or one the auth provider sets: refused like any other bad contract, no row.
    const collision = hostSwitchCollision(env, loomwright.hostSwitch);
    if (collision !== undefined) this.#refuseLoomwright(hostSwitchCollisionError(loomwrightPath, collision), null);

    // A dry run only narrows: a continuation of a session that started as one runs as one (forced-draft too), as a resume does.
    const dryRun = params.dryRun === true || (from !== undefined && this.#startedAsDryRun(from.id));
    // `#checkPlaybookParams` refused a `forceDraft` without `dryRun: true`.
    const forceDraft = dryRun && (params.forceDraft === true || (from !== undefined && this.#startedAsForcedDraft(from.id)));
    // A live, write-granted session needs its down-scoped token: minted after admission, before any row exists (a refusal leaves none).
    let githubToken: MintedGithubToken | undefined;
    if (this.#githubWriteQualifies(params.agent, params.playbook ?? null, dryRun)) {
      const epoch = this.#stopEpoch;
      this.#holdProject(policy, auth, params.cwd, params.agent, from?.id); // Asked again below; a start that waits makes no token.
      githubToken = await this.#mintGithubToken(params.playbook as number, null);
      this.#refuseIfStoppedSince(epoch, null);
      // The mint was awaited: the continued row (another continuation may have claimed its conversation meanwhile), then admission (cap, budget, pause) and the grant are asked again, synchronously with the insert below. A refusal drops the in-memory token; nothing was written.
      if (from !== undefined) this.#recheckContinuable(from);
      this.#admit(startRequest);
      if (!this.#githubWriteQualifies(params.agent, params.playbook ?? null, dryRun)) githubToken = undefined;
    }
    const sessionPolicy = this.#sessionPolicy(policy, params.agent, params.playbook ?? null, forceDraft, githubToken !== undefined, scriptPaths);
    // Synchronous from here to the row and `#live`: no other start comes in between.
    const work = this.#holdProject(sessionPolicy, auth, params.cwd, params.agent, from?.id);
    // A continuation keeps the SDK conversation's id: the CLI resumes it under the same id (docs/evidence/p17-resume-completed-session.md).
    const sdkSessionId = from === undefined ? this.#randomUUID() : (from.sdk_session_id as string);
    const at = this.#nowIso();
    const id = this.#store.transaction(() => {
      const rowId = this.#insertRow(params, loomwrightPath, sdkSessionId, "starting", at, auth);
      this.#appendStatusEvent(rowId, null, "starting", {}, at);
      // With the row: every later resume of this session reads it back and runs dry too (forced-draft too, from the payload).
      if (dryRun) this.#appendEvent(DRY_RUN_EVENT, rowId, forceDraft ? { forceDraft: true } : {}, at);
      return rowId;
    });

    const live = this.#newLive(id, sdkSessionId, sessionPolicy, "starting", dryRun, forceDraft, auth);
    live.work = work && { ...work, who: `${work.who} (session ${id})` };
    live.onText = params.onText;
    let attempt: Attempt;
    try {
      // Before the spawn; a failure here is a spawn failure.
      const stateDir = this.#makeLoomwrightStateDir(id);
      // The token's files and env, after the row exists and before the spawn. Spread over the auth env, so an inherited name cannot win.
      const githubEnv = githubToken === undefined ? {} : this.#github.install(id, githubToken);
      attempt = this.#launch(live, {
        number: 1,
        prompt: params.prompt,
        ...(params.pictures === undefined ? {} : { pictures: params.pictures }),
        model: params.model,
        effort: this.#effortOf(id, auth, params.model, params.effort),
        permissionMode,
        cwd: params.cwd,
        env: withQuiet(withHostSwitch(withClaimHolder({ ...env, ...githubEnv }, claimHolder, claimOwners), loomwright.hostSwitch, stateDir), this.#store.dataDir),
        loomwrightPath,
        closeInputOnResult: params.closeInputOnResult ?? true,
        sessionOptions: from === undefined ? { sessionId: sdkSessionId } : { resume: sdkSessionId },
        resumeMode: false,
        agent: params.agent,
        task: params.task ?? null,
      });
    } catch (err) {
      if (live.attempt !== undefined) await this.#killAttemptGroup(live, live.attempt);
      this.#finishAfterKill(live, live.attempt, "failed", { reason: "spawn_failed", error: errorMessage(err) });
      this.#settle(live);
      throw err;
    }

    void this.#runStart(live, attempt).catch((err: unknown) => this.#crash(live, err));
    return { id, sdkSessionId, pgid: attempt.pgid, done: live.done, result: live.result, dryRun: live.dryRunReport };
  }

  /**
   * Stop a session (AC4): close its input, wait up to `stopGraceMs` for the
   * CLI to exit, then SIGKILL its whole process group unconditionally (the
   * group can hold background shells that outlive the leader, Q5), wait for
   * the leader's `exit`, close the query, and mark it `stopped`. Idempotent:
   * a session already in a terminal status keeps it, and that status is
   * returned. A stop that arrives after the stream has ended (while its group
   * is being cleaned up) still kills the group, but the session ends with the
   * outcome its stream produced (`stop_requested_after_end: true` in the
   * event), never `stopped`: it was no longer running.
   *
   * With no `options.mode` (the kill switch, `kernel_request_stop`) a running
   * session ends `stopped` with reason `stop_requested`. The owner's modes
   * (phase 5 item 04, `StopSessionOptions`): `stop` is the same graceful stop
   * ending `owner_stop`; `kill` skips the grace (the input is still closed and
   * every other step runs: the last tool-group walk, the CLI's group and every
   * recorded tool group killed until gone after their ownership checks, the
   * wait for the leader's exit) and ends `owner_kill`. A group either cannot
   * confirm gone ends `failed` (`kill_incomplete`), as any kill does. A kill
   * that arrives while a stop in flight waits out its grace ends that wait at
   * once and joins that stop, which then ends `owner_kill` (a kernel
   * shutdown's keeps `kernel_shutdown`): still one stop and one terminal
   * status. Rejects `SessionError` `not_found` (no row), `not_live` (a row
   * this manager does not run that has not ended) and `invalid_params` (an
   * unknown mode).
   *
   * A `starting` session this manager runs is accepted like a running one
   * (its live entry exists from `startSession`'s insert on): it ends
   * `stopped` with the intent's reason and never moves to `running` (a late
   * `system/init` is ignored once `stopping` is set). A spawn that reports
   * after the stop was accepted is killed in `onSpawn` (`#killLateSpawn`),
   * and a stop that found no pgid waits for that kill only with a limit.
   *
   * The acceptance is synchronous: the entry guards, `onAccepted`, and the
   * start of the stop (its input closed and, for a graceful stop, its grace
   * wait armed so a later kill can cut it) or the join of the one in flight
   * all run before this call returns. A caller that saw `onAccepted` run knows
   * the stop is registered, so any later call joins it (the console's routes
   * accept on the API's POST queue and await the end off it).
   */
  stopSession(id: number, options: StopSessionOptions = {}): Promise<SessionStatus> {
    const mode = options.mode;
    if (mode !== undefined && mode !== "stop" && mode !== "kill") {
      return Promise.reject(new SessionError("invalid_params", "mode must be stop or kill"));
    }
    if (options.reason !== undefined && (options.reason !== "update_hold" || mode !== "stop")) {
      return Promise.reject(new SessionError("invalid_params", "reason update_hold goes with mode stop only"));
    }
    const intent: StopIntent = mode === undefined ? "stop" : mode === "stop" ? (options.reason === "update_hold" ? "hold_stop" : "owner_stop") : "owner_kill";
    return this.#stopLive(id, intent, options.onAccepted);
  }

  /**
   * End session `id` because another one takes its place (D280), if it is still at work and has done nothing but look
   * (`turnActed`, the gate's own record). It ends `stopped` (`turn_replaced`), with no grace.
   *
   * Synchronous up to the start of the stop: no call can be decided between the check and `replaced`, and the gate refuses
   * every later one. So a call that was let through first is always seen here. `onAccepted` runs in between; if it throws,
   * nothing changes.
   */
  replaceSession(id: number, onAccepted: () => void): { readonly ok: true; readonly ended: Promise<SessionStatus> } | { readonly ok: false; readonly reason: "not_running" | "acted" } {
    const live = this.#live.get(id);
    if (live === undefined || live.stopping || live.verdict !== undefined || isTerminalStatus(live.status)) return { ok: false, reason: "not_running" };
    if (live.deciding > 0 || turnActed(this.#store, id)) return { ok: false, reason: "acted" };
    onAccepted();
    live.replaced = true;
    return { ok: true, ended: this.#stopLive(id, "replaced") };
  }

  /**
   * Stop every session this manager is running, concurrently, and report each
   * outcome; one stop that rejects never skips another (`stop_failed`).
   *
   * - `mode: "stop"` (default, the kill switch): `stopSession` for each, so a
   *   running session ends `stopped`.
   * - `mode: "shutdown"` (graceful kernel stop): the same kill sequence, but a
   *   session whose stream had not ended finishes `interrupted` with reason
   *   `kernel_shutdown`, resumable after the restart (its group is confirmed
   *   gone). Through the same entry guards as `stopSession`, so the session's
   *   own background path never overwrites it afterwards.
   *
   * In both modes a kill that cannot confirm the CLI's group gone, or that
   * leaves a recorded tool group unsettled (H08: flagged in `session_groups`,
   * listed under `/status`'s `kill_unconfirmed`), ends `failed`
   * (`kill_incomplete`), a stream that had already ended keeps its outcome, and
   * a stop already in flight is shared. A session that already ended
   * `failed:auth` but whose group is still waiting for its auth kill timer gets
   * that kill now and its pending auth timer is cancelled (the kernel keeps
   * running in kill-switch mode, so the timer would otherwise fire later),
   * then is settled as the timer would settle it. Its outcome is `failed:auth`
   * only once its groups are settled; otherwise it is `stop_failed`
   * (`kill_incomplete`): the row keeps `failed:auth` with `kill_incomplete_at`
   * set (or its tool group flagged), so every later `reapOrphans` retries the
   * kill.
   *
   * An outcome carries `ended_on_its_own: true` when the session had already
   * ended before the stop (its stream had ended, or it was already
   * `failed:auth`) and the stop settled its groups.
   */
  async stopAll(options: { readonly mode?: "stop" | "shutdown" } = {}): Promise<StopAllOutcome[]> {
    const mode = options.mode ?? "stop";
    // Synchronously, before any await: a start or resume suspended on its token mint sees it change and refuses.
    this.#stopEpoch++;
    // D88: the kill switch also takes the GitHub login from every process an ended session left running.
    if (mode === "stop") this.#github.releaseRetired();
    const ids = [...this.#live.keys()];
    const results = await Promise.allSettled(ids.map((id) => this.#stopForAll(id, mode)));
    // And again once they are stopped: one whose kill could not be confirmed ends `failed` and retires during the stop.
    if (mode === "stop") this.#github.releaseRetired();
    return results.map((result, i): StopAllOutcome => {
      const id = ids[i] as number;
      if (result.status === "rejected") return { id, status: "stop_failed", error: errorMessage(result.reason) };
      const { status, endedOnItsOwn } = result.value;
      return endedOnItsOwn ? { id, status, ended_on_its_own: true } : { id, status };
    });
  }

  async #stopForAll(id: number, mode: "stop" | "shutdown"): Promise<{ readonly status: SessionStatus; readonly endedOnItsOwn: boolean }> {
    const live = this.#live.get(id);
    if (live !== undefined && isTerminalStatus(live.status) && live.stopPromise === undefined) {
      // Ended (e.g. `failed:auth`) but not settled: its group may still be alive.
      const attempt = live.attempt;
      if (attempt !== undefined) {
        await this.#killAttemptGroup(live, attempt);
        this.#closeQuery(attempt);
        // The kernel keeps running after a kill switch: the timer's own kill is
        // no longer needed, and it must not run after this stop returned.
        attempt.authTimer?.();
        // As the auth kill timer does: settle after the kill whatever it found,
        // so this live entry no longer hides the flagged row from `reapOrphans`.
        this.#settle(live);
        // A kill that gave up (or errored) already flagged the row
        // (`kill_incomplete_at`) or the tool group (`session_groups`); never
        // report the session as ended.
        if (groupMayBeAlive(attempt)) throw new Error("kill_incomplete");
      }
      return { status: live.status, endedOnItsOwn: true };
    }
    const status = await (mode === "stop" ? this.stopSession(id) : this.#stopLive(id, "shutdown"));
    // A verdict is set only when the stream ended before any stop began
    // (`#conclude`); a group (the CLI's or a tool's) the stop could not settle never counts.
    const endedOnItsOwn = live !== undefined && live.verdict !== undefined && !groupMayBeAlive(live.attempt);
    return { status, endedOnItsOwn };
  }

  /**
   * `stopSession`'s entry guards, for every intent. `onAccepted` runs once
   * they accept, before anything else (a throw refuses: nothing changes). A
   * stop already in flight is joined, never doubled; an `owner_kill` joining
   * one that is waiting out its grace cuts that wait short. Never put an
   * `await` before `live.stopPromise` is set (nor in `#stop` before
   * `live.cutGrace` is set): `stopSession`'s acceptance is synchronous.
   */
  async #stopLive(id: number, intent: StopIntent, onAccepted?: () => void): Promise<SessionStatus> {
    const live = this.#live.get(id);
    if (live === undefined) {
      const row = this.getSession(id);
      if (row === undefined) throw new SessionError("not_found", `no session ${id}`);
      if (isTerminalStatus(row.status)) return row.status as SessionStatus;
      throw new SessionError("not_live", `session ${id} is ${row.status} and not running in this kernel`);
    }
    if (isTerminalStatus(live.status)) return live.status;
    onAccepted?.();
    if (live.stopPromise !== undefined) {
      if (intent === "owner_kill" && live.cutGrace !== undefined) {
        // Kill is immediate: the stop in flight kills now, and the kill is what ended the session.
        if (live.stopIntent !== "shutdown") live.stopIntent = "owner_kill";
        live.cutGrace();
      }
      return live.stopPromise;
    }
    live.stopping = true;
    live.stopIntent = intent;
    live.stopPromise = this.#stop(live, intent);
    return live.stopPromise;
  }

  /**
   * Resume an `interrupted` (or `orphaned`) session by its SDK session id
   * (AC6), with the same isolation options as a start: the env is rebuilt from
   * the auth provider, the row's `model` and `loomwright_path` are reused, and
   * the caller passes the policy, `permissionMode` and `cwd` again (the policy
   * is not persisted in phase 1).
   *
   * A session resumes only in the folder it started in: after the row checks
   * and before the Loomwright read, a `cwd` whose realpath (`resolvedPath`)
   * differs from the row's recorded `sessions.cwd` is refused `cwd_changed`
   * naming both paths (one `session_refused` event
   * `{reason: "cwd_changed", cwd, recorded_cwd}` with the session's id, the
   * row unchanged). A row with no recorded cwd (from before migration 15) is
   * not compared.
   *
   * A session keeps the Loomwright it started with: the contract at the row's
   * `loomwright_path` is read again (never re-resolved) after the row checks
   * and before admission. A missing or bad contract, or one without a host
   * switch, is refused like a start (`loomwright_contract` /
   * `loomwright_no_host_switch`, one `session_refused` event with the
   * session's id), and the row is left as it was. A policy's
   * `loomwrightScripts` are admitted by exact path under that recorded
   * install, never the active one now; its unreadable `scripts/` directory is
   * refused the same way (`loomwright_not_found`, detail
   * `install_path_invalid`). Every launch attempt
   * rebuilds the host-mode env from that contract and re-creates the same
   * state dir (`<dataDir>/loomwright-state/session-<root>`, the first session on its SDK conversation, 28i).
   *
   * The `admission` check (item 06) runs after the row checks and before the
   * group check: a refusal throws `AdmissionRefusedError` and leaves the row's
   * status and its events unchanged.
   *
   * Never while the session's previous group may still be alive: before
   * launching anything the recorded group is re-checked exactly as the reaper
   * checks it. Gone, never recorded, or proven foreign (`pgid_reused`) ⇒ the
   * resume goes ahead (an `orphaned` row first becomes `interrupted`). Alive
   * and not proven foreign, or a failed `ps` ⇒ `not_resumable`, and an
   * `interrupted` row becomes `orphaned` (with the reason in its event) so the
   * next `reapOrphans` re-examines it.
   *
   * Retryable: up to `MAX_RESUME_ATTEMPTS` attempts with `resumeBackoffMs`
   * between them. An attempt fails when its stream ends or rejects before it
   * produced assistant output or a successful result (this includes ending
   * before `system/init`, and a first result that is an error). Each failure
   * appends `session_resume_failed` with the full error message, the stack
   * and the stderr tail. All attempts failing ⇒ `failed` (`resume_failed`).
   * A failed attempt whose group cannot be confirmed gone ends the resume:
   * `failed` (`kill_incomplete`), no further attempt. An auth failure is
   * never retried (AC7).
   *
   * Every retry attempt asks `admission` again before it launches (item 06):
   * an earlier attempt may have hit the cap and parked the account. A refusal
   * (or a check that throws: fail closed) launches nothing and returns the
   * session to `interrupted` (`admission_refused` / `admission_error`, with
   * the refusal reason and `retry_at` in the status event), so it can be
   * resumed once the park ends; `done` then settles with `interrupted`.
   */
  async resumeSession(id: number, params: ResumeSessionParams): Promise<SessionHandle> {
    const permissionMode = checkPermissionMode(params.permissionMode);
    if (!isNonEmptyString(params.cwd)) throw new SessionError("invalid_params", "cwd is required");
    const claimHolder = checkClaimHolder(params.claimHolder);
    const claimOwners = checkClaimOwners(params.claimOwners, claimHolder);
    // Before admission and the group check: the row is not touched, only the refusal is logged.
    this.#refuseUnreadableFolders(params.cwd, this.getSession(id) === undefined ? null : id);
    this.#refuseProtectedCwd(params.cwd, this.getSession(id) === undefined ? null : id);
    if (params.prompt !== undefined && !isNonEmptyString(params.prompt)) throw new SessionError("invalid_params", "prompt must be non-empty");
    this.#checkPlaybookParams(params);
    const policy = checkPolicy(params.policy);

    if (this.#live.has(id)) throw new SessionError("not_resumable", `session ${id} is already running`);
    const row = this.getSession(id);
    if (row === undefined) throw new SessionError("not_found", `no session ${id}`);
    if ((row.status !== "interrupted" && row.status !== "orphaned") || !isNonEmptyString(row.sdk_session_id)) {
      throw new SessionError(
        "not_resumable",
        `session ${id} is ${row.status} and resumable only when interrupted or orphaned with an SDK session id`,
      );
    }
    if (!isNonEmptyString(row.model) || !isNonEmptyString(row.loomwright_path)) {
      throw new SessionError("not_resumable", `session ${id} has no recorded model or Loomwright path`);
    }
    // Before Loomwright, admission and the group check: the row is not touched, only the refusal is logged.
    this.#refuseChangedCwd(params.cwd, row);
    // A dry run only narrows: a session that started as one resumes as one, whatever `params.dryRun` says.
    const dryRun = params.dryRun === true || this.#startedAsDryRun(id);
    // Likewise a forced-draft dry run resumes forced-draft: the flag rides on the `session_dry_run` event's payload.
    const forceDraft = this.#startedAsForcedDraft(id);
    // The Loomwright the session started with, never re-resolved; before admission, the row untouched.
    const recordedPath = row.loomwright_path;
    const loomwright = this.#refusingLoomwright(id, () => readSessionLoomwright(recordedPath));
    // The driver scripts under that same recorded install (never the active one now), refused like a start; the row untouched.
    const scriptPaths = this.#refusingLoomwright(id, () => sessionScriptPaths(loomwright.installPath, policy));
    // Before the group check: a refused resume leaves the row and its events untouched.
    // The playbook it resumes for: the one this resume records (`#writePlaybook`), else the row's.
    const playbook = params.playbook ?? row.playbook;
    // lq8 (D60): a resume runs on the provider the session ran on (a session never moves to another account).
    const auth = this.#providerOfRow(row);
    const resumeRequest: AdmissionRequest = { kind: "resume", agent: row.agent, account: auth.account, provider: auth.id, task: row.task_id, ...playbookOf(playbook), session: id, ...besideRunsOf(params.besideRuns), cwd: params.cwd };
    this.#admit(resumeRequest);

    // A live, write-granted session needs its down-scoped token again: minted before the row is touched (a refusal leaves it as it was).
    let githubToken: MintedGithubToken | undefined;
    if (this.#githubWriteQualifies(row.agent, playbook, dryRun)) {
      const epoch = this.#stopEpoch;
      this.#holdProject(policy, auth, params.cwd, row.agent, id);
      githubToken = await this.#mintGithubToken(playbook as number, id);
      this.#refuseIfStoppedSince(epoch, id);
      // The mint was awaited: another resume or a reap may have taken the row meanwhile.
      this.#recheckResumable(id, row);
      // Admission and the grant are asked again now that the mint is done; a refusal leaves the row as it was.
      this.#admit(resumeRequest);
      if (!this.#githubWriteQualifies(row.agent, playbook, dryRun)) githubToken = undefined;
    }

    const sessionPolicy = this.#sessionPolicy(policy, row.agent, playbook, forceDraft, githubToken !== undefined, scriptPaths);
    // Synchronous from here to the launch: no reap or other resume interleaves.
    const work = this.#holdProject(sessionPolicy, auth, params.cwd, row.agent, id);
    let check: GroupCheck;
    let probeError: string | undefined;
    try {
      check = this.#checkGroup(row.pgid, row.leader_started_at, row.owner_pid);
    } catch (err) {
      check = "leader_unverified";
      probeError = errorMessage(err);
    }
    if (check === "ours" || check === "leader_unverified" || check === "owner_alive") {
      const reason = probeError !== undefined ? "reap_error" : check === "ours" ? "group_alive" : check;
      const details = { reason, pgid: row.pgid, ...(probeError === undefined ? {} : { error: probeError }) };
      if (row.status === "interrupted") this.#markRow(id, "interrupted", "orphaned", { ...details, by: "resume" });
      else this.#recordSafely("session_resume_refused", id, details);
      throw new SessionError("not_resumable", `session ${id}'s process group ${String(row.pgid)} may still be alive (${reason})`);
    }
    if (row.status === "orphaned" && !this.#markRow(id, "orphaned", "interrupted", { reason: check, pgid: row.pgid, by: "resume" })) {
      throw new SessionError("not_resumable", `session ${id} changed status while being resumed`);
    }
    // The resume goes ahead: record the playbook it runs for, when given (an absent one keeps the row's value).
    this.#writePlaybook(id, params);

    const live = this.#newLive(id, row.sdk_session_id, sessionPolicy, "interrupted", dryRun, forceDraft, auth);
    live.work = work && { ...work, who: `${work.who} (session ${id})` };
    live.onText = params.onText;
    let githubEnv: ChildEnv = {};
    try {
      if (githubToken !== undefined) githubEnv = this.#github.install(id, githubToken);
    } catch (err) {
      this.#settle(live);
      throw err;
    }
    const ctx: ResumeContext = {
      prompt: params.prompt ?? DEFAULT_RESUME_PROMPT,
      model: row.model,
      effort: this.#effortOf(id, auth, row.model, params.effort),
      permissionMode,
      cwd: params.cwd,
      loomwrightPath: row.loomwright_path,
      hostSwitch: loomwright.hostSwitch,
      closeInputOnResult: params.closeInputOnResult ?? true,
      sdkSessionId: row.sdk_session_id,
      agent: row.agent,
      taskId: row.task_id,
      playbook,
      githubEnv,
      claimHolder,
      claimOwners,
      besideRuns: params.besideRuns === true,
    };

    let first: Attempt;
    try {
      first = this.#launchResumeAttempt(live, ctx, 1);
    } catch (err) {
      if (!isTerminalStatus(live.status)) {
        // Not an auth failure: count it as the first failed attempt and retry,
        // unless its group may still be alive.
        if (live.attempt !== undefined) await this.#killAttemptGroup(live, live.attempt);
        this.#recordResumeFailure(live, 1, err, undefined);
        if (this.#endIfGroupMayBeAlive(live)) return { id, sdkSessionId: ctx.sdkSessionId, pgid: live.attempt?.pgid, done: live.done, result: live.result, dryRun: live.dryRunReport };
        void this.#resumeLoop(live, ctx, undefined).catch((e: unknown) => this.#crash(live, e));
        return { id, sdkSessionId: ctx.sdkSessionId, pgid: undefined, done: live.done, result: live.result, dryRun: live.dryRunReport };
      }
      this.#settle(live);
      throw err;
    }
    void this.#resumeLoop(live, ctx, first).catch((err: unknown) => this.#crash(live, err));
    return { id, sdkSessionId: ctx.sdkSessionId, pgid: first.pgid, done: live.done, result: live.result, dryRun: live.dryRunReport };
  }

  /**
   * The owner's explicit release of an `orphaned` row the kernel cannot
   * verify (AC4 of H04): its latest orphaning reason (the newest
   * `session_status` to `orphaned`, `session_reap_deferred` or
   * `session_resume_refused` event) is `leader_unverified`, so the reaper will
   * neither kill its group nor let it go. The row becomes `abandoned`
   * (terminal) with a `session_status` event recording `by: "owner"` and
   * `via`, and `kill_incomplete_at` cleared in the same transaction, so no
   * later reap or kill retry ever signals that group. The kernel never
   * signals or probes the group here: it may not be the session's.
   *
   * D128: an `interrupted` row (its group gone or proven foreign) is abandoned
   * too, the owner's Dismiss, with reason `dismissed_by_owner`: it stops
   * being resumable and leaves the Tasks board's Parked column. No group is
   * signalled or probed.
   *
   * Refuses with `SessionError`, writing nothing: `invalid_params` (a bad id
   * or `via`), `not_found`, and `not_abandonable` for a row this manager is
   * running, a row that is neither `interrupted` nor `orphaned`, or an `orphaned` row whose latest
   * orphaning reason is anything else (`reap_error`, `kill_incomplete`, ...),
   * and for a row a reap is examining at that moment (its kill may be in
   * flight and would keep signalling the group after the abandon): retry once
   * the reap is done.
   */
  abandonSession(id: number, options: { readonly via: AbandonVia }): "abandoned" {
    if (!Number.isSafeInteger(id) || id < 1) throw new SessionError("invalid_params", "id must be a positive integer");
    if (options.via !== "cli" && options.via !== "api") throw new SessionError("invalid_params", "via must be cli or api");
    if (this.#live.has(id)) throw new SessionError("not_abandonable", `session ${id} is running in this kernel`);
    if (this.#reapingRow === id) throw new SessionError("not_abandonable", `session ${id} is being reaped; retry once the reap is done`);
    const row = this.getSession(id);
    if (row === undefined) throw new SessionError("not_found", `no session ${id}`);
    if (row.status === "interrupted") {
      // D128: the owner's Dismiss of an interrupted session (the Tasks board's Parked card). Its group is gone or proven
      // foreign (the reaper's verdict), so nothing runs and nothing is signalled: it only stops being resumable.
      const dismissed = this.#markRow(id, "interrupted", "abandoned", { reason: DISMISSED_REASON, by: "owner", via: options.via });
      if (!dismissed) throw new SessionError("not_abandonable", `session ${id} changed status while being dismissed`);
      this.#github.releaseSession(id);
      return "abandoned";
    }
    if (row.status !== "orphaned") {
      throw new SessionError("not_abandonable", `session ${id} is ${row.status}; only an interrupted or orphaned row can be abandoned`);
    }
    const reason = latestOrphanReason(this.#store, id);
    if (reason !== "leader_unverified") {
      throw new SessionError(
        "not_abandonable",
        `session ${id} is orphaned for ${String(reason)}; only a leader_unverified row can be abandoned`,
      );
    }
    const moved = this.#markRow(id, "orphaned", "abandoned", {
      reason: "abandoned_by_owner",
      by: "owner",
      via: options.via,
      pgid: row.pgid,
      orphaned_reason: reason,
    });
    // A reap or resume moved it between the read and the write.
    if (!moved) throw new SessionError("not_abandonable", `session ${id} changed status while being abandoned`);
    // D88: an abandoned session keeps no GitHub login, even one a sweep adopted for a process it left running.
    this.#github.releaseSession(id);
    return "abandoned";
  }

  /**
   * Reap process groups left by a previous kernel (AC5). For every row in
   * `starting`/`running`/`orphaned` that this manager is not running:
   *
   * - no pgid ⇒ `interrupted` (`no_pgid`); group gone ⇒ `interrupted` (`group_gone`);
   * - group alive and its leader alive: the group is killed ONLY when the leader
   *   is provably the session's own CLI — basename `claude` AND the start time
   *   recorded with the pgid (`leader_started_at`) matches `ps`. A leader with
   *   another name or another start time means the pgid was reused (the owner's
   *   own interactive `claude` processes are `claude` group leaders too): NOT
   *   killed, `interrupted` (`pgid_reused`). No recorded start time ⇒ NOT
   *   killed, `orphaned` (`leader_unverified`);
   * - group alive and `ps` positively reports no such leader (a pid is never
   *   reused while its group exists, so the group is still the session's) ⇒
   *   killed;
   * - `ps` failed ⇒ NOT killed, `orphaned` (`reap_error`): a failed probe is
   *   never read as "the leader exited";
   * - a kill sends SIGKILL until the group is gone (`killGroupUntilGone`,
   *   where `EPERM` means "not gone yet"): `interrupted` (`group_killed`), or
   *   `orphaned` (`kill_incomplete`) plus a `session_kill_incomplete` event when
   *   it outlives the deadline; any other error ⇒ `orphaned` (`reap_error`).
   *
   * A row is `interrupted` (resumable) only when its group is gone or proven
   * foreign. `orphaned` means the group may still be the session's and alive:
   * it is never resumed while that holds, and every reap re-examines it (a
   * re-examination that changes nothing appends `session_reap_deferred`
   * instead of a second status event) until its group is gone or the owner
   * abandons it (`abandonSession`, `abandoned` is never re-examined). Each
   * row is re-read just before it is examined and skipped, unprobed and
   * unsignalled, when it no longer has the status and pgid the reap read
   * (an abandon or resume landed while an earlier row's kill was awaited).
   * The loop always continues. Each
   * marking is one transaction with its `session_status` event, which carries
   * the pgid, and is written only if the row still has the status the reap
   * read. A call made while a reap is running returns that reap. The manager
   * never calls this itself: the daemon calls it once at start-up, before
   * accepting work (item 09).
   *
   * Then it retries every terminal row whose group a live kernel could not
   * confirm gone (`kill_incomplete_at` set by a kill that gave up or errored),
   * with the same identity check and kill, never changing the terminal status:
   * one `session_kill_retried` event each, and the flag is cleared once the
   * group is gone or proven foreign. Those rows are not in the returned list.
   */
  reapOrphans(): Promise<ReapResult[]> {
    if (this.#reaping !== undefined) return this.#reaping;
    const run = this.#reapAll().finally(() => {
      this.#reaping = undefined;
    });
    this.#reaping = run;
    return run;
  }

  async #reapAll(): Promise<ReapResult[]> {
    // Token directories no live session owns (a killed kernel's) go with the orphans they belonged to. Started first and
    // awaited last (D88: it may probe for a process still carrying one), so the reap's own kills start in the same tick.
    const swept = this.#github.sweep();
    const rows = this.#store
      .prepare<[], { id: number; pgid: number | null; status: string; leader_started_at: string | null; owner_pid: number | null }>(
        "SELECT id, pgid, status, leader_started_at, owner_pid FROM sessions WHERE status IN ('starting', 'running', 'orphaned') ORDER BY id",
      )
      .all();
    const results: ReapResult[] = [];
    /** Sessions whose recorded tool groups this reap already tried: retried once per reap. */
    const handled = new Set<number>();
    for (const row of rows) {
      if (this.#live.has(row.id)) continue;
      // The rows were read once, before any await: an abandon (or a resume
      // that has since ended) may have moved this row while an earlier row's
      // kill was awaited. Never probe or signal a row that is no longer what
      // was read.
      const current = this.getSession(row.id);
      if (current === undefined || current.status !== row.status || current.pgid !== row.pgid) continue;
      let reason: ReapResult["reason"];
      let error: string | undefined;
      this.#reapingRow = row.id;
      handled.add(row.id);
      try {
        reason = await this.#reapOne(row.id, row.pgid, row.leader_started_at, row.owner_pid);
      } catch (err) {
        // A failed `ps`, or a kill error other than ESRCH/EPERM: nothing proves the group gone.
        reason = "reap_error";
        error = errorMessage(err);
      } finally {
        this.#reapingRow = undefined;
      }
      const status: ReapResult["status"] = LEFT_ALIVE.has(reason) ? "orphaned" : "interrupted";
      const payload = { reason, pgid: row.pgid, ...(error === undefined ? {} : { error }) };
      // A resume may have taken the row while the kill was awaited: write only over what was read.
      if (this.#live.has(row.id)) continue;
      if (status === row.status) {
        if (this.getSession(row.id)?.status !== row.status) continue;
        this.#appendEvent("session_reap_deferred", row.id, payload, this.#nowIso());
      } else if (!this.#markRow(row.id, row.status, status, payload)) {
        continue;
      }
      results.push({ sessionId: row.id, pgid: row.pgid, status, reason });
    }
    await this.#retryTerminalKills(handled);
    await swept;
    return results;
  }

  /**
   * Terminal rows whose group a live kernel could not confirm gone
   * (`kill_incomplete_at` set): run the same identity check and kill as for an
   * orphan, WITHOUT changing the terminal status, and append one
   * `session_kill_retried` event each. The flag is cleared once the group is
   * confirmed gone or proven foreign, so each row is retried only while its
   * group may still be the session's. Each row is re-read just before its
   * retry and skipped (no probe, no signal, no event) unless it still has the
   * status, pgid and flag that were read.
   *
   * Then every session (any status but `abandoned`, not run by this manager)
   * with a recorded tool group still flagged (`session_groups.kill_incomplete_at`)
   * gets its unsettled groups killed again, with the ownership check. The
   * session's own flag is keyed on the CLI's pgid; a tool group keeps its own,
   * so a session stays retried until the CLI's group AND every recorded group
   * are confirmed gone or skipped.
   */
  async #retryTerminalKills(handled: Set<number>): Promise<void> {
    const placeholders = TERMINAL_STATUSES.map(() => "?").join(", ");
    const rows = this.#store
      .prepare<string[], { id: number; pgid: number | null; status: string; leader_started_at: string | null; owner_pid: number | null }>(
        `SELECT id, pgid, status, leader_started_at, owner_pid FROM sessions
          WHERE kill_incomplete_at IS NOT NULL AND status IN (${placeholders}) ORDER BY id`,
      )
      .all(...TERMINAL_STATUSES);
    for (const row of rows) {
      // A session this manager still runs (e.g. `failed:auth` awaiting its kill) owns its own kill.
      if (this.#live.has(row.id)) continue;
      // Read once, before any await: a live kill that has since confirmed the
      // group gone (flag cleared) or a new attempt (new pgid) may have changed
      // the row while an earlier row's kill was awaited. Retry only what is
      // still flagged for the group that was read.
      const current = this.getSession(row.id);
      if (
        current === undefined ||
        current.status !== row.status ||
        current.pgid !== row.pgid ||
        current.kill_incomplete_at === null
      ) {
        continue;
      }
      let reason: ReapResult["reason"];
      let error: string | undefined;
      handled.add(row.id);
      try {
        reason = await this.#reapOne(row.id, row.pgid, row.leader_started_at, row.owner_pid);
      } catch (err) {
        reason = "reap_error";
        error = errorMessage(err);
      }
      const confirmed = !LEFT_ALIVE.has(reason);
      const at = this.#nowIso();
      // The status is never written: only the event and, once confirmed, the flag.
      this.#store.transaction(() => {
        this.#appendEvent(
          "session_kill_retried",
          row.id,
          { status: row.status, reason, pgid: row.pgid, ...(error === undefined ? {} : { error }) },
          at,
        );
        if (confirmed) {
          this.#store
            .prepare("UPDATE sessions SET kill_incomplete_at = NULL, updated_at = ? WHERE id = ? AND pgid IS ?")
            .run(at, row.id, row.pgid);
        }
      });
    }
    const flagged = this.#store
      .prepare<[], number>(
        `SELECT DISTINCT g.session_id FROM session_groups g JOIN sessions s ON s.id = g.session_id
          WHERE g.kill_incomplete_at IS NOT NULL AND g.resolved_at IS NULL AND s.status <> 'abandoned'
          ORDER BY g.session_id`,
      )
      .pluck()
      .all();
    for (const id of flagged) {
      if (handled.has(id) || this.#live.has(id)) continue;
      await this.#killRecordedGroups(id);
    }
  }

  /**
   * One orphan (or flagged terminal row): the CLI's group, then the process
   * groups its tools started (`session_groups`, H08), each killed only after
   * its own ownership check, whatever the CLI's outcome (`group_gone`,
   * `no_pgid`, `pgid_reused`, `leader_unverified`, a failed `ps`). The result
   * is the CLI group's; a tool group that survives its kill stays flagged for
   * the next reap.
   *
   * When the CLI is still alive and proven the session's, its descendants are
   * walked once more first (one snapshot), so a group started since the dead
   * kernel's last poll is recorded and killed too.
   *
   * Honest limit (B5): a tool group started after the kernel died whose CLI
   * then exited before this restart cannot be found: once the CLI is gone
   * nothing links that group to the session (its parent chain is broken and
   * it was never recorded). launchd restarts the kernel within seconds, so
   * the window is small, not zero. A group living less than one poll interval
   * (`TOOL_GROUP_POLL_MS`) may also never be recorded (it is gone anyway
   * unless something in it outlives that), and a group whose leader exited
   * before it was first seen is never recorded (`descendantGroups`).
   */
  async #reapOne(sessionId: number, pgid: number | null, recordedStart: string | null, ownerPid: number | null): Promise<ReapResult["reason"]> {
    let check: GroupCheck;
    try {
      // Throws when `ps` failed: the caller records `reap_error` and kills nothing of the CLI's.
      check = this.#checkGroup(pgid, recordedStart, ownerPid);
    } catch (err) {
      await this.#killRecordedGroups(sessionId);
      throw err;
    }
    // D123: a live kernel's session: its tool groups (a lane it launched among them) are that kernel's, never swept here.
    if (check === "owner_alive") return check;
    if (check !== "ours") {
      await this.#killRecordedGroups(sessionId);
      return check;
    }
    // Not awaited at all without a snapshot: the first SIGKILL then stays synchronous.
    if (this.#snapshot !== undefined) await this.#walkOrphan(sessionId, pgid as number, recordedStart);
    // The leader is the session's CLI, or it exited while its group lives on.
    // `killGroupUntilGone` reads EPERM as "not gone yet", never as "foreign":
    // a group proven foreign was returned above and is never signalled.
    const killed = await this.#killUntilGone(pgid as number);
    await this.#killRecordedGroups(sessionId);
    if (killed) return "group_killed";
    this.#recordKillIncomplete(sessionId, pgid as number);
    return "kill_incomplete";
  }

  /**
   * Whether a recorded group may still be the session's and alive. Throws when
   * `ps` failed (never read as "the leader exited"). `ours` means alive and
   * either led by the session's CLI or its box (`LEADER_BASENAMES`, with the recorded start
   * time) or leaderless (a pid is never reused while its group exists).
   */
  #checkGroup(pgid: number | null, recordedStart: string | null, ownerPid: number | null): GroupCheck {
    if (pgid === null || !isValidPgid(pgid)) return "no_pgid";
    if (!this.#isGroupAlive(pgid)) return "group_gone";
    const leader = this.#readLeader(pgid);
    if (leader.status === "present") {
      if (!LEADER_BASENAMES.includes(leaderBasename(leader.command))) return "pgid_reused";
      const recordedMs = recordedStart === null ? Number.NaN : Date.parse(recordedStart);
      if (!Number.isFinite(recordedMs)) return "leader_unverified";
      if (Math.abs(leader.startedAtMs - recordedMs) > LEADER_START_TOLERANCE_MS) return "pgid_reused";
      // D123: the session's own CLI, still the child of the kernel that started it, which is not this one: that kernel is
      // alive and runs it (live 2026-12-17: a kernel started over a copied data dir reaped the live kernel's coordinator
      // 714 with SIGKILL). Never signalled; re-examined by the next reap. A dead kernel's CLI has another parent: launchd
      // (pid 1) on a Mac, a process that stays alive in WSL2. A row from before `owner_pid` was recorded can't tell those
      // apart, so there any live parent counts.
      if (this.#readParentPid !== undefined) {
        const parent = this.#readParentPid(pgid);
        const owned = ownerPid === null ? parent !== undefined && parent > 1 : parent === ownerPid;
        if (owned && parent !== process.pid && this.#isProcessAlive(parent as number)) return "owner_alive";
      }
    }
    return "ours";
  }

  /**
   * Move a row this manager is not running from `from` to `to`, with its
   * `session_status` event, in one transaction, only if it is still `from`.
   * Returns whether it moved.
   */
  #markRow(id: number, from: string, to: SessionStatus, payload: Record<string, unknown>): boolean {
    const at = this.#nowIso();
    return this.#store.transaction(() => {
      const changed = this.#store
        .prepare(
          `UPDATE sessions SET status = ?, updated_at = ?, ended_at = CASE WHEN ? THEN ? ELSE ended_at END,
                  kill_incomplete_at = CASE WHEN ? THEN NULL ELSE kill_incomplete_at END
            WHERE id = ? AND status = ?`,
        )
        // `interrupted` means the group is gone or proven foreign: no kill is
        // pending. `abandoned`: the kernel never signals that group again.
        .run(to, at, isTerminalStatus(to) ? 1 : 0, at, to === "interrupted" || to === "abandoned" ? 1 : 0, id, from).changes;
      if (changed !== 1) return false;
      this.#appendStatusEvent(id, from, to, payload, at);
      return true;
    });
  }

  // ---- launching -----------------------------------------------------------

  #newLive(id: number, sdkSessionId: string, policy: ToolPolicy, status: SessionStatus, dryRun: boolean, forceDraft = false, auth: AuthProvider = this.#auth): LiveSession {
    let resolveDone!: (status: SessionStatus) => void;
    const done = new Promise<SessionStatus>((resolve) => {
      resolveDone = resolve;
    });
    // Read when `done` settles, so `live.attempt` is the last attempt.
    const result = done.then(
      (final) => (final === "completed" ? (live.attempt?.lastSuccessText ?? null) : null),
      () => null,
    );
    const dryState: DryRunState | undefined = dryRun ? { wouldDo: [], lastModelUsage: undefined, forceDraft } : undefined;
    // Never rejects: a report whose usage cannot be read still lists what was recorded, with no usage.
    const dryRunReport: Promise<DryRunReport | null> =
      dryState === undefined
        ? result.then(() => null)
        : result.then((finalText) => {
            try {
              return dryRunReportOf(dryState, finalText);
            } catch {
              return dryRunReportOf({ wouldDo: dryState.wouldDo, lastModelUsage: undefined, forceDraft: dryState.forceDraft }, finalText);
            }
          });
    const live: LiveSession = {
      id,
      sdkSessionId,
      policy,
      onText: undefined,
      work: undefined,
      textFresh: true,
      status,
      auth,
      attempt: undefined,
      stopping: false,
      replaced: false,
      deciding: 0,
      stopPromise: undefined,
      stopIntent: undefined,
      cutGrace: undefined,
      results: 0,
      authFailed: false,
      verdict: undefined,
      settled: false,
      done,
      resolveDone,
      result,
      dryRun: dryState,
      dryRunReport,
      admitted: ownerQuestionsEnabled(policy.allowedTools) ? { allowed: new Set(), questions: new Set() } : undefined,
      gatedToolUses: new Set(),
      pendingToolNames: new Map(),
    };
    this.#live.set(id, live);
    return live;
  }

  /**
   * Build the attempt, call `query()` (which spawns synchronously: probed
   * against SDK 0.3.284, docs/evidence/stop-kill-starting-session.md) and push
   * the prompt. A spawn that reports later anyway (a stop accepted before it)
   * is killed in `onSpawn` (`#killLateSpawn`).
   */
  #launch(live: LiveSession, config: LaunchConfig): Attempt {
    // Fresh servers for every launch attempt (a server instance cannot reconnect).
    const mcpServers = this.#mcpServers?.({ sessionId: live.id, agent: config.agent, task: config.task, connectors: live.policy.connectors ?? [], ...(listsOnlyAllowed(live.policy) ? { only: live.policy.allowedTools } : {}) });
    let markExited!: () => void;
    const exited = new Promise<void>((resolve) => {
      markExited = resolve;
    });
    let markSpawnKilled!: () => void;
    const spawnKilled = new Promise<void>((resolve) => {
      markSpawnKilled = resolve;
    });
    let markStreamEnded!: () => void;
    const streamEnded = new Promise<void>((resolve) => {
      markStreamEnded = resolve;
    });
    const launchEnv: ChildEnv = { ...config.env, ...(loadsOnDemand(live.policy) ? TOOL_DEFERRAL_ON : TOOL_DEFERRAL_OFF), ...POWERSHELL_OFF, ...(live.policy.looking === true ? ONLY_THE_PROMPT : {}) };
    // An inherited override would win over the owner's saved level, or over the model's default when that level isn't
    // sent (probe 25). With nothing saved it stays as it was.
    if (config.effort !== undefined) delete launchEnv[EFFORT_ENV];
    const attempt: Attempt = {
      number: config.number,
      input: new InputChannel(),
      abortController: new AbortController(),
      stderrTail: new StderrTail(),
      closeInputOnResult: config.closeInputOnResult,
      env: launchEnv,
      confirmed: !config.resumeMode,
      credentialFingerprint: live.auth.credentialFingerprintOf?.(config.env),
      credentialAccepted: false,
      contextModel: config.model,
      lastContextTokens: undefined,
      query: undefined,
      child: undefined,
      pgid: undefined,
      groupGone: false,
      killing: undefined,
      killFlagged: false,
      leaderExited: false,
      toolGroupsDone: false,
      exited,
      markExited,
      spawnKilled,
      markSpawnKilled,
      streamEnded,
      markStreamEnded,
      sawInit: false,
      continuation: !config.resumeMode && config.sessionOptions.resume !== undefined,
      promptUuid: this.#randomUUID(),
      firstResult: undefined,
      lastResult: undefined,
      lastSuccessText: undefined,
      authTimer: undefined,
      backgroundTasks: [],
      inputHeld: false,
      everHeld: false,
      heldTimer: undefined,
      heldGrace: undefined,
    };
    live.attempt = attempt;

    const builtIn = builtInTools(live.policy);
    const options: Options = {
      model: config.model,
      ...(config.effort === undefined || config.effort === null ? {} : { effort: config.effort }),
      permissionMode: config.permissionMode,
      cwd: config.cwd,
      settingSources: [],
      // D189: only the servers the kernel passes in `mcpServers` load. Without it, a session on the owner's CLI login also
      // loads every connector of that claude.ai account, and with the tool deferral off each of their tools is in the
      // prompt. `settingSources: []` does not stop that. A connector the owner granted is served by the kernel's own server.
      strictMcpConfig: true,
      // D96: the CLI lists Glob and Grep only when the launch names them (probed on 2.1.284, `read-scope.ts`): pass the
      // policy's own, so a session granted them has them. The gate below still decides every call.
      ...(searchToolOptIn(live.policy.allowedTools).length === 0 ? {} : { allowedTools: searchToolOptIn(live.policy.allowedTools) }),
      // D238: PowerShell is never a session's tool. The gate refuses it by name too.
      disallowedTools: [POWERSHELL_TOOL],
      // D199, D248: a session lists only the built-in tools its policy could allow (p24). A Loomwright run passes nothing
      // here and lists the CLI's own set.
      ...(builtIn === undefined ? {} : { tools: builtIn }),
      // D230: a session that reads web pages gets no plugin, whose hooks and skills would join it, and leaves no transcript.
      plugins: live.policy.looking === true ? [] : [{ type: "local", path: config.loomwrightPath }],
      ...(live.policy.looking === true ? { persistSession: false } : {}),
      // Start and resume share this line, so they cannot diverge; the kernel's value wins.
      env: launchEnv,
      includeHookEvents: true,
      // Probe p26: the same calls to the model, with each piece of text as it comes.
      ...(live.onText === undefined ? {} : { includePartialMessages: true }),
      // D327: the gate may hold a call until the owner answers a stop, so the CLI must wait for it that long. When it runs
      // out the CLI refuses the call (probed on SDK 0.3.284, `probes/p28-hook-hold.mjs`), so nothing gets past.
      hooks: { PreToolUse: [{ hooks: [this.#gate(live)], timeout: GATE_TIMEOUT_S }] },
      // 28o: the SDK gives a session the AskUserQuestion tool only with a `canUseTool`, so a session whose policy
      // allows the tool gets one; it answers only what the gate already allowed (`#canUseTool`).
      ...(live.admitted === undefined ? {} : { canUseTool: this.#canUseTool(live) }),
      ...(mcpServers === undefined ? {} : { mcpServers }),
      abortController: attempt.abortController,
      spawnClaudeCodeProcess: (o: SpawnOptions) => this.#spawnFor(live, attempt, o),
      // The ticket run is told how to create its first run file (item 23e), and a run with declared checks which ones it
      // may run (25d, `runSystemPrompt`); no other session gets a system prompt.
      ...(runSystemPrompt(live.policy) === undefined ? {} : { systemPrompt: runSystemPrompt(live.policy) }),
      ...config.sessionOptions,
    };
    attempt.query = this.#query({ prompt: attempt.input, options });
    attempt.input.push(userMessage(config.prompt, attempt.promptUuid, config.pictures));
    return attempt;
  }

  #spawnFor(live: LiveSession, attempt: Attempt, options: SpawnOptions): SpawnedProcess {
    // The session marker (D51), set last so an inherited value never wins: the `studio` CLI run from this
    // session's tools forwards it, and the API never counts that request as the owner being seen.
    const marked: SpawnOptions = { ...options, env: { ...options.env, [STUDIO_SESSION_ENV]: String(live.id) } };
    const { options: launch, credential, fenced } = this.#protect(live, marked);
    const child = this.#spawn(launch, {
      stderrTail: attempt.stderrTail,
      ...(credential === undefined ? {} : { credential }),
      onSpawn: (pgid) => {
        attempt.pgid = pgid;
        // Synchronous, inside query(): on disk before any message is awaited
        // (AC2), and before the `ps` below, so a kernel that dies during that
        // probe still leaves a findable group. The stale start time and kill
        // flag of an earlier attempt are cleared with it: a row never pairs a
        // pgid with another process's start time or kill state (a resume only
        // launches once the earlier group is gone or proven foreign).
        this.#store
          .prepare("UPDATE sessions SET pgid = ?, owner_pid = ?, leader_started_at = NULL, kill_incomplete_at = NULL, updated_at = ? WHERE id = ?")
          .run(pgid, process.pid, this.#nowIso(), live.id);
        // The leader's start time lets a later reaper tell this CLI from an
        // unrelated process that reuses the pgid. Read without blocking the
        // event loop and not awaited: it lands a moment later. Unreadable (or
        // a kernel killed first) ⇒ null, and the reaper then never kills the
        // group (the row ends `orphaned`, `leader_unverified`).
        void this.#recordLeaderStart(live.id, pgid);
        // From now on the tool-group poll walks this CLI's descendants (H08).
        this.#ensurePoll();
        // A stop was accepted before this spawn reported: kill it now, its first live moment.
        if (live.stopping) this.#killLateSpawn(live, attempt, pgid);
      },
    });
    attempt.child = child;
    if (fenced !== undefined) {
      child.once("exit", () => void fenced.end());
      // A spawn that failed emits `error` and no `exit`.
      child.once("error", () => void fenced.end());
    }
    child.once("exit", () => {
      attempt.leaderExited = true;
      attempt.markExited();
    });
    // A spawner that exits the child synchronously (the kill `onSpawn` just
    // started, in a test fake) emitted `exit` before the listener above.
    if (child.exitCode !== null || (child.signalCode ?? null) !== null) {
      attempt.leaderExited = true;
      attempt.markExited();
    }
    return child;
  }

  /**
   * D235: what a session's CLI is started with, so that nothing it runs can reach what Studio keeps secret. Its key goes
   * over a pipe, never in the environment; and a session that can run commands gets the fence around it, or does not
   * start (`fence_unavailable`). On a Mac a Loomwright run is only noted yet (`RunNotes`): its lanes read the key from the
   * environment, and on the run provider its CLI reads the Mac's own login from the Keychain. In Studio's Linux it runs in
   * its project's box (D321). A run without a fence, and a fence the owner turned off, is recorded, never silent.
   */
  #protect(live: LiveSession, options: SpawnOptions): { readonly options: SpawnOptions; readonly credential: string | undefined; readonly fenced: FencedLaunch | undefined } {
    // D259: a later attempt of the same start is what the project was held for, whatever the owner's switch says by now.
    if (live.work !== undefined && live.work.kind !== this.#workKind(live.policy, live.auth)) throw new SessionError("fence_unavailable", "the switch for the box was turned while this session started again");
    if (this.#isRun(live.policy, live.auth)) {
      if (this.#fence === undefined || !canRunCommands(live.policy)) return { options, credential: undefined, fenced: undefined };
      if (this.#fence.alone === true) {
        const boxed = projectBoxLaunch(
          { store: this.#store, fence: this.#fence, sessionId: live.id, agent: this.getSession(live.id)?.agent ?? "A Loomwright run", command: options.command, args: options.args, env: options.env, cwd: options.cwd ?? process.cwd(), apiPort: this.#apiPortNow(), now: this.#now },
          this.#projectBox,
        );
        if (boxed === undefined) this.#recordSafely(SESSION_UNFENCED_EVENT, live.id, { reason: readFenceSetting(this.#store.dataDir) === "off" ? "owner_off" : "older_work" });
        return { options: boxed === undefined ? options : { ...options, command: boxed.command, args: [...boxed.args] }, credential: undefined, fenced: undefined };
      }
      const gh = options.env["GH_CONFIG_DIR"];
      const noted = this.#runNotes?.wrap(options, { sessionId: live.id, conversation: live.sdkSessionId, cwd: options.cwd ?? process.cwd(), own: [this.#makeLoomwrightStateDir(live.id), ...(gh === undefined ? [] : [dirname(gh)])] });
      this.#recordSafely(SESSION_UNFENCED_EVENT, live.id, { reason: "loomwright_run", noted: noted !== undefined });
      return { options: noted === undefined ? options : { ...options, command: noted.command, args: noted.args }, credential: undefined, fenced: undefined };
    }
    const { env, credential } = credentialByPipe(options.env);
    const handed: SpawnOptions = { ...options, env };
    if (this.#fence === undefined || !canRunCommands(live.policy)) return { options: handed, credential, fenced: undefined };
    const fenced = fenceLaunch({
      store: this.#store,
      fence: this.#fence,
      sessionId: live.id,
      conversation: live.sdkSessionId,
      agent: this.getSession(live.id)?.agent ?? "A session",
      command: options.command,
      args: options.args,
      env,
      cwd: options.cwd ?? process.cwd(),
      homeDir: this.#homeDir,
      stateDir: this.#makeLoomwrightStateDir(live.id),
      apiPort: this.#apiPortNow(),
      hasCredential: credential !== undefined,
      now: this.#now,
    });
    if (fenced === undefined) {
      this.#recordSafely(SESSION_UNFENCED_EVENT, live.id, { reason: "owner_off" });
      return { options: handed, credential, fenced };
    }
    return { options: { ...handed, command: fenced.command, args: fenced.args, env: fenced.env }, credential, fenced };
  }

  /**
   * A spawn that reported after a stop was accepted (`live.stopping`): its
   * group is killed at once, recorded as `session_spawn_after_stop` `{pgid,
   * attempt, session_ended}`. It also runs when the session has already
   * ended (its stop's bounded wait for this spawn ran out): the group is
   * killed all the same, and a kill that can't confirm it gone flags the row
   * (`kill_incomplete_at`) for the reaper. `#stop` waits for this kill, with
   * a limit, when it found no pgid, and joins it before deciding the status
   * whenever it is still in flight then (so `session_ended: false` always
   * means the stop's status reflects this kill). Never throws.
   */
  #killLateSpawn(live: LiveSession, attempt: Attempt, pgid: number): void {
    this.#recordSafely("session_spawn_after_stop", live.id, { pgid, attempt: attempt.number, session_ended: isTerminalStatus(live.status) });
    void this.#killAttemptGroup(live, attempt).then(attempt.markSpawnKilled);
  }

  /**
   * The level to send for the agent's `saved` effort on `model` (D197), and its one `session_effort` event: a level
   * that is not sent (null) is recorded with its reason, never dropped without a word. Nothing saved: undefined, no event.
   */
  #effortOf(id: number, auth: AuthProvider, model: string, saved: string | null | undefined): EffortLevel | null | undefined {
    if (!isNonEmptyString(saved)) return undefined;
    const offered = this.#effortLevelsOf?.(auth.id, model);
    const { sent, reason } = decideEffort(saved, offered);
    this.#recordSafely(SESSION_EFFORT_EVENT, id, { saved, sent: sent ?? null, model, reason, checked: offered !== undefined });
    return sent ?? null;
  }

  #launchResumeAttempt(live: LiveSession, ctx: ResumeContext, number: number): Attempt {
    let env: ChildEnv;
    try {
      env = live.auth.buildEnv(withoutHostSwitch(this.#baseEnv, ctx.hostSwitch));
    } catch (err) {
      this.#finish(live, "failed:auth", { reason: "auth_failed", code: authErrorCode(err), attempt: number }, {
        reason: "auth_failed",
        code: authErrorCode(err),
      });
      throw err;
    }
    // As at a start (a bad name, or one the auth provider sets). Here it fails the attempt.
    const collision = hostSwitchCollision(env, ctx.hostSwitch);
    if (collision !== undefined) throw hostSwitchCollisionError(ctx.loomwrightPath, collision);
    // Re-created for every attempt, before the spawn; a failure fails the attempt.
    const stateDir = this.#makeLoomwrightStateDir(live.id);
    if (live.status !== "starting") this.#transition(live, "starting", { reason: "resume_attempt", attempt: number });
    return this.#launch(live, {
      number,
      prompt: ctx.prompt,
      model: ctx.model,
      effort: ctx.effort,
      permissionMode: ctx.permissionMode,
      cwd: ctx.cwd,
      env: withQuiet(withHostSwitch(withClaimHolder({ ...env, ...ctx.githubEnv }, ctx.claimHolder, ctx.claimOwners), ctx.hostSwitch, stateDir), this.#store.dataDir),
      loomwrightPath: ctx.loomwrightPath,
      closeInputOnResult: ctx.closeInputOnResult,
      sessionOptions: { resume: ctx.sdkSessionId },
      resumeMode: true,
      agent: ctx.agent,
      task: ctx.taskId,
    });
  }

  // ---- running -------------------------------------------------------------

  async #runStart(live: LiveSession, attempt: Attempt): Promise<void> {
    const outcome = await this.#consume(live, attempt);
    await this.#conclude(live, attempt, outcome);
  }

  async #resumeLoop(live: LiveSession, ctx: ResumeContext, first: Attempt | undefined): Promise<void> {
    let next = first;
    for (let n = first === undefined ? 2 : 1; n <= MAX_RESUME_ATTEMPTS; n++) {
      if (n > 1) {
        await this.#sleep(this.#backoffBefore(n));
        if (live.stopping) return this.#afterStop(live);
        // Synchronous from the check to the launch: nothing interleaves.
        if (this.#parkIfRefused(live, ctx, n)) return;
        try {
          next = this.#launchResumeAttempt(live, ctx, n);
        } catch (err) {
          if (isTerminalStatus(live.status)) {
            this.#settle(live);
            return;
          }
          if (live.attempt !== undefined) await this.#killAttemptGroup(live, live.attempt);
          this.#recordResumeFailure(live, n, err, undefined);
          if (live.stopping) return this.#afterStop(live);
          // Never launch the next attempt while this one's group may be alive.
          if (this.#endIfGroupMayBeAlive(live)) return;
          continue;
        }
      }
      const attempt = next as Attempt;
      const outcome = await this.#consume(live, attempt);
      if (outcome.kind !== "attempt_failed") {
        await this.#conclude(live, attempt, outcome);
        return;
      }
      this.#recordResumeFailure(live, n, outcome.error, attempt.stderrTail.text());
      this.#closeInput(attempt);
      this.#closeQuery(attempt);
      await this.#reapAttemptGroup(live, attempt);
      if (live.stopping) return this.#afterStop(live);
      // Never launch the next attempt while this one's group may be alive.
      if (this.#endIfGroupMayBeAlive(live)) return;
    }
    this.#finish(live, "failed", { reason: "resume_failed", attempts: MAX_RESUME_ATTEMPTS });
    this.#settle(live);
  }

  /** The delay before attempt `n` (n >= 2). */
  #backoffBefore(n: number): number {
    const list = this.#resumeBackoffMs;
    return list[n - 2] ?? list[list.length - 1] ?? 0;
  }

  async #afterStop(live: LiveSession): Promise<void> {
    if (live.stopPromise !== undefined) await live.stopPromise;
    this.#settle(live);
  }

  /** Iterate the stream to its end, then mark it ended (`attempt.streamEnded`). Never throws. */
  async #consume(live: LiveSession, attempt: Attempt): Promise<ConsumeOutcome> {
    try {
      return await this.#consumeStream(live, attempt);
    } finally {
      attempt.markStreamEnded();
    }
  }

  async #consumeStream(live: LiveSession, attempt: Attempt): Promise<ConsumeOutcome> {
    const stream = attempt.query;
    if (stream === undefined) return { kind: "rejected", error: new Error("no query") };
    try {
      for await (const message of stream) {
        // A piece of a message: shown early and nothing else. The whole message follows, and is what every observer,
        // the budget and the session's record read.
        if (message.type === "stream_event") {
          this.#streamText(live, message);
          continue;
        }
        // A stop accepted while the session was still `starting` (it stays
        // `starting` until it ends): it never runs a turn, so nothing the CLI
        // sends during the stop is its output. The budget still sees it.
        this.#observe(live, message, !(live.stopping && live.status === "starting"));
        const failure = this.#handleMessage(live, attempt, message);
        if (failure !== undefined) return { kind: "attempt_failed", error: failure };
      }
    } catch (err) {
      if (!attempt.confirmed && !live.stopping && !live.authFailed) return { kind: "attempt_failed", error: err };
      return { kind: "rejected", error: err };
    }
    if (!attempt.confirmed && !live.stopping && !live.authFailed) {
      return {
        kind: "attempt_failed",
        error: new Error(
          attempt.sawInit
            ? "resume stream ended without assistant output or a successful result"
            : "resume stream ended before system/init",
        ),
      };
    }
    return { kind: "ended" };
  }

  /**
   * Bug 7: on a session's first result, close its input (the CLI then finishes and exits), unless its CLI reports live
   * background work: closing the input then makes the CLI kill that work (probed, SDK 0.3.284). The input is held open
   * instead, and closed at the first result with no background task left (the work's notification turn, whose tool
   * calls need the input: with it closed the CLI refuses each, live session 431), at `NOTIFICATION_TURN_GRACE_MS` after
   * the work ended if no turn starts, or at the kernel's ceiling, whichever comes first. A stop or kill closes it as ever.
   */
  #closeOrHoldInput(live: LiveSession, attempt: Attempt): void {
    if (attempt.backgroundTasks.length === 0 || live.stopping || live.authFailed) {
      this.#closeInput(attempt);
      return;
    }
    attempt.inputHeld = true;
    attempt.everHeld = true;
    attempt.heldTimer = this.#scheduleAwake(live, this.#backgroundWaitCeilingMs, () => this.#releaseHeldInput(live, attempt, "ceiling"));
    this.#recordSafely("session_input_held", live.id, { tasks: attempt.backgroundTasks, ceiling_ms: this.#backgroundWaitCeilingMs });
  }

  /**
   * D95: `fn` after `ms` of the computer's AWAKE time, counted in steps of at most `AWAKE_CHECK_MS`. A step whose wall
   * time ran past its length by more than `AWAKE_SLACK_MS` spanned a sleep (timers do not run while a Mac sleeps; in the
   * live case, session 602, the two-hour ceiling set at 17:01:59Z fired six seconds after a nine-hour sleep ended and cut
   * a wave-build that had resumed its local CI): it is counted as its own length only, and the sleep is recorded
   * (`session_input_hold_slept`). Whether the platform's timers count the sleep or not, a sleep never spends the ceiling.
   */
  #scheduleAwake(live: LiveSession, ms: number, fn: () => void): CancelTimer {
    let remaining = ms;
    let cancel: CancelTimer | undefined;
    let cancelled = false;
    const arm = (): void => {
      const chunk = Math.min(remaining, AWAKE_CHECK_MS);
      const start = this.#now().getTime();
      cancel = this.#schedule(() => {
        if (cancelled) return;
        const elapsed = this.#now().getTime() - start;
        remaining -= chunk;
        if (elapsed - chunk > AWAKE_SLACK_MS) this.#recordSafely("session_input_hold_slept", live.id, { slept_ms: elapsed - chunk, remaining_ms: Math.max(remaining, 0) });
        if (remaining <= 0) fn();
        else arm();
      }, chunk);
    };
    arm();
    return () => {
      cancelled = true;
      cancel?.();
    };
  }

  /** Close a held input once: its background work ended (`background_done`) or the ceiling passed (`ceiling`). */
  #releaseHeldInput(live: LiveSession, attempt: Attempt, reason: "background_done" | "ceiling"): void {
    if (!attempt.inputHeld) return;
    attempt.inputHeld = false;
    attempt.heldTimer?.();
    attempt.heldTimer = undefined;
    this.#cancelHeldGrace(attempt);
    attempt.input.close();
    this.#recordSafely("session_input_released", live.id, { reason, tasks: attempt.backgroundTasks });
    // D95: closing the input makes the CLI end the session's background work, mid-step: the owner hears it from the
    // kernel, never from the session's own last words (which still say the work is running).
    if (reason === "ceiling" && attempt.backgroundTasks.length > 0) {
      try {
        recordNotification(
          this.#store,
          {
            source: "kernel:session-background-cut",
            title: `Session ${live.id}'s background work was ended at the kernel's ceiling`,
            body: `Session ${live.id} held its input open for background work (tasks ${attempt.backgroundTasks.join(", ")}) for the kernel's ceiling of ${Math.round(this.#backgroundWaitCeilingMs / 60_000)} min of awake time. The kernel closed it, which makes the CLI end that work, so it did not finish. Whatever the session's last message says, it is not running now.`,
            sessionId: live.id,
          },
          this.#now(),
        );
      } catch {
        // The release itself is recorded; only the notice is lost.
      }
    }
  }

  /**
   * Close an attempt's input, dropping any hold first (no release is recorded). Every close but a held input's own
   * release goes through here (the first result's, a stop, an auth failure, a failed resume attempt), so no path leaves
   * a hold's timers behind to record `session_input_released` after the session moved on (reviews of #417).
   */
  #closeInput(attempt: Attempt): void {
    this.#dropHeldInput(attempt);
    attempt.input.close();
  }

  /** Drop a hold without recording a release: its timers are cancelled and nothing is recorded. */
  #dropHeldInput(attempt: Attempt): void {
    attempt.inputHeld = false;
    attempt.heldTimer?.();
    attempt.heldTimer = undefined;
    this.#cancelHeldGrace(attempt);
  }

  #cancelHeldGrace(attempt: Attempt): void {
    attempt.heldGrace?.();
    attempt.heldGrace = undefined;
  }

  /**
   * D94: every tool call has a `tool_decision`. A streamed `tool_use` is remembered until its `tool_result`; a result for
   * a call the gate never saw (the CLI refused or ran it without asking the kernel: live session 605) is recorded as a
   * `not_gated` deny, since the kernel allowed nothing.
   */
  #trackToolCalls(live: LiveSession, message: SDKMessage): void {
    if (message.type !== "assistant" && message.type !== "user") return;
    const content: unknown = (message.message as { content?: unknown } | undefined)?.content;
    if (!Array.isArray(content)) return;
    for (const block of content as { type?: unknown; id?: unknown; name?: unknown; tool_use_id?: unknown }[]) {
      if (message.type === "assistant" && block.type === "tool_use" && typeof block.id === "string") {
        live.pendingToolNames.set(block.id, typeof block.name === "string" ? block.name : "");
      } else if (message.type === "user" && block.type === "tool_result" && typeof block.tool_use_id === "string") {
        const id = block.tool_use_id;
        const name = live.pendingToolNames.get(id);
        live.pendingToolNames.delete(id);
        if (live.gatedToolUses.delete(id) || name === undefined) continue;
        this.#recordSafely("tool_decision", live.id, toolDecisionPayload(name === "" ? null : name, "deny", "not_gated", undefined, undefined, id));
      }
    }
  }

  /** Returns an error when an unconfirmed resume attempt has failed. */
  #handleMessage(live: LiveSession, attempt: Attempt, message: SDKMessage): Error | undefined {
    this.#trackToolCalls(live, message);
    if (message.type === "system" && message.subtype === "init") {
      attempt.sawInit = true;
      // A held session's notification turn starts (each turn opens with init): its result closes the input, not the grace.
      if (attempt.inputHeld) this.#cancelHeldGrace(attempt);
      if (message.session_id !== live.sdkSessionId) {
        const expected = live.sdkSessionId;
        live.sdkSessionId = message.session_id;
        const at = this.#nowIso();
        this.#store.transaction(() => {
          this.#store
            .prepare("UPDATE sessions SET sdk_session_id = ?, updated_at = ? WHERE id = ?")
            .run(message.session_id, at, live.id);
          this.#appendEvent("session_id_changed", live.id, { expected, actual: message.session_id }, at);
        });
      }
      if (live.status === "starting" && !live.stopping && !live.authFailed) this.#transition(live, "running", {});
      return undefined;
    }
    if (message.type === "system" && message.subtype === "background_tasks_changed") {
      attempt.backgroundTasks = message.tasks.filter((t) => t.ambient !== true).map((t) => t.task_id);
      // The work ended: the CLI now runs its notification turn, whose tool calls need the input open (with it closed the
      // CLI refuses every one, live session 431). Close at that turn's result; if no turn starts, after a short grace.
      if (attempt.inputHeld && attempt.backgroundTasks.length === 0 && attempt.heldGrace === undefined) {
        attempt.heldGrace = this.#schedule(() => this.#releaseHeldInput(live, attempt, "background_done"), NOTIFICATION_TURN_GRACE_MS);
      }
      if (attempt.backgroundTasks.length > 0) this.#cancelHeldGrace(attempt);
      return undefined;
    }
    // A turn started (the background work's notification): its own result closes a held input, not the grace.
    if (attempt.inputHeld && message.type === "assistant") this.#cancelHeldGrace(attempt);
    // The context size: the newest main-loop API call's (each streamed assistant message of one call carries its usage).
    if (message.type === "assistant" && message.parent_tool_use_id === null) {
      const tokens = contextTokensOf((message.message as { usage?: unknown }).usage);
      if (tokens !== undefined) attempt.lastContextTokens = tokens;
    }
    // A compaction the CLI did on its own is recorded, so a thread that lost detail is never silent about it.
    if (message.type === "system" && message.subtype === "compact_boundary") {
      const meta = (message as { compact_metadata?: { trigger?: unknown; pre_tokens?: unknown; post_tokens?: unknown } }).compact_metadata;
      this.#recordSafely(SESSION_COMPACTED_EVENT, live.id, {
        trigger: typeof meta?.trigger === "string" ? meta.trigger : null,
        pre_tokens: typeof meta?.pre_tokens === "number" ? meta.pre_tokens : null,
        post_tokens: typeof meta?.post_tokens === "number" ? meta.post_tokens : null,
      });
      attempt.lastContextTokens = undefined;
    }
    if (message.type === "system" && message.subtype === "api_retry") {
      if (message.error_status === 401 || message.error === "authentication_failed") {
        this.#authFail(live, attempt, message.error_status, message.error);
      }
      return undefined;
    }
    if (message.type === "assistant") {
      if (message.error === "authentication_failed") this.#authFail(live, attempt, null, message.error);
      else if (message.error === undefined) {
        attempt.confirmed = true;
        this.#credentialAccepted(live, attempt);
      }
      return undefined;
    }
    if (message.type === "result") {
      attempt.lastResult = message;
      live.results += 1;
      // The session's context size at this result (the thread rollover and the thread figures read it).
      // First the newest call's own reading, at once (exact on the input side, short by that call's output: probe p19);
      // then the CLI's own count, asked now, before the input may close, and recorded when it answers (the newest wins).
      const window = contextWindowOf((message as { modelUsage?: unknown }).modelUsage, attempt.contextModel);
      if (attempt.lastContextTokens !== undefined) {
        this.#recordSafely(SESSION_CONTEXT_EVENT, live.id, { tokens: attempt.lastContextTokens, window, model: attempt.contextModel, source: "last_call" });
      }
      this.#recordCliContext(live, attempt, window);
      // A cumulative total for the SDK session: the last one replaces the one before.
      if (live.dryRun !== undefined) live.dryRun.lastModelUsage = (message as { modelUsage?: unknown }).modelUsage;
      if (message.subtype === "success" && isSuccessResult(message)) {
        // A cut-short answer is never the session's text (D266), and a later result with no words never erases earlier
        // ones: the CLI gives an empty result for background work it answers together with the next.
        if (cutShortOf(message.stop_reason) === undefined && (attempt.lastSuccessText === undefined || !isSilent(message.result))) attempt.lastSuccessText = message.result;
        this.#credentialAccepted(live, attempt);
      }
      if (attempt.inputHeld && attempt.backgroundTasks.length === 0) this.#releaseHeldInput(live, attempt, "background_done");
      // D94: only the prompt's own result closes or holds the input. Closing it at a result the CLI made on its own (a
      // resume's delivery of an earlier session's unfinished background task) left the prompt's turn with no input: the
      // CLI refused every tool call without asking the gate (live session 605, probe p20).
      if (attempt.firstResult === undefined && answersPrompt(message, attempt.promptUuid)) {
        attempt.firstResult = message;
        // A resume attempt whose first result fails is discarded (the loop retries): it closes, never holds.
        const failedResume = !attempt.confirmed && !live.stopping && !live.authFailed && !isSuccessResult(message);
        if (failedResume) {
          this.#closeInput(attempt);
          return new Error(`resume attempt failed: ${resultErrorText(message)}`);
        }
        if (attempt.closeInputOnResult) this.#closeOrHoldInput(live, attempt);
        if (!attempt.confirmed && !live.stopping && !live.authFailed) attempt.confirmed = true;
      }
    }
    return undefined;
  }

  /**
   * Ask `admission` before resume attempt `n` (n >= 2; attempt 1 was admitted
   * by `resumeSession`). Called only once the previous attempt's group is
   * gone, so a refusal, or a check that throws (fail closed), launches nothing
   * and moves the session back to `interrupted`, which stays resumable, then
   * settles. Never throws for a refusal. Returns whether it parked the session.
   */
  #parkIfRefused(live: LiveSession, ctx: ResumeContext, n: number): boolean {
    if (this.#admission === undefined) return false;
    let payload: Record<string, unknown>;
    try {
      const decision = this.#admission({
        kind: "resume",
        agent: ctx.agent,
        account: live.auth.account,
        provider: live.auth.id,
        task: ctx.taskId,
        ...playbookOf(ctx.playbook),
        session: live.id,
        ...besideRunsOf(ctx.besideRuns),
      });
      if (decision.admitted) return false;
      payload = { reason: "admission_refused", refusal: decision.reason, retry_at: decision.retryAt, attempt: n };
    } catch (err) {
      payload = { reason: "admission_error", error: errorMessage(err), attempt: n };
    }
    this.#transition(live, "interrupted", payload);
    this.#settle(live);
    return true;
  }

  #apiPortNow(): number | "unknown" | undefined {
    return this.#apiPort === undefined ? undefined : (this.#apiPort() ?? "unknown");
  }

  /** Loomwright's own work, a run or one of its commands: on a Mac it has no fence yet (D235), in Studio's Linux its project's box (D321). */
  #isRun(policy: ToolPolicy, auth: AuthProvider): boolean {
    return (policy.loomwrightScripts ?? []).length > 0 || (this.#runAuth !== undefined && auth.id === this.#runAuth.id);
  }

  #workKind(policy: ToolPolicy, auth: AuthProvider): WorkKind {
    return this.#isRun(policy, auth) || readFenceSetting(this.#store.dataDir) === "off" ? "open" : "box";
  }

  /**
   * D259: what a session is to others in its project, or a refusal (`project_busy`, asked again soon) while work of the
   * other kind is there. `same`: a session of its own conversation, whose programs are its own.
   */
  #holdProject(policy: ToolPolicy, auth: AuthProvider, cwd: string, agent: string | null, same: number | undefined): ProjectWork | undefined {
    // First: the look at what still runs goes through the starter too, and would only say "busy, ask again".
    refuseWithoutStarter(this.#store, agent ?? "A session", this.#now());
    if (this.#fence?.alone !== true || !canRunCommands(policy)) return undefined;
    const kind = this.#workKind(policy, auth);
    const mine: ProjectWork = { kind, folders: projectFolders(cwd), who: this.#isRun(policy, auth) ? "a Loomwright run or command" : (agent ?? "a session") };
    this.#refuseBusy(mine, this.#liveWork());
    // In Studio's own folder, such as a crew member's memory, there is no project to share.
    if (isInsideResolved(resolvedPath(cwd), resolvedPath(this.#store.dataDir))) return mine;
    this.#refuseBusy(mine, openRuns(this.#store));
    const left = this.#leftWork(same === undefined ? undefined : this.#conversationRootOf(same));
    if (left === undefined) throw projectBusy({ kind, folders: [], who: UNSEEN }, this.#now());
    this.#refuseBusy(mine, left);
    if (kind === "open" && this.#isRun(policy, auth) && readFenceSetting(this.#store.dataDir) !== "off" && this.#oldWorkIn(cwd)) throw projectBusy({ kind, folders: [], who: "work that was started without a box" }, this.#now());
    return mine;
  }

  /** D321: something from before the owner turned the boxes on still runs there. A run with a box wouldn't find it. */
  #oldWorkIn(cwd: string): boolean {
    try {
      return this.#projectBox?.mode(cwd) === "open";
    } catch {
      return true;
    }
  }

  #liveWork(): ProjectWork[] {
    return [...this.#live.values()].flatMap((l) => l.work ?? []);
  }

  /** What sessions other than conversation `own` left running, or `undefined` when Linux doesn't say. */
  #leftWork(own: number | undefined): ProjectWork[] | undefined {
    try {
      return this.#runningPrograms().flatMap((p): ProjectWork[] => {
        const at = p.root === own ? undefined : this.getSession(p.root);
        if (at?.cwd == null) return [];
        // What a session without a box started stays without one, also in a box of its own making.
        const unfenced = this.#store.prepare("SELECT 1 FROM events WHERE session_id = ? AND kind = ? LIMIT 1").get(p.root, SESSION_UNFENCED_EVENT) !== undefined;
        return [{ kind: unfenced ? "open" : p.kind, folders: projectFolders(at.cwd), who: `a program that session ${p.root} started` }];
      });
    } catch {
      return undefined;
    }
  }

  #refuseBusy(mine: Pick<ProjectWork, "kind" | "folders">, others: readonly ProjectWork[]): void {
    const other = inTheWay(mine, others);
    if (other !== undefined) throw projectBusy(other, this.#now());
  }

  /** Ask the `admission` check; a refusal throws before any side effect. */
  #admit(request: AdmissionRequest): void {
    if (this.#admission === undefined) return;
    const decision = this.#admission(request);
    if (decision.admitted) return;
    throw new AdmissionRefusedError(
      decision.reason,
      decision.retryAt,
      admissionRefusalMessage(request.kind, String(request.agent), request.account, decision.reason, decision.retryAt),
    );
  }

  /** Pass a piece of the reply's text to `onText`: the session's own text only, never a subagent's, and none once it is stopping. */
  #streamText(live: LiveSession, message: Extract<SDKMessage, { type: "stream_event" }>): void {
    if (live.onText === undefined || live.stopping || message.parent_tool_use_id !== null) return;
    const { event } = message;
    if (event.type === "content_block_start") live.textFresh = true;
    // Only a block that gave text: `textFresh` is still set at the end of any other.
    const whole = event.type === "content_block_stop" && !live.textFresh;
    if (!whole && (event.type !== "content_block_delta" || event.delta.type !== "text_delta" || event.delta.text === "")) return;
    try {
      if (event.type !== "content_block_delta" || event.delta.type !== "text_delta") return live.onText("", false, true);
      live.onText(event.delta.text, live.textFresh);
      live.textFresh = false;
    } catch {
      // Showing text early never breaks a session: stop showing it.
      live.onText = undefined;
    }
  }

  /** Both observers (a browsing session's output without its text, D230), each guarded on its own: one's throw never skips the other. `output: false` skips `onOutput` only. */
  #observe(live: LiveSession, message: SDKMessage, output: boolean): void {
    if (this.#onMessage !== undefined) this.#observeWith(live, message, this.#onMessage, {});
    if (output && this.#onOutput !== undefined) this.#observeWith(live, live.policy.looking === true ? withoutText(message) : message, this.#onOutput, { observer: "onOutput" });
  }

  #observeWith(
    live: LiveSession,
    message: SDKMessage,
    observer: (sessionId: number, message: SDKMessage) => void,
    label: Readonly<Record<string, string>>,
  ): void {
    try {
      observer(live.id, message);
    } catch (err) {
      try {
        this.#appendEvent("observer_error", live.id, { error: errorMessage(err), ...label }, this.#nowIso());
      } catch {
        // The store is gone; the session loop must still not break.
      }
    }
  }

  /**
   * First auth signal (AC7): close the input, abort, arm a kill after
   * `authTimeoutMs`, mark `failed:auth` and notify once. Never retried.
   */
  #authFail(live: LiveSession, attempt: Attempt, errorStatus: number | null, error: string | undefined): void {
    if (live.authFailed || live.stopping || isTerminalStatus(live.status)) return;
    live.authFailed = true;
    this.#closeInput(attempt);
    attempt.abortController.abort();
    attempt.authTimer = this.#schedule(() => {
      const killed = this.#killAttemptGroup(live, attempt);
      this.#closeQuery(attempt);
      void killed.then(() => this.#settle(live));
    }, this.#authTimeoutMs);
    const details = {
      reason: "auth_failed",
      provider: live.auth.id,
      account: live.auth.account,
      error_status: errorStatus,
      error: error ?? null,
    };
    this.#finish(live, "failed:auth", { ...details, attempt: attempt.number }, details);
    // The server refused this credential: the provider's health reads `rejected` while the Keychain holds it.
    if (attempt.credentialFingerprint !== undefined) {
      try {
        recordCredentialRejected(this.#store, live.auth.id, live.auth.account, attempt.credentialFingerprint, this.#nowIso());
      } catch {
        // The store is gone (a stopping kernel); the session's own failed:auth row and notify stand.
      }
    }
  }

  /** The first server answer on an attempt clears a recorded refusal of that same credential (it works after all). */
  #credentialAccepted(live: LiveSession, attempt: Attempt): void {
    if (attempt.credentialAccepted || live.authFailed || attempt.credentialFingerprint === undefined) return;
    attempt.credentialAccepted = true;
    try {
      clearCredentialRejected(this.#store, live.auth.id, attempt.credentialFingerprint, this.#nowIso());
    } catch {
      // The store is gone; the session loop must still not break.
    }
  }

  /**
   * After the stream ended: clean up the group, then write the terminal
   * status (`failed`/`kill_incomplete` when the group cannot be confirmed
   * gone), settle `done`.
   */
  async #conclude(live: LiveSession, attempt: Attempt, outcome: ConsumeOutcome): Promise<void> {
    if (live.stopping && live.stopPromise !== undefined) await live.stopPromise;
    let verdict: Verdict | undefined;
    if (!live.stopping && !live.authFailed) {
      const gone = conversationGoneError(attempt);
      if (gone !== undefined) {
        // The stream may end or throw after that first error result: either way the conversation is gone, before any model turn.
        verdict = { to: "failed", payload: { reason: "conversation_gone", error: gone.slice(0, MAX_RECORDED_TEXT) } };
      } else if (outcome.kind === "ended") {
        // A held input ran more turns after the first result (the background work's notification): the last one is the verdict.
        const result = attempt.closeInputOnResult && !attempt.everHeld ? attempt.firstResult : attempt.lastResult;
        if (result === undefined) verdict = { to: "failed", payload: { reason: "ended_without_result" } };
        else if (isSuccessResult(result) && cutShortOf(result.stop_reason) !== undefined) verdict = { to: "failed", payload: { reason: CUT_SHORT_REASON, stop_reason: result.stop_reason } };
        else if (isSuccessResult(result)) verdict = { to: "completed", payload: { reason: "result_success" } };
        else verdict = { to: "failed", payload: { reason: "result_error", error: resultErrorText(result).slice(0, MAX_RECORDED_TEXT) } };
      } else {
        const error = outcome.error;
        verdict = {
          to: "failed",
          payload: {
            reason: "stream_error",
            error: errorMessage(error),
            stack: errorStack(error),
            stderr: tail(attempt.stderrTail.text()),
          },
        };
      }
      // Synchronously, before any await: a stop that arrives during the
      // cleanup below finishes with this verdict instead of losing it.
      live.verdict = verdict;
    }
    // The CLI has exited or is exiting; kill whatever is left in its group
    // (background shells outlive the leader, Q5) before saying it ended.
    this.#dropHeldInput(attempt);
    await this.#reapAttemptGroup(live, attempt);
    attempt.authTimer?.();
    if (live.stopping) {
      // A stop that arrived during the cleanup writes the status itself, from `live.verdict`.
      if (live.stopPromise !== undefined) await live.stopPromise;
    } else if (verdict !== undefined) {
      this.#finishAfterKill(live, attempt, verdict.to, verdict.payload);
    }
    this.#settle(live);
  }

  /**
   * A background loop threw (for example the store failed). Never leave a
   * group running or `done` pending: kill the group, record what can still be
   * recorded, and settle once the group is gone (or the kill gave up). Never
   * rejects.
   */
  async #crash(live: LiveSession, err: unknown): Promise<void> {
    const attempt = live.attempt;
    let killed: Promise<void> = Promise.resolve();
    if (attempt !== undefined) {
      killed = this.#killAttemptGroup(live, attempt);
      this.#closeQuery(attempt);
      attempt.authTimer?.();
    }
    await killed;
    try {
      // A verdict computed before the crash is kept as `outcome`, never dropped.
      const v = live.verdict;
      this.#finishAfterKill(live, attempt, "failed", {
        reason: "kernel_error",
        error: errorMessage(err),
        ...(v === undefined ? {} : { outcome: { to: v.to, reason: v.payload["reason"] ?? null } }),
      });
    } catch {
      // The store is unusable; the in-memory status still reaches `done`.
      if (!isTerminalStatus(live.status)) live.status = "failed";
    }
    this.#settle(live);
  }

  async #stop(live: LiveSession, intent: StopIntent): Promise<SessionStatus> {
    const attempt = live.attempt;
    if (attempt !== undefined) {
      this.#closeInput(attempt);
      // Kill is immediate: no grace, and so is a turn that is replaced. Any other stop waits it out, unless a kill cuts it short.
      if (intent !== "owner_kill" && intent !== "replaced") {
        const cut = new Promise<void>((resolve) => {
          live.cutGrace = resolve;
        });
        await this.#waitFor(Promise.race([attempt.exited, cut]), this.#stopGraceMs);
        live.cutGrace = undefined;
      }
      // Not spawned yet (no pgid: a `starting` session whose spawn has not
      // reported). `live.stopping` is set, so the spawn's own `onSpawn` kills
      // its group the moment it reports (`#killLateSpawn`). Wait for that kill
      // only with a limit: until it is done, the attempt ends (its leader
      // exits or its stream ends), or `LEADER_EXIT_WAIT_MS`, whichever is
      // first, so a spawn that never reports never holds the stop.
      if (attempt.pgid === undefined) {
        await this.#waitFor(Promise.race([attempt.spawnKilled, attempt.exited, attempt.streamEnded]), LEADER_EXIT_WAIT_MS);
      }
      // One last walk of the CLI's descendants: a tool group started since the
      // last poll tick is recorded, and so killed below with the rest.
      if (this.#snapshot !== undefined) await this.#walkNow([{ live, attempt }]);
      await this.#killAttemptGroup(live, attempt);
      // Until Node reaps the killed leader it is a zombie holding the pgid.
      await this.#waitFor(attempt.exited, LEADER_EXIT_WAIT_MS);
      // A spawn that reported during the waits above, after this stop's own
      // kill found no pgid, is being killed by `onSpawn` (`#killLateSpawn`),
      // and its kill exiting the leader ends the wait above early. Join that
      // kill before deciding the status, so `groupGone`/`toolGroupsDone` are
      // its result, not its starting state. Bounded like the kill above (its
      // deadline); everything from here to the terminal write is synchronous.
      if (attempt.killing !== undefined) await attempt.killing;
      this.#closeQuery(attempt);
      attempt.authTimer?.();
    }
    // A group (the CLI's or a recorded tool group) that outlived the kill is
    // not "stopped": `failed` (`kill_incomplete`).
    // A stream that had already ended keeps its computed outcome: the stop only
    // raced the cleanup of a session that was no longer running. A shutdown
    // ends a running session `interrupted` (non-terminal, resumable): `stopping`
    // is set, so the session's own background path writes nothing after this.
    // An owner's kill that cut the grace short changed the intent (`#stopLive`).
    const ended = live.stopIntent ?? intent;
    const verdict = live.verdict;
    if (verdict !== undefined) this.#finishAfterKill(live, attempt, verdict.to, { ...verdict.payload, stop_requested_after_end: true });
    else if (ended === "shutdown") this.#finishAfterKill(live, attempt, "interrupted", { reason: "kernel_shutdown" });
    else this.#finishAfterKill(live, attempt, "stopped", { reason: STOPPED_REASON[ended] });
    this.#settle(live);
    return live.status;
  }

  // ---- process groups ------------------------------------------------------

  /** Wait (bounded) for the leader to exit, kill the group until gone, wait again (bounded). */
  async #reapAttemptGroup(live: LiveSession, attempt: Attempt): Promise<void> {
    if (attempt.pgid === undefined) return;
    await this.#waitFor(attempt.exited, LEADER_EXIT_WAIT_MS);
    await this.#killAttemptGroup(live, attempt);
    await this.#waitFor(attempt.exited, LEADER_EXIT_WAIT_MS);
  }

  /**
   * Kill the attempt's group until it is gone (`killGroupUntilGone`; one
   * SIGKILL can miss a child forked during it), then every process group the
   * session's tools started (`session_groups`, H08), each after its ownership
   * check (`#killRecordedGroups`). The first SIGKILL is sent synchronously.
   * Concurrent callers share one run; once the CLI's group is gone it is never
   * signalled again, and a run that gave up at the deadline
   * (`session_kill_incomplete`) is retried by the next caller, as is a tool
   * group not yet settled. A failure is recorded (`session_kill_error`), never
   * thrown: the promise never rejects.
   */
  #killAttemptGroup(live: LiveSession, attempt: Attempt): Promise<void> {
    const pgid = attempt.pgid;
    if (pgid === undefined || (attempt.groupGone && attempt.toolGroupsDone)) return Promise.resolve();
    if (attempt.killing !== undefined) return attempt.killing;
    const run = async (): Promise<void> => {
      if (!attempt.groupGone) await this.#killCliGroup(live, attempt, pgid);
      // A snapshot taken before the kill may still record a group: let it land first.
      if (this.#pollInFlight !== undefined) await this.#pollInFlight;
      attempt.toolGroupsDone = await this.#killRecordedGroups(live.id);
    };
    const killing = run().finally(() => {
      if (attempt.killing === killing) attempt.killing = undefined;
    });
    attempt.killing = killing;
    return killing;
  }

  /** The CLI's own group: kill until gone, or record and flag (`kill_incomplete_at`) why not. Never rejects. */
  async #killCliGroup(live: LiveSession, attempt: Attempt, pgid: number): Promise<void> {
    try {
      if (await this.#killUntilGone(pgid)) {
        attempt.groupGone = true;
        // A retry confirmed the group gone: the reaper need not retry it.
        if (attempt.killFlagged) this.#flagKillIncomplete(live.id, pgid, false);
        return;
      }
      this.#recordKillIncomplete(live.id, pgid);
    } catch (err) {
      this.#recordSafely("session_kill_error", live.id, { pgid, error: errorMessage(err), code: errnoCode(err) ?? null });
    }
    attempt.killFlagged = true;
    this.#flagKillIncomplete(live.id, pgid, true);
  }

  /** `killGroupUntilGone` over the injected primitives, sleeping through the injected scheduler. */
  #killUntilGone(pgid: number): Promise<boolean> {
    return killGroupUntilGone(pgid, {
      kill: this.#killGroup,
      isAlive: this.#isGroupAlive,
      sleep: (ms) =>
        new Promise<void>((resolve) => {
          this.#schedule(resolve, ms);
        }),
    });
  }

  #recordKillIncomplete(sessionId: number, pgid: number): void {
    this.#recordSafely("session_kill_incomplete", sessionId, { pgid, deadline_ms: KILL_GROUP_DEADLINE_MS });
  }

  /**
   * Set (or clear) `kill_incomplete_at` for the row's recorded group `pgid`:
   * set, every later `reapOrphans` retries the kill even once the row is
   * terminal. Only while the row still records that pgid. Never throws.
   */
  #flagKillIncomplete(sessionId: number, pgid: number, flagged: boolean): void {
    try {
      const at = this.#nowIso();
      this.#store
        .prepare("UPDATE sessions SET kill_incomplete_at = ?, updated_at = ? WHERE id = ? AND pgid = ?")
        .run(flagged ? at : null, at, sessionId, pgid);
    } catch {
      // The store is gone; nothing more can be done.
    }
  }

  // ---- tool process groups (H08) -------------------------------------------
  //
  // The CLI's tools (the Bash tool above all) run their commands in a new
  // session and process group, outside the CLI's own group, so `kill(-pgid)`
  // of the CLI's group leaves them running. While a CLI runs, one manager-wide
  // poll walks every running CLI's descendants in a `ps -A` snapshot and
  // records each new group in `session_groups` with its leader's identity;
  // every kill of a session's CLI group then kills those groups too, each only
  // while its leader still has the recorded executable and start time.

  /** Schedule the next poll tick unless one is pending or in flight, or no CLI runs. */
  #ensurePoll(): void {
    if (this.#snapshot === undefined || this.#pollTimer !== undefined || this.#pollInFlight !== undefined) return;
    if (this.#pollTargets().length === 0) return;
    this.#pollTimer = this.#schedule(() => {
      this.#pollTimer = undefined;
      void this.#pollTick();
    }, TOOL_GROUP_POLL_MS);
  }

  async #pollTick(): Promise<void> {
    const targets = this.#pollTargets();
    // No CLI runs: the poll stops until the next spawn starts it again.
    if (targets.length === 0) return;
    await this.#walkNow(targets);
    this.#ensurePoll();
  }

  /** Every live session's current attempt whose CLI has not exited and whose groups no kill has started on. */
  #pollTargets(): { readonly live: LiveSession; readonly attempt: Attempt }[] {
    const targets: { live: LiveSession; attempt: Attempt }[] = [];
    for (const live of this.#live.values()) {
      const attempt = live.attempt;
      if (attempt === undefined || attempt.pgid === undefined || attempt.leaderExited) continue;
      if (attempt.killing !== undefined || attempt.groupGone) continue;
      targets.push({ live, attempt });
    }
    return targets;
  }

  /** Walk `targets` in one fresh snapshot, after any walk in flight (one at a time). Never rejects. */
  async #walkNow(targets: readonly { readonly live: LiveSession; readonly attempt: Attempt }[]): Promise<void> {
    while (this.#pollInFlight !== undefined) await this.#pollInFlight;
    const run = this.#walkLive(targets);
    this.#pollInFlight = run;
    try {
      await run;
    } finally {
      if (this.#pollInFlight === run) this.#pollInFlight = undefined;
    }
  }

  /**
   * Record the new descendant groups of each running CLI in one snapshot. A
   * CLI is walked only when Node had not reaped it when the snapshot began
   * (its pid could not have been reused yet), and only while the snapshot's
   * process at that pid has the start time the row recorded (when it is
   * recorded yet). A failed snapshot records nothing. Never rejects.
   */
  async #walkLive(targets: readonly { readonly live: LiveSession; readonly attempt: Attempt }[]): Promise<void> {
    const snapshot = this.#snapshot;
    const ready = targets.filter((t) => !t.attempt.leaderExited && t.attempt.pgid !== undefined);
    if (snapshot === undefined || ready.length === 0) return;
    let table: ProcessTable;
    try {
      table = await snapshot();
    } catch {
      // `ps` failed: nothing is recorded this tick; the next tick tries again.
      return;
    }
    for (const { live, attempt } of ready) {
      const pgid = attempt.pgid as number;
      const leader = table.find((p) => p.pid === pgid);
      if (leader === undefined || !this.#matchesRecordedStart(live.id, pgid, leader)) continue;
      this.#recordGroups(live.id, descendantGroups(table, pgid));
    }
  }

  /** The snapshot's `leader` has the start time the row recorded for `pgid`, or none is recorded yet. Fails closed on a store error. */
  #matchesRecordedStart(sessionId: number, pgid: number, leader: ProcessEntry): boolean {
    try {
      const row = this.#store
        .prepare<[number, number], { leader_started_at: string | null }>("SELECT leader_started_at FROM sessions WHERE id = ? AND pgid = ?")
        .get(sessionId, pgid);
      if (row === undefined) return false;
      if (row.leader_started_at === null) return true;
      const recordedMs = Date.parse(row.leader_started_at);
      return Number.isFinite(recordedMs) && Math.abs(leader.startedAtMs - recordedMs) <= LEADER_START_TOLERANCE_MS;
    } catch {
      return false;
    }
  }

  /**
   * B3: before the reaper kills an orphan's CLI (already proven the session's
   * by `#checkGroup`), walk its descendants in one snapshot and record any new
   * group. Only when the snapshot's process at `pgid` is still that CLI (basename
   * `claude`, the recorded start time); a leaderless CLI group has nothing to
   * walk from. A failed snapshot records nothing. Never rejects.
   */
  async #walkOrphan(sessionId: number, pgid: number, recordedStart: string | null): Promise<void> {
    const snapshot = this.#snapshot;
    if (snapshot === undefined) return;
    let table: ProcessTable;
    try {
      table = await snapshot();
    } catch {
      return;
    }
    const leader = table.find((p) => p.pid === pgid);
    const recordedMs = recordedStart === null ? Number.NaN : Date.parse(recordedStart);
    if (leader === undefined || !LEADER_BASENAMES.includes(leaderBasename(leader.command)) || !Number.isFinite(recordedMs)) return;
    if (Math.abs(leader.startedAtMs - recordedMs) > LEADER_START_TOLERANCE_MS) return;
    this.#recordGroups(sessionId, descendantGroups(table, pgid));
  }

  /**
   * Record each group not seen before (`session_group_recorded`), in one
   * transaction, committed before the next poll. A group seen again whose
   * leader has since exec'd another program (same pid and start time) gets its
   * new executable: the walk just proved it the session's, and the kill's
   * ownership check compares the executable as last seen. Never throws.
   */
  #recordGroups(sessionId: number, groups: readonly ProcessEntry[]): void {
    if (groups.length === 0) return;
    try {
      const at = this.#nowIso();
      const find = this.#store.prepare<[number, number, string], { leader_command: string; resolved_at: string | null }>(
        "SELECT leader_command, resolved_at FROM session_groups WHERE session_id = ? AND pgid = ? AND leader_started_at = ?",
      );
      this.#store.transaction(() => {
        for (const g of groups) {
          const startedAt = new Date(g.startedAtMs).toISOString();
          const existing = find.get(sessionId, g.pgid, startedAt);
          const payload = { pgid: g.pgid, command: g.command, leader_started_at: startedAt };
          if (existing === undefined) {
            this.#store
              .prepare(
                `INSERT INTO session_groups (session_id, pgid, leader_command, leader_started_at, first_seen)
                 VALUES (?, ?, ?, ?, ?)`,
              )
              .run(sessionId, g.pgid, g.command, startedAt, at);
            this.#appendEvent("session_group_recorded", sessionId, payload, at);
          } else if (existing.resolved_at === null && existing.leader_command !== g.command) {
            this.#store
              .prepare("UPDATE session_groups SET leader_command = ? WHERE session_id = ? AND pgid = ? AND leader_started_at = ?")
              .run(g.command, sessionId, g.pgid, startedAt);
            this.#appendEvent("session_group_command_changed", sessionId, { ...payload, previous: existing.leader_command }, at);
          }
        }
      });
    } catch {
      // The store is gone; the next tick (or the reaper's walk) records it.
    }
  }

  /**
   * Kill every unsettled recorded group of `sessionId` (B2), each only after
   * its ownership check (`#killRecordedGroup`). An `abandoned` session's groups
   * are never signalled. Resolves whether every recorded group is now settled
   * (confirmed gone or proven not the session's). Never rejects.
   */
  async #killRecordedGroups(sessionId: number): Promise<boolean> {
    let groups: RecordedGroup[];
    try {
      const status = this.#store.prepare<[number], string>("SELECT status FROM sessions WHERE id = ?").pluck().get(sessionId);
      if (status === "abandoned") return true;
      groups = this.#store
        .prepare<[number], RecordedGroup>(
          `SELECT pgid, leader_command, leader_started_at FROM session_groups
            WHERE session_id = ? AND resolved_at IS NULL ORDER BY first_seen, pgid`,
        )
        .all(sessionId);
    } catch {
      return false;
    }
    let settled = true;
    for (const g of groups) {
      if (!(await this.#killRecordedGroup(sessionId, g))) settled = false;
    }
    return settled;
  }

  /**
   * One recorded group: signalled ONLY while `readGroupLeader(pgid)` shows its
   * leader with the recorded executable (exact `comm`; both sides are read on
   * the same host) and start time (within `LEADER_START_TOLERANCE_MS`).
   * Otherwise it is skipped (`session_group_skipped` with `reason`) and never
   * signalled: another executable or start time is a reused pgid; an absent
   * leader (`leader_gone`) leaves nothing that proves the pgid is still this
   * group, even when members of it live on; a failed `ps` (`ps_failed`) proves
   * nothing either way and keeps the group flagged. A kill that confirms the
   * group gone settles it (`session_group_killed`); one that gives up
   * (`session_group_kill_incomplete`) or errors (`session_group_kill_error`)
   * flags it for the next reap. Resolves whether the group is settled.
   */
  async #killRecordedGroup(sessionId: number, g: RecordedGroup): Promise<boolean> {
    const base = { pgid: g.pgid, command: g.leader_command, leader_started_at: g.leader_started_at };
    if (!isValidPgid(g.pgid)) return this.#skipGroup(sessionId, g, base, "no_pgid");
    let leader: GroupLeader;
    try {
      if (!this.#isGroupAlive(g.pgid)) return this.#skipGroup(sessionId, g, base, "group_gone");
      leader = this.#readLeader(g.pgid);
    } catch (err) {
      return this.#skipGroup(sessionId, g, { ...base, error: errorMessage(err) }, "ps_failed");
    }
    const mismatch = recordedGroupMismatch(g, leader);
    if (mismatch !== undefined) return this.#skipGroup(sessionId, g, base, mismatch);
    try {
      if (await this.#killUntilGone(g.pgid)) {
        this.#settleGroup(sessionId, g, "session_group_killed", base, "killed");
        return true;
      }
      this.#settleGroup(sessionId, g, "session_group_kill_incomplete", { ...base, deadline_ms: KILL_GROUP_DEADLINE_MS }, undefined);
    } catch (err) {
      this.#settleGroup(sessionId, g, "session_group_kill_error", { ...base, error: errorMessage(err), code: errnoCode(err) ?? null }, undefined);
    }
    return false;
  }

  #skipGroup(sessionId: number, g: RecordedGroup, payload: Record<string, unknown>, reason: GroupSkipReason): boolean {
    const resolution = reason === "ps_failed" ? undefined : reason;
    this.#settleGroup(sessionId, g, "session_group_skipped", { ...payload, reason }, resolution);
    return resolution !== undefined;
  }

  /**
   * Append `kind` and, in the same transaction, settle the group
   * (`resolution`: never examined again, its flag cleared) or flag it
   * (`undefined`: `kill_incomplete_at`, retried by the next reap). Never throws.
   */
  #settleGroup(sessionId: number, g: RecordedGroup, kind: string, payload: Record<string, unknown>, resolution: string | undefined): void {
    try {
      const at = this.#nowIso();
      this.#store.transaction(() => {
        this.#appendEvent(kind, sessionId, payload, at);
        if (resolution === undefined) {
          this.#store
            .prepare("UPDATE session_groups SET kill_incomplete_at = ? WHERE session_id = ? AND pgid = ? AND leader_started_at = ?")
            .run(at, sessionId, g.pgid, g.leader_started_at);
        } else {
          this.#store
            .prepare(
              `UPDATE session_groups SET resolved_at = ?, resolution = ?, kill_incomplete_at = NULL
                WHERE session_id = ? AND pgid = ? AND leader_started_at = ?`,
            )
            .run(at, resolution, sessionId, g.pgid, g.leader_started_at);
        }
      });
    } catch {
      // The store is gone; nothing more can be done.
    }
  }

  /**
   * D238: the gate reads plain `/…` paths, so a session whose folder, Studio's data folder or home folder is written any
   * other way, or is on a Windows drive (`/mnt/c`, through a link too), is refused before admission, auth or any spawn.
   * One `session_refused` event, then `SessionError("folder_unreadable")`. A fixed safety check, never a setting.
   */
  #refuseUnreadableFolders(cwd: string, sessionId: number | null): void {
    for (const [what, folder] of [["The session's folder", cwd], ["Studio's data folder", this.#store.dataDir], ["The home folder", this.#homeDir]] as const) {
      const why = unreadableFolder(folder) ?? unreadableFolder(resolvedPath(folder));
      if (why === undefined) continue;
      this.#recordSafely("session_refused", sessionId, { reason: "folder_unreadable", cwd, folder });
      throw new SessionError("folder_unreadable", `${what}, ${folder}, can't be used: ${why} (D238)`);
    }
  }

  /**
   * D31: a `cwd` inside a protected folder (`isProtectedPath`, after symlink
   * resolution) is refused before admission, auth or any spawn. Appends one
   * `session_refused` event (`session_id` null for a start, the session's id
   * for a resume) and throws `SessionError("protected_cwd")`. A fixed safety
   * check, never a playbook setting.
   */
  #refuseProtectedCwd(cwd: string, sessionId: number | null): void {
    if (!isProtectedPath(cwd, this.#homeDir)) return;
    this.#recordSafely("session_refused", sessionId, { reason: "protected_cwd", cwd });
    throw new SessionError(
      "protected_cwd",
      `cwd ${cwd} is inside a macOS-protected folder (${protectedLocationsText()}); agents work only on repos outside them (D31)`,
    );
  }

  /**
   * A resume runs only in the folder its session started in: `cwd`, resolved
   * as the start resolved it (`resolvedPath`), must equal the row's recorded
   * `sessions.cwd`. Otherwise appends one `session_refused` event
   * `{reason: "cwd_changed", cwd, recorded_cwd}` with the session's id and
   * throws `SessionError("cwd_changed")` naming both paths, before Loomwright,
   * admission, auth or any spawn, the row unchanged. A row with no recorded
   * cwd (from before migration 15) is not compared: it resumes as before. The
   * SDK still gets `cwd` as given.
   */
  /**
   * The row a continuation (`StartSessionParams.continueFrom`) resumes the SDK
   * conversation of, once it qualifies; else a `SessionError` before Loomwright,
   * admission or any row: `invalid_params` (not a positive integer),
   * `not_found`, `not_resumable` (another agent, or a `#continuationBlocker`:
   * no SDK session id, running in this kernel, not ended, a kill left
   * incomplete, or another session on the same SDK conversation) or
   * `cwd_changed` (`#refuseChangedCwd`, which logs its `session_refused` event
   * with that row's id). When the start then awaits a GitHub token mint, the
   * blocker check is run again after it (`#recheckContinuable`): this one is
   * only as current as the next await. `resumeSession`'s own refusal of rows
   * that are not `interrupted`/`orphaned` is unchanged: a continuation is a
   * NEW row, admitted as a start.
   */
  #continuableRow(params: StartSessionParams): SessionRow {
    const fromId = params.continueFrom;
    if (typeof fromId !== "number" || !Number.isSafeInteger(fromId) || fromId < 1) throw new SessionError("invalid_params", "continueFrom must be a positive integer session id");
    const row = this.getSession(fromId);
    if (row === undefined) throw new SessionError("not_found", `no session ${fromId}`);
    if (row.agent !== params.agent) throw new SessionError("not_resumable", `session ${fromId} is ${String(row.agent)}'s, not ${params.agent}'s`);
    const blocker = this.#continuationBlocker(row);
    if (blocker !== undefined) throw new SessionError("not_resumable", blocker);
    this.#refuseChangedCwd(params.cwd, row);
    return row;
  }

  /**
   * Why `row` cannot be continued right now, or `undefined` when it can: it
   * has no SDK session id; it is live, not ended with a continuable status, or
   * a kill was left incomplete (its CLI may still write that conversation); or
   * another session on the same SDK conversation is still running in this
   * kernel, or its row is live, resumable or has a kill left incomplete (one
   * CLI per conversation). Read synchronously, so it is true until the next
   * await: `#continuableRow` asks it before the mint, `#recheckContinuable`
   * after.
   */
  #continuationBlocker(row: SessionRow): string | undefined {
    if (!isNonEmptyString(row.sdk_session_id)) return `session ${row.id} has no SDK session id`;
    if (this.#live.has(row.id) || !isContinuableStatus(row.status) || row.kill_incomplete_at !== null) {
      return `session ${row.id} is ${row.status}${row.kill_incomplete_at === null ? "" : " with a kill left incomplete"}; a continuation needs an ended session`;
    }
    // One CLI per SDK conversation: another session on it that this kernel still runs, or a row that is live, resumable or may have a live group, refuses.
    const sdk = row.sdk_session_id;
    const inUse =
      [...this.#live.values()].some((l) => l.sdkSessionId === sdk) ||
      this.#store.prepare<[string], number>("SELECT count(*) FROM sessions WHERE sdk_session_id = ? AND (status IN ('starting', 'running', 'interrupted', 'orphaned') OR kill_incomplete_at IS NOT NULL)").pluck().get(sdk) !== 0;
    if (inUse) return `session ${row.id}'s SDK conversation is in use by another session`;
    return undefined;
  }

  /**
   * After the token mint's await in a continuation (`#recheckResumable`'s
   * counterpart): the earlier row, read again, must still be the ended row
   * `#continuableRow` accepted (same SDK session id, no blocker: in
   * particular no other session claimed its conversation meanwhile), else
   * `not_resumable`. Synchronous with the row insert that follows, so two
   * continuations of one conversation whose mints overlap cannot both insert.
   */
  #recheckContinuable(read: SessionRow): void {
    const now = this.getSession(read.id);
    const blocker = now === undefined || now.sdk_session_id !== read.sdk_session_id ? "it is gone or its SDK session id changed" : this.#continuationBlocker(now);
    if (blocker !== undefined) throw new SessionError("not_resumable", `session ${read.id} changed while its GitHub token was being minted: ${blocker}`);
  }

  #refuseChangedCwd(cwd: string, row: SessionRow): void {
    const recorded = row.cwd;
    if (recorded === null) return;
    const resolved = resolvedPath(cwd);
    if (resolved === recorded) return;
    this.#recordSafely("session_refused", row.id, { reason: "cwd_changed", cwd, recorded_cwd: recorded });
    throw new SessionError(
      "cwd_changed",
      `session ${row.id} ran in ${recorded} and resumes only there; cwd ${cwd} resolves to ${resolved}`,
    );
  }

  /**
   * D32: a Loomwright the session cannot run with is refused before any row
   * or spawn, like `protected_cwd` (before admission and auth too, except the
   * host-switch check against the auth-built env): one `session_refused` event
   * (`session_id` null for a start, the session's id for a resume) with
   * `{reason: <SessionError code>, detail: <adapter reason>, path}`, then the
   * `LoomwrightSessionError` is thrown.
   */
  #refuseLoomwright(err: LoomwrightSessionError, sessionId: number | null): never {
    this.#recordSafely("session_refused", sessionId, { reason: err.code, detail: err.detail, path: err.path });
    throw err;
  }

  /** `fn`'s answer (the session's Loomwright, or its admitted script paths), or the refusal (`#refuseLoomwright`) of the `LoomwrightSessionError` it threw. */
  #refusingLoomwright<T>(sessionId: number | null, fn: () => T): T {
    try {
      return fn();
    } catch (err) {
      if (err instanceof LoomwrightSessionError) this.#refuseLoomwright(err, sessionId);
      throw err;
    }
  }

  /**
   * Create (mode 0700) and return session `id`'s host-mode state dir: `<dataDir>/loomwright-state/session-<root>`, where
   * `<root>` is the first session row on `id`'s SDK conversation (28i). A fresh session is its own root; a continuation
   * and a resume share the dir of the conversation's first session, because Loomwright keeps a run's host-mode state
   * there (`state.md` with the Supervisor's session and branch, its logs, the FINALIZE gate file) and the run goes on
   * in the same conversation. Seen live 2026-12-03: approval 73's continuation (session 284 of session 283's
   * conversation) got an empty dir, so Loomwright's publish guard read the repo's seed `state.md` (branch `main`) and
   * denied the Supervisor's approved push (`automate_run_unrun`). One CLI per conversation (`#continuableRow`) keeps
   * two live sessions off one dir.
   */
  #makeLoomwrightStateDir(id: number): string {
    const dir = join(this.#store.dataDir, LOOMWRIGHT_STATE_DIR, `session-${this.#conversationRootOf(id)}`);
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    return dir;
  }

  /** The first session row on `id`'s SDK conversation (`id` itself when it has no SDK session id or is the first). */
  #conversationRootOf(id: number): number {
    const row = this.#store
      .prepare<[number], { root: number | null }>(
        "SELECT MIN(o.id) AS root FROM sessions s JOIN sessions o ON o.sdk_session_id = s.sdk_session_id WHERE s.id = ? AND s.sdk_session_id IS NOT NULL",
      )
      .get(id);
    const root = row?.root;
    return typeof root === "number" && Number.isSafeInteger(root) && root > 0 && root <= id ? root : id;
  }

  /** Append an event; a store failure is swallowed (nothing more can be done). */
  /**
   * Ask the CLI for its own count of the conversation's context and record it as `session_context` (`source: "cli"`)
   * when it answers, unless a newer result has come meanwhile (that result's own readings are newer). Never awaited and never throws: a CLI that has exited, a fake without the call, or an odd answer
   * records nothing (the per-call reading stands).
   */
  #recordCliContext(live: LiveSession, attempt: Attempt, window: number | null): void {
    const ask = attempt.query?.getContextUsage;
    if (ask === undefined) return;
    const asked = live.results;
    let pending: Promise<{ readonly totalTokens: number; readonly rawMaxTokens: number }>;
    try {
      pending = ask.call(attempt.query);
    } catch {
      return;
    }
    void pending.then(
      (usage) => {
        // A later result of this session came first (this attempt's, or a resumed attempt's): its reading is newer,
        // so this answer is stale (PR #451 review).
        if (live.results !== asked) return;
        const tokens = usage.totalTokens;
        if (typeof tokens !== "number" || !Number.isFinite(tokens) || tokens <= 0) return;
        const raw = usage.rawMaxTokens;
        const max = typeof raw === "number" && Number.isFinite(raw) && raw > 0 ? raw : window;
        this.#recordSafely(SESSION_CONTEXT_EVENT, live.id, { tokens, window: max, model: attempt.contextModel, source: "cli" });
      },
      () => {
        // The CLI exited first, or refused: the per-call reading stands.
      },
    );
  }

  #recordSafely(kind: string, sessionId: number | null, payload: Record<string, unknown>): void {
    try {
      this.#appendEvent(kind, sessionId, payload, this.#nowIso());
    } catch {
      // Nothing more can be done.
    }
  }

  /**
   * Write the leader's start time once the async probe resolves, only while
   * the row still records `pgid` (a later attempt's group is never paired
   * with this leader). A failed, timed-out or `absent` probe leaves it null.
   * Never rejects: a store closed meanwhile is swallowed.
   */
  async #recordLeaderStart(sessionId: number, pgid: number): Promise<void> {
    try {
      const leader = await this.#readLeaderAsync(pgid);
      if (leader.status !== "present") return;
      const startedAt = new Date(leader.startedAtMs).toISOString();
      this.#store
        .prepare("UPDATE sessions SET leader_started_at = ?, updated_at = ? WHERE id = ? AND pgid = ?")
        .run(startedAt, this.#nowIso(), sessionId, pgid);
    } catch {
      // `ps` failed, or the store is gone: the start time stays null.
    }
  }

  #closeQuery(attempt: Attempt): void {
    try {
      attempt.query?.close();
    } catch {
      // Already closed.
    }
  }

  /** Resolves `true` when `promise` settles first, `false` after `ms`. */
  #waitFor(promise: Promise<void>, ms: number): Promise<boolean> {
    return new Promise((resolve) => {
      let finished = false;
      const cancel = this.#schedule(() => {
        if (finished) return;
        finished = true;
        resolve(false);
      }, ms);
      void promise.then(() => {
        if (finished) return;
        finished = true;
        cancel();
        resolve(true);
      });
    });
  }

  // ---- the owner's questions (28o) ------------------------------------------

  /**
   * The kernel's `canUseTool` for a session whose policy allows `AskUserQuestion` (`live.admitted`). The SDK gives a
   * session that tool only when the host supplies this callback (probed 2026-12-06, SDK 0.3.284), and calls it for an
   * `AskUserQuestion` call after the `PreToolUse` gate allowed it. It never widens the gate: a call whose tool use id
   * the gate did not record as allowed is denied `kernel_gate_error`; any other allowed call passes unchanged.
   *
   * An `AskUserQuestion` call the gate admitted as an owner question is held as one pending approval
   * (`questionPayload`, source `rail`, `ALWAYS_HELD_TOOLS` so no standing grant answers it) and the call waits, reading
   * the approval every `#questionPollMs`, until the owner decides it or the session's signal aborts:
   * - approved: the owner's answers (`ownerAnswersOf`) go back as the tool's `answers` (`answeredInput`), after
   *   `questionAnswered` (S1: a card that mirrors a lane's question is delivered to that lane first), whose line is
   *   added to the answer's note (`withKernelNote`);
   * - denied by the owner: the call is denied with `DECLINED_TEXT`;
   * - withdrawn by the kernel, aborted (Stop, Kill) or unreadable: the call is denied with `WITHDRAWN_TEXT`, and an
   *   abort withdraws the card itself (`#settle` and a kernel start withdraw any left).
   * A question whose shape the SDK accepted but this check refuses is denied with the reason, never held.
   * No decision message is queued for it (`decideApproval`): the answer reaches the call here.
   */
  #canUseTool(live: LiveSession): CanUseTool {
    return async (toolName, input, options) => {
      const id = options.toolUseID;
      const admitted = live.admitted;
      if (admitted === undefined || !admitted.allowed.has(id)) return { behavior: "deny", message: "kernel_gate_error" };
      admitted.allowed.delete(id);
      if (!admitted.questions.delete(id)) return { behavior: "allow", updatedInput: input };
      if (toolName !== OWNER_QUESTION_TOOL) return { behavior: "deny", message: "kernel_gate_error" };
      const read = parseOwnerQuestions(input);
      if ("error" in read) return { behavior: "deny", message: `This question can't be shown to the owner: ${read.error}. Ask it again within those limits.` };
      let approvalId: number;
      try {
        // D132: a question that relays a lane's question offers that lane question's labels, the ones Loomwright takes.
        // D140: a held lane's question is read from the inbox (the kernel records none while the coordinator re-gates it).
        let scopes: readonly HeldScope[] = [];
        try {
          // Only a session that coordinates an open linked run reads an inbox (and waits for it).
          const reading = this.#heldScopesOf?.(live.id);
          if (reading !== undefined) scopes = await reading;
        } catch {
          // No inbox read: the kernel's own records only.
        }
        const at = this.#now();
        let held: { readonly questions: readonly OwnerQuestion[]; readonly relabeled: readonly Relabeled[]; readonly relays: readonly RelayTarget[] } = { questions: read.questions, relabeled: [], relays: [] };
        try {
          held = relabelLaneCopies(this.#store, live.id, read.questions, at, scopes);
        } catch {
          // A read that fails holds the question as asked, as before D132.
        }
        approvalId = this.#store.transaction(() => {
          const id = requestApproval(
            this.#store,
            {
              agent: this.getSession(live.id)?.agent ?? null, sessionId: live.id, action: questionAction(held.questions), payload: questionPayload(held.questions), source: "rail", fold: (cardId) => laneCardOfTwin(this.#store, cardId),
              // D140: a card the Manager answers in auto mode notifies the owner only if it is still pending after the deferral.
              ...(managerAnswersInAutoMode(this.#store, live.id) ? { noticeAfter: new Date(at.getTime() + QUESTION_NOTICE_DEFER_MS) } : {}),
            },
            at,
          ).id;
          if (held.relabeled.length > 0) this.#appendEvent(OWNER_QUESTION_RELABELED_EVENT, live.id, { approval_id: id, relabeled: held.relabeled }, at.toISOString());
          if (held.relays.length > 0) this.#appendEvent(OWNER_QUESTION_RELAYS_EVENT, live.id, { approval_id: id, questions: held.questions.length, relays: held.relays }, at.toISOString());
          return id;
        });
      } catch {
        return { behavior: "deny", message: "kernel_gate_error" };
      }
      for (;;) {
        if (options.signal.aborted || live.stopping || isTerminalStatus(live.status)) {
          try {
            withdrawOwnerQuestions(this.#store, live.id, "session_ended", this.#nowIso());
          } catch {
            // A kernel start withdraws it.
          }
          return { behavior: "deny", message: WITHDRAWN_TEXT };
        }
        let row;
        try {
          row = getApproval(this.#store, approvalId);
        } catch {
          return { behavior: "deny", message: WITHDRAWN_TEXT };
        }
        if (row === undefined) return { behavior: "deny", message: WITHDRAWN_TEXT };
        if (row.status === "approved") {
          const answers = ownerAnswersOf(this.#store, approvalId);
          if (answers === undefined) return { behavior: "deny", message: WITHDRAWN_TEXT };
          // S1: a card that mirrors a lane's question reaches that lane first; the session is told it was delivered.
          // A stop ends the wait at once (Loomwright's lane-answer may take up to 120 s): the delivery goes on and
          // records its own outcome, and the stopping session gets the owner's answer without the kernel's line.
          let settled = false;
          const delivery = Promise.resolve()
            .then(() => this.#questionAnswered?.(live.id, approvalId))
            .catch(() => undefined)
            .finally(() => {
              settled = true;
            });
          // A real timer and the abort event, never the injected sleep: a sleep that returns at once would spin this
          // watcher on microtasks and starve the delivery's own subprocess I/O.
          let timer: ReturnType<typeof setTimeout> | undefined;
          const stopped = new Promise<undefined>((resolve) => {
            const check = (): void => {
              if (settled || options.signal.aborted || live.stopping || isTerminalStatus(live.status)) resolve(undefined);
              else timer = setTimeout(check, Math.max(this.#questionPollMs, 50));
            };
            options.signal.addEventListener("abort", () => resolve(undefined), { once: true });
            check();
          });
          const kernelNote = await Promise.race([delivery, stopped]);
          clearTimeout(timer);
          return { behavior: "allow", updatedInput: answeredInput(input, withKernelNote(read.questions, answers, kernelNote)) };
        }
        if (row.status === "denied") {
          if (row.decided_by === "owner") return { behavior: "deny", message: DECLINED_TEXT };
          // D132: a card withdrawn because the lane question it relays settled says so, with the lane's answer.
          let relay: string | undefined;
          try {
            relay = relayWithdrawText(this.#store, approvalId);
          } catch {
            relay = undefined;
          }
          return { behavior: "deny", message: relay ?? WITHDRAWN_TEXT };
        }
        await this.#sleep(this.#questionPollMs);
      }
    };
  }

  // ---- the tool gate (AC3) -------------------------------------------------

  /**
   * The kernel's `PreToolUse` hook callback for one session. Decides from the
   * session's frozen policy, then, for a call the policy allowed, applies the
   * fixed rail (`classifyToolCall`): a protected kernel path is denied
   * (`protected_kernel_path`), a merge is denied (`merge_blocked`), a Bash
   * command the rail will not read is denied (`bash_shell_metacharacter`,
   * `bash_command_too_large`), and a call
   * in the outward set runs only on an unused one-shot grant for exactly its
   * payload (`approval_granted`, consumed now) or is held as a new pending
   * approval and denied (`approval_required`, the hook's reason naming the
   * approval id, and any older pending approval its hold withdrew:
   * `withdrawnNote`, phase 8 item 19b). Records one `tool_decision` event per call (for an outward
   * call, in the same transaction as the grant's use or the new approval),
   * and fails closed: any exception (including failing to create the
   * approval, consume the grant or record an allow) denies with
   * `kernel_gate_error`. The hook runs for read-only commands too, which
   * `canUseTool` skips (Q5; probed 2026-10-02).
   *
   * A dry-run session (`live.dryRun`) narrows this, never widens it: after
   * the policy and the rail answered, `classifyDryRunCall` lets only a
   * read-only call run, and denies every other call they would let through
   * (an outward one included) with reason `dry_run`, recording it as a
   * would-do entry. Such a call never reaches the outward path below, so no
   * approval is written and no grant is consumed. A call the policy or the
   * rail denies is denied exactly as in a real run, with no entry. The entry
   * is kept only once its deny was recorded; a deny that cannot be recorded
   * becomes `kernel_gate_error`.
   *
   * The pre-hold check (`heldToolCheck`, phase 3 item 07) narrows the outward
   * path for a tool in `ALWAYS_HELD_TOOLS` only, outside dry runs, before the
   * hold: `refuse` denies the call with reason `held_refused` and its text
   * (no approval written, no grant consumed); `display` is held as before,
   * with the text stored on the `approval_requested` event (never in the
   * payload a grant matches on); `undefined` (or no check) is held as before.
   * A throw or any other answer is `kernel_gate_error`. It never allows a
   * call, skips the hold or consumes a grant itself.
   *
   * The never boundary (`boundaryDecision`, phase 4) is read first for every
   * outward call, before the dry-run branch and the pre-hold check: a
   * `boundary` answer denies the call `agent_boundary` through the same deny
   * path a rail deny takes (no approval written, no grant looked up, in a dry
   * run no would-do entry). Its one `tool_decision` event carries the
   * `category`, and the hook's reason is `boundaryDenyReason`'s text naming it.
   * A forced-draft dry run (`StartSessionParams.forceDraft`) skips the dry-run
   * branch for an outward call only, so it takes the draft branch below (its
   * policy `mode` is `draft`); every other non-read-only call stays a would-do entry.
   *
   * Draft mode (`draftDecision`, phase 6 item 07) comes after the never
   * boundary and the dry-run branch, before the pre-hold check and the hold:
   * an outward call in a session whose playbook `mode` is `draft` is denied
   * `draft_mode` and recorded as one `draft_outputs` row with one
   * `draft_output_recorded` event, in one transaction with the call's one
   * `tool_decision` event. It never looks up a grant and never writes an
   * approval, so an `always` or once grant is not used. The GitHub CLI deny
   * (`githubCliDecision`) follows it: a Bash `gh` call in a session whose
   * agent holds the `github` grant is denied `use_kernel_github_tools`,
   * whether or not the policy allowed it (it only denies), unless the policy
   * carries `githubWrite` (a live, write-granted session, phase 8 item 04),
   * whose `gh` calls then go on to the policy, the rail and the hold like any
   * other. A rail deny wins over both.
   *
   * In a talk (`policy.talk`, D232) `talkVerdict` comes after all of those and before the unheld and held branches:
   * a read or a call that files a card goes on as when typing, and a change is denied `talk_read_back` until the
   * owner's yes to exactly it (`talk_yes`, once), or `talk_needs_typing`.
   */
  #gate(live: LiveSession): HookCallback {
    const decide = this.#decide(live);
    return async (...args): Promise<HookJSONOutput> => {
      const stopped = await this.#heldAtLimit(live, args);
      if (stopped !== undefined) return stopped;
      if (live.replaced) {
        const [input] = args;
        const call = input.hook_event_name === "PreToolUse" ? input : undefined;
        if (typeof call?.tool_use_id === "string") live.gatedToolUses.add(call.tool_use_id);
        this.#recordSafely("tool_decision", live.id, toolDecisionPayload(call?.tool_name ?? null, "deny", "turn_replaced", undefined, undefined, call?.tool_use_id));
        return { hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: "turn_replaced" } };
      }
      live.deciding += 1;
      try {
        return await decide(...args);
      } finally {
        live.deciding -= 1;
      }
    };
  }

  /** D327: waits while a stop at five times a token limit covers this session. Answers the refusal, or nothing to go on. */
  async #heldAtLimit(live: LiveSession, [input, , options]: Parameters<HookCallback>): Promise<HookJSONOutput | undefined> {
    if (this.#beforeTool === undefined || input.hook_event_name !== "PreToolUse" || live.replaced) return undefined;
    let answer: HoldAnswer | "failed";
    try {
      answer = await this.#beforeTool(live.id, input.tool_name, () => options?.signal?.aborted === true || live.stopping || live.replaced || isTerminalStatus(live.status));
    } catch {
      answer = "failed";
    }
    // A session that is over or replaced is judged as always: the gate has its own words for it.
    if (answer === "go" || (answer === "gone" && live.replaced)) return undefined;
    const reason = answer === "failed" ? "kernel_gate_error" : "limit_stop";
    if (typeof input.tool_use_id === "string") live.gatedToolUses.add(input.tool_use_id);
    this.#recordSafely("tool_decision", live.id, toolDecisionPayload(input.tool_name, "deny", reason, undefined, undefined, input.tool_use_id));
    if (answer === "stop") void this.stopSession(live.id, { mode: "stop" }).catch(() => undefined);
    const text = answer === "again" ? "limit_stop: the owner hasn't answered yet. Make the same call again." : answer === "failed" ? reason : "limit_stop: this work was stopped. End your turn.";
    return { hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: text } };
  }

  /** The gate's decision on one call (`#gate`). */
  #decide(live: LiveSession): HookCallback {
    return async (input): Promise<HookJSONOutput> => {
      let decision: "allow" | "deny" = "deny";
      let reason: GateReason = "kernel_gate_error";
      let tool: string | null = null;
      let command: string | undefined;
      /** The SDK's id for this call (`PreToolUse`'s `tool_use_id`), recorded on the decision. */
      let toolUseId: string | undefined;
      let wouldDo: WouldDoEntry | undefined;
      /** The pre-hold check's refusal text, for a `held_refused` deny. */
      let refusal: string | undefined;
      /** The matched never category, for an `agent_boundary` deny. */
      let category: NeverCategory | undefined;
      /** D90: a `lane-answer` call of this session's own (`./lane-answer-relay.ts`): refused when held, else recorded once allowed. */
      let relay: LaneAnswerRelay | undefined;
      /** D136: whether a Write the run-state rule judged is of a run file (`run_file` on its decision); undefined otherwise. */
      let runFile: boolean | undefined;
      const record = (): void =>
        this.#appendEvent(
          "tool_decision",
          live.id,
          {
            // D230: a page may have written the command that a browsing session was refused.
            ...toolDecisionPayload(tool, decision, reason, live.policy.looking === true ? undefined : command, undefined, toolUseId),
            ...(category === undefined ? {} : { category }),
            ...(runFile === undefined || (reason !== "loomwright_run_state" && reason !== "loomwright_run_file_created") ? {} : { run_file: runFile }),
          },
          this.#nowIso(),
        );
      try {
        if (input.hook_event_name === "PreToolUse") {
          tool = input.tool_name;
          if (typeof input.tool_use_id === "string" && input.tool_use_id !== "") toolUseId = input.tool_use_id;
          if (toolUseId !== undefined) live.gatedToolUses.add(toolUseId);
          // A Monitor's `command` is a shell command too (25c): recorded, checked and railed as a Bash call.
          command = shellCommandOf(input.tool_name, input.tool_input);
          // D248: loading a tool's description runs nothing and grants nothing, and it can find only what this session lists.
          const searches = input.tool_name === TOOL_SEARCH && loadsOnDemand(live.policy);
          let d: ToolDecision = searches ? { decision: "allow", reason: "tool_search" } : decideToolUse(samplerPinnedPolicy(live.policy, command, () => this.getSession(live.id)?.cwd), input.tool_name, input.tool_input);
          // D96: a Manager wake reads only its runs' paths and its projects' repos.
          if (d.decision === "allow" && live.policy.readScope !== undefined) {
            const scoped = readScopeVerdict(live.policy.readScope, input.tool_name, input.tool_input, input.cwd);
            if (!scoped.ok) {
              d = { decision: "deny", reason: "read_scope" };
              refusal = scoped.detail;
            }
          }
          // A new run's first run file (`loomwright_run_file_created`): safe mode only, and only while nothing is there.
          if (d.reason === "loomwright_run_state" && input.tool_name === "Write") runFile = runFileWrite(input.tool_name, input.tool_input);
          if (d.reason === "loomwright_run_state" && mayCreateRunFile(live.policy)) {
            const created = safeRunFileCreation(input.tool_name, input.tool_input, input.cwd);
            if (created !== undefined && !pathEntryExists(created)) d = { decision: "allow", reason: "loomwright_run_file_created" };
          }
          // 25c review iteration 2: a run session's file-tool write never lands in a `.git` directory, resolved on disk
          // (a committed symlink into `.git` passes the policy's text check). 25d review iteration 3: nor in the user's
          // global git config, which could redirect `git fetch origin` and so move the base the declared checks are read at.
          const written = writeToolPath(input.tool_name, input.tool_input);
          if (
            d.decision === "allow" &&
            (live.policy.loomwrightScripts ?? []).length > 0 &&
            written !== undefined &&
            forProject(this.getSession(live.id)?.cwd, () => writeTargetInGitDir(written, input.cwd) || writeTargetInGitConfig(written, input.cwd, this.#homeDir))
          ) {
            d = { decision: "deny", reason: "checkout_confinement" };
          }
          // A checkout in a Loomwright run session: never onto a ref that tracks run state (review iteration 4).
          if (d.decision === "allow" && (live.policy.loomwrightScripts ?? []).length > 0 && command !== undefined) {
            const view = runGateView(command);
            // 25c: a file operation, `git -C <dir>` or `git merge` stays inside the checkout (the row's cwd) and its worktrees.
            // A parallel coordinator's lane-integration merge, in a live lane of its own run (`lane-integration-gate.ts`).
            const laneMerge =
              view !== undefined && live.policy.loomwrightLaneCoordinator === true
                ? forProject(this.getSession(live.id)?.cwd, () => coordinatorLaneMerge(command as string, input.cwd, this.#store, live.id, () => this.getSession(live.id)?.cwd))
                : undefined;
            const confined = view === undefined ? undefined : (laneMerge ?? forProject(this.getSession(live.id)?.cwd, () => checkoutConfinement(view, input.cwd, () => this.getSession(live.id)?.cwd, this.#homeDir)));
            // A `git -C <dir>` checkout is read on its own words and asked of git in `<dir>`.
            const targets = view === undefined ? "deny" : view.checkout;
            if (confined?.kind === "deny") {
              d = { decision: "deny", reason: confined.reason };
            } else if (targets === "deny" || (targets !== undefined && forProject(this.getSession(live.id)?.cwd, () => targets.some((t) => refTracksRunState(confined?.gitCwd, t))))) {
              d = { decision: "deny", reason: "loomwright_run_state" };
            }
          }
          // `release-refold.sh` runs the project's own `scripts/bump-version.sh` when it has one: admitted only while none is
          // where the script would look (23q, `../loomwright/release-refold-gate.ts`).
          if (d.decision === "allow" && command !== undefined && refoldRunsRepoCode(command, input.cwd, live.policy.admittedScriptPaths ?? [])) {
            d = { decision: "deny", reason: "loomwright_repo_code" };
          }
          // D90: a session's own `lane-answer` on a lane question held for the owner is the owner's, never the session's.
          // D206: a question only a help hold covers is refused `owner_help`: that hold ends.
          relay = d.decision === "allow" && command !== undefined ? laneAnswerRelayOf(this.#store, command, input.cwd) : undefined;
          // D332: one Studio can't read is refused: none of the checks below could be asked of it.
          const unread = d.decision === "allow" && command !== undefined && relay === undefined ? unreadLaneAnswerDenial(this.#store, command, input.cwd) : undefined;
          if (unread !== undefined) {
            decision = "deny";
            reason = unread.startsWith("lane_answer_unread") ? "lane_answer_unread" : "not_the_owners_answer";
            refusal = unread;
            throw new OwnerHoldDeny();
          }
          if (relay?.held !== undefined) {
            decision = "deny";
            reason = holdCode(this.#store, relay.held);
            refusal = `${reason}: ${holdText(this.#store, relay.held)}. Leave lane ${relay.target.lane}'s question for the owner, and end your turn if it is all that is left.`;
            throw new OwnerHoldDeny();
          }
          // D158: on AUT-OPTOUT only the owner's decided card is sent (by the kernel, below, as the owner); any other call is refused.
          const optoutDenied = relay === undefined ? undefined : optoutRelayDenial(this.#store, live.id, relay, this.#relayCardAnswer !== undefined && live.dryRun === undefined);
          if (optoutDenied !== undefined) {
            decision = "deny";
            reason = "owner_hold";
            refusal = optoutDenied;
            throw new OwnerHoldDeny();
          }
          // D140: a relay of a decided card's answer is that card's decider's choice: the kernel sends it, as them.
          if (relay !== undefined && this.#relayCardAnswer !== undefined && live.dryRun === undefined) {
            const card = relayedCardOf(this.#store, live.id, relay);
            if (card !== undefined) {
              const labels = relay.call.labels ?? [];
              refusal = await this.#relayCardAnswer(live.id, {
                lane_run: relay.target.lane_run, parent_run_id: relay.target.parent_run_id, lane: relay.target.lane, tool_use_id: relay.call.id, labels,
                approval_id: card.approval_id, decided_by: card.decided_by, answered_by: card.answered_by, questions: card.questions,
              });
              decision = "deny";
              reason = "kernel_relay";
              throw new OwnerHoldDeny();
            }
          }
          // D190: the question has an answer Loomwright keeps; the session's own would replace it.
          const keptDenied = relay === undefined ? undefined : heldAnswerRelayDenial(this.#store, relay);
          if (keptDenied !== undefined) {
            decision = "deny";
            reason = "owner_hold";
            refusal = keptDenied;
            throw new OwnerHoldDeny();
          }
          // D330: a session's words never make an answer the owner's.
          const claimDenied = relay === undefined ? undefined : ownerClaimDenial(this.#store, live.id, relay);
          if (claimDenied !== undefined) {
            decision = "deny";
            reason = "not_the_owners_answer";
            refusal = claimDenied;
            throw new OwnerHoldDeny();
          }
          // The rail applies only after the policy allowed: it never widens a policy. A Monitor's command is railed as Bash (25c).
          const railCall = command !== undefined && input.tool_name === "Monitor" ? { name: "Bash", input: { command } } : { name: input.tool_name, input: input.tool_input };
          const rail: ToolCallClass =
            d.decision === "allow"
              ? classifyToolCall(railCall.name, railCall.input, { dataDir: this.#store.dataDir, homeDir: this.#homeDir, cwd: input.cwd, admittedScriptPaths: live.policy.admittedScriptPaths, heldLoomwrightSteps: live.policy.heldLoomwrightSteps })
              : { kind: "ordinary" };
          // The never boundary is read first for an outward call: before the dry-run branch and any hold or grant.
          const boundary = rail.kind === "outward" ? boundaryDecision(live.policy, rail) : undefined;
          // A dry run narrows the policy and the rail: it is read only after both answered.
          // A forced-draft dry run (`forceDraft`) sends an outward call to the draft branch below instead of a would-do entry.
          const dry =
            searches || live.dryRun === undefined || (live.dryRun.forceDraft && rail.kind === "outward")
              ? undefined
              : classifyDryRunCall(input.tool_name, input.tool_input, d, rail);
          // Draft mode records an outward call instead of holding it; the GitHub CLI deny follows it. A rail deny wins over both.
          const draft = rail.kind === "outward" ? draftDecision(live.policy, rail) : undefined;
          const githubCli = rail.kind === "deny" ? undefined : githubCliDecision(live.policy, railCall.name, railCall.input);
          // D232: in a talk a change waits for the owner's yes. Asked only of a call every narrower rule lets through.
          const narrowed = d.decision === "deny" || rail.kind === "deny" || boundary?.kind === "boundary" || dry?.kind === "would_do" || draft?.kind === "draft" || githubCli !== undefined;
          const talk = live.policy.talk === undefined || searches || narrowed ? undefined : talkVerdict(this.#store, live.id, live.policy.talk, input.tool_name, input.tool_input, rail, this.#now());
          if (boundary?.kind === "boundary") {
            // Denied and recorded below like a rail deny: no approval written, no grant looked up, no would-do entry.
            decision = "deny";
            reason = "agent_boundary";
            category = boundary.category;
          } else if (dry?.kind === "would_do") {
            // Denied and recorded below; an outward call never reaches the approval path.
            wouldDo = dry.entry;
            reason = "dry_run";
          } else if (draft?.kind === "draft") {
            // One transaction: the draft row, its event and this call's one decision event. A throw rolls all of it
            // back and falls through to the fail-closed deny below. No grant is looked up and no approval written.
            const recorded = this.#store.transaction(() => {
              const at = this.#nowIso();
              const saved: DraftRecord = recordDraftOutput(
                this.#store,
                { ...this.#draftContext(live.id), tool: draft.action, payload: draftPayloadOf(input.tool_name, input.tool_input, draft.call) },
                at,
              );
              this.#appendEvent("tool_decision", live.id, toolDecisionPayload(tool, "deny", "draft_mode", command, undefined, toolUseId, saved.id), at);
              return saved;
            });
            return {
              hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: draftDenyReason(recorded.id) },
            };
          } else if (githubCli !== undefined) {
            // Denied and recorded below: the agent reads GitHub through the kernel's tools, never `gh`.
            decision = "deny";
            reason = "use_kernel_github_tools";
          } else if (talk?.kind === "yes") {
            decision = "allow";
            reason = "talk_yes";
          } else if (talk !== undefined && talk.kind !== "as_typed") {
            // Denied and recorded below, with the kernel's sentence for the owner or why it needs typing.
            reason = talk.kind;
            refusal = talk.text;
          } else if (rail.kind === "outward" && tool === OWNER_QUESTION_TOOL && live.admitted !== undefined && toolUseId !== undefined) {
            // 28o: admitted, not held: the kernel's `canUseTool` holds it as one owner question and waits for the answer.
            decision = "allow";
            reason = "owner_question";
          } else if (rail.kind === "outward" && rail.unheld !== undefined) {
            // D214: an email draft runs without asking. D220: asking to send one files its own card. Every narrower answer above (never, dry run, draft mode) came first.
            decision = d.decision;
            reason = d.reason;
          } else if (rail.kind === "outward") {
            // The pre-hold check: an always-held tool only, never in a dry run (that branch is above), before the hold.
            // A throw, or an answer that is not a verdict, falls through to the fail-closed deny below.
            const verdict =
              this.#heldToolCheck !== undefined && ALWAYS_HELD_TOOLS.includes(tool)
                ? checkedVerdict(this.#heldToolCheck(tool, input.tool_input, live.id))
                : undefined;
            if (verdict !== undefined && "refuse" in verdict) {
              // Denied and recorded below: no approval written, no grant consumed.
              reason = "held_refused";
              refusal = verdict.refuse;
            } else {
              const hold =
                verdict === undefined
                  ? {}
                  : {
                      display: verdict.display,
                      ...(verdict.subjectVersion === undefined ? {} : { subjectVersion: verdict.subjectVersion }),
                      ...(verdict.subject === undefined ? {} : { subject: verdict.subject }),
                    };
              const call = { agent: this.getSession(live.id)?.agent ?? null, sessionId: live.id, action: rail.action, payload: rail.payload, tool, ...hold };
              // One transaction: the grant's use (or the new approval) and this call's one decision event.
              // A throw rolls all of it back and falls through to the fail-closed deny below.
              const outcome = this.#store.transaction(() => {
                const o = holdOrUseGrant(this.#store, call, this.#now());
                const granted = o.kind === "granted";
                const payload = toolDecisionPayload(tool, granted ? "allow" : "deny", granted ? "approval_granted" : "approval_required", command, o.id, toolUseId);
                this.#appendEvent("tool_decision", live.id, payload, this.#nowIso());
                return o;
              });
              // A kernel-applied action is done by the kernel on approval, so its agent is told not to repeat it;
              // every other held call keeps the instruction to repeat it once.
              const ifApproved = (KERNEL_APPLIED_ACTIONS as readonly string[]).includes(tool)
                ? "the kernel applies it itself and that message says what it did; do not repeat the call."
                : "run exactly the same call again, once.";
              // The check's note for the session (a charter's open readiness findings): only on a hold, after the reason, never stored.
              const note = verdict !== undefined && "agentNote" in verdict && verdict.agentNote !== undefined ? ` ${verdict.agentNote}` : "";
              // What this hold withdrew (phase 8 item 19b), from the committed outcome only: named before the note, "" when none.
              const withdrawn = outcome.kind === "held" ? withdrawnNote(outcome.withdrawn) : "";
              const permissionDecisionReason =
                outcome.kind === "granted"
                  ? "approval_granted"
                  : `approval_required: held as approval ${outcome.id}; it did not run. The owner decides in Studio's Approvals (approval ${outcome.id}) ` +
                    `and the decision arrives as a new message. End your turn now; if it is approved, ${ifApproved}${withdrawn}${note}`;
              if (outcome.kind === "granted" && toolUseId !== undefined) live.admitted?.allowed.add(toolUseId);
              return {
                hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: outcome.kind === "granted" ? "allow" : "deny", permissionDecisionReason },
              };
            }
          } else {
            decision = rail.kind === "deny" ? "deny" : d.decision;
            reason = rail.kind === "deny" ? rail.reason : d.reason;
          }
        }
        // D95: a run session's background command runs as a kernel step, detached from the session, never in the CLI.
        if (decision === "allow" && this.#runSteps !== undefined && isBackgroundRunCommand(live.policy, tool, command, input)) {
          const env = live.attempt?.env;
          if (env === undefined) throw new Error("no launch env for the run step");
          const started = await this.#runSteps({ sessionId: live.id, command: command as string, cwd: (input as { cwd: string }).cwd, env });
          decision = "deny";
          reason = "kernel_step";
          refusal = started.denyText;
        }
      } catch (err) {
        if (!(err instanceof OwnerHoldDeny)) {
          decision = "deny";
          reason = "kernel_gate_error";
          wouldDo = undefined;
          refusal = undefined;
          category = undefined;
        }
      }
      try {
        record();
        // D90: who ran an allowed `lane-answer` itself, so the card it closes is not read as answered outside Studio.
        if (decision === "allow" && relay !== undefined && relay.held === undefined) {
          try {
            recordLaneAnswerRelay(this.#store, live.id, this.getSession(live.id)?.agent ?? null, relay, this.#nowIso());
          } catch {
            // The call's own decision is recorded; a lost relay record only reads the card as answered outside Studio.
          }
        }
      } catch {
        // A dry_run deny claims the call was recorded: unrecorded, it is a gate error instead.
        if (decision === "allow" || reason === "dry_run") {
          // No tool runs without a recorded kernel decision.
          decision = "deny";
          reason = "kernel_gate_error";
          wouldDo = undefined;
          try {
            record();
          } catch {
            // The store is gone; deny regardless.
          }
        }
      }
      // The would-do entry is kept only once its deny was recorded.
      if (wouldDo !== undefined) live.dryRun?.wouldDo.push(wouldDo);
      // D119: a coordinator's `lane-launch` while the owner's lanes at once are full holds that lane first, through
      // Loomwright's own hold writer; the call then runs as it is (Loomwright reads HELD). Never changes the decision.
      // Only on the FINAL recorded allow of a real session: a dry run (which only narrows), a rail, boundary or GitHub
      // CLI deny, or a gate error leaves no hold behind (the hold is an outside write; the call it guards never runs).
      // Keyed on the shell command, not the tool: a Monitor's `command` runs the same script (`shellCommandOf`).
      if (decision === "allow" && live.dryRun === undefined && live.policy.loomwrightLaneCoordinator === true && command !== undefined) {
        await holdForLaneSlot(this.#store, command, { now: () => new Date(this.#nowIso()) });
      }
      // 28o: only a recorded allow reaches `canUseTool` (a call it never saw here is denied there).
      if (decision === "allow" && toolUseId !== undefined && live.admitted !== undefined) {
        live.admitted.allowed.add(toolUseId);
        if (reason === "owner_question") live.admitted.questions.add(toolUseId);
      }
      return {
        hookSpecificOutput: {
          hookEventName: "PreToolUse",
          permissionDecision: decision,
          permissionDecisionReason:
            reason === "dry_run"
              ? DRY_RUN_DENY_MESSAGE
              : reason === "held_refused" || reason === "owner_hold" || reason === "owner_help" || reason === "not_the_owners_answer" || reason === "lane_answer_unread" || reason === "kernel_step" || reason === "kernel_relay" || reason === "read_scope" || reason === "talk_read_back" || reason === "talk_needs_typing"
                ? (refusal ?? reason)
                : reason === "agent_boundary" && category !== undefined
                  ? boundaryDenyReason(category)
                  : reason === "use_kernel_github_tools"
                    ? GITHUB_CLI_DENY_REASON
                    : withAdmittedScriptForm(reason, decision, tool, command, live.policy),
        },
      };
    };
  }

  // ---- status and events ---------------------------------------------------

  /** Move to a terminal status once (first writer wins). `notify` adds one `notify` event in the same transaction. */
  #finish(live: LiveSession, to: SessionStatus, payload: Record<string, unknown>, notify?: Record<string, unknown>): boolean {
    if (isTerminalStatus(live.status)) return false;
    this.#transition(live, to, payload, notify);
    return true;
  }

  /**
   * `#finish` for a status written after the attempt's group was killed: when
   * that kill did not confirm the group gone (it gave up at the deadline or
   * errored, already recorded as `session_kill_incomplete`/`session_kill_error`)
   * or left a recorded tool group unsettled (H08:
   * `session_group_kill_incomplete`/`_kill_error`, or a `ps_failed` skip;
   * `tool_groups_unsettled: true` in the payload), the session is `failed`
   * with reason `kill_incomplete` and `cause` the intended outcome, never a
   * status that claims the session ended cleanly. The kill already flagged the
   * row (`kill_incomplete_at`) or the group (`session_groups.kill_incomplete_at`),
   * so every later `reapOrphans` retries it and `/status` lists the session
   * under `kill_unconfirmed` until then.
   */
  #finishAfterKill(
    live: LiveSession,
    attempt: Attempt | undefined,
    to: SessionStatus,
    payload: Record<string, unknown>,
  ): boolean {
    if (!groupMayBeAlive(attempt)) return this.#finish(live, to, payload);
    return this.#finish(live, "failed", {
      ...payload,
      reason: "kill_incomplete",
      cause: { to, reason: payload["reason"] ?? null },
      pgid: attempt.pgid,
      ...(attempt.toolGroupsDone ? {} : { tool_groups_unsettled: true }),
    });
  }

  /**
   * After a failed resume attempt's group was killed: when it may still be
   * alive, end the session `failed` (`kill_incomplete`) and settle instead of
   * launching another CLI for the same SDK session. Returns whether it ended.
   */
  #endIfGroupMayBeAlive(live: LiveSession): boolean {
    if (!groupMayBeAlive(live.attempt)) return false;
    this.#finishAfterKill(live, live.attempt, "failed", { reason: "resume_attempt_failed" });
    this.#settle(live);
    return true;
  }

  #transition(live: LiveSession, to: SessionStatus, payload: Record<string, unknown>, notify?: Record<string, unknown>): void {
    const from = live.status;
    live.status = to;
    const at = this.#nowIso();
    this.#store.transaction(() => {
      this.#updateStatus(live.id, to, at);
      this.#appendStatusEvent(live.id, from, to, payload, at);
      if (notify !== undefined) this.#appendNotify(live.id, notify, at, live.auth);
    });
  }

  #settle(live: LiveSession): void {
    if (live.settled) return;
    live.settled = true;
    this.#live.delete(live.id);
    // 28o: a question still waiting on the owner is withdrawn, so no card is left for a session that is gone.
    if (live.admitted !== undefined) {
      try {
        withdrawOwnerQuestions(this.#store, live.id, "session_ended", this.#nowIso());
      } catch {
        // The store is gone or refused: a kernel start withdraws any question card left pending.
      }
    }
    // The session's GitHub token (if it held one), D88: a stopped session's goes now; after any other end it stays, still
    // renewed, while a process the session started (a detached helper) carries its directory. (An abandoned session is
    // never live, so it never settles here: `abandonSession` releases its directories itself.)
    if (live.status === "stopped") this.#github.release(live.id);
    else this.#github.retire(live.id, () => this.#leftRunning(live.id));
    live.resolveDone(live.status);
  }

  /**
   * D88: the processes still running in session `id`'s recorded tool groups
   * (`session_groups`, whatever their resolution: a group whose leader exited
   * is `leader_gone` yet its members run on), by pid and start time. A pgid
   * counts only while it can still be the recorded group, by the same identity
   * rule as a kill: when a process leads that pgid now, it must be a recorded
   * leader (same start time and command), or the pgid was reused and nothing in
   * it counts; when none does (the leader exited), only members started no
   * earlier than the newest recorded leader of that pgid count, since every
   * member of the session's group descends from that leader. `[]` with no
   * snapshot, no group, or a snapshot or store read that fails: it never
   * rejects (a rejection here would end the kernel).
   */
  async #leftRunning(id: number): Promise<TrackedProcess[]> {
    try {
      return await this.#leftRunningOrThrow(id);
    } catch {
      return [];
    }
  }

  async #leftRunningOrThrow(id: number): Promise<TrackedProcess[]> {
    const snapshot = this.#snapshot;
    if (snapshot === undefined) return [];
    // D95: a kernel run step the session started runs with its env, so its GitHub token stays while the step does.
    const steps = this.#store
      .prepare<[number], { pid: number | null; started: string | null }>(
        `SELECT json_extract(s.payload_json, '$.pid') AS pid, json_extract(s.payload_json, '$.leader_started_at') AS started FROM events s
          WHERE s.kind = 'run_step_started' AND s.session_id = ? AND json_valid(s.payload_json)
            AND NOT EXISTS (SELECT 1 FROM events e WHERE e.kind = 'run_step_ended' AND json_extract(e.payload_json, '$.step') = json_extract(s.payload_json, '$.step'))`,
      )
      .all(id);
    // A step whose leader's start time could not be read (`leader_started_at: null`) is still tracked, by the start time
    // its pid has now, failing toward still running as the step check does (`stillRuns`): the step's env is hidden from
    // `ps -E` when its leader is `/bin/bash`, so the holders probe would miss it too.
    const unknown = steps.filter((r) => typeof r.pid === "number" && typeof r.started !== "string");
    const now = unknown.length === 0 ? undefined : new Map((await snapshot()).map((p) => [p.pid, p.startedAtMs]));
    const tracked = steps.flatMap((r): TrackedProcess[] => {
      if (typeof r.pid !== "number") return [];
      if (typeof r.started === "string") return [{ pid: r.pid, startedAtMs: Date.parse(r.started) }];
      const startedAtMs = now?.get(r.pid);
      return startedAtMs === undefined ? [] : [{ pid: r.pid, startedAtMs }];
    });
    return [...tracked, ...(await this.#groupsLeftRunning(id, snapshot))];
  }

  async #groupsLeftRunning(id: number, snapshot: () => Promise<ProcessTable>): Promise<TrackedProcess[]> {
    const rows = this.#store
      .prepare<[number], { pgid: number; leader_command: string; leader_started_at: string }>(
        "SELECT pgid, leader_command, leader_started_at FROM session_groups WHERE session_id = ?",
      )
      .all(id);
    if (rows.length === 0) return [];
    const leaders = new Map<number, { command: string; startedAtMs: number }[]>();
    for (const r of rows) {
      const list = leaders.get(r.pgid) ?? [];
      list.push({ command: r.leader_command, startedAtMs: Date.parse(r.leader_started_at) });
      leaders.set(r.pgid, list);
    }
    const table = await snapshot();
    const byPid = new Map(table.map((p) => [p.pid, p]));
    /** For each pgid that can still be the session's group, the earliest start a member of it may have. */
    const since = new Map<number, number>();
    for (const [pgid, recorded] of leaders) {
      const current = byPid.get(pgid);
      if (current !== undefined) {
        const match = recorded.find((r) => r.startedAtMs === current.startedAtMs && r.command === current.command);
        if (match !== undefined) since.set(pgid, match.startedAtMs);
        continue;
      }
      since.set(pgid, Math.max(...recorded.map((r) => r.startedAtMs)));
    }
    return table
      .filter((p) => p.pid !== process.pid && since.has(p.pgid) && p.startedAtMs >= (since.get(p.pgid) as number))
      .map((p) => ({ pid: p.pid, startedAtMs: p.startedAtMs }));
  }

  #recordResumeFailure(live: LiveSession, attempt: number, err: unknown, stderr: string | undefined): void {
    this.#appendEvent(
      "session_resume_failed",
      live.id,
      {
        attempt,
        error: errorMessage(err),
        stack: errorStack(err) ?? null,
        stderr: stderr === undefined ? null : tail(stderr),
      },
      this.#nowIso(),
    );
  }

  #insertRow(
    params: StartSessionParams,
    loomwrightPath: string,
    sdkSessionId: string | null,
    status: SessionStatus,
    at: string,
    auth: AuthProvider = this.#auth,
  ): number {
    const reason = storedStartReason(params.startReason);
    const info = this.#store
      .prepare(
        `INSERT INTO sessions (agent, task_id, sdk_session_id, status, model, auth_account, auth_provider, loomwright_path, playbook, playbook_version, cwd, start_reason, start_detail_json, started_at, ended_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        params.agent,
        params.task ?? null,
        sdkSessionId,
        status,
        params.model,
        auth.account,
        auth.id,
        loomwrightPath,
        params.playbook ?? null,
        params.playbookVersion ?? null,
        // The realpath, in the insert that creates the row (never a later UPDATE): a kill right after it still finds it.
        resolvedPath(params.cwd),
        // D160: why the kernel started it, in the insert that creates the row (absent reads `other`).
        reason.kind,
        reason.detail_json,
        at,
        isTerminalStatus(status) ? at : null,
        at,
      );
    return Number(info.lastInsertRowid);
  }

  /**
   * Refuse a bad `playbook` / `playbookVersion` with `invalid_params`, before
   * any row or spawn: a given value must be a positive integer, and a given
   * `playbook` must name an existing `playbooks` row (`sessions.playbook`
   * references it, so an unknown id would otherwise fail the insert untyped).
   * A given `dryRun` must be a boolean (`invalid_params` otherwise): `true`
   * runs the session as a dry run (`sessions/dry-run.ts`, the gate), and
   * `false` or absent is a real run. A given `forceDraft` must be a boolean
   * too, and `true` only with `dryRun: true` (`invalid_params` otherwise): the
   * dry run then takes draft mode's path for an outward call.
   */
  #checkPlaybookParams(params: {
    readonly playbook?: unknown;
    readonly playbookVersion?: unknown;
    readonly dryRun?: unknown;
    readonly forceDraft?: unknown;
  }): void {
    if (params.dryRun !== undefined && typeof params.dryRun !== "boolean") throw new SessionError("invalid_params", "dryRun must be a boolean");
    if (params.forceDraft !== undefined && typeof params.forceDraft !== "boolean") throw new SessionError("invalid_params", "forceDraft must be a boolean");
    if (params.forceDraft === true && params.dryRun !== true) throw new SessionError("invalid_params", "forceDraft is only allowed with dryRun: true");
    for (const [name, value] of [
      ["playbook", params.playbook],
      ["playbookVersion", params.playbookVersion],
    ] as const) {
      if (value !== undefined && (!Number.isSafeInteger(value) || (value as number) < 1)) {
        throw new SessionError("invalid_params", `${name} must be a positive integer`);
      }
    }
    if (params.playbook !== undefined) {
      const found = this.#store.prepare<[number], number>("SELECT 1 FROM playbooks WHERE id = ?").pluck().get(params.playbook as number);
      if (found === undefined) throw new SessionError("invalid_params", `no playbook ${String(params.playbook)}`);
    }
  }

  /**
   * The caller's frozen `policy` with what only the manager fills (phase 6):
   * `mode`, the playbook's `playbooks.mode` when the session runs for one
   * (absent otherwise), and `connectors`, `connectorsFor(agent)` (`[]` with no
   * option, no agent, or a lookup that throws). A new frozen object: the
   * caller's is never mutated, and a caller's own `mode`/`connectors` never
   * reach it (`checkPolicy` keeps only the fields it checks). A stored mode
   * outside `PLAYBOOK_MODES` (none is written) reads as `draft`, the mode
   * that sends nothing; an unknown connector kind is dropped. The gate reads
   * `mode` (draft mode) and `connectors` (the GitHub CLI deny) from the
   * policy (`draft-mode.ts`). A forced-draft dry run (`forceDraft`) gets
   * `mode: "draft"` whatever `playbooks.mode` says (a `live` playbook
   * included); only the manager sets it, never a caller. `githubWrite` (phase
   * 8 item 04) is set only when `githubToken` says this session was minted its
   * down-scoped token (`#githubWriteQualifies` decided that from the stored
   * mode and the owner's grant) and the agent holds `github`; it is the only
   * place the flag is ever set. `allowedTools` gains the proxy tools the
   * session lists (`#grantedProxyTools` over these same `connectors`, phase 8
   * item 22f), deduplicated and frozen; with none it is the caller's, as
   * before. D205: in the agent's own session (`ownerGrants`) a `github` grant
   * adds the GitHub read tools the same way, and Wright's `githubWrite` session
   * the GitHub write tools, each always held (a crew member's come from its
   * charter's jobs); a session in Wright's name that is not its own holds no
   * connector. The names live only on this object: never the settings file, the
   * charter or a stored row. `admittedScriptPaths` (phase 8 item 22g) is
   * `scriptPaths` copied as given: the caller built it from the policy's
   * `loomwrightScripts` under the session's own install, before admission and
   * any row (`sessionScriptPaths`, refused through `#refusingLoomwright`), so
   * nothing here reads the disk or refuses; absent when it is empty.
   */
  #sessionPolicy(policy: ToolPolicy, agent: string | null, playbook: number | null, forceDraft = false, githubToken = false, scriptPaths: readonly string[] = []): ToolPolicy {
    // D230: nothing of the agent it works for.
    if (policy.looking === true) return Object.freeze({ ...policy, connectors: Object.freeze([]) });
    // D96: a Manager wake's read scope names its projects' repos: it reads them through the kernel's GitHub read tools,
    // whatever its charter's connectors (a page run's charter may hold none, D56), and only those repos (the gate).
    const scopedRepos = (policy.readScope?.repos.length ?? 0) > 0;
    // D205: Wright's name is also on sessions that are not its own (a Loomwright command, a usage read): its grants stay out of those.
    const own = policy.ownerGrants === true;
    const granted = agent !== "wright" || own ? this.#grantedConnectors(agent) : [];
    const connectors = Object.freeze([...new Set([...granted, ...(scopedRepos ? (["github"] as const) : [])])]);
    let mode: PlaybookMode | undefined = forceDraft ? "draft" : undefined;
    if (!forceDraft && playbook !== null) mode = this.#storedMode(playbook);
    const githubWrite = githubToken && connectors.includes("github");
    const proxies = [...this.#grantedProxyTools(agent, connectors), ...(scopedRepos || (own && connectors.includes("github")) ? scopedGithubToolNames() : []), ...(githubWrite && agent === "wright" ? Object.keys(GITHUB_WRITE_TOOLS) : [])];
    return Object.freeze({
      ...policy,
      ...(proxies.length === 0 ? {} : { allowedTools: Object.freeze([...new Set([...policy.allowedTools, ...proxies])]) }),
      ...(mode === undefined ? {} : { mode }),
      connectors,
      ...(githubWrite ? { githubWrite: true } : {}),
      ...(scriptPaths.length === 0 ? {} : { admittedScriptPaths: Object.freeze([...scriptPaths]) }),
    });
  }

  /**
   * `mcpProxyToolsFor(agent, connectors)`: the session-facing proxy names it
   * answers, only those under `mcp__kernel__kernel_mcp_` and the email and calendar tools (the option can never
   * add another tool). `[]` with no option, no agent, a lookup that throws or
   * an answer that is not an array (fail closed).
   */
  #grantedProxyTools(agent: string | null, connectors: readonly ConnectorKind[]): readonly string[] {
    if (agent === null || this.#mcpProxyToolsFor === undefined) return [];
    try {
      const named: unknown = this.#mcpProxyToolsFor(agent, connectors);
      if (Array.isArray(named)) return (named as unknown[]).filter((n): n is string => typeof n === "string" && (n.startsWith(MCP_PROXY_SESSION_PREFIX) || n === EMAIL_DRAFT_TOOL || n === EMAIL_SEND_TOOL || EMAIL_READ_TOOLS.includes(n) || CALENDAR_READ_TOOLS.includes(n)));
    } catch {
      // Fail closed: no grant, so no proxy name joins the policy.
    }
    return [];
  }

  /** `connectorsFor(agent)`: the known kinds it answers, `[]` with no option, no agent, or a lookup that throws (fail closed). */
  #grantedConnectors(agent: string | null): readonly ConnectorKind[] {
    if (agent === null || this.#connectorsFor === undefined) return [];
    try {
      const granted: unknown = this.#connectorsFor(agent);
      if (Array.isArray(granted)) return (granted as unknown[]).filter((k): k is ConnectorKind => (CONNECTOR_KINDS as readonly unknown[]).includes(k));
    } catch {
      // Fail closed: no grant, so no connector's tool is listed.
    }
    return [];
  }

  /** 28l: the `repo` of the kernel run launch that started session `id` (`runLaunchOf`), or `undefined` when none is recorded. */
  #launchedRepoOf(id: number): string | undefined {
    const repo = runLaunchOf(this.#store, id)?.run.repo;
    return typeof repo === "string" ? repo : undefined;
  }

  /** 28l: the playbook's stored `pr_claim` as read (`prClaimOf`: null, a missing playbook or anything but `on` reads `off`). */
  #storedPrClaim(playbook: number): PrClaim {
    return prClaimOf(this.#store.prepare<[number], unknown>("SELECT pr_claim FROM playbooks WHERE id = ?").pluck().get(playbook));
  }

  /** The playbook's stored `mode`; one outside `PLAYBOOK_MODES` reads as `draft`, the mode that sends nothing. */
  #storedMode(playbook: number): PlaybookMode {
    const stored = this.#store.prepare<[number], unknown>("SELECT mode FROM playbooks WHERE id = ?").pluck().get(playbook);
    return (PLAYBOOK_MODES as readonly unknown[]).includes(stored) ? (stored as PlaybookMode) : "draft";
  }

  /**
   * Whether a start or resume of `agent` for `playbook` gets a GitHub token and
   * `githubWrite` (phase 8 item 04, D39): the playbook is live, the session is
   * a real run (a dry run, forced-draft included, never is), the owner granted
   * the agent `github: write` (`githubWriteFor`) and the agent holds the
   * `github` connector. A chat session, a draft playbook, a dry run and an
   * agent without the grant never qualify. Any throw while asking reads as no.
   */
  #githubWriteQualifies(agent: string | null, playbook: number | null, dryRun: boolean): boolean {
    if (agent === null || playbook === null || dryRun || this.#githubWriteFor === undefined) return false;
    try {
      return (
        this.#storedMode(playbook) === "live" &&
        this.#githubWriteFor(agent) === true &&
        this.#grantedConnectors(agent).includes("github")
      );
    } catch {
      return false;
    }
  }

  /**
   * Mint the down-scoped token for `playbook`'s repos. A refusal
   * (`GithubTokenUnavailableError`: no minter, no repos, a failed mint) appends
   * one `session_refused` event `{reason, detail}` (`session_id` null for a
   * start, the session's id for a resume) and is rethrown, before any row or
   * spawn. The token is never in the event or the error.
   */
  async #mintGithubToken(playbook: number, sessionId: number | null): Promise<MintedGithubToken> {
    try {
      return await this.#github.mint(this.#store, playbook);
    } catch (err) {
      if (err instanceof GithubTokenUnavailableError) this.#recordSafely("session_refused", sessionId, { reason: err.code, detail: err.detail });
      throw err;
    }
  }

  /**
   * After the token mint's await in a start or resume: `stopAll` (kill switch or
   * shutdown) ran meanwhile, so the work is refused `stopped_while_starting`
   * (one `session_refused` event; the in-memory token goes out of scope, nothing
   * was written). `epoch` was read before the await, so a later start is unaffected.
   */
  #refuseIfStoppedSince(epoch: number, sessionId: number | null): void {
    if (epoch === this.#stopEpoch) return;
    this.#recordSafely("session_refused", sessionId, { reason: "stopped_while_starting" });
    throw new SessionError("stopped_while_starting", "the sessions were stopped (kill switch or shutdown) while the GitHub token was being minted");
  }

  /** After an await in `resumeSession`: the session is still the idle row that was read (not running here, same status and group), else `not_resumable`. */
  #recheckResumable(id: number, read: SessionRow): void {
    if (this.#live.has(id)) throw new SessionError("not_resumable", `session ${id} is already running`);
    const now = this.getSession(id);
    if (now === undefined || now.status !== read.status || now.pgid !== read.pgid) {
      throw new SessionError("not_resumable", `session ${id} changed while its GitHub token was being minted`);
    }
  }

  /**
   * What a draft row records about session `id`: its agent (`unknown` with
   * none, as the approvals do), its playbook, and the newest `playbook_runs`
   * row whose `session_id` is the session (both null when none: a call can
   * arrive before the run's `session_id` is written). Read inside the draft
   * transaction.
   */
  #draftContext(id: number): { session: number; agent: string; playbook: number | null; playbookRun: number | null; itemRef: string | null } {
    const row = this.#store
      .prepare<[number], { agent: string | null; playbook: number | null }>("SELECT agent, playbook FROM sessions WHERE id = ?")
      .get(id);
    const run = this.#store
      .prepare<[number], { id: number; item_ref: string | null }>("SELECT id, item_ref FROM playbook_runs WHERE session_id = ? ORDER BY id DESC LIMIT 1")
      .get(id);
    return { session: id, agent: row?.agent ?? "unknown", playbook: row?.playbook ?? null, playbookRun: run?.id ?? null, itemRef: run?.item_ref ?? null };
  }

  /** Whether session `id` started as a dry run: its `session_dry_run` event, written with its row. */
  #startedAsDryRun(id: number): boolean {
    return (
      this.#store
        .prepare<[number, string], number>("SELECT 1 FROM events WHERE session_id = ? AND kind = ? LIMIT 1")
        .pluck()
        .get(id, DRY_RUN_EVENT) !== undefined
    );
  }

  /** Whether session `id` started as a forced-draft dry run: `forceDraft: true` on its `session_dry_run` event's payload. */
  #startedAsForcedDraft(id: number): boolean {
    const payload = this.#store
      .prepare<[number, string], string>("SELECT payload_json FROM events WHERE session_id = ? AND kind = ? ORDER BY id LIMIT 1")
      .pluck()
      .get(id, DRY_RUN_EVENT);
    if (payload === undefined) return false;
    try {
      return (JSON.parse(payload) as { forceDraft?: unknown } | null)?.forceDraft === true;
    } catch {
      return false;
    }
  }

  /** A resume's `playbook` / `playbookVersion`, each written only when given. */
  #writePlaybook(id: number, params: ResumeSessionParams): void {
    if (params.playbook === undefined && params.playbookVersion === undefined) return;
    this.#store
      .prepare(
        `UPDATE sessions SET playbook = CASE WHEN ? THEN ? ELSE playbook END,
                             playbook_version = CASE WHEN ? THEN ? ELSE playbook_version END,
                             updated_at = ?
          WHERE id = ?`,
      )
      .run(
        params.playbook === undefined ? 0 : 1,
        params.playbook ?? null,
        params.playbookVersion === undefined ? 0 : 1,
        params.playbookVersion ?? null,
        this.#nowIso(),
        id,
      );
  }

  #updateStatus(id: number, to: SessionStatus, at: string): void {
    this.#store
      .prepare("UPDATE sessions SET status = ?, updated_at = ?, ended_at = CASE WHEN ? THEN ? ELSE ended_at END WHERE id = ?")
      .run(to, at, isTerminalStatus(to) ? 1 : 0, at, id);
  }

  #appendStatusEvent(id: number, from: string | null, to: SessionStatus, payload: Record<string, unknown>, at: string): void {
    this.#appendEvent("session_status", id, { from, to, ...payload }, at);
  }

  #appendNotify(id: number, payload: Record<string, unknown>, at: string, auth: AuthProvider = this.#auth): void {
    this.#appendEvent("notify", id, { provider: auth.id, account: auth.account, ...payload }, at);
  }

  /** `sessionId` null: an event about no session row (a refused start). */
  #appendEvent(kind: string, sessionId: number | null, payload: Record<string, unknown>, at: string): void {
    this.#store
      .prepare("INSERT INTO events (at, kind, actor, session_id, payload_json) VALUES (?, ?, 'kernel', ?, ?)")
      .run(at, kind, sessionId, JSON.stringify(payload));
  }

  #nowIso(): string {
    return this.#now().toISOString();
  }
}

/**
 * Why `leader` (read now) is not the recorded group's leader, or `undefined`
 * when it is: the same executable (`comm`, exact) and a start time within
 * `LEADER_START_TOLERANCE_MS` of the recorded one.
 */
function recordedGroupMismatch(g: RecordedGroup, leader: GroupLeader): GroupSkipReason | undefined {
  if (leader.status === "absent") return "leader_gone";
  if (leader.command !== g.leader_command) return "command_differs";
  const recordedMs = Date.parse(g.leader_started_at);
  if (!Number.isFinite(recordedMs) || Math.abs(leader.startedAtMs - recordedMs) > LEADER_START_TOLERANCE_MS) return "start_differs";
  return undefined;
}

/** A stable, secret-free code for an env-build failure. */
function authErrorCode(err: unknown): string {
  if (err instanceof AuthProviderError) return err.code;
  if (err instanceof KeychainError) return "keychain_error";
  return "auth_env_error";
}
