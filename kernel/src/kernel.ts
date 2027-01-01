// Composes the kernel daemon (item 08): store, auth, budget, sessions, event
// loop and the loopback API, started in a fixed order and stopped in reverse.
// Mechanism only (invariant 1): the daemon passes no handler of its own and
// nothing is preinstalled; `KernelOptions.handlers` is for other compositions
// (tests). The phase 2 feature contributions (`SHIPPED_CONTRIBUTIONS`, each
// shipping only what its item has built, e.g. the brain's `message` handler)
// are merged once, before the store opens.
import { onOwnPorts, ownPorts } from "./host/own-ports.js";
import { withdrawOwnerQuestions } from "./approvals/replace.js";
import { readFileSync, rmSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { settleStranded } from "./brain/answers.js";
import { LOOKING_TOOLS, browserUse, countLooking, endAtStop, holdLooking, recoverLooking, stopLooking } from "./browser/looking.js";
import { FRAME_SESSION_TOOLS } from "./gui/frame-session.js";
import { recoverFrameMakes } from "./gui/frame-make.js";
import { closeModelQuestions } from "./browser/model-question.js";
import { CHAT_TOOLS } from "./brain/chats.js";
import { browserTaskTool } from "./browser/task-tool.js";
import { CARD_CHECK_TOOLS, recoverCardChecks } from "./loomwright/card-check.js";
import { recoverAsks } from "./loomwright/doing-ask.js";
import { registerProposedToolsAudit } from "./agents/past-tool-lists.js";
import { WRIGHT_ID, readAgentSettings } from "./agents/settings.js";
import { closeDeadRuns } from "./playbooks/runs.js";
import type { AgentLimits } from "./agents/settings.js";
import { ensureApiToken } from "./api/token.js";
import { isKillSwitchEngaged } from "./api/kill-switch.js";
import { API_HOST, startApiServer } from "./api/server.js";
import type { ApiServer, ApiServerDeps, ApiServerOptions } from "./api/server.js";
import { API_KEY_PROVIDER_ID } from "./auth/api-key.js";
import { AUTH_PROVIDER_ENV, authProviderFromEnv } from "./auth/provider-env.js";
import { startHost } from "./host/index.js";
import { readAuthChoice, readRunsAuthChoice } from "./auth/choice.js";
import type { AuthControl, AuthProviderSource, RestartOutcome } from "./auth/choice.js";
import type { KeychainDeleter, KeychainReader, KeychainWriter } from "./auth/keychain.js";
import { SUBSCRIPTION_TOKEN_ID, availableProviderIds, selectAuthProvider } from "./auth/registry.js";
import { Detector } from "./detect/detector.js";
import type { DetectorView } from "./detect/detector.js";
import type { AuthProvider, AuthProviderDeps, BaseEnv } from "./auth/types.js";
import { registerRoleUpgradeAudit } from "./brain/past-templates.js";
import { Budget, clockOf } from "./budget/index.js";
import { countLive, holdAtStop, liveStarts } from "./budget/token-limits.js";
import type { AgentLimitsLookup } from "./budget/index.js";
import { registerLoomwrightCockpit, setupOrphansDue } from "./console/loomwright.js";
import { registerGateway } from "./gateway/gateway.js";
import type { GatewayAdapter } from "./gateway/types.js";
import { startLaneStopTimer, stopAllLanes } from "./loomwright/lane-watch.js";
import { updateHoldRefusal } from "./loomwright/update-hold.js";
import { shortWakeRefusal } from "./health/mac-state.js";
import type { MacReaders } from "./health/mac-state.js";
import { runStepDenyText, startRunStep } from "./sessions/run-steps.js";
import { recordSessionOutput } from "./console/output.js";
import { isPaused } from "./console/pause.js";
import { HEALTH_SAMPLER } from "./console/health.js";
import { setMachineHealthSource } from "./automate/machine-health-source.js";
import { healthWatchSource } from "./health/index.js";
import { PHASE1_RESERVED, mergeContributions } from "./features/contribution.js";
import type { ContributedTool, FeatureContribution, MergedContributions } from "./features/contribution.js";
import { SHIPPED_CONTRIBUTIONS } from "./features/index.js";
import { loadCommandNeeds } from "./features/job-needs.js";
import { calendarTools } from "./integrations/calendar/tools.js";
import { emailTools } from "./integrations/email/tools.js";
import { mcpProxyTools } from "./integrations/mcp/tools.js";
import type { McpToolGrants } from "./integrations/mcp/tools.js";
import { toolsForConnectors } from "./integrations/tool-filter.js";
import type { ConnectorKind, GitHubClient } from "./integrations/types.js";
import { NO_REF, appendEvent } from "./loop/internal.js";
import { EventLoop } from "./loop/loop.js";
import { takeWorstHold } from "./loop/holds.js";
import { startLoopLagWatch } from "./loop/loop-lag.js";
import type { LoopLagWatchDeps } from "./loop/loop-lag.js";
import type { EventHandlers, EventLoopDeps } from "./loop/types.js";
import type { SessionTokenMint } from "./sessions/github-session-auth.js";
import { platformFence } from "./fence/index.js";
import { projectBoxes } from "./fence/project-box.js";
import { FENCE_SOURCE } from "./fence/setting.js";
import { recordNotification } from "./notifications/record.js";
import { starterGone } from "./sessions/session-fence.js";
import { RunNotes } from "./fence/run-notes.js";
import { SessionManager } from "./sessions/manager.js";
import type { AdmissionDecision, AdmissionRequest, SessionManagerDeps, SessionManagerOptions } from "./sessions/types.js";
import { starterFault, useProjectBox, workHome, workStarter } from "./sessions/work-user.js";
import { Store, resolveDataDir } from "./store/store.js";
import { cardDeliveryNote, deliverCardAnswer, recoverCardDeliveries, relaySentNote, sendRelayedCardAnswer } from "./loomwright/lane-card.js";
import { coordinatesOpenLaneRun, heldScopesOf, installOfSession } from "./loomwright/lane-view.js";
import { KERNEL_MCP_SERVER_NAME, approvalApplierOf, assertKernelToolsList, createKernelMcpServer, heldToolCheckOf, kernelToolCatalogue } from "./tools/server.js";
import { writeFileAtomic } from "./tools/handoff.js";

/** Selects the auth provider when `--auth-provider` is not given. */
export { AUTH_PROVIDER_ENV };

/** `<dataDir>/api.json`: where the API listens. Never holds the token. */
export const API_INFO_FILENAME = "api.json";

/** What `api.json` holds. */
export interface ApiInfo {
  readonly port: number;
  readonly host: typeof API_HOST;
  readonly pid: number;
  readonly started_at: string;
  /** The other ports the kernel listens on now (`./host/own-ports.ts`). Always written, so that a reader can tell "none" from "not said". */
  readonly also: readonly number[];
}

export interface KernelOptions {
  /** Defaults to `resolveDataDir(env)` (`STUDIO_DATA_DIR`, else `~/.loomwright-studio`). */
  readonly dataDir?: string;
  /** `--auth-provider <id>`; wins over `STUDIO_AUTH_PROVIDER`. */
  readonly authProviderId?: string;
  /** Read for `STUDIO_DATA_DIR` / `STUDIO_AUTH_PROVIDER`, and the sessions' base env. Defaults to `process.env`. */
  readonly env?: BaseEnv;
  /** The API port. Default 0: OS-assigned. */
  readonly port?: number;
  /** D321: a port that is already open, by its number among this process's files (`takeOpenPort`). */
  readonly openPort?: number;
  /** Session-manager settings other than the ones the kernel wires itself. */
  readonly sessions?: Partial<
    Pick<SessionManagerOptions, "loomwrightPath" | "installedPluginsPath" | "stopGraceMs" | "authTimeoutMs" | "resumeBackoffMs">
  >;
  /**
   * The event loop's handlers. Default none: every queued event ends
   * `event_unhandled`. `daemon.ts` never sets it (invariant 1: nothing is
   * preinstalled); a composition that is not the shipped daemon (the crash
   * test's harness, standing in for a playbook) passes its own.
   */
  readonly handlers?: EventHandlers;
  /**
   * The feature contributions to compose. Default `SHIPPED_CONTRIBUTIONS`
   * (each ships only what its item has built, e.g. the brain's `message`
   * handler, `POST /ask`, `GET /messages/:id` and `studio ask`; still no
   * playbook is preinstalled, invariant 1). A collision between two of
   * them, or with a phase 1 tool, route or subcommand or a `handlers` kind, is
   * refused before the store opens.
   */
  readonly contributions?: readonly FeatureContribution[];
  /**
   * Called (after the answer is sent) when the owner switches the auth provider
   * in Settings (D42): it must stop the kernel gracefully and have it start
   * again, so the new choice applies. The daemon wires it only under launchd
   * or `--host-pipe`, which start the kernel again. Absent: the choice is recorded and
   * applies at the next start.
   */
  readonly onRestartRequested?: () => void;
  /** Until when no session may start, because the host is about to replace the kernel (`host/pipe.ts`). Such a start waits in the queue. */
  readonly restingUntil?: () => Date | undefined;
}

/** How many sessions run now: what a planned restart waits for. */
export function runningSessions(store: Store): number {
  return store.prepare<[], { n: number }>("SELECT count(*) AS n FROM sessions WHERE status IN ('starting', 'running')").get()?.n ?? 0;
}

/** How long an event refused `restarting` waits before it is tried again (on the restarted kernel). */
export const RESTART_RETRY_MS = 30_000;

/** Every side effect of the composition, injectable for tests. */
export interface KernelDeps {
  readonly openStore?: (dataDir: string) => Store;
  readonly availableProviderIds?: () => Promise<string[]>;
  readonly selectAuthProvider?: (id: string, deps: AuthProviderDeps) => Promise<AuthProvider>;
  /** D143: the machine detector `GET /detect` reads; default one over this kernel's providers and the real probes. */
  readonly detector?: DetectorView;
  /** Defaults to the host's saved keys; used by the auth provider and the API token. */
  readonly keychain?: KeychainReader;
  /** Defaults to the host's saved keys (the API token's first start, and the owner's API key from Settings). */
  readonly keychainWriter?: KeychainWriter;
  /** Defaults to the host's saved keys (replacing the owner's API key from Settings). */
  readonly keychainDeleter?: KeychainDeleter;
  readonly randomBytes?: (size: number) => Buffer;
  readonly sessionDeps?: SessionManagerDeps;
  readonly loopDeps?: EventLoopDeps;
  /** D142: the event-loop lag watch's histogram, log and timer. Default: `perf_hooks`, stderr, an unref'd interval. */
  readonly loopLagDeps?: LoopLagWatchDeps;
  /**
   * The GitHub client a `poll` trigger lists its source through (passed to the
   * loop's due work as `DueWorkContext.github`). Defaults to none, and a due
   * poll then records `connector_missing` and never fetches. The shipped
   * daemon passes the real client (`daemonKernelDeps`, daemon-deps.ts).
   */
  readonly githubClient?: GitHubClient;
  /**
   * Builds the session token minter over the kernel's own store, once it is open
   * (the minter reads the connector row there). Defaults to none, and a live,
   * write-granted playbook session is then refused `github_token_unavailable`
   * with `detail: no_minter`. A `sessionTokenMint` in `KernelOptions.sessions`
   * wins over this. The shipped daemon passes the real one (`daemonKernelDeps`,
   * daemon-deps.ts).
   */
  readonly sessionTokenMintFor?: (store: Store) => SessionTokenMint;
  /**
   * The messaging gateway's channel adapters (D77). Defaults to none, and the
   * gateway then sends and receives nothing. The shipped daemon passes Telegram's
   * (`daemonKernelDeps`, daemon-deps.ts, build 3); a composition that is not the
   * shipped daemon (the gateway's live checks) passes its own.
   */
  readonly gatewayAdapters?: readonly GatewayAdapter[];
  readonly startApiServer?: (options: ApiServerOptions, deps: ApiServerDeps) => Promise<ApiServer>;
  /** Defaults to `() => new Date()`. */
  readonly now?: () => Date;
  /** Defaults to `process.pid`. */
  readonly pid?: number;
}

export interface Kernel {
  readonly dataDir: string;
  readonly store: Store;
  readonly authProvider: AuthProvider;
  readonly sessions: SessionManager;
  readonly loop: EventLoop;
  readonly api: { readonly port: number; readonly host: typeof API_HOST };
  readonly apiInfoPath: string;
  /** What the contributions registered (tools, routes, subcommands, handlers, due work), as merged. */
  readonly contributions: MergedContributions;
  /**
   * Graceful stop (SIGTERM/SIGINT): close the API, stop the loop, stop every
   * session in `shutdown` mode (they end `interrupted`, resumable after the
   * restart), remove `api.json` if it still names this pid, close the store.
   * Every step runs even when an earlier one failed; the first error is
   * rethrown after. Idempotent.
   */
  stop(): Promise<void>;
}

/** The build's default provider: `subscription-token` when this build has it, else `api-key` (D15, D29). */
async function defaultAuthProviderId(available: () => Promise<string[]>): Promise<string> {
  return (await available()).includes(SUBSCRIPTION_TOKEN_ID) ? SUBSCRIPTION_TOKEN_ID : API_KEY_PROVIDER_ID;
}

function nonEmpty(value: string | undefined): string | undefined {
  return value === undefined || value.trim() === "" ? undefined : value;
}

/** Remove `api.json` only while it names `pid`: a newer kernel's file is never removed. */
function removeApiInfoIfOurs(path: string, pid: number): void {
  let info: unknown;
  try {
    info = JSON.parse(readFileSync(path, "utf8"));
  } catch {
    return; // Absent or unreadable: nothing of ours to remove.
  }
  if (typeof info === "object" && info !== null && (info as { pid?: unknown }).pid === pid) rmSync(path, { force: true });
}

/**
 * The session manager's `admission` check, as the kernel wires it: every
 * request goes to the budget's playbook gate (`Budget.checkPlaybook`), with
 * its `playbook` (absent ⇒ `null`). A request that is not a playbook's
 * therefore gets exactly `Budget.check`'s verdict and events; a playbook's
 * `start` at its `token_limit_per_day` is refused `playbook_daily_limit`
 * until the next budget day (once-per-playbook-day `playbook_limit_reached`
 * and `notify` are the gate's).
 *
 * The manager launches every session on its one auth provider, so an admit
 * must name `provider` (the kernel's `authProvider.id`). An admit naming any
 * other provider (the gate's D28 API-key fallback, never reachable while the
 * kernel gives the `Budget` no API-key provider) throws: the manager fails
 * the start or resume closed, launching nothing (invariant 3).
 *
 * With `paused` (the kernel wires `isPaused` over its store, read on every
 * request), a request made while it returns true is refused with reason
 * `paused` and a `null` retryAt before the budget is asked, so the
 * budget writes no `admission_refused` event and no `notify` for it; the
 * loop parks the event under its usual rule (one `event_parked`, no notify).
 */
export function admissionFor(
  budget: Pick<Budget, "checkPlaybook">,
  provider: string | readonly string[],
  paused?: () => boolean,
  restartingUntil?: () => Date | undefined,
  hold?: (request: AdmissionRequest) => AdmissionDecision | undefined,
): (request: AdmissionRequest) => AdmissionDecision {
  return (request) => {
    if (paused?.() === true) return { admitted: false, reason: "paused", retryAt: null };
    // D93: while the owner's Loomwright update hold is on, a start in a saved workspace or a Manager wake waits in the
    // queue (retried each minute) instead of starting, so the run reaches a quiet point for the update.
    // D223: a Manager wake also waits while the Mac is in a short background wake.
    const held = hold?.(request);
    if (held !== undefined) return held;
    // D42 (23u): while an auth-switch restart checks for running sessions, nothing new is admitted, so no session can
    // start between that check and the stop. The event retries shortly after, on the restarted kernel.
    // D276: the same while the host asks for rest, because on Windows another kernel is about to take this one's place.
    // That wait lasts until the running sessions end, and the event retries on whichever kernel runs then.
    const until = restartingUntil?.();
    if (until !== undefined) return { admitted: false, reason: "restarting", retryAt: until.toISOString() };
    const verdict = budget.checkPlaybook({ ...request, playbook: request.playbook ?? null });
    if (!verdict.admitted) return { admitted: false, reason: verdict.reason, retryAt: verdict.retryAt };
    // lq8 (D60): with a run provider, a session launches on the provider its request named, which must be one of the
    // kernel's; any other admit (an API-key fallback, a mismatch) is refused, as before.
    const launchable = typeof provider === "string" ? [provider] : provider;
    if (verdict.provider !== request.provider || !launchable.includes(verdict.provider)) {
      throw new Error(`admission admitted provider ${verdict.provider}, but this session launches only on ${request.provider} (${launchable.join(", ")}): refusing (fail closed)`);
    }
    return { admitted: true };
  };
}

/** What holds a start in the queue before the budget is asked: the owner's update hold (D93), then the Mac's short background wake (D223). */
export function startHold(store: Store, request: AdmissionRequest, now: Date, mac?: MacReaders): AdmissionDecision | undefined {
  return updateHoldRefusal(store, request, now) ?? shortWakeRefusal(store, request, now, mac);
}

/** The two limits the budget applies, from a parsed `limits` (`delegation_depth` is not the budget's). */
function budgetLimitsOf(limits: AgentLimits | undefined): AgentLimitsLookup {
  return {
    ok: true,
    ...(limits?.tokens_per_day === undefined ? {} : { tokensPerDay: limits.tokens_per_day }),
    ...(limits?.sessions_at_once === undefined ? {} : { sessionsAtOnce: limits.sessions_at_once }),
  };
}

/**
 * The session manager's `connectorsFor`, as the kernel wires it: the
 * connectors the owner granted `agent` in its own settings file
 * (`connectors`), through the one reader, read afresh at every start and
 * resume. Any refusal (missing, invalid or model-less file, an id that names
 * no file) grants none: a session lists fewer tools, never more.
 */
export function connectorsFor(dataDir: string): (agent: string) => readonly ConnectorKind[] {
  return (agent) => {
    const r = readAgentSettings(dataDir, agent);
    return r.ok ? (r.settings.connectors ?? []) : [];
  };
}

/**
 * The session manager's `githubWriteFor`, as the kernel wires it: whether the
 * owner granted `agent` GitHub write in its own settings file (`connectors:
 * {github: "write"}`), through the one reader, read afresh at every start and
 * resume. Any refusal (missing, invalid or model-less file, an id that names no
 * file) grants no write: a session gets fewer rights, never more. The
 * daemon's deps wire the token minter (`daemonKernelDeps`, item 03's
 * `mintSessionToken`); a composition without them refuses a live session with
 * the write grant `github_token_unavailable` (`detail: no_minter`).
 */
export function githubWriteFor(dataDir: string): (agent: string) => boolean {
  return (agent) => {
    const r = readAgentSettings(dataDir, agent);
    return r.ok && r.settings.githubWrite === true;
  };
}

/**
 * Whether `agent` holds the GitHub write grant, for the session's tool list
 * (`toolsForConnectors`): `githubWriteFor` read for this one launch. No agent
 * (a session of no crew member) and a throw grant none (fail closed: the write
 * tools are not listed).
 */
function writeGrantOf(dataDir: string, agent: string | null): boolean {
  if (agent === null) return false;
  try {
    return githubWriteFor(dataDir)(agent);
  } catch {
    return false;
  }
}

/**
 * The MCP tool grants of `agent`, as the kernel wires them (phase 8 item 06):
 * the server tools the owner named under `jira` / `clickup` in the agent's own
 * settings file (`connectors: {jira: ["<tool>"]}`), through the one reader, read
 * afresh at every launch (a start and a resume). Any refusal (a missing, invalid
 * or model-less file, an id that names no file, no agent at all) or a read that
 * throws grants none: a session lists fewer tools, never more.
 */
export function mcpToolGrantsFor(dataDir: string): (agent: string | null) => McpToolGrants {
  return (agent) => {
    if (agent === null) return {};
    try {
      const r = readAgentSettings(dataDir, agent);
      return r.ok ? (r.settings.mcpGrants ?? {}) : {};
    } catch {
      return {};
    }
  };
}

/**
 * The MCP connector proxy tools `grants` names, built from `store`'s connector
 * rows (`mcpProxyTools`), its email tools (`emailTools`) and its calendar tools (`calendarTools`): the one proxy-list path, shared by the session's
 * listing (the `mcpServers` factory) and its policy (`mcpProxyToolsFor`).
 */
function proxyToolsOf(store: Store, grants: McpToolGrants): readonly ContributedTool[] {
  // A proxy tool that can't be built (a name clash, a broken row) is not listed: a session lists fewer tools, never more.
  try {
    return [...mcpProxyTools(store, grants), ...emailTools(store, grants), ...calendarTools(grants)];
  } catch {
    return [];
  }
}

/**
 * The session manager's `mcpProxyToolsFor`, as the kernel wires it (phase 8
 * item 22f): the session names (`mcp__kernel__<proxy>`) of exactly the proxy
 * tools a session of `agent` with `connectors` lists, through the same chain
 * the `mcpServers` factory lists them by: the owner's per-tool grant
 * (`mcpToolGrantsFor`), the proxies built from a connector row in use
 * (`proxyToolsOf`), narrowed by `toolsForConnectors` to a kind in `connectors`
 * and a tool the grant names. Read afresh at every start and resume, so a
 * grant change applies at the next one. Wright is read like any agent (D205):
 * what the owner ticks for it, its sessions may call; a write is still held.
 * Any refusal or throw on the way lists, and so adds, none.
 */
export function mcpProxyToolsFor(dataDir: string, store: Store): (agent: string, connectors: readonly ConnectorKind[]) => readonly string[] {
  const grantsOf = mcpToolGrantsFor(dataDir);
  return (agent, connectors) => {
    const grants = grantsOf(agent);
    return toolsForConnectors(proxyToolsOf(store, grants), connectors, false, grants).map((t) => `mcp__${KERNEL_MCP_SERVER_NAME}__${t.name}`);
  };
}

/**
 * The budget's `agentLimits` lookup, as the kernel wires it: each agent's
 * `limits.tokens_per_day` and `limits.sessions_at_once` from its own settings
 * file, `<dataDir>/config/agents/<id>.json`, through the one reader
 * (`readAgentSettings`), read afresh at every admission check and metered
 * result, so an edit applies at the agent's next start.
 *
 * - `ok`, or `model_unset` (the file parsed and validated; a missing model is
 *   the session's refusal, never the budget's): the limits the file sets,
 *   each absent one unset.
 * - `settings_missing` / `settings_invalid`: a refusal with that reason
 *   (fail closed: a deleted or broken file is never read as "no limit").
 * - `agent_id_invalid` (a label that fails the crew-id grammar and is not
 *   `wright`): no limits, so no per-agent check applies, as for a `null`
 *   agent. Such a label cannot name a settings file, so it has no limit the
 *   owner could have set (owner decision, 2026-10-18); the cap and a
 *   playbook's own limit still apply.
 *
 * Reading `wright` creates `wright.json` when it is absent (the one reader's
 * rule); a failure to create it throws, which fails the admission closed.
 */
export function agentLimitsFor(dataDir: string): (agent: string) => AgentLimitsLookup {
  return (agent) => {
    const r = readAgentSettings(dataDir, agent);
    if (r.ok) return budgetLimitsOf(r.settings.limits);
    switch (r.error) {
      case "model_unset":
        return budgetLimitsOf(r.limits);
      case "agent_id_invalid":
        return { ok: true };
      case "settings_missing":
        return { ok: false, reason: "settings_missing", file: r.file, message: r.message };
      case "settings_invalid":
        return { ok: false, reason: "settings_invalid", file: r.file, message: r.message };
    }
  };
}

/**
 * Start the kernel, in this order: merge `options.contributions` (default
 * `SHIPPED_CONTRIBUTIONS`; a `ContributionConflictError`,
 * `UnknownEventKindError` or `InvalidContributionError` rejects before any
 * side effect) and build the kernel-applied actions' applier from the merged
 * tools (`approvalApplierOf`; it refuses the same way); list the merged
 * tools through the Agent SDK's MCP server (`assertKernelToolsList`; a tool
 * whose input schema does not serialise, or that the listing omits, refuses
 * the same way, named: the phase 1 tools when they fail to list alone,
 * else the failing contributed ones); open
 * the `Store` (taking its lock); select
 * the auth provider (`--auth-provider`, else `STUDIO_AUTH_PROVIDER`, else the owner's choice in `config/auth.json` (D42), else the
 * build default); the `Budget` (each agent's limits read from its settings
 * file, `agentLimitsFor`); the `SessionManager` (wired to the budget and
 * given the kernel MCP server per launch); reap orphans left by an earlier
 * kernel; the `EventLoop` with `options.handlers` (none by default) plus the
 * contributed handlers and due work, started only while the kill switch
 * is NOT engaged; the API token (generated on first start); the API server
 * (given the applier, which the approvals decision reads); then
 * `<dataDir>/api.json` (mode 0600, no token).
 *
 * A failure after the store opened undoes what had started, in reverse
 * (API server, loop, sessions in `shutdown` mode, `api.json`, store), then
 * rethrows: nothing is left listening, no `api.json` is left behind and the
 * store lock is released.
 */
export async function startKernel(options: KernelOptions = {}, deps: KernelDeps = {}): Promise<Kernel> {
  // First: on a computer with no host the start stops here, with nothing opened or written.
  const computer = startHost();
  const env = options.env ?? process.env;
  const dataDir = options.dataDir ?? resolveDataDir(env);
  const now = deps.now ?? (() => new Date());
  const pid = deps.pid ?? process.pid;
  const startedAt = now();
  const apiInfoPath = join(dataDir, API_INFO_FILENAME);

  // Before the store opens: a deterministically broken composition has no side effect.
  const contributions = mergeContributions(options.contributions ?? SHIPPED_CONTRIBUTIONS, {
    // The same phase 1 lists `runCli` reserves: the CLI warns about exactly what refuses here.
    ...PHASE1_RESERVED,
    handlerKinds: Object.keys(options.handlers ?? {}),
  });
  // The tool catalogue of the composition's own tools, unfiltered: every session's drafting tools describe every tool a crew member can be granted.
  // The active Loomwright install's contract is read once, fail-safe (any error is the pinned table), for the needs of the commands the jobs reach.
  const toolCatalogue = kernelToolCatalogue(
    contributions.tools,
    loadCommandNeeds({ configured: options.sessions?.loomwrightPath, installedPluginsPath: options.sessions?.installedPluginsPath }),
  );
  // Built here too: a tool's applier outside KERNEL_APPLIED_ACTIONS refuses the start before the store opens.
  const approvalApplier = approvalApplierOf(contributions.tools, undefined, toolCatalogue);
  // Every tool's shape must list through the Agent SDK: one that cannot empties every session's tools/list.
  await assertKernelToolsList(contributions.tools);

  const store = (deps.openStore ?? ((dir: string) => new Store({ dataDir: dir })))(dataDir);
  // wa-c: Wright's settings reads here may upgrade an unedited proposed tool list, audited over this store (none without it),
  // and only at a top-level read (a read inside an open transaction, admission's or the meter's, leaves the file alone).
  const unregisterProposedToolsAudit = registerProposedToolsAudit(dataDir, {
    inTransaction: () => store.inTransaction,
    transaction: (fn) => store.transaction(fn),
    record: (kind, payload) => appendEvent(store, kind, NO_REF, payload, now().toISOString()),
  });
  // wa-b: `ensureMemoryFiles` here may replace an unedited past Wright `role.md`, audited over this store (none without it),
  // and only at a top-level call (never inside an open transaction).
  const unregisterRoleUpgradeAudit = registerRoleUpgradeAudit(dataDir, {
    inTransaction: () => store.inTransaction,
    transaction: (fn) => store.transaction(fn),
    record: (kind, payload) => appendEvent(store, kind, NO_REF, payload, now().toISOString()),
  });
  let sessions: SessionManager | undefined;
  let loop: EventLoop | undefined;
  // D142: the event-loop lag watch, stopped before the loop.
  let stopLoopLagWatch: (() => void) | undefined;
  // D311: goes on with the lane stops while the kill switch has the loop stopped.
  let stopLaneStopTimer: (() => void) | undefined;
  let api: ApiServer | undefined;
  let forgetPorts: (() => void) | undefined;
  let runNotes: RunNotes | undefined;
  // lc-2: the Loomwright cockpit engine registered over this store (Design decision 2); dropped before the store closes.
  let unregisterCockpit: (() => void) | undefined;
  // D77 build 2: the messaging gateway's live parts over this store, with the kernel's applier, so a decision from a
  // chat channel is applied as one from the app. The shipped daemon passes Telegram's adapter (build 3); the unregister closes it.
  const unregisterGateway = registerGateway(store, { adapters: deps.gatewayAdapters ?? [], applier: approvalApplier });
  // D42 (23u): set while an auth-switch restart is under way; admission refuses `restarting` until then.
  let restartingUntil: Date | undefined;
  const onRestartRequested = options.onRestartRequested;

  const teardown = async (): Promise<void> => {
    const failures: unknown[] = [];
    const step = async (fn: () => unknown): Promise<void> => {
      try {
        await fn();
      } catch (err) {
        failures.push(err);
      }
    };
    // D230: first, so the app ends its browser, and the request it holds here doesn't hold up the API's close.
    await step(() => stopLooking(store, "studio_stopped"));
    if (api !== undefined) await step(() => (api as ApiServer).close());
    if (stopLoopLagWatch !== undefined) await step(() => (stopLoopLagWatch as () => void)());
    if (stopLaneStopTimer !== undefined) await step(() => (stopLaneStopTimer as () => void)());
    if (loop !== undefined) await step(() => (loop as EventLoop).stop());
    if (sessions !== undefined) await step(() => (sessions as SessionManager).stopAll({ mode: "shutdown" }));
    if (runNotes !== undefined) await step(() => (runNotes as RunNotes).stop());
    setMachineHealthSource(undefined);
    // First, so that a listener that closes now doesn't write the file again.
    await step(() => forgetPorts?.());
    await step(() => removeApiInfoIfOurs(apiInfoPath, pid));
    if (unregisterCockpit !== undefined) await step(() => (unregisterCockpit as () => void)());
    await step(() => unregisterGateway());
    // Before the store closes, so no sink outlives its store.
    await step(() => unregisterProposedToolsAudit());
    await step(() => unregisterRoleUpgradeAudit());
    await step(() => store.close());
    if (failures.length > 0) throw failures[0];
  };

  try {
    const keychain = deps.keychain ?? computer.secrets;
    // D42: the flag, then the env var, then the owner's recorded choice (when this build has it), then the build default.
    const listProviders = deps.availableProviderIds ?? availableProviderIds;
    const available = await listProviders();
    const flagId = nonEmpty(options.authProviderId);
    const envId = flagId === undefined ? authProviderFromEnv(env) : undefined;
    const chosen = readAuthChoice(dataDir);
    const choiceId = chosen !== undefined && available.includes(chosen) ? chosen : undefined;
    const [providerId, providerSource]: [string, AuthProviderSource] =
      flagId !== undefined
        ? [flagId, "flag"]
        : envId !== undefined
          ? [envId, "env"]
          : choiceId !== undefined
            ? [choiceId, "choice"]
            : [await defaultAuthProviderId(async () => available), "default"];
    const pick = deps.selectAuthProvider ?? selectAuthProvider;
    const authProvider = await pick(providerId, { keychain, store, now });
    // Every other provider this build has, for Settings to show (health only): sessions run on `authProvider` alone.
    const otherProviders: AuthProvider[] = [];
    for (const id of available) if (id !== providerId) otherProviders.push(await pick(id, { keychain, store, now }));

    // lq8 (D60): the owner's run provider for Loomwright's work (`runs_provider`), when this build has it and it differs
    // from the session provider. Unset or unavailable: runs use the session provider, as before.
    const runsChoice = readRunsAuthChoice(dataDir);
    const runAuthProvider = runsChoice !== undefined && runsChoice !== providerId && available.includes(runsChoice) ? await pick(runsChoice, { keychain, store, now }) : undefined;
    const runAuthOf = runAuthProvider === undefined ? {} : { runAuthProvider };
    // D143: what this Mac has, read on the owner's request only. A provider's models are listed only while its
    // credential is usable, through an idle isolated session on that provider's own env (no turn runs).
    const detector: DetectorView =
      deps.detector ??
      new Detector(() =>
        [authProvider, ...otherProviders].map((p) => ({
          id: p.id,
          ready: () => {
            const health = p.health(now()).status;
            return health === "ok" || health === "expiring";
          },
          env: () => p.buildEnv(env),
        })),
      { now });

    const budget = new Budget({ store, authProvider, ...runAuthOf, agentLimits: agentLimitsFor(dataDir) }, { now });
    // The client the loop's due work gets, also given to a contributed tool's context (a poll playbook's dry run); absent stays absent.
    const githubOf = deps.githubClient === undefined ? {} : { github: deps.githubClient };
    // The session token minter, built over the open store; absent stays absent (no minter ⇒ a live, write-granted session is refused `no_minter`).
    const mintOf = deps.sessionTokenMintFor === undefined ? {} : { sessionTokenMint: deps.sessionTokenMintFor(store) };
    const mcpGrantsOf = mcpToolGrantsFor(dataDir);
    // D230: the models a browser task may be given. A list that can't be read is an empty one: the owner's saved choice still holds.
    const browseTool = browserTaskTool(async () => detector.modelsOf?.(authProvider.id) ?? (await detector.read().catch(() => undefined))?.models[authProvider.id]?.rows ?? []);
    // D235: Loomwright runs are only noted yet. Not with a stand-in for the CLI, whose tests start nothing real.
    if (deps.sessionDeps?.spawn === undefined) runNotes = new RunNotes({ store, fence: deps.sessionDeps?.fence ?? platformFence(), homeDir: deps.sessionDeps?.homeDir ?? homedir(), apiPort: () => api?.port, now });
    // D321: from here on what the kernel runs in a project is in that project's box, as its runs are.
    const projectBox = deps.sessionDeps?.spawn === undefined && workStarter() !== undefined ? projectBoxes(store) : undefined;
    useProjectBox(projectBox);
    const fault = starterFault();
    if (fault !== undefined) recordNotification(store, { source: FENCE_SOURCE, title: "Studio can't start anything", body: starterGone(fault) }, now());
    const limitClock = clockOf({ now });
    const manager = new SessionManager(
      {
        store,
        // D235: read at each start; the API opens below, before the loop starts anything.
        apiPort: () => api?.port,
        ...(runNotes === undefined ? {} : { runNotes }),
        ...(projectBox === undefined ? {} : { projectBox }),
        authProvider,
        // lq8 (D60): Loomwright's kernel-launched runs (`authUse: "run"`) run on the owner's run provider.
        ...runAuthOf,
        baseEnv: env,
        // Before the caller's session options, so a `sessionTokenMint` passed through `options.sessions` overrides the deps' one.
        ...mintOf,
        ...options.sessions,
        onMessage: (sessionId, message) => {
          countLooking(store, sessionId, message);
          countLive(store, limitClock, sessionId, message);
          budget.observe(sessionId, message);
        },
        // D327: a stop at five times a token limit holds the session's next tool call until the owner answers.
        beforeTool: (sessionId, tool, gone) => holdAtStop({ store, clock: limitClock, browserUse: (id) => browserUse(store, id), browserHeld: (id, held) => holdLooking(store, id, held), browserEnded: (id) => endAtStop(store, id) }, sessionId, tool, gone),
        // D95: a run session's background command runs as a kernel step, detached from the session (`sessions/run-steps.ts`).
        runSteps: async (request) => {
          const marker = await startRunStep(store, request, now(), undefined, (command, at) => {
            if (projectBox === undefined) return runNotes?.wrap(command, at);
            // The folder is what the session's own process says, and something else in the box could speak for it.
            const of = store.prepare<[number], { cwd: string | null }>("SELECT cwd FROM sessions WHERE id = ?").get(at.sessionId)?.cwd;
            if (of == null) throw new Error("this session has no project");
            // `signsIn`: a step starts lanes, which sign in. It gets no more than the session that started it has in the same box.
            const boxed = projectBox.wrap(command, { cwd: at.cwd, project: of, env: at.env, signsIn: true, writes: [at.dir], always: true });
            return boxed === undefined ? undefined : { ...boxed, from: workHome() };
          });
          return { step: marker.step, denyText: runStepDenyText(marker) };
        },
        // D197: which effort levels a session's model takes, from the model list already read (none read: the CLI decides).
        effortLevelsOf: (provider, model) => detector.effortLevelsOf?.(provider, model),
        // The console's session output log (a no-op until phase 5 item 03 fills it in).
        onOutput: (sessionId, message) => recordSessionOutput(store, sessionId, message),
        // The owner's pause refuses every start and resume first (it never stops a running session).
        admission: admissionFor(budget, runAuthProvider === undefined ? authProvider.id : [authProvider.id, runAuthProvider.id], () => isPaused(store), () => restartingUntil ?? options.restingUntil?.(), (request) => startHold(store, request, now())),
        // The owner's connector grants, read afresh at each start and resume; the manager fills `ToolPolicy.connectors` from them.
        connectorsFor: connectorsFor(dataDir),
        // The proxy tools a session lists join its policy's allowedTools (in memory only), through the same chain the factory below lists them by.
        mcpProxyToolsFor: mcpProxyToolsFor(dataDir, store),
        // The owner's GitHub write grant, read the same way. The minter is `mintOf`'s (the daemon's deps wire item 03's); a composition without one refuses a live, write-granted session `no_minter`.
        githubWriteFor: githubWriteFor(dataDir),
        // Each session lists only the contributed tools its agent's grants allow (`requiresConnector`, and `requiresConnectorLevel` for the
        // write tools: the agent's `github: write` grant, read by the same reader as above; none for no agent or a throw): it only narrows.
        // An MCP connector's proxy tools are built per launch from the agent's per-tool grant and the connector's stored tool list;
        // the filter keeps only the granted ones, and the pre-hold check below still sees only the contributed tools.
        mcpServers: ({ sessionId, agent, connectors, only }) => {
          // Asked once for each process started, so this is where a session's count begins anew (D327).
          liveStarts(store, sessionId);
          const grants = mcpGrantsOf(agent);
          return {
            [KERNEL_MCP_SERVER_NAME]: createKernelMcpServer(
              { store, sessions: manager, sessionId, now, ...githubOf },
              // D199: a card's check records through two tools no contribution holds, so no other session is ever offered them. D230: a browsing session's tools likewise, and the one that starts it only to a turn the message handler allows it. D273: so with the tools that write in other agents' chats.
              toolsForConnectors([...contributions.tools, ...proxyToolsOf(store, grants), ...(only === undefined ? [] : [...CARD_CHECK_TOOLS, ...FRAME_SESSION_TOOLS, ...LOOKING_TOOLS, browseTool, ...CHAT_TOOLS])], connectors, writeGrantOf(dataDir, agent), grants),
              toolCatalogue,
              only,
            ),
          };
        },
        // The gate's pre-hold check, from the same contributed tools the server registers (it can only narrow).
        heldToolCheck: heldToolCheckOf(contributions.tools, (sessionId) => ({ store, sessions: manager, sessionId, now, ...githubOf }), toolCatalogue),
        // S1: an approved card that mirrors a lane's question is delivered to that lane by the kernel (the Lanes tab's
        // own path, with the coordinator's lane command env), and the waiting session is told so.
        questionAnswered: async (_sessionId, approvalId) =>
          cardDeliveryNote(await deliverCardAnswer(store, approvalId, { installOf: (id) => installOfSession(store, id), envOf: (id) => manager.laneCommandEnv(id), now })),
        // D140: the held lanes' questions a coordinator's question may relay, read from the lane inbox when it is held.
        heldScopesOf: (sessionId) =>
          coordinatesOpenLaneRun(store, sessionId) ? heldScopesOf(store, sessionId, { installOf: (id) => installOfSession(store, id) }) : undefined,
        // D140: a session's `lane-answer` relay of a decided card's answer is sent by the kernel, as the card's decider.
        relayCardAnswer: async (sessionId, relay) =>
          relaySentNote(relay, await sendRelayedCardAnswer(store, sessionId, relay, { installOf: (id) => installOfSession(store, id), envOf: (id) => manager.laneCommandEnv(id), now })),
      },
      { now, ...deps.sessionDeps },
    );
    sessions = manager;
    await manager.reapOrphans();
    // D313: a playbook run whose session ended with the last kernel is ended too, before the loop runs its queued events.
    closeDeadRuns(store, now());
    // D70: the machine watch reads the System health page's own sampler, not the os-only stub.
    setMachineHealthSource(healthWatchSource(HEALTH_SAMPLER, store, () => manager.loomwrightStatus()));
    // 28o: no session is live yet, so a question card still pending from before this start can never be answered.
    withdrawOwnerQuestions(store, null, "kernel_start", now().toISOString());
    // D199: a check of a question card that a stopped kernel left running is closed, and its session never resumed.
    recoverCardChecks(store, now());
    // D341: the same for an idea that was being made in Frame. What may have been sent is never sent again.
    recoverFrameMakes(store, now());
    // D287: the same for a model's view of how Loomwright is doing.
    recoverAsks(store, now());
    // D230: the same for a task in Studio's browser.
    recoverLooking(store, now());
    // D319: a question about the model of one starts nothing after a restart.
    closeModelQuestions(store, now());
    // D268: an agent that asked another one gets its answer, or that it was cut off, also when the kernel stopped meanwhile.
    // D322: so does the owner, for their own message.
    settleStranded(store, now());
    // S1, invariant 2: a card delivery a stopped kernel claimed and never finished is finished now (in the background:
    // it runs Loomwright's lane commands, and never throws).
    void recoverCardDeliveries(store, { installOf: (id) => installOfSession(store, id), envOf: (id) => manager.laneCommandEnv(id), now });

    // The session manager's own Loomwright install settings: the due work, the cockpit and `/status` resolve one install.
    const loomwrightSettings = { configured: options.sessions?.loomwrightPath, installedPluginsPath: options.sessions?.installedPluginsPath };
    // lc-2 (Design decision 2): the Loomwright cockpit's engine, built once from this one session manager and these
    // install settings, registered per store for the CLI-safe console part's routes and due work. After the reap, so a
    // cockpit run whose session the reap closed is closed too (`reconcileCockpitRuns`).
    unregisterCockpit = registerLoomwrightCockpit(store, {
      now,
      loomwright: loomwrightSettings,
      sessions: manager,
      ...(workStarter() === undefined ? {} : { runWaits: (checkout: string) => manager.runWaits(checkout, true) }),
      baseEnv: env,
      // lq8 (D60): a page start's `--parallel` needs the api-key provider; the lane watch and the owner's lane answer
      // use the manager's lane command env and stop.
      runAuthProviderId: () => manager.runAuthProviderId,
      lanes: { laneCommandEnv: (id) => manager.laneCommandEnv(id), stopSession: (id, options) => manager.stopSession(id, options ?? {}) },
      // Wright's own model, effort and permission mode (the owner's settings), read at each cockpit command start.
      wrightSettings: () => {
        try {
          const r = readAgentSettings(dataDir, WRIGHT_ID);
          return r.ok ? { model: r.settings.model, effort: r.settings.effort, permissionMode: r.settings.permissionMode } : undefined;
        } catch {
          return undefined;
        }
      },
    });

    // The daemon passes no handler of its own (invariant 1): a queued event is
    // `event_unhandled` unless a contribution handles its kind (the brain
    // contribution handles `message`). Handlers get the manager as `ctx.sessions`.
    // The due work's Loomwright settings are the session manager's own, so the
    // version watcher, sessions and `/status` resolve the same install.
    const eventLoop = new EventLoop(
      {
        store,
        handlers: { ...options.handlers, ...contributions.handlers },
        dueWork: contributions.dueWork,
        sessions: manager,
        loomwright: loomwrightSettings,
        ...githubOf,
        // The one catalogue, for the brain's Studio guide; null (it could not be built) passes none, and the guide says so.
        ...(toolCatalogue === null ? {} : { catalogue: toolCatalogue }),
      },
      { now, ...deps.loopDeps },
    );
    loop = eventLoop;
    // D142: the API and every periodic job share this one event loop, so a stall is logged with the loop step that held it.
    stopLoopLagWatch = startLoopLagWatch(
      {
        timings: () => {
          const hold = takeWorstHold();
          return { ...eventLoop.takeTimings(), ...(hold === undefined ? {} : { hold }) };
        },
      },
      { asleepMs: () => computer.power.asleepSinceBoot(), ...deps.loopLagDeps },
    );
    stopLaneStopTimer = startLaneStopTimer(store, manager, now, undefined, () => setupOrphansDue(store));
    if (!isKillSwitchEngaged(store)) eventLoop.start();

    const keychainWriter = deps.keychainWriter ?? computer.secrets;
    const token = ensureApiToken(keychain, keychainWriter, deps.randomBytes);
    const authControl: AuthControl = {
      inUse: authProvider.id,
      runsInUse: runAuthProvider?.id ?? null,
      source: providerSource,
      available: [...available].sort(),
      dataDir,
      keychainReader: keychain,
      keychainWriter,
      keychainDeleter: deps.keychainDeleter ?? computer.secrets,
      ...(onRestartRequested === undefined
        ? {}
        : {
            // D42 (23u): admission closes first, then the running sessions are counted, so none can start in between.
            // With one running, admission opens again and the restart is deferred; otherwise the kernel stops (and
            // admission stays closed until it does).
            restart: (): RestartOutcome => {
              restartingUntil = new Date(Date.now() + RESTART_RETRY_MS);
              let running: number;
              try {
                running = runningSessions(store);
              } catch {
                restartingUntil = undefined;
                return { restarting: false, running: null };
              }
              if (running > 0) {
                restartingUntil = undefined;
                return { restarting: false, running };
              }
              onRestartRequested();
              return { restarting: true };
            },
          }),
    };
    const server = await (deps.startApiServer ?? startApiServer)(
      {
        store,
        sessions: manager,
        // The whole manager, for contributed routes (`ContributedRouteRequest.sessions`).
        sessionManager: manager,
        // lq8 (D60): Stop all also stops every kernel-started parallel run's lanes, through Loomwright's own commands.
        stopLanes: () => stopAllLanes(store, manager),
        loop: eventLoop,
        // `/status` reports the in-use provider only; Settings also lists the others (D42), each health a Keychain read.
        authProviders: [authProvider],
        otherAuthProviders: otherProviders,
        authControl,
        token,
        routes: contributions.routes,
        approvalApplier,
        // Null when building it failed: no catalogue is passed, so a member's tools are not grouped by job (never guessed).
        ...(toolCatalogue === null ? {} : { toolCatalogue }),
        detector,
        ...(options.port === undefined ? {} : { port: options.port }),
        ...(options.openPort === undefined ? {} : { openPort: options.openPort }),
      },
      { now, startedAt, pid },
    );
    api = server;

    const info: Omit<ApiInfo, "also"> = { port: server.port, host: API_HOST, pid, started_at: startedAt.toISOString() };
    const writeInfo = (): void => writeFileAtomic(apiInfoPath, `${JSON.stringify({ ...info, also: ownPorts() } satisfies ApiInfo, null, 2)}\n`);
    writeInfo();
    forgetPorts = onOwnPorts(writeInfo);

    let stopping: Promise<void> | undefined;
    return {
      dataDir,
      store,
      authProvider,
      sessions: manager,
      loop: eventLoop,
      api: { port: server.port, host: API_HOST },
      apiInfoPath,
      contributions,
      stop: () => (stopping ??= teardown()),
    };
  } catch (err) {
    try {
      await teardown();
    } catch {
      // The start failure is the one to report; teardown ran every step it could.
    }
    throw err;
  }
}
