// The Loomwright cockpit's read projection (lc-3): what the screen's action cards and "running now" show, served as
// read-only fields on lc-2's two GET reads (`GET /loomwright/workspaces/:id` gains `actions` and `running`; each
// `GET /loomwright/overview` row gains `running`, `../console/loomwright.ts`).
//
// - `cockpitCatalogueOf`: one entry per cockpit action, in `cockpitActionsOf` order (the contract's own list: Studio
//   adds none, so an action only the contract names still gets an entry, in its stored mode, `manual` when none).
//   Each entry carries the action's declared fields, its mode and forced-manual reason (`cockpitModesOf`), the
//   sentence the Ask card shows for it (`changesOf`), its latest run in the workspace, and, for an exclusive action,
//   why single drain would refuse a start now (`singleDrainRefusal`), or null.
// - `workspaceRunningOf`: the workspace's Loomwright run state (`readActiveRunState`, retired runs left out, then
//   `summarizeRuns`) with the ids of its run files reading `running` (a lane's run id keeps its `-L<n>` suffix), and
//   the kernel's live sessions whose cwd is inside the workspace (the `GET /status` query, `../api/server.ts`).
//
// Read only: nothing here writes a row, starts a run or holds state; every value is derived from the existing
// authorities above, never re-derived. Every string a contract or a run supplies (a description, `refuses`, an
// outcome, a run id) is untrusted data the screen renders as text.
//
// CLI-safe (`kernel/test/feature-seams.test.ts`): it imports no Agent SDK, no session manager and not `kernel.ts`.
import { basename } from "node:path";
import { readActiveRunState } from "../automate/retired-runs.js";
import { summarizeRuns } from "../automate/run-state.js";
import { oneLine } from "../automate/text-rules.js";
import type { RunStateRead, RunSummary } from "../automate/run-state.js";
import { isInsidePath } from "../protected-paths.js";
import type { SessionStatus } from "../sessions/types.js";
import type { LoomwrightActionMode } from "../store/migrations/027_loomwright_cockpit.js";
import type { Store } from "../store/store.js";
import { changesOf, cockpitActionsOf, cockpitModesOf, getCockpitRun, singleDrainRefusal } from "./actions.js";
import { GRANT_ACTION, GRANT_WRITE_ACTION } from "./ai-routing-write.js";
import type { CockpitActionDef, CockpitActionDeps, CockpitTarget, ForcedManualReason, LoomwrightActionRunRow } from "./actions.js";
import { COCKPIT_COMMAND_MODULE_SCRIPT_NEEDS, SETUP_MODULE_ALIASES, startEffect } from "./action-policy.js";
import type { CockpitEffect, CockpitSource } from "./cockpit-contract.js";
import type { LoomwrightContractEntry } from "./contract.js";
import { isStartDrivenAction } from "./run-join.js";

// ---- The action catalogue -----------------------------------------------------------------------------------------

/** One cockpit action as its card shows it. */
export interface CockpitCatalogueEntry {
  readonly name: string;
  readonly kind: "command" | "action";
  /** A command's one-line description from the install's contract; null for a guarded action or a command with none. */
  readonly description: string | null;
  /** As declared; null when nothing says (it then runs as `outward`). */
  readonly effect: CockpitEffect | null;
  readonly exclusive: boolean;
  readonly needs_input: readonly string[];
  readonly secret_input: boolean;
  readonly refuses: string | null;
  readonly report: string | null;
  readonly source: CockpitSource | null;
  /** The owner's stored mode (no row: `manual`); `forced_manual` set means it is always `manual` whatever this says. */
  readonly mode: LoomwrightActionMode;
  readonly forced_manual: ForcedManualReason | null;
  /** For a command Studio cannot run, the guarded action that does its work from the kernel (`CockpitActionDef.handled_by`); else null. */
  readonly handled_by: string | null;
  /** What running it changes: the same sentence the Ask card shows (`changesOf`). */
  readonly changes: string;
  /** The workspace's latest run of it, or null. */
  readonly last_run: LoomwrightActionRunRow | null;
  /** For an exclusive action, why single drain refuses a start now (`run_live`, `run_state_unreadable`); else null. */
  readonly unavailable: { readonly error: string; readonly message: string } | null;
  /**
   * For a command that takes a module or subcommand word first (`setup`): each word the start form offers, with the
   * effect a start naming it runs with and what that changes (`cockpitModulesOf`). Empty for every other entry.
   */
  readonly modules: readonly CockpitModuleChoice[];
}

/** One module or subcommand word a command's start form offers. */
export interface CockpitModuleChoice {
  readonly name: string;
  /** Other words that name this module in a start (`SETUP_MODULE_ALIASES`: readiness's checklist ids), for deep links. */
  readonly aliases: readonly string[];
  readonly effect: CockpitEffect;
  readonly changes: string;
}

/** Words that only print help: never offered as a module. */
const HELP_WORDS: ReadonlySet<string> = new Set(["help", "-h", "--help"]);

/**
 * The module words a command's start form offers: the subcommands its install declares, else (an install that
 * declares none) the modules Studio's fallback table knows for it (`COCKPIT_COMMAND_MODULE_SCRIPT_NEEDS`). Each with
 * the effect a start naming it runs with (`startEffect`) and what that changes. Help words are left out. Pure.
 */
export function cockpitModulesOf(action: CockpitActionDef, project: string): CockpitModuleChoice[] {
  const decl = action.declaration;
  if (decl === null) return [];
  const fallback = Object.hasOwn(COCKPIT_COMMAND_MODULE_SCRIPT_NEEDS, decl.name) ? Object.keys(COCKPIT_COMMAND_MODULE_SCRIPT_NEEDS[decl.name] ?? {}) : [];
  const words = (decl.subcommands.length > 0 ? decl.subcommands : fallback).filter((w) => !HELP_WORDS.has(w));
  const aliasesOf = (name: string): string[] => Object.keys(SETUP_MODULE_ALIASES).filter((a) => SETUP_MODULE_ALIASES[a] === name);
  return words.map((name) => ({ name, aliases: aliasesOf(name), effect: startEffect(decl, [name]), changes: changesOf(action, project, [name]) }));
}

/**
 * Every cockpit action of `target`'s contract, in `cockpitActionsOf` order, as the Actions area shows it. `commands`
 * is the install's parsed contract's command list (`LoomwrightContract.commands`), read for each command's
 * description. Reads the store (modes, latest runs) and, when an action is exclusive, the workspace's run state
 * through `deps.readRunState` (once); writes nothing and starts nothing.
 */
export function cockpitCatalogueOf(
  deps: CockpitActionDeps,
  target: CockpitTarget,
  commands: readonly Pick<LoomwrightContractEntry, "name" | "description">[],
): CockpitCatalogueEntry[] {
  // D170: an action the page Start drives (the queue add) has no card of its own.
  const actions = cockpitActionsOf(target.contract).filter((a) => !isStartDrivenAction(a.name));
  const modes = new Map(cockpitModesOf(deps.store, target.contract, target.workspace.id).map((m) => [m.action, m] as const));
  const descriptions = new Map(commands.map((c) => [c.name, c.description] as const));
  const latest = new Map(
    deps.store
      .prepare<[number], { action: string; id: number }>("SELECT action, max(id) AS id FROM loomwright_action_runs WHERE workspace_id = ? GROUP BY action")
      .all(target.workspace.id)
      .map((r) => [r.action, r.id] as const),
  );
  // Single drain does not depend on which exclusive action asks: read it once, and only when one is listed.
  const drain = actions.some((a) => a.exclusive) ? (singleDrainRefusal(deps, target) ?? null) : null;
  // The project name the Ask card's `changes` is built with (`projectOf` in `./actions.ts`).
  const project = basename(target.workspace.path) || target.workspace.path;
  return actions.map((a) => {
    const mode = modes.get(a.name);
    const runId = latest.get(a.name);
    return {
      name: a.name,
      kind: a.kind,
      description: a.kind === "command" ? (descriptions.get(a.name) ?? null) : null,
      effect: a.effect,
      exclusive: a.exclusive,
      needs_input: [...a.needs_input],
      secret_input: a.secret_input,
      refuses: a.refuses,
      report: a.report,
      source: a.source,
      mode: mode?.mode ?? "manual",
      forced_manual: mode?.forced_manual ?? null,
      handled_by: a.handled_by,
      changes: changesOf(a, project, [], a.name === GRANT_ACTION || a.name === GRANT_WRITE_ACTION),
      last_run: runId === undefined ? null : (getCockpitRun(deps.store, runId) ?? null),
      unavailable: a.exclusive ? drain : null,
      modules: cockpitModulesOf(a, project),
    };
  });
}

// ---- What is running ----------------------------------------------------------------------------------------------

/** One live kernel session working in the workspace. */
export interface WorkspaceRunningSession {
  readonly id: number;
  readonly agent: string;
  readonly status: SessionStatus;
}

/** What runs in a workspace now: its Loomwright run state (or why it can't be read) and the kernel sessions in it. */
export interface WorkspaceRunning {
  readonly loomwright: { readonly state: RunSummary["state"]; readonly run_ids: readonly string[] } | { readonly error: "run_state_unreadable"; readonly message: string };
  readonly sessions: readonly WorkspaceRunningSession[];
}

/** The longest run-state reason served (a run-state reason is a code, but an injected reader's is untrusted). */
const MAX_REASON = 200;

/**
 * What runs in the workspace at `path` now. `readRunState` is the engine's reader (default `readActiveRunState`,
 * retired runs left out). `loomwright.run_ids` are the run files reading `running`, in file order, a lane's keeping its
 * `-L<n>` suffix; `sessions` are the `starting` / `running` sessions (the `GET /status` query) whose cwd is the
 * workspace or inside it. Reads only.
 */
export function workspaceRunningOf(store: Store, path: string, readRunState?: (checkout: string) => RunStateRead): WorkspaceRunning {
  const read = (readRunState ?? ((checkout: string) => readActiveRunState(store, checkout)))(path);
  const loomwright: WorkspaceRunning["loomwright"] = read.ok
    ? { state: summarizeRuns(read).state, run_ids: read.runs.filter((r) => r.status === "running").map((r) => r.run_id) }
    : { error: "run_state_unreadable", message: `Loomwright's run state in this workspace can't be read (${oneLine(read.reason).slice(0, MAX_REASON)})` };
  const sessions = store
    .prepare<[], { id: number; agent: string; status: SessionStatus; cwd: string | null }>(
      "SELECT id, agent, status, cwd FROM sessions WHERE status IN ('starting', 'running') ORDER BY id",
    )
    .all()
    .filter((s) => s.cwd !== null && s.cwd !== "" && isInsidePath(s.cwd, path))
    .map((s) => ({ id: s.id, agent: s.agent, status: s.status }));
  return { loomwright, sessions };
}
