// The `integrations` feature (phase 6): connectors to outside services,
// GitHub first. One contribution built from one part per sub-file, so each
// phase 6 item edits only the sub-file it owns: item 03 `github/connector.ts`
// and `github/routes.ts`, item 06 `github/tools.ts`, item 07 `drafts.ts`.
// A part is empty until its item fills it in. Item 03 filled the GitHub
// parts: `github-connector` contributes the `studio connectors` subcommand
// and the token's expiry check (due work), and `github-routes` the four
// `/connectors` routes. Item 06 filled `github-tools`: the four read-only
// `kernel_github_pr_*` tools. Item 07 filled `drafts`: the `GET /drafts` and
// `GET /drafts/:id` routes, and `recordDraftOutput` for the session gate.
// `github-app-routes` (D36) holds the GitHub App connect's owner routes under
// `/connectors/github/app/`: setup and cancel, plus the three token-free browser
// routes served by `github/app-setup.ts`; `github/app-port.ts` is the App port
// (stores the App's credentials, records the installation, mints installation
// tokens through `github/app-token.ts`), built by the App tokens item.
// Phase 8 adds three parts. `mcp` (item 06: MCP connectors with OAuth 2.1, D38) is
// filled: `mcp/connector.ts` builds it (the three `/connectors/mcp/:kind/…` owner
// routes and the token renewal), with its session tools in `mcp/tools.ts`.
// `email` (D220) is the due work that sends an email once the owner said yes (`email/send.ts`).
// `repo-policy` (item 08: the per-repo merge policy, D40) is filled: `github/repo-policy-routes.ts`
// builds it (the three `/repos/policy` owner routes, and no agent tool), over
// `github/repo-policy.ts` (detect, propose, `policyMet`).
// Integrations are optional (invariant 5): Studio works with none connected.
// Mechanism only (invariant 1). `startKernel` and `runCli` merge it through
// `SHIPPED_CONTRIBUTIONS` (`../features/index.ts`), ninth, after
// `console`, before phase 7's `gui`.
//
// The `studio` CLI loads it, so it imports only types, the feature seam, the
// console's part merge and its own parts: never the Agent SDK, the session
// manager or `kernel.ts` (`kernel/test/feature-seams.test.ts` pins the
// registry's module graph).
import { consoleContributionOf } from "../console/index.js";
import type { FeatureContribution } from "../features/contribution.js";
import { draftsPart } from "./drafts.js";
import { githubAppRoutesPart } from "./github/app-routes.js";
import { githubConnectorPart } from "./github/connector.js";
import { githubRoutesPart } from "./github/routes.js";
import { githubToolsPart } from "./github/tools.js";
import { repoPolicyPart } from "./github/repo-policy-routes.js";
import { emailPart } from "./email/send.js";
import { yahooPart } from "./email/yahoo/routes.js";
import { mcpPart } from "./mcp/connector.js";
import type { IntegrationsPart } from "./types.js";

/** The contribution's name. */
export const INTEGRATIONS_NAME = "integrations";

/**
 * Every part, in merge order: tools, routes, subcommands and due work keep this order.
 * `githubAppRoutesPart` stays last (`integrations-github-app-contract.test.ts` pins it).
 */
export const INTEGRATIONS_PARTS: readonly IntegrationsPart[] = Object.freeze([githubConnectorPart, githubRoutesPart, githubToolsPart, draftsPart, mcpPart, emailPart, yahooPart, repoPolicyPart, githubAppRoutesPart]);

/**
 * The contribution `parts` make: `name` always, and only the non-empty keys
 * beside it. The console's merge, reused as it is (one merge for both
 * features' parts): it throws `ContributionConflictError` naming both parts
 * when two claim one handler kind, and leaves tool, route and subcommand
 * collisions to `mergeContributions`.
 */
export function integrationsContributionOf(parts: readonly IntegrationsPart[]): FeatureContribution {
  return Object.freeze({ ...consoleContributionOf(parts), name: INTEGRATIONS_NAME });
}

/** The shipped contribution: `INTEGRATIONS_PARTS` merged at module load (the github parts are filled and claim no handler kind, so it does not throw). */
export const integrationsContribution: FeatureContribution = integrationsContributionOf(INTEGRATIONS_PARTS);

export { draftsPart, getDraft, listDrafts, recordDraftOutput } from "./drafts.js";
export { CONNECTORS_HELP, CONNECTORS_SUBCOMMAND, connectorsSubcommand } from "./cli.js";
export { githubAppPort } from "./github/app-port.js";
export { createGitHubAppPort } from "./github/app-port.js";
export type { GitHubAppPortDeps } from "./github/app-port.js";
export type { GitHubAppTokens } from "./github/app-token.js";
export { githubAppRoutes, githubAppRoutesPart } from "./github/app-routes.js";
export { GITHUB_KEYCHAIN_SERVICE, createGitHubClient } from "./github/client.js";
export {
  GITHUB_EXPIRY_NOTICE_DAYS,
  GITHUB_TOKEN_REFUSALS,
  checkGitHubAppMint,
  checkGitHubExpiry,
  connectorView,
  createGitHubConnector,
  githubConnectorPart,
  githubConnectorRow,
  listConnectors,
} from "./github/connector.js";
export type { ConnectorErrorCode, ConnectorOutcome, ConnectorView, GitHubConnector, GitHubConnectorDeps, GitHubTokenRefusal } from "./github/connector.js";
export {
  MERGE_APPROVAL_ACTION,
  POLICY_NOT_MET_REASONS,
  REPO_POLICY_CHOICES,
  REPO_POLICY_KINDS,
  REPO_POLICY_ROW_KINDS,
  REPO_PROTECTIONS,
  detectRepoPolicy,
  getRepoPolicy,
  loomwrightMergeFlags,
  policyMet,
  proposeRepoPolicy,
} from "./github/repo-policy.js";
export type {
  PolicyMet,
  PolicyMetDeps,
  PolicyNotMetReason,
  RepoDetection,
  RepoPolicyChoice,
  RepoPolicyDeps,
  RepoPolicyKind,
  RepoPolicyProposal,
  RepoPolicyRowKind,
  RepoPolicyView,
  RepoProtection,
} from "./github/repo-policy.js";
export { repoPolicyPart, repoPolicyRoutes } from "./github/repo-policy-routes.js";
export { githubRoutes, githubRoutesPart } from "./github/routes.js";
export { GITHUB_PR_DIFF_DEFAULT_MAX_BYTES, GITHUB_TOOL_REFUSALS, createGitHubTools, githubToolsPart } from "./github/tools.js";
export type { GitHubToolRefusal, GitHubToolsDeps } from "./github/tools.js";
export { MCP_SERVERS, createMcpConnector, listMcpConnections, mcpConnector, mcpConnectorGate, mcpPart } from "./mcp/connector.js";
export type { McpConnector, McpConnectionView, McpGate, McpServerDefinition } from "./mcp/connector.js";
export { mcpProxyTools } from "./mcp/tools.js";
export type { McpProxyTool, McpToolGrants } from "./mcp/tools.js";
export { toolsForConnectors } from "./tool-filter.js";
export { CONNECTOR_KINDS, CONNECTOR_METHODS, CONNECTOR_PERMISSIONS_SOURCES, CONNECTOR_STATUSES, GITHUB_APP_SETUP_REFUSALS } from "./types.js";
export type {
  ConnectorKind,
  ConnectorMethod,
  ConnectorPermissionsSource,
  ConnectorRow,
  ConnectorStatus,
  DraftOutputRow,
  GitHubAppConversion,
  GitHubAppPort,
  GitHubAppPortError,
  GitHubAppPortResult,
  GitHubAppSetupRefusal,
  GitHubBranchProtection,
  GitHubCiState,
  GitHubClient,
  GitHubFailure,
  GitHubPull,
  GitHubPullComment,
  GitHubPullDiff,
  GitHubPullFile,
  GitHubPullFilters,
  GitHubPullMergeState,
  GitHubPullSummary,
  GitHubRateLimit,
  GitHubRepo,
  GitHubRepoInfo,
  GitHubRepoPolicyReads,
  GitHubResponse,
  GitHubTokenInfo,
  IntegrationsPart,
  PollSpec,
  SourceItem,
} from "./types.js";
