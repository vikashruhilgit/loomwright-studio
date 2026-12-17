// The Slack connector's definition (phase 9, D75 as amended by D76): Slack's
// own hosted MCP server, reached through one Slack app whose client ID the
// build carries, so the owner connects in one click, as with Claude's own
// connector.
//
// Slack's authorization server offers no dynamic client registration (probed
// 2026-12-11: its `/.well-known/oauth-authorization-server` has no
// `registration_endpoint`), so D38's connect cannot register a client for it.
// The client is the "Wright" app, made once from `slackAppManifest()`. Its
// client ID is a build value (`STUDIO_SLACK_CLIENT_ID` when `scripts/build.mjs`
// runs, written into the build's `build-config.json`), never a line in this
// public repository: it names the workspace the app lives in. A PKCE client ID
// is not a secret (the token exchange needs the verifier). A build without one
// refuses a Slack connect with `client_unavailable`; nothing is ever typed.
// With the variable unset, a personal build reads the owner's build values file
// (`~/.config/loomwright-studio/build.json`), and `service install` carries an
// installed ID into a new build that has none (D134).
//
// Everything here is data: the address, the user scopes the manifest asks for,
// the port, the tools in the owner's words and the pinned write list. Which
// agent may call which tool is the owner's per-tool grant (`connectors.slack`),
// never this file's.
//
// Tool names are Slack's own, from its server's tool list, and are matched
// exactly against the connection's stored list; a name the server does not
// list is never answered. NEEDS VERIFICATION against the owner's live
// `tools/list` (D75's live case).
//
// Imports: node:fs and types only. `trackers.ts` and `tools.ts` import this
// file, so it must import no value from either.
import { readFileSync } from "node:fs";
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
 * The user-token scopes the manifest asks for and the connect requests (D76,
 * full access): search, read and write across channels, DMs, canvases, lists,
 * files, reactions and profiles. NEEDS VERIFICATION: which scope each of
 * Slack's MCP tools needs is checked in the live case; a missing one is added
 * then, not guessed.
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
  "search:read.files",
  "search:read.users",
  "users:read",
  "users:read.email",
  "users.profile:read",
  "reactions:read",
  "reactions:write",
  "chat:write",
  "im:write",
  "mpim:write",
  "canvases:read",
  "canvases:write",
  "lists:read",
  "lists:write",
  "files:read",
  "files:write",
  "emoji:read",
]);

/** The scope string a connect asks for. */
export const SLACK_SCOPE = SLACK_USER_SCOPES.join(",");

/** The "Wright" app's manifest: an internal app, user scopes only, PKCE, the one redirect, and Slack's MCP server turned on. No bot, no events, no secret. */
export function slackAppManifest(): Record<string, unknown> {
  return {
    display_information: {
      name: "Wright",
      description: "Wright, powered by Claude: searches and reads Slack, and posts only with your approval, for Loomwright Studio.",
    },
    oauth_config: {
      redirect_urls: [SLACK_REDIRECT_URI],
      scopes: { user: [...SLACK_USER_SCOPES] },
      pkce_enabled: true,
    },
    settings: {
      org_deploy_enabled: false,
      socket_mode_enabled: false,
      is_mcp_enabled: true,
      token_rotation_enabled: false,
    },
  };
}

/** A Slack app's client ID: digits, a dot, digits. */
export const SLACK_CLIENT_ID = /^[0-9]{1,20}\.[0-9]{1,20}$/;

/** The build's config file, at the build's root (`dist/build-config.json`); absent in a build made without one, and in tests. */
const BUILD_CONFIG_URL = new URL("../../build-config.json", import.meta.url);

/**
 * The client ID of the Slack app this build carries, or `undefined` when the
 * build carries none (or its file is unreadable, or the value is not in Slack's
 * shape). Read at each connect; never logged.
 */
export function slackBuildClientId(read: (url: URL) => string = (url) => readFileSync(url, "utf8")): string | undefined {
  try {
    const parsed: unknown = JSON.parse(read(BUILD_CONFIG_URL));
    const id = typeof parsed === "object" && parsed !== null ? (parsed as Record<string, unknown>)["slack_client_id"] : undefined;
    return typeof id === "string" && SLACK_CLIENT_ID.test(id) ? id : undefined;
  } catch {
    return undefined;
  }
}

const capability = (id: string, label: string, changes: boolean, tools: readonly string[]): McpCapabilityDefinition =>
  Object.freeze({ id, label, changes, tools: Object.freeze([...tools]) });

/**
 * Slack's tools that change something (D76): sent, scheduled or drafted
 * messages, reactions, conversations, canvases, lists and uploads. Each is a
 * `kernel_mcp_w_slack_…` proxy whatever the server's `readOnlyHint` says
 * (`tools.ts`), so every call is held at the approval gate.
 */
export const SLACK_WRITE_TOOLS: ReadonlySet<string> = new Set([
    "slack_send_message",
    "slack_schedule_message",
    "slack_send_message_draft",
    "slack_add_reaction",
    "slack_create_conversation",
    "slack_create_canvas",
    "slack_update_canvas",
    "slack_create_list",
    "slack_update_list",
    "slack_add_list_record",
    "slack_update_list_record",
    "slack_add_list_comment",
    "slack_update_list_comment",
    "slack_get_file_upload_url",
  "slack_complete_file_upload",
]);

/**
 * Slack's tools in the owner's words. A tool is in at most one capability.
 * `changes` is true for every one that posts, writes or uploads: those tools
 * are all on `SLACK_WRITE_TOOLS`, so a call is held at the approval gate
 * (D38's `mcp_write` rail).
 */
export const SLACK_CAPABILITIES: readonly McpCapabilityDefinition[] = Object.freeze([
  capability("read", "Read channels, threads, canvases, lists, files and people", false, [
    "slack_read_channel",
    "slack_read_thread",
    "slack_list_user_channels",
    "slack_list_channel_members",
    "slack_read_user_profile",
    "slack_get_reactions",
    "slack_read_canvas",
    "slack_read_list",
    "slack_read_list_comments",
    "slack_read_file",
  ]),
  capability("search", "Search messages, channels, people and emoji", false, [
    "slack_search_public",
    "slack_search_public_and_private",
    "slack_search_channels",
    "slack_search_users",
    "slack_search_emojis",
  ]),
  capability("post", "Send, schedule and draft messages, and react (each waits for your approval)", true, [
    "slack_send_message",
    "slack_schedule_message",
    "slack_send_message_draft",
    "slack_add_reaction",
    "slack_create_conversation",
  ]),
  capability("write", "Create and change canvases, lists and files (each waits for your approval)", true, [
    "slack_create_canvas",
    "slack_update_canvas",
    "slack_create_list",
    "slack_update_list",
    "slack_add_list_record",
    "slack_update_list_record",
    "slack_add_list_comment",
    "slack_update_list_comment",
    "slack_get_file_upload_url",
    "slack_complete_file_upload",
  ]),
]);
