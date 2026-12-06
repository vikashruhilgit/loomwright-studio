// A Loomwright project's Manager (lq2, D56): one owner-set crew slot per saved workspace, and the page runs it owns.
//
// The slot (`loomwright_project_crew`, migration 31) names the registered crew member that owns the project's page
// runs. Only the owner's route writes it (`PUT /loomwright/workspaces/:id/manager`, `../console/loomwright.ts`): no
// kernel tool or session does, and the API server refuses the route to a request carrying a kernel-started session's
// marker (`isManagerSlotWrite`, invariant 3). The kernel keys every behaviour on the slot, never on a crew member's
// name: no name is built in, and no charter or crew member ships preinstalled (invariants 1, 9). One crew member may
// fill the slot in many projects.
//
// The Manager's charter scope (`managerScopeGaps`): the slot refuses, and a page run's launch refuses again, a crew
// member whose settings grant `Skill`, a merge tool (`kernel_automate_merge_check`, `kernel_merge_approval_request`),
// a charter-editing tool (`kernel_agent_create`, `kernel_agent_update`), GitHub write, or a `bash` / Loomwright shell
// prefix (D45). Wright drafts the charter; this check is the kernel's, whatever the draft says.
//
// A page run (D56): the cockpit's `automate` command, started through the action's own mode and exceptions
// (`./actions.ts`), queues ONE kernel run launch on the D44 crew-run path instead of starting Wright's session:
// prompt `/loomwright:automate --backlog <path> --inline-phases` (safe mode), cwd the workspace, `agent` the Manager,
// no playbook, the Manager's own model and limits (owner, 2026-12-06). It waits in the run queue (D55) like any run.
// Its launch checks "the Manager still assigned and active, its scope still narrow, the workspace still saved" in
// place of the playbook ones; the slot is its workspace grant (owner, 2026-12-06), so the Manager's settings need not
// list the workspace. Because it is an `automate_run` event, `runLaunchOf` finds its sessions: a decision on a held
// call continues it (D47), Reply reaches it and Resume lists it.
//
// Wright keeps the Manager's charter (owner, 2026-12-05): the first time the owner turns on automation for a project
// whose slot is empty (sets the `automate` action to Ask or Auto), the kernel sends Wright ONE message asking it to
// draft a Manager charter (or propose the existing Manager), and when a Loomwright update changes what an action needs
// (lc-4's `reconsent` or a broadened effect), one message per change naming the projects' Managers. Nothing is created
// or assigned by these messages; every charter change is Wright's draft and the owner's approval.
//
// The `studio` CLI loads it through the launch and the console, so it imports only node `path`, the store type, the
// loop's queue and `internal.ts` leaf, and the agent readers.
import { resolve } from "node:path";
import { getAgent } from "../agents/registry.js";
import { readAgentSettings, WRIGHT_ID } from "../agents/settings.js";
import { appendEvent } from "../loop/internal.js";
import { enqueueEvent } from "../loop/queue.js";
import type { Store } from "../store/index.js";

/** The kernel tools a Manager's charter may never grant: the merge tools and the charter editors. */
export const MANAGER_FORBIDDEN_TOOLS: readonly string[] = Object.freeze([
  "Skill",
  "mcp__kernel__kernel_automate_merge_check",
  "mcp__kernel__kernel_merge_approval_request",
  "mcp__kernel__kernel_agent_create",
  "mcp__kernel__kernel_agent_update",
]);

/** The `source_ref` prefix of the setup offer (one per workspace, ever) and of an update's message (one per change). */
export const MANAGER_OFFER_REF = "lw-manager-offer";
export const MANAGER_UPDATE_REF = "lw-manager-update";

/** The name Wright's draft proposes, which the owner can change. A proposal in a message, never a key. */
export const PROPOSED_MANAGER_NAME = "LW Manager";

/** The project's slot as stored. */
export interface ProjectManager {
  readonly workspace_id: number;
  readonly manager: string;
  readonly set_at: string;
}

/** The project's Manager, or `undefined` when the slot is empty. */
export function projectManager(store: Store, workspaceId: number): ProjectManager | undefined {
  return store
    .prepare<[number], ProjectManager>("SELECT workspace_id, manager, set_at FROM loomwright_project_crew WHERE workspace_id = ?")
    .get(workspaceId);
}

/** Whether `method path` writes a project's Manager slot: refused to a marked session by the API server. */
export function isManagerSlotWrite(method: string | undefined, path: string): boolean {
  return method !== undefined && method !== "GET" && method !== "HEAD" && /^\/loomwright\/workspaces\/[^/]+\/manager$/.test(path);
}

/** Why crew member `agent`'s settings are too broad for a Manager (each a short reason), or `[]`. An unreadable file is a gap. */
export function managerScopeGaps(store: Store, agent: string): string[] {
  const read = readAgentSettings(store.dataDir, agent);
  if (!read.ok) return [`settings_unreadable: ${read.error}`];
  const s = read.settings;
  const gaps: string[] = [];
  for (const tool of s.policy.allowedTools) if (MANAGER_FORBIDDEN_TOOLS.includes(tool)) gaps.push(`tool: ${tool}`);
  for (const prefix of s.policy.allowedBashPrefixes ?? []) {
    const p = prefix.trim();
    if (/^(bash|sh|zsh)(\s|$)/.test(p) || /loomwright/i.test(p) || /\.sh(\s|$)/.test(p)) gaps.push(`bash prefix: ${p}`);
  }
  if (s.githubWrite === true) gaps.push("connector: github write");
  return gaps;
}

/** A slot write's refusal (no row written), or the slot as it is after. */
export type SlotWriteResult =
  | { readonly ok: true; readonly manager: ProjectManager | null }
  | { readonly ok: false; readonly error: "workspace_unknown" | "agent_unknown" | "agent_not_active" | "manager_is_wright" | "manager_scope_too_broad"; readonly message: string; readonly gaps?: readonly string[] };

/**
 * The owner's write of workspace `workspaceId`'s Manager slot: `agent` (a registered, active, unarchived crew member
 * whose settings pass `managerScopeGaps`; never Wright) or `null` to empty it. Records `loomwright_manager_set`.
 * Owner route only.
 */
export function setProjectManager(store: Store, workspaceId: number, agent: string | null, at: Date): SlotWriteResult {
  const ws = store.prepare<[number], { id: number }>("SELECT id FROM saved_workspaces WHERE id = ?").get(workspaceId);
  if (ws === undefined) return { ok: false, error: "workspace_unknown", message: `no saved workspace ${workspaceId}` };
  const iso = at.toISOString();
  if (agent === null) {
    store.transaction(() => {
      store.prepare("DELETE FROM loomwright_project_crew WHERE workspace_id = ?").run(workspaceId);
      appendEvent(store, "loomwright_manager_set", { sessionId: null, taskId: null }, { workspace_id: workspaceId, manager: null }, iso);
    });
    return { ok: true, manager: null };
  }
  if (agent === WRIGHT_ID) return { ok: false, error: "manager_is_wright", message: "Wright drafts and keeps the Manager; it is not one" };
  const row = getAgent(store, agent);
  if (row === undefined) return { ok: false, error: "agent_unknown", message: `no crew member ${agent}` };
  if (row.status !== "active" || (row as { archived_at?: string | null }).archived_at != null) return { ok: false, error: "agent_not_active", message: `${agent} is not on` };
  const gaps = managerScopeGaps(store, agent);
  if (gaps.length > 0) return { ok: false, error: "manager_scope_too_broad", message: `${agent}'s charter grants what a Manager may not: ${gaps.join("; ")}`, gaps };
  store.transaction(() => {
    store
      .prepare("INSERT INTO loomwright_project_crew (workspace_id, manager, set_at) VALUES (?, ?, ?) ON CONFLICT(workspace_id) DO UPDATE SET manager = excluded.manager, set_at = excluded.set_at")
      .run(workspaceId, agent, iso);
    appendEvent(store, "loomwright_manager_set", { sessionId: null, taskId: null }, { workspace_id: workspaceId, manager: agent }, iso);
  });
  return { ok: true, manager: projectManager(store, workspaceId) ?? null };
}

/** The saved workspace `id`'s path and repo, or `undefined`. */
function savedWorkspace(store: Store, id: number): { readonly path: string; readonly repo: string | null } | undefined {
  return store.prepare<[number], { path: string; repo: string | null }>("SELECT path, repo FROM saved_workspaces WHERE id = ?").get(id);
}

/**
 * Why a page run of `agent` in `checkout` for workspace `workspaceId` may not launch now (its launch's checks in
 * place of the playbook ones), or `undefined`: the workspace is no longer saved or no longer that folder, the slot
 * no longer names `agent`, `agent` is off or archived, or its charter grew past a Manager's scope.
 */
export function pageRunRefusal(store: Store, workspaceId: number, agent: string, checkout: string): string | undefined {
  const ws = savedWorkspace(store, workspaceId);
  if (ws === undefined || resolve(ws.path) !== resolve(checkout)) return `workspace_not_saved: workspace ${workspaceId}`;
  if (projectManager(store, workspaceId)?.manager !== agent) return `manager_not_assigned: ${agent} is not workspace ${workspaceId}'s Manager`;
  const row = getAgent(store, agent);
  if (row === undefined || row.status !== "active" || (row as { archived_at?: string | null }).archived_at != null) return `agent_not_active: ${agent}`;
  const gaps = managerScopeGaps(store, agent);
  if (gaps.length > 0) return `manager_scope_too_broad: ${gaps.join("; ")}`;
  return undefined;
}

/** The page run's attribution an `automate_run` payload carries: no playbook, no source session, the workspace. */
export interface PageRunAttribution {
  readonly repo: string;
  readonly checkout: string;
  readonly workspace_id: number;
  readonly playbook: null;
  readonly playbook_version: null;
  readonly task: null;
  readonly source_session: null;
  readonly started_by: "owner";
}

/** The `automate_run` key (kept here as a literal so this module needs nothing from the launch). */
const AUTOMATE_RUN_KEY = "automate_run";

/** Why a workspace can't take a page run at all (before any queueing), or its Manager and attribution. */
export function pageRunTarget(store: Store, workspaceId: number): { readonly manager: string; readonly attribution: Omit<PageRunAttribution, never> } | { readonly error: string; readonly message: string } {
  const ws = savedWorkspace(store, workspaceId);
  if (ws === undefined) return { error: "workspace_unknown", message: `no saved workspace ${workspaceId}` };
  const slot = projectManager(store, workspaceId);
  if (slot === undefined) return { error: "no_manager_assigned", message: "this project has no Manager: assign one before starting /automate from the page" };
  if (ws.repo === null) return { error: "workspace_no_repo", message: "this project's folder names no GitHub repository, so a run can't carry its claim holder" };
  const refused = pageRunRefusal(store, workspaceId, slot.manager, ws.path);
  if (refused !== undefined) return { error: refused.slice(0, refused.indexOf(":")), message: refused };
  return {
    manager: slot.manager,
    attribution: { repo: ws.repo, checkout: ws.path, workspace_id: workspaceId, playbook: null, playbook_version: null, task: null, source_session: null, started_by: "owner" },
  };
}

/** Queue a page run's backlog launch (D55's queue): one `automate_run` message event, the Manager's. Answers its queue id. */
export function queuePageRun(store: Store, workspaceId: number, manager: string, attribution: PageRunAttribution, backlog: string, at: Date): number {
  return enqueueEvent(store, { kind: "message", payload: { agent: manager, [AUTOMATE_RUN_KEY]: { kind: "backlog", ...attribution, backlog } } }, at).id;
}

/**
 * The setup offer: when the owner turns on automation for workspace `workspaceId` (its `automate` action set to Ask or
 * Auto) and its slot is empty, ONE message to Wright, ever, per workspace (`source_ref`). Answers whether it queued.
 */
export function offerManagerSetup(store: Store, workspaceId: number, at: Date): boolean {
  if (projectManager(store, workspaceId) !== undefined) return false;
  const ws = savedWorkspace(store, workspaceId);
  if (ws === undefined) return false;
  const existing = store.prepare<[], string>("SELECT DISTINCT manager FROM loomwright_project_crew ORDER BY manager").pluck().all();
  const proposal =
    existing.length > 0
      ? `Propose ${existing.join(" or ")}, already a Manager of another project, unless the owner wants a different one`
      : `Draft a new crew member's charter with kernel_agent_create (proposed name "${PROPOSED_MANAGER_NAME}", which the owner can change)`;
  const text = [
    `The owner turned on automation for the Loomwright project ${ws.path} (workspace ${workspaceId}), which has no Manager.`,
    `${proposal}. A Manager owns the project's /automate runs started from the Loomwright page and keeps track of them; it may read runs and, later, answer the questions the owner allows.`,
    "Its charter must grant no Skill, no merge tool (kernel_automate_merge_check, kernel_merge_approval_request), no charter-editing tool, no GitHub write and no bash or Loomwright shell prefix: the kernel refuses to assign one that does.",
    "Nothing is created or assigned until the owner approves; the owner assigns the Manager on the Loomwright page.",
  ].join(" ");
  const queued = enqueueEvent(store, { kind: "message", payload: { text, agent: WRIGHT_ID }, sourceRef: `${MANAGER_OFFER_REF}:${workspaceId}` }, at);
  return queued.created;
}

/**
 * A Loomwright update changed what action `name` needs (lc-4's `reconsent`, or a broader effect): ONE message to
 * Wright per change and version pair, naming each project's Manager, so Wright drafts the matching charter change for
 * the owner. Nothing is sent when no project has a Manager. Answers how many messages it queued.
 */
export function messageManagersOfUpdate(store: Store, versions: string, changes: readonly { readonly name: string; readonly reasons?: readonly string[] }[], at: Date): number {
  const slots = store.prepare<[], { manager: string; path: string }>("SELECT c.manager, w.path FROM loomwright_project_crew c JOIN saved_workspaces w ON w.id = c.workspace_id ORDER BY c.workspace_id").all();
  if (slots.length === 0) return 0;
  const named = slots.map((s) => `${s.manager} (${s.path})`).join(", ");
  let queued = 0;
  for (const change of changes) {
    const why = change.reasons === undefined || change.reasons.length === 0 ? "its effect became broader" : change.reasons.join(", ");
    const text = `Loomwright ${versions} changed what the ${change.name} action needs (${why}). The projects' Managers are ${named}. Check each Manager's charter against the change and draft any charter change it needs for the owner to approve; a tool or grant change is held for the owner, and a Manager never edits its own charter.`;
    if (enqueueEvent(store, { kind: "message", payload: { text, agent: WRIGHT_ID }, sourceRef: `${MANAGER_UPDATE_REF}:${versions}:${change.name}` }, at).created) queued++;
  }
  return queued;
}
