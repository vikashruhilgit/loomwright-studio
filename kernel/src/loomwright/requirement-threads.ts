// D135: a requirements conversation with Loomwright's `/product-owner`, owned by the kernel (invariant 2).
//
// A thread is one conversation in one saved project (`requirement_threads`, migration 42); a turn is one of the owner's
// messages and the kernel session that answers it (`requirement_turns`).
//
// - The first turn starts `/loomwright:product-owner feature: "<the owner's words>" [--brainstorm]` (`firstPrompt`).
//   A Discuss of an existing file names it in those words (`Refine the existing requirement <path>: …`).
// - Every later turn starts a NEW session that continues the previous turn's SDK conversation (`continueFrom`, the
//   brain threads' mechanism), with the owner's words as its prompt. One turn runs at a time (`turn_running`).
// - Each session starts exactly as a cockpit start of the `product-owner` command would: the policy derived from the
//   installed declaration (`cockpitStartPolicy`), agent `wright`, Wright's model and permission mode (the owner's
//   settings), the run provider, the checkout as cwd, and the repo's claim holder for an outward start. So the session
//   manager's admission, budget, rail, Stop, Kill and the kill switch apply, the product-owner's `AskUserQuestion` is
//   held as an owner-question card, and Loomwright's declared approval steps (its `meta-publish` included) are held as
//   approval cards. The kernel adds no hold and removes none (invariant 3).
// - When the session ends, the turn row records its status and its final message (`reply`), then the meta mirror is
//   fetched again so a publish shows in the lists. A kernel that stopped mid-turn leaves the row `running`: the next
//   read closes it from its session's row as `lost` (its reply was never recorded). Nothing here ever starts a turn
//   by itself.
//
// Mechanism only (invariant 1): no model, limit or flag ships here; the brainstorm switch is the owner's per thread.
// The owner's words go into the prompt as the owner's (they are the principal), quoted; nothing a session wrote is ever
// put into a prompt by the kernel. Imports no Agent SDK and no session manager (the start function is injected).
import { hostname } from "node:os";
import { isKillSwitchEngaged } from "../api/kill-switch.js";
import { errorMessage } from "../loop/internal.js";
import { studioClaimHolder } from "../sessions/kernel-env.js";
import { hasEnded } from "../sessions/types.js";
import type { SessionHandle, SessionStatus } from "../sessions/types.js";
import type { Store } from "../store/store.js";
import { cockpitStartPolicy, startEffect } from "./action-policy.js";
import { COCKPIT_RUN_AGENT, cockpitActionsOf } from "./actions.js";
import type { CockpitActionDeps } from "./actions.js";
import { checkoutSnapshot, isRequirementPath, walkCheckoutRequirements } from "./requirements.js";
import { metaReadOf } from "./meta-mirror.js";

/** The Loomwright command a conversation runs. */
export const PRODUCT_OWNER_COMMAND = "product-owner";
/** The flag the owner's Brainstorm switch adds. */
export const BRAINSTORM_FLAG = "--brainstorm";
/** The longest message the owner may send in one turn. */
export const MAX_TURN_TEXT = 8000;
/** The longest title kept (the first message, on one line). */
const MAX_TITLE = 120;
/** The longest reply kept on a turn row. */
export const MAX_REPLY = 64_000;
/** The most threads one list read returns (newest first). */
export const MAX_THREADS_LISTED = 100;

export type ThreadStatus = "open" | "closed";
export type TurnStatus = "running" | "done" | "failed" | "stopped" | "lost";

export interface RequirementThreadRow {
  readonly id: number;
  readonly workspace_id: number;
  readonly title: string;
  readonly refines: string | null;
  readonly brainstorm: number;
  readonly snapshot_json: string;
  readonly status: ThreadStatus;
  readonly created_at: string;
  readonly updated_at: string;
}

export interface RequirementTurnRow {
  readonly id: number;
  readonly thread_id: number;
  readonly text: string;
  readonly session_id: number | null;
  readonly status: TurnStatus;
  readonly outcome: string | null;
  readonly reply: string | null;
  readonly started_at: string;
  readonly ended_at: string | null;
}

/** What the module is given: the cockpit's own deps (its target, session start and Wright's settings), and a mirror fetch. */
export interface RequirementThreadDeps {
  readonly actions: CockpitActionDeps;
  /** Fetch the workspace's meta mirror again (after a turn ends); absent: none. */
  readonly metaFetch?: (workspaceId: number) => void;
}

export type ThreadRefusal =
  | "workspace_unknown"
  | "workspace_unavailable"
  | "loomwright_unavailable"
  | "action_unknown"
  | "policy_blocked"
  | "kill_switch"
  | "invalid_input"
  | "thread_unknown"
  | "thread_closed"
  | "turn_running"
  | "not_continuable"
  | "wright_settings_unreadable"
  | "session_not_started";

export type ThreadAnswer = { readonly ok: true; readonly thread: RequirementThreadRow; readonly turn: RequirementTurnRow } | { readonly ok: false; readonly error: ThreadRefusal; readonly message: string };

const refuse = (error: ThreadRefusal, message: string): { readonly ok: false; readonly error: ThreadRefusal; readonly message: string } => ({ ok: false, error, message });

/** The owner's words, checked: a non-empty string of at most `MAX_TURN_TEXT` characters with no NUL. */
export function turnText(v: unknown): string | undefined {
  if (typeof v !== "string") return undefined;
  const text = v.replace(/\r\n?/g, "\n").trim();
  if (text === "" || text.length > MAX_TURN_TEXT || text.includes("\u0000")) return undefined;
  return text;
}

/** `text` inside a double-quoted prompt argument: backslashes and quotes escaped. */
function quoted(text: string): string {
  return `"${text.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
}

/** The flag words a thread's sessions start with (the policy is derived from them). */
export function threadArgs(brainstorm: boolean): readonly string[] {
  return brainstorm ? [BRAINSTORM_FLAG] : [];
}

/** The first turn's prompt: `/loomwright:product-owner feature: "<words>" [--brainstorm]`, naming the file a Discuss refines. */
export function firstPrompt(text: string, brainstorm: boolean, refines: string | null): string {
  const feature = refines === null ? text : `Refine the existing requirement ${refines}: ${text}`;
  return [`/loomwright:${PRODUCT_OWNER_COMMAND}`, "feature:", quoted(feature), ...threadArgs(brainstorm)].join(" ");
}

/** A thread's title: its first words on one line, clipped. */
function titleOf(text: string): string {
  const line = text.replace(/\s+/g, " ").trim();
  return line.length <= MAX_TITLE ? line : `${line.slice(0, MAX_TITLE - 1)}…`;
}

export function getThread(store: Store, id: number): RequirementThreadRow | undefined {
  return store.prepare<[number], RequirementThreadRow>("SELECT * FROM requirement_threads WHERE id = ?").get(id);
}

export function threadTurns(store: Store, threadId: number): RequirementTurnRow[] {
  return store.prepare<[number], RequirementTurnRow>("SELECT * FROM requirement_turns WHERE thread_id = ? ORDER BY id").all(threadId);
}

function getTurn(store: Store, id: number): RequirementTurnRow {
  return store.prepare<[number], RequirementTurnRow>("SELECT * FROM requirement_turns WHERE id = ?").get(id) as RequirementTurnRow;
}

/** The session start a thread's turns run under, or why there is none (the cockpit's own checks, in its order). */
function startShape(deps: RequirementThreadDeps, workspaceId: number, brainstorm: boolean) {
  const target = deps.actions.targetOf(workspaceId);
  if ("error" in target) {
    const code: ThreadRefusal = target.error === "workspace_unknown" || target.error === "workspace_unavailable" ? target.error : "loomwright_unavailable";
    return refuse(code, target.message);
  }
  const action = cockpitActionsOf(target.contract).find((a) => a.name === PRODUCT_OWNER_COMMAND && a.kind === "command");
  if (action === undefined || action.declaration === null) return refuse("action_unknown", `the installed Loomwright declares no ${PRODUCT_OWNER_COMMAND} command`);
  if (action.blocked_scripts.length > 0) return refuse("policy_blocked", `${PRODUCT_OWNER_COMMAND} needs scripts Studio never admits: ${action.blocked_scripts.join(", ")}`);
  if ((deps.actions.killSwitchEngaged ?? (() => isKillSwitchEngaged(deps.actions.store)))()) return refuse("kill_switch", "the kill switch is engaged, so no session starts");
  const settings = deps.actions.wrightSettings();
  if (settings === undefined) return refuse("wright_settings_unreadable", "Wright's model and permission mode can't be read, so no session started");
  const args = threadArgs(brainstorm);
  const outward = startEffect(action.declaration, args) === "outward";
  return {
    ok: true as const,
    target,
    params: {
      agent: COCKPIT_RUN_AGENT,
      model: settings.model,
      permissionMode: settings.permissionMode,
      cwd: target.workspace.path,
      policy: cockpitStartPolicy(action.declaration, args).policy,
      authUse: "run" as const,
      ...(outward && typeof target.workspace.repo === "string" ? { claimHolder: studioClaimHolder(target.workspace.repo, hostname()) } : {}),
    },
  };
}

/** Record turn `turnId`'s end from its session, unless the turn was already closed. */
function closeTurn(store: Store, turnId: number, status: TurnStatus, outcome: string, reply: string | null, at: string): void {
  store.transaction(() => {
    const changed = store
      .prepare<[string, string, string | null, string, number]>("UPDATE requirement_turns SET status = ?, outcome = ?, reply = ?, ended_at = ? WHERE id = ? AND status = 'running'")
      .run(status, outcome, reply === null ? null : reply.slice(0, MAX_REPLY), at, turnId).changes;
    if (changed > 0) store.prepare<[string, number]>("UPDATE requirement_threads SET updated_at = ? WHERE id = (SELECT thread_id FROM requirement_turns WHERE id = ?)").run(at, turnId);
  });
}

const SESSION_TURN: Partial<Record<SessionStatus, TurnStatus>> = { completed: "done", stopped: "stopped" };

/** Start one turn's session and watch its end. */
async function runTurn(deps: RequirementThreadDeps, thread: RequirementThreadRow, turnId: number, prompt: string, continueFrom: number | null): Promise<ThreadAnswer> {
  const shape = startShape(deps, thread.workspace_id, thread.brainstorm === 1);
  const store = deps.actions.store;
  const at = (): string => deps.actions.now().toISOString();
  if (!shape.ok) {
    closeTurn(store, turnId, "failed", `${shape.error}: ${shape.message}`, null, at());
    return shape;
  }
  let handle: SessionHandle;
  try {
    handle = await deps.actions.sessions.startSession({ ...shape.params, prompt, ...(continueFrom === null ? {} : { continueFrom }) });
  } catch (err) {
    const code = typeof (err as { code?: unknown }).code === "string" ? `${(err as { code: string }).code}: ` : "";
    const message = `${code}${errorMessage(err)}`;
    closeTurn(store, turnId, "failed", `session_not_started: ${message}`, null, at());
    return refuse("session_not_started", message);
  }
  store.prepare<[number, number]>("UPDATE requirement_turns SET session_id = ? WHERE id = ?").run(handle.id, turnId);
  liveHandles(store).add(turnId);
  void handle.done
    .then(async (status) => {
      const reply = status === "completed" ? await handle.result.catch(() => null) : null;
      closeTurn(store, turnId, SESSION_TURN[status] ?? "failed", `the session ended ${status}`, reply, at());
    })
    .catch((err: unknown) => closeTurn(store, turnId, "failed", `session_error: ${errorMessage(err)}`, null, at()))
    .finally(() => {
      liveHandles(store).delete(turnId);
      deps.metaFetch?.(thread.workspace_id);
    });
  return { ok: true, thread: getThread(store, thread.id) as RequirementThreadRow, turn: getTurn(store, turnId) };
}

/** The owner starts a conversation in workspace `workspaceId`. */
export async function startRequirementThread(deps: RequirementThreadDeps, input: { readonly workspaceId: number; readonly text: unknown; readonly brainstorm?: unknown; readonly refines?: unknown }): Promise<ThreadAnswer> {
  const text = turnText(input.text);
  if (text === undefined) return refuse("invalid_input", `the message must be 1 to ${MAX_TURN_TEXT} characters`);
  if (input.brainstorm !== undefined && typeof input.brainstorm !== "boolean") return refuse("invalid_input", "brainstorm must be true or false");
  const brainstorm = input.brainstorm !== false;
  let refines: string | null = null;
  if (input.refines !== undefined && input.refines !== null) {
    if (typeof input.refines !== "string" || !isRequirementPath(input.refines)) return refuse("invalid_input", "refines must be a requirement file path (.supervisor/requirements/….md)");
    refines = input.refines;
  }
  // Every check before any row: a refused start leaves nothing behind.
  const shape = startShape(deps, input.workspaceId, brainstorm);
  if (!shape.ok) return shape;
  const store = deps.actions.store;
  const now = deps.actions.now().toISOString();
  const snapshot = JSON.stringify(checkoutSnapshot(shape.target.workspace.path));
  const { threadId, turnId } = store.transaction(() => {
    const threadId = Number(
      store
        .prepare<[number, string, string | null, number, string, string, string]>("INSERT INTO requirement_threads (workspace_id, title, refines, brainstorm, snapshot_json, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 'open', ?, ?)")
        .run(input.workspaceId, titleOf(text), refines, brainstorm ? 1 : 0, snapshot, now, now).lastInsertRowid,
    );
    const turnId = Number(store.prepare<[number, string, string]>("INSERT INTO requirement_turns (thread_id, text, status, started_at) VALUES (?, ?, 'running', ?)").run(threadId, text, now).lastInsertRowid);
    return { threadId, turnId };
  });
  return runTurn(deps, getThread(store, threadId) as RequirementThreadRow, turnId, firstPrompt(text, brainstorm, refines), null);
}

/** The owner replies in thread `threadId`: a new session continuing the last turn's conversation. */
export async function replyRequirementThread(deps: RequirementThreadDeps, input: { readonly threadId: number; readonly text: unknown }): Promise<ThreadAnswer> {
  const store = deps.actions.store;
  reconcileRequirementTurns(deps);
  const thread = getThread(store, input.threadId);
  if (thread === undefined) return refuse("thread_unknown", `no requirements conversation ${input.threadId}`);
  if (thread.status !== "open") return refuse("thread_closed", "this conversation is closed; start a new one");
  const text = turnText(input.text);
  if (text === undefined) return refuse("invalid_input", `the message must be 1 to ${MAX_TURN_TEXT} characters`);
  const turns = threadTurns(store, thread.id);
  if (turns.some((t) => t.status === "running")) return refuse("turn_running", "the product-owner is still working on the last message; answer its questions, or Stop it first");
  const last = [...turns].reverse().find((t) => t.session_id !== null);
  if (last === undefined || last.session_id === null) return refuse("not_continuable", "no earlier session of this conversation ran, so there is nothing to continue; start a new conversation");
  const session = deps.actions.sessions.getSession(last.session_id);
  if (session === undefined || !hasEnded(session.status) || session.status === "interrupted" || session.status === "orphaned") {
    return refuse("not_continuable", `the last session (${last.session_id}) is ${session?.status ?? "gone"} and can't be continued; start a new conversation`);
  }
  const shape = startShape(deps, thread.workspace_id, thread.brainstorm === 1);
  if (!shape.ok) return shape;
  const now = deps.actions.now().toISOString();
  const turnId = Number(store.prepare<[number, string, string]>("INSERT INTO requirement_turns (thread_id, text, status, started_at) VALUES (?, ?, 'running', ?)").run(thread.id, text, now).lastInsertRowid);
  return runTurn(deps, thread, turnId, text, last.session_id);
}

/** The owner closes thread `threadId` (kept, never deleted). Refused while a turn runs. */
export function closeRequirementThread(deps: RequirementThreadDeps, threadId: number): { readonly ok: true; readonly thread: RequirementThreadRow } | { readonly ok: false; readonly error: ThreadRefusal; readonly message: string } {
  const store = deps.actions.store;
  reconcileRequirementTurns(deps);
  const thread = getThread(store, threadId);
  if (thread === undefined) return refuse("thread_unknown", `no requirements conversation ${threadId}`);
  if (threadTurns(store, threadId).some((t) => t.status === "running")) return refuse("turn_running", "Stop the running turn first");
  store.prepare<[string, number]>("UPDATE requirement_threads SET status = 'closed', updated_at = ? WHERE id = ?").run(deps.actions.now().toISOString(), threadId);
  return { ok: true, thread: getThread(store, threadId) as RequirementThreadRow };
}

/**
 * Close every `running` turn whose session has ended but whose end this process never recorded (the kernel stopped
 * mid-turn), as `lost`, from the session row's status. A turn with no session yet and no live start is left as is
 * only while it is fresh: a start that never recorded a session (the kernel died between the row and the start)
 * becomes `lost` too once its session would have been recorded (`STARTING_GRACE_MS`).
 */
export function reconcileRequirementTurns(deps: RequirementThreadDeps): void {
  const store = deps.actions.store;
  const now = deps.actions.now();
  for (const t of store.prepare<[], RequirementTurnRow>("SELECT * FROM requirement_turns WHERE status = 'running'").all()) {
    if (t.session_id === null) {
      if (now.getTime() - Date.parse(t.started_at) > STARTING_GRACE_MS) closeTurn(store, t.id, "lost", "no session was recorded for this turn (Studio stopped while starting it)", null, now.toISOString());
      continue;
    }
    const s = deps.actions.sessions.getSession(t.session_id);
    if (s === undefined) closeTurn(store, t.id, "lost", `session ${t.session_id} is gone`, null, now.toISOString());
    else if (hasEnded(s.status) && !liveHandles(store).has(t.id)) closeTurn(store, t.id, "lost", `the session ended ${s.status} while Studio was not recording it, so its reply was lost`, null, now.toISOString());
  }
}

/** How long a turn may sit with no session recorded before a read calls it lost. */
export const STARTING_GRACE_MS = 10 * 60_000;

/**
 * Per store, the turns whose session this process started and whose end it has not recorded yet (its `handle.done`
 * may have resolved while the reply's await has not). A reconcile must never call one of them lost.
 */
const LIVE_HANDLES = new WeakMap<Store, Set<number>>();

function liveHandles(store: Store): Set<number> {
  let set = LIVE_HANDLES.get(store);
  if (set === undefined) LIVE_HANDLES.set(store, (set = new Set()));
  return set;
}

/** One thread as the list shows it. */
export interface ThreadSummary {
  readonly id: number;
  readonly title: string;
  readonly refines: string | null;
  readonly brainstorm: boolean;
  readonly status: ThreadStatus;
  readonly created_at: string;
  readonly updated_at: string;
  readonly turns: number;
  /** The last turn's status, or null with none. */
  readonly last_turn: TurnStatus | null;
  /** Every session this thread started (its pending cards are those whose requesting session is one of them). */
  readonly session_ids: readonly number[];
}

function summaryOf(store: Store, t: RequirementThreadRow): ThreadSummary {
  const turns = threadTurns(store, t.id);
  return {
    id: t.id,
    title: t.title,
    refines: t.refines,
    brainstorm: t.brainstorm === 1,
    status: t.status,
    created_at: t.created_at,
    updated_at: t.updated_at,
    turns: turns.length,
    last_turn: turns.at(-1)?.status ?? null,
    session_ids: turns.flatMap((x) => (x.session_id === null ? [] : [x.session_id])),
  };
}

/** Workspace `workspaceId`'s threads, newest first (at most `MAX_THREADS_LISTED`). */
export function listRequirementThreads(deps: RequirementThreadDeps, workspaceId: number): ThreadSummary[] {
  reconcileRequirementTurns(deps);
  const store = deps.actions.store;
  return store
    .prepare<[number, number], RequirementThreadRow>("SELECT * FROM requirement_threads WHERE workspace_id = ? ORDER BY updated_at DESC, id DESC LIMIT ?")
    .all(workspaceId, MAX_THREADS_LISTED)
    .map((t) => summaryOf(store, t));
}

/** A file this thread's sessions created or changed in the checkout, and whether the meta branch holds the same bytes. */
export interface ThreadFile {
  readonly path: string;
  readonly change: "created" | "changed";
  readonly published: boolean;
}

/** One thread as its page shows it. */
export interface ThreadView extends ThreadSummary {
  readonly workspace_id: number;
  readonly turns_list: readonly RequirementTurnRow[];
  readonly files: readonly ThreadFile[];
  /** The live turn's session status (a running turn only), for the page's Stop. */
  readonly live_session: { readonly id: number; readonly status: string } | null;
}

/** Thread `threadId`'s page read, or undefined when there is no such thread. */
export function requirementThreadView(deps: RequirementThreadDeps, threadId: number, workspacePath: string): ThreadView | undefined {
  reconcileRequirementTurns(deps);
  const store = deps.actions.store;
  const t = getThread(store, threadId);
  if (t === undefined) return undefined;
  const turns = threadTurns(store, t.id);
  let snapshot: Record<string, string> = {};
  try {
    const parsed: unknown = JSON.parse(t.snapshot_json);
    if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) snapshot = parsed as Record<string, string>;
  } catch {
    // An unreadable snapshot lists every checkout file as created: more, never fewer.
  }
  const walk = walkCheckoutRequirements(workspacePath);
  const { read } = metaReadOf(store.dataDir, { id: t.workspace_id, path: workspacePath });
  const onMeta = new Map(read !== undefined && read.ok ? read.meta.requirements.map((e) => [e.path, e.id] as const) : []);
  const files: ThreadFile[] = [];
  if (walk.ok) {
    for (const f of walk.files) {
      const before = snapshot[f.path];
      if (before === f.id) continue;
      const metaId = onMeta.get(f.path);
      files.push({ path: f.path, change: before === undefined ? "created" : "changed", published: metaId !== undefined && metaId === (metaId.length === 64 ? f.id256 : f.id) });
    }
  }
  const running = turns.find((x) => x.status === "running" && x.session_id !== null);
  const session = running?.session_id == null ? undefined : deps.actions.sessions.getSession(running.session_id);
  return {
    ...summaryOf(store, t),
    workspace_id: t.workspace_id,
    turns_list: turns,
    files,
    live_session: running?.session_id == null || session === undefined ? null : { id: running.session_id, status: session.status },
  };
}
