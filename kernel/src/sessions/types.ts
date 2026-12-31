import type { HoldAnswer } from "../budget/token-limits.js";
import type { RunNotes } from "../fence/run-notes.js";
import type { ProjectBox } from "./work-user.js";
import type { SessionPicture } from "./prompt.js";
import type { RunningFor } from "./project-hold.js";
import type { Fence } from "../fence/types.js";
import type { CardRelay } from "../loomwright/lane-card.js";
import type { HeldScope } from "../automate/lane-twin.js";
import type {
  McpServerConfig,
  PermissionMode,
  SDKMessage,
  SDKUserMessage,
  Options,
  SpawnOptions,
  SpawnedProcess,
} from "@anthropic-ai/claude-agent-sdk";
import type { AuthProvider, BaseEnv, ChildEnv } from "../auth/types.js";
import type { UsageTotals } from "../budget/types.js";
import type { ConnectorKind } from "../integrations/types.js";
import type { PlaybookMode } from "../playbooks/types.js";
import type { Store } from "../store/store.js";
import type { SessionTokenMint } from "./github-session-auth.js";
import type { LoomwrightDriverProfile } from "./loomwright-scripts.js";
import type { NeverCategory } from "./policy.js";
import type { ReadScope } from "./read-scope.js";
import type { StartReason } from "./start-reason.js";

/**
 * A session row's `status`. `failed:auth` is its own status so an auth failure
 * parks the session instead of being retried like an ordinary failure (AC7).
 *
 * - `interrupted`: the kernel that ran it is gone and its process group is
 *   gone or proven foreign; resumable.
 * - `orphaned`: the kernel that ran it is gone and its process group may still
 *   be alive (the reaper could not prove it gone or foreign, nor kill it).
 *   Never resumed while that holds: every `reapOrphans` re-examines it, and a
 *   resume re-checks the group first. Non-terminal.
 * - `abandoned`: an `orphaned` row whose latest orphaning reason was
 *   `leader_unverified`, released by the owner (`abandonSession`); or (D128)
 *   an `interrupted` row the owner dismissed (`dismissed_by_owner`) or whose
 *   Loomwright run is over (`run_finished`, `automate/finished-run-sessions.ts`). Terminal:
 *   the kernel never resumes it, re-examines it or signals its group (it
 *   cannot tell that group from a foreign one).
 */
export type SessionStatus =
  | "starting"
  | "running"
  | "completed"
  | "failed"
  | "failed:auth"
  | "stopped"
  | "interrupted"
  | "orphaned"
  | "abandoned";

/** The statuses a session never leaves (`interrupted` and `orphaned` are left only by a reap, an explicit resume or an abandon). */
export const TERMINAL_STATUSES: readonly SessionStatus[] = ["completed", "failed", "failed:auth", "stopped", "abandoned"];

export function isTerminalStatus(status: string): boolean {
  return (TERMINAL_STATUSES as readonly string[]).includes(status);
}

/**
 * The statuses in which nothing of the session runs, and nothing will without an explicit resume: the terminal ones and
 * `interrupted` (its kernel is gone and its process group gone or proven foreign). D87: no read of "live", "in flight"
 * or "toward a limit" counts such a session (live, 2026-12-12: session 524, interrupted by a kernel restart, held the
 * one-run limit and blocked every coordinator wake for 7 hours). `orphaned` is not one: its group may still run, so it
 * still counts, failing toward the limit.
 */
export const ENDED_STATUSES: readonly SessionStatus[] = [...TERMINAL_STATUSES, "interrupted"];

/** Whether nothing of a session with `status` runs (`ENDED_STATUSES`); the opposite is live, in flight. */
export function hasEnded(status: string): boolean {
  return (ENDED_STATUSES as readonly string[]).includes(status);
}

/**
 * The ended statuses a continuation (`StartSessionParams.continueFrom`) may resume the conversation of. Never
 * `abandoned` (its group may be alive), and never `interrupted`/`orphaned`, which only `resumeSession` takes. The
 * manager enforces it; D47's run continuation (`automate/launch.ts`) reads the same list, so the two cannot drift.
 */
export const CONTINUABLE_STATUSES: readonly SessionStatus[] = ["completed", "failed", "failed:auth", "stopped"];

export function isContinuableStatus(status: string): boolean {
  return (CONTINUABLE_STATUSES as readonly string[]).includes(status);
}

/**
 * The per-session tool policy the kernel's `PreToolUse` gate enforces. Deny by
 * default: a tool runs only when this policy allows it.
 *
 * - `allowedTools`: exact tool names (for example `Read`, `mcp__kernel__kernel_task_create`).
 *   Listing `Bash` here does NOT allow any shell command: Bash is gated by
 *   `allowedBashPrefixes` only.
 * - `allowedBashPrefixes`: command prefixes matched on a word boundary (`echo`
 *   allows `echo hi`, never `echoX`), and only for commands that contain no
 *   shell control or substitution character (see `policy.ts`). That stops
 *   chaining (`echo hi; rm x`), NOT a program that runs other programs:
 *   allowing one grants arbitrary execution through its own arguments, for
 *   example `find` (`-exec`), `xargs`, `env`, `git` (aliases, `-c`, hooks),
 *   `npx`, `npm` (scripts), `sed` (`e`/`w`), `awk` (`system()`), `sh` and
 *   `bash`. The kernel adds no blocklist: which programs a session may run
 *   is the user's policy (invariant 1), and allowing one of these is a
 *   decision to allow anything it can run.
 *
 * Held in kernel memory, frozen at session start; the brain has no path to it
 * (invariant 3). Not persisted in phase 1: a resume passes it again.
 */
/** D135: one refused subcommand a policy asks for as a held step only (`ToolPolicy.releasedLoomwrightSubcommands`). */
export interface ReleasedLoomwrightSubcommand {
  /** The script's file name (`automate-helpers.sh`). */
  readonly script: string;
  /** Its first argument (`meta-publish`). */
  readonly subcommand: string;
}

/** One Loomwright step the approval gate holds (`ToolPolicy.heldLoomwrightSteps`). */
export interface HeldLoomwrightStep {
  /** The script's path relative to the install's `scripts/` (`adapters/x.sh` included). */
  readonly script: string;
  /**
   * The first arguments (argv[1]) that do NOT need approval; every other call of the script does, a call with no
   * argument included. Empty: every call.
   */
  readonly except: readonly string[];
  /** One line for the card: why it needs approval. */
  readonly why: string;
}

/** The owner's yes to one change read back to them: it allows that change once (`talk-hold.ts`). */
export interface TalkYes {
  readonly id: number;
  readonly tool: string;
  /** The action and its arguments, in one canonical text. */
  readonly key: string;
  /** The input to repeat, as JSON. */
  readonly input: string;
}

export interface TalkPolicy {
  readonly yes?: TalkYes;
}

export interface ToolPolicy {
  readonly allowedTools: readonly string[];
  readonly allowedBashPrefixes: readonly string[];
  /**
   * The outward categories this session never takes (`NEVER_CATEGORIES` in
   * `policy.ts`), set by the owner per crew member (invariant 1). Optional:
   * absent means no boundary. A call in one is denied (`agent_boundary`),
   * never held; the matching is phase 4 item 03's `boundaryDecision`.
   */
  readonly never?: readonly NeverCategory[];
  /**
   * D205: this session is the agent's own work (its chat, its wake, its playbook), so what the owner ticked for the
   * agent applies in it. Studio also starts sessions in Wright's name that are not (a Loomwright command, a usage
   * read, a read-only check): without this a session of Wright holds no connector at all. Set by the code that starts
   * the agent's own session, never read from a charter or settings file.
   */
  readonly ownerGrants?: true;
  /**
   * The playbook's `playbooks.mode` (phase 6), for a playbook's session only;
   * absent otherwise. Filled by the session manager alone, at start and at
   * each resume (a caller's value is dropped). The gate reads it (phase 6
   * item 07): under `draft` an outward call is denied `draft_mode` and
   * recorded as a draft (`draftDecision`, `draft-mode.ts`); `live` keeps the
   * hold and the grants.
   */
  readonly mode?: PlaybookMode;
  /**
   * The connectors the owner granted the session's agent
   * (`SessionManagerOptions.connectorsFor`; `[]` without it). Filled by the
   * session manager alone, like `mode`. The gate reads it: with `github` in
   * it, every Bash `gh` call is denied `use_kernel_github_tools`
   * (`githubCliDecision`, `draft-mode.ts`), except in a live, write-granted
   * session (`githubWrite`, below).
   */
  readonly connectors?: readonly ConnectorKind[];
  /**
   * True only for a live playbook's real session whose agent holds
   * `github: write` and which got a down-scoped GitHub token (phase 8 item 04):
   * the gate then lets a Bash `gh` call through the `use_kernel_github_tools`
   * deny (`githubCliDecision`). Filled by the session manager alone, like
   * `mode` and `connectors` (a caller's value is dropped); absent everywhere
   * else. The rail and the approval gate are unchanged by it: a push or a gh
   * write is still held, and `gh pr merge` is still `merge_blocked`.
   */
  readonly githubWrite?: boolean;
  /**
   * The Loomwright driver and helper scripts this policy runs, by basename
   * under the session's Loomwright install's `scripts/` (D45, phase 8
   * item 22g, AC15). Only a kernel run policy constant names them (`AUTOMATE_RUN_POLICY`,
   * `automate/launch.ts`); a charter or settings file never carries the field.
   * Absent or empty: no script is admitted, and the install's layout is never
   * read. It admits nothing by itself: the gate reads `admittedScriptPaths`.
   */
  readonly loomwrightScripts?: readonly string[];
  /**
   * The Loomwright steps that need the owner's approval before they run (a cockpit command's declared
   * `approval_steps` plus the fixed ones, `HELD_LOOMWRIGHT_SCRIPTS` in `loomwright/action-policy.ts`): a call
   * `bash <admitted path> [<subcommand> …]` whose script basename is `script` (and whose first argument is
   * `subcommand`, when one is given) is classed outward by the rail, so the approval gate holds it as one card,
   * never a refusal. Only a kernel cockpit policy names it; a charter or settings file never carries the field.
   */
  readonly heldLoomwrightSteps?: readonly HeldLoomwrightStep[];
  /**
   * D135: subcommands on the fixed refused list (`LOOMWRIGHT_DENIED_SUBCOMMANDS`) that this session may ask for, each
   * only as one held step: the session's own `heldLoomwrightSteps` must hold it (the manager refuses a policy where it
   * does not), so every such call is one approval card and never runs unasked. Only a kernel cockpit policy names it
   * (the Requirements tab's `meta-publish`); a charter or settings file never carries the field.
   */
  readonly releasedLoomwrightSubcommands?: readonly ReleasedLoomwrightSubcommand[];
  /**
   * Which of `automate-next-step.sh`'s mode, trust and entry options the
   * session may pass (`LOOMWRIGHT_DRIVER_ARGUMENTS`, `loomwright-scripts.ts`;
   * review iteration 2). Like `loomwrightScripts`, only a kernel run policy
   * constant names it (`AUTOMATE_RUN_POLICY`, `MERGE_PARKED_RUN_POLICY`,
   * `MERGE_PARKED_TRUSTED_RUN_POLICY`), never a charter or settings file.
   * Absent: `automate_run`, under which no driver call can reach a merge.
   */
  readonly loomwrightDriverProfile?: LoomwrightDriverProfile;
  /**
   * The one Loomwright run a merge run may act on (phase 8 item 22g, review
   * iteration 3): the parked run's id the kernel launched
   * `--merge-parked <run_id>` for. Under a merge profile every driver `--run`
   * must equal it and every `<run_file> --result` must name `<run_id>.md`
   * (`matchLoomwrightScript`); a merge profile without it admits neither (fail
   * closed). A parallel coordinator's resume is pinned to its run too: its
   * `lane-sampler.sh` call must name it (`LANE_SAMPLER`); an unpinned
   * coordinator (a new run) is pinned per call by the gate to its checkout's one
   * running parallel run. Set only by the kernel's launch (`automate/launch.ts`)
   * from the checked payload, never by a charter or settings file.
   */
  readonly loomwrightRunId?: string;
  /**
   * lq8 (D60): the session coordinates a parallel `/automate` run's lanes. Its admitted Loomwright scripts are
   * checked against the coordinator's subcommand rules (`COORDINATOR_ALLOWED_SUBCOMMANDS` /
   * `COORDINATOR_DENIED_SUBCOMMANDS`, `loomwright-scripts.ts`) instead of the safe-mode ones. Set only by the kernel's
   * frozen `AUTOMATE_PARALLEL_RUN_POLICY`, never by a charter or settings file.
   */
  readonly loomwrightLaneCoordinator?: boolean;
  /**
   * The checks a run session may run as declared (phase 8 item 25d): each one command line's parsed words, read at
   * launch from the repo's base branch (`automate/declared-checks.ts`: workflow `run:` lines, `npm test`,
   * `npm run <script>`). In a run policy (`loomwrightScripts` set) a Bash command no prefix admits whose words are
   * exactly one of these is allowed `declared_check` (`decideToolUse`). Set only by the kernel's launch
   * (`automate/launch.ts`) for a `backlog`, `resume` or `review_pr` run, never by a charter or settings file. Present
   * and empty: the repo declares nothing the kernel admits, and the run's system prompt says so (`runSystemPrompt`).
   */
  readonly declaredChecks?: readonly (readonly string[])[];
  /**
   * The base commit `declaredChecks` was read at (a full commit id), named in the run's system prompt; absent when no
   * base resolved. Set only by the kernel's launch with `declaredChecks`, never by a charter or settings file.
   */
  readonly declaredChecksBase?: string;
  /**
   * D114: why a coordinator wake started this session, when a kernel run step's end failed or reported STOPPED: the
   * kernel's note naming the step, its exit and log, with the step's last line wrapped as data (`stepWakeNote`).
   * Appended to the run's system prompt (`runSystemPrompt`). Set only by the kernel's launch for a coordinator wake
   * that names its step (`wake_step`), never by a charter or settings file.
   */
  readonly runWakeNote?: string;
  /**
   * D96: a project Manager's wake reads only inside these roots and repos (`./read-scope.ts`), and lists the kernel's
   * GitHub read tools for those repos. Set only by the brain handler for a Manager wake (`managerReadScope`) and by the
   * check of a question card (D199, `projectReadScope`), never by a charter or a settings file.
   */
  readonly readScope?: ReadScope;
  /**
   * D199: the session is offered only the tools `allowedTools` names, built-in and kernel alike, instead of every tool
   * with the gate refusing the rest. D248 made that the rule for every session but a Loomwright run (`./tool-list.ts`), so
   * this matters only beside `loomwrightScripts`. Set by a question card's check and a talk. The gate
   * still decides every call; this only narrows what the session is told it has (`docs/evidence/p24-only-listed-tools.md`).
   */
  readonly onlyAllowedTools?: true;
  /**
   * D232: this session answers something the owner said out loud, so the gate holds each change until their yes
   * (`./talk-hold.ts`). Set only by the brain handler, never by a charter or a settings file. It only narrows.
   */
  readonly talk?: TalkPolicy;
  /**
   * D230: a session that reads web pages in Studio's browser (`../browser/looking.ts`), so what it reads may try to turn
   * it. It gets nothing it wasn't named: no connector or proxy tool of the agent it works for, and no Loomwright plugin.
   * No text of it is kept: the session log says only which tools ran, and the CLI writes no transcript. It can't be
   * resumed. Set only by `LOOKING_POLICY`, never by a charter or a settings file. It only narrows.
   */
  readonly looking?: true;
  /**
   * The exact absolute paths `bash <path>` may run (`matchLoomwrightScript`,
   * `loomwright-scripts.ts`): `loomwrightScripts` under the install the
   * session loads, each a regular file whose realpath is that install's
   * `scripts/<name>` (`loomwrightScriptPaths`). Filled by the session manager
   * alone, like `mode` and `connectors`, at start and at each resume from the
   * row's recorded install (a caller's value is dropped); absent when the
   * policy names no script.
   */
  readonly admittedScriptPaths?: readonly string[];
}

/** Every permission mode except `bypassPermissions`, which the kernel never sets (D5). */
export type AllowedPermissionMode = Exclude<PermissionMode, "bypassPermissions">;

export interface StartSessionParams {
  readonly agent: string;
  readonly task?: number;
  readonly prompt: string;
  /** Pictures beside the words, for a session that looks and for no other (D302). They are kept nowhere. */
  readonly pictures?: readonly SessionPicture[];
  /** Required, no default: the CLI's default model is Opus (Q1). */
  readonly model: string;
  /**
   * The agent's saved effort (D197, `effort.ts`), as its settings file holds it: sent to the SDK when it is a level the
   * session's model takes, else left out and said so in the `session_effort` event. Absent or null ⇒ the model's own
   * default. A caller passes it only for a session on the agent's own model, never for a playbook's.
   */
  readonly effort?: string | null;
  /** Required, no default (Q5). `bypassPermissions` is refused at runtime too. */
  readonly permissionMode: AllowedPermissionMode;
  readonly cwd: string;
  readonly policy: ToolPolicy;
  /**
   * Close the input after the first `result`, so the CLI finishes and exits
   * (default `true`). A caller that keeps the session open passes `false`.
   */
  readonly closeInputOnResult?: boolean;
  /**
   * The playbook this session runs for (`playbooks.id`, migration 13), recorded
   * on its row as `sessions.playbook`. A positive integer naming an existing
   * playbook; absent for a session that is not a playbook's (the row reads null).
   */
  readonly playbook?: number;
  /** The playbook version it runs, recorded as `sessions.playbook_version`. A positive integer; absent ⇒ null. */
  readonly playbookVersion?: number;
  /**
   * A dry run (`docs/architecture/dry-run.md`): the gate runs only read-only
   * calls (`sessions/dry-run.ts`), denies every other call the policy and the
   * rail would let through with reason `dry_run` and records it as a would-do
   * entry, and `SessionHandle.dryRun` resolves to the report. It only narrows
   * the policy and the rail: never an approval, never a grant consumed. Recorded
   * as one `session_dry_run` event, so every resume of the session is a dry run
   * too. A boolean when given; absent or `false` ⇒ a real run.
   */
  readonly dryRun?: boolean;
  /**
   * Only with `dryRun: true` (`invalid_params` otherwise): the dry run takes
   * draft mode's path for an outward call whatever `playbooks.mode` says. The
   * manager sets the session policy's `mode` to `draft`, so an outward call is
   * denied `draft_mode` and recorded as a draft output instead of becoming a
   * `held` would-do entry; any other non-read-only call is still a would-do
   * entry. It only narrows: the never boundary and a rail deny still win, and
   * no approval is written. Recorded in the `session_dry_run` event's payload,
   * so every resume of the session is forced-draft too. A boolean when given;
   * absent or `false` ⇒ an ordinary dry run.
   */
  readonly forceDraft?: boolean;
  /**
   * Continue an earlier session's SDK conversation in this NEW session (thread
   * continuity, `docs/architecture/brain.md`): the id of a `sessions` row that
   * has ended (`completed`, `failed`, `failed:auth` or `stopped`, no kill left
   * incomplete) of the same `agent`, with an SDK session id. The new row gets
   * that SDK session id and the SDK options carry `resume: <it>` instead of a
   * fresh `sessionId`; everything else (admission as a `start`, policy, auth,
   * Loomwright) is exactly a start's. Refused before admission or any row:
   * `not_found` (no such row), `not_resumable` (another agent, no SDK session
   * id, live or not ended, a kill left incomplete, or another session on the
   * same SDK conversation still live or resumable: one CLI per conversation) and `cwd_changed` (the
   * cwd resolves elsewhere than the row's recorded `sessions.cwd`). A session
   * whose resume finds the SDK conversation gone (the CLI's first message is
   * an error result `No conversation found with session ID: …`, before
   * `system/init`) ends `failed` with reason `conversation_gone`. A positive
   * integer when given; absent ⇒ a fresh conversation.
   */
  readonly continueFrom?: number;
  /**
   * Loomwright's PR claim holder for this session (phase 8 item 28g), set as
   * `LOOMWRIGHT_CLAIM_HOLDER` in its environment (`kernel-env.ts`); only an
   * `/automate` run session's launch passes one. It must start `loomwright@`
   * and match Loomwright's holder rule (`invalid_params` otherwise). Absent ⇒ the
   * session's environment carries no holder, an inherited one included.
   */
  readonly claimHolder?: string;
  /**
   * Loomwright's PR claim scope for this session (phase 8 item 28l), set as `LOOMWRIGHT_CLAIM_OWNERS` in its
   * environment (`kernel-env.ts`): `studio.claim-off` (`CLAIM_OFF_OWNERS`), which the run launch passes for a
   * playbook whose `pr_claim` is `off`, or one GitHub login, the run's repo owner, which it passes for `on`
   * (`claimOwnersFor`). Anything else, or a value without `claimHolder`, is `invalid_params`. Absent ⇒ the session's
   * environment carries no scope, an inherited one included, which Loomwright 19 reads as out of scope (a page run).
   */
  readonly claimOwners?: string;
  /**
   * lq8 (D60): `run` starts the session on the kernel's run provider (`SessionManagerOptions.runAuthProvider`, the
   * owner's choice for Loomwright's work) when one is configured, else on the session provider. Only the kernel's run
   * launch (`automate/launch.ts`) passes it. Absent: the session provider.
   */
  readonly authUse?: "run";
  /** D78: admit beside the agent's live run sessions (`AdmissionRequest.besideRuns`). Only a Manager wake passes it. */
  readonly besideRuns?: boolean;
  /**
   * D160: why the kernel starts this session (`./start-reason.ts`), written on the row as `sessions.start_reason` and
   * `sessions.start_detail_json` in the insert that creates it. Absent reads `other`; a malformed one is `invalid_params`.
   * A resume keeps the row's reason.
   */
  readonly startReason?: StartReason;
  /**
   * Called with each piece of the reply's text as the model writes it (the SDK's partial messages, asked for only when
   * this is given): `fresh` on the first piece of a new block of text, which replaces what came before. A subagent's
   * text and the model's thinking never reach it. The session's result is the reply; this is only for showing it early.
   * `whole`: the block is finished, and `text` is empty. The session itself ends seconds later.
   */
  readonly onText?: (text: string, fresh: boolean, whole?: boolean) => void;
}

export interface ResumeSessionParams {
  /** The agent's saved effort now, as at a start (`StartSessionParams.effort`): a resume does not remember the earlier level. */
  readonly effort?: string | null;
  /** Defaults to `DEFAULT_RESUME_PROMPT`. */
  readonly prompt?: string;
  readonly permissionMode: AllowedPermissionMode;
  readonly cwd: string;
  /** The policy is not persisted in phase 1, so the caller passes it again. */
  readonly policy: ToolPolicy;
  readonly closeInputOnResult?: boolean;
  /**
   * Written to the row's `sessions.playbook` / `sessions.playbook_version` when
   * given (same rules as `StartSessionParams`), once the resume goes ahead; an
   * absent one leaves the row's value unchanged.
   */
  readonly playbook?: number;
  readonly playbookVersion?: number;
  /**
   * Resume as a dry run (same meaning as `StartSessionParams.dryRun`). A dry
   * run only narrows, so a session that STARTED as a dry run (its
   * `session_dry_run` event) resumes as one whatever this says; `true` makes
   * this resume of a real session a dry run too (that resume only).
   */
  readonly dryRun?: boolean;
  /** As `StartSessionParams.claimHolder`: every attempt of this resume carries it. Absent ⇒ none. */
  readonly claimHolder?: string;
  /** As `StartSessionParams.claimOwners`: every attempt of this resume carries it. Absent ⇒ none. */
  readonly claimOwners?: string;
  /** D78: as `StartSessionParams.besideRuns`, on every attempt of this resume. */
  readonly besideRuns?: boolean;
  /** As `StartSessionParams.onText`, on every attempt of this resume. */
  readonly onText?: (text: string, fresh: boolean, whole?: boolean) => void;
}

/** Resume is retryable, up to this many attempts in total (AC6). */
export const MAX_RESUME_ATTEMPTS = 3;

/** `SessionManagerOptions.stopGraceMs` when unset. */
export const DEFAULT_STOP_GRACE_MS = 2_000;

export const DEFAULT_RESUME_PROMPT = "The kernel restarted. Continue the task from where you left off.";

export interface SessionHandle {
  /** `sessions.id`. */
  readonly id: number;
  readonly sdkSessionId: string;
  /** The process group id, when the spawn ran synchronously inside `query()` (it does with the real SDK). */
  readonly pgid: number | undefined;
  /**
   * Settles with the terminal status. Never rejects. `failed` with reason
   * `kill_incomplete` when the kernel could not confirm the group gone.
   * A resume whose retry attempt was refused admission (item 06) settles with
   * `interrupted`: nothing was launched and the session stays resumable.
   */
  readonly done: Promise<SessionStatus>;
  /**
   * Settles when `done` settles. Never rejects. The `result` text of the
   * session's last successful `result` message (`subtype` `success`, not
   * `is_error`, not cut short, D266) from its last attempt, when the session ended `completed`;
   * empty only when none of them had words.
   * `null` for any other terminal status (failed, stopped, interrupted, …) or
   * when no successful result came. Held in memory only: nothing is persisted.
   */
  readonly result: Promise<string | null>;
  /**
   * Settles when `done` settles. Never rejects. The dry-run report for a
   * dry-run session (`StartSessionParams.dryRun`, or a resume that runs as
   * one), `null` for a real run. Held in memory only, per handle: it covers
   * this `startSession`/`resumeSession` call's attempts, so a resume's report
   * starts empty. Always set by `SessionManager`; optional in the type only
   * so a stand-in handle need not carry it.
   */
  readonly dryRun?: Promise<DryRunReport | null>;
}

/**
 * One call a dry-run session would have made, recorded instead of run
 * (`sessions/dry-run.ts` `classifyDryRunCall`). Untrusted data throughout.
 *
 * - `tool`: the tool name.
 * - `input_summary`: the Bash command, or the tool input as JSON, truncated to
 *   `DRY_RUN_INPUT_SUMMARY_CHARS` (500). Data only: never executed or interpolated.
 * - `would`: `held` when a real run would have held it for the owner's
 *   approval (the rail's outward set), `run` when it would have run.
 * - `reason`: always `dry_run`, the reason its `tool_decision` event records.
 * - `action`: for `held`, the rail's approval action (for example `gh pr comment`).
 */
export interface WouldDoEntry {
  readonly tool: string;
  readonly input_summary: string;
  readonly would: "run" | "held";
  readonly reason: "dry_run";
  readonly action?: string;
}

/**
 * What a dry-run session reports when it ends (`SessionHandle.dryRun`).
 *
 * - `wouldDo`: every would-do entry, in call order, from every launch attempt
 *   of this `startSession`/`resumeSession` call. A resume's report starts
 *   empty: entries from before a kernel restart survive only as
 *   `tool_decision` events with reason `dry_run`.
 * - `finalText`: the same text `SessionHandle.result` resolves to.
 * - `usage`: the LAST `result` message's `modelUsage`, normalised per model
 *   as the budget meter reads it (`UsageTotals`). It is the SDK session's
 *   cumulative total, so results are never added together; empty when no
 *   result came. Advisory: the budget meter observes a dry-run session's
 *   messages like any session's and stays the accounting source.
 */
export interface DryRunReport {
  readonly wouldDo: readonly WouldDoEntry[];
  readonly finalText: string | null;
  readonly usage: Readonly<Record<string, UsageTotals>>;
}

export type SessionErrorCode =
  | "invalid_params"
  | "forbidden_permission_mode"
  | "loomwright_not_found"
  /**
   * The Loomwright install's `capabilities.json` contract is missing, unreadable,
   * not JSON, invalid or too old, or its host switch would overwrite an auth
   * variable (D32): refused before anything starts, one `session_refused` event.
   */
  | "loomwright_contract"
  /** The Loomwright install's contract has no `host_switch`, and Studio runs Loomwright only in host mode (D32): refused before anything starts, one `session_refused` event. */
  | "loomwright_no_host_switch"
  | "not_resumable"
  | "not_found"
  | "not_live"
  | "not_abandonable"
  | "admission_refused"
  /** `cwd` is inside a macOS-protected folder (D31, `PROTECTED_LOCATIONS`): refused before anything starts. */
  | "protected_cwd"
  /** The session's folder, Studio's data folder or the home folder is not a plain `/…` path, or is on a Windows drive (D238): refused before anything starts, one `session_refused` event. */
  | "folder_unreadable"
  /**
   * A resume's `cwd` resolves (`resolvedPath`) to another folder than the one
   * recorded on the session's row (`sessions.cwd`, migration 15): refused
   * before admission, auth or any spawn, one `session_refused` event, the row
   * unchanged. A row with no recorded cwd (from before migration 15) is never
   * compared.
   */
  | "cwd_changed"
  /**
   * A live playbook session whose agent holds `github: write` could not get its
   * down-scoped GitHub token (no minter wired, the playbook has no repos
   * (its poll trigger names none and it has no `target_repo`), or the mint failed): refused before any spawn, one
   * `session_refused` event `{reason, detail}` (a resume's carries the session's
   * id, and its row is unchanged). Fail closed: the session never runs without
   * the token it was granted, and never with a broader one.
   */
  | "github_token_unavailable"
  /**
   * `stopAll` (the kill switch or a graceful shutdown) ran while a start or
   * resume was awaiting its GitHub token mint: refused after the mint, no row,
   * no spawn, nothing installed (a resume's row unchanged), one
   * `session_refused` event `{reason}`.
   */
  | "stopped_while_starting"
  /** The key fence (D235) can't be put around a session that can run commands: it does not start, and never runs without it. */
  | "fence_unavailable"
  /** D259: a lane can't start beside a boxed session. */
  | typeof PROJECT_BUSY;

/** A session request the kernel refused. `code` is stable; the message is for humans. */
export class SessionError extends Error {
  readonly code: SessionErrorCode;

  constructor(code: SessionErrorCode, message: string) {
    super(message);
    this.name = "SessionError";
    this.code = code;
  }
}

/** What a session is about to do when admission is asked: begin new work, or continue existing work. */
export type AdmissionKind = "start" | "resume";

/**
 * What the manager asks its `admission` check before a start or resume. Built
 * from the start params (or, for a resume, the stored row) and the auth
 * provider: there is one provider, so a refusal never makes the kernel try
 * another (no rotation, D28).
 */
export interface AdmissionRequest {
  readonly kind: AdmissionKind;
  /** Nullable because `sessions.agent` is: a resume of a row with no agent. */
  readonly agent: string | null;
  /** The auth provider's live account label: display text only, never a key. */
  readonly account: string;
  /** The auth provider's stable `id`: the key admission checks parks on. */
  readonly provider: string;
  readonly task: number | null;
  /**
   * The playbook the session runs for (`sessions.playbook`, a positive id): on
   * a start its `StartSessionParams.playbook`, on a resume and on every resume
   * retry the playbook it resumes for. The manager sets the key only for a
   * playbook's session and leaves it out otherwise, so a request that is not a
   * playbook's keeps exactly the five fields above. `null` reads as absent; it
   * is allowed so the playbook gate's request (`PlaybookAdmissionRequest`,
   * `playbook: number | null`) extends this one.
   */
  readonly playbook?: number | null;
  /**
   * The id of the session a `resume` request resumes (on the resume and on
   * every resume retry); absent on a `start`. Admission leaves that session's
   * own row out of the agent's live-session count, so a session's own retry
   * (its row `starting`) or the resume of its own `orphaned` row never
   * refuses itself on `sessions_at_once`. A `resume` without it counts every
   * live row (fail closed).
   */
  readonly session?: number;
  /**
   * D78: a project Manager's wake (`../brain/handler.ts`, from a kernel-written `lw-manager-*` queue ref) is admitted
   * beside the Manager's own run sessions: the agent's `sessions_at_once` count leaves out its live kernel run sessions
   * (a page run's coordinator, D56), so a lane question raised while the coordinator runs is answered then, not after it
   * ends. Every other live session of the agent still counts. Absent: every live row counts, as before.
   */
  readonly besideRuns?: boolean;
  /**
   * D93: the session's working folder, on a start and on a resume's first admission (never a retry attempt of a
   * session already running). Only the update hold reads it (a start inside a saved workspace waits while the hold is
   * on); the budget ignores it.
   */
  readonly cwd?: string;
}

/**
 * Why admission refused: the account is parked at its cap, the agent reached
 * its daily token limit or its sessions-at-once limit, the agent's settings
 * file is invalid or missing (its limits cannot be read, so it is refused
 * rather than read as unlimited), the session's playbook reached its own
 * daily token limit (`token_limit_per_day`), or the owner paused new work
 * (`paused`, the kernel's check before the budget's; `retryAt` is `null`), or
 * the kernel is about to stop (`restarting`): it restarts to apply the owner's auth switch (D42), or its host asks it to
 * rest because on Windows another kernel is about to take its place (D276), or the owner's Discard attempt is
 * clearing the run's checkout (`discard_running`, 23s: thrown by the `automate-run` launch itself, never by the
 * budget, so the deferred launch runs once the Discard ends; `../automate/launch.ts`).
 */
export type AdmissionRefusalReason =
  | "cap_parked"
  | "agent_daily_limit"
  | "agent_sessions_at_once"
  | "settings_invalid"
  | "settings_missing"
  | "playbook_daily_limit"
  /** D327: a stop at five times a token limit waits for the owner, or they ended it for today (`budget/token-limits.ts`). */
  | "limit_stop"
  | "limit_stop_ended"
  | "paused"
  | "restarting"
  | "discard_running"
  /** D93: the owner's Loomwright update hold is on, and this session would start in a saved workspace or is a Manager wake (`loomwright/update-hold.ts`). */
  | "update_hold"
  /** D223: a Manager wake while the Mac is in a short background wake (`health/mac-state.ts`). */
  | "mac_short_wake"
  /** 28m: the launch's playbook is a draft waiting for the owner's review; the enable wakes it (`playbooks/store.ts`). */
  | "playbook_draft"
  /** D268: the message's chat has a session at work, and a chat an answer came back to has one at a time (`brain/answers.ts`). */
  | "chat_busy"
  /** lq1 (D55): the run launch waits in the kernel's run queue (its checkout busy, or not its turn); `automate/run-queue.ts`. */
  | "run_queued"
  /** D259: on a PC, other work has the project (`project-hold.ts`). */
  | typeof PROJECT_BUSY;

export const PROJECT_BUSY = "project_busy";

/**
 * The admission verdict. A refusal carries when to try again (ISO-8601), or
 * `null` when the reset time is unknown.
 */
export type AdmissionDecision =
  | { readonly admitted: true }
  | { readonly admitted: false; readonly reason: AdmissionRefusalReason; readonly retryAt: string | null };

/**
 * Admission refused a start or resume (budget or cap, item 06). Thrown before
 * any row, status change or spawn; the caller parks the work until `retryAt`.
 */
export class AdmissionRefusedError extends SessionError {
  readonly reason: AdmissionRefusalReason;
  readonly retryAt: string | null;

  constructor(reason: AdmissionRefusalReason, retryAt: string | null, message: string) {
    super("admission_refused", message);
    this.name = "AdmissionRefusedError";
    this.reason = reason;
    this.retryAt = retryAt;
  }
}

/** One `sessions` row as stored. */
export interface SessionRow {
  readonly id: number;
  readonly agent: string | null;
  readonly task_id: number | null;
  readonly sdk_session_id: string | null;
  readonly status: string;
  readonly model: string | null;
  readonly pgid: number | null;
  readonly auth_account: string | null;
  /** lq8 (D60): the auth provider id the session ran on; `null` for a row from before migration 33 (the session provider). */
  readonly auth_provider?: string | null;
  readonly loomwright_path: string | null;
  /**
   * The group leader's start time (ISO-8601, 1 s resolution) read with `ps`
   * after `pgid` was written (asynchronously: it lands a moment later); `null`
   * when it could not be read (or the kernel died before it was). The reaper kills a live group only when its
   * leader still has this start time (migration 4); with `null` a live group
   * is left alone and the row `orphaned`.
   */
  readonly leader_started_at: string | null;
  /** D123: the pid of the kernel that started the group `pgid` names; null on a row from before it was recorded. */
  readonly owner_pid: number | null;
  /**
   * When a live kernel's kill of the recorded group last gave up or errored
   * (ISO-8601), or `null`. While set on a terminal row, every `reapOrphans`
   * retries the kill (migration 5); cleared once the group is confirmed gone
   * or proven foreign, and whenever a new group is recorded.
   */
  readonly kill_incomplete_at: string | null;
  /** The playbook the session runs for (`playbooks.id`, migration 13), or `null` for a session that is not a playbook's. */
  readonly playbook: number | null;
  /** The playbook version it runs, or `null`. */
  readonly playbook_version: number | null;
  /**
   * The session's working directory as a realpath (`resolvedPath`: symlinks
   * resolved as far as it exists, a `/System/Volumes/Data` prefix removed),
   * written by the insert that creates the row (migration 15); `null` for a
   * row from before migration 15. The SDK gets the cwd as given; only this
   * record is resolved.
   */
  readonly cwd: string | null;
  readonly started_at: string | null;
  readonly ended_at: string | null;
  readonly updated_at: string;
}

/**
 * Process `pgid` as `ps` reports it. `absent` only when `ps` positively said
 * there is no such process; a failed `ps` throws instead (see `readGroupLeader`).
 */
export type GroupLeader =
  | { readonly status: "absent" }
  | { readonly status: "present"; readonly command: string; readonly startedAtMs: number };

/** One process in a `snapshotProcessTable` snapshot (`ps -A`). */
export interface ProcessEntry {
  readonly pid: number;
  readonly ppid: number;
  readonly pgid: number;
  /** From `lstart` (1 s resolution, read with `TZ=UTC`). */
  readonly startedAtMs: number;
  /** `comm`: the full executable path on macOS, a name of at most 15 characters on Linux procps. */
  readonly command: string;
}

/** Every process on the host at one instant. */
export type ProcessTable = readonly ProcessEntry[];

/** What `spawnClaudeCodeProcess` receives from the kernel besides the SDK's own options. */
export interface SpawnHooks {
  /** Called synchronously with the new group's id (the leader's pid), right after the spawn. */
  readonly onSpawn?: (pgid: number) => void;
  /** Receives everything the child writes to stderr. The spawner drains stderr either way. */
  readonly stderrTail?: StderrSink;
  /** The session's sign-in key, handed over on its own pipe and never in the environment (`credential-pipe.ts`, D235). */
  readonly credential?: string;
}

/** Where the spawner copies the child's stderr. */
export interface StderrSink {
  append(chunk: Buffer | string): void;
}

export type SpawnFn = (options: SpawnOptions, hooks: SpawnHooks) => SpawnedProcess;

/**
 * The part of the SDK's `Query` the manager uses. The real `query()` returns a
 * `Query`, which satisfies this; tests pass a fake.
 */
export interface QueryHandle extends AsyncIterable<SDKMessage> {
  close(): void;
  /**
   * The CLI's own count of the conversation's context (the SDK's `Query.getContextUsage`, a control request). Optional
   * so a test fake may leave it out; the session manager then records only the per-call reading
   * (`./context-size.ts`).
   */
  getContextUsage?(): Promise<{ readonly totalTokens: number; readonly rawMaxTokens: number }>;
}

export type QueryFn = (params: { prompt: AsyncIterable<SDKUserMessage>; options: Options }) => QueryHandle;

/** Cancel a scheduled callback. */
export type CancelTimer = () => void;

/** Every side effect the manager has, injectable for tests. */
export interface SessionManagerDeps {
  /** Defaults to the SDK's `query`. */
  readonly query?: QueryFn;
  /** Defaults to `spawnInNewProcessGroup`. */
  readonly spawn?: SpawnFn;
  /** Defaults to `killProcessGroup`: `true` when signalled, `false` when the group is already gone. */
  readonly killGroup?: (pgid: number, signal: NodeJS.Signals) => boolean;
  /** Defaults to `isProcessGroupAlive`. */
  readonly isGroupAlive?: (pgid: number) => boolean;
  /** Defaults to `readGroupLeader`: throws when `ps` failed, never reports that as `absent`. */
  readonly readGroupLeader?: (pgid: number) => GroupLeader;
  /**
   * D123: the parent pid of a group's leader, for the reaper's "the kernel that started it still runs it" check. Defaults to
   * `readParentPid`, or, when `readGroupLeader` is injected without it, to nothing (no owner is read: a fake pgid
   * never reaches the real `ps`). Throws when `ps` failed.
   */
  readonly readParentPid?: (pid: number) => number | undefined;
  /** D123: whether a process runs. Defaults to `isProcessAlive`. */
  readonly isProcessAlive?: (pid: number) => boolean;
  /**
   * The leader probe at spawn, which must not block the event loop. Defaults
   * to `readGroupLeaderAsync`, or, when only `readGroupLeader` is injected, to
   * that function wrapped in a promise (so a fake never reaches the real `ps`).
   * Rejects when `ps` failed, never resolves that as `absent`.
   */
  readonly readGroupLeaderAsync?: (pgid: number) => Promise<GroupLeader>;
  /**
   * One `ps -A` snapshot of every process, without blocking the event loop:
   * the tool-group poll and the reaper walk the CLI's descendants in it
   * (H08). Rejects when `ps` failed. Defaults to `snapshotProcessTable`, or,
   * when `readGroupLeader` is injected without it, to nothing at all: no poll
   * runs and no descendant is ever recorded (a fake never reaches the real
   * `ps`, and a test that does not ask for the poll gets no timer).
   */
  readonly snapshotProcesses?: () => Promise<ProcessTable>;
  /** Resume backoff, and a waiting owner question's poll (28o). Defaults to a real timer. */
  readonly sleep?: (ms: number) => Promise<void>;
  /** 28o: how often a waiting owner question reads its approval. Defaults to 1000 ms. */
  readonly questionPollMs?: number;
  /** Bounded waits, the kill-until-gone rounds and the auth kill timer. Defaults to `setTimeout`/`clearTimeout`. */
  readonly schedule?: (fn: () => void, ms: number) => CancelTimer;
  /** Defaults to `() => new Date()`. */
  readonly now?: () => Date;
  /** Defaults to `node:crypto` `randomUUID`. */
  readonly randomUUID?: () => string;
  /** The home dir `PROTECTED_LOCATIONS` are under (D31, the `protected_cwd` refusal). Defaults to `os.homedir()`. */
  readonly homeDir?: string;
  /**
   * The key fence (D235) around a session that can run commands. Defaults to this platform's own whenever `spawn` is the
   * real one, so no composition can forget it; with an injected `spawn` nothing real starts, and there is none.
   */
  readonly fence?: Fence;
  /** D259: the programs that still run for a session, asked only where the fence is `alone`. Defaults to Linux's own answer. */
  readonly runningPrograms?: () => readonly RunningFor[];
  /**
   * D88: the pids that still carry a session's `GH_CONFIG_DIR` (`<dir>/gh`),
   * so an ended session's GitHub token stays while a detached helper uses it.
   * Rejects when it cannot tell. Defaults to `pidsHoldingEnv("GH_CONFIG_DIR", …)`,
   * or, when `readGroupLeader` is injected without it, to nothing: every ended
   * session's directory is removed at once (a fake never reaches the real `ps`).
   */
  readonly githubTokenHolders?: (ghDir: string) => Promise<readonly number[]>;
}

export interface SessionManagerOptions {
  /** D327: asked before each tool call is judged; waits while a stop at a token limit covers the session (`../budget/token-limits.ts`). A throw refuses the call. */
  readonly beforeTool?: (sessionId: number, tool: string, gone: () => boolean) => Promise<HoldAnswer>;
  readonly store: Store;
  readonly authProvider: AuthProvider;
  /**
   * lq8 (D60): the run provider, the owner's choice for Loomwright's work (`config/auth.json` `runs_provider`, for
   * example `cli-login`). A start with `authUse: "run"` runs on it; every other session on `authProvider`. Each row
   * records the provider it ran on (`sessions.auth_provider`), and a resume runs on that same provider. Absent, or the
   * same id as `authProvider`: every session runs on `authProvider`.
   */
  readonly runAuthProvider?: AuthProvider;
  /**
   * The configured Loomwright plugin dir. When set (non-empty) it wins, and it
   * must hold a valid `capabilities.json`; when unset, the active install named
   * by `installed_plugins.json` is used (D32). The plugin cache is never scanned.
   */
  readonly loomwrightPath?: string;
  /** Claude Code's record of installed plugins. Defaults to `~/.claude/plugins/installed_plugins.json`. */
  readonly installedPluginsPath?: string;
  /** The environment the auth provider builds the child's from. Defaults to `process.env`. */
  readonly baseEnv?: BaseEnv;
  /** D235: the port of the kernel's own API, which the fence closes to every session. Read at each start: the API opens after this manager is built. */
  readonly apiPort?: () => number | undefined;
  /** D235: notes what the fence would refuse a Loomwright run. Absent: runs start as they are. */
  readonly runNotes?: Pick<RunNotes, "wrap">;
  /** D321: the boxes of projects, in Studio's Linux only. */
  readonly projectBox?: ProjectBox;
  /** How long `stopSession` waits after closing the input before killing the group. Default `DEFAULT_STOP_GRACE_MS` (2 000 ms). */
  readonly stopGraceMs?: number;
  /** After the first auth-failure signal, the group is killed within this long. Default 30 000 ms. */
  readonly authTimeoutMs?: number;
  /**
   * The longest the kernel holds a session's input open past a result while its CLI reports live background work
   * (bug 7). Default `BACKGROUND_WAIT_CEILING_MS` (two hours).
   */
  readonly backgroundWaitCeilingMs?: number;
  /**
   * Backoff before each resume retry: attempt `n + 1` waits `resumeBackoffMs[n - 1]`.
   * Default `[1_000, 2_000, 4_000]`; with at most `MAX_RESUME_ATTEMPTS` (3) attempts
   * only the first two delays are used.
   */
  readonly resumeBackoffMs?: readonly number[];
  /**
   * Called for every SDK message of every session. An observer that throws is
   * recorded as an `observer_error` event and never breaks the session.
   */
  readonly onMessage?: (sessionId: number, message: SDKMessage) => void;
  /**
   * The session output observer (phase 5: the console's `recordSessionOutput`),
   * called for every SDK message of every session, right after `onMessage`.
   * An observer that throws is recorded as an `observer_error` event (its
   * payload names `observer: "onOutput"`) and never breaks the session; one
   * observer's throw never skips the other.
   */
  readonly onOutput?: (sessionId: number, message: SDKMessage) => void;
  /**
   * Asked before every start and resume, after the request is validated and
   * before anything else happens (no auth env, row, status change or spawn).
   * A refusal throws `AdmissionRefusedError`; a check that throws fails the
   * request closed with its own error. Asked again (as a `resume`) before each
   * retry attempt of a resume, where a refusal or a throw returns the session
   * to `interrupted` instead of launching. A playbook's session's request
   * names its playbook (`AdmissionRequest.playbook`); any other request
   * carries no `playbook` key. Absent: every request is admitted.
   */
  readonly admission?: (request: AdmissionRequest) => AdmissionDecision;
  /**
   * The in-process MCP servers a session gets (item 07: the `kernel` server).
   * Called once per launch attempt, never once per start or resume: a resume
   * retries launches, and an SDK server instance holds a live connection that
   * cannot be reused, so every `query()` gets fresh servers. The result is
   * passed as `options.mcpServers`. Absent: no `mcpServers` option at all.
   * Tool gating is unchanged: the `PreToolUse` gate and the session's
   * `ToolPolicy` (which lists e.g. `mcp__kernel__kernel_task_create`).
   */
  readonly mcpServers?: (ctx: McpServersContext) => Record<string, McpServerConfig>;
  /** D197: the effort levels provider `providerId`'s model list says `model` takes; `undefined` when it does not say. Never starts a read. */
  readonly effortLevelsOf?: (providerId: string, model: string) => readonly string[] | undefined;
  /**
   * The pre-hold check for a call to a tool in `ALWAYS_HELD_TOOLS` (phase 3
   * item 07, `docs/architecture/approvals.md`). Asked by the gate only after
   * the policy allowed the call and the rail answered `outward`, before the
   * hold, and never in a dry-run session. It can only narrow: `refuse` denies
   * the call (`held_refused`, no approval, no grant consumed), `display` holds
   * it as today with that text on the `approval_requested` event, `undefined`
   * holds it as today. A throw, or any other answer, denies it
   * `kernel_gate_error`. Absent: every such call is held as today.
   */
  readonly heldToolCheck?: HeldToolCheck;
  /**
   * D95: the kernel's run-step starter (`./run-steps.ts`). When set, a call the gate allowed that is `Bash`
   * with `run_in_background: true`, in a session whose policy runs Loomwright scripts (a run session), except the lane
   * sampler, is not given to the CLI: the kernel starts it as a detached step with the session's own env and cwd, and
   * the call is denied `kernel_step` with the answer's `denyText`. A throw denies it `kernel_gate_error` (nothing ran).
   * Absent: such a call runs in the CLI as before.
   */
  readonly runSteps?: (request: { readonly sessionId: number; readonly command: string; readonly cwd: string; readonly env: ChildEnv }) => Promise<{ readonly step: string; readonly denyText: string }>;
  /**
   * S1: called once when the owner (or the project's Manager) approved session `sessionId`'s owner-question card
   * `approvalId`, before the waiting call gets its answer. The kernel delivers a card that mirrors a lane's question
   * to that lane here (`../loomwright/lane-card.ts`) and answers a line for the session, added to the answer's note so
   * the session doesn't try to pass it on itself; `undefined` adds nothing. A throw adds nothing and never fails the answer.
   */
  readonly questionAnswered?: (sessionId: number, approvalId: number) => Promise<string | undefined>;
  /**
   * D140: the held lanes' questions pending in the lane inbox of the runs session `sessionId` coordinates, read when its
   * question is held, so a question relaying one gets its labels (`../loomwright/lane-view.ts` `heldScopesOf`).
   * `undefined` (read synchronously) when the session coordinates no open linked run, so its hold doesn't wait. Absent
   * or throwing: none.
   */
  readonly heldScopesOf?: (sessionId: number) => Promise<readonly HeldScope[]> | undefined;
  /**
   * D140: a run session's `lane-answer` call that carries a decided card's answer (`./lane-answer-relay.ts`
   * `relayedCardOf`) is sent by the kernel instead, as that card's decider (`../loomwright/lane-card.ts`
   * `sendRelayedCardAnswer`); answers the text the denied call is told. Absent: the call runs as the session wrote it,
   * and only its record credits the card's decider.
   */
  readonly relayCardAnswer?: (sessionId: number, relay: CardRelay) => Promise<string>;
  /**
   * The connectors the owner granted `agent` (phase 6; the kernel reads them
   * from the agent's settings file). Asked at each start and resume; the
   * answer becomes the session's `ToolPolicy.connectors` and the `mcpServers`
   * factory's `connectors`. A throw grants none (fail closed: fewer tools).
   * Absent: every session's grants are `[]`.
   */
  readonly connectorsFor?: (agent: string) => readonly ConnectorKind[];
  /**
   * The session-facing names (`mcp__kernel__kernel_mcp_<r|w>_<kind>_<tool>`)
   * of the MCP connector proxy tools `agent`'s session lists, given the
   * session's `connectors` (`connectorsFor`'s answer; phase 8 item 22f): the
   * owner's per-tool grant becomes the session's permission. Asked at each
   * start and resume; the manager appends the answer to the session's
   * `ToolPolicy.allowedTools` in memory only (never the settings file, the
   * charter or a stored row), keeping only names under
   * `mcp__kernel__kernel_mcp_`, so it can never add any other tool. A throw,
   * or an answer that is not an array, grants none (fail closed: the policy
   * stays the caller's). Absent: no name is added. The listing (`mcpServers`)
   * is built per launch attempt, so a connector row that goes out of use
   * between the two leaves a policy name with no listed tool; a tool the
   * session does not list cannot be called, so this never widens anything.
   */
  readonly mcpProxyToolsFor?: (agent: string, connectors: readonly ConnectorKind[]) => readonly string[];
  /**
   * Whether the owner granted `agent` GitHub write (`connectors: {github:
   * "write"}` in its settings file; phase 8 item 04). Asked at each start and
   * resume of a live playbook's real session; a throw grants none (fail
   * closed). With the grant, the session needs a token from `sessionTokenMint`.
   * Absent: no session is granted write.
   */
  readonly githubWriteFor?: (agent: string) => boolean;
  /**
   * The port that mints a live, write-granted session's down-scoped GitHub
   * token (item 03's `mintSessionToken`). Absent: such a session is refused
   * `github_token_unavailable` (a composition without the daemon's deps wires
   * none; the daemon's deps wire it, `daemonKernelDeps`).
   */
  readonly sessionTokenMint?: SessionTokenMint;
}

/**
 * A pre-hold check's answer: refuse the call (the text is what the model
 * sees), or hold it with `display` for the owner (and the version the held
 * call is about, when it has one). `agentNote` (optional, non-empty) is what
 * the calling session is told after the held reason (a charter's open
 * readiness findings and the fix to propose); it is the session's text only,
 * never stored on the approval. Absent: the held reason is exactly as before.
 * `subject` (optional, 1 to `MAX_APPROVAL_SUBJECT` characters) names what the
 * held call is about (a charter call's `agent:<member id>`): it is stored on
 * the `approval_requested` event, and the hold withdraws every older pending
 * approval with the same subject (denied by the kernel, `replaced_by` the new
 * one; `withdrawReplaced`). Absent: nothing is withdrawn.
 */
export type HeldToolVerdict =
  | { readonly refuse: string }
  | { readonly display: string; readonly subjectVersion?: number; readonly agentNote?: string; readonly subject?: string };

/** `SessionManagerOptions.heldToolCheck`: synchronous, reads the store only. `undefined`: the tool declares no check. */
export type HeldToolCheck = (toolName: string, input: unknown, sessionId: number) => HeldToolVerdict | undefined;

/** What the `mcpServers` factory is told about the launch it builds servers for. */
export interface McpServersContext {
  /** The `sessions` row id (kept by a resume). */
  readonly sessionId: number;
  readonly agent: string | null;
  readonly task: number | null;
  /** D199: the only tools to offer, by session name, for a session whose policy says `onlyAllowedTools`. Absent: no narrowing. */
  readonly only?: readonly string[];
  /** The session's connector grants (`ToolPolicy.connectors`): the factory offers a `requiresConnector` tool only for these. */
  readonly connectors: readonly ConnectorKind[];
}

/**
 * The message of an admission refusal (`AdmissionRefusedError`), which the event loop keeps as a
 * parked row's `last_error`. One builder and one matcher (`admissionRefusalPattern`), so a release by
 * reason (a raised daily limit, `agents/roster.ts`) never drifts from the wording it matches.
 */
export function admissionRefusalMessage(kind: string, agent: string, account: string, reason: string, retryAt: string | null): string {
  return `${kind} refused for agent ${agent} on account ${account}: ${reason}` + (retryAt === null ? " (retry time unknown)" : ` until ${retryAt}`);
}

/** The SQL `LIKE` patterns matching any `admissionRefusalMessage` for `reason` (with a retry time, and without). */
export function admissionRefusalPatterns(reason: string): readonly [string, string] {
  return [`%: ${reason} until %`, `%: ${reason} (retry time unknown)`];
}

/** D114: the longest coordinator wake note a run policy carries (`ToolPolicy.runWakeNote`); D124: the launch joins notes within it. */
export const RUN_WAKE_NOTE_MAX = 4_000;
