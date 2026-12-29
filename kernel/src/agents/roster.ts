// The agents feature's `roster` part (phase 4 item 02): the owner creates,
// lists, shows, renames, sets and turns off crew members. Only this file's
// part grows: `./index.ts` merges every part in `AGENT_PARTS` into the one
// `agents` contribution.
//
//   routes  GET  /agents               {agents}: Wright first, then every member by id
//           GET  /agents/:id           {agent, settings, never, workspaces, memory, charter, jobs, tracker_access, serves, workspace_mismatches}
//           POST /agents               body: a charter; the owner's create (`createAgent`)
//           POST /agents/:id/rename    body {display_name}
//           POST /agents/:id/set       body {field, value}: one scalar setting, or the connectors grant, in the file
//           POST /agents/:id/workspaces/add  body {path}: D115, the owner's confirm of one folder `charterReach`
//                                      flags (a Manager slot or sessions outside the charter); refused to a session
//           POST /agents/:id/off       status off (never deletes a file)
//           POST /agents/:id/on        status active (refused `archived` while archived)
//           POST /agents/:id/archive   hk-1: off and out of the lists; refused for Wright, a member an
//                                      enabled playbook belongs to, or one with a live session
//           POST /agents/:id/restore   hk-1: back in the lists, still off
//   verbs   studio agents list [--archived] | show | create | rename | set | off | on | archive | restore
//           (each calls only its route)
//
// Archive (hk-1) is a flag, never a delete: `archived_at` is set and the
// status is turned off, and no row or file is removed, so the member's
// sessions, approvals, settings and memory stay readable (`GET /agents/:id`
// still answers). Every run path already refuses an `off` member; `on`
// refuses an archived one, so an archived member never runs. `GET /agents`
// leaves archived members out unless `?archived=1`. Each entry carries its
// usage state (`../console/usage-state.ts`).
//
// The connectors grant (phase 6 item 08) is the one list field `set` takes:
// `connectors github` writes `connectors: ["github"]`, `connectors github:write`
// writes the write grant `connectors: {"github": "write"}` (phase 8 item 04),
// `connectors jira:<tool>[,<tool>…]` (or `clickup:`) grants that MCP kind's named
// tools (phase 8 item 06) and `connectors jira:none` drops that one key, as
// `connectors github:none` drops only the GitHub key, each keeping the other
// keys; `connectors none` removes the whole key, for a crew
// member and for Wright, through the same write path. Only this owner route and
// verb set it: `kernel_agent_update` refuses it and the protected-path rail
// refuses a session's write to the file.
//
// Mechanism only (invariant 1): `set` writes the one value the owner typed and
// nothing else; the kernel picks no model, limit or workspace. Wright is not a
// crew member: `show`, `rename`, `off` and `on` on it are refused `reserved`,
// and `set` takes only `WRIGHT_SET_FIELDS` and the connectors grant for it
// (phase 5 item 07), through the same write path as a crew member's; every
// other field is `reserved` (the
// owner edits `config/agents/wright.json`). Only the owner's route changes
// Wright's settings: no agent tool does. Every stored string is untrusted
// text (invariant 3): the verbs print it through `shown` / `payloadText`, as
// `studio approvals` does, so no stored escape sequence reaches the terminal.
//
// The `studio` CLI loads this module, so it imports only types, zod, `node:*`
// and leaf modules: never the Agent SDK, the session manager or `kernel.ts`.
// Today's tokens come from `../budget/internal.ts` (`agentCountedTokens`,
// `localDay`), never `../budget/index.ts` or `BudgetMeter`, which load the SDK
// (`kernel/test/feature-seams.test.ts` pins the graph).
import { readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { payloadText, shown } from "../approvals/cli.js";
import { MAX_SETTINGS_BYTES } from "../brain/settings.js";
import { agentCountedTokens, localDay } from "../budget/internal.js";
import { isToolJob, jobGroups } from "../features/catalogue.js";
import type { ToolJob } from "../features/catalogue.js";
import type { CliApiClient, CliSubcommandOutput, ContributedRoute, ContributedRouteRequest, ContributedRouteResponse } from "../features/contribution.js";
import { mcpAccountRow, mcpRow } from "../integrations/mcp/rows.js";
import type { ConnectorKind } from "../integrations/types.js";
import { agentLastUsedAt, readUsageWindow, usageOf, usageText } from "../console/usage-state.js";
import type { Usage, UsageWindow } from "../console/usage-state.js";
import { NO_REF, appendEvent, errorMessage } from "../loop/internal.js";
import type { Store } from "../store/store.js";
import { admissionRefusalPatterns } from "../sessions/types.js";
import {
  CHARTER_PERMISSION_MODES,
  CREW_MEMORY_FILES,
  MAX_CHARTER_BYTES,
  agentFilePaths,
  createAgent,
  displayNameSchema,
  modelSchema,
} from "./charter-files.js";
import { TICKET_SOURCES } from "./charter-files.js";
import type { AgentAuditKind, CharterDuty, TicketSource } from "./charter-files.js";
import { trackerReadiness } from "./charter-readiness.js";
import { trackerEnvOf } from "./charter-tools.js";
import { getAgent, listAgents } from "./registry.js";
import type { AgentRow } from "./registry.js";
import { charterReach } from "./charter-reach.js";
import { editForm, saveEdit } from "./edit.js";
import { writesIn } from "./other-chats.js";
import type { WritesIn } from "./other-chats.js";
import { agentSettingsPath, mergeConnectorsGrant, parseConnectorsGrant, parseMcpGrantValue, readAgentSettings } from "./settings.js";
import type { AgentSettings, ConnectorsGrantChange, ConnectorsObjectGrant, McpToolGrantSet } from "./settings.js";
import { replaceSettingsFile } from "./settings-write.js";
import { isValidAgentId } from "./types.js";
import { EFFORT_LEVELS, isEffortLevel } from "../sessions/effort.js";
import type { AgentPart, AgentVerb, AgentStatus } from "./types.js";

/** The lead agent: listed first, never a crew member (`reserved` for show, rename, off, on and every field `set` does not take for it). */
const WRIGHT_ID = "wright";

/** The fields `studio agents set` changes: the scalar settings. List fields are changed by editing the file. */
export const AGENT_SET_FIELDS = Object.freeze([
  "model",
  "effort",
  "permission_mode",
  "limits.tokens_per_day",
  "limits.sessions_at_once",
  "limits.delegation_depth",
] as const);
export type AgentSetField = (typeof AGENT_SET_FIELDS)[number];

/**
 * The fields `set` takes for Wright (phase 5 item 07), in the contract's
 * `WrightSetField` order. Every other field (`permission_mode`, `tool_policy`,
 * ...) stays the owner's hand edit of `wright.json`: refused `reserved`.
 */
export const WRIGHT_SET_FIELDS = Object.freeze([
  "model",
  "effort",
  "limits.tokens_per_day",
  "limits.sessions_at_once",
  "limits.delegation_depth",
] as const);
export type WrightSetField = (typeof WRIGHT_SET_FIELDS)[number];

/**
 * The one list field `set` takes (phase 6 item 08): the owner's connectors
 * grant, mirroring the contract's `AgentConnectorsSetBody`. Kept apart from
 * `AGENT_SET_FIELDS` / `WRIGHT_SET_FIELDS`, which stay the scalar fields.
 */
export const CONNECTORS_FIELD = "connectors";

/** The value that clears `effort` or a limit (unset = no limit), and revokes the connectors grant. */
export const CLEAR_VALUE = "none";

/** What `set` accepts besides the scalar fields, and the message for any other connectors value. */
const CONNECTORS_VALUE_MESSAGE = "connectors must be github or none";

/** One roster entry, as `GET /agents` answers it. */
export interface RosterEntry {
  readonly id: string;
  readonly display_name: string;
  readonly avatar: { readonly shape: string; readonly hue: string };
  readonly status: string;
  /** Null for Wright (it has no row). */
  readonly created_by: string | null;
  readonly approval_id: number | null;
  readonly model: string | null;
  /** The saved effort; null when none is set, or (with `settings_error`) the file does not read ok. */
  readonly effort: string | null;
  /** The settings reader's refusal code when the file does not read ok; null otherwise. */
  readonly settings_error: string | null;
  /** Today's counted tokens (the budget's per-agent day total, the host's local day). */
  readonly tokens_today: number;
  /** Null: no limit. */
  readonly tokens_per_day: number | null;
  /** Sessions `starting` or `running` for this agent. */
  readonly sessions_running: number;
  /** Null: no limit. */
  readonly sessions_at_once: number | null;
  /** D273: in whose existing chats it may write (`writesIn`); null when the settings file does not read ok. */
  readonly writes_in: WritesIn | null;
  /** The connectors the owner granted: the file's (`[]` when none), or null when the settings file does not read ok (Wright: or is absent). */
  readonly connectors: readonly ConnectorKind[] | null;
  /**
   * D205: what each grant holds: GitHub's level and, per MCP kind, the server's tool names; a kind with no grant is
   * absent, `{}` is none. Null when the settings file does not read ok (unknown, never none). Wright with no file yet: `{}`.
   */
  readonly connector_grants: RosterGrants | null;
  /**
   * The ways its tool policy lets it send text off this Mac with no card (`openAccessOf`): the web tools, or commands that
   * may. The page says so beside an email tick. Null when the settings file does not read ok (unknown, never none).
   */
  readonly open_access: readonly OpenAccess[] | null;
  /** When the owner archived it (hk-1); null when it is not (always for Wright). */
  readonly archived_at: string | null;
  /** Its usage state and last use, against the owner's window (hk-1). */
  readonly usage: Usage;
  /**
   * D115: how many folders the member reaches (a project's Manager slot, sessions started there) that no workspace in
   * its charter holds (`charterReach`); null when its settings file does not read ok (unknown, never none). Always 0
   * for Wright, which has no charter workspaces.
   */
  readonly workspace_mismatches: number | null;
}

/** True when anything is at `path`. */
function exists(path: string): boolean {
  try {
    statSync(path);
    return true;
  } catch {
    return false;
  }
}

function sessionsRunning(store: Store, agent: string): number {
  return store.prepare<[string], number>("SELECT COUNT(*) FROM sessions WHERE agent = ? AND status IN ('starting', 'running')").pluck().get(agent) ?? 0;
}

/** An agent's grants as the app reads them. With `mailboxes` (D226), email is ticked for each address, and `gmail` is all of them together. */
export type RosterGrants = Omit<ConnectorsObjectGrant, "gmail"> & McpToolGrantSet;

/** The grants `settings` holds, in the object form whatever form the file uses. */
function grantsOf(settings: AgentSettings): RosterGrants {
  const github = settings.connectors?.includes("github") === true ? { github: settings.githubWrite === true ? ("write" as const) : ("read" as const) } : {};
  return { ...github, ...settings.mcpGrants };
}

/** A way out of this Mac that no card guards. */
export type OpenAccess = "web" | "commands";

/** The command prefixes that only read this Mac. Any other may reach the network or run code that does, so it counts as open. */
const LOCAL_PREFIX = /^(?:ls|cat|head|tail|wc|grep|pwd|echo|date|jq|diff|git (?:status|log|diff|show|branch))(?: |$)/;

/** What `policy` leaves open: the web tools it allows, and any command prefix not known to only read this Mac. Errs toward saying so. */
export function openAccessOf(policy: { readonly allowedTools: readonly string[]; readonly allowedBashPrefixes: readonly string[] }): readonly OpenAccess[] {
  return [
    ...(policy.allowedTools.some((t) => t === "WebFetch" || t === "WebSearch") ? (["web"] as const) : []),
    ...(policy.allowedBashPrefixes.some((p) => !LOCAL_PREFIX.test(p.trim())) ? (["commands"] as const) : []),
  ];
}

/**
 * Wright's entry. Its settings are read only when `wright.json` exists, so a
 * listing never creates it (the brain's first message, `POST /ask` or the
 * first Wright `set` does). Its limits are the ones the budget and the
 * delegate part apply: the file's, also when it has no model yet (the reader
 * returns them with `model_unset`); null when unset or the file is absent.
 */
function wrightEntry(store: Store, now: Date, window: UsageWindow = readUsageWindow(store.dataDir)): RosterEntry {
  const dataDir = store.dataDir;
  const read = exists(agentSettingsPath(dataDir, WRIGHT_ID)) ? readAgentSettings(dataDir, WRIGHT_ID) : undefined;
  const wrightLimits = read === undefined ? undefined : read.ok ? read.settings.limits : read.error === "model_unset" ? read.limits : undefined;
  return {
    id: WRIGHT_ID,
    display_name: "Wright",
    avatar: { shape: "whale", hue: "accent" },
    status: "active",
    created_by: null,
    approval_id: null,
    model: read?.ok === true ? read.settings.model : null,
    effort: read?.ok === true ? read.settings.effort : null,
    settings_error: read === undefined || read.ok ? null : read.error,
    tokens_today: agentCountedTokens(store, WRIGHT_ID, localDay(now)),
    tokens_per_day: wrightLimits?.tokens_per_day ?? null,
    sessions_running: sessionsRunning(store, WRIGHT_ID),
    sessions_at_once: wrightLimits?.sessions_at_once ?? null,
    writes_in: read === undefined || read.ok ? writesIn(WRIGHT_ID, read?.settings.otherChats) : null,
    connectors: read?.ok === true ? (read.settings.connectors ?? []) : null,
    connector_grants: read === undefined ? {} : read.ok ? grantsOf(read.settings) : null,
    open_access: read === undefined ? [] : read.ok ? openAccessOf(read.settings.policy) : null,
    archived_at: null,
    usage: usageOf({ on: true, archived: false, lastUsedAt: agentLastUsedAt(store, WRIGHT_ID) }, window, now),
    workspace_mismatches: 0,
  };
}

/** A member's entry: its row, then what its settings file says (the file wins over `charter_json`). */
function memberEntry(store: Store, row: AgentRow, now: Date, homeDir: string, window: UsageWindow = readUsageWindow(store.dataDir)): RosterEntry {
  const read = readAgentSettings(store.dataDir, row.id, { homeDir });
  return {
    id: row.id,
    display_name: row.display_name,
    avatar: { shape: row.avatar_shape, hue: row.avatar_hue },
    status: row.status,
    created_by: row.created_by,
    approval_id: row.approval_id,
    model: read.ok ? read.settings.model : null,
    effort: read.ok ? read.settings.effort : null,
    settings_error: read.ok ? null : read.error,
    tokens_today: agentCountedTokens(store, row.id, localDay(now)),
    tokens_per_day: read.ok ? (read.settings.limits?.tokens_per_day ?? null) : null,
    sessions_running: sessionsRunning(store, row.id),
    sessions_at_once: read.ok ? (read.settings.limits?.sessions_at_once ?? null) : null,
    writes_in: read.ok ? writesIn(row.id, read.settings.otherChats) : null,
    connectors: read.ok ? (read.settings.connectors ?? []) : null,
    connector_grants: read.ok ? grantsOf(read.settings) : null,
    open_access: read.ok ? openAccessOf(read.settings.policy) : null,
    archived_at: row.archived_at,
    usage: usageOf({ on: row.status === "active", archived: row.archived_at !== null, lastUsedAt: agentLastUsedAt(store, row.id) }, window, now),
    workspace_mismatches: charterReach(store, row.id, row.display_name, read.ok ? (read.settings.workspaces ?? []) : null, homeDir).mismatches?.length ?? null,
  };
}

/**
 * Wright, then every registered member (active and off) in id order. Archived
 * members (hk-1) are left out unless `options.archived` is true.
 */
export function rosterOf(store: Store, now: Date, homeDir: string = homedir(), options: { readonly archived?: boolean } = {}): RosterEntry[] {
  const window = readUsageWindow(store.dataDir);
  const members = listAgents(store, { archived: options.archived === true ? "include" : "exclude" }).sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return [wrightEntry(store, now, window), ...members.map((row) => memberEntry(store, row, now, homeDir, window))];
}

// ---- The owner's routes ---------------------------------------------------------

type Body = Record<string, unknown>;

function isBodyObject(body: unknown): body is Body {
  return typeof body === "object" && body !== null && !Array.isArray(body);
}

function refusal(status: number, error: string, message: string, extra: Body = {}): ContributedRouteResponse {
  return { status, body: { error, ...extra, message } };
}

/**
 * The crew member `req.params.id` names, or the refusal: `reserved` for
 * Wright (its settings are `wright.json`, which the owner edits; `instead`
 * says what to do), `agent_id_invalid`, `not_found`.
 */
function memberOf(req: ContributedRouteRequest, instead: string): AgentRow | ContributedRouteResponse {
  const id = req.params.id ?? "";
  if (id === WRIGHT_ID) {
    return refusal(409, "reserved", `Wright is not a crew member: ${instead} ${agentSettingsPath(req.store.dataDir, WRIGHT_ID)}`);
  }
  const quoted = JSON.stringify(id.slice(0, 64));
  if (!isValidAgentId(id)) return refusal(400, "agent_id_invalid", `id ${quoted} is not a crew member's id`);
  const row = getAgent(req.store, id);
  return row === undefined ? refusal(404, "not_found", `no crew member ${id}`) : row;
}

function isRow(value: AgentRow | ContributedRouteResponse): value is AgentRow {
  return "charter_json" in value;
}

/** The settings file's parsed content, or null when it is absent, too large or not JSON. */
function settingsContent(file: string): unknown {
  try {
    if (statSync(file).size > MAX_SETTINGS_BYTES) return null;
    return JSON.parse(readFileSync(file, "utf8")) as unknown;
  } catch {
    return null;
  }
}

/** A stored duty as prose: a duty entry (`{text, jobs}`) as its `text`; a bare line (or anything else) as it is. */
function dutyProse(duty: unknown): unknown {
  return isBodyObject(duty) && typeof duty.text === "string" ? duty.text : duty;
}

/** The charter's prose sections from `charter_json`, or null when it does not parse. Duties are their text. */
function charterProse(row: AgentRow): { persona: unknown; duties: unknown; boundaries: unknown } | null {
  try {
    const c = JSON.parse(row.charter_json) as unknown;
    if (!isBodyObject(c)) return null;
    const duties = Array.isArray(c.duties) ? c.duties.map(dutyProse) : (c.duties ?? null);
    return { persona: c.persona ?? null, duties, boundaries: c.boundaries ?? null };
  } catch {
    return null;
  }
}

/**
 * The member's ticket duties from its stored charter, as the readiness check reads a duty: each duty entry's text,
 * the jobs of it the catalogue knows and its `source` when it is a tracker the kernel knows (anything else reads as
 * stating none). A bare line, or anything that is not an entry, names no job and is left out. Lenient on purpose:
 * `charter_json` was validated when it was stored, and a later change to a rule must not hide a flag from the owner.
 */
function dutiesOf(row: AgentRow): CharterDuty[] {
  try {
    const c = JSON.parse(row.charter_json) as unknown;
    if (!isBodyObject(c) || !Array.isArray(c.duties)) return [];
    return c.duties.flatMap((duty): CharterDuty[] => {
      if (!isBodyObject(duty) || typeof duty.text !== "string" || !Array.isArray(duty.jobs)) return [];
      const jobs = duty.jobs.filter((j): j is ToolJob => isToolJob(j));
      const source = (TICKET_SOURCES as readonly unknown[]).includes(duty.source) ? (duty.source as TicketSource) : undefined;
      return [{ text: duty.text, jobs, ...(source === undefined ? {} : { source }) }];
    });
  } catch {
    return [];
  }
}

/**
 * Whether each of the member's ticket duties can read its tracker's tickets, in words: one entry per ticket duty
 * (`{duty, source, status, line}`; `source` null when the duty states none), computed by the readiness check the
 * held card uses (`trackerReadiness`), never a second rule, over the member's stored grant and the connections
 * as they are now. `[]` for a member with no ticket duty.
 */
function trackerAccessOf(store: Store, row: AgentRow, settings: unknown): unknown[] {
  const raw = isBodyObject(settings) ? settings.connectors : undefined;
  const items = trackerReadiness({
    charter: { display_name: row.display_name, duties: dutiesOf(row) },
    grant: { kind: "stored", raw },
    trackers: trackerEnvOf(store),
  });
  return items.flatMap((i) => (i.tracker === undefined ? [] : [{ duty: i.tracker.duty, source: i.tracker.source, status: i.tracker.status, line: i.tracker.sentence }]));
}

/** `GET /agents/:id`'s D115 fields: `serves` and `workspace_mismatches` (null when the charter's workspaces are unknown). */
function reachOf(store: Store, row: AgentRow, listed: readonly string[] | null, homeDir: string): { serves: unknown[]; workspace_mismatches: unknown[] | null } {
  const reach = charterReach(store, row.id, row.display_name, listed, homeDir);
  return { serves: [...reach.serves], workspace_mismatches: reach.mismatches === null ? null : [...reach.mismatches] };
}

async function show(req: ContributedRouteRequest): Promise<ContributedRouteResponse> {
  const row = memberOf(req, "its settings are");
  if (!isRow(row)) return row;
  const dataDir = req.store.dataDir;
  const homeDir = homedir();
  const read = readAgentSettings(dataDir, row.id, { homeDir });
  const paths = agentFilePaths(dataDir, row.id);
  const content = settingsContent(paths.settings);
  return {
    status: 200,
    body: {
      agent: memberEntry(req.store, row, req.now(), homeDir),
      settings: {
        file: paths.settings,
        content,
        error: read.ok ? null : { error: read.error, ...("field" in read ? { field: read.field } : {}), message: read.message },
      },
      never: read.ok ? [...(read.settings.never ?? [])] : null,
      workspaces: read.ok ? [...(read.settings.workspaces ?? [])] : null,
      // D115: the projects it serves as Manager, and each folder it reaches that no listed workspace holds.
      ...reachOf(req.store, row, read.ok ? (read.settings.workspaces ?? []) : null, homeDir),
      memory: { dir: paths.memoryDir, files: CREW_MEMORY_FILES.map((name, i) => ({ name, path: paths.memory[i], present: exists(paths.memory[i] as string) })) },
      charter: charterProse(row),
      // The granted kernel tools grouped by catalogue job, as the held charter card groups them (`jobGroups`): null when the file was refused
      // (nothing is enforced to show) or the composition gave no catalogue, never a guessed grouping.
      jobs: read.ok && req.catalogue !== undefined ? jobGroups(read.settings.policy.allowedTools, req.catalogue) : null,
      // Each ticket duty's tracker and whether the member can read it (item 21b): null when the file was refused (its grant is unknown).
      tracker_access: read.ok ? trackerAccessOf(req.store, row, content) : null,
    },
  };
}

async function create(req: ContributedRouteRequest): Promise<ContributedRouteResponse> {
  if (!isBodyObject(req.body)) return refusal(400, "invalid_body", "the body must be a charter (a JSON object)");
  const r = createAgent(req.store, req.store.dataDir, req.body, { by: "owner" }, req.now());
  if (r.ok) return { status: 201, body: { agent: r.agent, files: r.files, files_error: r.filesError } };
  if (r.error === "files_exist") return refusal(409, r.error, r.message, { file: r.file });
  return refusal(r.error === "id_taken" ? 409 : 400, r.error, r.message, { field: r.field });
}

async function rename(req: ContributedRouteRequest): Promise<ContributedRouteResponse> {
  const row = memberOf(req, "it is named Wright; its settings are");
  if (!isRow(row)) return row;
  const name = isBodyObject(req.body) ? req.body.display_name : undefined;
  const checked = displayNameSchema.safeParse(name);
  if (!checked.success) return refusal(400, "invalid_input", `display_name: ${checked.error.issues[0]?.message ?? "invalid"}`, { field: "display_name" });
  if (checked.data === row.display_name) return { status: 200, body: { agent: row, changed: false } };
  const at = req.now().toISOString();
  req.store.transaction(() => {
    req.store.prepare("UPDATE agents SET display_name = ?, updated_at = ? WHERE id = ?").run(checked.data, at, row.id);
    appendEvent(req.store, "agent_renamed" satisfies AgentAuditKind, NO_REF, { id: row.id, old: row.display_name, new: checked.data }, at);
  });
  return { status: 200, body: { agent: getAgent(req.store, row.id), changed: true } };
}

function statusRoute(status: AgentStatus): (req: ContributedRouteRequest) => Promise<ContributedRouteResponse> {
  return async (req) => {
    const row = memberOf(req, "it is always on; its settings are");
    if (!isRow(row)) return row;
    if (req.body !== undefined && !isBodyObject(req.body)) return refusal(400, "invalid_body", "the body must be empty or a JSON object");
    // hk-1: an archived member never runs; it is restored (still off) before it is turned on.
    if (status === "active" && row.archived_at !== null) return refusal(409, "archived", `${row.id} is archived: restore it first (studio agents restore ${row.id}); it comes back off`);
    if (row.status === status) return { status: 200, body: { agent: row, changed: false } };
    const at = req.now().toISOString();
    req.store.transaction(() => {
      req.store.prepare("UPDATE agents SET status = ?, updated_at = ? WHERE id = ?").run(status, at, row.id);
      appendEvent(req.store, "agent_status_changed" satisfies AgentAuditKind, NO_REF, { id: row.id, old: row.status, new: status, by: "owner" }, at);
    });
    return { status: 200, body: { agent: getAgent(req.store, row.id), changed: true } };
  };
}

/** The live sessions of agent `id` (`starting` or `running`), newest first. */
function liveSessionsOf(store: Store, id: string): number[] {
  return store.prepare<[string], number>("SELECT id FROM sessions WHERE agent = ? AND status IN ('starting', 'running') ORDER BY id DESC").pluck().all(id);
}

/** The enabled playbooks that belong to agent `id`, by id. */
function enabledPlaybooksOf(store: Store, id: string): { id: number; slug: string }[] {
  return store.prepare<[string], { id: number; slug: string }>("SELECT id, slug FROM playbooks WHERE owning_agent = ? AND status = 'enabled' ORDER BY id").all(id);
}

/** A list in words: at most five, then how many more. */
function listed(items: readonly string[]): string {
  const head = items.slice(0, 5).join(", ");
  return items.length > 5 ? `${head} and ${items.length - 5} more` : head;
}

/**
 * `POST /agents/:id/archive` (hk-1): turn the member off and set `archived_at`,
 * in one transaction with one `agent_archived` event. Refused, writing
 * nothing: Wright (`reserved`), an enabled playbook belongs to it
 * (`in_use_by_playbook`, naming them), it has a live session (`live_session`,
 * naming them). Already archived: `changed: false`. Never removes a row or a
 * file. The checks run inside the transaction, so nothing is enabled or
 * started between the check and the write.
 */
async function archive(req: ContributedRouteRequest): Promise<ContributedRouteResponse> {
  const row = memberOf(req, "it is the lead and is never archived; its settings are");
  if (!isRow(row)) return row;
  if (req.body !== undefined && !isBodyObject(req.body)) return refusal(400, "invalid_body", "the body must be empty or a JSON object");
  const at = req.now().toISOString();
  return req.store.transaction((): ContributedRouteResponse => {
    const current = getAgent(req.store, row.id) as AgentRow;
    if (current.archived_at !== null) return { status: 200, body: { agent: current, changed: false } };
    const playbooks = enabledPlaybooksOf(req.store, row.id);
    if (playbooks.length > 0) {
      const them = playbooks.length === 1 ? "it" : "them";
      const names = listed(playbooks.map((p) => `#${p.id} ${p.slug}`));
      return refusal(409, "in_use_by_playbook", `${row.id} is used by enabled playbook${playbooks.length === 1 ? "" : "s"} ${names}: turn ${them} off or archive ${them} first`, {
        playbooks: playbooks.map((p) => p.id),
      });
    }
    const sessions = liveSessionsOf(req.store, row.id);
    if (sessions.length > 0) {
      return refusal(409, "live_session", `${row.id} has a live session (${listed(sessions.map((s) => `session ${s}`))}): stop it or let it end first`, { sessions });
    }
    req.store.prepare("UPDATE agents SET status = 'off', archived_at = ?, updated_at = ? WHERE id = ? AND archived_at IS NULL").run(at, at, row.id);
    appendEvent(req.store, "agent_archived" satisfies AgentAuditKind, NO_REF, { id: row.id, old_status: current.status, by: "owner" }, at);
    return { status: 200, body: { agent: getAgent(req.store, row.id), changed: true } };
  });
}

/** `POST /agents/:id/restore` (hk-1): clear `archived_at`, leaving the member off, with one `agent_restored` event. Not archived: `changed: false`. */
async function restore(req: ContributedRouteRequest): Promise<ContributedRouteResponse> {
  const row = memberOf(req, "it is never archived; its settings are");
  if (!isRow(row)) return row;
  if (req.body !== undefined && !isBodyObject(req.body)) return refusal(400, "invalid_body", "the body must be empty or a JSON object");
  if (row.archived_at === null) return { status: 200, body: { agent: row, changed: false } };
  const at = req.now().toISOString();
  req.store.transaction(() => {
    req.store.prepare("UPDATE agents SET archived_at = NULL, updated_at = ? WHERE id = ?").run(at, row.id);
    appendEvent(req.store, "agent_restored" satisfies AgentAuditKind, NO_REF, { id: row.id, archived_at: row.archived_at, by: "owner" }, at);
  });
  return { status: 200, body: { agent: getAgent(req.store, row.id), changed: true } };
}

/** A value `set` writes: a scalar, the connectors list, the connectors object form (`{github: "write", jira: [...]}`), or null (clears the key). */
type SetValue = string | number | readonly string[] | ConnectorsObjectGrant | null;

/** What `set` changes: a scalar field, or the connectors grant. */
type SettableField = AgentSetField | typeof CONNECTORS_FIELD;

/** `raw` (as typed on the CLI) as `field`'s value: null clears; a message when it is refused. */
function parseSetValue(field: SettableField, raw: string): { readonly value: SetValue } | { readonly change: ConnectorsGrantChange } | { readonly message: string } {
  if (field === CONNECTORS_FIELD) {
    if (raw === CLEAR_VALUE) return { value: null };
    // A change to one kind's key: `set` merges it into the file's current grant (every other key is kept).
    // `github:write` is the owner's write grant (phase 8 item 04); `jira:` / `clickup:` name MCP tools (item 06).
    if (raw === "github:write") return { change: { kind: "github", level: "write" } };
    if (raw === "github") return { change: { kind: "github", level: "read" } };
    // `github:none` drops only the GitHub key (a change, never a `value`): the member's Jira / ClickUp tools stay. `none` clears every key.
    if (raw === "github:none") return { change: { kind: "github", level: null } };
    // A malformed `jira:` / `clickup:` value is the parser's own message; any other text is the one connectors message.
    return parseMcpGrantValue(raw) ?? { message: CONNECTORS_VALUE_MESSAGE };
  }
  if (field === "model") {
    if (raw === CLEAR_VALUE) return { message: "model can't be cleared: the kernel never picks one" };
    return modelSchema.safeParse(raw).success ? { value: raw } : { message: "model must be 1-200 characters with no whitespace, control or bidi character" };
  }
  if (field === "effort") {
    if (raw === CLEAR_VALUE) return { value: null };
    return isEffortLevel(raw) ? { value: raw } : { message: `effort must be one of ${EFFORT_LEVELS.join(", ")}, or none (the model's own default)` };
  }
  if (field === "permission_mode") {
    return (CHARTER_PERMISSION_MODES as readonly string[]).includes(raw) ? { value: raw } : { message: `permission_mode must be one of ${CHARTER_PERMISSION_MODES.join(", ")}` };
  }
  if (raw === CLEAR_VALUE) return { value: null };
  const n = Number(raw);
  return /^[1-9]\d{0,15}$/.test(raw) && Number.isSafeInteger(n) ? { value: n } : { message: `${field} must be a positive whole number, or none (no limit)` };
}

/** `field`'s value in the parsed settings `json`; null when absent (an empty `connectors` list reads as no grant). */
function valueAt(json: Body, field: SettableField): unknown {
  if (field === CONNECTORS_FIELD) {
    const list = json[CONNECTORS_FIELD];
    // The object form (`{github: "write", jira: [...]}`); the reader refused any malformed one before `set` reads this.
    if (isBodyObject(list)) return list;
    return Array.isArray(list) && list.length > 0 ? list : null;
  }
  if (!field.startsWith("limits.")) return json[field] ?? null;
  const limits = json.limits;
  return isBodyObject(limits) ? (limits[field.slice("limits.".length)] ?? null) : null;
}

/** A copy of `json` with only `field` changed: null deletes the key (`limits` itself stays). */
function withValue(json: Body, field: SettableField, value: SetValue): Body {
  const next = structuredClone(json);
  if (!field.startsWith("limits.")) {
    if (value === null) delete next[field];
    else next[field] = value;
    return next;
  }
  const key = field.slice("limits.".length);
  const limits: Body = isBodyObject(next.limits) ? next.limits : {};
  if (value === null) delete limits[key];
  else limits[key] = value;
  next.limits = limits;
  return next;
}

/** Wright's `set` refusal for a field it does not take: the reserved form, ending in the file's path. */
function wrightFieldReserved(dataDir: string): ContributedRouteResponse {
  const takes = [...WRIGHT_SET_FIELDS, CONNECTORS_FIELD];
  const fields = `${takes.slice(0, -1).join(", ")} or ${takes[takes.length - 1]}`;
  return refusal(409, "reserved", `Wright is not a crew member: set takes only ${fields} for it; edit the rest in ${agentSettingsPath(dataDir, WRIGHT_ID)}`);
}

/**
 * Release the crew member's events parked on its daily token limit, so the loop's next tick checks them against the
 * limit the owner just set (it may still refuse them). Without it a raised limit waited out the park's `not_before`
 * (live 2026-11-18: p8-22's limit raised to 4,000,000, its parked resume still due only at the next budget day). A
 * park's reason is in its `last_error` (`loop.ts`). Returns how many were released.
 */
export function releaseDailyLimitParks(store: Store, agent: string, at: string): number {
  const [withTime, withoutTime] = admissionRefusalPatterns("agent_daily_limit");
  return store
    .prepare(
      `UPDATE event_queue SET not_before = ? WHERE status = 'pending' AND not_before IS NOT NULL AND not_before > ?
         AND (last_error LIKE ? OR last_error LIKE ?) AND json_valid(payload_json) AND json_extract(payload_json, '$.agent') = ?`,
    )
    .run(at, at, withTime, withoutTime, agent).changes;
}

async function set(req: ContributedRouteRequest): Promise<ContributedRouteResponse> {
  // Wright is not a crew member (`memberOf` refuses it), but the owner sets its
  // `WRIGHT_SET_FIELDS` here through the one write path below (phase 5 item 07).
  const isWright = req.params.id === WRIGHT_ID;
  const row = isWright ? undefined : memberOf(req, "edit its settings in");
  if (row !== undefined && !isRow(row)) return row;
  if (!isBodyObject(req.body) || typeof req.body.field !== "string" || typeof req.body.value !== "string") {
    return refusal(400, "invalid_body", "the body is {field, value}, both strings (value as typed on the CLI; none clears effort or a limit, or revokes connectors)");
  }
  const dataDir = req.store.dataDir;
  const { field: rawField, value: raw } = req.body;
  // The field and the value are checked before any filesystem call, so a refused Wright
  // set never creates `wright.json` (the reader below creates it with `wx`).
  if (isWright) {
    if (rawField !== CONNECTORS_FIELD && !(WRIGHT_SET_FIELDS as readonly string[]).includes(rawField)) return wrightFieldReserved(dataDir);
  } else if (rawField !== CONNECTORS_FIELD && !(AGENT_SET_FIELDS as readonly string[]).includes(rawField)) {
    return refusal(400, "invalid_input", `field ${JSON.stringify(rawField.slice(0, 64))} is not one of ${AGENT_SET_FIELDS.join(", ")}, ${CONNECTORS_FIELD} (other list fields are changed by editing the settings file)`, { field: "field" });
  }
  const field = rawField as SettableField;
  const parsed = parseSetValue(field, raw);
  if ("message" in parsed) return refusal(400, "invalid_input", parsed.message, { field });

  const id = row === undefined ? WRIGHT_ID : row.id;
  /** The answer's `agent`: a member's row, or Wright's roster entry (read after the write). */
  const agentOf = () => (row === undefined ? wrightEntry(req.store, req.now()) : row);
  const file = agentSettingsPath(dataDir, id);
  /** A filesystem error reading (or, for Wright, creating) the file: a refusal naming it, never a 500. */
  const unreadable = (err: unknown) => refusal(409, "settings_invalid", `${file}: unreadable (${String((err as { code?: unknown }).code ?? "error")})`, { file, field: "the file" });
  // Wright's file, when absent, is created with its default content by the one reader's
  // exclusive create (as the brain's first message creates it); a member's never is. The
  // reader throws when it cannot create Wright's directory or file (a broken data dir).
  if (isWright) {
    try {
      readAgentSettings(dataDir, WRIGHT_ID);
    } catch (err) {
      return unreadable(err);
    }
  }
  let base: Buffer;
  try {
    if (statSync(file).size > MAX_SETTINGS_BYTES) return refusal(409, "settings_invalid", `${file}: over ${MAX_SETTINGS_BYTES} bytes`, { file, field: "the file" });
    base = readFileSync(file);
  } catch (err) {
    if ((err as { code?: unknown }).code === "ENOENT") return refusal(409, "settings_missing", `${file}: no settings file for ${id}`, { file });
    return unreadable(err);
  }
  // The whole file, through the one reader: a file it refuses is never rewritten. A file
  // with no model may still get one (its every other field already passed the reader).
  // For Wright the reader may create the file again (removed since the read above), and
  // so may throw like the pre-create.
  let check: ReturnType<typeof readAgentSettings>;
  try {
    check = readAgentSettings(dataDir, id, { homeDir: homedir() });
  } catch (err) {
    return unreadable(err);
  }
  if (!check.ok && !(check.error === "model_unset" && field === "model")) {
    return refusal(409, check.error, check.message, { ...("file" in check ? { file: check.file } : {}), ...("field" in check ? { field: check.field } : {}) });
  }
  let json: Body;
  try {
    const value = JSON.parse(base.toString("utf8")) as unknown;
    if (!isBodyObject(value)) return refusal(409, "settings_changed", `${file} changed while it was read; try again`, { file });
    json = value;
  } catch {
    return refusal(409, "settings_changed", `${file} changed while it was read; try again`, { file });
  }
  const old = valueAt(json, field);
  // A connectors change replaces only its own kind's key in the grant the file holds now (the same read as the `old` above).
  // Which Gmail the ticks are for (D226): the plain form is the first one's.
  const change = "change" in parsed ? parsed.change : undefined;
  const first = change?.kind === "gmail" ? (mcpRow(req.store, "gmail")?.account_address ?? undefined) : undefined;
  if (change?.kind === "gmail" && change.tools !== null) {
    if (change.mailbox !== undefined && (mcpAccountRow(req.store, "gmail", change.mailbox)?.status ?? "disconnected") === "disconnected") return refusal(409, "mailbox_not_connected", "that mailbox is not connected, so nobody can be given access to it", { field });
    if (change.mailbox === undefined && first === undefined && check.ok && check.settings.mcpGrants?.mailboxes !== undefined) return refusal(409, "mailbox_needed", "say which mailbox: gmail/<address>:<tool>[,<tool>…]", { field });
  }
  const next = change === undefined ? (parsed as { readonly value: SetValue }).value : (mergeConnectorsGrant(json[CONNECTORS_FIELD], change, first) as SetValue);
  // An address the file's own reader would refuse is never written: the whole file would stop working.
  if (change !== undefined && next !== null && !parseConnectorsGrant(next).ok) return refusal(409, "invalid_grant", "that would leave a connectors grant Studio can't read, so nothing was changed", { field });
  // Scalars compare by value; the connectors list by content (a stored `[]` is the same as no grant: `valueAt` reads it null).
  // A daily limit set (changed or re-affirmed) lets the member's runs parked on it check again now.
  const released = (): { released_parked?: number } => {
    if (field !== "limits.tokens_per_day" || isWright) return {};
    return { released_parked: releaseDailyLimitParks(req.store, id, req.now().toISOString()) };
  };
  if (JSON.stringify(old) === JSON.stringify(next)) return { status: 200, body: { agent: agentOf(), field, old, new: next, changed: false, ...released() } };
  // A member's payload is {id, field, old, new}; Wright's names who set it (only the owner's route can).
  const eventBy = isWright ? { by: "owner" } : {};
  const refused = replaceSettingsFile(req, file, base, withValue(json, field, next), { id, field, old, new: next, ...eventBy });
  if (refused !== undefined) return refused;
  return { status: 200, body: { agent: agentOf(), field, old, new: next, changed: true, ...released() } };
}

/**
 * D115: `POST /agents/:id/workspaces/add {path}`, the owner's confirm of the "add this workspace to the charter"
 * draft the Team inspector shows. Only a path `charterReach` flags now is taken (`not_offered` otherwise), so the
 * route widens a charter only to a folder the member already serves; a flagged path the settings reader would
 * refuse is refused with that reason (`workspace_blocked`). The API server refuses it to a kernel-started session
 * (`isAgentWorkspaceAdd`), so no session, the member included, can widen its own charter. Appends the path to the
 * settings file's `workspaces` through `set`'s one write path, event `agent_settings_set` {field: "workspaces", by: "owner"}.
 */
async function addWorkspace(req: ContributedRouteRequest): Promise<ContributedRouteResponse> {
  const row = memberOf(req, "its workspaces are in");
  if (!isRow(row)) return row;
  const path = isBodyObject(req.body) ? req.body.path : undefined;
  if (typeof path !== "string" || path === "") return refusal(400, "invalid_body", "the body is {path}: one folder the member's charter is flagged as missing");
  const dataDir = req.store.dataDir;
  const homeDir = homedir();
  const file = agentSettingsPath(dataDir, row.id);
  const read = readAgentSettings(dataDir, row.id, { homeDir });
  if (!read.ok) return refusal(409, read.error, read.message, { ...("file" in read ? { file: read.file } : {}), ...("field" in read ? { field: read.field } : {}) });
  const listed = [...(read.settings.workspaces ?? [])];
  const offered = charterReach(req.store, row.id, row.display_name, listed, homeDir).mismatches ?? [];
  const found = offered.find((m) => m.path === path);
  if (found === undefined) {
    if (listed.includes(path)) return { status: 200, body: { agent: row, field: "workspaces", old: listed, new: listed, changed: false } };
    return refusal(409, "not_offered", `${path.slice(0, 256)} is not a folder ${row.display_name} reaches outside its charter; edit ${file} to list another workspace`, { field: "path" });
  }
  if (found.blocked !== null) return refusal(409, "workspace_blocked", `${path} can't be a workspace: ${found.blocked}`, { field: "path" });
  let base: Buffer;
  let json: Body;
  try {
    base = readFileSync(file);
    const value = JSON.parse(base.toString("utf8")) as unknown;
    if (!isBodyObject(value)) return refusal(409, "settings_changed", `${file} changed while it was read; try again`, { file });
    json = value;
  } catch {
    return refusal(409, "settings_changed", `${file} changed while it was read; try again`, { file });
  }
  const old = Array.isArray(json.workspaces) ? json.workspaces.filter((w): w is string => typeof w === "string") : [];
  const next = [...old, path];
  const refused = replaceSettingsFile(req, file, base, { ...json, workspaces: next }, { id: row.id, field: "workspaces", old, new: next, by: "owner" });
  if (refused !== undefined) return refused;
  return { status: 200, body: { agent: row, field: "workspaces", old, new: next, changed: true } };
}

export const rosterRoutes: readonly ContributedRoute[] = Object.freeze([
  {
    method: "GET",
    path: "/agents",
    handler: async (req) => ({
      status: 200,
      body: { agents: rosterOf(req.store, req.now(), homedir(), { archived: req.query.archived === "1" || req.query.archived === "true" }), usage_window: readUsageWindow(req.store.dataDir) },
    }),
  },
  { method: "GET", path: "/agents/:id", handler: show },
  { method: "POST", path: "/agents", handler: create },
  { method: "POST", path: "/agents/:id/rename", handler: rename },
  { method: "POST", path: "/agents/:id/set", handler: set },
  { method: "GET", path: "/agents/:id/edit", handler: editForm },
  { method: "POST", path: "/agents/:id/edit", handler: (req) => saveEdit(req, (store, id, at) => void (id === WRIGHT_ID ? 0 : releaseDailyLimitParks(store, id, at))) },
  { method: "POST", path: "/agents/:id/workspaces/add", handler: addWorkspace },
  { method: "POST", path: "/agents/:id/off", handler: statusRoute("off") },
  { method: "POST", path: "/agents/:id/on", handler: statusRoute("active") },
  { method: "POST", path: "/agents/:id/archive", handler: archive },
  { method: "POST", path: "/agents/:id/restore", handler: restore },
]);

// ---- The owner's verbs ----------------------------------------------------------

export const ROSTER_VERB_HELP = Object.freeze({
  list: "studio agents list [--archived] [--json]",
  show: "studio agents show <id> [--json]",
  create: "studio agents create --from <file>",
  rename: "studio agents rename <id> <display name>",
  set: "studio agents set <id> <field> <value>",
  off: "studio agents off <id>",
  on: "studio agents on <id>",
  archive: "studio agents archive <id>",
  restore: "studio agents restore <id>",
});

type EntryLike = Partial<Record<keyof RosterEntry, unknown>>;

/** A stored value for a terminal: `-` when absent, else escaped. */
function field(value: unknown): string {
  return value === null || value === undefined ? "-" : shown(String(value));
}

/** `<n>/<limit>`, or `<n> (no limit)` when unset. */
function against(count: unknown, max: unknown): string {
  return max === null || max === undefined ? `${field(count ?? 0)} (no limit)` : `${field(count ?? 0)}/${field(max)}`;
}

/** One roster line: id, display name, avatar, status, usage, model, today's tokens, sessions and who created it. */
function rosterLine(e: EntryLike): string {
  const avatar = (isBodyObject(e.avatar) ? e.avatar : {}) as { shape?: unknown; hue?: unknown };
  const model = e.settings_error !== null && e.settings_error !== undefined ? `settings ${field(e.settings_error)}` : e.model === null || e.model === undefined ? "model not set" : `model ${field(e.model)}`;
  return (
    `${field(e.id)} "${shown(String(e.display_name ?? ""))}" ${field(avatar.shape)} ${field(avatar.hue)}: ${field(e.status)}; ${usageText(e.usage)}; ${model}; ` +
    `tokens today ${against(e.tokens_today, e.tokens_per_day)}; sessions ${against(e.sessions_running, e.sessions_at_once)}; created by ${field(e.created_by)}`
  );
}

/** A connectors object form for a terminal, as the owner types it: `github:write jira:a,b`. Every part is escaped (the tool names are the owner's, but stored). */
function connectorsText(grant: Body): string {
  const parts = Object.entries(grant).flatMap(([kind, value]) =>
    isBodyObject(value) ? Object.entries(value).map(([box, tools]) => `${field(kind)}/${field(box)}:${Array.isArray(tools) ? tools.map(field).join(",") : field(tools)}`) : [Array.isArray(value) ? `${field(kind)}:${value.map(field).join(",")}` : `${field(kind)}:${field(value)}`],
  );
  return parts.length === 0 ? "no connectors" : parts.join(" ");
}

/** The roster: one line per agent, Wright first. */
export function formatRoster(entries: readonly EntryLike[]): string {
  const lines = entries.map(rosterLine);
  if (entries.length <= 1) lines.push("no crew members (studio agents create --from <file> adds one)");
  return `${lines.join("\n")}\n`;
}

/** Lines of stored prose, each escaped and indented. */
function proseLines(value: unknown, indent: string, bullet: boolean): string[] {
  const items = Array.isArray(value) ? value : typeof value === "string" ? value.split("\n") : [];
  if (items.length === 0) return [`${indent}-`];
  return items.map((item) => `${indent}${bullet ? "- " : ""}${field(item)}`);
}

/** One crew member in full: its roster line, its settings file, never list, workspaces, memory files and charter prose. */
export function formatAgent(body: Body): string {
  const settings = (isBodyObject(body.settings) ? body.settings : {}) as { file?: unknown; content?: unknown; error?: unknown };
  const memory = (isBodyObject(body.memory) ? body.memory : {}) as { dir?: unknown; files?: unknown };
  const charter = isBodyObject(body.charter) ? body.charter : null;
  const list = (value: unknown): string => (value === null || value === undefined ? "- (the settings file does not read ok)" : Array.isArray(value) && value.length > 0 ? value.map(field).join(", ") : "none");
  const lines = [rosterLine((isBodyObject(body.agent) ? body.agent : {}) as EntryLike), `  settings: ${field(settings.file)} (edit it to change tool_policy, never or workspaces)`];
  if (isBodyObject(settings.error)) lines.push(`  settings error: ${field(settings.error.error)}: ${field(settings.error.message)}`);
  lines.push(settings.content === null || settings.content === undefined ? "    (unreadable)" : payloadText(settings.content, "    "));
  lines.push(`  never: ${list(body.never)}`, `  workspaces: ${list(body.workspaces)}`, `  connectors: ${list(isBodyObject(body.agent) ? body.agent.connectors : undefined)}`, `  memory: ${field(memory.dir)}`);
  for (const f of Array.isArray(memory.files) ? (memory.files as { name?: unknown; path?: unknown; present?: unknown }[]) : []) {
    lines.push(`    ${field(f.name)}: ${field(f.path)}${f.present === true ? "" : " (missing)"}`);
  }
  if (charter === null) lines.push("  charter: (charter_json does not parse)");
  else lines.push("  persona:", ...proseLines(charter.persona, "    ", false), "  duties:", ...proseLines(charter.duties, "    ", true), "  boundaries:", ...proseLines(charter.boundaries, "    ", true));
  return `${lines.join("\n")}\n`;
}

function errorOf(body: unknown): string {
  const error = (isBodyObject(body) ? body.error : undefined) ?? "unknown";
  return typeof error === "string" && /^[a-z_]{1,64}$/.test(error) ? error : "unknown";
}

/** A refusal as one line: its code, then its message (escaped) when it has one. */
function refusalOf(body: unknown): string {
  const message = isBodyObject(body) ? body.message : undefined;
  return typeof message === "string" && message !== "" ? `${errorOf(body)}: ${shown(message)}` : errorOf(body);
}

/** One stderr line and exit 2: a usage error, before any API call. */
function usage(out: CliSubcommandOutput, help: string, extra = ""): number {
  out.stderr.write(`usage: ${help}${extra}\n`);
  return 2;
}

/** An id argument: present and not a flag (the API checks the rest). */
function idArg(raw: string | undefined): raw is string {
  return raw !== undefined && raw !== "" && !raw.startsWith("-");
}

/** A change's answer: one line on stdout (0), or the refusal on stderr (1). */
function report(res: { readonly status: number; readonly body: unknown }, method: string, path: string, out: CliSubcommandOutput, ok: (body: Body) => string, failed: string): number {
  if (res.status === 200 || res.status === 201) {
    out.stdout.write(`studio: ${ok(isBodyObject(res.body) ? res.body : {})}\n`);
    return 0;
  }
  if (res.status >= 400 && res.status < 500) out.stderr.write(`studio: ${failed}: ${refusalOf(res.body)}\n`);
  else out.stderr.write(`studio: kernel API answered ${res.status} to ${method} ${path}\n`);
  return 1;
}

/** `show <id> [--json]`'s flag. */
function jsonFlag(args: readonly string[]): boolean | undefined {
  if (args.length === 0) return false;
  return args.length === 1 && args[0] === "--json" ? true : undefined;
}

/** `list [--archived] [--json]`'s flags, each at most once, in any order; undefined for anything else. */
function listFlags(args: readonly string[]): { json: boolean; archived: boolean } | undefined {
  const flags = new Set(args);
  if (flags.size !== args.length || ![...flags].every((f) => f === "--json" || f === "--archived")) return undefined;
  return { json: flags.has("--json"), archived: flags.has("--archived") };
}

const listVerb: AgentVerb = {
  name: "list",
  help: ROSTER_VERB_HELP.list,
  async run(args: readonly string[], client: CliApiClient, out: CliSubcommandOutput): Promise<number> {
    const flags = listFlags(args);
    if (flags === undefined) return usage(out, ROSTER_VERB_HELP.list);
    const path = flags.archived ? "/agents?archived=1" : "/agents";
    const res = await client.request("GET", path);
    const agents = res.status === 200 && isBodyObject(res.body) ? res.body.agents : undefined;
    if (!Array.isArray(agents)) {
      out.stderr.write(res.status === 200 ? `studio: kernel API sent an unreadable answer to GET ${path}\n` : `studio: kernel API answered ${res.status} to GET ${path}\n`);
      return 1;
    }
    out.stdout.write(flags.json ? `${JSON.stringify(res.body, null, 2)}\n` : formatRoster(agents as EntryLike[]));
    return 0;
  },
};

const showVerb: AgentVerb = {
  name: "show",
  help: ROSTER_VERB_HELP.show,
  async run(args, client, out) {
    const [id, ...rest] = args;
    const json = jsonFlag(rest);
    if (!idArg(id) || json === undefined) return usage(out, ROSTER_VERB_HELP.show);
    const path = `/agents/${encodeURIComponent(id)}`;
    const res = await client.request("GET", path);
    if (res.status === 200 && isBodyObject(res.body) && isBodyObject(res.body.agent)) {
      out.stdout.write(json ? `${JSON.stringify(res.body, null, 2)}\n` : formatAgent(res.body));
      return 0;
    }
    if (res.status >= 400 && res.status < 500) out.stderr.write(`studio: no agent ${shown(id)} shown: ${refusalOf(res.body)}\n`);
    else out.stderr.write(res.status === 200 ? `studio: kernel API sent an unreadable answer to GET ${path}\n` : `studio: kernel API answered ${res.status} to GET ${path}\n`);
    return 1;
  },
};

const createVerb: AgentVerb = {
  name: "create",
  help: ROSTER_VERB_HELP.create,
  async run(args, client, out) {
    const [flag, file, ...rest] = args;
    if (flag !== "--from" || file === undefined || file === "" || rest.length > 0) return usage(out, ROSTER_VERB_HELP.create);
    let charter: unknown;
    try {
      if (statSync(file).size > MAX_CHARTER_BYTES) {
        out.stderr.write(`studio: ${shown(file)} is over ${MAX_CHARTER_BYTES} bytes: not a charter\n`);
        return 1;
      }
      charter = JSON.parse(readFileSync(file, "utf8")) as unknown;
    } catch (err) {
      const code = (err as { code?: unknown }).code;
      out.stderr.write(err instanceof SyntaxError ? `studio: ${shown(file)} is not JSON: ${shown(err.message)}\n` : `studio: can't read ${shown(file)} (${shown(String(code ?? errorMessage(err)))})\n`);
      return 1;
    }
    const res = await client.request("POST", "/agents", charter);
    const code = report(
      res,
      "POST",
      "/agents",
      out,
      (b) => {
        const agent = (isBodyObject(b.agent) ? b.agent : {}) as Partial<AgentRow>;
        const files = Array.isArray(b.files) ? b.files.map(field).join(", ") : "-";
        return `agent ${field(agent.id)} created (${field(agent.status)}, created by ${field(agent.created_by)}): ${files}`;
      },
      "agent not created",
    );
    const filesError = isBodyObject(res.body) ? res.body.files_error : undefined;
    if (code === 0 && typeof filesError === "string") out.stderr.write(`studio: warning: a file was not written (${shown(filesError)}); it is re-created from the charter before the agent's next message\n`);
    return code;
  },
};

const renameVerb: AgentVerb = {
  name: "rename",
  help: ROSTER_VERB_HELP.rename,
  async run(args, client, out) {
    const [id, name, ...rest] = args;
    if (!idArg(id) || name === undefined || rest.length > 0) return usage(out, ROSTER_VERB_HELP.rename);
    const path = `/agents/${encodeURIComponent(id)}/rename`;
    const res = await client.request("POST", path, { display_name: name });
    return report(
      res,
      "POST",
      path,
      out,
      (b) => (b.changed === false ? `agent ${shown(id)} is already named "${shown(name)}"` : `agent ${shown(id)} renamed "${shown(name)}"`),
      `agent ${shown(id)} not renamed`,
    );
  },
};

const setVerb: AgentVerb = {
  name: "set",
  help: ROSTER_VERB_HELP.set,
  async run(args, client, out) {
    const [id, name, value, ...rest] = args;
    if (!idArg(id) || name === undefined || value === undefined || rest.length > 0) {
      return usage(out, ROSTER_VERB_HELP.set, ` (field: ${AGENT_SET_FIELDS.join(", ")}, ${CONNECTORS_FIELD} (github or ${CLEAR_VALUE}), ${CONNECTORS_FIELD} github:write for the GitHub write level, ${CONNECTORS_FIELD} github:none to drop only the GitHub grant, or ${CONNECTORS_FIELD} jira:<tool>[,<tool>…] / clickup:<tool>[,<tool>…] / slack:<tool>[,<tool>…] / gmail:<tool>[,<tool>…] / google_calendar:<tool>[,<tool>…] for an MCP connector's tools (jira:${CLEAR_VALUE} drops one); ${CLEAR_VALUE} clears effort, a limit or all connectors)`);
    }
    const path = `/agents/${encodeURIComponent(id)}/set`;
    const res = await client.request("POST", path, { field: name, value });
    const shownValue = (v: unknown): string =>
      v === null || v === undefined
        ? name.startsWith("limits.")
          ? "no limit"
          : name === CONNECTORS_FIELD
            ? "no connectors"
            : "not set"
        : name === CONNECTORS_FIELD && isBodyObject(v)
          ? connectorsText(v)
          : field(v);
    return report(
      res,
      "POST",
      path,
      out,
      (b) => (b.changed === false ? `agent ${shown(id)} ${shown(name)} was already ${shownValue(b.new)}` : `agent ${shown(id)} ${shown(name)} set to ${shownValue(b.new)} (was ${shownValue(b.old)})`),
      `agent ${shown(id)} not changed`,
    );
  },
};

function statusVerb(name: "off" | "on"): AgentVerb {
  const help = ROSTER_VERB_HELP[name];
  return {
    name,
    help,
    async run(args, client, out) {
      const [id] = args;
      if (!idArg(id) || args.length !== 1) return usage(out, help);
      const path = `/agents/${encodeURIComponent(id)}/${name}`;
      const res = await client.request("POST", path);
      return report(res, "POST", path, out, (b) => (b.changed === false ? `agent ${shown(id)} was already ${name}` : `agent ${shown(id)} turned ${name}`), `agent ${shown(id)} not turned ${name}`);
    },
  };
}

/** `archive <id>` / `restore <id>` (hk-1): one POST to its route, the answer as one line. */
function archiveVerb(name: "archive" | "restore"): AgentVerb {
  const help = ROSTER_VERB_HELP[name];
  const done = name === "archive" ? "archived (turned off; its history is kept)" : "restored (still off: studio agents on turns it on)";
  return {
    name,
    help,
    async run(args, client, out) {
      const [id] = args;
      if (!idArg(id) || args.length !== 1) return usage(out, help);
      const path = `/agents/${encodeURIComponent(id)}/${name}`;
      const res = await client.request("POST", path);
      const already = name === "archive" ? "already archived" : "not archived";
      return report(res, "POST", path, out, (b) => (b.changed === false ? `agent ${shown(id)} was ${already}` : `agent ${shown(id)} ${done}`), `agent ${shown(id)} not ${name === "archive" ? "archived" : "restored"}`);
    },
  };
}

/** The owner's `studio agents` verbs, in help order. */
export const rosterVerbs: readonly AgentVerb[] = Object.freeze([listVerb, showVerb, createVerb, renameVerb, setVerb, statusVerb("off"), statusVerb("on"), archiveVerb("archive"), archiveVerb("restore")]);

export const rosterPart: AgentPart = Object.freeze({
  name: "roster",
  tools: Object.freeze([]),
  routes: rosterRoutes,
  verbs: rosterVerbs,
  handlers: Object.freeze({}),
});
