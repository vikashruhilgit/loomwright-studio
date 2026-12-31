// The Loomwright cockpit's actions (lc-2, D53, AC6-AC10): what the owner, Wright or a signal may start in a saved
// workspace, in the mode the owner chose for it.
//
// What is an action (AC6). Every command the resolved contract lists and every guarded action it declares
// (`resolveCockpitContract`, `./cockpit-contract.ts`) is one; Studio adds none (`cockpitActionsOf`). An action the
// contract no longer lists is inert: a start answers `action_unknown` and nothing runs, and its stored mode row is
// kept (nothing deletes a mode row; a removed workspace keeps its own, D313).
//
// Who sets a mode (AC7). Only the owner, through `setCockpitMode`, which the owner console route calls
// (`set_by = 'owner'`). The kernel only ever narrows one (lc-4): `resetBroadenedAutoModes` sets an `auto` mode back
// to `ask` (`set_by = 'kernel'`) when a Loomwright update made that action's effect broader or changed it so the
// owner's Auto no longer covers it (it returned after a removal, changed kind, dropped `exclusive`, lost its
// always-Manual guard, or its script or args changed: `reconsent`, `./cockpit-updates.ts`), and never sets `auto`.
// This module contributes no tool and no `studio` subcommand, and it is the one kernel module that writes
// `loomwright_action_modes` (tested).
//
// How a start runs (AC8). The effective mode is the owner's stored mode (no row: `manual`), except that an action
// marked `manual_only` runs at once when the owner starts it and is `manual` for Wright and a signal (contract v2:
// "only the owner may start it"), and an action marked `never_from_host` or `owner_tap_only` (D225, whatever else it is
// marked), one that is the fix of a setup module whose input is secret, or a command start that needs a script the
// safety kernel never admits (`policy_blocked`,
// `NEVER_ADMITTED_SCRIPTS`: `janitor`, which needs `janitor-report.sh` and `proc-registry.sh`), is always `manual`.
// The owner's own Run of a `manual` action with no forced reason starts it now (the press is the consent):
// - `manual`: nothing runs and no row is written; the answer is one plain-words step (never a kernel id, a CLI line
//   or "run it yourself": only what Studio cannot do for the owner, `manualStep`) and any non-secret inputs it needs.
// - `ask`: one approval card holds the run (`requestApproval` with no session, agent `wright`), naming the project,
//   the action, its args, its effect class and what it changes, led by a plain summary and carrying the checkout as
//   `cwd` (D171; who started it is the run row's `started_by`, which the approval view reads); the run row waits
//   `awaiting_approval`.
//   `settleCockpitApproval` starts it only on the owner's `once`; any other decision ends it `denied`.
// - `auto`: it starts now, with no card.
// A `signal` start takes its args from the signal's own `resolve` and is deduped on the signal id and the signal's
// fingerprint (`signalFingerprint`, `./reports.ts`: the value its field reads, not the whole body) within one hit
// episode (`SIGNAL_DEDUPE_SQL`): a run already recorded for that pair answers that run and starts nothing, so within
// an episode a run starts only when the evaluated field changes. Once a fresh body reads the signal clear, the due work
// ends the episode (`endSignalEpisode`), and the next hit starts a new run even at the same value. A `refused` run and
// a run the kill switch ended consume nothing: the same pair starts once the switch (or the refusal) clears.
//
// What runs (AC9). A command is a kernel-launched session `/loomwright:<command> <args>`, agent `wright`, cwd the
// workspace, under the policy derived for that start from the install's declaration (`cockpitStartPolicy`,
// `./action-policy.ts`: the start's effect class, its declared scripts, the fixed never-admitted and held scripts), with
// Wright's own model, effort and permission mode (the owner's settings, read at each start through `deps.wrightSettings`).
// The session manager's admission (budget, cap), Stop / Kill, the rail and the approval gate all apply to it, and its
// tokens count against Wright. A guarded action runs its script by exact install path from the kernel:
// `janitor-act` through `actJanitor` as-is (`./attempt-leftovers.ts`, which confirms each acted row by a fresh
// `--json` read), after a fresh read refuses any picked row janitor would `force-unlock`; any other guarded action
// through `deps.guardedRunner`, each row then confirmed by a fresh report read (`deps.reportRowIds`; none given: the
// rows are `unconfirmed`, never `done`).
//
// Fixed exceptions, in every mode that runs (AC10): an arg that would merge (`--merge-parked`, `--auto-merge`,
// `auto-merge`, `--trust-unprotected`, `gate-eval`) is refused `merge_refused` (a cockpit start never reaches a
// merge; Loomwright's own gate stays the kernel's merge check's), `--force-unlock` / `force-unlock` is refused
// `force_unlock_refused`, an arg naming a path in the kernel's data dir is refused `protected_kernel_path`, and an
// `exclusive` command is refused `run_live` while the workspace's Loomwright run state reads live or a cockpit run of
// an exclusive command there has not ended, `run_state_unreadable` while it cannot be read (single drain, invariant
// 4). Nothing starts while the kill switch is engaged (`kill_switch`). A running command is the session manager's, so
// the kill switch's stop-all, Stop and Kill end it. A running guarded script reads the switch every
// `GUARDED_KILL_SWITCH_POLL_MS` and is stopped once it engages (`runGuarded`), and the owner's per-run Stop or Kill
// (`stopCockpitRun`, `POST /loomwright/action-runs/:id/stop|kill`) ends it as the session manager's would end a
// session: SIGTERM then SIGKILL after a grace, or SIGKILL now. Inside a session the rail still denies a direct
// `gh pr merge` (`merge_blocked`) under every cockpit policy. A refused start is recorded as a `refused` row.
//
// Every run is a `loomwright_action_runs` row with a status from `LOOMWRIGHT_ACTION_RUN_STATUSES`; its `args` column
// is the JSON envelope `{source: "cockpit", kind, args, input, signal?}` (so the row is marked `source: cockpit`), and
// a command's session gets one `loomwright_action_started` event (`source: "cockpit"`) when it starts and one
// `loomwright_action_ended` when it ends. `deps.onRunEnd` is told each run that ends (readiness re-runs after a fix).
// A kernel that stopped mid-run leaves a `running` row: `reconcileCockpitRuns` closes it from its session's row, or
// as `failed` when no session was recorded and this process is not running it (invariant 2: at most the step is lost).
//
// Untrusted input is data (invariant 3): args and inputs are checked against a closed character set, never run as a
// shell line (a guarded script gets them as argv words, a command as words of a kernel-built prompt), and a report's
// text reaches an outcome only clipped to one line.
//
// Mechanism only (invariant 1): every mode is the owner's; this module ships none. It imports no Agent SDK and no
// session manager (the start function is injected, `deps.sessions`), so the CLI-safe console part may import it.
import { readRunText } from "../fence/read-plain.js";
import { lstatSync } from "node:fs";
import { basename, isAbsolute, join, resolve } from "node:path";
import { KERNEL_HELD_CARD_SOURCE, requestApproval, getApproval } from "../approvals/store.js";
import { readActiveRunState } from "../automate/retired-runs.js";
import { isProfileListInput } from "./path-lists.js";
import { MAX_RUN_FILE_BYTES, summarizeRuns } from "../automate/run-state.js";
import { runLaunchOf } from "../automate/run-sessions.js";
import { host } from "../host/current.js";
import { COORDINATOR_WAKE_UNLAUNCHED_EVENT, HOST_LAUNCHER, wakeBlock } from "./coordinator-wake.js";
import { openLaneRuns } from "./lane-watch.js";
import { requestWake } from "./wake-supervisor.js";
import { JOIN_RETRY_DELAYS_MS, JOIN_TRIES, QUEUE_ADD_ACTION, QUEUE_ADD_TIMEOUT_MS, addVerdictOf, addedWords, joinPlanOf, ownerCommandOf, queueAddArgs, queueAddedResumed, queueItemsOf, retryWords, runConfigOf, spentWords } from "./run-join.js";
import { MAX_NOTIFICATION_BODY, MAX_NOTIFICATION_TITLE, recordNotification } from "../notifications/record.js";
import type { JoinPlan, LiveRunRead } from "./run-join.js";
import { readBacklogPlans, readItemFacts } from "../automate/run-history.js";
import { removePickedList, requirementsWords, writePickedList } from "../automate/picked-list.js";
import { leftOutWords, nothingLeftWords, pickRefusal, pickedItems, planReadiness } from "./picked-items.js";
import type { LeftOut } from "./picked-items.js";
import { metaReadOf } from "./meta-mirror.js";
import { grantCardLines } from "./ai-routing-write.js";
import type { RunStateRead } from "../automate/run-state.js";
import { isKillSwitchEngaged } from "../api/kill-switch.js";
import { NOT_MISTAKE_DENY_REASONS } from "../brain/studio-view.js";
import { appendEvent, errorMessage } from "../loop/internal.js";
import type { EventSessions } from "../loop/types.js";
import { isInsidePath, isInsideResolved } from "../protected-paths.js";
import { cutShortWords, isSilent } from "../sessions/ending.js";
import { isContinuableStatus, isTerminalStatus } from "../sessions/types.js";
import type { AllowedPermissionMode, SessionHandle, SessionStatus, ToolPolicy } from "../sessions/types.js";
import { readLoomwrightActionMode } from "../store/migrations/027_loomwright_cockpit.js";
import type { LoomwrightActionMode } from "../store/migrations/027_loomwright_cockpit.js";
import { foldEvents } from "../store/since-event.js";
import type { Store } from "../store/store.js";
import { studioClaimHolder } from "../sessions/kernel-env.js";
import { workHome } from "../sessions/work-user.js";
import { cockpitBlockedScripts, neverAdmittedWhy, cockpitStartPolicy, startEffect } from "./action-policy.js";
import type { CommandDeclaration } from "./action-policy.js";
import { actJanitor, readJanitor, runJanitorScript } from "./attempt-leftovers.js";
import { queuedRuns } from "../automate/run-queue.js";
import { pageRunTarget, queuePageRun } from "./project-crew.js";
import { approvedStepNote, heldCommandOf } from "./held-step-note.js";
import { firstLine, hasParallelResolve, initCheck, parallelResolve, runScript } from "./lanes.js";
import type { ParallelResolve } from "./lanes.js";
import type { InitCheck, ScriptRun } from "./lanes.js";
import { PARALLEL_AUTH_PROVIDER, PARALLEL_MIN_OPEN_ITEMS, PARALLEL_SEQUENTIAL, isParallel, openItemCount, parseRunFlagArgs, startItemPaths } from "../automate/run-flags.js";
import type { RunFlags } from "../automate/run-flags.js";
import type { PageRunAttribution } from "./project-crew.js";
import type { JanitorRunner } from "./attempt-leftovers.js";
import type { CockpitEffect, CockpitSource, ResolvedCockpitContract } from "./cockpit-contract.js";
import { words } from "../host/words.js";

// ---- Closed sets ------------------------------------------------------------------------------------------------

/**
 * `loomwright_action_runs.status`, closed in code (migration 27 leaves it free TEXT):
 * - `awaiting_approval`: an Ask card holds it;
 * - `running`: its session or script runs;
 * - `done` / `failed`: it ended (a command's session `completed` / any other end; a guarded action's rows);
 * - `denied`: the owner decided its card other than `once`;
 * - `refused`: a fixed exception, the kill switch or single drain refused it before anything ran;
 * - `inert`: its card was approved after the contract dropped the action, so nothing ran.
 */
export const LOOMWRIGHT_ACTION_RUN_STATUSES = Object.freeze(["awaiting_approval", "running", "done", "failed", "denied", "refused", "inert"] as const);
export type LoomwrightActionRunStatus = (typeof LOOMWRIGHT_ACTION_RUN_STATUSES)[number];

/** Who starts an action (`loomwright_action_runs.started_by`, closed in SQL). */
export const LOOMWRIGHT_ACTION_STARTERS = Object.freeze(["owner", "wright", "signal"] as const);
export type LoomwrightActionStarter = (typeof LOOMWRIGHT_ACTION_STARTERS)[number];

/** The modes, as migration 27 closes them. */
export const LOOMWRIGHT_ACTION_MODES: readonly LoomwrightActionMode[] = Object.freeze(["manual", "ask", "auto"]);

/**
 * Why an action is always `manual`, whatever its stored mode. `policy_blocked`: a command whose session policy leaves
 * out a script it cannot run without (`cockpitBlockedScripts`, `./action-policy.ts`), so a session of it can never
 * complete and none is started.
 */
export type ForcedManualReason = "manual_only" | "never_from_host" | "secret_input" | "policy_blocked";

/**
 * The marker on every cockpit run's row envelope, session events and Ask card payload. It is the approvals store's
 * `KERNEL_HELD_CARD_SOURCE`, so deciding a cockpit card queues no message (no Wright turn): the kernel starts the run.
 */
export const COCKPIT_RUN_SOURCE = KERNEL_HELD_CARD_SOURCE;

/** The agent every cockpit run is attributed to. */
export const COCKPIT_RUN_AGENT = "wright";

/** The session events a command run writes. */
export const LOOMWRIGHT_ACTION_EVENTS = Object.freeze(["loomwright_action_started", "loomwright_action_ended"] as const);

/** The longest stored outcome (one line). */
export const LOOMWRIGHT_ACTION_OUTCOME_MAX = 300;

/** At most this many command args, guarded row ids or named inputs in one start. */
export const MAX_ACTION_ARGS = 32;

/** One arg, row id or input value: printable, no whitespace or shell character, never an option-looking `-` first for an id or input. */
const SAFE_WORD = /^[A-Za-z0-9._:/@=+,%-]{1,200}$/;

/** Args that would reach a merge (Loomwright's driver and gate options, `automate-helpers.sh`'s merging subcommand). */
const MERGE_WORDS: ReadonlySet<string> = new Set(["--merge-parked", "--auto-merge", "auto-merge", "--trust-unprotected", "gate-eval"]);

/** Args that would break the run lock. */
const FORCE_UNLOCK_WORDS: ReadonlySet<string> = new Set(["--force-unlock", "force-unlock"]);

/** The guarded action `actJanitor` runs as-is (Design decision 1). */
const JANITOR_ACT = Object.freeze({ name: "janitor-act", script: "scripts/janitor-report.sh" });

/** The janitor row action the cockpit never acts on. */
const FORCE_UNLOCK_ROW = "force-unlock";

/** How often a running guarded script reads the kill switch (it is ended within this of the switch engaging). */
export const GUARDED_KILL_SWITCH_POLL_MS = 1_000;

// ---- The action list (AC6) --------------------------------------------------------------------------------------

/** One cockpit action, derived from the resolved contract. */
export interface CockpitActionDef {
  readonly name: string;
  readonly kind: "command" | "action";
  /** As declared; `null` when nothing says (it then runs as `outward`, the strongest). */
  readonly effect: CockpitEffect | null;
  readonly exclusive: boolean;
  readonly interactive: boolean;
  readonly manual_only: boolean;
  readonly never_from_host: boolean;
  /** D225: only the owner's press on the card Studio shows for it may start it, so nothing in this module does. */
  readonly owner_tap_only?: true;
  /** It is the `fix` of a setup module whose input is secret: only the owner can enter it. */
  readonly secret_input: boolean;
  /** The named inputs the owner fills (a guarded action's `needs_input`; a command takes none). */
  readonly needs_input: readonly string[];
  /** The scripts a command needs that its session policy does not admit (`cockpitBlockedScripts`); empty for a guarded action. */
  readonly blocked_scripts: readonly string[];
  /**
   * For a command Studio cannot run (`blocked_scripts` non-empty): the guarded action the same contract declares on the
   * report of the command's own name, which the kernel runs itself instead (18.3.0+: `janitor` → `janitor-act`, acting
   * on rows of the `janitor` report). Null otherwise. Derived from the contract, never a name list.
   */
  readonly handled_by: string | null;
  readonly source: CockpitSource | null;
  /** A guarded action's install-relative script, args template and report; `null` for a command. */
  readonly script: string | null;
  readonly args_template: readonly string[];
  readonly report: string | null;
  readonly refuses: string | null;
  /**
   * A command's declaration (its effect, per-word effects, modules, scripts and approval steps), from which each start's
   * session policy is derived (`cockpitStartPolicy`, `./action-policy.ts`); `null` for a guarded action.
   */
  readonly declaration: CommandDeclaration | null;
}

/**
 * Every cockpit action of `contract`, in contract order: each command, then each guarded action. Studio adds none.
 * A guarded action whose name repeats a command's is left out (the command keeps the name; a start addresses one
 * action by name). Pure.
 */
export function cockpitActionsOf(contract: ResolvedCockpitContract): CockpitActionDef[] {
  const secretFixes = new Set((contract.setup?.modules ?? []).filter((m) => m.input_is_secret && m.fix !== null).map((m) => m.fix as string));
  const commandNames = new Set(contract.commands.map((c) => c.name));
  const out: CockpitActionDef[] = contract.commands.map((c) => {
    const declaration: CommandDeclaration = {
      name: c.name,
      effect: c.effect,
      effect_by: c.effect_by,
      subcommands: c.subcommands,
      scripts: c.scripts,
      scripts_by: c.scripts_by,
      approval_steps: c.approval_steps,
    };
    const blocked = cockpitBlockedScripts(declaration);
    const handler = blocked.length === 0 ? undefined : contract.actions.find((a) => a.report === c.name && !commandNames.has(a.name));
    return {
      name: c.name,
      kind: "command",
      effect: c.effect,
      exclusive: c.exclusive === true,
      interactive: c.interactive === true,
      manual_only: false,
      never_from_host: false,
      secret_input: secretFixes.has(c.name),
      needs_input: [],
      blocked_scripts: blocked,
      handled_by: handler?.name ?? null,
      source: c.source,
      script: null,
      args_template: [],
      report: null,
      refuses: null,
      declaration,
    };
  });
  const names = new Set(out.map((a) => a.name));
  for (const a of contract.actions) {
    if (names.has(a.name)) continue;
    names.add(a.name);
    out.push({
      name: a.name,
      kind: "action",
      effect: a.effect,
      exclusive: false,
      interactive: false,
      manual_only: a.manual_only,
      never_from_host: a.never_from_host,
      ...(a.owner_tap_only === true ? { owner_tap_only: true as const } : {}),
      secret_input: secretFixes.has(a.name),
      needs_input: [...a.needs_input],
      blocked_scripts: [],
      handled_by: null,
      source: a.source,
      script: a.script,
      args_template: [...a.args],
      report: a.report,
      refuses: a.refuses,
      declaration: null,
    });
  }
  return out;
}

/** D225: whether nothing in this module may ever start `action`, the owner's own Run included. Pure. */
const neverStartedHere = (action: CockpitActionDef): boolean => action.never_from_host || action.owner_tap_only === true;

/**
 * Why `action` is always `manual`, or `null` when its stored mode applies. The strictest reason first (D225): an action
 * may be `manual_only` and `never_from_host` at once, and `manual_only` alone lets the owner's Run start it. Pure.
 */
export function forcedManualReason(action: CockpitActionDef): ForcedManualReason | null {
  if (neverStartedHere(action)) return "never_from_host";
  if (action.manual_only) return "manual_only";
  if (action.secret_input) return "secret_input";
  if (action.blocked_scripts.length > 0) return "policy_blocked";
  return null;
}

// ---- Modes (AC6, AC7) -------------------------------------------------------------------------------------------

/** One action's mode for a workspace: the stored mode (`stored` false: no row, so `manual`), and what applies. */
export interface CockpitModeRow {
  readonly action: string;
  readonly mode: LoomwrightActionMode;
  readonly stored: boolean;
  readonly set_at: string | null;
  /** Set when the action is always `manual` whatever `mode` says. */
  readonly forced_manual: ForcedManualReason | null;
}

/** Every cockpit action's mode for `workspaceId`, in `cockpitActionsOf` order. A dropped action's stored row is kept, not listed. */
export function cockpitModesOf(store: Store, contract: ResolvedCockpitContract, workspaceId: number): CockpitModeRow[] {
  const stored = new Map(
    store
      .prepare<[number], { action: string; mode: LoomwrightActionMode; set_at: string }>("SELECT action, mode, set_at FROM loomwright_action_modes WHERE workspace_id = ?")
      .all(workspaceId)
      .map((r) => [r.action, r] as const),
  );
  return cockpitActionsOf(contract).map((a) => {
    const row = stored.get(a.name);
    return { action: a.name, mode: row?.mode ?? readLoomwrightActionMode(store, workspaceId, a.name), stored: row !== undefined, set_at: row?.set_at ?? null, forced_manual: forcedManualReason(a) };
  });
}

/** A refusal with a code and one sentence. */
export interface CockpitRefusal {
  readonly ok: false;
  readonly error: string;
  readonly message: string;
}

const refusal = (error: string, message: string): CockpitRefusal => ({ ok: false, error, message });

/**
 * The owner sets one action's mode (`PUT /loomwright/workspaces/:id/modes`, the only caller; `set_by = 'owner'`).
 * `body` is `{action, mode}`: an action `contract` does not list is `action_unknown`, anything else malformed
 * `invalid_input`; nothing is written then. Answers every action's mode after the write.
 */
export function setCockpitMode(
  store: Store,
  contract: ResolvedCockpitContract,
  workspaceId: number,
  body: unknown,
  now: Date,
): { readonly ok: true; readonly modes: CockpitModeRow[] } | CockpitRefusal {
  if (typeof body !== "object" || body === null || Array.isArray(body)) return refusal("invalid_input", "the body must be {action, mode}");
  const { action, mode } = body as { action?: unknown; mode?: unknown };
  if (typeof action !== "string" || action === "") return refusal("invalid_input", "action must be a non-empty string");
  if (typeof mode !== "string" || !(LOOMWRIGHT_ACTION_MODES as readonly string[]).includes(mode)) return refusal("invalid_input", "mode must be manual, ask or auto");
  if (!cockpitActionsOf(contract).some((a) => a.name === action)) return refusal("action_unknown", "the installed Loomwright does not list this action");
  store
    .prepare(
      `INSERT INTO loomwright_action_modes (workspace_id, action, mode, set_at, set_by) VALUES (?, ?, ?, ?, 'owner')
       ON CONFLICT (workspace_id, action) DO UPDATE SET mode = excluded.mode, set_at = excluded.set_at, set_by = 'owner'`,
    )
    .run(workspaceId, action, mode, now.toISOString());
  return { ok: true, modes: cockpitModesOf(store, contract, workspaceId) };
}

/** One mode the kernel set back from `auto` to `ask` (`resetBroadenedAutoModes`). */
export interface KernelModeReset {
  readonly workspace_id: number;
  readonly action: string;
}

/**
 * The kernel's one mode write (lc-4, AC9; migration 28): every stored `auto` mode of an action in `actions` (the
 * actions a Loomwright update made broader or otherwise changed so the owner's Auto no longer covers them,
 * `./cockpit-updates.ts`) becomes `ask` with `set_by = 'kernel'`, in every
 * workspace. It only narrows: a row in any other mode, or of any other action, is untouched, and nothing becomes
 * `auto`. An action with no row stays without one (it runs as `manual`). Answers the rows it changed, by workspace
 * then action. The caller runs it inside the version watcher's transaction, so it commits with the notification
 * that says so, or not at all.
 */
export function resetBroadenedAutoModes(store: Store, actions: readonly string[], now: Date): KernelModeReset[] {
  const names = [...new Set(actions)];
  if (names.length === 0) return [];
  const reset = store.prepare<[string, string], KernelModeReset>(
    `UPDATE loomwright_action_modes SET mode = 'ask', set_at = ?, set_by = 'kernel'
     WHERE action = ? AND mode = 'auto'
     RETURNING workspace_id, action`,
  );
  const at = now.toISOString();
  const out = names.flatMap((action) => reset.all(at, action));
  return out.sort((a, b) => a.workspace_id - b.workspace_id || (a.action < b.action ? -1 : a.action > b.action ? 1 : 0));
}

// ---- Runs -------------------------------------------------------------------------------------------------------

/** One `loomwright_action_runs` row. */
export interface LoomwrightActionRunRow {
  readonly id: number;
  readonly workspace_id: number;
  readonly action: string;
  /** The JSON envelope `{source: "cockpit", kind, args, input, signal?}`. */
  readonly args: string | null;
  readonly started_by: LoomwrightActionStarter;
  readonly mode_at_start: LoomwrightActionMode;
  readonly approval_id: number | null;
  readonly session_id: number | null;
  readonly status: LoomwrightActionRunStatus;
  readonly outcome: string | null;
  readonly started_at: string;
  readonly finished_at: string | null;
}

const RUN_COLUMNS = "id, workspace_id, action, args, started_by, mode_at_start, approval_id, session_id, status, outcome, started_at, finished_at";

/** Action run `id`, or `undefined`. */
export function getCockpitRun(store: Store, id: number): LoomwrightActionRunRow | undefined {
  return store.prepare<[number], LoomwrightActionRunRow>(`SELECT ${RUN_COLUMNS} FROM loomwright_action_runs WHERE id = ?`).get(id);
}

/** What a run's row records about how it started. */
interface RunEnvelope {
  readonly source: typeof COCKPIT_RUN_SOURCE;
  readonly kind: CockpitActionDef["kind"];
  readonly args: readonly string[];
  readonly input: Readonly<Record<string, string>>;
  /**
   * A signal start's signal and fingerprint. `episode_ended_at` is set (`endSignalEpisode`) once a fresh report body
   * reads the signal as not holding after this run started: the hit episode it ran for is over.
   */
  readonly signal?: { readonly id: string; readonly fingerprint: string; readonly episode_ended_at?: string };
  /**
   * D170: the page `/automate` start came from the owner's own request (the start route, from the app or the owner's
   * `studio` CLI, never a kernel-started session's). Only such a start may join a live run; set by the kernel alone.
   */
  readonly owner_join?: true;
  /** D324: the playbook whose session started this. Set by the kernel alone, so a playbook that waits for runs never waits for its own. */
  readonly asked_by_playbook?: number;
  /** D194: the requirement files the owner ticked, in the order they run, for a page start that names items instead of a plan doc. */
  readonly picked?: readonly string[];
  /** D293: what this plan start left out and where it is, in the owner's words (`leftOutWords`); written when it starts, and again when a queued run's turn leaves out more. */
  readonly left_out?: string;
}

function envelopeOf(json: string | null): RunEnvelope | undefined {
  if (json === null) return undefined;
  try {
    const v = JSON.parse(json) as Partial<RunEnvelope> | null;
    if (v === null || typeof v !== "object" || v.source !== COCKPIT_RUN_SOURCE || !Array.isArray(v.args) || typeof v.input !== "object" || v.input === null) return undefined;
    if (v.picked !== undefined && (!Array.isArray(v.picked) || v.picked.some((i) => typeof i !== "string"))) return undefined;
    return v as RunEnvelope;
  } catch {
    return undefined;
  }
}

/** One line, no control characters, at most `LOOMWRIGHT_ACTION_OUTCOME_MAX` characters. */
function line(text: string): string {
  const one = text.replace(/[\u0000-\u001f\u007f\s]+/g, " ").trim();
  return one.length > LOOMWRIGHT_ACTION_OUTCOME_MAX ? `${one.slice(0, LOOMWRIGHT_ACTION_OUTCOME_MAX - 1)}…` : one;
}

function insertRun(store: Store, r: { workspaceId: number; action: string; envelope: RunEnvelope; startedBy: LoomwrightActionStarter; mode: LoomwrightActionMode; status: LoomwrightActionRunStatus; outcome?: string; approvalId?: number; at: string; finished?: boolean }): number {
  return Number(
    store
      .prepare(
        "INSERT INTO loomwright_action_runs (workspace_id, action, args, started_by, mode_at_start, approval_id, session_id, status, outcome, started_at, finished_at) VALUES (?, ?, ?, ?, ?, ?, NULL, ?, ?, ?, ?)",
      )
      .run(r.workspaceId, r.action, JSON.stringify(r.envelope), r.startedBy, r.mode, r.approvalId ?? null, r.status, r.outcome === undefined ? null : line(r.outcome), r.at, r.finished === true ? r.at : null).lastInsertRowid,
  );
}

// ---- Deps -------------------------------------------------------------------------------------------------------

/** A saved workspace and the cockpit its install resolves to. */
export interface CockpitTarget {
  /** `repo`: the saved workspace's GitHub `owner/name`, or `null` with none (28p: a run session's claim holder is per repo). */
  readonly workspace: { readonly id: number; readonly path: string; readonly repo?: string | null };
  /** The Loomwright install the cockpit was resolved from (absolute). */
  readonly installPath: string;
  readonly contract: ResolvedCockpitContract;
}

/** A fresh read of a report's row ids (a guarded action's confirmation), or why it can't be read. */
export type ReportRowsRead = { readonly ok: true; readonly ids: ReadonlySet<string> } | { readonly ok: false; readonly why: string };

/** What the engine is given (Design decision 2): the kernel composes it once from its session manager and settings. */
export interface CockpitActionDeps {
  readonly store: Store;
  readonly now: () => Date;
  /** The workspace and its resolved cockpit, or why there is none (`workspace_unknown`, an install that does not resolve). */
  readonly targetOf: (workspaceId: number) => CockpitTarget | { readonly error: string; readonly message: string };
  /** The session manager's start, resume and read (type only: never imported here). */
  readonly sessions: Pick<EventSessions, "startSession" | "resumeSession" | "getSession">;
  /** D259: why nothing without a box may start in this checkout now, or `undefined`. Absent: nothing waits. */
  readonly runWaits?: (checkout: string) => string | undefined;
  /** Wright's model and permission mode, read at each command start (the owner's settings); `undefined` starts nothing. */
  readonly wrightSettings: () => { readonly model: string; readonly effort?: string | null; readonly permissionMode: AllowedPermissionMode } | undefined;
  /** Loomwright's run state in a checkout. Default: `readActiveRunState` (retired runs left out). */
  readonly readRunState?: (checkout: string) => RunStateRead;
  /** Whether the kill switch is engaged. Default: `isKillSwitchEngaged(store)`. */
  readonly killSwitchEngaged?: () => boolean;
  /** Runs janitor for `janitor-act` (`actJanitor`'s runner, given the run's stop and kill signals). Default: `runJanitorScript`. */
  readonly janitorRunner?: GuardedRunner;
  /** Runs any other guarded action's script by exact path, given the run's stop and kill signals. Default: `runJanitorScript`. */
  readonly guardedRunner?: GuardedRunner;
  /** How often a running guarded script reads the kill switch. Default: `GUARDED_KILL_SWITCH_POLL_MS`. */
  readonly killSwitchPollMs?: number;
  /** A fresh read of `report`'s row ids in the workspace, for a guarded action's confirmation. Absent: rows are `unconfirmed`. */
  readonly reportRowIds?: (target: CockpitTarget, report: string) => Promise<ReportRowsRead>;
  /** Told each run that ends (`done`, `failed`, `denied`, `inert`); a throw is ignored. */
  readonly onRunEnd?: (run: LoomwrightActionRunRow) => void;
  /** lq8 (D60): the auth provider sessions run on, read at each page start; absent or not `api-key` refuses `--parallel`. */
  readonly runAuthProviderId?: () => string | undefined;
  /** lq8 (D60): Loomwright's `init-check --parallel N` (install, checkout, N). Default: `initCheck` (`./lanes.ts`). */
  readonly parallelInitCheck?: (installPath: string, checkout: string, n: number) => InitCheck;
  /**
   * D175: Loomwright's `parallel-resolve` with no flag (install, checkout): what a run without `--parallel` takes from
   * the repo's profile, and whether the install has the reader at all. Defaults: `parallelResolve`, `hasParallelResolve`.
   */
  readonly parallelResolve?: (installPath: string, checkout: string) => ParallelResolve;
  readonly hasParallelResolve?: (installPath: string) => boolean;
  /** D170: runs Loomwright's `automate-queue.sh add` for a start that joins a live run. Default: `runScript` (`./lanes.ts`). */
  readonly queueAddRunner?: ScriptRun;
  /** D170: the lane command env of a run's coordinator session (`SessionManager.laneCommandEnv`). Absent: a start never joins. */
  readonly laneCommandEnv?: (sessionId: number) => NodeJS.ProcessEnv;
}

/**
 * Runs a guarded script: `JanitorRunner` (`./attempt-leftovers.ts`), given the run's stop and kill signals, which end
 * the script when the kill switch engages mid-run or the owner stops or kills the run. Default: `runJanitorScript`
 * (`bash <script> <args>`, 120 s timeout).
 */
export type GuardedRunner = JanitorRunner;

/** The runs this process is running (a guarded script, or a command whose session is not recorded yet), per store. */
const inFlight = new WeakMap<Store, Set<number>>();

function flights(store: Store): Set<number> {
  let set = inFlight.get(store);
  if (set === undefined) {
    set = new Set();
    inFlight.set(store, set);
  }
  return set;
}

// ---- Start (AC8) ------------------------------------------------------------------------------------------------

/** One start: who, which action, and its args (a command's words) and named inputs (a guarded action's fields, `ids`). */
export interface CockpitStartRequest {
  readonly workspaceId: number;
  readonly action: string;
  readonly startedBy: LoomwrightActionStarter;
  /** A command's args; ignored for a `signal` start (the signal's own `resolve.args` are used). */
  readonly args?: readonly string[];
  /** Named inputs by field: `ids` (comma or space separated row ids) and each `needs_input` field. Never a secret. */
  readonly input?: Readonly<Record<string, string>>;
  /** For a `signal` start: the signal and its fingerprint (`signalFingerprint`: the evaluated field, not the whole body). */
  readonly signal?: { readonly id: string; readonly fingerprint: string };
  /**
   * D170: the start is the owner's own request: only the start route sets it, and only for a request from the app or
   * the owner's `studio` CLI (never a kernel-started session's). A page `/automate` start with it may join a live run.
   */
  readonly ownerJoin?: boolean;
  /** D324: the playbook of the session that asks, from the kernel's own session row. */
  readonly playbook?: number;
  /** D194: the requirement files the owner ticked, in place of a plan doc, for the page `/automate` start only. Untrusted: `pickedItems` checks it. */
  readonly items?: unknown;
}

/** What a start did. `done` settles when the run it started ends (immediately for a card, a refusal or a dedupe). */
export type CockpitStartResult =
  | { readonly ok: true; readonly mode: "manual"; readonly run: null; readonly step: string; readonly inputs: readonly string[]; readonly forced_manual: ForcedManualReason | null }
  | {
      readonly ok: true;
      readonly mode: "ask" | "auto";
      readonly run: LoomwrightActionRunRow;
      readonly step: null;
      /** True when a signal start found a run for the same signal and report state: nothing new started. */
      readonly deduped: boolean;
      readonly done: Promise<LoomwrightActionRunRow>;
    }
  | (CockpitRefusal & { readonly run?: LoomwrightActionRunRow });

const projectOf = (path: string): string => basename(path) || path;

/**
 * The plain-words step when Studio starts nothing (never a kernel id or a CLI line, and never "run it yourself": a
 * command Studio can start is started, or held on an approval card). What is left is only what Studio cannot do for
 * the owner, and the step says which:
 * - `secret_input`: the fix needs a secret only the owner may enter; Studio never asks for one (owner-only).
 * - `never_from_host`: Loomwright itself says the action must never run from Studio (owner-only, by Loomwright's word).
 * - `manual_only`, started by Wright or a signal: only the owner's own Run starts it.
 * - `policy_blocked`: it needs a script the safety kernel never admits (`NEVER_ADMITTED_SCRIPTS`); when the same
 *   contract declares a guarded action for its report, Studio does that work itself through it.
 * - no forced reason: its mode is Manual and Wright or a signal started it; the owner's own Run starts it.
 */
function manualStep(action: CockpitActionDef, project: string, forced: ForcedManualReason | null, blocked: readonly string[] = action.blocked_scripts): string {
  const what = action.kind === "command" ? `Loomwright's ${action.name} command` : `Loomwright's ${action.name} action`;
  switch (forced) {
    case "secret_input":
      return `Studio does not run ${what} in ${project}: it needs a secret only you can enter, and Studio never asks for one. This one is yours: set it in Loomwright's own setup.`;
    case "never_from_host":
      if (action.name === "config-approve") return `Nobody starts ${what} in ${project}: when a run stops for a changed setup, only the owner's press on its card in Approvals answers it.`;
      if (action.name === "config-revoke") return `Nobody starts ${what} in ${project}: only the owner's press on Turn off, on the Approved setup page, does it, and for every project at once.`;
      return `Studio does not run ${what} in ${project}: Loomwright says it must never run from Studio. This one is yours, by Loomwright's own rule.`;
    case "manual_only":
      return `Only you start ${what} in ${project}: Wright and signals never do. Press its Run on the Loomwright page to start it.`;
    case "policy_blocked":
      if (action.handled_by !== null) {
        return `Studio reads the ${action.name} report itself and clears the rows you pick through Loomwright's ${action.handled_by} action; its own session would need ${blocked.join(", ")}, which Studio never admits.`;
      }
      return `Studio does not start ${what} in ${project}: it needs ${blocked.join(", ")}, which the safety kernel never admits (${blocked.map((b) => neverWhy(b)).join("; ")}).`;
    default:
      return `${what} is in Manual mode in ${project}, so only your own Run starts it. Set it to Ask or Auto to let Wright or a signal start it.`;
  }
}

/** Why the safety kernel never admits `script`, in a few words. */
function neverWhy(script: string): string {
  const why = neverAdmittedWhy(script);
  return why !== undefined ? `${script} ${why}` : `${script} is not admitted`;
}

/** The row ids in an `ids` input (comma or whitespace separated). */
function idsOf(raw: string | undefined): string[] {
  return raw === undefined ? [] : raw.split(/[\s,]+/).filter((s) => s !== "");
}

/** The words a start runs with, or why its input is invalid. */
function wordsOf(action: CockpitActionDef, req: CockpitStartRequest, signalArgs: readonly string[] | undefined): { args: string[]; input: Record<string, string>; ids: string[] } | string {
  const input: Record<string, string> = Object.create(null) as Record<string, string>;
  const given = req.input ?? {};
  if (typeof given !== "object" || given === null || Array.isArray(given)) return "input must be an object of strings";
  const keys = Object.keys(given);
  if (keys.length > MAX_ACTION_ARGS) return `at most ${MAX_ACTION_ARGS} inputs`;
  for (const k of keys) {
    const v = (given as Record<string, unknown>)[k];
    if (k !== "ids" && !action.needs_input.includes(k)) return `this action takes no input ${JSON.stringify(k.slice(0, 40))}`;
    if (typeof v !== "string") return `input ${k} must be a string`;
    input[k] = v;
  }
  if (action.kind === "command") {
    const given = signalArgs ?? req.args ?? [];
    // A route body's `args` is untrusted: a string would spread into characters.
    if (!Array.isArray(given)) return "args must be an array of words";
    const args = [...(given as readonly unknown[])] as string[];
    if (args.length > MAX_ACTION_ARGS) return `at most ${MAX_ACTION_ARGS} args`;
    for (const a of args) if (typeof a !== "string" || !SAFE_WORD.test(a)) return "each arg must be one word of letters, digits and ._:/@=+,%-";
    if (keys.length > 0) return "a command takes args, not inputs";
    return { args, input, ids: [] };
  }
  const missing = action.needs_input.find((n) => input[n] === undefined);
  if (missing !== undefined) return `input ${missing} is required`;
  const ids = idsOf(input.ids);
  // An action that names no report (`report: null`, e.g. automate-hold) has no rows to pick, and no report read could
  // confirm them afterwards: refuse ids before the script runs, not after.
  if (action.report === null && ids.length > 0) return "this action names no report, so it takes no row ids";
  if (ids.length > MAX_ACTION_ARGS) return `at most ${MAX_ACTION_ARGS} row ids`;
  // D172: the one exception to the closed set, a path-list value of the profile set action (`./path-lists.ts`): exactly
  // the canonical JSON of a list Loomwright's own entry rules pass, given as one argv word.
  const listValue = isProfileListInput(action.name, input);
  for (const [n, id] of [...ids.map((i) => ["ids", i] as const), ...action.needs_input.map((n) => [n, input[n] as string] as const)]) {
    if (listValue && n === "value") continue;
    if (!SAFE_WORD.test(id) || id.startsWith("-")) return "each row id and input must be one word of letters, digits and ._:/@=+,%- not starting with -";
  }
  if (action.args_template.includes("<ids>") && ids.length === 0) return "pick at least one row (input ids)";
  // Expand the template: `<ids>` is the picked ids, `<name>` the input of that name; any other word as written.
  const args = action.args_template.flatMap((w) => {
    if (w === "<ids>") return ids;
    const m = /^<([^<>]+)>$/.exec(w);
    return m !== null && Object.hasOwn(input, m[1] as string) ? [input[m[1] as string] as string] : [w];
  });
  return { args, input, ids };
}

/** Why `args` hit a fixed exception, or `undefined`. `cwd` resolves a relative path word. Reads the file system (symlinks). */
function fixedException(store: Store, args: readonly string[], cwd: string): { error: string; message: string } | undefined {
  for (const word of args) {
    const parts = [word, ...word.split("=")];
    if (parts.some((p) => MERGE_WORDS.has(p))) return { error: "merge_refused", message: "a cockpit action never merges; Loomwright's own merge gate runs only through the kernel's merge check" };
    if (parts.some((p) => FORCE_UNLOCK_WORDS.has(p))) return { error: "force_unlock_refused", message: "a cockpit action never breaks the run lock" };
  }
  const dataDir = store.dataDir;
  for (const word of args) {
    for (const p of [word, ...word.split("=").slice(1)]) {
      if (!(p.includes("/") || p.startsWith("~"))) continue;
      const path = p.startsWith("~") ? join(workHome(), p.slice(1)) : isAbsolute(p) ? p : resolve(cwd, p);
      if (isInsidePath(path, dataDir)) return { error: "protected_kernel_path", message: "a cockpit action never names a file in the kernel's data folder" };
    }
  }
  return undefined;
}

/** Why an exclusive action may not start now (single drain), or `undefined`. Pass `selfRun` to ignore that run's own row. */
export function singleDrainRefusal(deps: CockpitActionDeps, target: CockpitTarget, selfRun?: number): { error: string; message: string } | undefined {
  const read = (deps.readRunState ?? ((checkout: string) => readActiveRunState(deps.store, checkout)))(target.workspace.path);
  if (!read.ok) return { error: "run_state_unreadable", message: `Loomwright's run state in this workspace can't be read (${line(read.reason)}), so an exclusive action does not start` };
  if (summarizeRuns(read).state === "live") return { error: "run_live", message: "a Loomwright run is live in this workspace; an exclusive action waits until it ends" };
  const exclusive = cockpitActionsOf(target.contract).filter((a) => a.exclusive).map((a) => a.name);
  const running = deps.store
    .prepare<[number, string, number, string], number>(
      // D313: one still going from before the folder was removed and added again holds it too.
      "SELECT id FROM loomwright_action_runs WHERE (workspace_id = ? OR workspace_id IN (SELECT id FROM removed_workspaces WHERE path = ?)) AND status = 'running' AND id <> ? AND action IN (SELECT value FROM json_each(?)) LIMIT 1",
    )
    .pluck()
    .get(target.workspace.id, target.workspace.path, selfRun ?? 0, JSON.stringify(exclusive));
  if (running !== undefined) return { error: "run_live", message: `a cockpit run of an exclusive action is still running in this workspace (run ${running})` };
  return undefined;
}

/** The kill switch's read: `deps.killSwitchEngaged`, or the real switch in the store. */
const killSwitchOf = (deps: CockpitActionDeps): (() => boolean) => deps.killSwitchEngaged ?? (() => isKillSwitchEngaged(deps.store));

/** The kill switch, an action nothing here may start, the fixed exceptions and (for an exclusive action) single drain, in that order. */
function runRefusal(
  deps: CockpitActionDeps,
  target: CockpitTarget,
  action: CockpitActionDef,
  args: readonly string[],
  selfRun?: number,
  picked?: readonly string[],
  seenPlan?: (plan: PagePlan) => void,
  ownerJoin = false,
): { error: string; message: string } | undefined {
  if (killSwitchOf(deps)()) return { error: "kill_switch", message: "the kill switch is engaged; nothing starts until the owner releases it" };
  // D225: a start answers the Manual step before it gets here. This is for a card opened before Loomwright marked the action.
  if (neverStartedHere(action)) return { error: "never_from_host", message: "Loomwright says this action must never be started from here; nothing ran" };
  const fixed = fixedException(deps.store, args, target.workspace.path);
  if (fixed !== undefined) return fixed;
  // lq2 (D56): a page `/automate` start is queued as the project's Manager's run (D55), never refused `run_live`; it
  // needs a Manager and a listed plan doc instead.
  if (isPageRunAction(action)) {
    const unready = picked === undefined ? undefined : pickRefusal(deps.store, target.workspace, picked);
    if (unready !== undefined) return unready;
    const plan = pageRunPlan(deps, target, args, picked);
    if ("error" in plan) return plan;
    // D293: nothing left to take. Only a start the live run already holds in full goes on, to say so (D170's `already`).
    if (nothingLeft(plan) && !(ownerJoin && readJoin(deps, target, { owner_join: true }, plan).decided.kind === "already")) return { error: "items_not_ready", message: nothingLeftWords(plan.left_out) };
    seenPlan?.(plan);
    return undefined;
  }
  // D259: a page `/automate` start above has a queue to wait in. An approved step waits too; nothing starts others again.
  const waits = action.kind === "command" ? deps.runWaits?.(target.workspace.path) : undefined;
  if (waits !== undefined) return { error: "project_busy", message: waits };
  if (action.exclusive) return singleDrainRefusal(deps, target, selfRun);
  return undefined;
}

/** The cockpit command a page start runs as the project's Manager's queued run (lq2, D56). */
export const PAGE_RUN_COMMAND = "automate";

/** Whether `action` is the page's `/automate` start, which becomes the Manager's queued kernel run. */
export function isPageRunAction(action: CockpitActionDef): boolean {
  return action.kind === "command" && action.name === PAGE_RUN_COMMAND;
}

/** A page start's plan (`pageRunPlan`). */
interface PagePlan {
  readonly manager: string;
  readonly attribution: PageRunAttribution;
  /** The plan doc the run reads; null when the run needs a list of `items` written first (`queueRunOf`). */
  readonly backlog: string | null;
  readonly title: string;
  readonly flags: RunFlags;
  readonly owner_flags: RunFlags;
  /** The items this start takes. */
  readonly items: readonly string[];
  /** D293: the plan's items it leaves out, and where each is. */
  readonly left_out: readonly LeftOut[];
  /** The plan doc as the start named it; null for ticked items. */
  readonly plan_doc: string | null;
  /** Whether the plan doc lists any item: one that lists none is Loomwright's to read. */
  readonly lists_items: boolean;
}

/** D293: the plan lists items and none is left to take. */
const nothingLeft = (plan: PagePlan): boolean => plan.lists_items && plan.items.length === 0;

/**
 * D293: a start from a plan leaves out the items another unfinished run holds, that wait in a queued run (but not in
 * `ownQueue`, this start's own), or that are done, by the check a tick goes through (`planReadiness`). `items` can then
 * be empty (`nothingLeft`): the caller says why and starts nothing. When Loomwright would take a left out item from the
 * plan doc, `backlog` is null and the run reads a list of the rest.
 *
 * D194: with `picked` (the requirements the owner ticked), `args` holds the flags alone, the items are the picked ones
 * still to do, and `backlog` is null until a run is really queued (`queueRunOf` writes their list then).
 *
 * A page start's plan (lq2): exactly `--backlog <path>`, the path one of the workspace's listed plan docs (a
 * `_BACKLOG*.md` under `.supervisor/requirements/`, as the Automate runs tab lists them). In branch mode that doc and
 * its requirements live on the meta branch; the same read the page uses accepts it, and `/automate` pulls them into
 * the working tree at meta-entry, then syncs them back. A file in the working tree still wins when both have the path.
 * Also the project's Manager and the run's attribution; or why not (`invalid_input`, `invalid_backlog`,
 * `no_manager_assigned`, ...).
 */
export function pageRunPlan(
  deps: Pick<CockpitActionDeps, "store" | "runAuthProviderId" | "parallelInitCheck" | "parallelResolve" | "hasParallelResolve">,
  target: CockpitTarget,
  args: readonly string[],
  picked?: readonly string[],
  ownQueue?: number,
): PagePlan | { readonly error: string; readonly message: string } {
  if (picked === undefined && (args.length < 2 || args[0] !== "--backlog")) return { error: "invalid_input", message: "a page start of /automate is --backlog <a listed plan doc> [--limit N] [--parallel N] [--max-tokens T]; resume a paused run from its card" };
  // lq8 (D60): Loomwright's own flags, each at most once within its bounds; no Studio default (invariant 1).
  const parsed = parseRunFlagArgs(picked === undefined ? args.slice(2) : args);
  if ("error" in parsed) return { error: "invalid_input", message: parsed.error };
  const ownerFlags = parsed.flags;
  let flags = ownerFlags;
  const ws = target.workspace.path;
  const meta = metaReadOf(deps.store.dataDir, { id: target.workspace.id, path: ws }).read;
  let want: string | null = null;
  let plan: { readonly title: string; readonly items: readonly { readonly path: string; readonly checked: boolean; readonly status?: string | null }[] } | undefined;
  if (picked !== undefined) {
    // D194: the ticked items in place of a plan doc, less any finished since: a try of the join comes back here later.
    const facts = readItemFacts(ws, picked, meta);
    const items = picked.map((path) => ({ path, checked: facts(path).run_check === "done", status: facts(path).status }));
    if (openItemCount(items) === 0) return { error: "items_finished", message: "Every requirement you picked is finished now, so there is nothing to start." };
    plan = { title: `${requirementsWords(openItemCount(items))} you picked`, items };
  } else {
    want = resolve(ws, args[1] as string);
    plan = readBacklogPlans(ws, [], meta).find((p) => p.kind === "plan" && resolve(ws, p.path) === want);
    if (plan === undefined) return { error: "invalid_backlog", message: `${args[1] as string} is not one of this project's listed plan docs` };
  }
  const page = pageRunTarget(deps.store, target.workspace.id);
  if ("error" in page) return page;
  const ready = picked !== undefined ? { start: startItemPaths(plan.items), left_out: [], needs_list: true } : planReadiness(deps.store, target.workspace, plan.items, { queue: true, ...(ownQueue === undefined ? {} : { except: ownQueue }) });
  const open = ready.start.length;
  const answer = (runFlags: RunFlags): PagePlan => ({ manager: page.manager, attribution: page.attribution, backlog: ready.needs_list ? null : want, title: (plan as { readonly title: string }).title, flags: runFlags, owner_flags: ownerFlags, items: ready.start, left_out: ready.left_out, plan_doc: picked === undefined ? (args[1] as string) : null, lists_items: (plan as { readonly items: readonly unknown[] }).items.length > 0 });
  if (open === 0 && plan.items.length > 0) return answer(flags);
  if (flags.parallel === PARALLEL_SEQUENTIAL && !(deps.hasParallelResolve ?? hasParallelResolve)(target.installPath)) {
    // D175: `--parallel 0` (one item at a time) is Loomwright 18.34.0's; an install without its `parallel-resolve` reader
    // predates it, so the kernel sends that install no flag it never defined. Without a --parallel it runs sequentially.
    return { error: "parallel_zero_unsupported", message: "this Loomwright predates --parallel 0 (one item at a time, Loomwright 18.34.0); leave Parallel empty, which already runs one item at a time on it" };
  }
  if (flags.parallel === undefined) {
    // D175: with no --parallel, Loomwright (18.34.0) runs the repo's owner-set lanes-at-once default. The kernel's
    // launch (prompt, policy, CLI-login check) must match the run Loomwright makes, so it asks Loomwright's own reader
    // and carries its answer as an explicit flag; it never guesses from the profile itself.
    const resolved = (deps.parallelResolve ?? parallelResolve)(target.installPath, ws);
    if (resolved.kind === "count" && resolved.source === "profile") {
      // D60 (owner, 2026-12-06): a single item never runs in parallel mode, so a one-item plan runs sequentially.
      flags = { ...flags, parallel: open < PARALLEL_MIN_OPEN_ITEMS ? PARALLEL_SEQUENTIAL : resolved.value };
    } else if (resolved.kind === "unknown" && (deps.hasParallelResolve ?? hasParallelResolve)(target.installPath)) {
      return { error: "parallel_unresolved", message: `Studio can't read how many lanes this project's runs take by default (${resolved.why}), so it starts nothing rather than guess; set Parallel, or tick one item at a time` };
    }
  }
  if (isParallel(flags) && open < PARALLEL_MIN_OPEN_ITEMS && ready.left_out.some((i) => i.place.in !== "done")) {
    // D293: the plan had more, and they are in other runs. The one item that is left runs alone, not in lanes.
    const { parallel: _lanes, ...rest } = flags;
    flags = (deps.hasParallelResolve ?? hasParallelResolve)(target.installPath) ? { ...rest, parallel: PARALLEL_SEQUENTIAL } : rest;
  }
  if (isParallel(flags)) {
    // D60 (owner, 2026-12-06): a single item never runs in parallel mode; --parallel needs two or more items still to do.
    if (open < PARALLEL_MIN_OPEN_ITEMS) return { error: "parallel_single_item", message: `--parallel needs ${PARALLEL_MIN_OPEN_ITEMS} or more items still to do; this plan has ${open}` };
    // D60 (owner, 2026-12-07, question b revised): Loomwright's work, lanes included, bills to the CLI login, so a parallel
    // run needs the run provider `cli-login` (a lane inherits the coordinator's env). Loomwright's own init-check decides
    // the rest (question c: no Studio-only branch-mode rule).
    const provider = deps.runAuthProviderId?.();
    if (provider !== PARALLEL_AUTH_PROVIDER) {
      const why = ownerFlags.parallel === undefined ? `this project's lanes-at-once default (${String(flags.parallel)}, in Settings) runs lanes, which bill to the run's credential` : "--parallel runs lanes that bill to the run's credential";
      return { error: "parallel_needs_cli_login", message: `${why}; Loomwright runs run on ${provider ?? "an unknown provider"}, so choose the CLI login for Loomwright runs in Settings first${ownerFlags.parallel === undefined ? ", or tick one item at a time" : ""}` };
    }
    const check = (deps.parallelInitCheck ?? initCheck)(target.installPath, ws, flags.parallel as number);
    if (!check.ok) return { error: "parallel_refused", message: `Loomwright refuses --parallel ${flags.parallel as number}: ${check.reason}` };
  }
  // D194: "start a run of these" means all of these, so Loomwright's own default of 5 never leaves some behind unsaid. The
  // page says the number before the start, and the owner's own Limit wins. Not an owner flag: a run that joins ignores it.
  if (picked !== undefined && flags.limit === undefined) flags = { ...flags, limit: open };
  return answer(flags);
}

/**
 * What running `action` changes, in one sentence for the card. A routing grant (`sends`: its card leads with what is
 * sent where, `grantCardLines`) says that, not the generic outward sentence about GitHub, which a grant never touches.
 */
export function changesOf(action: CockpitActionDef, project: string, args: readonly string[] = [], sends = false): string {
  const effect = effectOfStart(action, args);
  const base = sends
    ? `It lets ${project}'s routed steps send to the provider named above, as said there; it pushes nothing to GitHub.`
    : effect === "read"
      ? `It only reads ${project}; it changes nothing.`
      : effect === "local-write"
        ? `It may change files in ${project} on this ${words().computer}; it pushes nothing.`
        : `It may push branches and open or update pull requests for ${project} on GitHub; it never merges.`;
  return action.refuses === null ? base : `${base} Loomwright says it ${action.refuses}.`;
}

/** The effect a start of `action` with `args` runs with: a command's per-start effect (`startEffect`), else as declared (`outward` when not). */
export function effectOfStart(action: CockpitActionDef, args: readonly string[]): CockpitEffect {
  return action.declaration === null ? (action.effect ?? "outward") : startEffect(action.declaration, args);
}

/**
 * What an Ask card says will happen, in plain words, first (D171, after D137/D169): no command name, flag or path. A
 * page start of `/automate` names the plan and how many of its items are still to do (`plan`, `pageRunPlan`), and an
 * owner start the page may join to the live run says so (`ownerJoin`, D170); any other action names the action and
 * what it changes (`changesOf`). The plan's title is the plan doc's own text: untrusted, escaped where it is shown.
 */
export function cockpitCardSummary(
  action: CockpitActionDef,
  project: string,
  args: readonly string[],
  opts: { readonly plan?: Pick<PagePlan, "title" | "items" | "left_out">; readonly ownerJoin?: boolean; readonly sends?: boolean; readonly picked?: boolean } = {},
): string {
  const changes = changesOf(action, project, args, opts.sends === true);
  if (isPageRunAction(action) && opts.plan !== undefined) {
    const n = opts.plan.items.length;
    const title = line(opts.plan.title).slice(0, 120) || "this plan";
    const join = opts.ownerJoin === true ? " If a run is already going here, the items join it when it can take them, or wait their turn behind it." : "";
    const outward = effectOfStart(action, args) === "outward" ? " It may push branches and open PRs; it never merges." : ` ${changes}`;
    const what = opts.picked === true ? title : `${title} (${n} ${n === 1 ? "item" : "items"})`;
    const left = leftOutWords(opts.plan.left_out);
    return `Start a run of ${what} in ${project}.${left === undefined ? "" : ` ${left}`}${join}${outward}`;
  }
  return `Run Loomwright's ${action.name} in ${project}. ${changes}`;
}

/** The card's text: project, action, args, effect class and what it changes. */
function cardDisplay(action: CockpitActionDef, project: string, args: readonly string[], ids: readonly string[], sends = false, picked: readonly string[] = []): string {
  return [
    `Project: ${project}`,
    `Action: ${action.kind === "command" ? `Loomwright command ${action.name}` : `Loomwright action ${action.name}`}`,
    `Args: ${args.length === 0 ? "none" : args.join(" ")}`,
    ...(ids.length === 0 ? [] : [`Rows: ${ids.join(", ")}`]),
    ...(picked.length === 0 ? [] : ["Requirements:", ...picked.map((i) => `- ${i}`)]),
    `Effect: ${effectOfStart(action, args)}${action.effect === null && effectOfStart(action, args) === "outward" ? " (not declared, so the strongest)" : ""}`,
    `What it changes: ${changesOf(action, project, args, sends)}`,
  ].join("\n");
}

const settled = (row: LoomwrightActionRunRow): Promise<LoomwrightActionRunRow> => Promise.resolve(row);

/**
 * The prior run a signal start dedupes on: a signal run of the same workspace, action, signal id and fingerprint that
 * still stands for the current hit episode. Left out, so the signal may start again:
 * - a `refused` run (kill switch, single drain, a fixed exception): nothing ran;
 * - a run the kill switch ended (`failed`, outcome `kill_switch:`): the owner's emergency stop is not a verdict on
 *   the signal, so it may start again once the switch is released;
 * - an ended run whose episode is over (`episode_ended_at`, `endSignalEpisode`): the signal read clear (or named no
 *   field) on a fresh body since, so a later hit, even at the same value, is a new episode.
 * A run still `awaiting_approval` or `running` always dedupes: a second card or run for one signal never opens while
 * the first is live.
 */
const SIGNAL_DEDUPE_SQL = `SELECT id FROM loomwright_action_runs
  WHERE workspace_id = ? AND action = ? AND started_by = 'signal'
    AND json_extract(args, '$.signal.id') = ? AND json_extract(args, '$.signal.fingerprint') = ?
    AND status <> 'refused'
    AND NOT (status = 'failed' AND outcome LIKE 'kill_switch:%')
    AND (status IN ('awaiting_approval', 'running') OR json_extract(args, '$.signal.episode_ended_at') IS NULL)
  ORDER BY id LIMIT 1`;

/**
 * End signal `signalId`'s hit episode in workspace `workspaceId` at `at`: every signal run of it not yet marked gets
 * `episode_ended_at` in its envelope, so the next hit starts a new run even at the same fingerprint. The due work calls
 * it when a fresh (not stale) body reads the signal `clear` or `no_field`. Idempotent: a marked run is left as it is.
 * Answers how many runs it marked.
 */
export function endSignalEpisode(store: Store, workspaceId: number, signalId: string, at: Date): number {
  return store
    .prepare(
      `UPDATE loomwright_action_runs SET args = json_set(args, '$.signal.episode_ended_at', ?)
        WHERE workspace_id = ? AND started_by = 'signal' AND json_valid(args)
          AND json_extract(args, '$.signal.id') = ? AND json_extract(args, '$.signal.episode_ended_at') IS NULL`,
    )
    .run(at.toISOString(), workspaceId, signalId).changes;
}

/**
 * Start `req.action` in its workspace, in its mode (AC8). Never throws for a refusal: it answers `{ok: false}`
 * (`workspace_unknown` and the like from `targetOf`, `action_unknown`, `invalid_input`, and, with a `refused` row,
 * `kill_switch`, `merge_refused`, `force_unlock_refused`, `protected_kernel_path`, `run_live`, `run_state_unreadable`).
 */
export async function startCockpitAction(deps: CockpitActionDeps, req: CockpitStartRequest): Promise<CockpitStartResult> {
  if (!(LOOMWRIGHT_ACTION_STARTERS as readonly string[]).includes(req.startedBy)) return refusal("invalid_input", "startedBy must be owner, wright or signal");
  const target = deps.targetOf(req.workspaceId);
  if ("error" in target) return refusal(target.error, target.message);
  // Resolved against the contract, never against stored mode rows: a dropped action is inert whatever is stored.
  const action = cockpitActionsOf(target.contract).find((a) => a.name === req.action);
  if (action === undefined) return refusal("action_unknown", "the installed Loomwright does not list this action, so it does nothing");

  let signalArgs: readonly string[] | undefined;
  if (req.startedBy === "signal") {
    const sig = req.signal;
    if (sig === undefined || typeof sig.id !== "string" || typeof sig.fingerprint !== "string" || sig.fingerprint === "" || sig.fingerprint.length > 200) {
      return refusal("invalid_input", "a signal start names its signal and the report fingerprint");
    }
    const declared = target.contract.signals.find((s) => s.id === sig.id);
    const resolvesTo = declared === undefined ? undefined : "action" in declared.resolve ? declared.resolve.action : declared.resolve.command;
    if (declared === undefined || resolvesTo !== action.name) return refusal("invalid_input", "the contract has no such signal for this action");
    signalArgs = action.kind === "command" ? declared.resolve.args : undefined;
  } else if (req.signal !== undefined) {
    return refusal("invalid_input", "only a signal start names a signal");
  }

  const words = wordsOf(action, req, signalArgs);
  if (typeof words === "string") return refusal("invalid_input", words);

  let picked: readonly string[] | undefined;
  if (req.items !== undefined) {
    if (!isPageRunAction(action) || req.startedBy !== "owner") return refusal("invalid_input", "only the owner's own start of a run names the requirements to run");
    const checked = pickedItems(req.items);
    if (typeof checked === "string") return refusal("invalid_input", checked);
    picked = checked;
  }

  const project = projectOf(target.workspace.path);
  // Each command start is checked against its own derived policy (lc-5): a start that needs a script the safety kernel
  // never admits answers a Manual step instead of starting a session that would be denied that script.
  const startBlocked = action.declaration !== null ? cockpitStartPolicy(action.declaration, words.args).blocked : [];
  const forced = forcedManualReason(action) ?? (startBlocked.length > 0 ? "policy_blocked" : null);
  // `manual_only` means "only the owner may start it" (contract v2, `docs/architecture/loomwright-contract-v2.md`):
  // the owner's own Run starts it now, the press being the consent; Wright's and a signal's starts answer the Manual
  // step. Its stored mode never applies, so it can never run in Auto or from a card nobody pressed.
  // The owner's own Run of an action in Manual mode (stored, or no row) starts it now too: the press is the consent,
  // and Manual means only the owner starts it, never "run it yourself" (owner, 2026-12-11). Ask still holds even the
  // owner's Run on a card. Wright and a signal never start a Manual action.
  const stored = readLoomwrightActionMode(deps.store, target.workspace.id, action.name);
  const ownerStart = req.startedBy === "owner" && (forced === "manual_only" || (forced === null && stored === "manual"));
  const wanted: LoomwrightActionMode = ownerStart ? "auto" : forced !== null ? "manual" : stored;
  // D147: a provider grant sends this repo's prompts, or the files a write step reads, to another vendor, so a start of
  // one that would run now is held on a card that says what is sent where, whoever starts it and through any route:
  // nothing is granted until the owner decides the card. It only narrows (Auto becomes Ask; Manual stays Manual).
  const held = grantCardLines(action.name, words.input, project);
  const mode: LoomwrightActionMode = held !== null && wanted === "auto" ? "ask" : wanted;
  if (mode === "manual") {
    const blocked = startBlocked.length > 0 ? startBlocked : action.blocked_scripts;
    return { ok: true, mode, run: null, step: manualStep(action, project, forced, blocked), inputs: forced === "secret_input" ? [] : [...action.needs_input], forced_manual: forced };
  }

  const envelope: RunEnvelope = {
    source: COCKPIT_RUN_SOURCE,
    kind: action.kind,
    args: words.args,
    input: { ...words.input },
    ...(req.startedBy === "signal" && req.signal !== undefined ? { signal: { id: req.signal.id, fingerprint: req.signal.fingerprint } } : {}),
    ...(req.ownerJoin === true && req.startedBy === "owner" && isPageRunAction(action) ? { owner_join: true as const } : {}),
    ...(picked === undefined ? {} : { picked }),
    ...(req.playbook === undefined ? {} : { asked_by_playbook: req.playbook }),
  };
  const at = deps.now().toISOString();
  const store = deps.store;

  // Dedupe a signal on its id and fingerprint within one hit episode (`SIGNAL_DEDUPE_SQL`). No await comes between
  // this read and the transaction below, so no other start interleaves.
  if (envelope.signal !== undefined) {
    const prior = store
      .prepare<[number, string, string, string], number>(SIGNAL_DEDUPE_SQL)
      .pluck()
      .get(target.workspace.id, action.name, envelope.signal.id, envelope.signal.fingerprint);
    if (prior !== undefined) {
      const row = getCockpitRun(store, prior) as LoomwrightActionRunRow;
      return { ok: true, mode, run: row, step: null, deduped: true, done: settled(row) };
    }
  }

  // Refusals and the card / the running row are decided and written in one transaction, so two starts of an
  // exclusive action can't both pass single drain.
  type Opened = { kind: "refused"; row: LoomwrightActionRunRow; error: string; message: string } | { kind: "card"; row: LoomwrightActionRunRow } | { kind: "run"; id: number };
  const opened = store.transaction((): Opened => {
    let plan: PagePlan | undefined;
    const refused = runRefusal(deps, target, action, words.args, undefined, picked, (p) => (plan = p), mode !== "ask" && envelope.owner_join === true);
    if (refused !== undefined) {
      const id = insertRun(store, { workspaceId: target.workspace.id, action: action.name, envelope, startedBy: req.startedBy, mode, status: "refused", outcome: `${refused.error}: ${refused.message}`, at, finished: true });
      return { kind: "refused", row: getCockpitRun(store, id) as LoomwrightActionRunRow, ...refused };
    }
    if (mode === "ask") {
      // D171: the card leads with what will happen in plain words, and carries the project's checkout as its cwd. Who
      // started it is the run row's `started_by`, which the approval view reads (`approvalView`), never the card's agent.
      const summary = cockpitCardSummary(action, project, words.args, {
        ...(plan === undefined ? {} : { plan }),
        ownerJoin: envelope.owner_join === true,
        sends: held !== null,
        picked: picked !== undefined,
      });
      const approval = requestApproval(
        store,
        {
          agent: COCKPIT_RUN_AGENT,
          sessionId: null,
          action: line(`Loomwright ${action.name} in ${project}`).slice(0, 200),
          payload: {
            source: COCKPIT_RUN_SOURCE,
            workspace_id: target.workspace.id,
            project,
            cwd: target.workspace.path,
            summary,
            action: action.name,
            kind: action.kind,
            args: words.args,
            rows: words.ids,
            ...(picked === undefined ? {} : { items: picked }),
            effect: effectOfStart(action, words.args),
            changes: changesOf(action, project, words.args, held !== null),
            ...(held === null ? {} : { sends: held }),
          },
          source: "tool",
          display: [...(held ?? []), cardDisplay(action, project, words.args, words.ids, held !== null, picked)].join(held === null ? "" : "\n\n"),
        },
        deps.now(),
      );
      const id = insertRun(store, { workspaceId: target.workspace.id, action: action.name, envelope, startedBy: req.startedBy, mode, status: "awaiting_approval", approvalId: approval.id, at });
      return { kind: "card", row: getCockpitRun(store, id) as LoomwrightActionRunRow };
    }
    return { kind: "run", id: insertRun(store, { workspaceId: target.workspace.id, action: action.name, envelope, startedBy: req.startedBy, mode, status: "running", at }) };
  });
  if (opened.kind === "refused") return { ...refusal(opened.error, opened.message), run: opened.row };
  if (opened.kind === "card") return { ok: true, mode: "ask", run: opened.row, step: null, deduped: false, done: settled(opened.row) };
  const done = launch(deps, target, action, opened.id, envelope);
  return { ok: true, mode: "auto", run: getCockpitRun(store, opened.id) as LoomwrightActionRunRow, step: null, deduped: false, done };
}

// ---- Ask: the owner's decision (AC8) ----------------------------------------------------------------------------

/**
 * Continue the Ask run `runId` once its card is decided: still `pending` → nothing (the run keeps waiting); approved
 * `once` → the action is resolved again (dropped since: `inert`), the kill switch and fixed exceptions are checked
 * again (`refused`), then it starts; any other decision → `denied`, nothing runs. Idempotent: only an
 * `awaiting_approval` row moves, claimed in one transaction. Answers the row as it is after, or `undefined` for no such run.
 */
export async function settleCockpitApproval(deps: CockpitActionDeps, runId: number): Promise<{ row: LoomwrightActionRunRow; done: Promise<LoomwrightActionRunRow> } | undefined> {
  const store = deps.store;
  const row = getCockpitRun(store, runId);
  if (row === undefined) return undefined;
  if (row.status !== "awaiting_approval" || row.approval_id === null) return { row, done: settled(row) };
  const approval = getApproval(store, row.approval_id);
  if (approval !== undefined && approval.status === "pending") return { row, done: settled(row) };
  const at = deps.now().toISOString();
  const close = (status: LoomwrightActionRunStatus, outcome: string): { row: LoomwrightActionRunRow; done: Promise<LoomwrightActionRunRow> } => {
    const changed = store
      .prepare("UPDATE loomwright_action_runs SET status = ?, outcome = ?, finished_at = ? WHERE id = ? AND status = 'awaiting_approval'")
      .run(status, line(outcome), at, runId).changes;
    const after = getCockpitRun(store, runId) as LoomwrightActionRunRow;
    if (changed === 1) notifyEnd(deps, after);
    return { row: after, done: settled(after) };
  };
  // Only the owner's `once` starts the run; a deny, a missing card or any other decision ends it.
  if (approval === undefined || approval.status !== "approved" || approval.decision !== "once") {
    return close("denied", approval === undefined ? "its approval card is gone; nothing ran" : "the owner denied it; nothing ran");
  }
  const target = deps.targetOf(row.workspace_id);
  if ("error" in target) return close("inert", `${target.error}: ${target.message}`);
  const action = cockpitActionsOf(target.contract).find((a) => a.name === row.action);
  const envelope = envelopeOf(row.args);
  if (action === undefined || envelope === undefined || envelope.kind !== action.kind) return close("inert", "action_unknown: the installed Loomwright no longer lists this action; nothing ran");
  const claimed = store.transaction((): { error: string; message: string } | "claimed" | "gone" => {
    const refused = runRefusal(deps, target, action, envelope.args, runId, envelope.picked, undefined, envelope.owner_join === true);
    if (refused !== undefined) return refused;
    const changed = store.prepare("UPDATE loomwright_action_runs SET status = 'running', outcome = NULL WHERE id = ? AND status = 'awaiting_approval'").run(runId).changes;
    return changed === 1 ? "claimed" : "gone";
  });
  if (claimed === "gone") {
    const now = getCockpitRun(store, runId) as LoomwrightActionRunRow;
    return { row: now, done: settled(now) };
  }
  if (claimed !== "claimed" && claimed.error === "project_busy") {
    // Approved already: the due work tries again until the project is free.
    store.prepare("UPDATE loomwright_action_runs SET outcome = ? WHERE id = ? AND status = 'awaiting_approval'").run("Approved. Waits for the work in this project to finish, then starts by itself.", runId);
    const waiting = getCockpitRun(store, runId) as LoomwrightActionRunRow;
    return { row: waiting, done: settled(waiting) };
  }
  if (claimed !== "claimed") {
    const changed = store
      .prepare("UPDATE loomwright_action_runs SET status = 'refused', outcome = ?, finished_at = ? WHERE id = ? AND status = 'awaiting_approval'")
      .run(line(`${claimed.error}: ${claimed.message}`), at, runId).changes;
    const after = getCockpitRun(store, runId) as LoomwrightActionRunRow;
    if (changed === 1) notifyEnd(deps, after);
    return { row: after, done: settled(after) };
  }
  const done = launch(deps, target, action, runId, envelope);
  return { row: getCockpitRun(store, runId) as LoomwrightActionRunRow, done };
}

/** `settleCockpitApproval` for every `awaiting_approval` run whose card is no longer pending (oldest first). */
export async function settleCockpitApprovals(deps: CockpitActionDeps): Promise<LoomwrightActionRunRow[]> {
  const ids = deps.store
    .prepare<[], number>(
      `SELECT r.id FROM loomwright_action_runs r LEFT JOIN approvals a ON a.id = r.approval_id
        WHERE r.status = 'awaiting_approval' AND (a.id IS NULL OR a.status <> 'pending') ORDER BY r.id`,
    )
    .pluck()
    .all();
  const out: LoomwrightActionRunRow[] = [];
  for (const id of ids) {
    const s = await settleCockpitApproval(deps, id);
    if (s !== undefined) out.push(s.row);
  }
  return out;
}

// ---- Running (AC9) ----------------------------------------------------------------------------------------------

function notifyEnd(deps: CockpitActionDeps, row: LoomwrightActionRunRow): void {
  try {
    deps.onRunEnd?.(row);
  } catch {
    // A follow-up (readiness) never fails the run's record.
  }
}

/** Close running run `id` with `status` and `outcome`; answers the row. Only a `running` row moves. */
function finish(deps: CockpitActionDeps, id: number, status: "done" | "failed", outcome: string): LoomwrightActionRunRow {
  const changed = deps.store
    .prepare("UPDATE loomwright_action_runs SET status = ?, outcome = ?, finished_at = ? WHERE id = ? AND status = 'running'")
    .run(status, line(outcome), deps.now().toISOString(), id).changes;
  const row = getCockpitRun(deps.store, id) as LoomwrightActionRunRow;
  if (changed === 1) notifyEnd(deps, row);
  return row;
}

/** Why a guarded run was ended before its steps finished: the kill switch, or the owner's per-run Stop or Kill. */
type GuardedEnd = "kill_switch" | "owner_stop" | "owner_kill";

/** A running guarded script's controls: `stop` (SIGTERM, then SIGKILL after the grace) and `kill` (SIGKILL now). */
interface GuardedControl {
  readonly stop: AbortController;
  readonly kill: AbortController;
  /** The first reason it was ended for (a Kill after a Stop still kills, but the Stop is what ended it). */
  endedBy: GuardedEnd | null;
  /** Settles with the run's row once it has ended. */
  done: Promise<LoomwrightActionRunRow>;
}

/** The guarded runs this process is running, by run id, per store. */
const guardedControls = new WeakMap<Store, Map<number, GuardedControl>>();

function controlsOf(store: Store): Map<number, GuardedControl> {
  let map = guardedControls.get(store);
  if (map === undefined) {
    map = new Map();
    guardedControls.set(store, map);
  }
  return map;
}

/** End guarded run `control` for `why`: the kill switch and Stop stop it (SIGTERM, then the grace); Kill kills it now. */
function endGuarded(control: GuardedControl, why: GuardedEnd): void {
  control.endedBy ??= why;
  control.stop.abort();
  if (why === "owner_kill") control.kill.abort();
}

/** Run `running` row `id`: a command's session or a guarded action's script. Never rejects. */
function launch(deps: CockpitActionDeps, target: CockpitTarget, action: CockpitActionDef, id: number, envelope: RunEnvelope, cont?: RunContinuation): Promise<LoomwrightActionRunRow> {
  const set = flights(deps.store);
  set.add(id);
  let run: Promise<LoomwrightActionRunRow>;
  let control: GuardedControl | undefined;
  if (isPageRunAction(action)) {
    run = startPageRun(deps, target, id, envelope);
  } else if (action.kind === "command") {
    run = runCommand(deps, target, action, id, envelope, cont);
  } else {
    // Registered before the first step, so a Stop or Kill that arrives as soon as the run row reads `running` finds it.
    control = { stop: new AbortController(), kill: new AbortController(), endedBy: null, done: Promise.resolve(undefined as never) };
    controlsOf(deps.store).set(id, control);
    run = runGuarded(deps, target, action, id, envelope, control);
  }
  const done = run
    .catch((err: unknown) => finish(deps, id, "failed", `kernel_error: ${errorMessage(err)}`))
    .finally(() => {
      set.delete(id);
      if (control !== undefined && controlsOf(deps.store).get(id) === control) controlsOf(deps.store).delete(id);
    });
  if (control !== undefined) control.done = done;
  return done;
}

// ---- D150: the owner's decision on a card a command run's session raised ------------------------------------------
//
// A command run's session that calls a held step gets the rail's `approval_required` and ends its turn; the run then
// closes from that session. The owner's decision on the card belongs to that run, not to Wright's chat (whose policy
// would refuse the very step): the brain's message handler hands it here (`relayCockpitDecision`), which records it
// once as an event. Approvals become a NEW run of the same action (`continueRelayedCockpitRuns`, the due work): one run
// for every approved card of a chain not yet taken up, once no run of the chain is still going. A chain is a run and
// the runs that took up its cards (`chainTipOf`), so two cards of one run share one continuation, and a card decided
// while a continuation runs waits for it and then continues the newest session, never one already resumed. The run
// continues that session (`continueFrom`) under the same command policy, its prompt the kernel's note to run each
// approved command once more (`approvedStepNote`); `ACTION_CONTINUED_EVENT` records each card it took up, so a card is
// taken up once, and its `approval_id` is the first of them. A denial continues nothing: the run already said what it
// left undone, and the card shows the decision. Only a decision relayed here can start a run, never an older approval.

/** The event recording that a decision on a command run's card was relayed to that run (`relayCockpitDecision`). */
export const ACTION_RELAY_EVENT = "loomwright_action_relayed";

/**
 * For the brain's `message` handler: whether the queued decision `sourceRef` (`approval:<id>`) is on a card that a
 * cockpit command run's session raised. When it is, the decision is recorded once (`ACTION_RELAY_EVENT`) and the
 * brain starts nothing for it; false for any other source or session.
 */
export function relayCockpitDecision(store: Store, sourceRef: string | null | undefined, at: Date = new Date()): boolean {
  const m = /^approval:([1-9]\d*)$/.exec(sourceRef ?? "");
  if (m === null) return false;
  const approvalId = Number(m[1]);
  const card = store.prepare<[number], { requesting_session: number | null; status: string }>("SELECT requesting_session, status FROM approvals WHERE id = ?").get(approvalId);
  if (card === undefined || card.requesting_session === null || (card.status !== "approved" && card.status !== "denied")) return false;
  const sessionId = card.requesting_session;
  const runId = store.prepare<[number], number>("SELECT id FROM loomwright_action_runs WHERE session_id = ? ORDER BY id DESC LIMIT 1").pluck().get(sessionId);
  if (typeof runId !== "number") return false;
  store.transaction(() => {
    const seen = store.prepare<[string, number], number>("SELECT 1 FROM events WHERE kind = ? AND json_extract(payload_json, '$.approval_id') = ? LIMIT 1").pluck().get(ACTION_RELAY_EVENT, approvalId);
    if (seen === undefined) appendEvent(store, ACTION_RELAY_EVENT, { sessionId, taskId: null }, { approval_id: approvalId, run_id: runId, decision: card.status }, at.toISOString());
  });
  return true;
}

/** The event recording which run took up a relayed card (`continueRelayedCockpitRuns`): `{approval_id, from_run, run_id}`. */
export const ACTION_CONTINUED_EVENT = "loomwright_action_continued";

/**
 * The newest run of the chain that starts at run `runId`: the run itself, or the newest run that took up one of its
 * cards, followed to its own newest such run. Decisions on one run's cards are one conversation. A run counts once it
 * has a session, and while it is still going before its session has started (so the chain waits for it); one that
 * ended without ever starting a session is passed over, its predecessor's session staying the one to continue.
 */
function chainTipOf(store: Store, runId: number): LoomwrightActionRunRow | undefined {
  let tip = getCockpitRun(store, runId);
  for (let hops = 0; tip !== undefined && hops < 1000; hops++) {
    const next = store
      .prepare<[string, number], number>(
        `SELECT r.id FROM events e JOIN loomwright_action_runs r ON r.id = json_extract(e.payload_json, '$.run_id')
          WHERE e.kind = ? AND json_extract(e.payload_json, '$.from_run') = ? AND (r.session_id IS NOT NULL OR r.status IN ('running', 'awaiting_approval')) ORDER BY r.id DESC LIMIT 1`,
      )
      .pluck()
      .get(ACTION_CONTINUED_EVENT, tip.id);
    if (next === undefined) return tip;
    tip = getCockpitRun(store, next);
  }
  return tip;
}

/**
 * The due work's half of D150: for each chain of runs (`chainTipOf`) with approved relayed cards no run has taken up,
 * start ONE run continuing the chain's newest session with every such card, once no run of the chain is still going
 * (a chain still running is left for the next tick). Answers the runs it started or closed.
 */
export function continueRelayedCockpitRuns(deps: CockpitActionDeps): LoomwrightActionRunRow[] {
  const store = deps.store;
  // The approved relayed cards no run has taken up, by card. A card is taken up once and never relayed again after it.
  const waiting = foldEvents(store, "relayed-cards", [ACTION_RELAY_EVENT, ACTION_CONTINUED_EVENT], () => ({ open: new Map<number, number>(), taken: new Set<number>() }), (state, e) => {
    const p = JSON.parse(e.payload_json) as { approval_id?: unknown; run_id?: unknown; decision?: unknown };
    if (typeof p.approval_id !== "number") return;
    if (e.kind === ACTION_CONTINUED_EVENT) {
      state.taken.add(p.approval_id);
      state.open.delete(p.approval_id);
    } else if (p.decision === "approved" && typeof p.run_id === "number" && !state.taken.has(p.approval_id)) state.open.set(p.approval_id, p.run_id);
  }).open;
  const chains = new Map<number, { tip: LoomwrightActionRunRow; approvals: number[] }>();
  for (const [approvalId, runId] of [...waiting]) {
    const tip = chainTipOf(store, runId);
    if (tip === undefined) continue;
    const chain = chains.get(tip.id) ?? { tip, approvals: [] };
    chain.approvals.push(approvalId);
    chains.set(tip.id, chain);
  }
  const out: LoomwrightActionRunRow[] = [];
  for (const { tip, approvals } of chains.values()) {
    const row = continueChain(deps, tip, approvals);
    if (row !== undefined) out.push(row);
  }
  return out;
}

function continueChain(deps: CockpitActionDeps, tip: LoomwrightActionRunRow, approvalIds: readonly number[]): LoomwrightActionRunRow | undefined {
  const store = deps.store;
  if (tip.session_id === null || tip.status === "running" || tip.status === "awaiting_approval") return undefined;
  const session = deps.sessions.getSession(tip.session_id);
  // Wait only while the session runs; an orphaned one (its group may run on) can't be resumed either, so it closes below.
  if (session !== undefined && (session.status === "starting" || session.status === "running")) return undefined;
  const cards = approvalIds.map((id) => getApproval(store, id)).filter((c): c is NonNullable<typeof c> => c !== undefined);
  const envelope = envelopeOf(tip.args);
  if (cards.length === 0 || envelope === undefined) return undefined;
  const at = deps.now().toISOString();
  // Each card is taken up once, claimed with the run's row in one transaction; a closed row records why nothing ran.
  const begin = (status: LoomwrightActionRunStatus, outcome?: string): number | undefined =>
    store.transaction(() => {
      const taken = store.prepare<[string, number], number>("SELECT 1 FROM events WHERE kind = ? AND json_extract(payload_json, '$.approval_id') = ? LIMIT 1").pluck();
      if (cards.some((c) => taken.get(ACTION_CONTINUED_EVENT, c.id) !== undefined)) return undefined;
      const id = insertRun(store, { workspaceId: tip.workspace_id, action: tip.action, envelope, startedBy: "owner", mode: tip.mode_at_start, status, approvalId: cards[0]!.id, at, ...(outcome === undefined ? {} : { outcome, finished: true }) });
      for (const c of cards) appendEvent(store, ACTION_CONTINUED_EVENT, { sessionId: tip.session_id, taskId: null }, { approval_id: c.id, from_run: tip.id, run_id: id }, at);
      return id;
    });
  const closed = (status: LoomwrightActionRunStatus, outcome: string): LoomwrightActionRunRow | undefined => {
    const id = begin(status, outcome);
    if (id === undefined) return undefined;
    const row = getCockpitRun(store, id) as LoomwrightActionRunRow;
    notifyEnd(deps, row);
    return row;
  };
  if (session === undefined || !isContinuableStatus(session.status)) {
    return closed("failed", `not_continuable: the session that asked (${tip.session_id}) is ${session?.status ?? "gone"}, so the approved step did not run; start ${tip.action} again`);
  }
  const target = deps.targetOf(tip.workspace_id);
  if ("error" in target) return closed("inert", `${target.error}: ${target.message}`);
  const action = cockpitActionsOf(target.contract).find((a) => a.name === tip.action);
  if (action === undefined || action.kind !== "command" || envelope.kind !== "command") return closed("inert", "action_unknown: the installed Loomwright no longer lists this command; the approved step did not run");
  const refused = runRefusal(deps, target, action, envelope.args);
  if (refused?.error === "project_busy") return undefined;
  if (refused !== undefined) return closed("refused", `${refused.error}: ${refused.message}`);
  const id = begin("running");
  if (id === undefined) return undefined;
  const prompt = [...cards.map((c) => approvedStepNote(c.action, heldCommandOf(c.payload_json))), "Then carry on with the command's work and report as you would have."].join("\n\n");
  void launch(deps, target, action, id, envelope, { prompt, continueFrom: tip.session_id });
  return getCockpitRun(store, id);
}

/** What a per-run Stop or Kill did. */
export type CockpitRunStopResult = { readonly ok: true; readonly run: LoomwrightActionRunRow } | (CockpitRefusal & { readonly run?: LoomwrightActionRunRow; readonly session_id?: number | null });

/**
 * The owner's per-run Stop (`stop`: SIGTERM to the script's `bash`, then SIGKILL after `SCRIPT_STOP_GRACE_MS`) or Kill
 * (`kill`: SIGKILL now, cutting a Stop's grace short) of guarded run `runId`, as the session manager's Stop and Kill
 * end a session. No later step starts (janitor-act's act or confirming read), and the run ends `failed` with an
 * outcome that starts `owner_stop:` or `owner_kill:` (or `done`, when every step had already succeeded). Answers the
 * row once the run has ended. Refused, changing nothing: `not_found`; `not_running` (it has ended or waits for its
 * card); `session_run` (a command run: its session has the session manager's Stop and Kill, `POST /sessions/:id/stop`
 * and `/kill`); `not_live` (a `running` row this process does not run, which `reconcileCockpitRuns` closes).
 */
export async function stopCockpitRun(deps: CockpitActionDeps, runId: number, mode: "stop" | "kill"): Promise<CockpitRunStopResult> {
  if (mode !== "stop" && mode !== "kill") return refusal("invalid_input", "mode must be stop or kill");
  const row = getCockpitRun(deps.store, runId);
  if (row === undefined) return refusal("not_found", `no action run ${runId}`);
  if (row.status !== "running") return { ...refusal("not_running", `action run ${runId} is ${row.status}, not running`), run: row };
  if (envelopeOf(row.args)?.kind === "command") {
    const how = row.session_id === null ? "its session has not started yet; stop it once it has" : `stop its session ${row.session_id}`;
    return { ...refusal("session_run", `a command run is its session's to stop: ${how}`), run: row, session_id: row.session_id };
  }
  const control = controlsOf(deps.store).get(runId);
  if (control === undefined) return { ...refusal("not_live", `this kernel is not running action run ${runId}`), run: row };
  endGuarded(control, mode === "kill" ? "owner_kill" : "owner_stop");
  return { ok: true, run: await control.done };
}

/** The prompt a command run starts with: `/loomwright:<command> <args>`, kernel-built from checked words. */
export function cockpitCommandPrompt(command: string, args: readonly string[]): string {
  return [`/loomwright:${command}`, ...args].join(" ");
}

/** Whether a command start with `effect` runs under a D44/D45 run policy (`cockpitCommandPolicy`): `outward`. */
function runsUnderRunPolicy(effect: CockpitEffect): boolean {
  return effect === "outward";
}

/** The session policy a command start runs under (`cockpitStartPolicy`, `./action-policy.ts`). */
function commandPolicy(action: CockpitActionDef, args: readonly string[]): ToolPolicy {
  if (action.declaration === null) throw new Error(`${action.name} is not a command`);
  return cockpitStartPolicy(action.declaration, args).policy;
}

const SESSION_OUTCOME: Partial<Record<SessionStatus, string>> = { stopped: "the session was stopped", "failed:auth": "the session could not authenticate" };

/**
 * A page start (lq2, D56): queue ONE kernel run launch, the project's Manager's backlog run on the D44 path (D55's
 * queue), and close the cockpit run `done` naming the queue row. No session starts here: the kernel's launch starts it
 * when its turn comes, under the frozen run policy, as the Manager, on its model and limits. The plan is read again
 * (the Manager or the plan doc may have changed since an Ask card was shown).
 */
function queuePage(deps: CockpitActionDeps, target: CockpitTarget, id: number, plan: PagePlan, why?: string): LoomwrightActionRunRow {
  const queued = queueRunOf(deps, target, id, plan);
  return "error" in queued ? finish(deps, id, "failed", queued.error) : finish(deps, id, "done", queuedOutcome(queued.id, plan.manager, why));
}

/** Queue `plan`'s run. D194: a run of picked items has no plan doc yet, so their list is written first (`picked-list.ts`). */
function queueRunOf(deps: CockpitActionDeps, target: CockpitTarget, id: number, plan: PagePlan): { readonly id: number } | { readonly error: string } {
  const at = deps.now();
  let backlog = plan.backlog;
  if (backlog === null) {
    try {
      backlog = writePickedList(target.workspace.path, plan.items, at, plan.plan_doc ?? undefined);
    } catch (err) {
      return { error: `items_not_written: Studio couldn't write the list of requirements to run (${firstLine(errorMessage(err))}), so nothing started` };
    }
  }
  try {
    return { id: queuePageRun(deps.store, target.workspace.id, plan.manager, plan.attribution, backlog, at, plan.flags, envelopeOf(getCockpitRun(deps.store, id)?.args ?? null)?.asked_by_playbook) };
  } catch (err) {
    if (plan.backlog === null) removePickedList(target.workspace.path, backlog);
    throw err;
  }
}

/** D293: keep what start `id` left out on its row, for the page and the run's record; nothing left out clears it. */
function recordLeftOut(store: Store, id: number, items: readonly LeftOut[]): void {
  const words = leftOutWords(items);
  if (words === undefined) store.prepare("UPDATE loomwright_action_runs SET args = json_remove(args, '$.left_out') WHERE id = ? AND json_valid(args) AND json_type(args, '$.left_out') IS NOT NULL").run(id);
  else store.prepare("UPDATE loomwright_action_runs SET args = json_set(args, '$.left_out', ?) WHERE id = ? AND json_valid(args)").run(words, id);
}

/** What `plan` left out that is not in the live run `runId`: a start that joins that run names those itself. */
const leftElsewhere = (plan: PagePlan, runId: string): readonly LeftOut[] => plan.left_out.filter((i) => i.place.in !== "run" || i.place.run_id !== runId);

/** The outcome of a queued page start: `queued: run queue N, <manager>'s run[ — <why>]` (the app reads the id and the why). */
const queuedOutcome = (queueId: number, manager: string, why?: string): string => `queued: run queue ${queueId}, ${manager}'s run${why === undefined ? "" : ` — ${why}`}`;

/** D170: the event a page start that read a live run appends: what it decided and why, Loomwright's answer when it ran. */
export const RUN_JOIN_EVENT = "automate_run_join";

/** D183: the notification source of a join the kernel tried again. */
export const RUN_JOIN_SOURCE = "kernel:run-join";

/** D170: what the join reads for one start: the decision, the running run and the contract's add, read now. */
interface JoinRead {
  readonly decided: JoinPlan;
  readonly running_run: string | null;
  readonly action: CockpitActionDef | undefined;
}

/** D170: decide whether this start joins the checkout's live run, from what the kernel reads now (`joinPlanOf`). */
function readJoin(deps: CockpitActionDeps, target: CockpitTarget, envelope: Pick<RunEnvelope, "owner_join">, plan: Pick<PagePlan, "manager" | "owner_flags" | "items"> & { readonly left_out?: readonly LeftOut[] }): JoinRead {
  const ws = target.workspace.path;
  const read = (deps.readRunState ?? ((c: string) => readActiveRunState(deps.store, c)))(ws);
  // An unreadable run state is no live run to join: the start is queued and the queue's own launch reads it again (D55).
  const state = read.ok ? summarizeRuns(read).state : "idle";
  const running = read.ok ? read.runs.find((r) => r.status === "running" && r.lane_of === undefined) : undefined;
  const live = running === undefined ? undefined : liveRunOf(deps.store, ws, running.run_id);
  const queueAdd = cockpitActionsOf(target.contract).find((a) => a.name === QUEUE_ADD_ACTION && a.kind === "action");
  const decided = joinPlanOf({
    ownerStart: envelope.owner_join === true,
    state,
    run: live,
    action: queueAdd === undefined ? undefined : { args_template: queueAdd.args_template, script: queueAdd.script },
    manager: plan.manager,
    // D175: only the flags the owner typed: a count resolved from the profile is not a difference from the live run.
    flags: plan.owner_flags,
    // D293: the items this run itself holds are offered too: the join skips and names them, and says `already` when they are all.
    items: [...plan.items, ...(plan.left_out ?? []).filter((i) => i.place.in === "run" && i.place.run_id === live?.run_id).map((i) => i.path)],
  });
  return { decided, running_run: running?.run_id ?? null, action: queueAdd };
}

/**
 * A page start (D170, amending lq2/D56 and D55): when the checkout's live run takes added items (`joinPlanOf`), the
 * owner's start adds the plan's open items to it through Loomwright's own `automate-queue.sh add`; otherwise, or when
 * Loomwright refuses, it queues the Manager's run as before (`queuePage`) and its outcome says why it couldn't join.
 * D183: an add with no answer (or a busy run lock) queues the run too, and the kernel tries the join again
 * (`joinRetriesDue`). Synchronous unless the add runs, so a start with nothing live answers `done` at once, as before.
 */
function startPageRun(deps: CockpitActionDeps, target: CockpitTarget, id: number, envelope: RunEnvelope): Promise<LoomwrightActionRunRow> {
  const plan = pageRunPlan(deps, target, envelope.args, envelope.picked);
  if ("error" in plan) return Promise.resolve(finish(deps, id, "failed", `${plan.error}: ${plan.message}`));
  const { decided, running_run, action } = readJoin(deps, target, envelope, plan);
  const ref = { sessionId: null, taskId: null };
  if (decided.kind !== "already" && nothingLeft(plan)) return Promise.resolve(finish(deps, id, "failed", `items_not_ready: ${nothingLeftWords(plan.left_out)}`));
  recordLeftOut(deps.store, id, decided.kind === "already" ? leftElsewhere(plan, decided.run_id) : plan.left_out);
  if (decided.kind === "none") return Promise.resolve(queuePage(deps, target, id, plan));
  if (decided.kind === "already") {
    appendEvent(deps.store, RUN_JOIN_EVENT, ref, { action_run: id, workspace_id: target.workspace.id, run_id: decided.run_id, joined: false, already: true }, deps.now().toISOString());
    return Promise.resolve(finish(deps, id, "done", `already: ${decided.words}`));
  }
  if (decided.kind === "fallback") {
    appendEvent(deps.store, RUN_JOIN_EVENT, ref, { action_run: id, workspace_id: target.workspace.id, run_id: running_run, joined: false, reason: decided.reason }, deps.now().toISOString());
    return Promise.resolve(queuePage(deps, target, id, plan, decided.reason));
  }
  return joinLiveRun(deps, target, id, envelope, plan, decided, action as CockpitActionDef);
}

/** D194: what the owner's start would do now, before any item is ticked: join the running run, or queue one of its own. */
export type StartOutlook =
  | { readonly how: "new"; readonly run_id: null; readonly limit: null; readonly room: null; readonly why: null }
  /** The running run can't take items (`why`), so a new run waits behind it. */
  | { readonly how: "wait"; readonly run_id: string | null; readonly limit: null; readonly room: null; readonly why: string }
  /** `room`: how many more items the run's own limit leaves; null when it has none. */
  | { readonly how: "join"; readonly run_id: string; readonly limit: number | null; readonly room: number | null; readonly why: null };

/** A stand-in no run's Queue holds, so the outlook asks "would an item be taken?" by the join's own rule. */
const ANY_ITEM = "(any item)";

/** `StartOutlook` for `target`, decided by the same rule as the start itself (`joinPlanOf`). Reads only. */
export function startOutlook(deps: CockpitActionDeps, target: CockpitTarget): StartOutlook {
  const fresh: StartOutlook = { how: "new", run_id: null, limit: null, room: null, why: null };
  const page = pageRunTarget(deps.store, target.workspace.id);
  if ("error" in page) return fresh;
  const { decided, running_run } = readJoin(deps, target, { owner_join: true }, { manager: page.manager, owner_flags: {}, items: [ANY_ITEM] });
  if (decided.kind === "fallback") return { how: "wait", run_id: running_run, limit: null, room: null, why: decided.reason };
  if (decided.kind !== "join") return fresh;
  const text = boundedRunFile(join(target.workspace.path, ".supervisor", "automate", `${decided.run_id}.md`)) ?? "";
  const { limit } = runConfigOf(text);
  return { how: "join", run_id: decided.run_id, limit, room: limit === null ? null : Math.max(0, limit - queueItemsOf(text).size), why: null };
}

/** The live run the join reads: its run file's text and the coordinator Studio linked it to. `undefined`: unreadable. */
function liveRunOf(store: Store, checkout: string, runId: string): LiveRunRead | undefined {
  const text = boundedRunFile(join(checkout, ".supervisor", "automate", `${runId}.md`));
  if (text === undefined) return undefined;
  const row = store
    .prepare<[string, string, string], { coordinator_session: number; agent: string }>(
      "SELECT coordinator_session, agent FROM lane_runs WHERE parent_run_id = ? AND checkout IN (?, ?) AND settled_at IS NULL ORDER BY coordinator_session DESC LIMIT 1",
    )
    .get(runId, checkout, resolve(checkout));
  if (row === undefined) return { run_id: runId, text };
  const launched = runLaunchOf(store, row.coordinator_session);
  // A playbook run's launch names its playbook by id (a number); a page run's names none (`null`).
  const named = launched?.run.playbook;
  const playbook = named === undefined || named === null || named === "" ? null : String(named);
  return { run_id: runId, text, linked: { agent: row.agent, coordinator_session: row.coordinator_session, playbook } };
}

/** A run file's text, at most `MAX_RUN_FILE_BYTES`; `undefined` when it can't be read as a regular file. */
function boundedRunFile(path: string): string | undefined {
  try {
    const st = lstatSync(path);
    if (!st.isFile() || st.size > MAX_RUN_FILE_BYTES) return undefined;
    return readRunText(path);
  } catch {
    return undefined;
  }
}

/** D183: what one try of an add came to. `record` is the `automate_run_join` event's own fields. */
type JoinTry =
  | { readonly kind: "joined"; readonly words: string; readonly record: Record<string, unknown> }
  | { readonly kind: "refused"; readonly reason: string; readonly record: Record<string, unknown> }
  | { readonly kind: "unanswered"; readonly reason: string; readonly record: Record<string, unknown> };

/**
 * Run Loomwright's add once for a start that joins (D170). Added: the owner's words, and the kernel launches the one
 * coordinator resume Loomwright's own `queue_added` fire asked for (`wakeAfterAdd`). D183: an add with no answer or a
 * busy lock is `unanswered`, and before it is called that the run file is read again: an add Studio stopped may still
 * have written its rows (the timeout ends only the script's own pid, and Loomwright writes all or nothing), and an
 * item already in the run's Queue is never added twice. All of them there: joined, Loomwright's answer lost. Some:
 * the next try adds only the rest (`joinPlanOf` skips the rows already there).
 */
async function tryJoin(deps: CockpitActionDeps, target: CockpitTarget, id: number, envelope: RunEnvelope, decided: Extract<JoinPlan, { kind: "join" }>, action: CockpitActionDef): Promise<JoinTry> {
  const ws = target.workspace.path;
  const refused = (reason: string, record: Record<string, unknown> = {}): JoinTry => ({ kind: "refused", reason, record });
  const script = scriptPathOf(target.installPath, action.script as string);
  if (script === undefined) return refused("Studio couldn't find this Loomwright's add script, so the new run waits its turn.");
  const runfile = join(ws, ".supervisor", "automate", `${decided.run_id}.md`);
  const args = queueAddArgs(action.args_template, { runfile, items: decided.items, owner_command: ownerCommandOf(envelope.picked === undefined ? envelope.args : ["(requirements picked in Studio)", ...envelope.args]) });
  if (args === undefined) return refused("This Loomwright's add takes an input Studio doesn't fill yet, so the new run waits its turn.");
  let env: NodeJS.ProcessEnv;
  try {
    if (deps.laneCommandEnv === undefined) return refused("Studio can't run commands for the running run here, so the new run waits its turn.");
    env = { ...deps.laneCommandEnv(decided.coordinator_session), LOOMWRIGHT_AUTO_RESUME_LAUNCHER: HOST_LAUNCHER };
  } catch (err) {
    return refused(`Studio couldn't build the running run's command env (${firstLine(errorMessage(err))}), so the new run waits its turn.`);
  }
  const res = await (deps.queueAddRunner ?? runScript)(script, args, { cwd: ws, env, timeoutMs: QUEUE_ADD_TIMEOUT_MS });
  const verdict = addVerdictOf(res, firstLine);
  if (verdict.kind === "refused") return refused(verdict.reason, { exit: res.code, ...(verdict.answer === undefined ? {} : { refused: verdict.answer.refused }) });
  if (verdict.kind === "added") {
    const answer = verdict.answer;
    const woke = wakeAfterAdd(deps, id, decided, answer.woke);
    return { kind: "joined", words: addedWords(answer, decided.skipped), record: { joined: true, added: answer.added, limit: answer.limit, woke: answer.woke, wake: woke } };
  }
  const after = boundedRunFile(runfile);
  const inRun = after === undefined ? new Set<string>() : queueItemsOf(after);
  const landed = decided.items.filter((i) => inRun.has(i));
  if (landed.length === decided.items.length) {
    const n = landed.length;
    const words = `Added ${n === 1 ? "1 item" : `${n} items`} to the running run ${decided.run_id}; ${n === 1 ? "it starts" : "they start"} as lanes free up. Loomwright's answer was lost, but the run's Queue holds ${n === 1 ? "it" : "them"}.`;
    return { kind: "joined", words, record: { joined: true, answer_lost: true, exit: res.code, landed } };
  }
  return { kind: "unanswered", reason: verdict.reason, record: { exit: res.code, busy: verdict.busy, ...(landed.length > 0 ? { landed } : {}) } };
}

/**
 * The first try of a start that joins (D170). Joined: `added: …` (done). Refused: the fallback queue with
 * Loomwright's refusal as the reason, for good. D183: unanswered: the fallback queue too, whose outcome says when the
 * kernel tries again, and an `automate_run_join` event naming the queued run and the next try (`retry: pending`).
 */
async function joinLiveRun(deps: CockpitActionDeps, target: CockpitTarget, id: number, envelope: RunEnvelope, plan: PagePlan, decided: Extract<JoinPlan, { kind: "join" }>, action: CockpitActionDef): Promise<LoomwrightActionRunRow> {
  const record = (extra: Record<string, unknown>): void => {
    appendEvent(deps.store, RUN_JOIN_EVENT, { sessionId: null, taskId: null }, { action_run: id, workspace_id: target.workspace.id, run_id: decided.run_id, items: decided.items, skipped: decided.skipped, ...extra }, deps.now().toISOString());
  };
  const tried = await tryJoin(deps, target, id, envelope, decided, action);
  if (tried.kind === "joined") {
    record(tried.record);
    recordLeftOut(deps.store, id, leftElsewhere(plan, decided.run_id));
    return finish(deps, id, "done", `added: ${tried.words}`);
  }
  if (tried.kind === "refused") {
    record({ joined: false, reason: tried.reason, ...tried.record });
    return queuePage(deps, target, id, plan, tried.reason);
  }
  const now = deps.now();
  const next = new Date(now.getTime() + (JOIN_RETRY_DELAYS_MS[0] as number));
  const queued = queueRunOf(deps, target, id, plan);
  if ("error" in queued) {
    record({ joined: false, reason: tried.reason, ...tried.record });
    return finish(deps, id, "failed", queued.error);
  }
  const queueId = queued.id;
  const reason = retryWords(tried.reason, decided.run_id, 2, next);
  record({ joined: false, reason, ...tried.record, retry: "pending", attempt: 1, queue_id: queueId, next_at: next.toISOString() });
  return finish(deps, id, "done", queuedOutcome(queueId, plan.manager, reason));
}

/** D183: one queued page run whose join waits for another try, as the events read. */
interface PendingJoin {
  readonly queue_id: number;
  readonly action_run: number;
  /** The tries spent so far. */
  readonly tries: number;
  /** When the next try is due (ms). */
  readonly due: number;
}

/** D183: whether a join event reads as a try that waits for another (D183's `retry: pending`, or D170's lost answer). */
function waitsForTry(e: Record<string, unknown>): boolean {
  if (e.retry === "pending") return true;
  if (e.retry !== undefined || e.joined !== false || e.already === true) return false;
  // Before D183 (live: action run 21, 2026-12-23): an add with no readable answer (`exit: null`) or a busy lock was
  // the last word. Its queued run is tried again, as one try spent.
  const busy = Array.isArray(e.refused) && e.refused.length > 0 && e.refused.every((r) => typeof r === "object" && r !== null && (r as { code?: unknown }).code === "run_busy");
  return ("exit" in e && e.exit === null && e.refused === undefined) || busy;
}

/**
 * D183: the queued page runs whose join waits for another try: each pending owner backlog row of the run queue whose
 * page start's last `automate_run_join` event reads `retry: pending` (it names the row, `queue_id`), or, from before
 * D183, an add with no readable answer whose start's outcome names the row (`queued: run queue N, …`, the kernel's
 * own words). Read only.
 */
function pendingJoins(store: Store): PendingJoin[] {
  const rows = store
    .prepare<[], { id: number }>(
      "SELECT id FROM event_queue WHERE status = 'pending' AND kind = 'message' AND json_extract(payload_json, '$.automate_run.kind') = 'backlog' AND json_extract(payload_json, '$.automate_run.started_by') = 'owner' ORDER BY id",
    )
    .all();
  const out: PendingJoin[] = [];
  for (const { id } of rows) {
    const named = store
      .prepare<[string, number], number>("SELECT json_extract(payload_json, '$.action_run') FROM events WHERE kind = ? AND json_extract(payload_json, '$.queue_id') = ? ORDER BY id DESC LIMIT 1")
      .pluck()
      .get(RUN_JOIN_EVENT, id);
    const actionRun =
      named ??
      store
        .prepare<[string, string], number>("SELECT id FROM loomwright_action_runs WHERE action = 'automate' AND status = 'done' AND (outcome = ? OR outcome LIKE ?) ORDER BY id DESC LIMIT 1")
        .pluck()
        .get(`queued: run queue ${id}`, `queued: run queue ${id},%`);
    if (typeof actionRun !== "number") continue;
    const last = store
      .prepare<[string, number], { at: string; payload_json: string }>("SELECT at, payload_json FROM events WHERE kind = ? AND json_extract(payload_json, '$.action_run') = ? ORDER BY id DESC LIMIT 1")
      .get(RUN_JOIN_EVENT, actionRun);
    if (last === undefined) continue;
    let e: Record<string, unknown>;
    try {
      e = JSON.parse(last.payload_json) as Record<string, unknown>;
    } catch {
      continue;
    }
    if (!waitsForTry(e)) continue;
    const tries = typeof e.attempt === "number" && Number.isSafeInteger(e.attempt) && e.attempt >= 1 ? e.attempt : 1;
    if (tries >= JOIN_TRIES) continue;
    const nextAt = typeof e.next_at === "string" ? Date.parse(e.next_at) : NaN;
    const due = Number.isFinite(nextAt) ? nextAt : Date.parse(last.at) + (JOIN_RETRY_DELAYS_MS[tries - 1] as number);
    out.push({ queue_id: id, action_run: actionRun, tries, due });
  }
  return out;
}

/** D183: the joins this process is trying now, per store (one try of a queued run at a time). */
const joinTries = new WeakMap<Store, Set<number>>();

/**
 * D183, one due-work tick: each queued page run whose join waits for another try and is due gets one try, unless its
 * last try is still going. Starts the tries and returns them; never awaits them. The caller holds it off while the
 * kill switch is engaged or the owner's update hold is on. A try settles every row it is given (`retryJoin`).
 */
export function joinRetriesDue(deps: CockpitActionDeps): Promise<void>[] {
  let busy = joinTries.get(deps.store);
  if (busy === undefined) {
    busy = new Set();
    joinTries.set(deps.store, busy);
  }
  const now = deps.now().getTime();
  const started: Promise<void>[] = [];
  for (const p of pendingJoins(deps.store)) {
    if (p.due > now || busy.has(p.queue_id)) continue;
    const mine = busy;
    mine.add(p.queue_id);
    started.push(
      retryJoin(deps, p)
        .catch(() => undefined)
        .finally(() => mine.delete(p.queue_id)),
    );
  }
  return started;
}

/**
 * D183: one more try of a queued page run's join, decided again from what the kernel reads now (`readJoin`), as the
 * first was: the start's own envelope, plan and the live run. The queued run is not started meanwhile only because its
 * checkout is busy (D55); if the run ended first, the queued run starts on its own and nothing is tried.
 * - Joined (or every item already in the run's Queue): the queued run is taken off the queue (`joined_live_run`), the
 *   start's outcome reads `added: …` / `already: …`, and the owner is told.
 * - Loomwright refuses, the join no longer applies (`fallback`), or the run is no longer live: the queued run waits its
 *   turn (or starts) as the fallback, the outcome says why, and the owner is told.
 * - No answer again: another try is due, or, the tries spent, the outcome says so and the owner is told.
 * Every try is one `automate_run_join` event (`retry`: joined | refused | ended | pending | spent).
 */
async function retryJoin(deps: CockpitActionDeps, p: PendingJoin): Promise<void> {
  const store = deps.store;
  const tryNo = p.tries + 1;
  const run = getCockpitRun(store, p.action_run);
  const envelope = run === undefined ? undefined : envelopeOf(run.args);
  if (run === undefined || envelope === undefined || envelope.owner_join !== true) return;
  const base = { action_run: p.action_run, workspace_id: run.workspace_id, queue_id: p.queue_id, attempt: tryNo };
  const record = (extra: Record<string, unknown>): void => {
    appendEvent(store, RUN_JOIN_EVENT, { sessionId: null, taskId: null }, { ...base, ...extra }, deps.now().toISOString());
  };
  const pending = (): boolean => store.prepare<[number], string>("SELECT status FROM event_queue WHERE id = ?").pluck().get(p.queue_id) === "pending";
  const target = deps.targetOf(run.workspace_id);
  const plan = "error" in target ? target : pageRunPlan(deps, target, envelope.args, envelope.picked, p.queue_id);
  const manager = "error" in plan ? null : plan.manager;
  // The try's record and outcome commit together (with a dequeue, `settleWith`'s `first`); the notice is told after,
  // outside that commit, so a notice that fails can never undo the try: the try state always advances.
  const settleWith = (first: () => Record<string, unknown>, retry: string, outcome: string, title: string, body: string, extra: Record<string, unknown>): void => {
    store.transaction(() => {
      record({ retry, ...first(), ...extra });
      reviseOutcome(store, p.action_run, outcome);
    });
    try {
      recordNotification(store, { source: RUN_JOIN_SOURCE, title: title.slice(0, MAX_NOTIFICATION_TITLE), body: body.slice(0, MAX_NOTIFICATION_BODY), about: { project: run.workspace_id } }, deps.now());
    } catch (err) {
      try {
        // It carries the try's own `retry`, so the last event still reads as the settled try (never a pre-D183 row).
        record({ retry, notice_failed: err instanceof Error ? err.message : String(err) });
      } catch {
        // The try is already recorded; a notice that can't be told nor noted is dropped.
      }
    }
  };
  const settle = (retry: string, outcome: string, title: string, body: string, extra: Record<string, unknown>): void => {
    settleWith(() => ({}), retry, outcome, title, body, extra);
  };
  const queued = (why: string): string => queuedOutcome(p.queue_id, manager ?? "the Manager", why);
  // Every branch below settles the try: a queued run that started or was removed meanwhile is never touched.
  if (!pending()) return;
  if ("error" in target || "error" in plan) {
    const why = `Studio can't try the join again (${"error" in plan ? plan.message : ""}), so this run waits its turn.`;
    settle("refused", queued(why), "Your items were not added to the running run", why, { joined: false, reason: why });
    return;
  }
  const { decided, running_run, action } = readJoin(deps, target, envelope, plan);
  if (decided.kind !== "already" && nothingLeft(plan)) {
    // D293: its items went elsewhere while it waited. The queued run says so itself at its turn and starts nothing.
    const why = nothingLeftWords(plan.left_out);
    settle("refused", queued(why), "Your items were not added to the running run", why, { joined: false, run_id: running_run, reason: why });
    return;
  }
  const joined = (words: string, prefix: "added" | "already", runId: string, extra: Record<string, unknown>): void => {
    const list = queuedRuns(store).find((q) => q.queue_id === p.queue_id)?.backlog ?? null;
    // Taken off the queue only while it still waits: a run that started meanwhile is never marked done. The dequeue,
    // the record and the outcome commit as one; only the notice is told after.
    let off = 0;
    const dequeue = (): Record<string, unknown> => {
      const at = deps.now().toISOString();
      off = store.prepare("UPDATE event_queue SET status = 'done', done_at = ?, last_error = ? WHERE id = ? AND status = 'pending'").run(at, JOINED_LIVE_RUN, p.queue_id).changes;
      if (off === 1) appendEvent(store, "automate_run_dequeued", { sessionId: null, taskId: null }, { queue_id: p.queue_id, reason: JOINED_LIVE_RUN, agent: plan.manager, kind: "backlog", checkout: target.workspace.path }, at);
      return { joined: prefix === "added", dequeued: off === 1 };
    };
    recordLeftOut(store, p.action_run, leftElsewhere(plan, runId));
    settleWith(dequeue, "joined", `${prefix}: ${words}`, `Your items joined the running run ${runId}`, words, extra);
    // D194: the items are the running run's now, so nothing runs their own list. Kept if the queued run started meanwhile.
    if (off === 1) removePickedList(target.workspace.path, list);
  };
  if (decided.kind === "none") {
    const why = "The running run ended before Studio could add these items, so this run starts on its own.";
    settle("ended", queued(why), "Your items will run as their own run", why, { joined: false, run_id: running_run, reason: why });
    return;
  }
  if (decided.kind === "already") {
    joined(decided.words, "already", decided.run_id, { run_id: decided.run_id, already: true });
    return;
  }
  if (decided.kind === "fallback") {
    settle("refused", queued(decided.reason), "Your items were not added to the running run", decided.reason, { joined: false, run_id: running_run, reason: decided.reason });
    return;
  }
  const tried = await tryJoin(deps, target, p.action_run, envelope, decided, action as CockpitActionDef);
  const runFields = { run_id: decided.run_id, items: decided.items, skipped: decided.skipped };
  if (tried.kind === "joined") {
    joined(tried.words, "added", decided.run_id, { ...runFields, ...tried.record });
    return;
  }
  if (tried.kind === "refused") {
    settle("refused", queued(tried.reason), "Your items were not added to the running run", tried.reason, { ...runFields, joined: false, reason: tried.reason, ...tried.record });
    return;
  }
  if (tryNo < JOIN_TRIES) {
    const next = new Date(deps.now().getTime() + (JOIN_RETRY_DELAYS_MS[tryNo - 1] as number));
    const reason = retryWords(tried.reason, decided.run_id, tryNo + 1, next);
    store.transaction(() => {
      record({ retry: "pending", ...runFields, joined: false, reason, ...tried.record, next_at: next.toISOString() });
      reviseOutcome(store, p.action_run, queued(reason));
    });
    return;
  }
  const why = spentWords(tried.reason, decided.run_id);
  settle("spent", queued(why), "Your items were not added to the running run", why, { ...runFields, joined: false, reason: why, ...tried.record });
}

/** D183: the queue's reason for a queued run whose items joined the live run instead. */
export const JOINED_LIVE_RUN = "joined_live_run";

/** D183: a settled page start's outcome, revised by a later try of its join (its status and end stay as they were). */
function reviseOutcome(store: Store, id: number, outcome: string): void {
  store.prepare("UPDATE loomwright_action_runs SET outcome = ? WHERE id = ? AND status = 'done'").run(line(outcome), id);
}

/**
 * Loomwright's `queue_added` fire answered "resumed the coordinator" with the kernel's host launcher: queue that resume
 * (D118's path) through the wake supervisor, once per start, unless a wake block stands. Anything else (`held` while a
 * driver is live, whose lane-wait reports the add) wakes nothing. Answers what happened, for the record.
 */
function wakeAfterAdd(deps: CockpitActionDeps, actionRun: number, decided: Extract<JoinPlan, { kind: "join" }>, woke: string | null): string {
  if (!queueAddedResumed(woke)) return woke === null ? "no_fire" : "loomwright_held";
  const store = deps.store;
  return store.transaction((): string => {
    const run = openLaneRuns(store).find((r) => r.parent_run_id === decided.run_id && r.coordinator_session === decided.coordinator_session);
    if (run === undefined) return "run_not_linked";
    const block = wakeBlock(store, run, { run_status: "running", lanes: [], waves: [] }, { getSession: (sid) => deps.sessions.getSession(sid), ...(deps.killSwitchEngaged === undefined ? {} : { killSwitchEngaged: deps.killSwitchEngaged }) });
    if (block !== undefined) {
      appendEvent(store, COORDINATOR_WAKE_UNLAUNCHED_EVENT, { sessionId: run.coordinator_session, taskId: null }, { lane_run: run.id, parent_run_id: run.parent_run_id, checkout: run.checkout, why: block, lines: [woke] }, deps.now().toISOString());
      return `blocked: ${block}`;
    }
    const w = requestWake(store, run, { owner: "queue_add", transition: `queue-add ${actionRun}`, reasons: ["the owner's start added items to this run's Queue; Loomwright's queue_added fire resumed the coordinator to plan them at its next fill"], now: deps.now(), extra: { via: "loomwright_auto_resume", lines: [woke], action_run: actionRun } });
    return w.woke ? `woke: queue ${w.queue_id}` : w.why;
  });
}

/** D150: a command run that continues an earlier run's session, with the kernel's note as its prompt. */
interface RunContinuation {
  readonly prompt: string;
  readonly continueFrom: number;
}

async function runCommand(deps: CockpitActionDeps, target: CockpitTarget, action: CockpitActionDef, id: number, envelope: RunEnvelope, cont?: RunContinuation): Promise<LoomwrightActionRunRow> {
  const settings = deps.wrightSettings();
  if (settings === undefined) return finish(deps, id, "failed", "wright_settings_unreadable: Wright's model and permission mode can't be read, so no session started");
  let handle: SessionHandle;
  try {
    handle = await deps.sessions.startSession({
      agent: COCKPIT_RUN_AGENT,
      prompt: cont?.prompt ?? cockpitCommandPrompt(action.name, envelope.args),
      ...(cont === undefined ? {} : { continueFrom: cont.continueFrom }),
      model: settings.model,
      effort: settings.effort ?? null,
      permissionMode: settings.permissionMode,
      cwd: target.workspace.path,
      policy: commandPolicy(action, envelope.args),
      // lq8 (D60): a Loomwright command is Loomwright's work, so it runs on the owner's run provider (the CLI login).
      authUse: "run",
      // 28p: a run-policy command carries the repo's claim holder, as 28g's playbook run does, so a later session of
      // either kind can continue the run (Loomwright refuses `claim_holder_not_in_session` otherwise).
      ...(runsUnderRunPolicy(effectOfStart(action, envelope.args)) && typeof target.workspace.repo === "string" ? { claimHolder: studioClaimHolder(target.workspace.repo, host().computerName()) } : {}),
      // D160: a cockpit command the owner ran (or its continuation) is run work.
      startReason: { kind: "run_work", detail: { via: "cockpit_command", command: action.name, ...(cont === undefined ? {} : { continues: cont.continueFrom }) } },
    });
  } catch (err) {
    // An admission refusal (budget, cap), a Loomwright refusal (no install, unreadable scripts) or any other: no session.
    const code = typeof (err as { code?: unknown }).code === "string" ? `${(err as { code: string }).code}: ` : "";
    return finish(deps, id, "failed", `session_not_started: ${code}${errorMessage(err)}`);
  }
  const at = deps.now().toISOString();
  deps.store.transaction(() => {
    deps.store.prepare("UPDATE loomwright_action_runs SET session_id = ? WHERE id = ?").run(handle.id, id);
    appendEvent(deps.store, "loomwright_action_started", { sessionId: handle.id, taskId: null }, { source: COCKPIT_RUN_SOURCE, run_id: id, workspace_id: target.workspace.id, action: action.name }, at);
  });
  const status = await handle.done;
  return closeFromSession(deps, id, handle.id, status, await handle.result);
}

/**
 * How many of session `sessionId`'s tool calls the rail refused, and each distinct `tool: reason` (at most 3). A hold
 * is not a refusal: `approval_required` (a held call the owner then approves and the session retries), `dry_run` and
 * `draft_mode` are recorded as `deny` too, and are left out exactly as `NOT_MISTAKE_DENY_REASONS` leaves them out of
 * the Studio view, so an approved outward write or an AskUserQuestion never marks a run `blocked:`.
 */
function deniedCallsOf(deps: CockpitActionDeps, sessionId: number): { readonly count: number; readonly kinds: readonly string[] } {
  try {
    const holds = NOT_MISTAKE_DENY_REASONS.map(() => "?").join(", ");
    const rows = deps.store
      .prepare<(number | string)[], { tool: string | null; reason: string | null }>(
        `SELECT json_extract(payload_json, '$.tool') AS tool, json_extract(payload_json, '$.reason') AS reason FROM events WHERE session_id = ? AND kind = 'tool_decision' AND json_extract(payload_json, '$.decision') = 'deny' AND COALESCE(json_extract(payload_json, '$.reason'), '') NOT IN (${holds}) ORDER BY id`,
      )
      .all(sessionId, ...NOT_MISTAKE_DENY_REASONS);
    const kinds = [...new Set(rows.map((r) => `${r.tool ?? "tool"}: ${r.reason ?? "denied"}`))].slice(0, 3);
    return { count: rows.length, kinds };
  } catch {
    // The outcome is still written without the marker; a read failure never fails the run's close.
    return { count: 0, kinds: [] };
  }
}

/**
 * Close command run `id` from its session's end `status` and its text `result`: `undefined` when the text is not known (a
 * run closed after a restart). A completed session that said nothing is `failed` (D266): nobody can tell what it did.
 */
function closeFromSession(deps: CockpitActionDeps, id: number, sessionId: number, status: SessionStatus, result: string | null | undefined): LoomwrightActionRunRow {
  const silent = status === "completed" && result !== undefined && isSilent(result);
  const ok = status === "completed" && !silent;
  let outcome = silent
    ? "the session ended without saying what it did"
    : ok
      ? result === undefined
        ? "the session completed"
        : `completed: ${result}`
      : (SESSION_OUTCOME[status] ?? cutShortWords(deps.store, sessionId) ?? `the session ended ${status}`);
  // The kill switch engages before it stops every session (`POST /stop-all`), so a session stopped while it is engaged
  // was ended by it: marked `kill_switch:` so a signal run it ended does not consume its fingerprint.
  // A session that was denied tool calls may report `completed` having changed nothing (lc-5: `setup` once was denied
  // its script and still read as a plain `done`). Its outcome then carries `blocked:`, naming the tool and the rail's
  // reason for each kind of denial, never the command text (it can carry paths). Written before the kill-switch mark,
  // which must stay the outcome's first word (`SIGNAL_DEDUPE_SQL` reads it as a prefix).
  const denied = deniedCallsOf(deps, sessionId);
  if (denied.count > 0) outcome = `blocked: ${denied.count} tool call${denied.count === 1 ? " was" : "s were"} denied (${denied.kinds.join(", ")}); ${outcome}`;
  if (status === "stopped" && readsEngaged(deps)) outcome = `kill_switch: the kill switch was engaged; ${outcome}`;
  const row = finish(deps, id, ok ? "done" : "failed", outcome);
  try {
    appendEvent(deps.store, "loomwright_action_ended", { sessionId, taskId: null }, { source: COCKPIT_RUN_SOURCE, run_id: id, status: row.status }, deps.now().toISOString());
  } catch {
    // The run's row is the record; a lost event never fails it.
  }
  return row;
}

/** The absolute path of guarded `script` under `installPath` when it is a regular file inside the install, else `undefined`. */
export function scriptPathOf(installPath: string, script: string): string | undefined {
  if (!isAbsolute(installPath)) return undefined;
  const path = resolve(installPath, script);
  if (!isInsideResolved(path, installPath)) return undefined;
  try {
    return lstatSync(path).isFile() ? path : undefined;
  } catch {
    return undefined;
  }
}

/** One line for a set of row outcomes: `done N`, then each failure. */
function rowsOutcome(rows: readonly { id: string; outcome: string }[]): { status: "done" | "failed"; outcome: string } {
  const failed = rows.filter((r) => r.outcome !== "done");
  const done = rows.length - failed.length;
  if (failed.length === 0) return { status: "done", outcome: `done ${done} of ${rows.length} rows` };
  return { status: "failed", outcome: `done ${done} of ${rows.length} rows; ${failed.map((r) => `${r.id}: ${r.outcome}`).join("; ")}` };
}

/** Whether the kill switch reads engaged; an unreadable switch reads not engaged here (the caller's label only). */
function readsEngaged(deps: CockpitActionDeps): boolean {
  try {
    return killSwitchOf(deps)();
  } catch {
    return false;
  }
}

/** The outcome prefix for a guarded run ended by `why`. */
const GUARDED_END_OUTCOME: Readonly<Record<GuardedEnd, string>> = Object.freeze({
  kill_switch: "kill_switch: the kill switch was engaged while the script ran, so it was ended",
  owner_stop: "owner_stop: the owner stopped the run",
  owner_kill: "owner_kill: the owner killed the run",
});

/**
 * Run guarded action `id`'s script under `control`. It is ended by the kill switch (read every `killSwitchPollMs`;
 * once engaged, the run is stopped) or by the owner's per-run Stop or Kill (`stopCockpitRun`). A stop sends the step
 * in flight SIGTERM, then SIGKILL after the grace; a kill sends SIGKILL at once. Either refuses any later step
 * (janitor-act's act or confirming read), so the run ends `failed` with the reason first (`kill_switch:`,
 * `owner_stop:`, `owner_kill:`), unless every step had already succeeded.
 */
async function runGuarded(deps: CockpitActionDeps, target: CockpitTarget, action: CockpitActionDef, id: number, envelope: RunEnvelope, control: GuardedControl): Promise<LoomwrightActionRunRow> {
  const engaged = killSwitchOf(deps);
  const poll = setInterval(() => {
    try {
      if (engaged()) endGuarded(control, "kill_switch");
    } catch {
      // An unreadable switch is read again on the next tick.
    }
  }, deps.killSwitchPollMs ?? GUARDED_KILL_SWITCH_POLL_MS);
  poll.unref?.();
  // Each step gets the run's two signals; once either aborted, no further step starts.
  const bound =
    (runner: GuardedRunner): JanitorRunner =>
    (script, args, cwd) =>
      control.stop.signal.aborted || control.kill.signal.aborted
        ? Promise.reject(Object.assign(new Error("the run was ended"), { name: "AbortError" }))
        : runner(script, args, cwd, control.stop.signal, control.kill.signal);
  let ended: { status: "done" | "failed"; outcome: string };
  try {
    ended = await guardedSteps(deps, target, action, envelope, bound);
  } finally {
    clearInterval(poll);
  }
  // A run whose every step had already succeeded when it was ended is `done` as it is; any other ended run says why.
  if (control.endedBy !== null && ended.status === "failed") return finish(deps, id, "failed", `${GUARDED_END_OUTCOME[control.endedBy]}; ${ended.outcome}`);
  return finish(deps, id, ended.status, ended.outcome);
}

/** A guarded action's steps, each run through `bound` (the run's abort signal); answers how the run ends. */
async function guardedSteps(
  deps: CockpitActionDeps,
  target: CockpitTarget,
  action: CockpitActionDef,
  envelope: RunEnvelope,
  bound: (runner: GuardedRunner) => JanitorRunner,
): Promise<{ status: "done" | "failed"; outcome: string }> {
  const script = action.script === null ? undefined : scriptPathOf(target.installPath, action.script);
  if (script === undefined) return { status: "failed", outcome: "script_unavailable: the action's script is not a file inside the Loomwright install" };
  const checkout = target.workspace.path;
  const ids = idsOf(envelope.input.ids);
  if (action.name === JANITOR_ACT.name && action.script === JANITOR_ACT.script) {
    // actJanitor as-is (Design decision 1); first a fresh read, so a picked row janitor would force-unlock, or one it
    // no longer lists, is never handed to `act`.
    const runner = bound(deps.janitorRunner ?? runJanitorScript);
    const before = await readJanitor(script, checkout, runner);
    if (!before.ok) return { status: "failed", outcome: `janitor_unreadable: ${before.why}` };
    const listed = new Map(before.rows.map((r) => [r.id, r.action] as const));
    const refused = ids.filter((r) => listed.get(r) === FORCE_UNLOCK_ROW || !listed.has(r)).map((r) => ({ id: r, outcome: listed.has(r) ? "failed: force_unlock_refused" : "failed: not_listed" }));
    const act = ids.filter((r) => !refused.some((x) => x.id === r));
    const acted = await actJanitor(script, checkout, act, runner);
    const all = [...acted, ...refused].sort((a, b) => ids.indexOf(a.id) - ids.indexOf(b.id));
    return rowsOutcome(all);
  }
  const runner = bound(deps.guardedRunner ?? runJanitorScript);
  let said = "";
  try {
    said = line(String((await runner(script, envelope.args, checkout)) ?? ""));
  } catch (err) {
    const e = err as { name?: unknown; killed?: unknown };
    const why = e.name === "AbortError" ? "ended" : e.killed === true ? "timeout" : errorMessage(err);
    return { status: "failed", outcome: `script_failed: ${why}` };
  }
  // A script that acts on no rows (a setup writer) may still refuse with exit 0, so its own words, one clipped line,
  // ride in the outcome for the caller that confirms the write by a fresh read.
  if (ids.length === 0) return { status: "done", outcome: line(`the script ran; it acts on no rows${said === "" ? "" : `; it said: ${said}`}`) };
  if (action.report === null || deps.reportRowIds === undefined) return { status: "failed", outcome: `unconfirmed: no fresh report read confirms rows ${ids.join(", ")}` };
  const fresh = await deps.reportRowIds(target, action.report);
  const rows = ids.map((r) => ({ id: r, outcome: !fresh.ok ? `failed: report_unreadable: ${fresh.why}` : fresh.ids.has(r) ? "failed: row_still_listed" : "done" }));
  return rowsOutcome(rows);
}

// ---- After a restart (invariant 2) ------------------------------------------------------------------------------

/**
 * Close the `running` runs no live work stands behind: one whose session ended (from its row: `completed` → `done`,
 * any other end → `failed`), and one with no session recorded that this process is not running (the kernel stopped
 * before it ended → `failed`). A run whose session is still live, or that this process runs, is left as it is.
 * Answers the rows it closed.
 */
export function reconcileCockpitRuns(deps: CockpitActionDeps): LoomwrightActionRunRow[] {
  const running = deps.store.prepare<[], { id: number; session_id: number | null }>("SELECT id, session_id FROM loomwright_action_runs WHERE status = 'running' ORDER BY id").all();
  const mine = flights(deps.store);
  const closed: LoomwrightActionRunRow[] = [];
  for (const r of running) {
    if (mine.has(r.id)) continue;
    if (r.session_id === null) {
      closed.push(finish(deps, r.id, "failed", "interrupted: the kernel stopped before the run ended"));
      continue;
    }
    const session = deps.sessions.getSession(r.session_id);
    if (session === undefined) {
      closed.push(finish(deps, r.id, "failed", "the run's session is gone"));
      continue;
    }
    if (isTerminalStatus(session.status)) closed.push(closeFromSession(deps, r.id, r.session_id, session.status as SessionStatus, undefined));
  }
  return closed;
}
