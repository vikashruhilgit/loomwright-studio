// The console's Loomwright cockpit part (lc-1 seams, lc-2 engine): the cockpit's owner routes and one due work,
// over the engine modules `../loomwright/reports.ts`, `../loomwright/actions.ts` and `../loomwright/readiness.ts`.
//
//   GET  /loomwright/overview                             every saved workspace: reports (status, age, scope), signal hits,
//                                                         schedule, readiness, what is running (lc-3)
//   GET  /loomwright/doing[?workspace=<id>]               D286, read only: how Loomwright is doing, over every saved
//                                                         workspace's stored reports, or one's (`../loomwright/doing.ts`)
//   GET  /loomwright/doing/step?workspace=<id>&step=<id>  D292, read only: the runs behind one step of one workspace
//   GET  /loomwright/workspaces/:id                       the same row plus each report's cached body (untrusted data)
//                                                         and the action catalogue (lc-3, `../loomwright/catalogue.ts`)
//   POST /loomwright/workspaces/:id/refresh               run its reports now ({reports?}): started / joined / skipped;
//                                                         28r: first fetches its meta branch into the kernel's mirror
//   GET  /loomwright/workspaces/:id/modes                 each action's mode (absent: manual)
//   PUT  /loomwright/workspaces/:id/modes                 the owner sets one action's mode ({action, mode})
//   POST /loomwright/workspaces/:id/actions/:action/start start an action in its mode ({args?, input?}), as the owner
//     (D170: the page `/automate` start may join the checkout's live run; refused 403 to a kernel-started session)
//   GET  /loomwright/action-runs/:id                      one action run
//   POST /loomwright/action-runs/:id/stop                 the owner's Stop of one guarded run (SIGTERM, then SIGKILL)
//   POST /loomwright/action-runs/:id/kill                 the owner's Kill of one guarded run (SIGKILL now)
//   PUT  /loomwright/workspaces/:id/schedule              the owner sets or clears the refresh interval ({interval_minutes})
//   POST /loomwright/workspaces/:id/readiness             re-run the readiness check (served on the two reads above)
//   POST /loomwright/workspaces/:id/catch-up              adopt a newer Loomwright's unchanged pin scripts, then
//                                                         refresh and re-check readiness for every project on it
//   GET  /loomwright/workspaces/:id/automate-runs         lc-6, read only: one page of its `/automate` runs, newest
//                                                         first, with each run's items ({offset?, limit?} in the query);
//                                                         lc-7: its meta branch's runs too, and every backlog plan doc;
//                                                         lc-8: `?q=` searches every run before the page is cut
//   GET  /loomwright/plugin-update                        D62, read only: the installed and marketplace versions of
//                                                         loomwright@atelier, the two commands, what blocks an update now,
//                                                         and the current or last update
//   POST /loomwright/plugin-update                        D62: the owner's Update Loomwright (refused to a session)
//   PUT  /loomwright/plugin-update/unattended             D66: the owner's unattended-update switch ({enabled}),
//                                                         refused to a session
//   POST /loomwright/plugin-update/hold                   D93: the owner's Update when ready: hold new work, install at
//                                                         the first quiet point, lift and resume (refused to a session)
//   POST /loomwright/plugin-update/hold/cancel            D93: the owner's Cancel of the hold (refused to a session)
//   POST /loomwright/plugin-update/hold/stop              D93: the owner's stop of one session that only waits
//                                                         ({session}), resumed when the hold lifts (refused to a session)
//   GET  /loomwright/machine-watch                        D70: the one Studio-wide "Watch this machine" switch and where
//                                                         it stands
//   PUT  /loomwright/machine-watch                        D70: the owner's switch ({watcher}), refused to a session; naming
//                                                         a watcher asks Wright to draft its charter change, which the
//                                                         owner approves before any wake
//   GET  /loomwright/workspaces/:id/wave-mode             D99, read only: the project's wave PR switch, Loomwright's
//                                                         automation-profile key `wave` from the cockpit report
//                                                         `automation-profile.get` (a read starts when none is current)
//   PUT  /loomwright/workspaces/:id/wave-mode             D99: the owner's switch ({value: on|off}) through the cockpit
//                                                         action `automation-profile.set`, refused to a session
//   GET  /loomwright/workspaces/:id/merge-mode            D119, read only: the project's one merge setting, Loomwright's
//                                                         automation-profile key `merge`, read as D99 reads `wave`
//   PUT  /loomwright/workspaces/:id/merge-mode            D119: the owner's switch ({value: auto|ask|never}) through the
//                                                         same cockpit action, refused to a session
//   GET  /loomwright/workspaces/:id/cleanup-mode          D151, read only: the project's close-out cleanup setting,
//                                                         Loomwright's automation-profile key `cleanup`, read as D99 reads `wave`
//   PUT  /loomwright/workspaces/:id/cleanup-mode          D151: the owner's switch ({value: auto|ask}) through the same
//                                                         cockpit action, refused to a session
//   GET  /loomwright/workspaces/:id/risk-paths            D172, read only: the project's risk path list, Loomwright's
//                                                         owner-only key `risk_paths`, read as D99 reads `wave`
//                                                         (`undeclared` when the install has no such key)
//   PUT  /loomwright/workspaces/:id/risk-paths            D172: the owner's Save ({value: string[]}) through the same
//                                                         cockpit action, refused to a session
//   GET  /loomwright/workspaces/:id/append-files          D172, read only: the project's append-only file list,
//                                                         Loomwright's owner-only key `append_files`, as risk-paths
//   PUT  /loomwright/workspaces/:id/append-files          D172: the owner's Save ({value: string[]}), as risk-paths
//   GET  /loomwright/workspaces/:id/item-refresh          D193: whether the item list is read again by itself ({on})
//   PUT  /loomwright/workspaces/:id/item-refresh          D193: the owner turns that on or off ({on}); off by default,
//                                                         refused to a session
//   GET  /loomwright/workspaces/:id/lane-default          D175, read only: the project's lanes-at-once default,
//                                                         Loomwright's owner-only key `parallel`, read as risk-paths,
//                                                         with the wave switch it applies under (`wave: off` only)
//   PUT  /loomwright/workspaces/:id/lane-default          D175: the owner's Save ({value: 0 | 2..10}) through the same
//                                                         cockpit action, refused to a session
//   GET  /loomwright/workspaces/:id/parallel-resolve      D175, read only: Loomwright's `automate-lanes.sh
//                                                         parallel-resolve` in the checkout, the Start page's prefill
//   GET  /loomwright/workspaces/:id/ai-routing            D147, read only: which AI runs each pipeline seat, why, and the
//                                                         repo's provider grants, from the cockpit report
//                                                         `routing-status` (a read starts when none is current)
//   PUT  /loomwright/workspaces/:id/ai-routing            D147: the owner's Save ({seats?: {<seat>: <p>[:<m>] | null},
//                                                         on_unavailable?}) through Loomwright's guarded routing actions,
//                                                         confirmed by a fresh read; refused to a session
//   POST /loomwright/workspaces/:id/ai-routing/grants     D147: the owner's Allow (held on a card that says what is sent
//                                                         where) or Remove (runs now) of a provider grant ({op, provider,
//                                                         seat?}); refused to a session
//   GET  /loomwright/workspaces/:id/automate-runs/:run_id  lc-9, read only: one run's details (config, current block, its
//                                                         whole Progress timeline), checkout first, else the meta branch
//   GET  /loomwright/workspaces/:id/pr-reviewers?prs=1,2  D294, read only: what the two self-review reviewers did on each
//                                                         PR asked for, from one report run (`../loomwright/pr-reviewers.ts`)
//   GET  /loomwright/workspaces/:id/automate-runs/:run_id/metrics  D121, read only: the run's speed figures, each with
//                                                         its source and window, or "not enough data" and why
//
// The engine (Design decision 2). The routes and the due work need the kernel's one session manager and its
// Loomwright install settings, which a route request and the due-work context do not carry, and this part must stay
// CLI-safe. So `kernel.ts` builds the deps once and registers them per store (`registerLoomwrightCockpit`, a
// module-level `WeakMap<Store, …>`); the routes and the due work read them back. The same registration hands Wright's
// two cockpit tools (`../loomwright/cockpit-tools.ts`, lc-4) this engine through `registerCockpitToolEngine`: the
// overview row and workspace read below and `startCockpitAction` over the same deps, never a second engine. With
// nothing registered (the `studio` CLI) every route answers `503 cockpit_unavailable`, the due work does nothing and
// both tools answer `cockpit_unavailable`.
//
// The due work, each loop tick: continue every Ask run whose card the owner decided (`settleCockpitApprovals`: only
// `once` starts it); the owner's scheduled refreshes (`runDueReportRefreshes`: off by default, nothing while the kill
// switch is engaged); and, while the kill switch is not engaged, the continuation run of each approved card a command
// run's session raised (`continueRelayedCockpitRuns`, D150), and a `signal` start of each signal that holds on a
// workspace's latest good report bodies (`startCockpitAction`, deduped on signal id + report fingerprint within one
// hit episode, in the mode the owner set: `manual`, the default, runs nothing), and the end of the hit episode of each
// signal a fresh body reads clear (`endSignalEpisode`).
//
// Owner-only: console routes sit behind the API's bearer token, which no session holds, and this part contributes no
// tool and no `studio` subcommand (the two cockpit tools are the `loomwright` feature's; this part only registers the
// engine for them, and neither tool has a mode or schedule field), so no session, charter or Wright draft reaches a
// mode or a schedule.
//
// Mechanism only (invariant 1). Value imports are CLI-safe: `./types.js`, `./workspaces.js` and the Loomwright engine
// modules; the session manager is a type only (`EventSessions`), never the Agent SDK, the session manager or `kernel.ts`
// (`kernel/test/feature-seams.test.ts` pins the module graph).
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { held } from "../loop/holds.js";
import { setHelpHoldMinutes } from "../approvals/help-hold.js";
import type { BaseEnv } from "../auth/types.js";
import type { ContributedRoute, ContributedRouteRequest, ContributedRouteResponse, DueWorkFn } from "../features/contribution.js";
import { drainWaitingRelays, registerRequirementRelay } from "../loomwright/requirement-threads.js";
import { isKillSwitchEngaged } from "../api/kill-switch.js";
import type { DueWorkContext, EventSessions, LoomwrightInstallSettings } from "../loop/types.js";
import { resolveLoomwrightInstall } from "../loomwright/active-install.js";
import { PAGE_RUN_COMMAND, cockpitActionsOf, cockpitModesOf, continueRelayedCockpitRuns, endSignalEpisode, getCockpitRun, joinRetriesDue, reconcileCockpitRuns, setCockpitMode, settleCockpitApprovals, startCockpitAction, stopCockpitRun } from "../loomwright/actions.js";
import { managerStatus, offerManagerSetup, projectManager, setProjectManager } from "../loomwright/project-crew.js";
import { MANAGER_ANSWERS_MAX, managerAnswersPage, managerSuggestions, readGateCatalog, setQuestionSettings, settingsView } from "../automate/question-routing.js";
import { setHealthExecutors } from "../automate/health-propose.js";
import { holdReleaseWith, realProcessDeps } from "../loomwright/health-executors.js";
import { machineWatchView, setMachineWatch } from "../automate/machine-watch.js";
import type { CockpitActionDeps, CockpitTarget, GuardedRunner } from "../loomwright/actions.js";
import { cockpitCatalogueOf, workspaceRunningOf } from "../loomwright/catalogue.js";
import type { ResolvedCockpitContract } from "../loomwright/cockpit-contract.js";
import { PIN_CATCH_UP_FROM, adoptedSetupModuleNames, applyCatchUp, catchUpView, resolveInstallCockpit } from "../loomwright/pin-adoption.js";
import { PINNED_SETUP_STATUS, readinessFixActions, readinessOf, registerReadiness, startReadiness } from "../loomwright/readiness.js";
import type { GhRunner, ReadinessDeps } from "../loomwright/readiness.js";
import { listsTurnOff, registerSetupReviews } from "../loomwright/setup-review.js";
import { cockpitSignalValue, registerCockpitToolEngine } from "../loomwright/cockpit-tools.js";
import type { CockpitToolBody } from "../loomwright/cockpit-tools.js";
import { cachedReportBodies, isReportRunning, parseReportScheduleInput, readCachedReportBody, readJsonPointer, readReportResults, refreshReports, runInputReport, runDueReportRefreshes, runDueReportRetries, setReportSchedule, workspaceReportsView } from "../loomwright/reports.js";
import { WAVE_PROFILE_ACTION, WAVE_PROFILE_REPORT, WAVE_SPEC, profileKeyView, waveWriteOf } from "../loomwright/wave-mode.js";
import { ROUTING_REPORT, aiRoutingView } from "../loomwright/ai-routing.js";
import { grantConfirmed, grantWriteOf, providerWords, saveUnconfirmed, saveWriteOf } from "../loomwright/ai-routing-write.js";
import type { RoutingStart } from "../loomwright/ai-routing-write.js";
import type { LoomwrightActionRunRow } from "../loomwright/actions.js";
import type { AiRoutingView } from "../loomwright/ai-routing.js";
import type { ProfileKeySpec, ProfileKeyView, WaveReportRead } from "../loomwright/wave-mode.js";
import type { CockpitActionDef } from "../loomwright/actions.js";
import { MERGE_SPEC, mergeWriteOf } from "../loomwright/merge-mode.js";
import { CLEANUP_SPEC, cleanupWriteOf } from "../loomwright/cleanup-mode.js";
import { APPEND_FILES_KEY, RISK_PATHS_KEY, pathListSpecOf, pathListView, pathListWriteOf } from "../loomwright/path-lists.js";
import type { PathListKey, PathListView } from "../loomwright/path-lists.js";
import { laneSlotsDue } from "../automate/lane-slots.js";
import type { ReportInstall, ReportRunner, ReportsDeps, ServedReportBody } from "../loomwright/reports.js";
import { isRunId } from "../automate/run-state.js";
import type { RunStateRead } from "../automate/run-state.js";
import { registerLiveWorkReader } from "../loomwright/live-work.js";
import { answerLane, installOfSession, laneAnswerInputOf, laneQuestionsDue, laneReadInstallOf, workspaceLanes } from "../loomwright/lane-view.js";
import { runSlowed } from "../loomwright/slowed.js";
import { continueOneLane, lanePage, laneStopInputOf, stopOneLane } from "../loomwright/lane-page.js";
import { isClientNoteId, laneNoteInputOf, laneNoteStatus, tellLane } from "../loomwright/lane-note.js";
import { guardOffInputOf, relaunchLaneGuardOff } from "../loomwright/lane-guard-off.js";
import { networkRetryInputOf, retryLaneNetwork } from "../loomwright/lane-network-retry.js";
import { ghPrHead, recheckInputOf, recheckLane, redrainActionOf } from "../loomwright/lane-recheck.js";
import { changeLaneParallel, laneParallelActionOf, laneParallelInputOf, wakeAfterRaise } from "../loomwright/lane-parallel.js";
import { LANE_DEFAULT_SPEC, laneDefaultView, laneDefaultWriteOf, parallelPrefillOf } from "../loomwright/lane-default.js";
import type { LaneDefaultView } from "../loomwright/lane-default.js";
import type { PrHeadRead } from "../loomwright/lane-recheck.js";
import { isClaudeSessionId, laneSessionLog, laneSessionRows } from "../loomwright/lane-log.js";
import type { LaneSessionRow } from "../loomwright/lane-log.js";
import { resolvedPath } from "../protected-paths.js";
import { laneWatchDue } from "../loomwright/lane-watch.js";
import { autoResumeDue } from "../loomwright/auto-resume.js";
import { coordinatorWakeDue, forceCoordinatorWakePass, scopeHoldNotice, settleRunCards } from "../loomwright/coordinator-wake.js";
import { runStepsDue } from "../sessions/run-steps.js";
import { detectSystemWake, recentSystemWake, wakeUnread } from "../loop/system-wake.js";
import { laneCardsDue } from "../loomwright/lane-card.js";
import { MAX_RUN_QUERY, RUN_HISTORY_DEFAULT_LIMIT, RUN_HISTORY_MAX_LIMIT, readAutomateHistory, readRunDetail } from "../automate/run-history.js";
import { readRunMetrics } from "../automate/run-metrics.js";
import { attributeLines } from "../automate/run-rulings.js";
import { fetchMetaMirror, metaReadOf } from "../loomwright/meta-mirror.js";
import { readyCheck } from "../loomwright/ready-check.js";
import { guardedPull, withPullGuard } from "../loomwright/ready-pull.js";
import type { PullDeps } from "../loomwright/ready-pull.js";
import { defaultInstalledPluginsJsonPath, parseUnattendedBody, pluginUpdateView, setUnattendedUpdate, startPluginUpdate, unattendedUpdateDue } from "../loomwright/plugin-update.js";
import { isPaused } from "./pause.js";
import { approveUpdate, publishedInstall } from "../loomwright/update-approval.js";
import type { PublishedDeps } from "../loomwright/update-approval.js";
import type { PublishedHash } from "../loomwright/published-release.js";
import type { PluginUpdateDeps, UpdateRunner } from "../loomwright/plugin-update.js";
import { endSetupOrphans, setupCardsDue } from "../loomwright/setup-card.js";
import type { SetupCardDeps } from "../loomwright/setup-card.js";
import { cancelUpdateHold, holdView, isUpdateHeld, startUpdateHold, stopForHold, updateHoldDue } from "../loomwright/update-hold.js";
import { checkLoomwrightVersion } from "../loomwright/version-note.js";
import { setMergeOverlapReader } from "../automate/merge-check.js";
import { checkMergeOverlap, isRepoSlug, liveRunRoots, overlapPolicyWriteOf, readOverlapPolicy, saveOverlapPolicy } from "../loomwright/merge-overlap.js";
import type { MergeOverlapCheck, OverlapInstall } from "../loomwright/merge-overlap.js";
import { SlowReads, lanesOverlapView } from "../loomwright/overlap-view.js";
import type { GitHubFor, LanesOverlapView, PrOverlapView } from "../loomwright/overlap-view.js";
import { hasParallelResolve, isLaneName, laneScriptOf, parseParallelResolve, runScript } from "../loomwright/lanes.js";
import type { ParallelResolve, ScriptRun } from "../loomwright/lanes.js";
import { connectorView, createResolvingGitHubClient, githubConnectorRow, isCredentialInUse } from "../integrations/github/connector.js";
import type { GitHubClient, GitHubMergedPullReads } from "../integrations/types.js";
import { createRepoPolicyClient } from "../integrations/github/repo-policy.js";
import { readBuilt, readBuiltAfterBoard } from "../loomwright/built-evidence.js";
import { MAX_REVIEWER_PRS, PR_REVIEWERS_INPUT, PR_REVIEWERS_REPORT, parsePrList, readPrReviewers } from "../loomwright/pr-reviewers.js";
import { askState, startAsk, stopAsk } from "../loomwright/doing-ask.js";
import { STEPS_REPORT, readStepRuns } from "../loomwright/doing-parts.js";
import { DOING_REPORTS, doingView, isLoomwrightSource } from "../loomwright/doing.js";
import type { DoingProjectInput, DoingView } from "../loomwright/doing.js";
import { ITEM_REFRESH_FILE, itemRefreshOn, runDueItemRefreshes, setItemRefresh } from "../loomwright/item-refresh.js";
import { BOARD_REPORT } from "../loomwright/requirements.js";
import type { MetaFetchAnswer } from "../loomwright/meta-mirror.js";
import type { Store } from "../store/store.js";
import { emptyConsolePart } from "./types.js";
import type { ConsolePart } from "./types.js";
import { getSavedWorkspace, listSavedWorkspaces } from "./workspaces.js";
import type { SavedWorkspace } from "./workspaces.js";

/** Every cockpit route, in the contract's order: method and declared path. */
export const LOOMWRIGHT_COCKPIT_ROUTES: readonly { readonly method: ContributedRoute["method"]; readonly path: string }[] = Object.freeze([
  { method: "GET", path: "/loomwright/overview" },
  { method: "GET", path: "/loomwright/workspaces/:id" },
  { method: "POST", path: "/loomwright/workspaces/:id/refresh" },
  { method: "GET", path: "/loomwright/workspaces/:id/modes" },
  { method: "PUT", path: "/loomwright/workspaces/:id/modes" },
  { method: "POST", path: "/loomwright/workspaces/:id/actions/:action/start" },
  { method: "GET", path: "/loomwright/action-runs/:id" },
  { method: "PUT", path: "/loomwright/workspaces/:id/schedule" },
  { method: "POST", path: "/loomwright/workspaces/:id/readiness" },
  { method: "POST", path: "/loomwright/workspaces/:id/catch-up" },
  { method: "POST", path: "/loomwright/action-runs/:id/stop" },
  { method: "POST", path: "/loomwright/action-runs/:id/kill" },
  { method: "GET", path: "/loomwright/workspaces/:id/automate-runs" },
  { method: "GET", path: "/loomwright/workspaces/:id/automate-runs/:run_id" },
  { method: "GET", path: "/loomwright/workspaces/:id/automate-runs/:run_id/metrics" },
  { method: "GET", path: "/loomwright/workspaces/:id/manager" },
  { method: "PUT", path: "/loomwright/workspaces/:id/manager" },
  { method: "POST", path: "/loomwright/workspaces/:id/manager/offer" },
  { method: "GET", path: "/loomwright/workspaces/:id/manager/questions" },
  { method: "PUT", path: "/loomwright/workspaces/:id/manager/questions" },
  { method: "PUT", path: "/loomwright/workspaces/:id/manager/help-hold" },
  { method: "GET", path: "/loomwright/workspaces/:id/manager/answers" },
  { method: "GET", path: "/loomwright/machine-watch" },
  { method: "PUT", path: "/loomwright/machine-watch" },
  { method: "GET", path: "/loomwright/workspaces/:id/lanes" },
  { method: "POST", path: "/loomwright/workspaces/:id/lanes/answer" },
  { method: "GET", path: "/loomwright/workspaces/:id/lanes/:run_id" },
  { method: "POST", path: "/loomwright/workspaces/:id/lanes/stop" },
  { method: "POST", path: "/loomwright/workspaces/:id/lanes/continue" },
  { method: "POST", path: "/loomwright/workspaces/:id/lanes/tell" },
  { method: "GET", path: "/loomwright/workspaces/:id/lanes/tell/:note" },
  { method: "POST", path: "/loomwright/workspaces/:id/lanes/guard-off-relaunch" },
  { method: "POST", path: "/loomwright/workspaces/:id/lanes/network-retry" },
  { method: "POST", path: "/loomwright/workspaces/:id/lanes/recheck" },
  { method: "POST", path: "/loomwright/workspaces/:id/lanes/parallel" },
  { method: "GET", path: "/loomwright/lane-sessions" },
  { method: "GET", path: "/loomwright/lane-sessions/:session/log" },
  { method: "GET", path: "/loomwright/workspaces/:id/ready-check" },
  { method: "POST", path: "/loomwright/workspaces/:id/ready-check" },
  { method: "POST", path: "/loomwright/workspaces/:id/ready-check/pull" },
  { method: "GET", path: "/loomwright/plugin-update" },
  { method: "POST", path: "/loomwright/plugin-update" },
  { method: "PUT", path: "/loomwright/plugin-update/unattended" },
  { method: "POST", path: "/loomwright/plugin-update/hold" },
  { method: "POST", path: "/loomwright/plugin-update/hold/cancel" },
  { method: "POST", path: "/loomwright/plugin-update/hold/stop" },
  { method: "GET", path: "/loomwright/workspaces/:id/merge-overlap" },
  { method: "GET", path: "/loomwright/workspaces/:id/merge-overlap/policy" },
  { method: "PUT", path: "/loomwright/workspaces/:id/merge-overlap/policy" },
  { method: "GET", path: "/loomwright/merge-overlap/pr" },
  { method: "GET", path: "/loomwright/workspaces/:id/wave-mode" },
  { method: "PUT", path: "/loomwright/workspaces/:id/wave-mode" },
  { method: "GET", path: "/loomwright/workspaces/:id/merge-mode" },
  { method: "PUT", path: "/loomwright/workspaces/:id/merge-mode" },
  { method: "GET", path: "/loomwright/workspaces/:id/cleanup-mode" },
  { method: "PUT", path: "/loomwright/workspaces/:id/cleanup-mode" },
  { method: "GET", path: "/loomwright/workspaces/:id/risk-paths" },
  { method: "PUT", path: "/loomwright/workspaces/:id/risk-paths" },
  { method: "GET", path: "/loomwright/workspaces/:id/append-files" },
  { method: "PUT", path: "/loomwright/workspaces/:id/append-files" },
  { method: "GET", path: "/loomwright/workspaces/:id/lane-default" },
  { method: "PUT", path: "/loomwright/workspaces/:id/lane-default" },
  { method: "GET", path: "/loomwright/workspaces/:id/item-refresh" },
  { method: "PUT", path: "/loomwright/workspaces/:id/item-refresh" },
  { method: "GET", path: "/loomwright/workspaces/:id/parallel-resolve" },
  { method: "GET", path: "/loomwright/workspaces/:id/ai-routing" },
  { method: "PUT", path: "/loomwright/workspaces/:id/ai-routing" },
  { method: "POST", path: "/loomwright/workspaces/:id/ai-routing/grants" },
  { method: "GET", path: "/loomwright/workspaces/:id/pr-reviewers" },
  { method: "GET", path: "/loomwright/doing" },
  { method: "GET", path: "/loomwright/doing/step" },
  { method: "GET", path: "/loomwright/doing/ask" },
  { method: "POST", path: "/loomwright/doing/ask" },
  { method: "POST", path: "/loomwright/doing/ask/stop" },
]);

// ---- The engine registry (Design decision 2) --------------------------------------------------------------------

/** What `kernel.ts` builds once from its session manager and install settings. Every field after `wrightSettings` is a seam for tests. */
export interface LoomwrightCockpitDeps {
  /** The kernel clock. */
  readonly now: () => Date;
  /** The kernel's Loomwright install settings (the session manager's own). */
  readonly loomwright?: LoomwrightInstallSettings;
  /** The session manager's start and read (type only). */
  readonly sessions: Pick<EventSessions, "startSession" | "resumeSession" | "getSession">;
  readonly runWaits?: CockpitActionDeps["runWaits"];
  /** Wright's model and permission mode, read at each command start; `undefined` starts nothing. */
  readonly wrightSettings: CockpitActionDeps["wrightSettings"];
  /** The environment report, setup and `gh` subprocesses are built from (credentials stripped); default `process.env`. */
  readonly baseEnv?: BaseEnv;
  /** The home dir the D31 folders are under; default `os.homedir()`. */
  readonly homeDir?: () => string;
  readonly resolveInstall?: (workspacePath: string) => ReportInstall;
  readonly reportRunner?: ReportRunner;
  readonly setupRunner?: ReportRunner;
  readonly gh?: GhRunner;
  readonly readRepos?: ReadinessDeps["readRepos"];
  readonly janitorRunner?: GuardedRunner;
  readonly guardedRunner?: GuardedRunner;
  /** 28r: fetch a workspace's meta branch into the kernel's mirror (`../loomwright/meta-mirror.ts`); a seam for tests. */
  readonly metaFetch?: (workspace: SavedWorkspace) => Promise<MetaFetchAnswer> | null;
  readonly readRunState?: (checkout: string) => RunStateRead;
  /** D72: tests only, a `file://` URL the Ready check's Pull fetches from instead of GitHub. */
  readonly readyPullUrl?: string;
  readonly killSwitchEngaged?: () => boolean;
  /** lq8 (D60): the auth provider every session runs on (a page start's `--parallel` needs `api-key`). */
  readonly runAuthProviderId?: () => string | undefined;
  /** lq8 (D60): the session manager's lane command env and stop, for the lane watch and the owner's lane answer. Absent: no lane watch. */
  /** D62: the Update Loomwright commands' runner and binary check; seams for tests (never the real update in a test). */
  readonly updateRunner?: UpdateRunner;
  /** D317: tests only: the published version's hash. */
  readonly publishedLoomwright?: PublishedHash;
  readonly isExecutable?: (path: string) => boolean;
  /** D62: where Claude Code's marketplace catalogue for atelier is; a seam for tests. */
  readonly marketplacePath?: string;
  readonly lanes?: {
    readonly laneCommandEnv: (sessionId: number) => NodeJS.ProcessEnv;
    readonly stopSession: (id: number, options?: { readonly mode?: "stop" | "kill"; readonly reason?: "update_hold" }) => Promise<unknown>;
  };
  /** D80: runs Loomwright's merge-overlap commands; a seam for tests. Default `runScript`. */
  readonly overlapRunner?: ScriptRun;
  /** D170: runs Loomwright's `automate-queue.sh add` for a page start that joins a live run; a seam for tests. Default `runScript`. */
  readonly queueAddRunner?: ScriptRun;
  /** D174: runs the lane re-check's Loomwright scripts (`lane-status`, the declared re-drain); a seam for tests. Default `runScript`. */
  readonly recheckRunner?: ScriptRun;
  /** D174: GitHub's read of a lane PR's head; a seam for tests. Default `gh pr view`. */
  readonly prHead?: PrHeadRead;
  /** D175: runs Loomwright's `parallel-resolve` for the Start page's prefill; a seam for tests. Default `runScript`. */
  readonly parallelResolveRunner?: ScriptRun;
  /** D175: runs the declared `automate-lane-parallel` for the owner's Change; a seam for tests. Default `runScript`. */
  readonly laneParallelRunner?: ScriptRun;
  /** D80: the GitHub client the Lanes page lists open PRs through; a seam for tests. Default the stored connector's. */
  readonly githubClient?: () => GitHubClient;
  /** D193: what the merged pull requests are read through. Default: the stored GitHub credential. */
  readonly mergedPulls?: () => GitHubMergedPullReads;
}

/** The engine deps composed for one store. */
interface Engine {
  readonly store: Store;
  readonly deps: LoomwrightCockpitDeps;
  readonly reports: ReportsDeps;
  readonly actions: CockpitActionDeps;
  readonly resolveInstall: (workspacePath: string) => ReportInstall;
  /** Per workspace, the report rows' state the signals were last evaluated on (re-evaluated only when it changes). */
  readonly signalsSeen: Map<number, string>;
  /** D80: the Lanes page's and the merge card's slow overlap reads (`../loomwright/overlap-view.ts`). */
  readonly overlapReads?: { readonly lanes: SlowReads<LanesOverlapView>; readonly pr: SlowReads<PrOverlapView> };
}

const ENGINES = new WeakMap<Store, Engine>();

/**
 * How long an update that something running stands in the way of waits before it looks again. The look (`updateCheck`)
 * reads the run state of every saved project, so it isn't made on every tick; a safe point is still taken within seconds.
 */
export const UPDATE_BLOCKED_RECHECK_MS = 10_000;

/** When each store's update was last found blocked. */
const updateBlockedAt = new WeakMap<Store, number>();

/** Run `look` unless the update was found blocked less than `UPDATE_BLOCKED_RECHECK_MS` ago (a clock that went back looks again). */
export function updateLookDue<T extends { readonly blocked?: true } | object>(store: Store, now: Date, look: () => T): T | undefined {
  const at = now.getTime();
  const since = updateBlockedAt.get(store);
  if (since !== undefined && at >= since && at - since < UPDATE_BLOCKED_RECHECK_MS) return undefined;
  const found = held("update check", look);
  if ("blocked" in found && found.blocked === true) updateBlockedAt.set(store, at);
  else updateBlockedAt.delete(store);
  return found;
}

/**
 * Register the cockpit engine for `store` (the kernel does, once, after its session manager reaped orphans), hand it
 * to Wright's two cockpit tools (`registerCockpitToolEngine`), close any `running` cockpit run a stopped kernel left
 * behind (`reconcileCockpitRuns`), and answer the unregister (the kernel calls it before the store closes; it removes
 * the tools' engine too). A second registration replaces the first.
 */
export function registerLoomwrightCockpit(store: Store, deps: LoomwrightCockpitDeps): () => void {
  const resolveInstall =
    deps.resolveInstall ??
    ((workspacePath: string): ReportInstall => {
      const { installPath, contract } = resolveLoomwrightInstall({ ...deps.loomwright, projectPath: workspacePath });
      return { installPath, contract };
    });
  const killSwitchEngaged = deps.killSwitchEngaged ?? (() => isKillSwitchEngaged(store));
  const reports: ReportsDeps = {
    store,
    now: deps.now,
    resolveInstall,
    ...(deps.loomwright === undefined ? {} : { loomwright: deps.loomwright }),
    ...(deps.reportRunner === undefined ? {} : { run: deps.reportRunner }),
    ...(deps.baseEnv === undefined ? {} : { baseEnv: deps.baseEnv }),
  };
  const targetOf = (workspaceId: number): CockpitTarget | { readonly error: string; readonly message: string } => {
    const ws = getSavedWorkspace(store, workspaceId);
    if (ws === undefined) return { error: "workspace_unknown", message: `no saved workspace ${workspaceId}` };
    if (ws.state !== "ready") return { error: "workspace_unavailable", message: `${ws.path} reads ${ws.state}` };
    try {
      const install = resolveInstall(ws.path);
      return { workspace: { id: ws.id, path: ws.path, repo: ws.repo }, installPath: install.installPath, contract: resolveInstallCockpit(install.contract, install.installPath, store.dataDir) };
    } catch (err) {
      return { error: "loomwright_unavailable", message: `no Loomwright install resolves for ${ws.path}: ${err instanceof Error ? err.message : String(err)}` };
    }
  };
  const actions: CockpitActionDeps = {
    store,
    now: deps.now,
    targetOf,
    sessions: deps.sessions,
    ...(deps.runWaits === undefined ? {} : { runWaits: deps.runWaits }),
    wrightSettings: deps.wrightSettings,
    killSwitchEngaged,
    ...(deps.runAuthProviderId === undefined ? {} : { runAuthProviderId: deps.runAuthProviderId }),
    ...(deps.readRunState === undefined ? {} : { readRunState: deps.readRunState }),
    ...(deps.janitorRunner === undefined ? {} : { janitorRunner: deps.janitorRunner }),
    ...(deps.guardedRunner === undefined ? {} : { guardedRunner: deps.guardedRunner }),
    // D170: a page start that joins a live run runs Loomwright's add with the run's coordinator's lane command env.
    ...(deps.lanes === undefined ? {} : { laneCommandEnv: deps.lanes.laneCommandEnv }),
    ...(deps.queueAddRunner === undefined ? {} : { queueAddRunner: deps.queueAddRunner }),
    // AC12: a run of an action the workspace's last readiness offered as a fix ends → readiness runs again.
    onRunEnd: (run) => {
      const ws = getSavedWorkspace(store, run.workspace_id);
      if (ws === undefined) return;
      if (readinessFixActions(readinessOf(store, ws).result).has(run.action)) startReadiness(store, ws)?.done.catch(() => undefined);
      // A guarded action that ran (`done` or `failed`) changed the rows its report lists: re-read that report now, so
      // the page shows what is left instead of the rows it just cleared until the next refresh. A `denied` or `inert`
      // run changed nothing, and with the kill switch engaged no report starts.
      if ((run.status !== "done" && run.status !== "failed") || killSwitchEngaged()) return;
      const target = targetOf(ws.id);
      if ("error" in target) return;
      const report = target.contract.actions.find((a) => a.name === run.action)?.report;
      if (typeof report === "string") refreshReports(reports, { id: ws.id, path: ws.path }, [report]);
    },
  };
  // D225: the setup review's reads. Registered only: nothing is read until the owner's app asks (`./setup-review.ts`).
  const unregisterSetupReviews = registerSetupReviews({
    store,
    now: deps.now,
    installOf: (path) => resolveInstall(path).installPath,
    projects: () => listSavedWorkspaces(store).map((ws) => ({ workspace_id: ws.id, path: ws.path })),
    publishedOf: (version) => publishedInstall(publishedDeps(store, deps), version),
    turnsOff: (path) => {
      const { installPath, contract } = resolveInstall(path);
      return listsTurnOff(resolveInstallCockpit(contract, installPath, store.dataDir).actions);
    },
    ...(deps.baseEnv === undefined ? {} : { baseEnv: deps.baseEnv }),
  });
  const unregisterReadiness = registerReadiness({
    store,
    now: deps.now,
    resolveInstall,
    killSwitchEngaged,
    refresh: (ws, names) => refreshReports(reports, ws, names),
    adoptedSetup: (version, installPath) => adoptedSetupOf(store.dataDir, version, installPath),
    ...(deps.loomwright === undefined ? {} : { loomwright: deps.loomwright }),
    ...(deps.homeDir === undefined ? {} : { homeDir: deps.homeDir }),
    ...(deps.readRepos === undefined ? {} : { readRepos: deps.readRepos }),
    ...(deps.gh === undefined ? {} : { gh: deps.gh }),
    ...(deps.setupRunner === undefined ? {} : { runScript: deps.setupRunner }),
    ...(deps.baseEnv === undefined ? {} : { baseEnv: deps.baseEnv }),
  });
  const engine: Engine = { store, deps, reports, actions, resolveInstall, signalsSeen: new Map(), overlapReads: { lanes: new SlowReads(), pr: new SlowReads() } };
  ENGINES.set(store, engine);
  // D135: an owner decision on a Requirements conversation's card continues that conversation on this engine.
  const unregisterRelay = registerRequirementRelay(store, () => cockpitEngineFor(store));
  const unregisterTools = registerCockpitToolEngine(store, {
    overview: () => listSavedWorkspaces(store).map((ws) => overviewRow(engine, ws, undefined, { bodies: cachedReportBodies(store, ws) })),
    workspace: (id) => {
      const ws = getSavedWorkspace(store, id);
      return ws === undefined ? undefined : wrightWorkspace(engine, ws);
    },
    start: (req) => startCockpitAction(actions, req),
  });
  // D217: Wright's live-work read, over the same functions as the Lanes and Automate runs routes below.
  const unregisterLiveWork = registerLiveWorkReader(store, {
    workspaces: () => listSavedWorkspaces(store),
    runs: (ws) => {
      const read = readAutomateHistory(ws.path, 0, RUN_HISTORY_DEFAULT_LIMIT, metaReadOf(store.dataDir, ws).read);
      return read.ok ? { ok: true, total: read.page.total, runs: read.page.runs } : { ok: false, reason: read.reason };
    },
    lanes: (ws) => lanesRead(engine, ws),
    lanePage: (ws, runId) => lanePage(store, ws.path, runId, laneReadDeps(engine, ws)),
  });
  // D70: what carries out the watcher's proposal once the owner approved its card: the owner's own lane Stop and the
  // cockpit's janitor-act, with the project's active Loomwright for the hold script. No kill here: System health's
  // guarded kill (`../health/kill.ts`) is registered as `kill` once it lands, so Studio keeps one kill path.
  setHealthExecutors(store, {
    installOf: (workspacePath) => activeInstallOf(engine, workspacePath),
    holdRelease: holdReleaseWith(realProcessDeps),
    stopLane: async (ws, runId, lane) => {
      const stopped = await stopOneLane(store, ws.path, { parent_run_id: runId, lane }, { installOf: (id) => installOfSession(store, id), now: deps.now });
      return stopped.ok ? `${stopped.outcome.outcome}: ${stopped.outcome.detail}` : `not done: ${stopped.error}: ${stopped.message}`;
    },
    cleanup: async (ws, rowId) => {
      const target = targetOf(ws.id);
      if ("error" in target) return `not done: ${target.error}: ${target.message}`;
      const act = target.contract.actions.find((a) => a.report === "janitor");
      if (act === undefined) return "not done: this Loomwright declares no action that acts on janitor rows";
      const started = await startCockpitAction(actions, { workspaceId: ws.id, action: act.name, startedBy: "owner", input: { ids: rowId } });
      if (!started.ok) return `not done: ${started.error}: ${started.message}`;
      if (started.mode === "manual") return `not done: ${act.name} is Manual for this project: ${started.step}`;
      if (started.mode === "ask") return `held: ${act.name} is on Ask for this project, so its own card waits for you in Approvals`;
      const run = await started.done;
      return `${run.status}: ${run.outcome ?? ""}`.trim();
    },
  });
  // D80: the merge check's read of Loomwright's merge-overlap check (the automate feature starts no process itself).
  setMergeOverlapReader(store, {
    check: async (repo, pr, checkout) => {
      const install = overlapInstallOf(engine, checkout);
      const run = deps.overlapRunner ?? runScript;
      if (install === undefined) return { check: { kind: "failed", why: "no active Loomwright install resolves for this checkout" }, mode: null };
      const check = await checkMergeOverlap(run, install, { repo, pr, cwd: checkout, roots: liveRunRoots(store) });
      if (check.kind !== "failed") return { check, mode: null };
      const policy = await readOverlapPolicy(run, install, repo, checkout);
      return { check, mode: policy.kind === "read" ? policy.policy.mode : null };
    },
  });
  try {
    reconcileCockpitRuns(actions);
  } catch {
    // A run left `running` is closed at the next registration; it never stops the kernel starting.
  }
  return () => {
    if (ENGINES.get(store) === engine) {
      ENGINES.delete(store);
      setHealthExecutors(store, undefined);
      setMergeOverlapReader(store, undefined);
    }
    unregisterTools();
    unregisterLiveWork();
    unregisterReadiness();
    unregisterSetupReviews();
    unregisterRelay();
  };
}

// ---- Answers ----------------------------------------------------------------------------------------------------

const UNAVAILABLE: ContributedRouteResponse = Object.freeze({
  status: 503,
  body: Object.freeze({ error: "cockpit_unavailable", message: "the Loomwright cockpit runs only inside the kernel daemon" }),
});

const BAD_REQUEST: ReadonlySet<string> = new Set(["invalid_input", "unknown_report", "note_blank", "note_too_long"]);
const NOT_FOUND: ReadonlySet<string> = new Set(["not_found", "workspace_unknown", "action_unknown", "agent_unknown"]);

/** A refusal's HTTP status: 400 for a bad request, 404 for an unknown thing, 409 for every state that refuses now. */
function refusal(error: string, message: string, extra: Record<string, unknown> = {}): ContributedRouteResponse {
  const status = BAD_REQUEST.has(error) ? 400 : NOT_FOUND.has(error) ? 404 : 409;
  return { status, body: { error, message, ...extra } };
}

const POSITIVE_INT = /^[1-9][0-9]{0,15}$/;

function idParam(raw: string | undefined): number | undefined {
  const text = raw ?? "";
  const id = Number(text);
  return POSITIVE_INT.test(text) && Number.isSafeInteger(id) ? id : undefined;
}

const notFound = (what: string, raw: string | undefined): ContributedRouteResponse =>
  refusal("not_found", `no ${what} ${JSON.stringify((raw ?? "").slice(0, 32))}`);

/** The saved workspace `:id` names, or the 404. */
function workspaceParam(req: ContributedRouteRequest): SavedWorkspace | ContributedRouteResponse {
  const id = idParam(req.params.id);
  const ws = id === undefined ? undefined : getSavedWorkspace(req.store, id);
  return ws ?? notFound("saved workspace", req.params.id);
}

const isResponse = (v: SavedWorkspace | ContributedRouteResponse): v is ContributedRouteResponse => "status" in v && "body" in v;

/** A route over the registered engine: `503 cockpit_unavailable` without one. */
function withEngine(handler: (engine: Engine, req: ContributedRouteRequest) => Promise<ContributedRouteResponse> | ContributedRouteResponse): ContributedRoute["handler"] {
  return async (req) => {
    const engine = ENGINES.get(req.store);
    return engine === undefined ? UNAVAILABLE : handler(engine, req);
  };
}

/**
 * D135: the cockpit's action deps for `store` and its meta-mirror fetch by workspace id, for the Requirements part
 * (`./requirements.ts`): the same engine, never a second one. `undefined` with no engine (the `studio` CLI).
 */
export function cockpitEngineFor(store: Store): { readonly actions: CockpitActionDeps; readonly metaFetch: (workspaceId: number) => void } | undefined {
  const engine = ENGINES.get(store);
  if (engine === undefined) return undefined;
  return {
    actions: engine.actions,
    metaFetch: (workspaceId) => {
      const ws = getSavedWorkspace(store, workspaceId);
      if (ws !== undefined) metaFetchOf(engine, ws)?.catch(() => undefined);
    },
  };
}

/** `workspace`'s resolved cockpit and the install it came from, or why none (`null` contract and install). */
interface ResolvedWorkspaceCockpit {
  readonly cockpit: ResolvedCockpitContract | null;
  readonly install: ReportInstall | null;
  readonly loomwright: Record<string, unknown>;
}

/** `workspace`'s resolved cockpit, or why none (`null` contract). */
function cockpitOf(engine: Engine, ws: SavedWorkspace): ResolvedWorkspaceCockpit {
  if (ws.state !== "ready") return { cockpit: null, install: null, loomwright: { error: "workspace_unavailable", message: `${ws.path} reads ${ws.state}` } };
  try {
    const install = engine.resolveInstall(ws.path);
    const cockpit = resolveInstallCockpit(install.contract, install.installPath, engine.store.dataDir);
    return { cockpit, install, loomwright: { plugin_version: cockpit.plugin_version, cockpit_status: cockpit.cockpit_status } };
  } catch (err) {
    return { cockpit: null, install: null, loomwright: { error: "loomwright_unavailable", message: `no Loomwright install resolves for ${ws.path}: ${err instanceof Error ? err.message : String(err)}` } };
  }
}

/** Setup modules the owner's catch-up adopted, as the catch-up source pin (`PIN_CATCH_UP_FROM`) defines them (judges included). */
function adoptedSetupOf(dataDir: string, version: string, installPath: string) {
  const names = new Set(adoptedSetupModuleNames(dataDir, version, installPath));
  if (names.size === 0) return undefined;
  const source = Object.hasOwn(PINNED_SETUP_STATUS, PIN_CATCH_UP_FROM) ? PINNED_SETUP_STATUS[PIN_CATCH_UP_FROM] : undefined;
  if (source === undefined) return undefined;
  const kept = source.filter((s) => names.has(s.module));
  return kept.length > 0 ? kept : undefined;
}

/**
 * One workspace as the overview shows it: its reports, the signals that hold, its schedule, readiness and what runs
 * now. With `forWright` (Wright's cockpit tools only, never a route), each hit signal also carries the `field` it read
 * and the `value` it compared there (`cockpitSignalValue`: read from the served, untrusted body, clipped), so a field
 * a report writes late in a long body still reaches Wright; the tool puts the whole row inside its untrusted-data
 * wrapper.
 */
function overviewRow(
  engine: Engine,
  ws: SavedWorkspace,
  resolved: ResolvedWorkspaceCockpit = cockpitOf(engine, ws),
  forWright?: { readonly bodies: readonly ServedReportBody[] },
): Record<string, unknown> {
  const { cockpit, loomwright } = resolved;
  const view = workspaceReportsView(engine.store, ws, cockpit, engine.deps.now());
  const declaredOf = (id: string) => cockpit?.signals.find((s) => s.id === id);
  // lc-3, read only: each report's declared `scope` (`CockpitReport.scope`), as the resolved contract holds it; null
  // when it does not say (every pinned 18.3.0 report) or when the install no longer declares the report.
  const scopeOf = (name: string): string | null => cockpit?.reports.find((r) => r.name === name)?.scope ?? null;
  const reading = (id: string, report: string): Record<string, unknown> => {
    if (forWright === undefined) return {};
    const field = declaredOf(id)?.field;
    if (field === undefined) return {};
    const body = forWright.bodies.find((b) => b.report === report);
    return { field, value: body === undefined ? null : cockpitSignalValue(readJsonPointer(body.body, field)) };
  };
  return {
    workspace_id: ws.id,
    path: ws.path,
    repo: ws.repo,
    state: ws.state,
    loomwright,
    reports: view.reports.map((r) => ({ ...r, scope: scopeOf(r.report) })),
    signals: view.signals.filter((s) => s.state === "hit").map((s) => ({ ...s, source: declaredOf(s.id)?.source ?? null, ...reading(s.id, s.report) })),
    schedule: view.schedule,
    readiness: readinessOf(engine.store, ws),
    catch_up: catchUpView(resolved.install?.contract ?? null, resolved.install?.installPath ?? null, engine.store.dataDir),
    // lc-3, read only: the workspace's live Loomwright runs and lanes, and the kernel sessions in it.
    running: workspaceRunningOf(engine.store, ws.path, engine.deps.readRunState),
  };
}

/** lc-3, read only: the workspace's action catalogue (`cockpitCatalogueOf`); empty when no contract resolves. */
function catalogueOf(engine: Engine, ws: SavedWorkspace, resolved: ResolvedWorkspaceCockpit): ReturnType<typeof cockpitCatalogueOf> {
  if (resolved.cockpit === null || resolved.install === null) return [];
  const target: CockpitTarget = { workspace: { id: ws.id, path: ws.path }, installPath: resolved.install.installPath, contract: resolved.cockpit };
  return cockpitCatalogueOf(engine.actions, target, resolved.install.contract.commands);
}

/**
 * Wright's view of one workspace: `overviewRow` with each hit signal's value, the served bodies, and per body the
 * value at each declared signal's field (every signal on that report, hit or not), read now through its pointer.
 */
function wrightWorkspace(engine: Engine, ws: SavedWorkspace): { readonly row: Record<string, unknown>; readonly bodies: readonly CockpitToolBody[] } {
  const served = cachedReportBodies(engine.store, ws);
  const resolved = cockpitOf(engine, ws);
  const signals = resolved.cockpit?.signals ?? [];
  return {
    row: overviewRow(engine, ws, resolved, { bodies: served }),
    bodies: served.map((b) => ({
      ...b,
      signal_values: signals.filter((s) => s.report === b.report).map((s) => ({ signal: s.id, field: s.field, value: cockpitSignalValue(readJsonPointer(b.body, s.field)) })),
    })),
  };
}

// ---- Routes -----------------------------------------------------------------------------------------------------

const overviewRoute = withEngine((engine, req) => ({ status: 200, body: { workspaces: listSavedWorkspaces(req.store).map((ws) => overviewRow(engine, ws)) } }));

/** D286: what "How Loomwright is doing" reads of `ws`: its stored reports with their raw bodies. Runs nothing. */
function doingInput(engine: Engine, ws: SavedWorkspace): DoingProjectInput {
  const { cockpit, loomwright } = cockpitOf(engine, ws);
  const rows = new Map(readReportResults(engine.store, ws.id).map((r) => [r.report, r]));
  return {
    workspace_id: ws.id,
    path: ws.path,
    repo: ws.repo,
    plugin_version: cockpit?.plugin_version ?? null,
    problem: cockpit !== null ? null : loomwright.error === "workspace_unavailable" ? "workspace_unavailable" : "loomwright_unavailable",
    is_loomwright: ws.state === "ready" && isLoomwrightSource(ws.path),
    reports: workspaceReportsView(engine.store, ws, cockpit, engine.deps.now()).reports.map((r) => {
      const row = rows.get(r.report);
      const read = row !== undefined && (DOING_REPORTS as readonly string[]).includes(r.report);
      return { report: r.report, declared: r.declared, running: r.running, status: r.status, reason: r.reason, finished_at: r.finished_at, plugin_version: r.plugin_version, stale: r.stale, body: read ? readCachedReportBody(engine.store.dataDir, row)?.body : undefined };
    }),
  };
}

/** The view for `asked` (absent: every project), or the refusal of a project that isn't saved. */
function doingOf(engine: Engine, asked: string | undefined): DoingView | ContributedRouteResponse {
  const only = asked === undefined ? null : idParam(asked);
  const saved = listSavedWorkspaces(engine.store);
  if (only === undefined || (only !== null && !saved.some((ws) => ws.id === only))) return notFound("saved workspace", asked);
  return doingView(saved.map((ws) => doingInput(engine, ws)), only);
}

const doingRoute = withEngine((engine, req) => {
  const view = doingOf(engine, req.query.workspace);
  return "status" in view ? view : { status: 200, body: view };
});

/** The runs behind one step of one project (`run-steps`), read from its stored body when the owner opens the step. */
const doingStepRoute = withEngine((engine, req) => {
  const id = idParam(req.query.workspace);
  const ws = id === undefined ? undefined : listSavedWorkspaces(engine.store).find((w) => w.id === id);
  if (ws === undefined) return notFound("saved workspace", req.query.workspace ?? "");
  const row = readReportResults(engine.store, ws.id).find((r) => r.report === STEPS_REPORT);
  const runs = row === undefined ? null : readStepRuns(readCachedReportBody(engine.store.dataDir, row)?.body, req.query.step ?? "");
  return runs === null ? notFound("recorded step", req.query.step ?? "") : { status: 200, body: { workspace_id: ws.id, step: req.query.step, runs } };
});

const doingAskRoute = withEngine((engine, req) => {
  const view = doingOf(engine, req.query.workspace);
  return "status" in view ? view : { status: 200, body: askState(req.store, view) };
});

function doingAskWrite(start: boolean): ContributedRoute["handler"] {
  return withEngine(async (engine, req) => {
    if (req.caller?.client === "session") return { status: 403, body: { error: "session_refused", message: "asking a model for its view is the owner's press: a session can't start or stop one" } };
    if (!start) {
      if (req.sessions === undefined) return refusal("not_running", "nothing is running");
      const stopped = await stopAsk({ store: req.store, sessions: req.sessions, now: req.now });
      return stopped.ok ? { status: 200, body: { id: stopped.id } } : refusal(stopped.error, stopped.message);
    }
    const body = req.body;
    if (typeof body !== "object" || body === null || Array.isArray(body)) return refusal("invalid_input", "the body must be a JSON object {workspace, model, digest}");
    const { workspace, model, digest } = body as Record<string, unknown>;
    if (workspace !== null && typeof workspace !== "number") return refusal("invalid_input", "workspace must be a project id, or null for all of them");
    const view = doingOf(engine, workspace === null ? undefined : String(workspace));
    if ("status" in view) return view;
    if (req.sessions === undefined) return { status: 503, body: { error: "sessions_unavailable", message: "this kernel runs no sessions" } };
    const started = await startAsk({ store: req.store, sessions: req.sessions, now: req.now }, view, model, digest);
    return started.ok ? { status: 200, body: { id: started.id } } : refusal(started.error, started.message);
  });
}

const workspaceRoute = withEngine((engine, req) => {
  const ws = workspaceParam(req);
  if (isResponse(ws)) return ws;
  const bodies: Record<string, unknown> = {};
  const stale: Record<string, boolean> = {};
  for (const b of cachedReportBodies(engine.store, ws)) {
    // Own data properties only: a report name is never a prototype key.
    Object.defineProperty(bodies, b.report, { value: b.body, enumerable: true, writable: true, configurable: true });
    Object.defineProperty(stale, b.report, { value: b.stale, enumerable: true, writable: true, configurable: true });
  }
  const resolved = cockpitOf(engine, ws);
  return { status: 200, body: { ...overviewRow(engine, ws, resolved), actions: catalogueOf(engine, ws, resolved), bodies, stale_bodies: stale } };
});

const refreshRoute = withEngine(async (engine, req) => {
  const ws = workspaceParam(req);
  if (isResponse(ws)) return ws;
  const body = req.body ?? {};
  if (typeof body !== "object" || body === null || Array.isArray(body)) return refusal("invalid_input", "the body must be a JSON object {reports?}");
  const names = (body as { reports?: unknown }).reports;
  if (names !== undefined && (!Array.isArray(names) || names.length > 64 || !names.every((n) => typeof n === "string"))) {
    return refusal("invalid_input", "reports must be an array of report names");
  }
  if (ws.state !== "ready") return refusal("workspace_unavailable", `${ws.path} reads ${ws.state}`);
  if ((engine.actions.killSwitchEngaged ?? (() => isKillSwitchEngaged(engine.store)))()) return refusal("kill_switch", "the kill switch is engaged; nothing starts until the owner releases it");
  // 28r: the meta branch first, awaited, so the page's next read lists what it brought. A failed fetch never fails
  // the refresh: it is answered, recorded, and the page says so.
  const fetched = await metaFetchOf(engine, ws);
  const meta_fetch = fetched === null ? null : fetched.ok ? { ok: true, commit: fetched.commit, fetched_at: fetched.fetched_at } : { ok: false, reason: fetched.reason };
  const answer = refreshReports(engine.reports, ws, names as readonly string[] | undefined);
  if (!answer.ok) return refusal(answer.error, answer.message, { meta_fetch });
  answer.done.catch(() => undefined);
  return { status: 200, body: { workspace_id: ws.id, started: answer.started, joined: answer.joined, skipped: answer.skipped, meta_fetch } };
});

/** 28r: the workspace's meta fetch (the deps' seam, else the kernel's mirror), or null when there is nothing to fetch. */
function metaFetchOf(engine: Engine, ws: SavedWorkspace): Promise<MetaFetchAnswer> | null {
  const started = engine.deps.metaFetch !== undefined ? engine.deps.metaFetch(ws) : fetchMetaMirror({ dataDir: engine.store.dataDir, workspace: ws, now: engine.deps.now });
  return started === null ? null : started.catch((err: unknown): MetaFetchAnswer => ({ ok: false, branch: null, reason: `fetch_failed: ${err instanceof Error ? err.message : String(err)}`.slice(0, 300) }));
}

/** The workspace's resolved cockpit for the modes routes, or the refusal. */
function modesTarget(engine: Engine, req: ContributedRouteRequest): CockpitTarget | ContributedRouteResponse {
  const id = idParam(req.params.id);
  if (id === undefined) return notFound("saved workspace", req.params.id);
  const target = engine.actions.targetOf(id);
  if ("error" in target) return target.error === "workspace_unknown" ? notFound("saved workspace", req.params.id) : refusal(target.error, target.message);
  return target;
}

const modesRoute = withEngine((engine, req) => {
  const target = modesTarget(engine, req);
  if ("status" in target) return target;
  return { status: 200, body: { workspace_id: target.workspace.id, modes: cockpitModesOf(engine.store, target.contract, target.workspace.id) } };
});

/**
 * The owner's only writer of a mode (AC7): `set_by = 'owner'`. The kernel's only other write is the version watcher's
 * narrowing `auto` → `ask` reset of a broadened or changed action (`resetBroadenedAutoModes`, `set_by = 'kernel'`, migration 028).
 */
const setModeRoute = withEngine((engine, req) => {
  const target = modesTarget(engine, req);
  if ("status" in target) return target;
  const set = setCockpitMode(engine.store, target.contract, target.workspace.id, req.body, engine.deps.now());
  if (!set.ok) return refusal(set.error, set.message);
  // lq2: turning on automation (the page `/automate` action set to Ask or Auto) for a project with no Manager sends
  // Wright one message, once per project, to draft one for the owner. Nothing is created or assigned by it.
  const { action, mode } = req.body as { action: string; mode: string };
  if (action === PAGE_RUN_COMMAND && mode !== "manual") offerManagerSetup(engine.store, target.workspace.id, engine.deps.now());
  return { status: 200, body: { workspace_id: target.workspace.id, modes: set.modes } };
});

const startRoute = withEngine(async (engine, req) => {
  const id = idParam(req.params.id);
  if (id === undefined) return notFound("saved workspace", req.params.id);
  const body = req.body ?? {};
  if (typeof body !== "object" || body === null || Array.isArray(body)) return refusal("invalid_input", "the body must be a JSON object {args?, input?, items?}");
  const { args, input, items } = body as { args?: unknown; input?: unknown; items?: unknown };
  const started = await startCockpitAction(engine.actions, {
    workspaceId: id,
    action: req.params.action ?? "",
    startedBy: "owner",
    // D170: only the owner's own request (the app, or the owner's `studio` CLI) may join a live run; the API server
    // refuses a kernel-started session's page start before it gets here (`isPageRunStart`), and this is the second lock.
    ownerJoin: req.caller !== undefined && req.caller.client !== "session",
    ...(args === undefined ? {} : { args: args as readonly string[] }),
    ...(input === undefined ? {} : { input: input as Readonly<Record<string, string>> }),
    ...(items === undefined ? {} : { items }),
  });
  if (!started.ok) {
    if (started.error === "workspace_unknown") return notFound("saved workspace", req.params.id);
    return refusal(started.error, started.message, started.run === undefined ? {} : { run: started.run });
  }
  if (started.mode === "manual") return { status: 200, body: { mode: "manual", run: null, step: started.step, inputs: started.inputs, forced_manual: started.forced_manual } };
  started.done.catch(() => undefined);
  return { status: 200, body: { mode: started.mode, run: started.run, step: null, deduped: started.deduped } };
});

const runRoute = withEngine((engine, req) => {
  const id = idParam(req.params.id);
  const run = id === undefined ? undefined : getCockpitRun(engine.store, id);
  return run === undefined ? notFound("action run", req.params.id) : { status: 200, body: { run } };
});

/**
 * The owner's per-run Stop (`stop`) or Kill (`kill`) of a guarded run (`stopCockpitRun`); answers `{run}` once it has
 * ended. A command run answers `409 session_run` with its `session_id` (its session has the session manager's own Stop
 * and Kill), an ended run `409 not_running`, a run this kernel does not run `409 not_live`, an unknown id `404`.
 */
function stopRunRoute(mode: "stop" | "kill"): ContributedRoute["handler"] {
  return withEngine(async (engine, req) => {
    const id = idParam(req.params.id);
    if (id === undefined) return notFound("action run", req.params.id);
    const stopped = await stopCockpitRun(engine.actions, id, mode);
    if (stopped.ok) return { status: 200, body: { run: stopped.run } };
    const { ok: _ok, error, message, ...extra } = stopped;
    return refusal(error, message, extra);
  });
}

/** The owner sets or clears the refresh interval (whole minutes, at least 5; null: off). */
const scheduleRoute = withEngine((engine, req) => {
  const ws = workspaceParam(req);
  if (isResponse(ws)) return ws;
  const input = parseReportScheduleInput(req.body);
  if (!input.ok) return refusal("invalid_input", input.message);
  const set = setReportSchedule(engine.store.dataDir, ws, input.interval_minutes, engine.deps.now());
  if (!set.ok) return refusal(set.error, set.message);
  return { status: 200, body: { workspace_id: ws.id, schedule: set.schedule } };
});

/** D193: whether this project's item list is read again by itself (`item-refresh.ts`). */
const itemRefreshRoute = withEngine((engine, req) => {
  const ws = workspaceParam(req);
  if (isResponse(ws)) return ws;
  return { status: 200, body: { workspace_id: ws.id, on: itemRefreshOn(engine.store.dataDir, ws) } };
});

/** D193: the owner's switch, refused to a kernel-started session here and at the API server (`isItemRefreshWrite`). */
const setItemRefreshRoute = withEngine((engine, req) => {
  if (req.caller?.client === "session") return { status: 403, body: { error: "session_refused", message: "Keeping the item list fresh is the owner's to turn on; a session can only propose it." } };
  const ws = workspaceParam(req);
  if (isResponse(ws)) return ws;
  const body = req.body as { readonly on?: unknown } | null | undefined;
  if (typeof body !== "object" || body === null || typeof body.on !== "boolean" || Object.keys(body).length !== 1) return refusal("invalid_input", "the body must be a JSON object {on}: true or false");
  if (!setItemRefresh(engine.store.dataDir, ws, body.on, engine.deps.now())) return refusal("schedules_unreadable", `${ITEM_REFRESH_FILE} is not a JSON object; fix or remove it first`);
  return { status: 200, body: { workspace_id: ws.id, on: body.on } };
});

/**
 * D193: after a project's board was read, its merged pull requests are read once for the requirements they name
 * (`built-evidence.ts`), when the owner's GitHub connection reaches the repo. Never awaited. Starts nothing while the
 * kill switch is engaged; the read is due again once the owner releases it.
 */
function builtEvidenceDue(engine: Engine, saved: readonly SavedWorkspace[]): void {
  if ((engine.actions.killSwitchEngaged ?? (() => isKillSwitchEngaged(engine.store)))()) return;
  for (const ws of saved) {
    if (ws.state !== "ready" || ws.repo === null || !isRepoSlug(ws.repo)) continue;
    const { repo } = ws;
    const row = readReportResults(engine.store, ws.id).find((r) => r.report === BOARD_REPORT);
    if (row === undefined || row.finished_at === null || readBuilt(engine.store.dataDir, ws.id, repo)?.board === row.started_at) continue;
    if ("why" in githubFor(engine, repo)) continue;
    void readBuiltAfterBoard(engine.store.dataDir, ws.id, repo, row.started_at, engine.deps.mergedPulls ?? createRepoPolicyClient, engine.deps.now);
  }
}

/**
 * The owner's catch-up for this workspace's Loomwright (the page's Catch up button). Adopts pin entries whose scripts
 * still match, then refreshes and re-checks readiness for every saved workspace on that same install. A script that
 * differs is named in `withheld` and left out. Command effects are never adopted.
 */
const catchUpRoute = withEngine((engine, req) => {
  const ws = workspaceParam(req);
  if (isResponse(ws)) return ws;
  if (ws.state !== "ready") return refusal("workspace_unavailable", `${ws.path} reads ${ws.state}`);
  let install: ReportInstall;
  try {
    install = engine.resolveInstall(ws.path);
  } catch (err) {
    return refusal("loomwright_unavailable", `no Loomwright install resolves for ${ws.path}: ${err instanceof Error ? err.message : String(err)}`);
  }
  const plan = applyCatchUp(engine.store.dataDir, install.contract, install.installPath, engine.deps.now());
  const kill = (engine.actions.killSwitchEngaged ?? (() => isKillSwitchEngaged(engine.store)))();
  const projects: { workspace_id: number; started: string[]; refresh_error: string | null; readiness_started: boolean }[] = [];
  if (plan.from_version === null) {
    return { status: 200, body: { workspace_id: ws.id, plugin_version: install.contract.plugin_version, from_version: null, adopted: [], withheld: [], effects: plan.effects, projects } };
  }
  for (const other of listSavedWorkspaces(engine.store)) {
    if (other.state !== "ready") continue;
    let otherInstall: ReportInstall;
    try {
      otherInstall = engine.resolveInstall(other.path);
    } catch {
      continue;
    }
    if (otherInstall.installPath !== install.installPath) continue;
    let started: string[] = [];
    let refresh_error: string | null = null;
    if (kill) refresh_error = "the kill switch is engaged; nothing starts until the owner releases it";
    else {
      const answer = refreshReports(engine.reports, other);
      if (!answer.ok) refresh_error = answer.message;
      else {
        started = [...answer.started];
        answer.done.catch(() => undefined);
      }
    }
    const readiness = startReadiness(engine.store, other);
    if (readiness !== undefined) readiness.done.catch(() => undefined);
    projects.push({ workspace_id: other.id, started, refresh_error, readiness_started: readiness !== undefined });
  }
  return {
    status: 200,
    body: {
      workspace_id: ws.id,
      plugin_version: install.contract.plugin_version,
      from_version: plan.from_version,
      adopted: plan.adoptable,
      withheld: plan.withheld,
      effects: plan.effects,
      projects,
    },
  };
});

/** Re-run readiness on demand; the result is served on the overview and the workspace read when it ends. */
const readinessRoute = withEngine((engine, req) => {
  const ws = workspaceParam(req);
  if (isResponse(ws)) return ws;
  const started = startReadiness(engine.store, ws);
  if (started === undefined) return UNAVAILABLE;
  started.done.catch(() => undefined);
  return { status: 200, body: { workspace_id: ws.id, joined: started.joined, readiness: readinessOf(engine.store, ws) } };
});

/** The most runs a page may skip: far past any checkout's run count, so a hand-made offset is still bounded. */
const MAX_RUN_OFFSET = 100_000;

/** A whole number from a query value in `[min, max]`; `fallback` when absent, `undefined` when not one. */
function queryInt(raw: string | undefined, fallback: number, min: number, max: number): number | undefined {
  if (raw === undefined || raw === "") return fallback;
  if (!/^[0-9]{1,6}$/.test(raw)) return undefined;
  const n = Number(raw);
  return n >= min && n <= max ? n : undefined;
}

/**
 * lc-6, read only: one page of the workspace's `/automate` runs (`../automate/run-history.ts`). Its own route, not a
 * field of the workspace read, so a checkout with hundreds of run files never slows that read. It reads the
 * workspace's files and nothing else; like every cockpit route it answers `503 cockpit_unavailable` with no engine.
 */
const automateRunsRoute = withEngine((engine, req) => {
  const ws = workspaceParam(req);
  if (isResponse(ws)) return ws;
  const offset = queryInt(req.query.offset, 0, 0, MAX_RUN_OFFSET);
  const limit = queryInt(req.query.limit, RUN_HISTORY_DEFAULT_LIMIT, 1, RUN_HISTORY_MAX_LIMIT);
  if (offset === undefined || limit === undefined) {
    return refusal("invalid_input", `offset must be a whole number up to ${MAX_RUN_OFFSET} and limit one from 1 to ${RUN_HISTORY_MAX_LIMIT}`);
  }
  // lc-8: a search over every run, matched as plain text (never run or interpolated).
  const query = req.query.q ?? "";
  if (query.length > MAX_RUN_QUERY) return refusal("invalid_input", `q must be at most ${MAX_RUN_QUERY} characters`);
  if (ws.state !== "ready") return refusal("workspace_unavailable", `${ws.path} reads ${ws.state}`);
  // lc-7: a checkout in Loomwright's branch mode keeps its run history on its meta branch, read through git (never
  // checked out); `run-state.ts`, which says whether a run is live, never reads it. 28r: from the kernel's mirror when
  // a Refresh has fetched it, else the checkout's refs; `meta_freshness` says which, and when.
  const meta = metaReadOf(req.store.dataDir, ws);
  const read = readAutomateHistory(ws.path, offset, limit, meta.read, query);
  if (!read.ok) return refusal("run_state_unreadable", `Loomwright's run files in ${ws.path} can't be read (${read.reason})`);
  // D222: this checkout's unfinished runs also say when the Mac's sleep slowed them.
  const now = engine.deps.now();
  const runs = read.page.runs.map((r) => (r.kind === "run" && r.origin === "checkout" && r.status !== "done" ? { ...r, slowed: runSlowed(req.store, ws.path, r, now) } : r));
  return { status: 200, body: { workspace_id: ws.id, ...read.page, runs, meta: read.meta, meta_freshness: meta.freshness, plans: read.plans } };
});

/** lc-9, read only: one run's details, read when the owner opens it in the Automate runs tab. */
const runDetailRoute = withEngine((_engine, req) => {
  const ws = workspaceParam(req);
  if (isResponse(ws)) return ws;
  if (ws.state !== "ready") return refusal("workspace_unavailable", `${ws.path} reads ${ws.state}`);
  const read = readRunDetail(ws.path, req.params.run_id ?? "", metaReadOf(req.store.dataDir, ws).read);
  if (!read.ok) return refusal(read.error === "not_found" ? "not_found" : read.error === "invalid_input" ? "invalid_input" : "run_state_unreadable", read.message);
  // D117: each scope answer line says who chose it (Studio's record first): its text says "owner answered" for every answer.
  const who = attributeLines(req.store, { workspaceId: ws.id, checkout: ws.path, runId: read.detail.run.run_id }, read.detail.progress.map((s) => `${s.at ?? ""} ${s.text}`.trim()));
  const progress = read.detail.progress.map((s, i) => {
    const a = who[i];
    return a === undefined ? s : { ...s, answered_by: a.by, answered_by_source: a.source };
  });
  return { status: 200, body: { workspace_id: ws.id, ...read.detail, progress } };
});

/** D121, read only: one run's speed figures (`../automate/run-metrics.ts`), from its files and what Studio recorded. */
const runMetricsRoute = withEngine((_engine, req) => {
  const ws = workspaceParam(req);
  if (isResponse(ws)) return ws;
  if (ws.state !== "ready") return refusal("workspace_unavailable", `${ws.path} reads ${ws.state}`);
  const read = readRunMetrics(req.store, ws.path, req.params.run_id ?? "", req.now(), metaReadOf(req.store.dataDir, ws).read);
  if (!read.ok) return refusal(read.error === "not_found" ? "not_found" : read.error === "invalid_input" ? "invalid_input" : "run_state_unreadable", read.message);
  return { status: 200, body: { workspace_id: ws.id, ...read.metrics } };
});

/**
 * D294: what the two self-review reviewers did on each PR in `?prs=`, from one run of Loomwright's report. `state` says
 * why there is nothing: this Loomwright has no such report, the kill switch is on, or the run failed.
 */
const prReviewersRoute = withEngine(async (engine, req) => {
  const ws = workspaceParam(req);
  if (isResponse(ws)) return ws;
  const prs = parsePrList(req.query.prs);
  if (prs === undefined) return refusal("invalid_input", `prs must be 1 to ${MAX_REVIEWER_PRS} PR numbers joined with commas`);
  if (ws.state !== "ready") return refusal("workspace_unavailable", `${ws.path} reads ${ws.state}`);
  const none = (state: "no_report" | "kill_switch" | "failed", reason: string, plugin_version: string | null): ContributedRouteResponse => ({ status: 200, body: { workspace_id: ws.id, state, reason, plugin_version, prs: [], notes: [] } });
  if ((engine.actions.killSwitchEngaged ?? (() => isKillSwitchEngaged(engine.store)))()) return none("kill_switch", "the kill switch is on", null);
  const answer = await runInputReport(engine.reports, ws, PR_REVIEWERS_REPORT, PR_REVIEWERS_INPUT, prs.join(","));
  if (!answer.ok) return none(answer.error === "report_failed" ? "failed" : "no_report", answer.message, answer.plugin_version);
  const read = readPrReviewers(answer.body);
  if ("reason" in read) return none("failed", read.reason, answer.plugin_version);
  return { status: 200, body: { workspace_id: ws.id, state: "ok", reason: null, plugin_version: answer.plugin_version, ...read } };
});

/** The slot route's answer: the slot and where the Manager stands (`managerStatus`), which the page shows. */
function managerBody(store: Store, workspaceId: number): Record<string, unknown> {
  const slot = projectManager(store, workspaceId);
  return { workspace_id: workspaceId, manager: slot === undefined ? null : slot.manager, set_at: slot?.set_at ?? null, status: managerStatus(store, workspaceId) };
}

/**
 * lq2 (D56): the project's Manager slot and where it stands (`{workspace_id, manager, set_at, status}`; `manager` is
 * `null` when empty). Like every cockpit route it answers 503 where no engine runs (the `studio` CLI).
 */
const managerRoute = withEngine((_engine, req) => {
  const ws = workspaceParam(req);
  if (isResponse(ws)) return ws;
  return { status: 200, body: managerBody(req.store, ws.id) };
});

/**
 * lq2: the owner's "Ask Wright again": one setup offer to Wright, only while the Manager status reads `none` (no
 * Manager, nothing with Wright or in Approvals), else `409 manager_offer_open` with the status. Refused to a
 * kernel-started session by the API server (`isManagerSlotWrite`).
 */
const offerManagerRoute = withEngine((engine, req) => {
  const ws = workspaceParam(req);
  if (isResponse(ws)) return ws;
  if (!offerManagerSetup(engine.store, ws.id, engine.deps.now())) {
    return refusal("manager_offer_open", "the project has a Manager, or Wright's offer or draft is still open", { status: managerStatus(engine.store, ws.id) });
  }
  return { status: 200, body: managerBody(engine.store, ws.id) };
});

/**
 * lq2 (D56): the owner's write of the project's Manager slot, `{agent}` (a crew member id) or `{agent: null}` to empty
 * it. The only writer; the API server refuses it to a kernel-started session (`isManagerSlotWrite`). Refused, writing
 * nothing: `invalid_input`, 404 for an unknown workspace or crew member, 409 `agent_not_active`, `manager_is_wright`,
 * `manager_scope_too_broad` (with `gaps`).
 */
const setManagerRoute = withEngine((_engine, req) => {
  const ws = workspaceParam(req);
  if (isResponse(ws)) return ws;
  const body = req.body;
  if (typeof body !== "object" || body === null || Array.isArray(body) || Object.keys(body).length !== 1 || !("agent" in body)) return refusal("invalid_input", "the body is {agent}: a crew member id, or null to empty the slot");
  const agent = (body as { agent: unknown }).agent;
  if (agent !== null && (typeof agent !== "string" || agent === "")) return refusal("invalid_input", "agent must be a crew member id or null");
  const set = setProjectManager(req.store, ws.id, agent, req.now());
  if (!set.ok) {
    if (set.error === "agent_unknown") return { status: 404, body: { error: "not_found", message: set.message } };
    return refusal(set.error, set.message, set.gaps === undefined ? {} : { gaps: set.gaps });
  }
  return { status: 200, body: managerBody(req.store, ws.id) };
});

/**
 * lq3 (D57): the project's question routing, `{workspace_id, allowed_kinds: [{kind, state}], set_at, auto_mode,
 * answers_nothing, manager_grant_missing, selectable, catalog}` (D100: no answer cap). Each saved kind reads its state against the active Loomwright catalog now
 * (a code removed or reclassified since is shown, and never answered).
 */
const questionSettingsRoute = withEngine((_engine, req) => {
  const ws = workspaceParam(req);
  if (isResponse(ws)) return ws;
  return { status: 200, body: settingsView(req.store, ws.id, readGateCatalog()) };
});

/**
 * lq3 (D57): the owner's write of the project's question routing, `{allowed_kinds, auto_mode?}` (D100: there is no
 * per-run answer cap; an older app's `answer_cap: null` is ignored and a number refused). The only writer; the API server refuses it to a kernel-started session (`isManagerSlotWrite`).
 * Refused, writing nothing: `invalid_input`, `human_only_code`, `policy_exempt_code`, `unknown_kind`, `catalog_unreadable`.
 */
const setQuestionSettingsRoute = withEngine((_engine, req) => {
  const ws = workspaceParam(req);
  if (isResponse(ws)) return ws;
  const catalog = readGateCatalog();
  const set = setQuestionSettings(req.store, ws.id, req.body, catalog, req.now());
  if (!set.ok) return refusal(set.error, set.message);
  return { status: 200, body: settingsView(req.store, ws.id, catalog) };
});

/** D206: the owner's minutes the Manager waits after "Help me decide" brings its help, `{minutes}`. Refused to a kernel-started session (`isManagerSlotWrite`). */
const setHelpHoldRoute = withEngine((_engine, req) => {
  const ws = workspaceParam(req);
  if (isResponse(ws)) return ws;
  const set = setHelpHoldMinutes(req.store, ws.id, req.body, req.now());
  if (!set.ok) return refusal("invalid_input", set.message);
  return { status: 200, body: settingsView(req.store, ws.id, readGateCatalog()) };
});

/**
 * lq3 (D57): the answers the project's Manager gave, newest first (question, answer, citations, run, time), a page of
 * them with the count of all (D203: `limit`, 1 to 100 and 100 when absent; `before`, an answer's id); lq5: and its "run
 * next" suggestions, newest per queued run.
 */
const managerAnswersRoute = withEngine((_engine, req) => {
  const ws = workspaceParam(req);
  if (isResponse(ws)) return ws;
  const limit = queryInt(req.query.limit, MANAGER_ANSWERS_MAX, 1, MANAGER_ANSWERS_MAX);
  const before = req.query.before ?? "";
  if (limit === undefined || (before !== "" && !POSITIVE_INT.test(before))) return refusal("invalid_input", `limit must be a whole number from 1 to ${MANAGER_ANSWERS_MAX}, and before an answer's id`);
  const page = managerAnswersPage(req.store, ws.id, { limit, ...(before === "" ? {} : { before: Number(before) }) });
  return { status: 200, body: { workspace_id: ws.id, ...page, suggestions: managerSuggestions(req.store, ws.id) } };
});

/** D70: the one Studio-wide "Watch this machine" switch, its watcher's grant, the owner's rule and the latest crossing. */
const machineWatchRoute = withEngine((_engine, req) => ({ status: 200, body: machineWatchView(req.store) }));

/**
 * D70: the owner's switch, exactly `{watcher}`: a crew member's id, or null for off. The only writer; the API server
 * refuses it to a kernel-started session (`isMachineWatchWrite`). Naming a watcher never grants the tool itself: it asks
 * Wright to draft the charter change, which the owner approves in Approvals. Refused: `invalid_input`, 404
 * `agent_unknown`, 409 `not_a_watcher` (Wright).
 */
const setMachineWatchRoute = withEngine((_engine, req) => {
  const body = req.body;
  const watcher = typeof body === "object" && body !== null && !Array.isArray(body) && Object.keys(body).length === 1 ? (body as { watcher?: unknown }).watcher : undefined;
  if (watcher !== null && (typeof watcher !== "string" || watcher === "" || watcher.length > 200)) {
    return refusal("invalid_input", "the body is exactly {watcher: \"<crew member id>\" | null}");
  }
  const set = setMachineWatch(req.store, watcher, req.now());
  if (!set.ok) return refusal(set.error, set.message);
  return { status: 200, body: set.view };
});

/** What a lane read of `ws` runs Loomwright from: the one place the Lanes tab, the Lanes page and Wright's live-work read (D217) take it. */
const laneReadDeps = (engine: Engine, ws: SavedWorkspace) => ({
  installOf: laneReadInstallOf(engine.store, () => engine.resolveInstall(ws.path).installPath),
  answerInstallOf: (id: number) => installOfSession(engine.store, id),
});
const lanesRead = (engine: Engine, ws: SavedWorkspace) => workspaceLanes(engine.store, ws.path, laneReadDeps(engine, ws));

/** lq8 (D60): every kernel-started parallel run in the workspace's checkout: its lanes, questions, usage and last stop. */
const lanesRoute = withEngine(async (engine, req) => {
  const ws = workspaceParam(req);
  if (isResponse(ws)) return ws;
  return { status: 200, body: { workspace_id: ws.id, runs: await lanesRead(engine, ws) } };
});

/** lq8 (D60): the owner's answer to one lane question (`lane-answer`, a lane held `scope_hold` included (D79: Loomwright runs the decision), with the lane command env). The API server refuses it to a session. */
const laneAnswerRoute = withEngine(async (engine, req) => {
  const ws = workspaceParam(req);
  if (isResponse(ws)) return ws;
  const lanes = engine.deps.lanes;
  if (lanes === undefined) return UNAVAILABLE;
  const input = laneAnswerInputOf(req.body);
  if ("error" in input) return refusal("invalid_input", `the body needs ${input.error}`);
  const answered = await answerLane(req.store, ws.path, input, { installOf: (id) => installOfSession(req.store, id), envOf: lanes.laneCommandEnv, now: engine.deps.now, ...(req.caller === undefined ? {} : { client: req.caller.client }) });
  if (!answered.ok) return refusal(answered.error, answered.message, answered.lines === undefined ? {} : { lines: answered.lines });
  return { status: 200, body: { ok: true, line: answered.line, ...(answered.status === undefined ? {} : { status: answered.status }), ...(answered.lines === undefined ? {} : { lines: answered.lines }) } };
});

/** The Lanes page: one kernel-started parallel run, one block per lane (`../loomwright/lane-page.ts`). */
const lanePageRoute = withEngine(async (engine, req) => {
  const ws = workspaceParam(req);
  if (isResponse(ws)) return ws;
  const runId = req.params.run_id ?? "";
  const view = await lanePage(req.store, ws.path, runId, {
    ...laneReadDeps(engine, ws),
    activeInstall: () => activeInstallOf(engine, ws.path),
    // D174: the Re-check shows only on an install that declares the re-drain as Studio can run it.
    redrainDeclared: () => {
      const target = engine.actions.targetOf(ws.id);
      return !("error" in target) && redrainActionOf(cockpitActionsOf(target.contract)) !== undefined;
    },
    prHead: engine.deps.prHead ?? ghPrHead(),
    // D175: the Change shows only on an install that declares automate-lane-parallel as Studio can run it.
    laneParallelDeclared: () => {
      const target = engine.actions.targetOf(ws.id);
      return !("error" in target) && laneParallelActionOf(cockpitActionsOf(target.contract)) !== undefined;
    },
  });
  return view === undefined ? refusal("not_found", `no kernel-started parallel run ${runId} in this workspace`) : { status: 200, body: { workspace_id: ws.id, run: view } };
});

/** The owner's Stop on one lane, through the existing `stopLane` (mode stop). The API server refuses it to a session. */
const laneStopRoute = withEngine(async (engine, req) => {
  const ws = workspaceParam(req);
  if (isResponse(ws)) return ws;
  const input = laneStopInputOf(req.body);
  if ("error" in input) return refusal("invalid_input", `the body needs ${input.error}`);
  const stopped = await stopOneLane(req.store, ws.path, input, { installOf: (id) => installOfSession(req.store, id), now: engine.deps.now });
  return stopped.ok ? { status: 200, body: { ok: true, outcome: stopped.outcome, hold: stopped.hold } } : refusal(stopped.error, stopped.message);
});

/**
 * D123: the owner's Continue on one stalled lane: one coordinator wake through `continueOneLane`, refused while anything
 * is live or coming, and idempotent. On a lane the owner stopped it also releases that stop, and the kernel starts the
 * lane itself while the coordinator is busy. The API server refuses it to a session (owner-only, as Stop).
 */
const laneContinueRoute = withEngine(async (engine, req) => {
  const ws = workspaceParam(req);
  if (isResponse(ws)) return ws;
  const input = laneStopInputOf(req.body);
  if ("error" in input) return refusal("invalid_input", `the body needs ${input.error}`);
  const lanes = engine.deps.lanes;
  const out = await continueOneLane(req.store, ws.path, input, { installOf: (id) => installOfSession(req.store, id), now: engine.deps.now, ...(lanes === undefined ? {} : { envOf: lanes.laneCommandEnv }) });
  return out.ok ? { status: 200, body: out } : refusal(out.error, out.message);
});

/** The active Loomwright install's path for `workspacePath`, `undefined` when it can't be resolved. */
function activeInstallOf(engine: Engine, workspacePath: string): string | undefined {
  try {
    return engine.resolveInstall(workspacePath).installPath;
  } catch {
    return undefined;
  }
}

/** D80: the install a merge-overlap call runs with: the active install's path and contract, or `undefined`. */
function overlapInstallOf(engine: Engine, workspacePath: string): OverlapInstall | undefined {
  try {
    const { installPath, contract } = engine.resolveInstall(workspacePath);
    return { installPath, contract };
  } catch {
    return undefined;
  }
}

/** D80: a GitHub client for `repo` when the stored connector is in use and reaches it (invariant 5: optional), else why not. */
function githubFor(engine: Engine, repo: string): GitHubFor {
  const row = githubConnectorRow(engine.store);
  if (row === undefined || !isCredentialInUse(row.status)) return { why: "GitHub isn't connected in Studio, so the open PRs into the base can't be read." };
  const reachable = (connectorView(row).reachable_repos ?? []).map((r) => r.toLowerCase());
  if (!reachable.includes(repo.toLowerCase())) return { why: `Studio's GitHub connection doesn't reach ${repo}, so its open PRs can't be read.` };
  return { client: engine.deps.githubClient?.() ?? createResolvingGitHubClient() };
}

/**
 * D80: the Lanes page's overlap block for `?run=`: each live lane's files and the open PRs that share them, as
 * Loomwright's check answers. Served from a slow cache (`SlowReads`): `{overlap, reading}`, `overlap` null until the
 * first read lands. `?fresh=1` is the owner's Refresh.
 */
const mergeOverlapRoute = withEngine((engine, req) => {
  const ws = workspaceParam(req);
  if (isResponse(ws)) return ws;
  const runId = req.query.run ?? "";
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,120}$/.test(runId)) return refusal("invalid_input", "run must be a parent run id");
  const reads = engine.overlapReads;
  if (reads === undefined) return UNAVAILABLE;
  const served = reads.lanes.serve(
    `${ws.id}:${runId}`,
    () =>
      lanesOverlapView({
        run: engine.deps.overlapRunner ?? runScript,
        install: overlapInstallOf(engine, ws.path),
        checkout: ws.path,
        parentRunId: runId,
        repo: ws.repo !== null && isRepoSlug(ws.repo) ? ws.repo : null,
        roots: [...new Set([ws.path, ...liveRunRoots(req.store)])],
        github: (repo) => githubFor(engine, repo),
        now: engine.deps.now,
      }),
    req.query.fresh === "1",
  );
  return { status: 200, body: { workspace_id: ws.id, run_id: runId, overlap: served.value ?? null, reading: served.reading } };
});

/** D80: the project's merge-overlap policy, as Loomwright's `merge-overlap-policy get` reads it for the project's repo. */
const mergeOverlapPolicyRoute = withEngine(async (engine, req) => {
  const ws = workspaceParam(req);
  if (isResponse(ws)) return ws;
  const install = overlapInstallOf(engine, ws.path);
  const repo = ws.repo !== null && isRepoSlug(ws.repo) ? ws.repo : null;
  if (install === undefined) return { status: 200, body: { workspace_id: ws.id, repo, supported: false, why: "No active Loomwright install resolves for this project.", policy: null } };
  if (repo === null) return { status: 200, body: { workspace_id: ws.id, repo, supported: true, why: "This project has no GitHub remote, so there is no repo to set a policy for.", policy: null } };
  const read = await readOverlapPolicy(engine.deps.overlapRunner ?? runScript, install, repo, ws.path);
  if (read.kind === "unsupported") return { status: 200, body: { workspace_id: ws.id, repo, supported: false, why: read.why, policy: null } };
  return { status: 200, body: { workspace_id: ws.id, repo, supported: true, why: read.kind === "failed" ? read.why : null, policy: read.kind === "read" ? read.policy : null } };
});

/**
 * D80: the owner's Save of the project's merge-overlap policy, through Loomwright's one writer with the owner's command.
 * The API server refuses it to a kernel-started session (`isMergeOverlapPolicyWrite`, `../loomwright/merge-overlap.ts`); this handler checks again.
 */
const setMergeOverlapPolicyRoute = withEngine(async (engine, req) => {
  if (req.caller?.client === "session") return { status: 403, body: { error: "session_refused", message: "The merge-overlap policy is the owner's to save; a session can only propose a value." } };
  const ws = workspaceParam(req);
  if (isResponse(ws)) return ws;
  const write = overlapPolicyWriteOf(req.body);
  if ("error" in write) return refusal("invalid_input", write.error);
  const install = overlapInstallOf(engine, ws.path);
  if (install === undefined) return refusal("no_install", "No active Loomwright install resolves for this project.");
  const repo = ws.repo !== null && isRepoSlug(ws.repo) ? ws.repo : null;
  if (repo === null) return refusal("no_repo", "This project has no GitHub remote, so there is no repo to set a policy for.");
  const saved = await saveOverlapPolicy(engine.deps.overlapRunner ?? runScript, install, repo, ws.path, write);
  if (!saved.ok) return refusal(saved.error === "unsupported" ? "unsupported" : saved.error === "invalid_repo" ? "no_repo" : "refused", saved.message);
  return { status: 200, body: { ok: true, line: saved.line } };
});

/**
 * D99: the wave PR switch as the active install answers it (`../loomwright/wave-mode.ts`). With no body read from the
 * active install's version, one read of `automation-profile.get` starts (read-only, Loomwright's own script), unless
 * the last read from this version failed: that failure is shown, and only the owner's `fresh` read retries it, so a
 * poll never re-runs a failing script.
 */
function profileReadOf<V>(spec: ProfileKeySpec<V>, engine: Engine, ws: SavedWorkspace, fresh: boolean): ProfileKeyView<V> {
  return profileReadVia((c, a, r) => profileKeyView(spec, c, a, r), engine, ws, fresh);
}

/** `profileReadOf` for any view of the profile body (D172's path lists add `undeclared`); the read rules are the same. */
function profileReadVia<T extends { readonly state: string }>(
  viewOf: (cockpit: ResolvedCockpitContract | null, actions: readonly CockpitActionDef[], read: WaveReportRead) => T,
  engine: Engine,
  ws: SavedWorkspace,
  fresh: boolean,
): T | { readonly state: "absent"; readonly why: string; readonly plugin_version: string | null } | { readonly state: "reading"; readonly plugin_version: string | null } {
  const { cockpit } = cockpitOf(engine, ws);
  const actions = cockpit === null ? [] : cockpitActionsOf(cockpit);
  const row = readReportResults(engine.store, ws.id).find((r) => r.report === WAVE_PROFILE_REPORT);
  const body = row === undefined ? undefined : readCachedReportBody(engine.store.dataDir, row)?.body;
  const read = { plugin_version: body === undefined ? null : (row?.plugin_version ?? null), body, running: isReportRunning(engine.store, ws.id, WAVE_PROFILE_REPORT) };
  const view = viewOf(cockpit, actions, read);
  if (cockpit === null || read.running || !cockpit.reports.some((r) => r.name === WAVE_PROFILE_REPORT)) return view;
  const current = body !== undefined && read.plugin_version === cockpit.plugin_version;
  if (current && !fresh) return view;
  const failedHere = row !== undefined && row.plugin_version === cockpit.plugin_version && row.finished_at !== null && row.status !== "ok";
  if (failedHere && !fresh && !current) return { state: "absent", why: `Loomwright couldn't read its automation profile: ${row.reason ?? row.status}. Refresh to try again.`, plugin_version: cockpit.plugin_version };
  const answer = refreshReports(engine.reports, { id: ws.id, path: ws.path }, [WAVE_PROFILE_REPORT]);
  if (!answer.ok) return current ? view : { state: "absent", why: answer.message, plugin_version: cockpit.plugin_version };
  answer.done.catch(() => undefined);
  const skipped = answer.skipped.find((s) => s.report === WAVE_PROFILE_REPORT);
  if (skipped !== undefined && !current) return { state: "absent", why: `Studio doesn't run this Loomwright's automation profile read (${skipped.reason}).`, plugin_version: cockpit.plugin_version };
  return current ? view : { state: "reading", plugin_version: cockpit.plugin_version };
}

/**
 * D147: the project's AI routing as the active install answers it (`../loomwright/ai-routing.ts`), read the way D99 reads
 * the wave switch: with no body from the active install's version, one read of `routing-status` starts (read-only,
 * Loomwright's own script); a failed read from this version is shown, and only the owner's `fresh` read retries it.
 */
function aiRoutingReadOf(engine: Engine, ws: SavedWorkspace, fresh: boolean): AiRoutingView {
  const { cockpit } = cockpitOf(engine, ws);
  const row = readReportResults(engine.store, ws.id).find((r) => r.report === ROUTING_REPORT);
  const body = row === undefined ? undefined : readCachedReportBody(engine.store.dataDir, row)?.body;
  const read = { plugin_version: body === undefined ? null : (row?.plugin_version ?? null), body, running: isReportRunning(engine.store, ws.id, ROUTING_REPORT) };
  const view = aiRoutingView(cockpit, read, cockpit === null ? [] : cockpitActionsOf(cockpit));
  if (cockpit === null || read.running || !cockpit.reports.some((r) => r.name === ROUTING_REPORT)) return view;
  const current = body !== undefined && read.plugin_version === cockpit.plugin_version;
  if (current && !fresh) return view;
  const failedHere = row !== undefined && row.plugin_version === cockpit.plugin_version && row.finished_at !== null && row.status !== "ok";
  if (failedHere && !fresh && !current) return { state: "absent", why: `Loomwright couldn't read its AI routing: ${row.reason ?? row.status}. Read it again to retry.`, plugin_version: cockpit.plugin_version };
  const answer = refreshReports(engine.reports, { id: ws.id, path: ws.path }, [ROUTING_REPORT]);
  if (!answer.ok) return current ? view : { state: "absent", why: answer.message, plugin_version: cockpit.plugin_version };
  answer.done.catch(() => undefined);
  const skipped = answer.skipped.find((s) => s.report === ROUTING_REPORT);
  if (skipped !== undefined && !current) return { state: "absent", why: `Studio doesn't run this Loomwright's AI routing read (${skipped.reason}).`, plugin_version: cockpit.plugin_version };
  return current ? view : { state: "reading", plugin_version: cockpit.plugin_version };
}

/** D147: the project's AI routing (`?fresh=1`: the owner's "Read it again"). Read only. */
const aiRoutingRoute = withEngine((engine, req) => {
  const ws = workspaceParam(req);
  if (isResponse(ws)) return ws;
  return { status: 200, body: { workspace_id: ws.id, routing: aiRoutingReadOf(engine, ws, req.query.fresh === "1") } };
});

/** D147: the routing as it is after a write: one fresh `routing-status` read, awaited. */
async function aiRoutingAfter(engine: Engine, ws: SavedWorkspace): Promise<AiRoutingView> {
  const reread = refreshReports(engine.reports, { id: ws.id, path: ws.path }, [ROUTING_REPORT]);
  if (reread.ok) await reread.done.catch(() => undefined);
  return aiRoutingReadOf(engine, ws, false);
}

const ROUTING_SESSION_REFUSED = { status: 403, body: { error: "session_refused", message: "A project's AI routing is the owner's to change; a session can only propose it." } } as const;

/** The routing as it is now, when the tab may write it; else the refusal that says why not. */
function routingToWrite(engine: Engine, ws: SavedWorkspace, part: "save" | "grants"): Extract<AiRoutingView, { state: "available" }> | ContributedRouteResponse {
  const before = aiRoutingReadOf(engine, ws, false);
  if (before.state !== "available") return refusal("unsupported", before.state === "absent" ? before.why : "Studio is still reading this project's AI routing; try again in a moment.");
  if (!before.writes[part]) return refusal("unsupported", before.writes.why ?? "This Loomwright can't change its AI routing from Studio.");
  return before;
}

/**
 * Starts `starts` in order as the owner, each running now (Loomwright's routing actions are `manual_only`), and stops
 * at the first that does not end `done`. A start the kernel holds on a card answers it at once (`held`).
 */
async function runRoutingStarts(
  engine: Engine,
  ws: SavedWorkspace,
  starts: readonly RoutingStart[],
): Promise<{ runs: LoomwrightActionRunRow[]; held?: LoomwrightActionRunRow; refused?: { error: string; message: string } }> {
  const runs: LoomwrightActionRunRow[] = [];
  for (const st of starts) {
    const started = await startCockpitAction(engine.actions, { workspaceId: ws.id, action: st.action, startedBy: "owner", input: st.input });
    if (!started.ok) return { runs, refused: { error: started.error, message: started.message } };
    if (started.mode === "manual") return { runs, refused: { error: "not_started", message: started.step } };
    if (started.mode === "ask") return { runs, held: started.run };
    const run = await started.done;
    runs.push(run);
    if (run.status !== "done") break;
  }
  return { runs };
}

/** The last run's own words, for a write the fresh read does not show. */
const lastSaid = (runs: readonly LoomwrightActionRunRow[]): string => {
  const last = runs[runs.length - 1];
  return last === undefined ? "nothing ran" : (last.outcome ?? last.status);
};

/**
 * D147: the owner's Save of a project's AI routing (`../loomwright/ai-routing-write.ts`): the changed steps and the
 * "can't run" setting through Loomwright's guarded actions, in as few starts as fit (each `routing.set-seats` start runs
 * Loomwright's provider check once). Confirmed by a fresh read: a step the read does not show as asked is named with
 * Loomwright's own words. Refused to a kernel-started session here and at the API server (`isAiRoutingWrite`).
 */
const saveAiRoutingRoute = withEngine(async (engine, req) => {
  if (req.caller?.client === "session") return ROUTING_SESSION_REFUSED;
  const ws = workspaceParam(req);
  if (isResponse(ws)) return ws;
  const view = routingToWrite(engine, ws, "save");
  if (!("state" in view)) return view;
  const plan = saveWriteOf(req.body, view.status);
  if ("error" in plan) return refusal("invalid_input", plan.error);
  const done = await runRoutingStarts(engine, ws, plan.starts);
  const after = await aiRoutingAfter(engine, ws);
  if (done.held !== undefined) return { status: 202, body: { ok: false, awaiting_approval: true, run: done.held, runs: done.runs, routing: after } };
  if (done.refused !== undefined) return refusal(done.refused.error, done.refused.message, { runs: done.runs, routing: after });
  const missing = after.state === "available" ? saveUnconfirmed(plan, after.status) : [...plan.unset, ...Object.keys(plan.set)];
  if (missing.length > 0) return refusal("refused", `Loomwright didn't save ${missing.join(", ")}: ${lastSaid(done.runs)}`, { runs: done.runs, routing: after, unsaved: missing });
  return { status: 200, body: { ok: true, runs: done.runs, routing: after } };
});

/**
 * D147: the owner's Allow or Remove of a provider grant. Allow is held on an approval card that says what is sent where
 * (`startCockpitAction` holds every grant start): the answer is 202 with the waiting run, and nothing is granted until
 * the owner decides the card. Remove narrows what is sent and calls no provider, so it runs now and is confirmed by a
 * fresh read. Refused to a kernel-started session here and at the API server (`isAiRoutingWrite`).
 */
const aiRoutingGrantRoute = withEngine(async (engine, req) => {
  if (req.caller?.client === "session") return ROUTING_SESSION_REFUSED;
  const ws = workspaceParam(req);
  if (isResponse(ws)) return ws;
  const view = routingToWrite(engine, ws, "grants");
  if (!("state" in view)) return view;
  const g = grantWriteOf(req.body, view.status);
  if ("error" in g) return refusal("invalid_input", g.error);
  const done = await runRoutingStarts(engine, ws, [g.start]);
  if (done.held !== undefined) return { status: 202, body: { ok: false, awaiting_approval: true, run: done.held, runs: [], routing: view } };
  const after = await aiRoutingAfter(engine, ws);
  if (done.refused !== undefined) return refusal(done.refused.error, done.refused.message, { runs: done.runs, routing: after });
  if (after.state !== "available" || !grantConfirmed(g, after.status)) {
    return refusal("refused", `Loomwright didn't ${g.op} ${providerWords(g.provider)}: ${lastSaid(done.runs)}`, { runs: done.runs, routing: after });
  }
  return { status: 200, body: { ok: true, runs: done.runs, routing: after } };
});

/** D99: the project's wave PR switch (`?fresh=1`: the owner's Refresh re-reads it). */
const waveModeRoute = withEngine((engine, req) => {
  const ws = workspaceParam(req);
  if (isResponse(ws)) return ws;
  return { status: 200, body: { workspace_id: ws.id, wave: profileReadOf(WAVE_SPEC, engine, ws, req.query.fresh === "1") } };
});

/**
 * The owner's write of one profile key through the cockpit action `automation-profile.set` (`--key <key> --value <v>
 * --by studio`): the owner's start of that `manual_only` action runs now, a run row records it, and the report is read
 * again so the answer is what Loomwright now says. `field` names the view in the body (`wave`, `merge`).
 */
async function setProfileKey<V>(engine: Engine, ws: SavedWorkspace, spec: ProfileKeySpec<V>, field: string, value: V, readNow: () => { readonly state: string; readonly why?: string } = () => profileReadOf(spec, engine, ws, false)): Promise<ContributedRouteResponse> {
  const before = readNow();
  if (before.state !== "available") return refusal("unsupported", before.state === "reading" ? "Studio is still reading this Loomwright's automation profile; try again in a moment." : (before.why ?? "This Loomwright doesn't take this setting."));
  const word = spec.wordOf === undefined ? String(value) : spec.wordOf(value);
  const started = await startCockpitAction(engine.actions, { workspaceId: ws.id, action: WAVE_PROFILE_ACTION, startedBy: "owner", input: { key: spec.key, value: word } });
  if (!started.ok) return refusal(started.error, started.message, started.run === undefined ? {} : { run: started.run });
  if (started.mode === "manual") return refusal("not_started", started.step);
  if (started.mode === "ask") return { status: 202, body: { ok: false, run: started.run, awaiting_approval: true, [field]: before } };
  const run = await started.done;
  const reread = refreshReports(engine.reports, { id: ws.id, path: ws.path }, [WAVE_PROFILE_REPORT]);
  if (reread.ok) await reread.done;
  const after = readNow();
  if (run.status !== "done") return refusal("refused", `Loomwright didn't save it: ${run.outcome ?? run.status}`, { run, [field]: after });
  return { status: 200, body: { ok: true, run, [field]: after } };
}

/**
 * D99: the owner's switch, through the cockpit action `automation-profile.set` (`--key wave --value <v> --by studio`).
 * Refused to a kernel-started session here and at the API server (`isWaveModeWrite`): Wright or the Manager may only
 * propose a value, in a draft the owner sees (invariant 1).
 */
const setWaveModeRoute = withEngine(async (engine, req) => {
  if (req.caller?.client === "session") return { status: 403, body: { error: "session_refused", message: "The wave PR setting is the owner's to set; a session can only propose a value." } };
  const ws = workspaceParam(req);
  if (isResponse(ws)) return ws;
  const write = waveWriteOf(req.body);
  if ("error" in write) return refusal("invalid_input", write.error);
  return setProfileKey(engine, ws, WAVE_SPEC, "wave", write.value);
});

/** D119: the project's one merge setting, Loomwright's `merge` key (`?fresh=1`: the owner's Refresh re-reads it). */
const mergeModeRoute = withEngine((engine, req) => {
  const ws = workspaceParam(req);
  if (isResponse(ws)) return ws;
  return { status: 200, body: { workspace_id: ws.id, merge: profileReadOf(MERGE_SPEC, engine, ws, req.query.fresh === "1") } };
});

/**
 * D119: the owner's merge switch (`--key merge --value <v> --by studio`). Refused to a kernel-started session here and
 * at the API server (`isMergeModeWrite`). The kernel never merges: Loomwright reads the key itself at each PICK and in
 * its gate.
 */
const setMergeModeRoute = withEngine(async (engine, req) => {
  if (req.caller?.client === "session") return { status: 403, body: { error: "session_refused", message: "The merge setting is the owner's to set; a session can only propose a value." } };
  const ws = workspaceParam(req);
  if (isResponse(ws)) return ws;
  const write = mergeWriteOf(req.body);
  if ("error" in write) return refusal("invalid_input", write.error);
  return setProfileKey(engine, ws, MERGE_SPEC, "merge", write.value);
});

/** D172: one of the project's two path lists as the active install answers it (`undeclared`: the row is not shown). */
function pathListReadOf(key: PathListKey, engine: Engine, ws: SavedWorkspace, fresh: boolean): PathListView {
  return profileReadVia((c, a, r) => pathListView(key, c, a, r), engine, ws, fresh);
}

/** D172: `GET …/risk-paths` and `GET …/append-files` (`?fresh=1`: the owner's Refresh re-reads it). */
const pathListRoute = (key: PathListKey) =>
  withEngine((engine, req) => {
    const ws = workspaceParam(req);
    if (isResponse(ws)) return ws;
    return { status: 200, body: { workspace_id: ws.id, [key]: pathListReadOf(key, engine, ws, req.query.fresh === "1") } };
  });

/**
 * D172: the owner's Save of a path list (`--key <key> --value <JSON array> --by studio`). Refused to a kernel-started
 * session here and at the API server (`isPathListWrite`), and by Loomwright itself inside a run or lane: Wright, a
 * Manager or a lane may only propose a list. The kernel reads neither list: Loomwright's gate and fill planner do.
 */
const setPathListRoute = (key: PathListKey) =>
  withEngine(async (engine, req) => {
    if (req.caller?.client === "session") return { status: 403, body: { error: "session_refused", message: "This list is the owner's to set; a session can only propose one." } };
    const ws = workspaceParam(req);
    if (isResponse(ws)) return ws;
    const write = pathListWriteOf(key, req.body);
    if ("error" in write) return refusal("invalid_input", write.error);
    return setProfileKey(engine, ws, pathListSpecOf(key), key, write.value, () => pathListReadOf(key, engine, ws, false));
  });

/** D175: the project's lanes-at-once default as the active install answers it (`undeclared`: the row is not shown). */
function laneDefaultReadOf(engine: Engine, ws: SavedWorkspace, fresh: boolean): LaneDefaultView {
  return profileReadVia((c, a, r) => laneDefaultView(c, a, r), engine, ws, fresh);
}

/** D175: `GET …/lane-default`, with the wave switch it applies under (`?fresh=1`: the owner's Refresh re-reads it). */
const laneDefaultRoute = withEngine((engine, req) => {
  const ws = workspaceParam(req);
  if (isResponse(ws)) return ws;
  const fresh = req.query.fresh === "1";
  return { status: 200, body: { workspace_id: ws.id, parallel: laneDefaultReadOf(engine, ws, fresh), wave: profileReadOf(WAVE_SPEC, engine, ws, false) } };
});

/**
 * D175: the owner's Save of the lanes-at-once default (`--key parallel --value <N> --by studio`). Refused to a
 * kernel-started session here and at the API server (`isLaneDefaultWrite`), and by Loomwright itself inside a run or
 * lane: Wright, a Manager or a lane may only propose a count. Loomwright reads it for each new run (`parallel-resolve`).
 */
const setLaneDefaultRoute = withEngine(async (engine, req) => {
  if (req.caller?.client === "session") return { status: 403, body: { error: "session_refused", message: "The lanes-at-once default is the owner's to set; a session can only propose a value." } };
  const ws = workspaceParam(req);
  if (isResponse(ws)) return ws;
  const write = laneDefaultWriteOf(req.body);
  if ("error" in write) return refusal("invalid_input", write.error);
  return setProfileKey(engine, ws, LANE_DEFAULT_SPEC, "parallel", write.value, () => laneDefaultReadOf(engine, ws, false));
});

/**
 * D175: the Start page's prefill: Loomwright's own reader of what a new run without `--parallel` takes in this
 * checkout (`automate-lanes.sh parallel-resolve`, read-only, by exact path in the active install). The page start
 * resolves it again itself (`pageRunPlan`); this read only fills the form.
 */
const parallelResolveRoute = withEngine(async (engine, req) => {
  const ws = workspaceParam(req);
  if (isResponse(ws)) return ws;
  const target = engine.actions.targetOf(ws.id);
  if ("error" in target) return { status: 200, body: { workspace_id: ws.id, prefill: { state: "unsupported" } } };
  if (!hasParallelResolve(target.installPath)) return { status: 200, body: { workspace_id: ws.id, prefill: { state: "unsupported" } } };
  let resolved: ParallelResolve;
  try {
    const res = await (engine.deps.parallelResolveRunner ?? runScript)(laneScriptOf(target.installPath), ["parallel-resolve"], { cwd: ws.path, timeoutMs: 15_000 });
    resolved = parseParallelResolve(res.stdout);
  } catch (err) {
    resolved = { kind: "unknown", why: `parallel_resolve_failed: ${(err instanceof Error ? err.message : String(err)).split("\n")[0] ?? ""}` };
  }
  return { status: 200, body: { workspace_id: ws.id, prefill: parallelPrefillOf(resolved, true) } };
});

/** D151: the project's close-out cleanup setting, Loomwright's `cleanup` key (`?fresh=1`: the owner's Refresh re-reads it). */
const cleanupModeRoute = withEngine((engine, req) => {
  const ws = workspaceParam(req);
  if (isResponse(ws)) return ws;
  return { status: 200, body: { workspace_id: ws.id, cleanup: profileReadOf(CLEANUP_SPEC, engine, ws, req.query.fresh === "1") } };
});

/**
 * D151: the owner's cleanup switch (`--key cleanup --value <v> --by studio`). Refused to a kernel-started session here
 * and at the API server (`isCleanupModeWrite`). The kernel cleans nothing: Loomwright reads the key itself at each
 * close-out step.
 */
const setCleanupModeRoute = withEngine(async (engine, req) => {
  if (req.caller?.client === "session") return { status: 403, body: { error: "session_refused", message: "The cleanup setting is the owner's to set; a session can only propose a value." } };
  const ws = workspaceParam(req);
  if (isResponse(ws)) return ws;
  const write = cleanupWriteOf(req.body);
  if ("error" in write) return refusal("invalid_input", write.error);
  return setProfileKey(engine, ws, CLEANUP_SPEC, "cleanup", write.value);
});

/**
 * D80: one PR's merge-overlap answer, for the merge approval card (`?repo=<owner/name>&pr=<n>`). Run from the saved
 * project that is a checkout of the repo, with Studio's live runs as roots. Slow-cached like the Lanes block.
 */
const prOverlapRoute = withEngine((engine, req) => {
  const repo = req.query.repo ?? "";
  const pr = Number(req.query.pr ?? "");
  if (!isRepoSlug(repo) || !Number.isSafeInteger(pr) || pr <= 0) return refusal("invalid_input", "repo must be owner/name and pr a PR number");
  const reads = engine.overlapReads;
  if (reads === undefined) return UNAVAILABLE;
  const served = reads.pr.serve(
    `${repo.toLowerCase()}#${pr}`,
    async (): Promise<PrOverlapView> => {
      const at = (): string => engine.deps.now().toISOString();
      const ws = listSavedWorkspaces(engine.store).find((w) => w.repo !== null && w.repo.toLowerCase() === repo.toLowerCase());
      if (ws === undefined) return { check: { kind: "failed", why: `no project in Studio is a checkout of ${repo}` }, read_at: at() };
      const install = overlapInstallOf(engine, ws.path);
      const check: MergeOverlapCheck =
        install === undefined
          ? { kind: "failed", why: "no active Loomwright install resolves for this project" }
          : await checkMergeOverlap(engine.deps.overlapRunner ?? runScript, install, { repo, pr, cwd: ws.path, roots: liveRunRoots(engine.store) });
      return { check, read_at: at() };
    },
    req.query.fresh === "1",
  );
  return { status: 200, body: { repo, pr, overlap: served.value ?? null, reading: served.reading } };
});

/** The owner's note to one parked or working lane (`../loomwright/lane-note.ts`: Loomwright's `lane-launch --resume-run --owner-note-file`, or `lane-note`). The API server refuses it to a session. */
const laneTellRoute = withEngine(async (engine, req) => {
  const ws = workspaceParam(req);
  if (isResponse(ws)) return ws;
  const lanes = engine.deps.lanes;
  if (lanes === undefined) return UNAVAILABLE;
  const input = laneNoteInputOf(req.body);
  if ("error" in input) return refusal(input.error, input.message);
  const told = await tellLane(req.store, ws.path, input, {
    activeInstall: () => engine.resolveInstall(ws.path).installPath,
    envOf: lanes.laneCommandEnv,
    killSwitchEngaged: engine.actions.killSwitchEngaged ?? (() => isKillSwitchEngaged(engine.store)),
    dataDir: engine.store.dataDir,
    now: engine.deps.now,
    ...(req.caller === undefined ? {} : { client: req.caller.client }),
  });
  return told.ok ? { status: 200, body: { ok: true, note_id: told.note_id, line: told.line } } : refusal(told.error, told.message, told.line === undefined ? {} : { line: told.line });
});

/**
 * D156: the owner's one-shot relaunch of one stalled lane with Loomwright's test-integrity guard off
 * (`../loomwright/lane-guard-off.ts`: Loomwright's own `lane-launch --continue` / `--resume-run`, with the opt-out in
 * that one child's env). The API server refuses it to a session; no Manager tool reaches it.
 */
const laneGuardOffRoute = withEngine(async (engine, req) => {
  const ws = workspaceParam(req);
  if (isResponse(ws)) return ws;
  const lanes = engine.deps.lanes;
  if (lanes === undefined) return UNAVAILABLE;
  const input = guardOffInputOf(req.body);
  if ("error" in input) return refusal(input.error, input.message);
  const out = await relaunchLaneGuardOff(req.store, ws.path, input, {
    activeInstall: () => engine.resolveInstall(ws.path).installPath,
    envOf: lanes.laneCommandEnv,
    killSwitchEngaged: engine.actions.killSwitchEngaged ?? (() => isKillSwitchEngaged(engine.store)),
    now: engine.deps.now,
    ...(req.caller === undefined ? {} : { client: req.caller.client }),
  });
  return out.ok ? { status: 200, body: { ok: true, form: out.form, line: out.line } } : refusal(out.error, out.message, out.line === undefined ? {} : { line: out.line });
});

/**
 * D163: the owner's Retry of one lane parked because GitHub could not be reached (`../loomwright/lane-network-retry.ts`:
 * Loomwright's own `lane-launch --resume-run`, whose RECONCILE re-drains it once). The API server refuses it to a
 * session; no Manager tool reaches it.
 */
const laneNetworkRetryRoute = withEngine(async (engine, req) => {
  const ws = workspaceParam(req);
  if (isResponse(ws)) return ws;
  const lanes = engine.deps.lanes;
  if (lanes === undefined) return UNAVAILABLE;
  const input = networkRetryInputOf(req.body);
  if ("error" in input) return refusal(input.error, input.message);
  const out = await retryLaneNetwork(req.store, ws.path, input, {
    activeInstall: () => engine.resolveInstall(ws.path).installPath,
    envOf: lanes.laneCommandEnv,
    killSwitchEngaged: engine.actions.killSwitchEngaged ?? (() => isKillSwitchEngaged(engine.store)),
    now: engine.deps.now,
    ...(req.caller === undefined ? {} : { client: req.caller.client }),
  });
  return out.ok ? { status: 200, body: { ok: true, line: out.line } } : refusal(out.error, out.message, out.line === undefined ? {} : { line: out.line });
});

/**
 * D174: the owner's "Re-check this PR" on one lane parked for the merge whose PR head moved since it parked
 * (`../loomwright/lane-recheck.ts`: Loomwright's declared `automate-lane-redrain`, whose RECONCILE re-drains the PR at
 * its new head and parks it again; it never merges). Refused to a session here and at the API server; no Manager tool,
 * wake or answer path reaches it.
 */
const laneRecheckRoute = withEngine(async (engine, req) => {
  if (req.caller?.client === "session") return { status: 403, body: { error: "session_refused", message: "Re-checking a lane's PR is the owner's: a session can't relaunch a lane through this route" } };
  const ws = workspaceParam(req);
  if (isResponse(ws)) return ws;
  const lanes = engine.deps.lanes;
  if (lanes === undefined) return UNAVAILABLE;
  const input = recheckInputOf(req.body);
  if ("error" in input) return refusal(input.error, input.message);
  const out = await recheckLane(req.store, ws.path, input, {
    ...(engine.deps.recheckRunner === undefined ? {} : { run: engine.deps.recheckRunner }),
    target: () => {
      const target = engine.actions.targetOf(ws.id);
      if ("error" in target) throw new Error(target.message);
      return { installPath: target.installPath, actions: cockpitActionsOf(target.contract) };
    },
    envOf: lanes.laneCommandEnv,
    prHead: engine.deps.prHead ?? ghPrHead(),
    killSwitchEngaged: engine.actions.killSwitchEngaged ?? (() => isKillSwitchEngaged(engine.store)),
    now: engine.deps.now,
    ...(req.caller === undefined ? {} : { client: req.caller.client }),
  });
  return out.ok ? { status: 200, body: { ok: true, line: out.line, parked_sha: out.parked_sha, head_sha: out.head_sha } } : refusal(out.error, out.message, out.line === undefined ? {} : { line: out.line });
});

/**
 * D175: the owner's Change of a live per-PR run's lanes at once (`../loomwright/lane-parallel.ts`: Loomwright's declared
 * `automate-lane-parallel`; a raise lets the next fill start lanes, a lower stops none). Refused to a session here and at
 * the API server; no Manager tool, wake or answer path reaches it.
 */
const laneParallelRoute = withEngine(async (engine, req) => {
  if (req.caller?.client === "session") return { status: 403, body: { error: "session_refused", message: "Changing a run's lanes at once is the owner's: a session can only propose a count" } };
  const ws = workspaceParam(req);
  if (isResponse(ws)) return ws;
  const lanes = engine.deps.lanes;
  if (lanes === undefined) return UNAVAILABLE;
  const input = laneParallelInputOf(req.body);
  if ("error" in input) return refusal(input.error, input.message);
  const killSwitchEngaged = engine.actions.killSwitchEngaged ?? (() => isKillSwitchEngaged(engine.store));
  const out = await changeLaneParallel(req.store, ws.path, input, {
    ...(engine.deps.laneParallelRunner === undefined ? {} : { run: engine.deps.laneParallelRunner }),
    target: () => {
      const target = engine.actions.targetOf(ws.id);
      if ("error" in target) throw new Error(target.message);
      return { installPath: target.installPath, actions: cockpitActionsOf(target.contract) };
    },
    envOf: lanes.laneCommandEnv,
    killSwitchEngaged,
    now: engine.deps.now,
    wake: (run, woke) => wakeAfterRaise(req.store, run, woke, { getSession: (sid) => engine.actions.sessions.getSession(sid), killSwitchEngaged, now: engine.deps.now }),
    ...(req.caller === undefined ? {} : { client: req.caller.client }),
  });
  return out.ok ? { status: 200, body: { ok: true, line: out.line, from: out.from, to: out.to, effect: out.effect, wake: out.wake } } : refusal(out.error, out.message, out.line === undefined ? {} : { line: out.line });
});

/**
 * D116: where one note the app sent stands, by its client id (`?parent_run_id=&lane=`): the app asks this when its send
 * timed out or failed in transit, before it says the note was not sent. A pure read; it never launches anything.
 */
const laneTellStatusRoute = withEngine((_engine, req) => {
  const ws = workspaceParam(req);
  if (isResponse(ws)) return ws;
  const note = req.params.note;
  const parentRunId = req.query.parent_run_id ?? "";
  const lane = req.query.lane ?? "";
  if (!isClientNoteId(note) || !isRunId(parentRunId) || !isLaneName(lane)) return refusal("invalid_input", "note must be a client note id, parent_run_id a Loomwright run id and lane L1 to L99");
  const status = laneNoteStatus(req.store, ws.path, parentRunId, lane, note);
  if (status === undefined) return refusal("lane_run_unknown", `no kernel-started parallel run ${parentRunId} in this workspace`);
  return { status: 200, body: { client_note_id: note, ...status } };
});

/** A lane session row as the page gets it: the saved workspace's id for its checkout instead of the path. */
function laneSessionView(row: LaneSessionRow, workspaces: readonly SavedWorkspace[]): Omit<LaneSessionRow, "checkout"> & { readonly workspace_id: number | null } {
  const { checkout, ...rest } = row;
  return { ...rest, workspace_id: workspaces.find((ws) => resolvedPath(ws.path) === checkout)?.id ?? null };
}

/** The Sessions page's lane sessions (`lane_sessions`), each with its coordinator session, newest first. */
const laneSessionsRoute = withEngine((_engine, req) => {
  const workspaces = listSavedWorkspaces(req.store);
  return { status: 200, body: { sessions: laneSessionRows(req.store).map((r) => laneSessionView(r, workspaces)) } };
});

/** One lane session's stream log, as display lines (read-only; never a tool result's content). */
const laneSessionLogRoute = withEngine((_engine, req) => {
  const id = req.params.session;
  if (!isClaudeSessionId(id)) return refusal("invalid_input", "session, a lane session id");
  const read = laneSessionLog(req.store, id);
  return read.ok ? { status: 200, body: { session: laneSessionView(read.session, listSavedWorkspaces(req.store)), lines: read.lines, cut: read.cut } } : refusal(read.error, read.message);
});

/**
 * D61: the project's Ready check, read only: base branch, checkout branch, local base against GitHub's (`git
 * ls-remote`, cached), open run files and unsettled parallel runs. `POST` is the owner's "Check again": it reads GitHub
 * now (the API server refuses it to a kernel-started session). Neither fixes anything.
 */
function readyCheckRoute(recheck: boolean): ContributedRoute["handler"] {
  return withEngine((engine, req) => {
    const ws = workspaceParam(req);
    if (isResponse(ws)) return ws;
    if (ws.state !== "ready") return refusal("workspace_unavailable", `${ws.path} reads ${ws.state}`);
    const target = { id: ws.id, path: ws.path, repo: ws.repo };
    return { status: 200, body: withPullGuard(readyCheck(target, { store: req.store, now: engine.deps.now }, recheck), target, pullDeps(engine, req.store)) };
  });
}

/** D72: the Pull's deps over the engine: its guard (kill switch, run state) and, in tests, the GitHub URL it fetches. */
function pullDeps(engine: Engine, store: Store): PullDeps {
  return {
    store,
    now: engine.deps.now,
    killSwitchEngaged: engine.actions.killSwitchEngaged ?? (() => isKillSwitchEngaged(store)),
    ...(engine.deps.readRunState === undefined ? {} : { readRunState: engine.deps.readRunState }),
    ...(engine.deps.readyPullUrl === undefined ? {} : { url: engine.deps.readyPullUrl, allowProtocol: "file" as const }),
  };
}

/**
 * D72: the owner's Pull on the Ready check's GitHub row: a guarded fast-forward of the checkout's base branch to
 * GitHub's (`ready-pull.ts`). The API server refuses it to a kernel-started session. Answers the outcome and the Ready
 * check as it reads after it.
 */
const readyPullRoute = withEngine(async (engine, req) => {
  const ws = workspaceParam(req);
  if (isResponse(ws)) return ws;
  if (ws.state !== "ready") return refusal("workspace_unavailable", `${ws.path} reads ${ws.state}`);
  const target = { id: ws.id, path: ws.path, repo: ws.repo };
  const deps = pullDeps(engine, req.store);
  const result = await guardedPull(target, deps);
  if (!result.ok) return refusal(result.error, result.message, result.blockers === undefined ? {} : { blockers: result.blockers });
  return { status: 200, body: { pull: result, check: withPullGuard(readyCheck(target, { store: req.store, now: engine.deps.now }, true), target, deps) } };
});

/** D317: where the installed Loomwright and its source are named. */
function publishedDeps(store: Store, deps: Pick<LoomwrightCockpitDeps, "loomwright" | "homeDir" | "publishedLoomwright">): PublishedDeps {
  const installed = deps.loomwright?.installedPluginsPath ?? defaultInstalledPluginsJsonPath((deps.homeDir ?? homedir)());
  return { store, installedPluginsPath: installed, knownMarketplacesPath: join(dirname(installed), "known_marketplaces.json"), ...(deps.publishedLoomwright === undefined ? {} : { published: deps.publishedLoomwright }) };
}

/** D62: the Update Loomwright deps over the engine (install files, binary, runner, live-work check, version watcher). */
function pluginUpdateDeps(engine: Engine): PluginUpdateDeps {
  const { deps, store } = engine;
  const loomwright = deps.loomwright ?? {};
  // A folder of the owner's own runs instead of the installed one, and no update changes that.
  const owned = loomwright.configured === undefined || loomwright.configured.trim() === "";
  return {
    store,
    now: deps.now,
    workspaces: () => listSavedWorkspaces(store),
    killSwitchEngaged: engine.actions.killSwitchEngaged ?? (() => isKillSwitchEngaged(store)),
    ...(deps.homeDir === undefined ? {} : { homeDir: deps.homeDir }),
    ...(deps.baseEnv === undefined ? {} : { env: deps.baseEnv }),
    ...(deps.updateRunner === undefined ? {} : { runner: deps.updateRunner }),
    ...(deps.isExecutable === undefined ? {} : { isExecutable: deps.isExecutable }),
    ...(deps.readRunState === undefined ? {} : { readRunState: deps.readRunState }),
    ...(loomwright.installedPluginsPath === undefined ? {} : { installedPluginsPath: loomwright.installedPluginsPath }),
    ...(deps.marketplacePath === undefined ? {} : { marketplacePath: deps.marketplacePath }),
    ...(loomwright.configured === undefined ? {} : { configuredDir: loomwright.configured }),
    ...(owned ? { approveUpdate: (update) => approveUpdate({ ...publishedDeps(store, deps), now: deps.now }, update) } : {}),
    checkVersionNow: () => {
      const outcome = checkLoomwrightVersion({ store, now: deps.now, loomwright }, loomwright);
      return outcome.kind === "noted" ? { note_path: outcome.note_path, notification_id: outcome.notification_id } : null;
    },
  };
}

/** D62: the Update Loomwright panel's read; D93: with the update hold and the live sessions it waits for. */
function updatePanelView(engine: Engine): Record<string, unknown> {
  const deps = pluginUpdateDeps(engine);
  return { ...pluginUpdateView(deps), hold: holdView(engine.store, deps.workspaces(), deps.readRunState) };
}

/** D62: the page's read of the Update Loomwright panel. */
const pluginUpdateRoute = withEngine((engine) => ({ status: 200, body: updatePanelView(engine) }));

/** D93: the owner's Update when ready. Answers the panel's view, which carries the hold. */
const startHoldRoute = withEngine((engine, req) => {
  const started = startUpdateHold(pluginUpdateDeps(engine), req.caller?.client === "app");
  if (!started.ok) return refusal(started.error, started.message);
  return { status: 200, body: updatePanelView(engine) };
});

/** D93: the owner's Cancel of the hold: lifted at once, the runs it stopped resume. */
const cancelHoldRoute = withEngine((engine) => {
  const cancelled = cancelUpdateHold(pluginUpdateDeps(engine));
  if (!cancelled.ok) return refusal(cancelled.error, cancelled.message);
  return { status: 200, body: updatePanelView(engine) };
});

/** D93: the owner's stop of one session that only waits (a card, or its own background work), for the hold. */
const holdStopRoute = withEngine(async (engine, req) => {
  const body = req.body;
  if (typeof body !== "object" || body === null || Array.isArray(body) || Object.keys(body).length !== 1 || !Number.isSafeInteger((body as { session?: unknown }).session)) {
    return refusal("invalid_input", "the body is exactly {session: <id>}");
  }
  const lanes = engine.deps.lanes;
  if (lanes === undefined) return refusal("unavailable", "the session manager's stop is not wired in this kernel");
  const stopped = await stopForHold({ ...pluginUpdateDeps(engine), stopSession: (id, options) => lanes.stopSession(id, options) }, (body as { session: number }).session);
  if (!stopped.ok) return refusal(stopped.error, stopped.message);
  return { status: 200, body: updatePanelView(engine) };
});

/** D62: the owner's Update Loomwright. Answers at once with the running update; the page reads it again until it ends. */
const startPluginUpdateRoute = withEngine((engine, req) => {
  // D317: only a press in the app counts as the owner's yes for the update's own files.
  const { approveUpdate: yes, ...deps } = pluginUpdateDeps(engine);
  const started = startPluginUpdate(req.caller?.client === "app" && yes !== undefined ? { ...deps, approveUpdate: yes } : deps);
  if (!started.ok) return refusal(started.error, started.message, started.blockers === undefined ? {} : { blockers: started.blockers });
  started.done.catch(() => undefined);
  return { status: 200, body: updatePanelView(engine) };
});

/** D66: the owner's unattended-update switch. Answers the view, which carries the switch. */
const unattendedRoute = withEngine((engine, req) => {
  const parsed = parseUnattendedBody(req.body);
  if (!parsed.ok) return refusal("invalid_input", parsed.message);
  setUnattendedUpdate(engine.store, parsed.enabled, engine.deps.now());
  return { status: 200, body: updatePanelView(engine) };
});

const HANDLERS: Readonly<Record<string, ContributedRoute["handler"]>> = Object.freeze({
  "GET /loomwright/workspaces/:id/lanes": lanesRoute,
  "POST /loomwright/workspaces/:id/lanes/answer": laneAnswerRoute,
  "GET /loomwright/workspaces/:id/lanes/:run_id": lanePageRoute,
  "POST /loomwright/workspaces/:id/lanes/stop": laneStopRoute,
  "POST /loomwright/workspaces/:id/lanes/continue": laneContinueRoute,
  "POST /loomwright/workspaces/:id/lanes/tell": laneTellRoute,
  "POST /loomwright/workspaces/:id/lanes/guard-off-relaunch": laneGuardOffRoute,
  "POST /loomwright/workspaces/:id/lanes/network-retry": laneNetworkRetryRoute,
  "POST /loomwright/workspaces/:id/lanes/recheck": laneRecheckRoute,
  "POST /loomwright/workspaces/:id/lanes/parallel": laneParallelRoute,
  "GET /loomwright/workspaces/:id/lanes/tell/:note": laneTellStatusRoute,
  "GET /loomwright/lane-sessions": laneSessionsRoute,
  "GET /loomwright/lane-sessions/:session/log": laneSessionLogRoute,
  "GET /loomwright/overview": overviewRoute,
  "GET /loomwright/workspaces/:id/pr-reviewers": prReviewersRoute,
  "GET /loomwright/doing": doingRoute,
  "GET /loomwright/doing/step": doingStepRoute,
  "GET /loomwright/doing/ask": doingAskRoute,
  "POST /loomwright/doing/ask": doingAskWrite(true),
  "POST /loomwright/doing/ask/stop": doingAskWrite(false),
  "GET /loomwright/workspaces/:id": workspaceRoute,
  "POST /loomwright/workspaces/:id/refresh": refreshRoute,
  "GET /loomwright/workspaces/:id/modes": modesRoute,
  "PUT /loomwright/workspaces/:id/modes": setModeRoute,
  "POST /loomwright/workspaces/:id/actions/:action/start": startRoute,
  "GET /loomwright/action-runs/:id": runRoute,
  "PUT /loomwright/workspaces/:id/schedule": scheduleRoute,
  "GET /loomwright/workspaces/:id/item-refresh": itemRefreshRoute,
  "PUT /loomwright/workspaces/:id/item-refresh": setItemRefreshRoute,
  "POST /loomwright/workspaces/:id/readiness": readinessRoute,
  "POST /loomwright/workspaces/:id/catch-up": catchUpRoute,
  "POST /loomwright/action-runs/:id/stop": stopRunRoute("stop"),
  "POST /loomwright/action-runs/:id/kill": stopRunRoute("kill"),
  "GET /loomwright/workspaces/:id/automate-runs": automateRunsRoute,
  "GET /loomwright/workspaces/:id/automate-runs/:run_id": runDetailRoute,
  "GET /loomwright/workspaces/:id/automate-runs/:run_id/metrics": runMetricsRoute,
  "GET /loomwright/workspaces/:id/manager": managerRoute,
  "PUT /loomwright/workspaces/:id/manager": setManagerRoute,
  "POST /loomwright/workspaces/:id/manager/offer": offerManagerRoute,
  "GET /loomwright/workspaces/:id/manager/questions": questionSettingsRoute,
  "PUT /loomwright/workspaces/:id/manager/questions": setQuestionSettingsRoute,
  "PUT /loomwright/workspaces/:id/manager/help-hold": setHelpHoldRoute,
  "GET /loomwright/workspaces/:id/manager/answers": managerAnswersRoute,
  "GET /loomwright/machine-watch": machineWatchRoute,
  "PUT /loomwright/machine-watch": setMachineWatchRoute,
  "GET /loomwright/workspaces/:id/ready-check": readyCheckRoute(false),
  "POST /loomwright/workspaces/:id/ready-check": readyCheckRoute(true),
  "POST /loomwright/workspaces/:id/ready-check/pull": readyPullRoute,
  "GET /loomwright/plugin-update": pluginUpdateRoute,
  "POST /loomwright/plugin-update": startPluginUpdateRoute,
  "PUT /loomwright/plugin-update/unattended": unattendedRoute,
  "POST /loomwright/plugin-update/hold": startHoldRoute,
  "POST /loomwright/plugin-update/hold/cancel": cancelHoldRoute,
  "POST /loomwright/plugin-update/hold/stop": holdStopRoute,
  "GET /loomwright/workspaces/:id/merge-overlap": mergeOverlapRoute,
  "GET /loomwright/workspaces/:id/merge-overlap/policy": mergeOverlapPolicyRoute,
  "PUT /loomwright/workspaces/:id/merge-overlap/policy": setMergeOverlapPolicyRoute,
  "GET /loomwright/merge-overlap/pr": prOverlapRoute,
  "GET /loomwright/workspaces/:id/wave-mode": waveModeRoute,
  "PUT /loomwright/workspaces/:id/wave-mode": setWaveModeRoute,
  "GET /loomwright/workspaces/:id/merge-mode": mergeModeRoute,
  "PUT /loomwright/workspaces/:id/merge-mode": setMergeModeRoute,
  "GET /loomwright/workspaces/:id/cleanup-mode": cleanupModeRoute,
  "PUT /loomwright/workspaces/:id/cleanup-mode": setCleanupModeRoute,
  "GET /loomwright/workspaces/:id/risk-paths": pathListRoute(RISK_PATHS_KEY),
  "PUT /loomwright/workspaces/:id/risk-paths": setPathListRoute(RISK_PATHS_KEY),
  "GET /loomwright/workspaces/:id/append-files": pathListRoute(APPEND_FILES_KEY),
  "PUT /loomwright/workspaces/:id/append-files": setPathListRoute(APPEND_FILES_KEY),
  "GET /loomwright/workspaces/:id/lane-default": laneDefaultRoute,
  "PUT /loomwright/workspaces/:id/lane-default": setLaneDefaultRoute,
  "GET /loomwright/workspaces/:id/parallel-resolve": parallelResolveRoute,
  "GET /loomwright/workspaces/:id/ai-routing": aiRoutingRoute,
  "PUT /loomwright/workspaces/:id/ai-routing": saveAiRoutingRoute,
  "POST /loomwright/workspaces/:id/ai-routing/grants": aiRoutingGrantRoute,
});

const routes: readonly ContributedRoute[] = Object.freeze(
  LOOMWRIGHT_COCKPIT_ROUTES.map(({ method, path }) => Object.freeze({ method, path, handler: HANDLERS[`${method} ${path}`] as ContributedRoute["handler"] })),
);

// ---- Due work -----------------------------------------------------------------------------------------------------

/** The state of `workspaceId`'s report rows the signals read (any finished run changes it). */
function rowsState(store: Store, workspaceId: number): string {
  return (
    store
      .prepare<[number], string | null>("SELECT group_concat(report || ':' || status || ':' || coalesce(finished_at, ''), '|') FROM (SELECT report, status, finished_at FROM loomwright_report_results WHERE workspace_id = ? ORDER BY report)")
      .pluck()
      .get(workspaceId) ?? ""
  );
}

/** A `signal` start for each signal that holds on a ready workspace whose report rows changed since the last look. */
async function startSignalActions(engine: Engine, workspaces: readonly SavedWorkspace[]): Promise<void> {
  for (const ws of workspaces) {
    if (ws.state !== "ready") continue;
    const seen = rowsState(engine.store, ws.id);
    if (engine.signalsSeen.get(ws.id) === seen) continue;
    engine.signalsSeen.set(ws.id, seen);
    const { cockpit } = cockpitOf(engine, ws);
    if (cockpit === null) continue;
    const view = workspaceReportsView(engine.store, ws, cockpit, engine.deps.now());
    for (const s of view.signals) {
      // A fresh body that reads the signal as not holding ends its hit episode: the next hit is a new one.
      if (!s.stale && (s.state === "clear" || s.state === "no_field")) endSignalEpisode(engine.store, ws.id, s.id, engine.deps.now());
      if (s.state !== "hit" || s.stale || s.fingerprint === null) continue;
      const action = "action" in s.resolve ? s.resolve.action : s.resolve.command;
      const started = await startCockpitAction(engine.actions, { workspaceId: ws.id, action, startedBy: "signal", signal: { id: s.id, fingerprint: s.fingerprint } });
      if (started.ok && started.mode !== "manual") started.done.catch(() => undefined);
    }
  }
}

/** What starting and ending a lane after an approval of its setup needs; nothing where the kernel starts no lanes. */
const setupLanesOf = (engine: Engine): Pick<SetupCardDeps, "lanes"> =>
  engine.deps.lanes === undefined ? {} : { lanes: { installOf: (path: string) => engine.resolveInstall(path).installPath, envOf: engine.deps.lanes.laneCommandEnv } };

/** D304: end what an earlier kernel was starting when Stop all came. For the lane-stop timer: no due work runs while the switch is on. */
export async function setupOrphansDue(store: Store): Promise<void> {
  const engine = ENGINES.get(store);
  if (engine !== undefined) await endSetupOrphans({ store, now: engine.deps.now, ...setupLanesOf(engine) });
}

/** The cockpit's due work: settle decided Ask cards, the owner's scheduled refreshes, then signal starts. */
async function cockpitDueWork(ctx: DueWorkContext): Promise<void> {
  const engine = ENGINES.get(ctx.store);
  if (engine === undefined) return;
  // D93: while the owner's update hold is on, nothing here starts work in a saved workspace: no lane-answer delivery,
  // coordinator wake, stuck-lane watchdog, auto-resume scan or wave-merge fire, Ask-card settle, signal start or
  // unattended update. The lane watch and the owner's lane-question notices go on. The hold's own tick installs at the
  // first quiet point and lifts the hold; the next tick then does all of the above again.
  const onHold = isUpdateHeld(engine.store.dataDir);
  // D95: a gap in the ticks (the computer slept, or the kernel's ticks stopped) re-reads every live run at once: the
  // coordinator wake pass (lanes, the D87 watchdog, the D91 stall net) and the run-step check, which names the sleep on a
  // step death it finds. Kernel run steps are read on every tick, the update hold too (a death is recorded and told; the
  // hold, not the step, decides whether anything is woken).
  const now = engine.deps.now();
  const wake = detectSystemWake(engine.store, now);
  // A computer that hasn't said yet how long it slept (for 20 seconds at most): what judges by elapsed time waits, so no
  // run or lane is told as stuck for the sleep. That is the run-step check and the coordinator pass. All else goes on.
  const unread = wakeUnread(engine.store);
  if (wake !== undefined) forceCoordinatorWakePass(engine.store);
  const slept = recentSystemWake(engine.store, now);
  if (!unread) held("run steps", () => runStepsDue(
    engine.store,
    {
      getSession: (id) => engine.deps.sessions.getSession(id),
      now: engine.deps.now,
      held: onHold,
      // D110: a lane-wait relay's questions are read from the lane inbox with the install the lane-question pass uses.
      installOf: (id) => installOfSession(engine.store, id),
      ...(engine.actions.killSwitchEngaged === undefined ? {} : { killSwitchEngaged: engine.actions.killSwitchEngaged }),
      ...(slept?.kind === "sleep" ? { wokeFromSleep: { from: slept.from, to: slept.to } } : {}),
    },
    wake !== undefined,
  ));
  // lq8 (D60): the lane watch (link, usage, billing check, stop on the owner's Stop / Kill), throttled; it never awaits a stop.
  if (engine.deps.lanes !== undefined) {
    const lanes = engine.deps.lanes;
    held("lane watch", () => laneWatchDue(engine.store, { getSession: (id) => engine.deps.sessions.getSession(id), stopSession: lanes.stopSession }, engine.deps.now()));
    // A lane's question notifies the owner once, as the coordinator's held questions do (read off the tick, never awaited).
    // D63: a scope hold notifies only once the coordinator Studio wakes for it has left it to the owner.
    laneQuestionsDue(engine.store, {
      installOf: (id) => installOfSession(engine.store, id),
      now: engine.deps.now,
      scopeHoldNotice: (run, lane) =>
        scopeHoldNotice(engine.store, run, lane, { getSession: (id) => engine.deps.sessions.getSession(id), killSwitchEngaged: engine.actions.killSwitchEngaged }),
    });
    // S5: a lane question's Approvals card the owner (or the Manager) answered is delivered to its lane, once (off the tick).
    // D93: not while the update hold is on: the answer's relaunch would start a lane; it is delivered once the hold lifts.
    if (!onHold) laneCardsDue(engine.store, { installOf: (id) => installOfSession(engine.store, id), envOf: lanes.laneCommandEnv, now: engine.deps.now });
    // D63: a lane event that is the coordinator's (a scope hold, a stall, a park, a wave end, a merged wave) wakes the
    // run's coordinator once, as Loomwright's `lane-wait` would have (read off the tick, never awaited). D93: not while
    // the update hold is on (this pass also runs the D87 watchdog and the D69 wave-merge fire).
    // While that pass waits for the sleep, the cards the owner has decided are still handed on.
    if (!onHold && unread) settleRunCards(engine.store, engine.deps.now());
    if (!onHold && !unread) coordinatorWakeDue(engine.store, {
      installOf: (id) => installOfSession(engine.store, id),
      // Bug 6: a merged wave is fired through Loomwright's resumer, under its claim, with the coordinator's lane env.
      envOf: lanes.laneCommandEnv,
      getSession: (id) => engine.deps.sessions.getSession(id),
      now: engine.deps.now,
      killSwitchEngaged: engine.actions.killSwitchEngaged,
    });
    // Loomwright's auto-resume (`automate-auto-resume.sh scan`): its SessionStart hook does nothing under host mode ("the
    // host scans"), so the kernel scans each running parallel run's checkout after an install and on a timer, and
    // Loomwright decides every resume (read off the tick, never awaited). D93: not while the update hold is on.
    // D119: the owner's lanes at once across all runs, kept through Loomwright's lane hold: release the oldest slot hold
    // while a slot is free, and slot-hold Loomwright's own load holds while full (read off the tick, never awaited). Not
    // while the update hold is on: a release starts a lane.
    if (!onHold) laneSlotsDue(engine.store, { installOf: (id) => installOfSession(engine.store, id), envOf: lanes.laneCommandEnv, now: engine.deps.now });
    if (!onHold) autoResumeDue(engine.store, {
      activeInstall: (checkout) => activeInstallOf(engine, checkout),
      envOf: lanes.laneCommandEnv,
      now: engine.deps.now,
      ...(engine.actions.killSwitchEngaged === undefined ? {} : { killSwitchEngaged: engine.actions.killSwitchEngaged }),
    });
  }
  if (onHold) {
    updateLookDue(engine.store, engine.deps.now(), () => updateHoldDue(pluginUpdateDeps(engine)));
    return;
  }
  await held("Ask cards", () => settleCockpitApprovals(engine.actions));
  await drainWaitingRelays(cockpitEngineFor(engine.store) ?? { actions: engine.actions });
  // One read of the saved folders for this pass: nothing below it waits, so every step sees the same folders.
  const saved = listSavedWorkspaces(engine.store);
  const listWorkspaces = (): readonly SavedWorkspace[] => saved;
  const due = held("report refreshes", () => runDueReportRefreshes({ ...engine.reports, listWorkspaces }));
  // D155: a report whose last run timed out runs again on its own (backoff, capped, only while Loomwright's machine-load
  // reads ok). Not awaited: the loop tick never waits on a report run.
  for (const pass of runDueReportRetries({ ...engine.reports, listWorkspaces }).passes) pass.done.catch(() => undefined);
  // 28r: a scheduled refresh fetches the meta branch too (not awaited: the loop tick never waits on the network).
  for (const { workspace_id } of due.refreshed) {
    const ws = getSavedWorkspace(engine.store, workspace_id);
    if (ws !== undefined) metaFetchOf(engine, ws)?.catch(() => undefined);
  }
  // D193: the owner's "keep item states fresh" switch, then what merged pull requests say about the board's items.
  for (const { workspace_id, done } of runDueItemRefreshes({ ...engine.reports, listWorkspaces })) {
    const ws = getSavedWorkspace(engine.store, workspace_id);
    done
      .then((outcome) => {
        if (outcome !== "read" || ws === undefined || !engine.store.isOpen) return undefined;
        // The read can take minutes: the owner may have engaged the kill switch or the update hold since it started.
        if ((engine.actions.killSwitchEngaged ?? (() => isKillSwitchEngaged(engine.store)))() || isUpdateHeld(engine.store.dataDir)) return undefined;
        return metaFetchOf(engine, ws);
      })
      .catch(() => undefined);
  }
  held("built evidence", () => builtEvidenceDue(engine, saved));
  // D66: with the owner's unattended switch on, a pending Loomwright update installs at a safe point (off: reads nothing
  // more). Never awaited: the update runs its two commands in the background.
  const update = updateLookDue(engine.store, engine.deps.now(), () => unattendedUpdateDue({ ...pluginUpdateDeps(engine), paused: () => isPaused(engine.store) }));
  if (update?.kind === "started") update.done.catch(() => undefined);
  if ((engine.actions.killSwitchEngaged ?? (() => isKillSwitchEngaged(engine.store)))()) return;
  // D150: an approved card a command run's session raised continues that run (not while the kill switch is engaged).
  held("relayed cards", () => continueRelayedCockpitRuns(engine.actions));
  // D183: a page start whose add to the live run gave no answer (or met a busy run lock) tries the join again when due
  // (not while the update hold or the kill switch is on). Never awaited: an add can take minutes on a loaded machine.
  for (const t of joinRetriesDue(engine.actions)) t.catch(() => undefined);
  // D304: a run Loomwright stopped for a changed setup gets its card, and goes on after the owner's approval. Never
  // awaited: reading a setup can take half a minute.
  held("setup cards", () => setupCardsDue({
    store: engine.store,
    now: engine.deps.now,
    mayStart: () => !(engine.actions.killSwitchEngaged ?? (() => isKillSwitchEngaged(engine.store)))() && !isUpdateHeld(engine.store.dataDir),
    ...setupLanesOf(engine),
  }))?.catch(() => undefined);
  await held("signals", () => startSignalActions(engine, saved));
}

/** The loomwright part's one due work. */
export const LOOMWRIGHT_DUE_WORK: DueWorkFn = cockpitDueWork;

/** The `loomwright` console part: the cockpit routes and one due work; no tools, handlers or subcommands. */
export const loomwrightPart: ConsolePart = Object.freeze({ ...emptyConsolePart("loomwright"), routes, dueWork: Object.freeze([LOOMWRIGHT_DUE_WORK]) });
