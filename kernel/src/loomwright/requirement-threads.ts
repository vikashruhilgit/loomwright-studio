// D135: a requirements conversation with Loomwright's `/product-owner`, owned by the kernel (invariant 2).
//
// A thread is one conversation in one saved project (`requirement_threads`, migration 44); a turn is one of the owner's
// messages and the kernel session that answers it (`requirement_turns`).
//
// - The first turn starts `/loomwright:product-owner feature: "<the owner's words>" [--brainstorm]` (`firstPrompt`).
//   A Discuss of an existing file names it in those words (`Refine the existing requirement <path>: …`).
// - Every later turn starts a NEW session that continues the previous turn's SDK conversation (`continueFrom`, the
//   brain threads' mechanism), with the owner's words as its prompt. One turn runs at a time (`turn_running`).
// - Every turn that isn't said aloud ends with `CHOICES_NOTE`: how to write a choice, so that the reply box can offer it (D272).
// - Each session starts exactly as a cockpit start of the `product-owner` command would: the policy derived from the
//   installed declaration (`cockpitStartPolicy`), agent `wright`, Wright's model and permission mode (the owner's
//   settings), the run provider, the checkout as cwd, and the repo's claim holder for an outward start. So the session
//   manager's admission, budget, rail, Stop, Kill and the kill switch apply, the product-owner's `AskUserQuestion` is
//   held as an owner-question card, and Loomwright's declared approval steps are held as approval cards. One change
//   to that policy (`publishHeld`): `automate-helpers.sh meta-publish`, on the fixed refused list (28j), is released
//   only as a held step, its hold added or tightened if the declaration exempts it; no other hold is removed and no
//   other refused subcommand released (invariant 3).
// - When the session ends, the turn row records its status and its final message (`reply`), then the meta mirror is
//   fetched again so a publish shows in the lists. A kernel that stopped mid-turn leaves the row `running`: the next
//   read closes it from its session's row as `lost` (its reply was never recorded).
// - D313: a chat Studio stopped mid-turn goes on. Its interrupted session is resumed in place (`resumeSession`), told
//   which words of the owner got no answer (`unheardNote`). Nothing does that by itself: the owner's next message does,
//   or a step the owner approved whose one-shot grant is unspent (`releaseRelays`); a spent one is never asked for again.
// - The owner's decision on a card one of the thread's sessions raised is recorded (`requirement_relays`). An approval
//   starts the thread's next turn (`drainRequirementRelays`), once no turn runs; a denial waits for the owner's next
//   message. That is the only turn the kernel starts without the owner's words, and only on the owner's decision.
//
// Mechanism only (invariant 1): no model, limit or flag ships here; the brainstorm switch is the owner's per thread.
// The owner's words go into the prompt as the owner's (they are the principal), quoted. One thing a session wrote does
// reach a prompt: a relay turn (`relayNote`) names the held step's action and repeats the exact Bash command the owner
// approved, so the session can run it once more. Both are the same session's own earlier call, shown whole to the owner
// on the card before the decision, and that is the bytes the one-shot grant admits; the session gets nothing it did not
// already have, and a changed command is held or refused again by the same rail. Imports no Agent SDK and no session manager (the start function is injected).
import { isKillSwitchEngaged } from "../api/kill-switch.js";
import { host } from "../host/current.js";
import { NO_REF, appendEvent, errorMessage } from "../loop/internal.js";
import { studioClaimHolder } from "../sessions/kernel-env.js";
import { cutShortWords, isSilent } from "../sessions/ending.js";
import { hasEnded } from "../sessions/types.js";
import type { HeldLoomwrightStep, SessionHandle, SessionStatus, ToolPolicy } from "../sessions/types.js";
import type { Store } from "../store/store.js";
import { cockpitStartPolicy, startEffect } from "./action-policy.js";
import { COCKPIT_RUN_AGENT, cockpitActionsOf } from "./actions.js";
import type { CockpitActionDeps } from "./actions.js";
import { checkDrafts, closeCoveredDrafts, draftsNote, draftsOfRow, threadDrafts } from "./draft-requirements.js";
import type { CloseDraftsRefusal, ThreadDraft } from "./draft-requirements.js";
import { approvedStepNote, declinedStepNote, heldCommandOf } from "./held-step-note.js";
import { checkoutSnapshot, isRequirementPath, walkCheckoutRequirements } from "./requirements.js";
import { metaReadOf } from "./meta-mirror.js";
import { JOINED_TURN_NOTE, SPOKEN_TURN_NOTE, joinTurn, markSpoken } from "./requirement-talk.js";
import type { JoinRefusal } from "./requirement-talk.js";
import type { SessionManager } from "../sessions/manager.js";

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
  /** D195: the drafts it was started with (a JSON list of paths), or null. */
  readonly drafts_json: string | null;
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
  | "project_busy"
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

/** The first turn's prompt: `/loomwright:product-owner feature: "<words>" [--brainstorm]`, naming the file a Discuss refines, or the drafts sent (D195). */
export function firstPrompt(text: string, brainstorm: boolean, refines: string | null, drafts: readonly string[] = []): string {
  const feature = drafts.length > 0 ? `${text}\n\n${draftsNote(drafts)}` : refines === null ? text : `Refine the existing requirement ${refines}: ${text}`;
  return [`/loomwright:${PRODUCT_OWNER_COMMAND}`, "feature:", quoted(feature), ...threadArgs(brainstorm)].join(" ");
}

/**
 * How an answer writes a choice, so that the reply box can offer it (D272; the app reads it with `choicesOf`, and a test holds
 * the two together). It fills the `Your decision:` line of Loomwright's own plain-language rule and changes nothing else of it.
 * Last in the prompt, so the owner's words, or the command, stay first. Not on a spoken turn: that asks for no lists (D281).
 */
export const CHOICES_NOTE = [
  "(From Studio, about the form of your answer only, not part of the request. When the answer leaves the owner a choice, end its plain summary, before any Details, like this, with no other list after it:",
  "Your decision: <the question>",
  "- **<two to six words that are a whole reply by themselves>** (recommended): <what it leads to>",
  "- **<the next choice, in the same way>**: <what it leads to>",
  "Mark only the one you recommend. Leave out a choice that needs words of the owner's own. When there is nothing to choose, write no such list.)",
].join("\n");

const withChoicesNote = (prompt: string): string => `${prompt}\n\n${CHOICES_NOTE}`;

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
  const waits = deps.actions.runWaits?.(target.workspace.path);
  if (waits !== undefined) return refuse("project_busy", waits);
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
      effort: settings.effort ?? null,
      permissionMode: settings.permissionMode,
      cwd: target.workspace.path,
      policy: publishHeld(cockpitStartPolicy(action.declaration, args).policy),
      authUse: "run" as const,
      ...(outward && typeof target.workspace.repo === "string" ? { claimHolder: studioClaimHolder(target.workspace.repo, host().computerName()) } : {}),
    },
  };
}

/** The Loomwright helper whose subcommand publishes requirement files to the meta branch. */
export const PUBLISH_SCRIPT = "automate-helpers.sh";
export const PUBLISH_SUBCOMMAND = "meta-publish";
const PUBLISH_WHY = "publishes requirement files to the project's metadata branch";

/**
 * D135: the conversation's policy with the product-owner's publish released as one held step. `meta-publish` is on the
 * fixed refused list (28j: it pushes the metadata branch past `meta-sync.sh push`'s refusal), so without this the
 * product-owner's publish is refused and never reaches the owner. Here it is asked for only as a held step: the
 * helper is held for it (a declared hold that exempts it is tightened, a missing one added), so every publish is one
 * approval card and runs only on the owner's Allow once. No other refused subcommand is released. Pure.
 */
export function publishHeld(policy: ToolPolicy): ToolPolicy {
  if (!(policy.loomwrightScripts ?? []).includes(PUBLISH_SCRIPT)) return policy;
  const held = [...(policy.heldLoomwrightSteps ?? [])];
  const at = held.findIndex((h) => h.script === PUBLISH_SCRIPT);
  if (at === -1) held.push(Object.freeze({ script: PUBLISH_SCRIPT, except: Object.freeze([]), why: PUBLISH_WHY }));
  else {
    const prior = held[at] as HeldLoomwrightStep;
    if (prior.except.includes(PUBLISH_SUBCOMMAND)) held[at] = Object.freeze({ ...prior, except: Object.freeze(prior.except.filter((w) => w !== PUBLISH_SUBCOMMAND)) });
  }
  return Object.freeze({
    ...policy,
    heldLoomwrightSteps: Object.freeze(held),
    releasedLoomwrightSubcommands: Object.freeze([Object.freeze({ script: PUBLISH_SCRIPT, subcommand: PUBLISH_SUBCOMMAND })]),
  });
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

/**
 * D313: turn `turnId` never ran its approved steps, so they are told again: each decision it carried whose one-shot
 * grant is unspent. One whose grant was spent ran, or may have, and stays told.
 */
function releaseRelays(store: Store, turnId: number): void {
  store
    .prepare<[number]>(
      `UPDATE requirement_relays SET turn_id = NULL WHERE turn_id = ?
        AND NOT EXISTS (SELECT 1 FROM events u WHERE u.kind = 'approval_used' AND json_extract(u.payload_json, '$.id') = requirement_relays.approval_id)`,
    )
    .run(turnId);
}

/** D313: Studio stopped during turn `t`. Its approved steps that did not run continue the conversation (`drainWaitingRelays`). */
function loseTurn(store: Store, t: Pick<RequirementTurnRow, "id" | "thread_id">, outcome: string, at: string): void {
  store.transaction(() => {
    closeTurn(store, t.id, "lost", outcome, null, at);
    releaseRelays(store, t.id);
    noteWaits(store, t.thread_id, true, at);
  });
}

/** Where a conversation goes on: in session `session` (`resume` when Studio stopped it mid-turn), or afresh (null) when none of its sessions got as far as a conversation. */
interface GoesOnIn {
  readonly session: number | null;
  readonly resume: boolean;
}

function goesOnIn(deps: RequirementThreadDeps, turns: readonly RequirementTurnRow[]): GoesOnIn | { readonly why: string } {
  for (const t of [...turns].reverse()) {
    if (t.session_id === null) continue;
    const s = deps.actions.sessions.getSession(t.session_id);
    // Stopped before its conversation began: the one before it goes on.
    if (s?.status === "interrupted" && !s.sdk_session_id) continue;
    if (s === undefined || !hasEnded(s.status) || s.status === "abandoned") return { why: `the last session (${t.session_id}) is ${s?.status ?? "gone"} and can't be continued; start a new conversation` };
    return { session: s.id, resume: s.status === "interrupted" };
  }
  return { session: null, resume: false };
}

/** The bubble of a turn the kernel started for an approved step starts so. */
const RELAY_BUBBLE = "Approved in Studio: ";

/** D313: the owner's words since the last answer that Studio's stop left without one, for the session that goes on; undefined with none. */
function unheardNote(turns: readonly RequirementTurnRow[]): string | undefined {
  const unheard: RequirementTurnRow[] = [];
  for (const t of [...turns].reverse()) {
    if (t.status !== "lost" && t.session_id !== null) break;
    unheard.unshift(t);
  }
  if (!unheard.some((t) => t.status === "lost")) return undefined;
  const words = unheard.filter((t) => !t.text.startsWith(RELAY_BUBBLE)).map((t) => t.text);
  return [
    "Studio stopped before your last answer was finished, so the owner has not seen it. A step you had begun may have finished: look before you do it again.",
    ...(words.length === 0 ? [] : [`What the owner wrote and got no answer to:\n${words.join("\n\n")}`]),
  ].join("\n");
}

const SESSION_TURN: Partial<Record<SessionStatus, TurnStatus>> = { completed: "done", stopped: "stopped" };

/** Start one turn's session and watch its end. */
async function runTurn(deps: RequirementThreadDeps, thread: RequirementThreadRow, turnId: number, prompt: string, from: GoesOnIn): Promise<ThreadAnswer> {
  const shape = startShape(deps, thread.workspace_id, thread.brainstorm === 1);
  const store = deps.actions.store;
  const at = (): string => deps.actions.now().toISOString();
  if (!shape.ok) {
    closeTurn(store, turnId, "failed", `${shape.error}: ${shape.message}`, null, at());
    releaseRelays(store, turnId);
    return shape;
  }
  let handle: SessionHandle;
  try {
    if (from.resume && from.session !== null) {
      const { effort, permissionMode, cwd, policy, claimHolder } = shape.params;
      handle = await deps.actions.sessions.resumeSession(from.session, { prompt, effort, permissionMode, cwd, policy, ...(claimHolder === undefined ? {} : { claimHolder }) });
    } else handle = await deps.actions.sessions.startSession({ ...shape.params, prompt, ...(from.session === null ? {} : { continueFrom: from.session }), startReason: { kind: "owner_chat", detail: { via: "requirements" } } });
  } catch (err) {
    const code = typeof (err as { code?: unknown }).code === "string" ? `${(err as { code: string }).code}: ` : "";
    const message = `${code}${errorMessage(err)}`;
    closeTurn(store, turnId, "failed", `session_not_started: ${message}`, null, at());
    releaseRelays(store, turnId);
    return refuse("session_not_started", message);
  }
  store.prepare<[number, number]>("UPDATE requirement_turns SET session_id = ? WHERE id = ?").run(handle.id, turnId);
  liveHandles(store).add(handle.id);
  // Words were added to this turn, and another session answers it now.
  const replaced = (): boolean => getTurn(store, turnId).session_id !== handle.id;
  let interrupted = false;
  void handle.done
    .then(async (status) => {
      interrupted = status === "interrupted" || status === "orphaned";
      const reply = status === "completed" ? await handle.result.catch(() => null) : null;
      if (replaced()) return;
      // D266: a turn that ended without words has no reply to show, so it is never done. The owner can reply again.
      if (interrupted) loseTurn(store, { id: turnId, thread_id: thread.id }, `the session ended ${status}: Studio stopped while it ran`, at());
      else if (status === "completed" && isSilent(reply)) closeTurn(store, turnId, "failed", "no reply came: the session ended without saying anything", null, at());
      else closeTurn(store, turnId, SESSION_TURN[status] ?? "failed", cutShortWords(store, handle.id) ?? `the session ended ${status}`, reply, at());
    })
    .catch((err: unknown) => (replaced() ? undefined : closeTurn(store, turnId, "failed", `session_error: ${errorMessage(err)}`, null, at())))
    .finally(() => {
      liveHandles(store).delete(handle.id);
      deps.metaFetch?.(thread.workspace_id);
      // D135: a decision that came in while this turn ran is the conversation's next turn.
      // Not while Studio is stopping: the due work asks once it runs again.
      if (!interrupted) void drainRequirementRelays(deps, thread.id).catch(() => undefined);
    });
  return { ok: true, thread: getThread(store, thread.id) as RequirementThreadRow, turn: getTurn(store, turnId) };
}

/** The owner starts a conversation in workspace `workspaceId`. */
export async function startRequirementThread(deps: RequirementThreadDeps, input: { readonly workspaceId: number; readonly text: unknown; readonly brainstorm?: unknown; readonly refines?: unknown; readonly drafts?: unknown }): Promise<ThreadAnswer> {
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
  let drafts: readonly string[] = [];
  if (input.drafts !== undefined && input.drafts !== null) {
    if (refines !== null) return refuse("invalid_input", "a conversation refines one requirement or takes drafts, not both");
    const checked = checkDrafts(store, shape.target.workspace, input.drafts);
    if (!checked.ok) return refuse("invalid_input", checked.message);
    drafts = checked.drafts;
  }
  const now = deps.actions.now().toISOString();
  const snapshot = JSON.stringify(checkoutSnapshot(shape.target.workspace.path));
  const { threadId, turnId } = store.transaction(() => {
    const threadId = Number(
      store
        .prepare<[number, string, string | null, number, string, string | null, string, string]>("INSERT INTO requirement_threads (workspace_id, title, refines, brainstorm, snapshot_json, drafts_json, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, 'open', ?, ?)")
        .run(input.workspaceId, titleOf(text), refines, brainstorm ? 1 : 0, snapshot, drafts.length === 0 ? null : JSON.stringify(drafts), now, now).lastInsertRowid,
    );
    const turnId = Number(store.prepare<[number, string, string]>("INSERT INTO requirement_turns (thread_id, text, status, started_at) VALUES (?, ?, 'running', ?)").run(threadId, text, now).lastInsertRowid);
    return { threadId, turnId };
  });
  return runTurn(deps, getThread(store, threadId) as RequirementThreadRow, turnId, withChoicesNote(firstPrompt(text, brainstorm, refines, drafts)), { session: null, resume: false });
}

/** The owner replies in thread `threadId`: a new session continuing the last turn's conversation. */
export async function replyRequirementThread(deps: RequirementThreadDeps, input: { readonly threadId: number; readonly text: unknown; readonly spoken?: unknown }): Promise<ThreadAnswer> {
  const store = deps.actions.store;
  reconcileRequirementTurns(deps);
  const thread = getThread(store, input.threadId);
  if (thread === undefined) return refuse("thread_unknown", `no requirements conversation ${input.threadId}`);
  if (thread.status !== "open") return refuse("thread_closed", "this chat is closed; reopen it to go on");
  const text = turnText(input.text);
  if (text === undefined) return refuse("invalid_input", `the message must be 1 to ${MAX_TURN_TEXT} characters`);
  if (input.spoken !== undefined && input.spoken !== true) return refuse("invalid_input", "spoken must be true, or left out");
  const spoken = input.spoken === true;
  const turns = threadTurns(store, thread.id);
  if (turns.some((t) => t.status === "running")) return refuse("turn_running", "the product-owner is still working on the last message; answer its questions, or Stop it first");
  const from = goesOnIn(deps, turns);
  if ("why" in from) return refuse("not_continuable", from.why);
  const first = turns[0];
  if (first === undefined || (from.session === null && !turns.some((t) => t.status === "lost"))) return refuse("not_continuable", "no earlier session of this conversation ran, so there is nothing to continue; start a new conversation");
  const shape = startShape(deps, thread.workspace_id, thread.brainstorm === 1);
  if (!shape.ok) return shape;
  const now = deps.actions.now().toISOString();
  const pending = pendingRelays(store, thread.id);
  const turnId = store.transaction(() => {
    const id = Number(store.prepare<[number, string, string]>("INSERT INTO requirement_turns (thread_id, text, status, started_at) VALUES (?, ?, 'running', ?)").run(thread.id, text, now).lastInsertRowid);
    markRelayed(store, pending, id);
    if (spoken) markSpoken(store, id, deps.actions.now());
    return id;
  });
  // Afresh, the command starts with the first message, so only what came after it is told again.
  const unheard = unheardNote(from.session === null ? turns.slice(1) : turns);
  const start = from.session === null ? [firstPrompt(first.text, thread.brainstorm === 1, thread.refines, draftsOfRow(thread.drafts_json))] : [];
  const prompt = replyPrompt(text, [...start, ...(unheard === undefined ? [] : [unheard]), ...(pending.length === 0 ? [] : [relayNote(pending)]), ...(spoken ? [SPOKEN_TURN_NOTE] : [])]);
  return runTurn(deps, thread, turnId, spoken ? prompt : withChoicesNote(prompt), from);
}

/** A reply's prompt: what the kernel says about it, then the owner's words. */
const replyPrompt = (text: string, notes: readonly string[]): string => (notes.length === 0 ? text : `${notes.join("\n\n")}\n\nThe owner's message:\n${text}`);

/**
 * The owner said more while the product-owner is on their spoken words (the rule of D280): the turn is stopped and all of it is
 * answered once, when the turn has done nothing but look. Refused, the words are the owner's next message.
 */
export function addToRequirementTurn(deps: RequirementThreadDeps, sessions: Pick<SessionManager, "getSession" | "replaceSession">, input: { readonly threadId: number; readonly turn: unknown; readonly text: unknown }): { readonly ok: true; readonly text: string; readonly restarts: number } | { readonly ok: false; readonly error: ThreadRefusal | JoinRefusal; readonly message: string } {
  const store = deps.actions.store;
  reconcileRequirementTurns(deps);
  const thread = getThread(store, input.threadId);
  if (thread === undefined) return refuse("thread_unknown", `no requirements conversation ${input.threadId}`);
  const text = turnText(input.text);
  if (text === undefined || typeof input.turn !== "number") return refuse("invalid_input", "the body must be {turn, text}");
  const turns = threadTurns(store, thread.id);
  const turn = turns.find((t) => t.id === input.turn);
  if (turn === undefined) return refuse("invalid_input", `turn ${input.turn} isn't in this conversation`);
  // The kill switch, or a Loomwright that is gone: a stopped turn could not start again.
  const shape = startShape(deps, thread.workspace_id, thread.brainstorm === 1);
  if (!shape.ok) return shape;
  const joined = joinTurn(store, sessions, turn, text, MAX_TURN_TEXT, deps.actions.now());
  if (typeof joined === "string") return { ok: false, error: joined, message: "these words can't join that turn, so they are the next message" };
  // Its own conversation once that began, or else the one it was to go on in.
  const from = joined.begun ? joined.stopped : (turns.filter((t) => t.id < turn.id && t.session_id !== null).at(-1)?.session_id ?? null);
  const relays = store.prepare<[number], RequirementRelayRow>("SELECT * FROM requirement_relays WHERE turn_id = ? ORDER BY approval_id").all(turn.id);
  const again = (): Promise<unknown> => runTurn(deps, thread, turn.id, replyPrompt(joined.text, [...(relays.length === 0 ? [] : [relayNote(relays)]), SPOKEN_TURN_NOTE, JOINED_TURN_NOTE]), { session: from, resume: false });
  // It goes on in the stopped session's conversation, so that must have ended.
  void joined.ended.then(again, again).catch(() => undefined);
  return { ok: true, text: joined.text, restarts: joined.restarts };
}

// ---- D135: the owner's decisions on a conversation's cards ---------------------------------------------------------

/** One `requirement_relays` row. */
export interface RequirementRelayRow {
  readonly approval_id: number;
  readonly thread_id: number;
  readonly decision: "approved" | "denied";
  readonly action: string;
  readonly command: string | null;
  readonly decided_at: string;
  readonly turn_id: number | null;
}

/** How each store's conversations reach the cockpit engine (`registerRequirementRelay`, set with the engine). */
const RELAY_DEPS = new WeakMap<Store, () => RequirementThreadDeps | undefined>();

/** Let `relayRequirementDecision` start turns on `store` through `depsOf`; the return unregisters it. */
export function registerRequirementRelay(store: Store, depsOf: () => RequirementThreadDeps | undefined): () => void {
  RELAY_DEPS.set(store, depsOf);
  return () => {
    if (RELAY_DEPS.get(store) === depsOf) RELAY_DEPS.delete(store);
  };
}

/** The conversation whose turn session `sessionId` answered, or undefined. */
export function threadOfSession(store: Store, sessionId: number): number | undefined {
  const id = store.prepare<[number], number>("SELECT thread_id FROM requirement_turns WHERE session_id = ? ORDER BY id DESC LIMIT 1").pluck().get(sessionId);
  return typeof id === "number" ? id : undefined;
}

/**
 * For the brain's `message` handler: the queued decision `sourceRef` (`approval:<id>`) on a card that a Requirements
 * conversation's session raised. Such a decision belongs to that conversation, not to Wright's chat: it is recorded
 * once (`requirement_relays`), an approval becomes the conversation's next turn (`drainRequirementRelays`, which runs
 * the approved step again under the conversation's own policy, so the owner's one-shot grant lets it through), and a
 * denial is told in the owner's next message. True when the decision was this module's (the brain then starts
 * nothing); false for any other source or session.
 */
export function relayRequirementDecision(store: Store, sourceRef: string | null | undefined, at: Date = new Date()): boolean {
  const m = /^approval:([1-9]\d*)$/.exec(sourceRef ?? "");
  if (m === null) return false;
  const approvalId = Number(m[1]);
  const row = store
    .prepare<[number], { requesting_session: number | null; status: string; action: string; payload_json: string | null }>("SELECT requesting_session, status, action, payload_json FROM approvals WHERE id = ?")
    .get(approvalId);
  if (row === undefined || row.requesting_session === null) return false;
  const threadId = threadOfSession(store, row.requesting_session);
  if (threadId === undefined) return false;
  if (row.status !== "approved" && row.status !== "denied") return false;
  store
    .prepare<[number, number, string, string, string | null, string]>("INSERT OR IGNORE INTO requirement_relays (approval_id, thread_id, decision, action, command, decided_at) VALUES (?, ?, ?, ?, ?, ?)")
    .run(approvalId, threadId, row.status, row.action.slice(0, 500), heldCommandOf(row.payload_json), at.toISOString());
  const deps = RELAY_DEPS.get(store)?.();
  if (deps !== undefined) void drainRequirementRelays(deps, threadId).catch(() => undefined);
  return true;
}


/** Thread `threadId`'s decisions not yet told to it, oldest first. */
function pendingRelays(store: Store, threadId: number): RequirementRelayRow[] {
  return store.prepare<[number], RequirementRelayRow>("SELECT * FROM requirement_relays WHERE thread_id = ? AND turn_id IS NULL ORDER BY approval_id").all(threadId);
}

function markRelayed(store: Store, rows: readonly RequirementRelayRow[], turnId: number): void {
  const mark = store.prepare<[number, number]>("UPDATE requirement_relays SET turn_id = ? WHERE approval_id = ? AND turn_id IS NULL");
  for (const r of rows) mark.run(turnId, r.approval_id);
}

/** The kernel's words to the session for decisions `rows` (the actions and commands are the session's own, as data). */
function relayNote(rows: readonly RequirementRelayRow[]): string {
  return rows.map((r) => (r.decision === "approved" ? approvedStepNote(r.action, r.command, "Then say what it printed.") : declinedStepNote(r.action))).join("\n\n");
}

/** The owner's bubble for an approval-relay turn. */
function relayBubble(rows: readonly RequirementRelayRow[]): string {
  return turnTextOf(`${RELAY_BUBBLE}${rows.map((r) => r.action).join("; ")}`);
}

function turnTextOf(text: string): string {
  return text.length > MAX_TURN_TEXT ? `${text.slice(0, MAX_TURN_TEXT - 1)}…` : text;
}

/**
 * D259: an approved step (`approval_id`) began (`waits`) or stopped waiting for its project. The newest row counts, so the
 * wait outlives a restart. Only such a step is asked for again; one held for another reason waits for the owner.
 */
const RELAY_WAITS_EVENT = "requirement_relay_waits";
const RELAY_WAITS = `(SELECT json_extract(e.payload_json, '$.waits') FROM events e WHERE e.kind = '${RELAY_WAITS_EVENT}' AND json_extract(e.payload_json, '$.approval_id') = r.approval_id ORDER BY e.id DESC LIMIT 1) = 1`;

function noteWaits(store: Store, threadId: number, waits: boolean, at: string): void {
  const rows = store.prepare<[number], { approval_id: number; waits: number }>(`SELECT r.approval_id, COALESCE(${RELAY_WAITS}, 0) AS waits FROM requirement_relays r WHERE r.thread_id = ? AND r.turn_id IS NULL AND r.decision = 'approved'`).all(threadId);
  for (const r of rows) if ((r.waits === 1) !== waits) appendEvent(store, RELAY_WAITS_EVENT, NO_REF, { approval_id: r.approval_id, waits }, at);
}

/** The due work: asks again for each approved step that waits for its project, or that Studio's stop kept from running (D313). */
export async function drainWaitingRelays(deps: RequirementThreadDeps): Promise<void> {
  reconcileRequirementTurns(deps);
  const ids = deps.actions.store
    .prepare<[], number>(`SELECT DISTINCT r.thread_id FROM requirement_relays r JOIN requirement_threads t ON t.id = r.thread_id AND t.status = 'open' WHERE r.turn_id IS NULL AND r.decision = 'approved' AND ${RELAY_WAITS}`)
    .pluck()
    .all();
  for (const id of ids) await drainRequirementRelays(deps, id);
}

/**
 * Start thread `threadId`'s next turn for its approved decisions not yet told, when it is open, no turn runs and its
 * last session can be continued; else leave them for later (the running turn's end, or the owner's next message).
 */
export async function drainRequirementRelays(deps: RequirementThreadDeps, threadId: number): Promise<ThreadAnswer | undefined> {
  const store = deps.actions.store;
  // A turn the kernel left `running` when it stopped is closed first, or it would hold the relay until the next read.
  reconcileRequirementTurns(deps);
  const thread = getThread(store, threadId);
  if (thread === undefined || thread.status !== "open") return undefined;
  const turns = threadTurns(store, threadId);
  if (turns.some((t) => t.status === "running")) return undefined;
  const pending = pendingRelays(store, threadId);
  if (!pending.some((r) => r.decision === "approved")) return undefined;
  const from = goesOnIn(deps, turns);
  if ("why" in from || from.session === null) return undefined;
  const shape = startShape(deps, thread.workspace_id, thread.brainstorm === 1);
  if (!shape.ok) {
    noteWaits(store, threadId, shape.error === "project_busy", deps.actions.now().toISOString());
    return undefined;
  }
  const now = deps.actions.now().toISOString();
  const turnId = store.transaction(() => {
    // Read again inside the write: a reply or another drain may have taken them since.
    if (store.prepare<[number], number>("SELECT COUNT(*) FROM requirement_turns WHERE thread_id = ? AND status = 'running'").pluck().get(threadId) !== 0) return undefined;
    const rows = pendingRelays(store, threadId);
    if (!rows.some((r) => r.decision === "approved")) return undefined;
    const id = Number(store.prepare<[number, string, string]>("INSERT INTO requirement_turns (thread_id, text, status, started_at) VALUES (?, ?, 'running', ?)").run(threadId, relayBubble(rows.filter((r) => r.decision === "approved")), now).lastInsertRowid);
    markRelayed(store, rows, id);
    return { id, rows };
  });
  if (turnId === undefined) return undefined;
  const unheard = unheardNote(turns);
  return runTurn(deps, thread, turnId.id, withChoicesNote([...(unheard === undefined ? [] : [unheard]), relayNote(turnId.rows)].join("\n\n")), from);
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
 * The owner reopens thread `threadId`, so it takes their messages again. It starts nothing: an approved step that waited
 * for its project when the chat was closed goes with the owner's next message, not by itself.
 */
export function reopenRequirementThread(deps: RequirementThreadDeps, threadId: number): { readonly ok: true; readonly thread: RequirementThreadRow } | { readonly ok: false; readonly error: ThreadRefusal; readonly message: string } {
  const store = deps.actions.store;
  const now = deps.actions.now().toISOString();
  return store.transaction(() => {
    const thread = getThread(store, threadId);
    if (thread === undefined) return refuse("thread_unknown", `no requirements conversation ${threadId}`);
    if (thread.status === "open") return { ok: true as const, thread };
    noteWaits(store, threadId, false, now);
    store.prepare<[string, number]>("UPDATE requirement_threads SET status = 'open', updated_at = ? WHERE id = ?").run(now, threadId);
    return { ok: true as const, thread: getThread(store, threadId) as RequirementThreadRow };
  });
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
      if (now.getTime() - Date.parse(t.started_at) > STARTING_GRACE_MS) loseTurn(store, t, "no session was recorded for this turn (Studio stopped while starting it)", now.toISOString());
      continue;
    }
    const s = deps.actions.sessions.getSession(t.session_id);
    if (s === undefined) loseTurn(store, t, `session ${t.session_id} is gone`, now.toISOString());
    else if (hasEnded(s.status) && !liveHandles(store).has(t.session_id)) loseTurn(store, t, `the session ended ${s.status} while Studio was not recording it, so its reply was lost`, now.toISOString());
  }
}

/** How long a turn may sit with no session recorded before a read calls it lost. */
export const STARTING_GRACE_MS = 10 * 60_000;

/**
 * Per store, the turns' sessions this process started and whose end it has not recorded yet (its `handle.done`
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
  /** D195: the drafts it was started with. */
  readonly draft_paths: readonly string[];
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
    session_ids: [...new Set(turns.flatMap((x) => (x.session_id === null ? [] : [x.session_id])))],
    draft_paths: draftsOfRow(t.drafts_json),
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
  /** D195: what became of each draft it was started with, and whether the owner's press is still closing some. */
  readonly drafts: readonly ThreadDraft[];
  readonly closing_drafts: boolean;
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
  const drafts = threadDrafts(store, { id: t.workspace_id, path: workspacePath }, t.id, draftsOfRow(t.drafts_json), files.map((f) => f.path), walk);
  const running = turns.find((x) => x.status === "running" && x.session_id !== null);
  const session = running?.session_id == null ? undefined : deps.actions.sessions.getSession(running.session_id);
  return {
    ...summaryOf(store, t),
    workspace_id: t.workspace_id,
    turns_list: turns,
    files,
    drafts: drafts.drafts,
    closing_drafts: drafts.closing,
    live_session: running?.session_id == null || session === undefined ? null : { id: running.session_id, status: session.status },
  };
}

/** What the owner's page listed when they pressed Close: each draft and the requirement it became. */
function shownDrafts(raw: unknown): readonly { readonly path: string; readonly became: string }[] | undefined {
  if (!Array.isArray(raw) || raw.length === 0) return undefined;
  const out: { path: string; became: string }[] = [];
  for (const r of raw as unknown[]) {
    const { path, became } = (typeof r === "object" && r !== null ? r : {}) as { readonly path?: unknown; readonly became?: unknown };
    if (typeof path !== "string" || typeof became !== "string" || out.some((o) => o.path === path)) return undefined;
    out.push({ path, became });
  }
  return out;
}

/**
 * D195: the owner closes the drafts thread `threadId`'s published requirements cover (`closeCoveredDrafts`). Refused
 * while a turn runs: the product-owner may still be changing those files. The meta mirror is fetched again at the end.
 */
export function closeThreadDrafts(deps: RequirementThreadDeps, threadId: number, workspacePath: string, raw: unknown): { readonly ok: true; readonly drafts: readonly string[]; readonly done: Promise<void> } | { readonly ok: false; readonly error: ThreadRefusal | CloseDraftsRefusal; readonly message: string } {
  const store = deps.actions.store;
  reconcileRequirementTurns(deps);
  const thread = getThread(store, threadId);
  if (thread === undefined) return refuse("thread_unknown", `no requirements conversation ${threadId}`);
  const shown = shownDrafts(raw);
  if (shown === undefined) return refuse("invalid_input", "drafts must be a list of {path, became}, each once");
  if (threadTurns(store, threadId).some((t) => t.status === "running")) return refuse("turn_running", "the product-owner is still working; close the drafts when it has answered");
  const read = () => {
    const view = requirementThreadView(deps, threadId, workspacePath);
    return { drafts: view?.drafts ?? [], closing: view?.closing_drafts ?? false };
  };
  return closeCoveredDrafts(deps.actions, threadId, thread.workspace_id, shown, read, () => deps.metaFetch?.(thread.workspace_id));
}
