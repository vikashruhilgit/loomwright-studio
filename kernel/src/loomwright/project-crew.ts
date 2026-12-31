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
import type { NeverCategory } from "../sessions/policy.js";
import type { Store } from "../store/index.js";
import type { RunFlags } from "../automate/run-flags.js";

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

/**
 * Whether `method path` writes a project's Manager slot, asks for its offer, or (lq3, D57) writes its question routing:
 * refused to a marked session by the API server, so the Manager can never widen what it may answer.
 */
export function isManagerSlotWrite(method: string | undefined, path: string): boolean {
  return method !== undefined && method !== "GET" && method !== "HEAD" && /^\/loomwright\/workspaces\/[^/]+\/manager(\/offer|\/questions|\/help-hold)?$/.test(path);
}

/**
 * The `never` categories a page run cannot work without (live test, 2026-12-06). A page run carries the Manager's own
 * `never` list (`launch.ts`), so a category here would deny the run's push or PR work `agent_boundary` instead of
 * holding it for the owner. Each such call is still held by the approval gate; leaving it off `never` grants nothing.
 */
export const PAGE_RUN_NEEDS: readonly NeverCategory[] = Object.freeze(["git_push", "gh_pr_create", "gh_pr_edit", "gh_pr_comment"]);

/**
 * Why crew member `agent`'s settings are wrong for a Manager (each a short reason naming the conflict), or `[]`. An
 * unreadable file is a gap. Too broad: a forbidden tool, a `bash` / `.sh` / Loomwright shell prefix. Wrong for a page
 * run: any GitHub connector grant (a page run has no playbook, so the session manager mints it no GitHub token, and
 * with the `github` grant every `gh` call in it is denied `use_kernel_github_tools`; with none, its `git` and `gh` use
 * the kernel's own environment, as the cockpit's runs always have), or a `never` category the run needs.
 */
export function managerScopeGaps(store: Store, agent: string): string[] {
  const read = readAgentSettings(store.dataDir, agent);
  if (!read.ok) return [`settings_unreadable: ${read.error}`];
  const s = read.settings;
  const gaps = policyGaps(s.policy.allowedTools, s.policy.allowedBashPrefixes ?? []);
  if (s.githubWrite === true) gaps.push("connector: github write");
  else if ((s.connectors ?? []).includes("github")) gaps.push("connector: github (a page run gets no GitHub token, so this grant denies every gh call in it)");
  return [...gaps, ...neverGaps(s.never ?? [])];
}

function policyGaps(tools: readonly string[], prefixes: readonly string[]): string[] {
  const gaps = tools.filter((tool) => MANAGER_FORBIDDEN_TOOLS.includes(tool)).map((tool) => `tool: ${tool}`);
  for (const prefix of prefixes) {
    const p = prefix.trim();
    if (/^(bash|sh|zsh)(\s|$)/.test(p) || /loomwright/i.test(p) || /\.sh(\s|$)/.test(p)) gaps.push(`bash prefix: ${p}`);
  }
  return gaps;
}

function neverGaps(never: readonly string[]): string[] {
  return never.filter((c) => (PAGE_RUN_NEEDS as readonly string[]).includes(c)).map((c) => `never: ${c} (a page run needs it; each such call is still held for the owner)`);
}

/** `managerScopeGaps`' rules over a settings file not yet written (the owner's Edit, D198); connectors, which an edit never changes, left out. */
export function settingsScopeGaps(settings: Readonly<Record<string, unknown>>): string[] {
  const list = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);
  const policy = (typeof settings.tool_policy === "object" && settings.tool_policy !== null ? settings.tool_policy : {}) as Readonly<Record<string, unknown>>;
  return [...policyGaps(list(policy.allowedTools), list(policy.allowedBashPrefixes)), ...neverGaps(list(settings.never))];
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

/** Queue a page run's backlog launch (D55's queue): one `automate_run` message event, the Manager's. Answers its queue id. `askedBy`: the playbook whose session started it (D324). */
export function queuePageRun(store: Store, workspaceId: number, manager: string, attribution: PageRunAttribution, backlog: string, at: Date, flags: RunFlags = {}, askedBy?: number): number {
  // lq8 (D60): the owner's Loomwright flags ride as checked numbers; none set ⇒ no `flags` key (the payload as before).
  const withFlags = Object.keys(flags).length === 0 ? {} : { flags };
  return enqueueEvent(store, { kind: "message", payload: { agent: manager, [AUTOMATE_RUN_KEY]: { kind: "backlog", ...attribution, backlog, ...withFlags, ...(askedBy === undefined ? {} : { asked_by_playbook: askedBy }) } } }, at).id;
}

/** The Manager rules every offer states (what `managerScopeGaps` checks), in Wright's words. */
export const MANAGER_CHARTER_RULES = [
  "A page run is started and driven by the kernel, so the Manager's charter needs Read and no automate tool: kernel_automate_prepare and kernel_automate_state belong to the Hand tickets job, which needs GitHub write.",
  "Grant it no GitHub connector at all, not even read: a page run gets no GitHub token, and with the github grant every gh call in it is denied; without it the run's git and gh use the kernel's own sign-in.",
  `A page run inherits the Manager's never list, so leave ${PAGE_RUN_NEEDS.join(", ")} off it: each push and pull request write is still held for the owner's approval.`,
  "Never grant Skill, a merge tool (kernel_automate_merge_check, kernel_merge_approval_request), a charter-editing tool (kernel_agent_create, kernel_agent_update) or a bash or Loomwright shell prefix.",
  "The kernel refuses to assign a charter that breaks any of these and names the conflict.",
  "To answer the run questions the owner allows (D57), the charter grants kernel_run_question_answer, kernel_run_question_escalate and kernel_run_next_suggest; the kernel wakes the Manager on run events and checks every answer against the owner's settings. A card with several questions is answered all at once, with answers: one option per question in card order (D89).",
].join(" ");

/** A crew member the owner may make a project's Manager now, with no new charter. */
export interface ManagerCandidate {
  readonly agent: string;
  readonly name: string;
  /** How many saved projects it manages already (an existing Manager is listed first). */
  readonly manages: number;
}

/** The most candidates the page lists. */
export const MAX_MANAGER_CANDIDATES = 10;

/**
 * The crew members the owner may assign to workspace `workspaceId`'s empty slot with one click ("Use <name>"): every
 * registered crew member the slot write would take now, so on, unarchived, not Wright, and with no `managerScopeGaps`.
 * Existing Managers come first (most projects first), then by id; at most `MAX_MANAGER_CANDIDATES`. The list is a
 * convenience: the owner's `PUT …/manager` re-checks everything, and nothing here writes.
 */
export function managerCandidates(store: Store, workspaceId: number): ManagerCandidate[] {
  const rows = store
    .prepare<[string], { id: string; display_name: string | null; manages: number }>(
      `SELECT a.id, a.display_name, (SELECT count(*) FROM loomwright_project_crew c JOIN saved_workspaces w ON w.id = c.workspace_id WHERE c.manager = a.id) AS manages
         FROM agents a WHERE a.status = 'active' AND a.archived_at IS NULL AND a.id <> ? ORDER BY manages DESC, a.id`,
    )
    .all(WRIGHT_ID);
  const out: ManagerCandidate[] = [];
  for (const row of rows) {
    if (projectManager(store, workspaceId)?.manager === row.id || managerScopeGaps(store, row.id).length > 0) continue;
    out.push({ agent: row.id, name: (row.display_name ?? row.id).slice(0, 80), manages: row.manages });
    if (out.length === MAX_MANAGER_CANDIDATES) break;
  }
  return out;
}

/** Where a project's Manager stands, as the Loomwright page shows it (`GET /loomwright/workspaces/:id/manager`). */
export type ManagerStatus =
  /** The slot names a Manager. */
  | { readonly state: "assigned"; readonly manager: string; readonly set_at: string }
  /** Wright has the offer and has not finished its turn on it. */
  | { readonly state: "drafting"; readonly offer_queue_id: number; readonly offered_at: string; readonly thread_id: number | null }
  /** Wright's charter draft waits for the owner's decision in Approvals. */
  | { readonly state: "draft_waiting"; readonly approval_id: number; readonly name: string | null; readonly agent: string | null }
  /** The owner approved a drafted crew member that is not assigned yet. */
  | { readonly state: "draft_approved"; readonly approval_id: number; readonly agent: string; readonly name: string | null }
  /** No Manager and nothing under way: the next owner act (automation on, or "ask Wright again") sends an offer. */
  | {
      readonly state: "none";
      readonly last_offer: { readonly queue_id: number; readonly offered_at: string; readonly ended: "denied" | "no_draft" } | null;
      /** Crew members the owner may assign now with no new charter (`managerCandidates`). */
      readonly candidates: readonly ManagerCandidate[];
    };

/** The workspace's offers' `source_ref`s: `lw-manager-offer:<id>` for the first, `…:<id>:<n>` for each later one. */
function offersOf(store: Store, workspaceId: number): { readonly id: number; readonly enqueued_at: string; readonly status: string }[] {
  return store
    .prepare<[string, string], { id: number; enqueued_at: string; status: string }>("SELECT id, enqueued_at, status FROM event_queue WHERE source_ref = ? OR source_ref LIKE ? ORDER BY id DESC")
    .all(`${MANAGER_OFFER_REF}:${workspaceId}`, `${MANAGER_OFFER_REF}:${workspaceId}:%`);
}

/** A held `kernel_agent_create` card's proposed crew member id and display name, read as data. */
function draftOf(payloadJson: string): { readonly agent: string | null; readonly name: string | null } {
  try {
    const input = (JSON.parse(payloadJson) as { input?: { charter?: { id?: unknown; display_name?: unknown } } }).input;
    const c = input?.charter;
    return { agent: typeof c?.id === "string" ? c.id : null, name: typeof c?.display_name === "string" ? c.display_name.slice(0, 80) : null };
  } catch {
    return { agent: null, name: null };
  }
}

/**
 * Where workspace `workspaceId`'s Manager stands. After the newest offer: a pending `kernel_agent_create` card of
 * Wright's is `draft_waiting`; while the offer's message is queued or Wright's turn on it runs, `drafting` (with the
 * chat thread it landed in); an approved create whose crew member exists and fills no slot here is `draft_approved`;
 * otherwise `none`, saying whether the last draft was denied. Honest limit: any create card Wright raises after the
 * offer counts, so a crew member drafted for another reason in that window shows here, under its own name.
 */
export function managerStatus(store: Store, workspaceId: number): ManagerStatus {
  const slot = projectManager(store, workspaceId);
  if (slot !== undefined) return { state: "assigned", manager: slot.manager, set_at: slot.set_at };
  const offer = offersOf(store, workspaceId)[0];
  if (offer === undefined) return { state: "none", last_offer: null, candidates: managerCandidates(store, workspaceId) };
  const creates = store
    .prepare<[string], { id: number; status: string; payload_json: string }>(
      "SELECT id, status, payload_json FROM approvals WHERE action = 'kernel_agent_create' AND requesting_agent = 'wright' AND requested_at >= ? ORDER BY id DESC",
    )
    .all(offer.enqueued_at);
  const pending = creates.find((c) => c.status === "pending");
  if (pending !== undefined) return { state: "draft_waiting", approval_id: pending.id, ...draftOf(pending.payload_json) };
  const message = store
    .prepare<[number], { status: string; thread_id: number | null }>(
      "SELECT m.status, t.thread_id FROM brain_messages m LEFT JOIN brain_message_threads t ON t.message_id = m.id WHERE m.queue_id = ?",
    )
    .get(offer.id);
  if (offer.status === "pending" || message?.status === "queued" || message?.status === "running") {
    return { state: "drafting", offer_queue_id: offer.id, offered_at: offer.enqueued_at, thread_id: message?.thread_id ?? null };
  }
  const latest = creates[0];
  if (latest !== undefined && latest.status === "approved") {
    const drafted = draftOf(latest.payload_json);
    if (drafted.agent !== null && getAgent(store, drafted.agent) !== undefined) return { state: "draft_approved", approval_id: latest.id, agent: drafted.agent, name: drafted.name };
  }
  return {
    state: "none",
    last_offer: { queue_id: offer.id, offered_at: offer.enqueued_at, ended: latest !== undefined && latest.status !== "approved" ? "denied" : "no_draft" },
    candidates: managerCandidates(store, workspaceId),
  };
}

/**
 * The setup offer: ONE message to Wright asking it to draft workspace `workspaceId`'s Manager. Sent only on an owner
 * act (turning automation on, `automate` set to Ask or Auto; or the page's "Ask Wright again",
 * `POST /loomwright/workspaces/:id/manager/offer`), and only while `managerStatus` reads `none`: never while a Manager
 * is assigned, an offer is still with Wright, a draft waits in Approvals or an approved one waits to be assigned. So a
 * denied draft can be asked for again, and nothing loops: each offer needs its own owner act. The first offer's
 * `source_ref` is `lw-manager-offer:<id>`, each later one `lw-manager-offer:<id>:<n>`. Answers whether it queued.
 */
export function offerManagerSetup(store: Store, workspaceId: number, at: Date): boolean {
  if (managerStatus(store, workspaceId).state !== "none") return false;
  const ws = savedWorkspace(store, workspaceId);
  if (ws === undefined) return false;
  const earlier = offersOf(store, workspaceId).length;
  const existing = store.prepare<[], string>("SELECT DISTINCT manager FROM loomwright_project_crew WHERE workspace_id IN (SELECT id FROM saved_workspaces) ORDER BY manager").pluck().all();
  const proposal =
    existing.length > 0
      ? `Propose ${existing.join(" or ")}, already a Manager of another project, unless the owner wants a different one: the owner assigns an existing Manager on the Loomwright page with one click (Use <name>), so draft a new charter only if the owner asks for one`
      : `Draft a new crew member's charter with kernel_agent_create (proposed name "${PROPOSED_MANAGER_NAME}", which the owner can change)`;
  const text = [
    `The owner turned on automation for the Loomwright project ${ws.path} (workspace ${workspaceId}), which has no Manager.`,
    earlier > 0 ? "The owner did not take the last draft; draft again." : "",
    `${proposal}. A Manager owns the project's /automate runs started from the Loomwright page; the kernel runs them as the Manager's sessions, and later the Manager may answer the questions the owner allows.`,
    MANAGER_CHARTER_RULES,
    "Nothing is created or assigned until the owner approves; the owner assigns the Manager on the Loomwright page.",
  ]
    .filter((s) => s !== "")
    .join(" ");
  const sourceRef = earlier === 0 ? `${MANAGER_OFFER_REF}:${workspaceId}` : `${MANAGER_OFFER_REF}:${workspaceId}:${earlier + 1}`;
  return enqueueEvent(store, { kind: "message", payload: { text, agent: WRIGHT_ID }, sourceRef }, at).created;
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
