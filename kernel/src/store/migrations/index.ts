import { initial } from "./001_initial.js";
import { authProviders } from "./002_auth_providers.js";
import { sessionLoomwrightPath } from "./003_session_loomwright_path.js";
import { sessionLeaderStartedAt } from "./004_session_leader_started_at.js";
import { sessionKillIncompleteAt } from "./005_session_kill_incomplete_at.js";
import { budgetCapDetails } from "./006_budget_cap_details.js";
import { eventLoop } from "./007_event_loop.js";
import { eventsExplicitIdGuard } from "./008_events_explicit_id_guard.js";
import { capKeysProviderId } from "./009_cap_keys_provider_id.js";
import { sessionGroups } from "./010_session_groups.js";
import { phase2Tables } from "./011_phase_2_tables.js";
import { brainMessages } from "./012_brain_messages.js";
import { playbooks } from "./013_playbooks.js";
import { agentRegistry } from "./014_agents.js";
import { sessionCwd } from "./015_session_cwd.js";
import { sessionOutput } from "./016_session_output.js";
import { phase6Foundation } from "./017_phase_6_foundation.js";
import { connectorPermissionsSource } from "./018_connector_permissions_source.js";
import { connectorApp } from "./019_connector_app.js";
import { phase8Foundation } from "./020_phase_8_foundation.js";
import { playbookMergeRequirement } from "./021_playbook_merge_requirement.js";
import { threadContinuity } from "./022_thread_continuity.js";
import { playbookJobs } from "./023_playbook_jobs.js";
import { savedWorkspaces } from "./024_saved_workspaces.js";
import { playbookTargetRepo } from "./025_playbook_target_repo.js";
import { authProviderRejection } from "./026_auth_provider_rejection.js";
import { loomwrightCockpit } from "./027_loomwright_cockpit.js";
import { loomwrightModeReset } from "./028_loomwright_mode_reset.js";
import { archive } from "./029_archive.js";
import { automateRunQueue } from "./030_automate_run_queue.js";
import { projectCrew } from "./031_project_crew.js";
import { projectQuestionSettings } from "./032_project_question_settings.js";
import { laneRuns } from "./033_lane_runs.js";
import { eventsReadIndex } from "./034_events_read_index.js";
import { compactPlaybookMisses } from "./035_compact_playbook_misses.js";
import { questionAutoMode } from "./036_question_auto_mode.js";
import { playbookPrClaim } from "./037_playbook_pr_claim.js";
import { messagingGateway } from "./038_messaging_gateway.js";
import { approvalOwnerHold } from "./039_approval_owner_hold.js";
import { questionCapRemoved } from "./040_question_cap_removed.js";
import { standingAnswers } from "./041_standing_answers.js";
import { eventsByKindIndex } from "./042_events_by_kind_index.js";
import { automateRunStepSessionIndex } from "./043_automate_run_step_session_index.js";
import { requirementThreads } from "./044_requirement_threads.js";
import { sessionStartReason } from "./045_session_start_reason.js";
import { usageAlerts } from "./046_usage_alerts.js";
import { connectorPreviousApp } from "./047_connector_previous_app.js";
import { connectorAppPublic } from "./048_connector_app_public.js";
import { cardChecks } from "./049_card_checks.js";
import { cardHelpHolds } from "./050_card_help_holds.js";
import { requirementThreadDrafts } from "./051_requirement_thread_drafts.js";
import { mcpAccountAddress } from "./052_mcp_account_address.js";
import { emailDrafts } from "./053_email_drafts.js";
import { wrightAccess } from "./054_wright_access.js";
import { sessionOwnerPid } from "./055_session_owner_pid.js";
import { mcpConnectionSlot } from "./056_mcp_connection_slot.js";
import { browserTasks } from "./057_browser_tasks.js";
import { browserTaskChoices } from "./058_browser_task_choices.js";
import { browserTaskAsked } from "./059_browser_task_asked.js";
import { mcpFormerAddress } from "./060_mcp_former_address.js";
import { doingAsks } from "./061_doing_asks.js";
import { removedWorkspaces } from "./062_removed_workspaces.js";
import { tokenLimits } from "./063_token_limits.js";
import { pollWatches } from "./064_poll_watches.js";
import { yahooDrafts } from "./065_yahoo_drafts.js";
import { frameLibrary } from "./066_frame_library.js";
import { frameMakes } from "./067_frame_makes.js";
import type { Migration } from "./types.js";

export type { Migration } from "./types.js";

/** Every migration, in ascending version order. Append only; never edit a shipped one. */
export const migrations: readonly Migration[] = [
  initial,
  authProviders,
  sessionLoomwrightPath,
  sessionLeaderStartedAt,
  sessionKillIncompleteAt,
  budgetCapDetails,
  eventLoop,
  eventsExplicitIdGuard,
  capKeysProviderId,
  sessionGroups,
  phase2Tables,
  brainMessages,
  playbooks,
  agentRegistry,
  sessionCwd,
  sessionOutput,
  phase6Foundation,
  connectorPermissionsSource,
  connectorApp,
  phase8Foundation,
  playbookMergeRequirement,
  threadContinuity,
  playbookJobs,
  savedWorkspaces,
  playbookTargetRepo,
  authProviderRejection,
  loomwrightCockpit,
  loomwrightModeReset,
  archive,
  automateRunQueue,
  projectCrew,
  projectQuestionSettings,
  laneRuns,
  eventsReadIndex,
  compactPlaybookMisses,
  questionAutoMode,
  playbookPrClaim,
  messagingGateway,
  approvalOwnerHold,
  questionCapRemoved,
  standingAnswers,
  eventsByKindIndex,
  automateRunStepSessionIndex,
  requirementThreads,
  sessionStartReason,
  usageAlerts,
  connectorPreviousApp,
  connectorAppPublic,
  cardChecks,
  cardHelpHolds,
  requirementThreadDrafts,
  mcpAccountAddress,
  emailDrafts,
  wrightAccess,
  sessionOwnerPid,
  mcpConnectionSlot,
  browserTasks,
  browserTaskChoices,
  browserTaskAsked,
  mcpFormerAddress,
  doingAsks,
  removedWorkspaces,
  tokenLimits,
  pollWatches,
  yahooDrafts,
  frameLibrary,
  frameMakes,
];
