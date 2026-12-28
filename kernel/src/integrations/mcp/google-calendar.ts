// The Google Calendar connector's definition (D265): Google's hosted MCP server, reached with the owner's own client, and
// the kernel's two calendar actions over it. As with email (`gmail.ts`, D214), agents never get Google's tools: the row
// stores `calendar_list` and `calendar_read`, and what Google lists beside them (creating, changing, answering and
// deleting events) is in no tick, setting or agent's reach. The permission asked for can't write either.
//
// The tools a session calls are `../calendar/tools.ts`; Google's calls and answer shapes are `../calendar/google.ts`.
//
// Data only. Read from Google's pages on 2026-12-28 (the setup guide, updated 2026-12-18; the tool pages, updated
// 2026-11-24). What only a real account can show is in `docs/OPEN_QUESTIONS.md` (D265).
//
// Imports: types only, as `gmail.ts`.
import type { McpStoredTool } from "./rows.js";
import type { McpPlan } from "./tools.js";
import type { McpCapabilityDefinition } from "./trackers.js";

/** Google's hosted Calendar MCP server (Streamable HTTP). */
export const GOOGLE_CALENDAR_MCP_URL = "https://calendarmcp.googleapis.com/mcp/v1";

/** "View events on all your calendars": the narrowest permission both of Google's reading tools accept. It can't list the calendars or change anything. */
const EVENTS_READ = "https://www.googleapis.com/auth/calendar.events.readonly";

/** What a sign-in asks for: who signed in, and reading events. */
export const GOOGLE_CALENDAR_SCOPES: readonly string[] = Object.freeze(["openid", "email", EVENTS_READ]);

/** The permission the actions need. Google lets the owner untick it on its page, and Studio does not connect without it. */
export const GOOGLE_CALENDAR_PERMISSIONS: readonly { readonly id: string; readonly scope: string }[] = Object.freeze([Object.freeze({ id: "read", scope: EVENTS_READ })]);

/**
 * The Google project a client belongs to: the number its ID starts with. Google ends sign-ins by project: "Revocation
 * removes all OAuth 2.0 scopes previously granted to a project" (its OAuth guide for installed apps, updated 2026-12-10).
 */
export const googleProjectOf = (clientId: string): string => clientId.split("-", 1)[0] as string;

/** One thing the kernel does with the calendar: the key of a grant, the session's tool for it, and Google's tool behind it. */
export interface CalendarAction {
  readonly action: string;
  /** The kernel tool's name, without the `mcp__kernel__` prefix. */
  readonly tool: string;
  readonly needs: string;
}

/** Every calendar action, closed in code. All of them read. */
export const CALENDAR_ACTIONS: readonly CalendarAction[] = Object.freeze([
  Object.freeze({ action: "calendar_list", tool: "kernel_calendar_list", needs: "list_events" }),
  Object.freeze({ action: "calendar_read", tool: "kernel_calendar_read", needs: "get_event" }),
]);

/** The tick, in the owner's words. */
export const CALENDAR_CAPABILITIES: readonly McpCapabilityDefinition[] = Object.freeze([
  Object.freeze({ id: "read", label: "Read the calendar", changes: false, tools: Object.freeze(CALENDAR_ACTIONS.map((a) => a.action)) }),
]);

/** The calendar actions Google's raw `tools/list` entries can carry out, as `planEmailActions` answers it. */
export function planCalendarActions(raw: readonly unknown[]): McpPlan {
  const listed = new Set(raw.map((t) => (typeof t === "object" && t !== null ? (t as { name?: unknown }).name : undefined)));
  const missing = CALENDAR_ACTIONS.filter((a) => !listed.has(a.needs));
  const kept: McpStoredTool[] = CALENDAR_ACTIONS.filter((a) => !missing.includes(a)).map((a) => ({ name: a.action, proxy: a.tool, read_only: true, description: "", schema: "{}" }));
  return { kept, dropped: { unnamed: missing.length, too_long: 0, collision: 0, bad_schema: 0 }, dropped_names: missing.map((a) => a.action) };
}
