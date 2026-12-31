// The Loomwright screen's calls to the kernel (lc-3): typed calls over `StudioBridge.request` to lc-2's cockpit
// routes, and one hook that reads a route while it is on screen: every `POLL_MS` while something on it is running,
// every `IDLE_POLL_MS` otherwise (Loomwright changes on disk without Studio, so an idle page is never read only once). Screen-local, as `settings/WorkspacesSection.tsx` keeps its own reads; the shared store holds no
// cockpit resource (the kernel emits no cockpit feed event to refetch on).
//
// Writes are only the owner's routes: `POST …/refresh`, `PUT …/modes {action, mode}`, `POST …/actions/:action/start`.
// Nothing here decides policy: a mode, a start's outcome and single drain are the kernel's answers, shown as given.
import { useCallback, useEffect, useRef, useState } from "react";
import type {
  ApprovedSetupApproveBody, ApprovedSetupOpenResponse, ApprovedSetupResponse, ApprovedSetupTurnOffResponse,
  ItemRefreshResponse,
  AiRoutingResponse,
  DetectResponse,
  ApiRequest,
  LoomwrightActionMode,
  LoomwrightActionRunResponse,
  LoomwrightActionStartBody,
  LoomwrightActionStartResponse,
  LoomwrightAutomateRunsResponse,
  LoomwrightRunDetailResponse,
  LoomwrightPrReviewersResponse,
  LoomwrightRunMetricsResponse,
  LoomwrightModesResponse,
  LoomwrightDoingAskBody,
  LoomwrightDoingAskResponse,
  LoomwrightDoingAskStarted,
  LoomwrightDoingResponse,
  LoomwrightDoingStepResponse,
  LoomwrightOverviewResponse,
  LoomwrightCatchUpResponse,
  LoomwrightReadinessRunResponse,
  LoomwrightRefreshResponse,
  LoomwrightReportState,
  LoomwrightWorkspaceResponse,
  LaneAnswerBody,
  LaneAnswerResponse,
  LanePageResponse,
  LaneStopBody,
  LaneStopResponse,
  LaneContinueResponse,
  LaneGuardOffResponse,
  LaneNetworkRetryResponse,
  LaneRecheckResponse,
  LaneParallelBody,
  LaneParallelResponse,
  LaneDefaultBody,
  LaneDefaultResponse,
  LaneDefaultSaveResponse,
  ParallelResolveResponse,
  LaneTellBody,
  LaneTellResponse,
  LaneTellStatusResponse,
  LanesOverlapResponse,
  MachineWatchResponse,
  MergeOverlapPolicyBody,
  MergeOverlapPolicyResponse,
  MergeOverlapPolicySaveResponse,
  PrOverlapResponse,
  ManagerAnswersQuery,
  ManagerAnswersResponse,
  WorkspaceLanesResponse,
  PauseResponse,
  ProjectManagerResponse,
  ProjectQuestionSettingsBody,
  ProjectQuestionSettingsResponse,
  ReadyCheckResponse,
  ReadyPullResponse,
  PluginUpdateResponse,
  RunLimitResponse,
  LaneWatchdogAction,
  LaneWatchdogResponse,
  LaneWatchdogWriteResponse,
  RunQueueResponse,
  RunQueueWriteResponse,
  StatusBody,
  StudioBridge,
  WaveModeBody,
  WaveModeResponse,
  WaveModeSaveResponse,
  MergeModeBody,
  MergeModeResponse,
  MergeModeSaveResponse,
  CleanupModeBody,
  CleanupModeResponse,
  CleanupModeSaveResponse,
  AppendFilesResponse,
  AppendFilesSaveResponse,
  PathListBody,
  RiskPathsResponse,
  RiskPathsSaveResponse,
  AiRoutingSaveBody,
  AiRoutingGrantBody,
  AiRoutingWriteResponse,
  LaneLimitBody,
  LaneLimitResponse,
} from "../../api/contract";
import { type Read, type Reply, NOT_READ, nextRead, replyOf } from "../schedules/model";
import { useLastReads } from "./last-reads";

/** How often a read is repeated while something on it runs (ms). */
export const POLL_MS = 2000;

/**
 * How often a read is repeated while nothing on it runs (ms). Loomwright moves on without Studio (a coordinator wake
 * resumes a parked run, a lane parks, a Manager answers), so a page that read an idle moment still reads again.
 */
export const IDLE_POLL_MS = 15_000;

/** One call; a thrown IPC call is a `failed` reply, never a throw. */
export async function send<R>(api: StudioBridge, request: ApiRequest): Promise<Reply<R>> {
  try {
    return replyOf(await api.request<R>(request));
  } catch {
    return replyOf<R>(undefined);
  }
}

export const readOverview = (api: StudioBridge): Promise<Reply<LoomwrightOverviewResponse>> => send(api, { method: "GET", path: "/loomwright/overview" });

/** D286: how Loomwright is doing, over every saved project or one, from its stored reports. */
export const readDoing = (api: StudioBridge, project: number | null): Promise<Reply<LoomwrightDoingResponse>> =>
  send(api, { method: "GET", path: "/loomwright/doing", ...(project === null ? {} : { query: { workspace: String(project) } }) });

/** D292: the runs behind one step of one project. */
export const readDoingStep = (api: StudioBridge, project: number, step: string): Promise<Reply<LoomwrightDoingStepResponse>> => send(api, { method: "GET", path: "/loomwright/doing/step", query: { workspace: String(project), step } });

/** D287: what a press would send, the ask that is running, and the last answer. */
export const readDoingAsk = (api: StudioBridge, project: number | null): Promise<Reply<LoomwrightDoingAskResponse>> =>
  send(api, { method: "GET", path: "/loomwright/doing/ask", ...(project === null ? {} : { query: { workspace: String(project) } }) });
export const startDoingAsk = (api: StudioBridge, body: LoomwrightDoingAskBody): Promise<Reply<LoomwrightDoingAskStarted>> => send(api, { method: "POST", path: "/loomwright/doing/ask", body });
export const stopDoingAsk = (api: StudioBridge): Promise<Reply<LoomwrightDoingAskStarted>> => send(api, { method: "POST", path: "/loomwright/doing/ask/stop" });

export const readWorkspace = (api: StudioBridge, id: number): Promise<Reply<LoomwrightWorkspaceResponse>> =>
  send(api, { method: "GET", path: "/loomwright/workspaces/:id", params: { id } });

export const refreshWorkspace = (api: StudioBridge, id: number, reports?: readonly string[]): Promise<Reply<LoomwrightRefreshResponse>> =>
  send(api, { method: "POST", path: "/loomwright/workspaces/:id/refresh", params: { id }, body: reports === undefined ? {} : { reports } });

/** D193: whether this project's item list is read again by itself, and the owner's switch for it. */
export const readItemRefresh = (api: StudioBridge, id: number): Promise<Reply<ItemRefreshResponse>> => send(api, { method: "GET", path: "/loomwright/workspaces/:id/item-refresh", params: { id } });
export const setItemRefresh = (api: StudioBridge, id: number, on: boolean): Promise<Reply<ItemRefreshResponse>> => send(api, { method: "PUT", path: "/loomwright/workspaces/:id/item-refresh", params: { id }, body: { on } });

/** The owner's Catch up: adopt this install's unchanged pin scripts, then refresh every project on it. */
export const catchUpWorkspace = (api: StudioBridge, id: number): Promise<Reply<LoomwrightCatchUpResponse>> =>
  send(api, { method: "POST", path: "/loomwright/workspaces/:id/catch-up", params: { id } });

/** Run this workspace's readiness check again. The result is served on the next workspace read. */
export const checkReadiness = (api: StudioBridge, id: number): Promise<Reply<LoomwrightReadinessRunResponse>> =>
  send(api, { method: "POST", path: "/loomwright/workspaces/:id/readiness", params: { id } });

/** The only write a mode control makes. */
export const setMode = (api: StudioBridge, id: number, action: string, mode: LoomwrightActionMode): Promise<Reply<LoomwrightModesResponse>> =>
  send(api, { method: "PUT", path: "/loomwright/workspaces/:id/modes", params: { id }, body: { action, mode } });

export const startAction = (api: StudioBridge, id: number, action: string, body: LoomwrightActionStartBody): Promise<Reply<LoomwrightActionStartResponse>> =>
  send(api, { method: "POST", path: "/loomwright/workspaces/:id/actions/:action/start", params: { id, action }, body });

export const readActionRun = (api: StudioBridge, run: number): Promise<Reply<LoomwrightActionRunResponse>> =>
  send(api, { method: "GET", path: "/loomwright/action-runs/:id", params: { id: run } });

/** lc-6: one page of the workspace's `/automate` runs, newest first. */
export const readAutomateRuns = (api: StudioBridge, id: number, offset: number, limit: number, q = ""): Promise<Reply<LoomwrightAutomateRunsResponse>> =>
  send(api, { method: "GET", path: "/loomwright/workspaces/:id/automate-runs", params: { id }, query: { offset: String(offset), limit: String(limit), ...(q.trim() === "" ? {} : { q: q.trim() }) } });

/** lc-9: one run's details: its config, `## Current` block and Progress timeline. */
export const readRunDetail = (api: StudioBridge, id: number, runId: string): Promise<Reply<LoomwrightRunDetailResponse>> =>
  send(api, { method: "GET", path: "/loomwright/workspaces/:id/automate-runs/:run_id", params: { id, run_id: runId } });

/** D121: one run's speed figures, each with its source and window, or why there is none. */
export const readRunMetrics = (api: StudioBridge, id: number, runId: string): Promise<Reply<LoomwrightRunMetricsResponse>> =>
  send(api, { method: "GET", path: "/loomwright/workspaces/:id/automate-runs/:run_id/metrics", params: { id, run_id: runId } });

/** D294: what the two reviewers did on each of `prs` ("12,15"), from one report run. */
export const readPrReviewers = (api: StudioBridge, id: number, prs: string): Promise<Reply<LoomwrightPrReviewersResponse>> =>
  send(api, { method: "GET", path: "/loomwright/workspaces/:id/pr-reviewers", params: { id }, query: { prs } });

/** lq2: the project's Manager slot and where it stands. */
export const readManager = (api: StudioBridge, id: number): Promise<Reply<ProjectManagerResponse>> =>
  send(api, { method: "GET", path: "/loomwright/workspaces/:id/manager", params: { id } });

/** lq2: the owner makes `agent` the project's Manager (the kernel checks its charter). */
export const assignManager = (api: StudioBridge, id: number, agent: string): Promise<Reply<ProjectManagerResponse>> =>
  send(api, { method: "PUT", path: "/loomwright/workspaces/:id/manager", params: { id }, body: { agent } });

/** lq2: the owner's "Ask Wright again" (one offer, only while nothing is under way). */
export const offerManager = (api: StudioBridge, id: number): Promise<Reply<ProjectManagerResponse>> =>
  send(api, { method: "POST", path: "/loomwright/workspaces/:id/manager/offer", params: { id }, body: {} });

/** lq5: the owner empties the slot (`agent: null`) or puts any crew member in it; the kernel checks the charter. */
export const setManager = (api: StudioBridge, id: number, agent: string | null): Promise<Reply<ProjectManagerResponse>> =>
  send(api, { method: "PUT", path: "/loomwright/workspaces/:id/manager", params: { id }, body: { agent } });

/** lq3/lq5: the project's allowed question kinds, answer cap and the active catalog they are picked from. */
export const readQuestionSettings = (api: StudioBridge, id: number): Promise<Reply<ProjectQuestionSettingsResponse>> =>
  send(api, { method: "GET", path: "/loomwright/workspaces/:id/manager/questions", params: { id } });

/** lq3/lq5: the owner's save of both (owner route; the kernel refuses a human-only code and a session's write). */
export const saveQuestionSettings = (api: StudioBridge, id: number, body: ProjectQuestionSettingsBody): Promise<Reply<ProjectQuestionSettingsResponse>> =>
  send(api, { method: "PUT", path: "/loomwright/workspaces/:id/manager/questions", params: { id }, body });

/** D206: how long the project's Manager waits after "Help me decide" brings its help (owner route). */
export const saveHelpHoldMinutes = (api: StudioBridge, id: number, minutes: number): Promise<Reply<ProjectQuestionSettingsResponse>> =>
  send(api, { method: "PUT", path: "/loomwright/workspaces/:id/manager/help-hold", params: { id }, body: { minutes } });

/** D70: the one Studio-wide "Watch this machine" switch and where it stands. */
export const readMachineWatch = (api: StudioBridge): Promise<Reply<MachineWatchResponse>> => send(api, { method: "GET", path: "/loomwright/machine-watch" });

/** D70: the owner's switch (owner route): name a watcher, or null for off; naming asks Wright to draft the charter change the owner approves. */
export const setMachineWatch = (api: StudioBridge, watcher: string | null): Promise<Reply<MachineWatchResponse>> => send(api, { method: "PUT", path: "/loomwright/machine-watch", body: { watcher } });

/** lq3/lq5: the answers the project's Manager gave, newest first; `page` (D203) asks for some of them (100 without it). */
export const readManagerAnswers = (api: StudioBridge, id: number, page?: ManagerAnswersQuery): Promise<Reply<ManagerAnswersResponse>> =>
  send(api, { method: "GET", path: "/loomwright/workspaces/:id/manager/answers", params: { id }, ...(page === undefined ? {} : { query: { ...page } }) });

/** lq8 (D60): every kernel-started parallel run in this checkout, with its lanes, questions and usage. */
export const readLanes = (api: StudioBridge, id: number): Promise<Reply<WorkspaceLanesResponse>> =>
  send(api, { method: "GET", path: "/loomwright/workspaces/:id/lanes", params: { id } });

/** lq8 (D60): the owner answers one lane question with one of its own labels (Loomwright's `lane-answer`). */
export const answerLane = (api: StudioBridge, id: number, body: LaneAnswerBody): Promise<Reply<LaneAnswerResponse>> =>
  send(api, { method: "POST", path: "/loomwright/workspaces/:id/lanes/answer", params: { id }, body });

/** The Lanes page: one kernel-started parallel run, one block per lane. */
export const readLanePage = (api: StudioBridge, id: number, runId: string): Promise<Reply<LanePageResponse>> =>
  send(api, { method: "GET", path: "/loomwright/workspaces/:id/lanes/:run_id", params: { id, run_id: runId } });

/** D80: the Lanes page's overlap block for one run, from the kernel's slow cache. `fresh` is the owner's Refresh. */
export const readLanesOverlap = (api: StudioBridge, id: number, runId: string, fresh = false): Promise<Reply<LanesOverlapResponse>> =>
  send(api, { method: "GET", path: "/loomwright/workspaces/:id/merge-overlap", params: { id }, query: { run: runId, ...(fresh ? { fresh: "1" } : {}) } });

/** D80: one PR's merge-overlap check, for the merge approval card. */
export const readPrOverlap = (api: StudioBridge, repo: string, pr: number, fresh = false): Promise<Reply<PrOverlapResponse>> =>
  send(api, { method: "GET", path: "/loomwright/merge-overlap/pr", query: { repo, pr: String(pr), ...(fresh ? { fresh: "1" } : {}) } });

/** D80: the project's merge-overlap policy, as Loomwright reads it. */
export const readOverlapPolicy = (api: StudioBridge, id: number): Promise<Reply<MergeOverlapPolicyResponse>> => send(api, { method: "GET", path: "/loomwright/workspaces/:id/merge-overlap/policy", params: { id } });

/** D80: the owner's Save of the project's merge-overlap policy, through Loomwright's one writer. */
export const saveOverlapPolicy = (api: StudioBridge, id: number, body: MergeOverlapPolicyBody): Promise<Reply<MergeOverlapPolicySaveResponse>> =>
  send(api, { method: "PUT", path: "/loomwright/workspaces/:id/merge-overlap/policy", params: { id }, body });

/** D99: the project's wave PR switch as the active Loomwright answers it (`fresh`: read it again now). */
export const readWaveMode = (api: StudioBridge, id: number, fresh = false): Promise<Reply<WaveModeResponse>> =>
  send(api, { method: "GET", path: "/loomwright/workspaces/:id/wave-mode", params: { id }, query: fresh ? { fresh: "1" } : {} });

/** D99: the owner's switch, through Loomwright's cockpit action `automation-profile.set`. */
export const setWaveMode = (api: StudioBridge, id: number, body: WaveModeBody): Promise<Reply<WaveModeSaveResponse>> =>
  send(api, { method: "PUT", path: "/loomwright/workspaces/:id/wave-mode", params: { id }, body });

/** D147: which AI runs each step of the project's runs, as the active Loomwright answers it (`fresh`: read it again now). */
export const readAiRouting = (api: StudioBridge, id: number, fresh = false): Promise<Reply<AiRoutingResponse>> =>
  send(api, { method: "GET", path: "/loomwright/workspaces/:id/ai-routing", params: { id }, query: fresh ? { fresh: "1" } : {} });

/** D148: the owner's Save of a project's AI routing, and Allow or Remove of a provider (an Allow is held on a card). */
export const saveAiRouting = (api: StudioBridge, id: number, body: AiRoutingSaveBody): Promise<Reply<AiRoutingWriteResponse>> =>
  send(api, { method: "PUT", path: "/loomwright/workspaces/:id/ai-routing", params: { id }, body });

export const writeAiRoutingGrant = (api: StudioBridge, id: number, body: AiRoutingGrantBody): Promise<Reply<AiRoutingWriteResponse>> =>
  send(api, { method: "POST", path: "/loomwright/workspaces/:id/ai-routing/grants", params: { id }, body });

/** D143: what this Mac has (presence only); D147 reads its AI providers. */
export const readDetect = (api: StudioBridge): Promise<Reply<DetectResponse>> => send(api, { method: "GET", path: "/detect" });

/** D119: the project's merge setting, Loomwright's `merge` key. */
export const readMergeMode = (api: StudioBridge, id: number, fresh = false): Promise<Reply<MergeModeResponse>> =>
  send(api, { method: "GET", path: "/loomwright/workspaces/:id/merge-mode", params: { id }, query: fresh ? { fresh: "1" } : {} });

export const setMergeMode = (api: StudioBridge, id: number, body: MergeModeBody): Promise<Reply<MergeModeSaveResponse>> =>
  send(api, { method: "PUT", path: "/loomwright/workspaces/:id/merge-mode", params: { id }, body });

/** D151: the project's close-out cleanup setting, Loomwright's `cleanup` key. */
export const readCleanupMode = (api: StudioBridge, id: number, fresh = false): Promise<Reply<CleanupModeResponse>> =>
  send(api, { method: "GET", path: "/loomwright/workspaces/:id/cleanup-mode", params: { id }, query: fresh ? { fresh: "1" } : {} });
/** D151: the owner's Save of the cleanup setting, through Loomwright's `automation-profile.set`. */
export const setCleanupMode = (api: StudioBridge, id: number, body: CleanupModeBody): Promise<Reply<CleanupModeSaveResponse>> =>
  send(api, { method: "PUT", path: "/loomwright/workspaces/:id/cleanup-mode", params: { id }, body });
/** D172: the project's risk path list, Loomwright's owner-only `risk_paths` key. */
export const readRiskPaths = (api: StudioBridge, id: number, fresh = false): Promise<Reply<RiskPathsResponse>> =>
  send(api, { method: "GET", path: "/loomwright/workspaces/:id/risk-paths", params: { id }, query: fresh ? { fresh: "1" } : {} });
/** D172: the owner's Save of the risk path list, through Loomwright's `automation-profile.set`. */
export const setRiskPaths = (api: StudioBridge, id: number, body: PathListBody): Promise<Reply<RiskPathsSaveResponse>> =>
  send(api, { method: "PUT", path: "/loomwright/workspaces/:id/risk-paths", params: { id }, body });
/** D172: the project's append-only file list, Loomwright's owner-only `append_files` key. */
export const readAppendFiles = (api: StudioBridge, id: number, fresh = false): Promise<Reply<AppendFilesResponse>> =>
  send(api, { method: "GET", path: "/loomwright/workspaces/:id/append-files", params: { id }, query: fresh ? { fresh: "1" } : {} });
/** D172: the owner's Save of the append-only file list, through Loomwright's `automation-profile.set`. */
export const setAppendFiles = (api: StudioBridge, id: number, body: PathListBody): Promise<Reply<AppendFilesSaveResponse>> =>
  send(api, { method: "PUT", path: "/loomwright/workspaces/:id/append-files", params: { id }, body });

/** D175: the project's lanes-at-once default, Loomwright's owner-only `parallel` key, with the wave switch it applies under. */
export const readLaneDefault = (api: StudioBridge, id: number, fresh = false): Promise<Reply<LaneDefaultResponse>> =>
  send(api, { method: "GET", path: "/loomwright/workspaces/:id/lane-default", params: { id }, query: fresh ? { fresh: "1" } : {} });
/** D175: the owner's Save of the lanes-at-once default, through Loomwright's `automation-profile.set`. */
export const setLaneDefault = (api: StudioBridge, id: number, body: LaneDefaultBody): Promise<Reply<LaneDefaultSaveResponse>> =>
  send(api, { method: "PUT", path: "/loomwright/workspaces/:id/lane-default", params: { id }, body });
/** D175: the Start page's Parallel prefill, Loomwright's own `parallel-resolve` in the checkout. */
export const readParallelPrefill = (api: StudioBridge, id: number): Promise<Reply<ParallelResolveResponse>> =>
  send(api, { method: "GET", path: "/loomwright/workspaces/:id/parallel-resolve", params: { id } });

/** D119: the machine's lanes at once across all runs. */
export const readLaneLimit = (api: StudioBridge): Promise<Reply<LaneLimitResponse>> => send(api, { method: "GET", path: "/automate/lane-limit" });

export const setLaneLimit = (api: StudioBridge, body: LaneLimitBody): Promise<Reply<LaneLimitResponse>> => send(api, { method: "PUT", path: "/automate/lane-limit", body });

/** The owner's Stop on one lane (Loomwright's `lane-remove --stop` through the kernel's `stopLane`; never a kill). */
export const stopOneLane = (api: StudioBridge, id: number, body: LaneStopBody): Promise<Reply<LaneStopResponse>> =>
  send(api, { method: "POST", path: "/loomwright/workspaces/:id/lanes/stop", params: { id }, body });

/** D123: the owner's Continue on one stalled lane: one wake of the run's coordinator, through the kernel. */
export const continueOneLane = (api: StudioBridge, id: number, body: LaneStopBody): Promise<Reply<LaneContinueResponse>> =>
  send(api, { method: "POST", path: "/loomwright/workspaces/:id/lanes/continue", params: { id }, body });

/** D156: the owner's one-shot relaunch of one stalled lane with Loomwright's test-integrity guard off, through the kernel. */
export const relaunchGuardOff = (api: StudioBridge, id: number, body: LaneStopBody): Promise<Reply<LaneGuardOffResponse>> =>
  send(api, { method: "POST", path: "/loomwright/workspaces/:id/lanes/guard-off-relaunch", params: { id }, body });

/** D163: the owner's Retry of one lane parked because GitHub could not be reached, through the kernel. */
export const retryLaneNetwork = (api: StudioBridge, id: number, body: LaneStopBody): Promise<Reply<LaneNetworkRetryResponse>> =>
  send(api, { method: "POST", path: "/loomwright/workspaces/:id/lanes/network-retry", params: { id }, body });

/** D174: the owner's Re-check of one lane parked for the merge whose PR moved since it parked, through the kernel. */
export const recheckLanePr = (api: StudioBridge, id: number, body: LaneStopBody): Promise<Reply<LaneRecheckResponse>> =>
  send(api, { method: "POST", path: "/loomwright/workspaces/:id/lanes/recheck", params: { id }, body });

/** D175: the owner's Change of a live per-PR run's lanes at once, through Loomwright's `automate-lane-parallel`. */
export const changeLanesAtOnce = (api: StudioBridge, id: number, body: LaneParallelBody): Promise<Reply<LaneParallelResponse>> =>
  send(api, { method: "POST", path: "/loomwright/workspaces/:id/lanes/parallel", params: { id }, body });

/** The owner's note to one lane, through the kernel: Loomwright's `lane-launch --resume-run --owner-note-file` for a parked one, `lane-note` for a working one. */
export const tellOneLane = (api: StudioBridge, id: number, body: LaneTellBody): Promise<Reply<LaneTellResponse>> =>
  send(api, { method: "POST", path: "/loomwright/workspaces/:id/lanes/tell", params: { id }, body });

/** D116: where one note the app sent stands, by its client id: asked when a send's answer never arrived. A pure read. */
export const readTellStatus = (api: StudioBridge, id: number, note: string, query: { readonly parent_run_id: string; readonly lane: string }): Promise<Reply<LaneTellStatusResponse>> =>
  send(api, { method: "GET", path: "/loomwright/workspaces/:id/lanes/tell/:note", params: { id, note }, query });

/** D61: the project's Ready check (read only; GitHub's answer is cached up to five minutes). */
export const readReadyCheck = (api: StudioBridge, id: number): Promise<Reply<ReadyCheckResponse>> =>
  send(api, { method: "GET", path: "/loomwright/workspaces/:id/ready-check", params: { id } });

/** D62: the Update Loomwright panel's read: versions, the two commands, what blocks it, the current or last update. */
export const readPluginUpdate = (api: StudioBridge): Promise<Reply<PluginUpdateResponse>> => send(api, { method: "GET", path: "/loomwright/plugin-update" });

/** D66: the owner's unattended-update switch. */
export const setUnattendedUpdate = (api: StudioBridge, enabled: boolean): Promise<Reply<PluginUpdateResponse>> =>
  send(api, { method: "PUT", path: "/loomwright/plugin-update/unattended", body: { enabled } });

/** D62: the owner's Update Loomwright (sent only from the panel's confirm step). */
export const startPluginUpdate = (api: StudioBridge): Promise<Reply<PluginUpdateResponse>> => send(api, { method: "POST", path: "/loomwright/plugin-update" });

/** D93: the owner's Update when ready: hold new work, install at the first quiet point, then lift and resume. */
export const startUpdateHold = (api: StudioBridge): Promise<Reply<PluginUpdateResponse>> => send(api, { method: "POST", path: "/loomwright/plugin-update/hold" });

/** D93: the owner's Cancel of the hold: nothing installs, and the runs it stopped resume. */
export const cancelUpdateHold = (api: StudioBridge): Promise<Reply<PluginUpdateResponse>> => send(api, { method: "POST", path: "/loomwright/plugin-update/hold/cancel" });

/** D93: the owner's stop of one session that only waits, for the hold; its run resumes when the hold lifts. */
export const stopForUpdateHold = (api: StudioBridge, session: number): Promise<Reply<PluginUpdateResponse>> =>
  send(api, { method: "POST", path: "/loomwright/plugin-update/hold/stop", body: { session } });

/** D61: the owner's "Check again": asks GitHub now; writes nothing. */
export const recheckReady = (api: StudioBridge, id: number): Promise<Reply<ReadyCheckResponse>> =>
  send(api, { method: "POST", path: "/loomwright/workspaces/:id/ready-check", params: { id } });

/** D72: the owner's Pull: a guarded fast-forward of the checkout's base branch to GitHub's. */
export const pullReady = (api: StudioBridge, id: number): Promise<Reply<ReadyPullResponse>> =>
  send(api, { method: "POST", path: "/loomwright/workspaces/:id/ready-check/pull", params: { id } });

/** lq1/lq5: the run queue across every checkout (the page keeps its own checkout's rows). */
export const readRunQueue = (api: StudioBridge): Promise<Reply<RunQueueResponse>> => send(api, { method: "GET", path: "/automate/run-queue" });

/** lq1/lq5: the owner moves a queued run to `position` (1 runs next). */
export const moveQueuedRun = (api: StudioBridge, queueId: number, position: number): Promise<Reply<RunQueueWriteResponse>> =>
  send(api, { method: "POST", path: "/automate/run-queue/:queue_id/move", params: { queue_id: queueId }, body: { position } });

/** lq1/lq5: the owner takes a queued run out of the queue (`dequeued_by_owner`). */
export const removeQueuedRun = (api: StudioBridge, queueId: number): Promise<Reply<RunQueueWriteResponse>> =>
  send(api, { method: "POST", path: "/automate/run-queue/:queue_id/remove", params: { queue_id: queueId }, body: {} });

/** lq1/lq5: the owner's runs-at-once limit across checkouts; null is unset (one at a time). */
export const setRunLimit = (api: StudioBridge, runsAtOnce: number | null): Promise<Reply<RunLimitResponse>> =>
  send(api, { method: "PUT", path: "/automate/run-queue/limit", body: { runs_at_once: runsAtOnce } });

/** D87: the lane watchdog's setting and open waits. */
export const readLaneWatchdog = (api: StudioBridge): Promise<Reply<LaneWatchdogResponse>> => send(api, { method: "GET", path: "/automate/lane-watchdog" });

/** D87: the owner's lane watchdog setting; `null` goes back to the visible default. */
export const setLaneWatchdog = (api: StudioBridge, value: { readonly after_minutes: number; readonly action: LaneWatchdogAction } | null): Promise<Reply<LaneWatchdogWriteResponse>> =>
  send(api, { method: "PUT", path: "/automate/lane-watchdog", body: value === null ? { setting: null } : value });

/** D317: what is approved, what waits for a first yes, the press under way and the past approvals. Reads no setup. */
export const readApprovedSetup = (api: StudioBridge): Promise<Reply<ApprovedSetupResponse>> => send(api, { method: "GET", path: "/loomwright/approved-setup" });

/** D317: read one place, the shared part (null) first. Takes as long as Loomwright's read. */
export const openApprovedSetup = (api: StudioBridge, workspace: number | null): Promise<Reply<ApprovedSetupOpenResponse>> => send(api, { method: "POST", path: "/loomwright/approved-setup/open", body: { workspace_id: workspace } });

/** D317: the owner's one press, for exactly what is on the screen. */
export const approveApprovedSetup = (api: StudioBridge, places: ApprovedSetupApproveBody["places"]): Promise<Reply<ApprovedSetupResponse>> => send(api, { method: "POST", path: "/loomwright/approved-setup/approve", body: { places } });

/** D334: the owner's Turn off, for every project at once. Takes as long as Loomwright takes. */
export const turnOffApprovedSetup = (api: StudioBridge): Promise<Reply<ApprovedSetupTurnOffResponse>> => send(api, { method: "POST", path: "/loomwright/approved-setup/turn-off" });

/** Whether new work is paused (`GET /status`), for the queue's Pause all. */
export const readStatus = (api: StudioBridge): Promise<Reply<StatusBody>> => send(api, { method: "GET", path: "/status" });

/** The owner's Pause all / Unpause: the same routes the menu bar sends. */
export const setPaused = (api: StudioBridge, paused: boolean): Promise<Reply<PauseResponse>> => send(api, { method: "POST", path: paused ? "/pause" : "/unpause" });

/** Whether a row or a workspace read has something running that a later read will change. */
export function anyRunning(body: { readonly reports: readonly Pick<LoomwrightReportState, "running">[]; readonly readiness: { readonly running: boolean } }): boolean {
  return body.reports.some((r) => r.running) || body.readiness.running;
}

export interface PolledRead<R> {
  /** What is read (`settings-risk_paths:1`): also what an unsaved change over it is kept by. */
  readonly key: string;
  /** The newest answer and the newest good one (kept while a later one fails). */
  readonly read: Read<R>;
  /** Read again now. */
  readonly reload: () => void;
  /** Whether a read is in flight now. */
  readonly reading: boolean;
  /** When (epoch ms) the newest good answer landed: what a "Read at" stamp shows; undefined before the first. */
  readonly lastOkAt: number | undefined;
  /**
   * Which read the newest good answer came from: the value of `readsStarted()` when that read started (each read started
   * counts one up, from 1). Undefined before the first good answer. A read started before some moment (an accepted save)
   * has a number at most `readsStarted()` taken then; only a read started after it has a larger one.
   */
  readonly lastOkSeq: number | undefined;
  /** How many reads have started so far (stable; reads a ref, so it is current even before a pending re-read commits). */
  readonly readsStarted: () => number;
}

/**
 * How long to wait before the next read after `reply` landed: `pollMs` while the newest good body is `busy`, also
 * after a failed read (a slow or briefly unreachable kernel is read again soon, never left on a stale page) and after
 * a failed read with no good one yet; `idleMs` otherwise, a 4xx refusal included (an unknown run may be linked later).
 * Never "not again": a page on screen keeps reading, so a change on disk after an idle read still shows. Pure.
 */
export function nextReadIn<R>(reply: Reply<R>, lastOk: R | undefined, busy: (body: R) => boolean, pollMs: number, idleMs: number): number {
  if (reply.kind === "ok") return busy(reply.body) ? pollMs : idleMs;
  // A 4xx refusal (an unknown run, a bad request) mostly answers the same next time; a 5xx (the kernel still starting) may not.
  if (reply.kind === "refused" && reply.status < 500) return idleMs;
  return lastOk === undefined || busy(lastOk) ? pollMs : idleMs;
}

/** Whether the window is hidden now (minimised, another app's Space): no read is due then. */
function hidden(): boolean {
  return typeof document !== "undefined" && document.visibilityState === "hidden";
}

/**
 * Reads with `load` on mount and whenever `key` changes, then again after `nextReadIn` (`pollMs` while `busy`,
 * `idleMs` otherwise). One poll is in flight at a time: the next is scheduled only once a read landed. A read due
 * while the window is hidden waits until it is shown, then runs at once. A read that lands after `key` changed (or
 * after unmount) is dropped. `load` and `busy` are read when called, never captured. An empty `key` reads nothing
 * (the route is not on show). `reload` while a read is in flight starts a new one; the older answer is dropped, but only
 * once that re-read commits, so an answer can still land between the `reload()` call and that commit. `lastOkSeq` with
 * `readsStarted` tells such an answer (a read started earlier) from one started later.
 */
export function usePolledRead<R>(key: string, load: () => Promise<Reply<R>>, busy: (body: R) => boolean, pollMs: number, idleMs: number = IDLE_POLL_MS): PolledRead<R> {
  const [read, setRead] = useState<Read<R>>(NOT_READ);
  const [tick, setTick] = useState(0);
  const [reading, setReading] = useState(false);
  const [lastOkAt, setLastOkAt] = useState<number | undefined>(undefined);
  const latest = useRef({ load, busy });
  latest.current = { load, busy };
  const lastOk = useRef<R | undefined>(undefined);
  /** When the body on show was read. */
  const lastOkRead = useRef<number | undefined>(undefined);
  const [lastOkSeq, setLastOkSeq] = useState<number | undefined>(undefined);
  const started = useRef(0);
  const readsStarted = useCallback(() => started.current, []);
  const reload = useCallback(() => setTick((t) => t + 1), []);
  const kept = useLastReads();

  useEffect(() => {
    // Back on a tab: its last reading shows at once, marked as the earlier one, while the first read here runs.
    const before = key === "" ? undefined : kept?.recent<R>(key, Date.now());
    setRead(before === undefined ? NOT_READ : { latest: undefined, lastOk: before.body });
    setLastOkAt(before?.at);
    setLastOkSeq(undefined);
    lastOk.current = before?.body;
    lastOkRead.current = before?.at;
    if (kept === undefined) return undefined;
    const owner = latest;
    if (before !== undefined) kept.showing(owner, before.at);
    return () => kept.showing(owner, undefined);
  }, [key, kept]);

  useEffect(() => {
    if (key === "") return;
    let live = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let onShown: (() => void) | undefined;
    const due = (): void => {
      timer = undefined;
      if (!live) return;
      if (!hidden()) {
        setTick((t) => t + 1);
        return;
      }
      onShown = () => {
        if (hidden() || !live) return;
        document.removeEventListener("visibilitychange", onShown as () => void);
        onShown = undefined;
        setTick((t) => t + 1);
      };
      document.addEventListener("visibilitychange", onShown);
    };
    started.current += 1;
    const seq = started.current;
    setReading(true);
    void (async () => {
      const reply = await latest.current.load();
      if (!live) return;
      setReading(false);
      if (reply.kind !== "ok") {
        // What is on show was read earlier and could not be read again: it says so (D202), whether it was kept or read here.
        if (lastOkRead.current !== undefined) kept?.showing(latest, lastOkRead.current);
        kept?.failed(latest);
      } else {
        kept?.showing(latest, undefined);
        kept?.keep(key, reply.body, Date.now());
        lastOk.current = reply.body;
        lastOkRead.current = Date.now();
        setLastOkAt(lastOkRead.current);
        setLastOkSeq(seq);
      }
      setRead((prev) => nextRead(prev, reply));
      timer = setTimeout(due, nextReadIn(reply, lastOk.current, latest.current.busy, pollMs, idleMs));
    })();
    return () => {
      live = false;
      if (timer !== undefined) clearTimeout(timer);
      if (onShown !== undefined) document.removeEventListener("visibilitychange", onShown);
    };
  }, [key, tick, pollMs, idleMs, kept]);

  return { key, read, reload, reading, lastOkAt, lastOkSeq, readsStarted };
}
