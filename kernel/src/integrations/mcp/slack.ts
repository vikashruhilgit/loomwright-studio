// The Slack connector's definition (phase 9, D75): Slack's own hosted MCP
// server, reached through the owner's own Slack app.
//
// Slack's authorization server offers no dynamic client registration (probed
// 2026-12-11: its `/.well-known/oauth-authorization-server` has no
// `registration_endpoint`), so D38's connect cannot register a client for it.
// Instead the owner creates one internal Slack app, once, from the manifest
// below (Integrations opens Slack's documented create-from-manifest link), and
// gives Studio the app's client ID (and its client secret only when Slack
// refuses the PKCE public client). The connect is then D38's window with that
// client and the one redirect the manifest registers, on a fixed loopback port.
//
// Everything here is data: the address, the user scopes the manifest asks for,
// the port, and the tools in the owner's words. Which agent may call which
// tool is the owner's per-tool grant (`connectors.slack`), never this file's.
//
// Tool names are Slack's own, from its server's tool list, and are matched
// exactly against the connection's stored list; a name the server does not
// list is never answered. NEEDS VERIFICATION against the owner's live
// `tools/list` (D75's live case).
//
// Imports: types only. `trackers.ts` imports this file, so it must import no
// value from there.
import type { McpCapabilityDefinition } from "./trackers.js";

/** Slack's hosted MCP server (Streamable HTTP). */
export const SLACK_MCP_URL = "https://mcp.slack.com/mcp";

/**
 * The loopback port the connect's listener binds for Slack. Fixed, because
 * the Slack app registers one exact redirect; a port in use is `listener_failed`.
 */
export const SLACK_CALLBACK_PORT = 47253;

/** The one redirect the owner's Slack app registers. `localhost`, which Slack treats as a desktop redirect once the app opts into PKCE; the listener still binds `127.0.0.1` only. */
export const SLACK_REDIRECT_URI = `http://localhost:${SLACK_CALLBACK_PORT}/callback`;

/**
 * The user-token scopes the manifest asks for and the connect requests (D75's
 * first scope, option b: read, search and post). Each is a Slack scope its MCP
 * server documents for a read, search or send tool.
 */
export const SLACK_USER_SCOPES: readonly string[] = Object.freeze([
  "channels:history",
  "groups:history",
  "im:history",
  "mpim:history",
  "channels:read",
  "groups:read",
  "im:read",
  "mpim:read",
  "search:read.public",
  "search:read.private",
  "search:read.im",
  "search:read.mpim",
  "search:read.users",
  "users:read",
  "reactions:read",
  "chat:write",
]);

/** The scope string a connect asks for. */
export const SLACK_SCOPE = SLACK_USER_SCOPES.join(",");

/** The app manifest Studio pre-fills on Slack's create-from-manifest page: an internal app, user scopes only, PKCE, the one redirect. No bot, no events, no secret leaves Slack here. */
export function slackAppManifest(): Record<string, unknown> {
  return {
    display_information: {
      name: "Wright",
      description: "Wright, powered by Claude: reads and (with your approval) posts in Slack for Loomwright Studio.",
    },
    oauth_config: {
      redirect_urls: [SLACK_REDIRECT_URI],
      scopes: { user: [...SLACK_USER_SCOPES] },
      pkce_enabled: true,
    },
    settings: {
      org_deploy_enabled: false,
      socket_mode_enabled: false,
      token_rotation_enabled: false,
    },
  };
}

/** Slack's documented link that opens its create-app flow with the manifest filled in. */
export function slackCreateAppUrl(): string {
  return `https://api.slack.com/apps?new_app=1&manifest_json=${encodeURIComponent(JSON.stringify(slackAppManifest()))}`;
}

/** A Slack app's client ID: digits, a dot, digits. */
export const SLACK_CLIENT_ID = /^[0-9]{1,20}\.[0-9]{1,20}$/;

/** A Slack app's client secret: hex. */
export const SLACK_CLIENT_SECRET = /^[0-9a-f]{16,64}$/i;

const capability = (id: string, label: string, changes: boolean, tools: readonly string[]): McpCapabilityDefinition =>
  Object.freeze({ id, label, changes, tools: Object.freeze([...tools]) });

/**
 * Slack's tools in the owner's words. A tool is in at most one capability.
 * `changes` is true for every one that posts, writes or deletes: its tools are
 * `kernel_mcp_w_slack_…` unless the server marks them read-only, so a call is
 * held at the approval gate (D38's `mcp_write` rail).
 */
export const SLACK_CAPABILITIES: readonly McpCapabilityDefinition[] = Object.freeze([
  capability("read", "Read channels, threads and people", false, [
    "slack_read_channel",
    "slack_read_thread",
    "slack_list_user_channels",
    "slack_list_channel_members",
    "slack_read_user_profile",
    "slack_get_reactions",
  ]),
  capability("search", "Search messages, channels and people", false, [
    "slack_search_public",
    "slack_search_public_and_private",
    "slack_search_channels",
    "slack_search_users",
  ]),
  capability("post", "Post messages (each post waits for your approval)", true, [
    "slack_send_message",
    "slack_schedule_message",
    "slack_send_message_draft",
    "slack_add_reaction",
  ]),
]);
