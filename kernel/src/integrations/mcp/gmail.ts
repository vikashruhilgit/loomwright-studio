// The Gmail connector's definition (D212, D214): Google's hosted MCP server,
// reached with the owner's own client, and the kernel's email actions over it.
//
// Agents never get Google's tools. `planEmailActions` turns the server's list
// into the kernel's own actions (`email_search`, `email_read`, `email_draft`,
// `email_send`), each kept only when the server lists every tool it is carried out with, and
// those are what the row stores and what the owner ticks. Anything else the
// server offers (labels, trash, filters, forwarding) is not in
// `EMAIL_ACTIONS`, so no tick, setting or agent can reach it. The tools a
// session calls are `../email/tools.ts`; Google's calls and answer shapes are
// `../email/gmail.ts`.
//
// Data only: the address, the permissions, what a client ID looks like and the
// owner's words for each tick. The names, scopes and shapes were read from
// Google's tool pages on 2026-12-25; that Google grants the two narrow scopes is
// NEEDS VERIFICATION (`docs/OPEN_QUESTIONS.md`, D212).
//
// Imports: types only. `trackers.ts` and `tools.ts` import this file, so it must
// import no value from either.
import type { McpStoredTool } from "./rows.js";
import type { McpPlan } from "./tools.js";
import type { McpCapabilityDefinition } from "./trackers.js";

/** Google's hosted Gmail MCP server (Streamable HTTP). */
export const GMAIL_MCP_URL = "https://gmailmcp.googleapis.com/mcp/v1";

/** What a first sign-in asks for: who signed in, reading, and drafts. Neither can send: Google refuses a send under them. */
export const GMAIL_SCOPES: readonly string[] = Object.freeze([
  "openid",
  "email",
  "https://www.googleapis.com/auth/gmail.messages.readonly",
  "https://www.googleapis.com/auth/gmail.drafts",
]);

/** The permissions the actions need, by the tick each is for. Google lets the owner untick one on its page, and Studio does not connect halfway. */
export const GMAIL_PERMISSIONS: readonly { readonly id: string; readonly scope: string }[] = Object.freeze([
  Object.freeze({ id: "read", scope: "https://www.googleapis.com/auth/gmail.messages.readonly" }),
  Object.freeze({ id: "draft", scope: "https://www.googleapis.com/auth/gmail.drafts" }),
]);

/**
 * Permissions asked for only once the owner wants what they allow (D212, D220): sending, when "Send email" is first
 * ticked. An installed app can't add one to a sign-in it has, so that is a new sign-in for all of them.
 *
 * Sending a draft needs `gmail.compose`: Google's page for it doesn't accept `gmail.send`, which Studio asked for until
 * D251. `gmail.drafts` stays in the first sign-in, for a mailbox that never sends.
 */
export const GMAIL_OPTIONAL_PERMISSIONS: readonly { readonly id: string; readonly scope: string; readonly tool: string }[] = Object.freeze([
  Object.freeze({ id: "send", scope: "https://www.googleapis.com/auth/gmail.compose", tool: "email_send" }),
]);

/** Where Google is told to end a sign-in: a POST with the token (its OAuth guide for installed apps, "Revoking a token"). */
export const GOOGLE_REVOKE_URL = "https://oauth2.googleapis.com/revoke";

/** A Google client's ID. */
export const GOOGLE_CLIENT_ID = /^[0-9]{6,20}-[a-z0-9]{16,64}\.apps\.googleusercontent\.com$/;

/** One thing the kernel does with email: the key of a grant, and the session's tool for it. */
export interface EmailAction {
  readonly action: string;
  /** The kernel tool's name, without the `mcp__kernel__` prefix. */
  readonly tool: string;
  readonly read_only: boolean;
  /** Google's tools it is carried out with: all of them must be listed. */
  readonly needs: readonly string[];
}

/** Every email action, closed in code. */
export const EMAIL_ACTIONS: readonly EmailAction[] = Object.freeze([
  Object.freeze({ action: "email_search", tool: "kernel_email_search", read_only: true, needs: Object.freeze(["search_threads"]) }),
  Object.freeze({ action: "email_read", tool: "kernel_email_read", read_only: true, needs: Object.freeze(["get_thread", "get_message"]) }),
  Object.freeze({ action: "email_draft", tool: "kernel_email_draft", read_only: false, needs: Object.freeze(["create_draft", "update_draft", "get_draft"]) }),
  Object.freeze({ action: "email_send", tool: "kernel_email_send", read_only: false, needs: Object.freeze(["send_message", "get_draft"]) }),
]);

/** The ticks, in the owner's words. */
export const EMAIL_CAPABILITIES: readonly McpCapabilityDefinition[] = Object.freeze([
  Object.freeze({ id: "read", label: "Search and read email", changes: false, tools: Object.freeze(["email_search", "email_read"]) }),
  Object.freeze({ id: "draft", label: "Write drafts", changes: true, tools: Object.freeze(["email_draft"]) }),
  Object.freeze({ id: "send", label: "Send email", changes: true, tools: Object.freeze(["email_send"]) }),
]);

/**
 * The email actions Google's raw `tools/list` entries can carry out. Google's
 * own tools are left out on purpose, so they are not counted as dropped; an
 * action the server cannot carry out is (`unnamed`, by the action's name).
 * `optional` are the ids of the optional permissions this sign-in has: an
 * action that needs another one is left out, and is not a drop either.
 */
export function planEmailActions(raw: readonly unknown[], optional: readonly string[] = []): McpPlan {
  const listed = new Set(raw.map((t) => (typeof t === "object" && t !== null ? (t as { name?: unknown }).name : undefined)));
  const notAllowed = GMAIL_OPTIONAL_PERMISSIONS.filter((p) => !optional.includes(p.id)).map((p) => p.tool);
  const wanted = EMAIL_ACTIONS.filter((a) => !notAllowed.includes(a.action));
  const missing = wanted.filter((a) => !a.needs.every((n) => listed.has(n)));
  const kept: McpStoredTool[] = wanted.filter((a) => !missing.includes(a)).map((a) => {
    const permission = GMAIL_OPTIONAL_PERMISSIONS.find((p) => p.tool === a.action)?.scope;
    return { name: a.action, proxy: a.tool, read_only: a.read_only, description: "", schema: "{}", ...(permission === undefined ? {} : { permission }) };
  });
  return { kept, dropped: { unnamed: missing.length, too_long: 0, collision: 0, bad_schema: 0 }, dropped_names: missing.map((a) => a.action) };
}
