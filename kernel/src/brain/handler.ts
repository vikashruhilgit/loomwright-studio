// The brain's `message` handler: a queued message for an agent (Wright, or an
// `active` registered crew member) starts (or resumes) one short session of
// that agent through the kernel's session manager (`ctx.sessions`), and the
// reply is kept on the message's `brain_messages` row. The kernel owns the
// session's lifecycle (invariant 2): the handler never awaits the session, so
// the loop is never blocked, and it never stops one.
//
// Routing: a payload with no string `agent` changes nothing (no row). Any
// other message writes its row first; then `wright` takes Wright's path, and
// a crew id takes the crew path, or fails its row `no_such_agent` (no such
// row, or an invalid or reserved id) or `agent_off`, event done, no session.
//
// Steps, keyed on the event id (delivery is at least once):
//   a. the message row (idempotent on `queue_id`, with the payload's phase 4
//      fields), and the agent's files when absent (exclusive create, never
//      overwritten): Wright's memory files, or a crew member's files
//      re-created from its charter (`ensureAgentFiles`);
//   b. the settings (`readWrightSettings`, or `readAgentSettings` for a crew
//      member, its `never` added to the policy): no model ⇒ row `failed`
//      (`model_unset`), event done, no session; a `workspace` on the message
//      not in the settings `workspaces` ⇒ `workspace_not_listed`, the same;
//   c. the context (`buildContext`, the agent's own memory, the Studio
//      guide's tool list from `ctx.catalogue` and the session's allowed tools,
//      and the "Studio right now" section `studioView` reads once, at one
//      `now()`, with the agent's model and tool-policy status from step b);
//   d. `runStepAsync("start-session")`: start a session, or resume the task's
//      latest session of the agent when it is `interrupted`; the cwd is the
//      workspace, else the agent's memory folder; the row becomes `running`
//      with its `session_id`;
//   e. a listener on `handle.result` (not awaited) writes the reply
//      (`replied`), or `failed` with the session's ending, also when it ended
//      without words or its answer was cut short (D266).
// An admission refusal parks the row (`parked`, the reason and retry time)
// and is rethrown, so the loop parks the event (phase 1 park rules). Any
// other refusal fails the row and is rethrown (the loop fails the event, with
// one notify). A redelivery that finds its row `running` with the session the
// session manager still reports live (`sessionStillLive`) never fails the row
// on a fault before step d (a throw is still rethrown), so that session's
// reply is kept; a row whose session is gone fails as above.
//
// Reply-back (`./answers.ts`): a delegation (a row with `from_agent` set and no `reply_to`)
// that ends `replied` or `failed` through this handler queues ONE `message`
// back to its sender (`replyBack`: the reply, or the failure), in the same
// transaction as the final row write, and only when that write moved the row;
// a work step keyed on the row makes it once per row. A reply is never
// replied to. A reply continues the chat that asked (D268, `askedOf`), and
// waits while a session is at work there (`chatBusy`: parked, reason
// `chat_busy`, the row unchanged).
//
// Thread continuity (`./threads.ts`): a message with thread data (`POST /ask`
// `continues` / `references`) takes the continuation path at steps c and d.
// It resumes the session that answered the continued row (a NEW session
// through `startSession`'s own admission, `continueFrom`, the prompt the
// time, the references and the message, `resumed`), or replays the thread
// (a fresh session whose prompt quotes the thread's rows as data) when that
// session has no SDK session id or the session manager refuses the resume
// for a precondition (`isContinuationRefusal`). The row records which ran
// (`continuation`). A resume whose SDK conversation turns out gone
// (`conversation_gone`) is replayed once through the loop (`queueReplay`);
// a history past its bound fails the row `history_too_large: …`. A message
// with no thread data takes exactly the path above. An approval's decision
// (`approval:<id>`, item 21f) is given thread data at step a when its
// approval's requesting session answered a row of the same agent
// (`approvalContinuation`): it continues that row, so the agent reads the
// decision in the conversation that asked for it. A history past its bound
// never fails such a row: it starts fresh, as it did before. A summary request (a row
// `POST /threads/:agent/:thread/summarize` marked, `summaryRequestOf`) is such
// a continuation; when it ends `replied`, its reply is also written to the
// thread's summary file (`writeSummaryReply`, exclusive create), and a file
// that could not be written is said in the row's `detail`.
//
// A message whose payload carries `playbook` is a playbook's run, not a
// message: it goes to `handlePlaybookMessage` (`../playbooks/runs.ts`) before
// anything above, and writes no `brain_messages` row (its record is the
// `playbook_runs` row). One that carries `automate_run` is the kernel's start
// of a crew member's Loomwright run (D44): the `/automate` backlog run queued by
// `kernel_automate_prepare`, the `/review-pr` fix queued by `kernel_pr_route`, or
// the `--merge-parked` merge queued by `kernel_automate_merge_check` (the
// payload's `kind`, phase 8 item 22g). It goes to `handleAutomateRun`
// (`../automate/launch.ts`) on the key alone, never on the kind, also with no row.
//
// Imports only types from the loop and the session manager (never the
// manager itself or the Agent SDK: the `studio` CLI loads this module); its
// runtime imports beyond its siblings (`./studio-view.js` among them) are `node:*`, `../sessions/types.js` (the park's error class), the playbook runs, the
// automate feature's launch (`../automate/launch.js`) and its stale run-wake check (`../automate/stale-run-wake.js`), the
// agents feature's SDK-free leaves (registry, settings, charter files,
// memory).
import { existsSync } from "node:fs";
import { isAbsolute, join, resolve } from "node:path";
import { ensureAgentFiles } from "../agents/charter-files.js";
import { agentMemoryDir } from "../agents/memory.js";
import { getAgent } from "../agents/registry.js";
import { readAgentSettings } from "../agents/settings.js";
import type { AgentSettingsRefusal } from "../agents/settings.js";
import { AUTOMATE_RUN_KEY, handleAutomateRun } from "../automate/launch.js";
import { BROWSER_TASK_FULL_NAME, mayBrowse } from "../browser/task-tool.js";
import { managerReadScope, managesAProject } from "../automate/manager-reads.js";
import { macStateLine } from "../health/mac-state.js";
import { isManagerWakeRef, staleManagerWake } from "../automate/stale-run-wake.js";
import { ADVISE_MODEL, adviseCardOf, advisePolicyTools } from "../automate/card-advice.js";
import type { LoomwrightAdapterStatus } from "../loomwright/active-install.js";
import { messageOf } from "../loop/internal.js";
import type { EventContext, EventHandler, EventSessions } from "../loop/types.js";
import { cutShortWords, isSilent } from "../sessions/ending.js";
import { settleTalkHolds } from "../sessions/talk-hold.js";
import { AdmissionRefusedError } from "../sessions/types.js";
import type { AllowedPermissionMode, SessionHandle, SessionStatus, ToolPolicy } from "../sessions/types.js";
import { handlePlaybookMessage } from "../playbooks/runs.js";
import type { Store } from "../store/store.js";
import { relayCockpitDecision } from "../loomwright/actions.js";
import { relayRequirementDecision } from "../loomwright/requirement-threads.js";
import { endLiveReply, writeLiveReply } from "../api/live-replies.js";
import { wrightAccessTools } from "./access.js";
import { CHAT_TOOL_FULL_NAMES, mayWriteTo, mayWriteToAny } from "./chats.js";
import { CHOICES_LINES, wantsChoices } from "./choices.js";
import { waitsAtStop } from "../budget/token-limits.js";
import { GOES_ON_TEXT, goesOnOf } from "./limit-stop.js";
import { CHAT_BUSY, CHAT_BUSY_RECHECK_MS, answerLead, askedOf, chatAsNow, chatBusy, finish, isChatQuestion, joinChat, questionLead, recordNewConversation, settleStranded } from "./answers.js";
import type { AnswerPath } from "./answers.js";
import { buildContext, isOwnerSource, loomwrightSummaryOf } from "./context.js";
import type { ContextInput, LoomwrightSummary } from "./context.js";
import { JOINED_LINES, JOIN_RECHECK_MS, joinedOf, wasJoined } from "./join.js";
import { ensureMemoryFiles, wrightMemoryDir } from "./memory.js";
import { FINAL_MESSAGE_STATUSES, TAKEN_BACK, ensureBrainMessage, getBrainMessage, isTakenBack, messageFieldsOf, messageSourceOf, pageNote, updateBrainMessage } from "./messages.js";
import type { BrainMessageRow } from "./messages.js";
import { START_STEP } from "./take-back.js";
import { messagePlaceOf, placeSection } from "./place.js";
import { voiceApprovalOn } from "../approvals/voice.js";
import { SPOKEN_AGAIN, aroundLines, messageAroundOf, messageHumourOf, messageSpokenOf, spokenLines, talkPolicy, talkYesOf, yesLines } from "./spoken.js";
import { readWrightSettings } from "./settings.js";
import { createTalkContext, studioSince } from "./talk-context.js";
import type { TalkSent } from "./talk-context.js";
import { studioView, wrightSelf } from "./studio-view.js";
import type { StudioSelf } from "./studio-view.js";
import {
  approvalContinuation,
  browserContinuation,
  continuationPlan,
  endedConversationGone,
  getMessageThread,
  isContinuationRefusal,
  queueReplay,
  recordMessageThread,
  replayRowOf,
  setContinuation,
  summaryRequestOf,
  writeSummaryReply,
  threadIdOf,
} from "./threads.js";
import type { Continuation } from "./threads.js";
import { maybeQueueRolloverSummary, tryRollover } from "./rollover.js";
import { brainStartReason } from "../sessions/start-reason.js";

export interface BrainHandlerDeps {
  /** Defaults to `() => new Date()`. */
  readonly now?: () => Date;
  /** The zone the context's local time is shown in. Defaults to the host's. */
  readonly timeZone?: () => string;
  /**
   * The Loomwright part of the context. Defaults to the manifest summary of
   * the install `ctx.sessions.loomwrightStatus()` names (the kernel's session
   * manager has it), or "isn't available" when there is no such function.
   */
  readonly loomwright?: (sessions: EventSessions | undefined, dataDir: string) => LoomwrightSummary;
  /** D222: the Mac's real state, for a Manager wake. Defaults to the Mac's own reading. */
  readonly macState?: (store: Store, now: Date) => string;
}

/** The session manager as the kernel passes it: `EventSessions`, and the adapter status `GET /status` reports. */
type SessionsWithLoomwright = EventSessions & { readonly loomwrightStatus?: () => LoomwrightAdapterStatus };

function defaultLoomwright(sessions: EventSessions | undefined, dataDir: string): LoomwrightSummary {
  const s = sessions as SessionsWithLoomwright | undefined;
  const status = typeof s?.loomwrightStatus === "function" ? () => (s.loomwrightStatus as () => LoomwrightAdapterStatus).call(s) : undefined;
  return loomwrightSummaryOf(status, dataDir);
}

/**
 * An admission refusal (`AdmissionRefusedError`, code `admission_refused`),
 * told by its stable code so this module never imports the session layer at
 * runtime.
 */
function admissionRefusal(err: unknown): { readonly reason: string; readonly retryAt: string | null } | undefined {
  if (!(err instanceof Error) || (err as { code?: unknown }).code !== "admission_refused") return undefined;
  const { reason, retryAt } = err as { reason?: unknown; retryAt?: unknown };
  return { reason: typeof reason === "string" ? reason : "admission_refused", retryAt: typeof retryAt === "string" ? retryAt : null };
}

/**
 * Whether the session manager reports the session live (`starting` or
 * `running`). Never inferred from the message row: an absent session,
 * `interrupted`, `orphaned` or a terminal status is not live. The two
 * literals are compared inline, so nothing is imported from the session layer
 * at runtime.
 */
function sessionStillLive(sessions: EventSessions | undefined, sessionId: number | null): boolean {
  if (sessionId === null || sessions === undefined) return false;
  const status = sessions.getSession(sessionId)?.status;
  return status === "starting" || status === "running";
}

/** The task's latest session of `agent`, when it is `interrupted` (resumable): its id. */
export function interruptedAgentSession(store: Store, agent: string, taskId: number | null): number | undefined {
  if (taskId === null) return undefined;
  const latest = store
    .prepare<[number, string], { id: number; status: string }>("SELECT id, status FROM sessions WHERE task_id = ? AND agent = ? ORDER BY id DESC LIMIT 1")
    .get(taskId, agent);
  return latest?.status === "interrupted" ? latest.id : undefined;
}

/** What session `id`'s ending means for its message: the reply, or why there is none. A reply with no words is none (D266). */
function endingOf(store: Store, id: number, status: SessionStatus, reply: string | null): { status: "replied"; replyText: string } | { status: "failed"; detail: string } {
  if (reply !== null && !isSilent(reply)) return { status: "replied", replyText: reply };
  if (reply !== null) return { status: "failed", detail: "session_completed_without_reply: the session ended without saying anything" };
  if (status === "completed") return { status: "failed", detail: "session_completed_without_reply: the session ended without a successful result" };
  const cut = cutShortWords(store, id);
  if (cut !== undefined) return { status: "failed", detail: `session_cut_short: ${cut}; what it wrote is in session #${id}` };
  return { status: "failed", detail: `session_${status}: the session ended ${status} without a reply` };
}

/**
 * Write the reply when the session ends. Never awaited and never throws: the
 * store may be closed by then (the kernel stopped), and the row is then settled
 * at the next start (`settleStranded`).
 */
function attachReply(store: Store, row: BrainMessageRow, handle: SessionHandle, now: () => Date, resumed = false): void {
  void Promise.all([handle.done, handle.result])
    .then(([status, reply]) => {
      // D327: cut off while it waits for the owner's answer at a token limit. The answer continues it, or ends it.
      if (waitsAtStop(store, handle.id)) return;
      // A resumed thread whose SDK conversation was gone: replayed once (`queueReplay`), never failed for it.
      if (resumed && status === "failed" && endedConversationGone(store, handle.id) && queueReplay(store, row, handle.id, now())) return;
      // D280: the owner added words, and another session answers this message now.
      if (getBrainMessage(store, row.id)?.session_id !== handle.id) return;
      const ending = endingOf(store, handle.id, status, reply);
      // A summary request's reply is also its thread's summary file (never overwriting one); the reply stays on the row.
      const summarizes = ending.status === "replied" ? summaryRequestOf(store, row.id) : undefined;
      const detail = summarizes === undefined || ending.status !== "replied" ? null : writeSummaryReply(store, row.agent, summarizes, ending.replyText);
      finish(store, row, ["running"], { ...ending, sessionId: handle.id, ...(detail === null ? {} : { detail }) }, now());
      // The owner's rollover size (`./rollover.ts`): a thread this reply took past it gets its summary queued, once.
      if (ending.status === "replied") maybeQueueRolloverSummary(store, row, handle.id, now());
    })
    .catch(() => {
      // The store is closed or the write failed: nothing else to do.
    })
    .finally(() => {
      if (!store.isOpen || getBrainMessage(store, row.id)?.session_id === handle.id) endLiveReply(store, row.id);
    });
}

/** What a session of the agent starts with, once its files and settings are read. */
interface AgentSession {
  readonly model: string;
  /** The agent's saved effort (D197). */
  readonly effort: string | null;
  readonly permissionMode: AllowedPermissionMode;
  readonly policy: ToolPolicy;
  /** The agent's memory folder: the cwd when the message names no workspace. */
  readonly memoryCwd: string;
  /** The settings `workspaces` (none for Wright). */
  readonly workspaces: readonly string[];
  /** The model and tool-policy status the Studio section shows, from this step's own read. */
  readonly self: StudioSelf;
}

/**
 * `workspace` as the folder it names, when it is one of `workspaces`: both
 * sides `resolve`d (`.`, `..` and a trailing `/` normalised), and absolute.
 * Undefined when it is not listed.
 */
export function listedWorkspace(workspaces: readonly string[], workspace: string): string | undefined {
  if (!isAbsolute(workspace)) return undefined;
  const wanted = resolve(workspace);
  return workspaces.some((w) => resolve(w) === wanted) ? wanted : undefined;
}

/** A settings refusal as a row's detail, naming the agent's file. */
function settingsRefusalDetail(r: AgentSettingsRefusal): string {
  switch (r.error) {
    case "model_unset":
      return `model_unset: set "model" in ${r.file}`;
    case "settings_invalid":
      return `settings_invalid: ${r.message}`;
    case "settings_missing":
      return `settings_missing: ${r.message}`;
    case "agent_id_invalid":
      return `no_such_agent: ${r.message}`;
  }
}

/**
 * Whether `ensureAgentFiles` threw because the member's `role.md` is absent
 * (it never creates one when something, such as a dangling symlink, is at the
 * path, and `ensureAgentMemoryFiles` then reports `charter_missing`, which
 * `writeCharterFiles` throws as a plain Error). Told by that exact message
 * (no filesystem `code`) and `role.md` still absent, so a real write error
 * (which carries a `code`) stays `memory_unwritable`. `ensureAgentFiles`
 * returning `ok` means `role.md` was present at its own check, so this is the
 * one place `charter_missing` is decided.
 */
function isCharterMissing(err: unknown, agent: string, role: string): boolean {
  if (!(err instanceof Error) || (err as { code?: unknown }).code !== undefined) return false;
  return err.message === `memory files for ${agent}: charter_missing (${role})` && !existsSync(role);
}

/**
 * A crew member's session settings, or undefined once `fail` has failed the
 * row with the refusal: `no_such_agent`, `agent_off`, the files' own refusal
 * (`charter_invalid`), `charter_missing` (`role.md` absent: a refusal, the
 * event done), or a settings refusal. A write error fails the row
 * (`memory_unwritable`, `settings_unwritable`) and is rethrown.
 */
function crewSession(store: Store, agent: string, fail: (detail: string) => void): AgentSession | undefined {
  const dataDir = store.dataDir;
  const member = getAgent(store, agent);
  if (member === undefined) {
    fail(`no_such_agent: no agent ${JSON.stringify(agent)} (neither wright nor a registered crew member)`);
    return undefined;
  }
  if (member.status !== "active") {
    fail(`agent_off: ${agent} is off: it takes no messages`);
    return undefined;
  }
  const role = join(agentMemoryDir(dataDir, agent), "role.md");
  let files;
  try {
    files = ensureAgentFiles(store, dataDir, agent);
  } catch (err) {
    if (isCharterMissing(err, agent, role)) {
      fail(`charter_missing: ${role}`);
      return undefined;
    }
    fail(`memory_unwritable: ${messageOf(err)}`);
    throw err;
  }
  if (!files.ok) {
    fail(files.error === "charter_invalid" ? `charter_invalid: ${files.message}` : `no_such_agent: ${files.message}`);
    return undefined;
  }
  let settings;
  try {
    settings = readAgentSettings(dataDir, agent);
  } catch (err) {
    fail(`settings_unwritable: ${messageOf(err)}`);
    throw err;
  }
  if (!settings.ok) {
    fail(settingsRefusalDetail(settings));
    return undefined;
  }
  const s = settings.settings;
  return {
    model: s.model,
    effort: s.effort,
    permissionMode: s.permissionMode,
    policy: { ...s.policy, ...(s.never ? { never: s.never } : {}) },
    memoryCwd: agentMemoryDir(dataDir, agent),
    workspaces: s.workspaces ?? [],
    self: { model: s.model, toolPolicy: s.policyStatus },
  };
}

/** The approval id of an `approval:<id>` source, else undefined. */
function approvalIdOf(source: string): number | undefined {
  const m = /^approval:([1-9]\d*)$/.exec(source);
  return m === null ? undefined : Number(m[1]);
}

/** The task id of a `browser:<id>` source (D230), else undefined. */
function browserTaskOf(source: string): number | undefined {
  const m = /^browser:([1-9]\d*)$/.exec(source);
  return m === null ? undefined : Number(m[1]);
}

/** The brain's `message` handler (see the module comment). `deps` replace the clock, zone and Loomwright reader in tests. */
export function brainMessageHandler(deps: BrainHandlerDeps = {}): EventHandler {
  const now = deps.now ?? (() => new Date());
  const timeZone = deps.timeZone ?? (() => Intl.DateTimeFormat().resolvedOptions().timeZone);
  const loomwright = deps.loomwright ?? defaultLoomwright;
  const macState = deps.macState ?? ((store: Store, at: Date) => macStateLine(store, at));
  const talk = createTalkContext();

  return async (ctx: EventContext): Promise<void> => {
    // A playbook's message: its run (no `brain_messages` row).
    if (ctx.event.payload.playbook !== undefined) return handlePlaybookMessage(ctx, { now, timeZone, loomwright });
    // A kernel-started Loomwright run of any kind (D44): a kernel tool queued it (no `brain_messages` row).
    if (ctx.event.payload[AUTOMATE_RUN_KEY] !== undefined) return handleAutomateRun(ctx);
    const { event, store } = ctx;
    const agent = event.payload.agent;
    if (typeof agent !== "string") return;
    // D135: a decision on a card a Requirements conversation's session raised is that conversation's, never a chat turn.
    if (relayRequirementDecision(store, event.sourceRef, now())) return;
    // D150: likewise a decision on a card a cockpit command run's session raised is that run's.
    if (relayCockpitDecision(store, event.sourceRef, now())) return;
    const text = typeof event.payload.text === "string" ? event.payload.text : "";

    // D327: the owner let a message go on that a restart cut off at its token limit: its own row and session, as it first came.
    const goesOn = goesOnOf(store, event.sourceRef, event.payload);
    const sourceRef = goesOn === undefined ? event.sourceRef : goesOn.sourceRef;
    // a. The row (idempotent on queue_id, with the phase 4 fields), then the agent's files. A thread's replay event is its row's.
    const replayOf = replayRowOf(store, event.id, event.payload);
    const fields = messageFieldsOf(store, event.payload);
    // D280: words were added to this message while it was answered. Its next session starts once the stopped one has ended.
    const joined = joinedOf(store, event.id, event.payload);
    if (joined !== undefined && sessionStillLive(ctx.sessions, joined.join.stopped)) {
      throw new AdmissionRefusedError(CHAT_BUSY, new Date(now().getTime() + JOIN_RECHECK_MS).toISOString(), `${CHAT_BUSY}: session ${joined.join.stopped} is still ending`);
    }
    const row = goesOn?.row ?? joined?.row ?? replayOf ?? ensureBrainMessage(store, { queueId: event.id, agent, source: messageSourceOf(event.payload), text, ...fields }, now());
    if (FINAL_MESSAGE_STATUSES.includes(row.status)) return;
    // Bug 5, D78: a Manager wake is read again before it starts a session; one whose question was decided, or whose run
    // moved on, starts none.
    if (row.status === "queued" || row.status === "parked") {
      // D96: a Manager wake whose agent manages no project now (the slot was given to another crew member, or the
      // project unsaved, while it was queued) starts no session: it has no run of its own to read or answer.
      const stale = staleManagerWake(store, sourceRef) ?? (isManagerWakeRef(sourceRef) && !managesAProject(store, agent) ? `stale_wake: ${agent} manages no project now` : undefined);
      if (stale !== undefined) {
        finish(store, row, ["queued", "parked"], { status: "failed", detail: stale }, now());
        return;
      }
    }
    // An approval's decision continues the conversation that asked for it (item 21f), recorded once.
    // So does what came of a browser task (D230).
    const approvalId = approvalIdOf(row.source);
    const browserTask = browserTaskOf(row.source);
    // And the answer to a delegation (D268), placed at each delivery: the chat may have gone on while it waited.
    const asked = askedOf(store, row);
    const waiting = row.status === "queued" || row.status === "parked";
    if (asked?.chat !== undefined && replayOf === undefined && waiting) joinChat(store, row, asked.chat, now());
    // A question another agent asks in this chat (D273) goes on with the chat as it is now, if the owner still allows it.
    const question = isChatQuestion(store, row);
    if (question && replayOf === undefined && waiting) {
      if (!mayWriteTo(store.dataDir, row.from_agent as string, agent)) {
        finish(store, row, ["queued", "parked"], { status: "failed", detail: `not_allowed: the owner no longer lets ${row.from_agent} write in ${agent}'s chats` }, now());
        return;
      }
      const chat = chatAsNow(store, threadIdOf(store, row.id), row.id);
      if (chat !== undefined) joinChat(store, row, chat, now());
    }
    const answersEarlier = approvalId !== undefined || browserTask !== undefined || asked !== undefined;
    if ((approvalId !== undefined || browserTask !== undefined) && replayOf === undefined && getMessageThread(store, row.id) === undefined) {
      const from = approvalId !== undefined ? approvalContinuation(store, approvalId, agent) : browserContinuation(store, browserTask as number, agent);
      if (from !== undefined && from.continues < row.id) recordMessageThread(store, { messageId: row.id, threadId: from.threadId, continues: from.continues, references: [] }, now());
    }
    // D268: one session at a time in a chat an answer came back to. The event waits; the row stays as it is, in the chat.
    const busy = waiting ? chatBusy(store, ctx.sessions, row, now()) : undefined;
    if (busy !== undefined) throw new AdmissionRefusedError(CHAT_BUSY, new Date(now().getTime() + CHAT_BUSY_RECHECK_MS).toISOString(), `${CHAT_BUSY}: ${busy} in this message's chat`);
    // D232: any new message of the owner's ends the wait of a change read back in a talk; only a plain spoken yes to it lets it run.
    // D280: a message with added words is never that yes, whatever they are.
    const added = wasJoined(store, row.id);
    if (added) settleTalkHolds(store, now());
    const yes = !added && agent === "wright" && isOwnerSource(row.source) ? talkYesOf(store, row, now()) : undefined;
    // A redelivery that found the row `running` with its session still live
    // writes nothing: that session's listener writes the reply (only from
    // `running`). The caller still throws or returns as it would. A
    // delegation's failure queues its reply-back with the failed row.
    const fail = (detail: string): void => {
      if (row.status === "running" && sessionStillLive(ctx.sessions, row.session_id)) return;
      finish(store, row, ["queued", "parked", "running"], { status: "failed", detail }, now());
    };
    const dataDir = store.dataDir;
    let session: AgentSession;
    if (agent === "wright") {
      try {
        ensureMemoryFiles(dataDir);
      } catch (err) {
        fail(`memory_unwritable: ${messageOf(err)}`);
        throw err;
      }

      // b. The settings: the kernel never picks a model.
      let settings;
      try {
        settings = readWrightSettings(dataDir);
      } catch (err) {
        fail(`settings_unwritable: ${messageOf(err)}`);
        throw err;
      }
      if (!settings.ok) {
        fail(settings.error === "model_unset" ? `model_unset: set "model" in ${settings.file}` : `settings_invalid: ${settings.message}`);
        return;
      }
      const { model, effort, permissionMode, policy } = settings.settings;
      session = { model, effort, permissionMode, policy, memoryCwd: wrightMemoryDir(dataDir), workspaces: [], self: wrightSelf(dataDir, model) };
    } else {
      // A crew member: routed only when registered and `active`; its own files and settings (steps a and b).
      const crew = crewSession(store, agent, fail);
      if (crew === undefined) return;
      session = crew;
    }
    // The message's workspace, when it names one, must be listed in the agent's settings.
    let cwd = session.memoryCwd;
    if (row.workspace !== null) {
      const listed = listedWorkspace(session.workspaces, row.workspace);
      if (listed === undefined) {
        fail(`workspace_not_listed: ${JSON.stringify(row.workspace)} is not one of ${agent}'s settings workspaces`);
        return;
      }
      cwd = listed;
    }
    const sessions = ctx.sessions;
    if (sessions === undefined) {
      fail("no_session_manager: this kernel composition gives handlers no session manager");
      return;
    }

    // c. The context (a continuation's: its plan, read now; a history past its bound fails the row).
    // The owner's rollover (`./rollover.ts`): the owner's message in a thread past their size, whose summary is written,
    // becomes the first message of a fresh thread from that summary (Start fresh's records), before it is planned.
    if (replayOf === undefined && joined === undefined && goesOn === undefined && !answersEarlier && (row.status === "queued" || row.status === "parked")) tryRollover(store, row, now());
    const thread = getMessageThread(store, row.id);
    let plan = thread === undefined ? undefined : continuationPlan(store, row, thread, replayOf !== undefined);
    // An approval's decision, or a browser task's report, is never lost to its thread: a history past its bound starts it fresh, as before item 21f.
    if (answersEarlier && plan !== undefined && !plan.ok) plan = undefined;
    if (plan !== undefined && !plan.ok) {
      fail(plan.detail);
      return;
    }
    // D280: it goes on in the stopped session's conversation, else as it would have without it.
    if (joined?.join.begun === true && plan !== undefined) plan = { ...plan, resumeFrom: joined.join.stopped, replay: plan.replay ?? { ok: true, histories: plan.references } };
    // D217: what the owner lets Wright see joins its own chat's tools here, in memory only (never its settings file); the
    // guide below lists it with them.
    const access = agent === "wright" ? wrightAccessTools(store) : [];
    if (access.length > 0) session = { ...session, policy: { ...session.policy, allowedTools: [...new Set([...session.policy.allowedTools, ...access])] } };
    // D230: the owner's own message may start a browser task when the owner turned the browser on for this agent.
    if (isOwnerSource(row.source) && mayBrowse(dataDir, agent)) session = { ...session, policy: { ...session.policy, allowedTools: [...new Set([...session.policy.allowedTools, BROWSER_TASK_FULL_NAME])] } };
    // D232: a talk has the access typing has, and the gate holds each change until the owner's yes.
    const spoken = agent === "wright" && messageSpokenOf(store, row);
    // D273: the tools that write in others' chats, while the owner lets this agent. Never in a talk, nor in a Manager wake,
    // whose session has only its project's run to look at.
    if (!spoken && !isManagerWakeRef(sourceRef) && mayWriteToAny(dataDir, agent)) session = { ...session, policy: { ...session.policy, allowedTools: [...new Set([...session.policy.allowedTools, ...CHAT_TOOL_FULL_NAMES])] } };
    if (spoken) session = { ...session, policy: talkPolicy(session.policy, yes) };
    // The guide's tool list: the loop's catalogue (absent: the guide says the list is unavailable) and this session's allowed tools.
    const guideOf = { ...(ctx.catalogue === undefined ? {} : { catalogue: ctx.catalogue }), allowedTools: session.policy.allowedTools };
    // Studio right now: read once, at one instant, and given to every prompt below (a fresh start, a resume, a replay).
    const studio = await studioView(store, agent, { now: now(), timeZone: timeZone(), self: session.self });
    // What the owner had open when they wrote (D216), read from the row's own queued payload, so a replay keeps it.
    const place = messagePlaceOf(store, row);
    const placeOf = place === null ? {} : { place: placeSection(store, place) };
    const choices = wantsChoices(store, agent, row) ? { choices: CHOICES_LINES } : {};
    const around = spoken ? messageAroundOf(store, row) : undefined;
    const lines = spokenLines(voiceApprovalOn(store.dataDir), messageHumourOf(store, row));
    // Only an answered message surely has its prompt in the conversation.
    const answered = thread?.continues != null && getBrainMessage(store, thread.continues)?.status === "replied";
    const known = spoken && !added ? talk.known(store, answered ? plan?.resumeFrom : undefined, lines, now()) : undefined;
    const spokenOf = (whole: string): { spoken?: string } => (spoken ? { spoken: [whole, ...(around === undefined ? [] : [aroundLines(around)]), ...(yes === undefined ? [] : [yesLines(yes)]), ...(added ? [JOINED_LINES] : [])].join("\n") } : {});
    // D78: a Manager wake is admitted beside the Manager's own run sessions (its coordinator), not queued behind them.
    const managerWake = isManagerWakeRef(sourceRef);
    // D222: read now, not when the wake was queued: it may have waited for hours.
    const wording = managerWake ? `${row.text}\n${macState(store, now())}` : row.text;
    // D296, D299: what came of a page the owner sent, when a part of its address or of its text had been left out.
    const cutNote = browserTask !== undefined && thread?.continues != null ? pageNote(getBrainMessage(store, thread.continues)) : undefined;
    const answerOf = (path: AnswerPath): { answer?: string } => (asked !== undefined ? { answer: answerLead(store, row, asked, path) } : question ? { answer: questionLead(row) } : cutNote !== undefined ? { answer: ` ${cutNote}` } : {});
    const contextOf = (extra: Pick<ContextInput, "history" | "resumed" | "answer"> & Partial<Pick<ContextInput, "studio" | "spoken">>): string =>
      buildContext({ dataDir, agent, source: row.source, text: wording, loomwright: loomwright(sessions, dataDir), now: now(), timeZone: timeZone(), ...guideOf, studio, ...placeOf, ...spokenOf(lines), ...choices, ...extra });
    /** The prompt of a message that resumes its conversation: in a talk, without what that already says (D262). */
    const resumedContext = (): string => contextOf({ resumed: true, ...answerOf("resumed"), ...refs, ...(known === undefined ? {} : { studio: studioSince(known, studio), ...spokenOf(SPOKEN_AGAIN) }) });
    const refs = plan === undefined || plan.references.length === 0 ? {} : { history: plan.references };
    const continuing = plan !== undefined && plan.replay !== undefined;
    const prompt = continuing ? "" : contextOf({ ...answerOf("fresh"), ...refs });

    // d. Start (or resume) the session: the step's first effect, so an admission refusal leaves nothing to repeat.
    const { model, effort, permissionMode } = session;
    const beside = managerWake ? { besideRuns: true as const } : {};
    // D160: why this session starts, from the kernel-written queue ref and the row's source.
    const startReason = brainStartReason({ sourceRef: sourceRef, source: row.source, managerWake, agent });
    // D96: a Manager wake reads only its projects' runs (checkouts, lane folders, Loomwright's state, its memory) and
    // their PRs through the kernel's GitHub read tools; the scope is the kernel's, not the charter's.
    // It fails closed: with no project the scope names no root, so every read is refused.
    const readScope = managerWake ? managerReadScope(store, agent, cwd) : undefined;
    // D169: an advise wake reads and advises only: the charter's file reads plus the advise tool, no shell, on the
    // smallest model, and always a fresh session (never a resume of the agent's interrupted one, whose tools differ).
    const advise = managerWake && adviseCardOf(sourceRef) !== undefined;
    // D205: what the owner ticked for this agent applies in its own chat and wakes, a talk included (D232), never in an advise wake.
    const scoped = { ...session.policy, ...(readScope === undefined ? {} : { readScope }), ...(advise ? {} : { ownerGrants: true as const }) };
    const policy = advise ? { ...scoped, allowedTools: advisePolicyTools(session.policy.allowedTools), allowedBashPrefixes: [] } : scoped;
    const wakeModel = advise ? ADVISE_MODEL : model;
    // D216: an answer in Wright's own chat shows as it is written. So does what it says to the owner once an answer came
    // back (D268). Never one to another agent, nor a Manager wake's.
    const written = agent === "wright" && (row.from_agent === null || asked !== undefined) && !managerWake ? { onText: (piece: string, fresh: boolean, whole?: boolean) => writeLiveReply(store, row.id, agent, piece, fresh, whole) } : {};
    let handle: SessionHandle | undefined;
    /** Set when the prompt left out what this already says. */
    let short: TalkSent | undefined;
    let started: { session_id: number; continuation?: Continuation } | { refused: string };
    try {
      started = await ctx.runStepAsync(START_STEP, async () => {
        // D322: taken back while this read what it needed. The row has its end already.
        if (isTakenBack(getBrainMessage(store, row.id))) return { refused: TAKEN_BACK };
        if (goesOn !== undefined) {
          try {
            handle = await sessions.resumeSession(goesOn.session, { prompt: GOES_ON_TEXT, effort, permissionMode, cwd, policy, ...beside, ...written });
            return { session_id: handle.id };
          } catch (err) {
            // Never the whole message a second time: its work may be half done.
            if (!isContinuationRefusal(err)) throw err;
            return { refused: `session_cut_short: Studio can't pick this up again; what it wrote is in session #${goesOn.session}` };
          }
        }
        if (continuing && plan?.replay !== undefined) {
          // A continuation: the resume, else (a precondition refused) the one replay. An admission refusal parks either.
          const base = { agent, ...(event.taskId === null ? {} : { task: event.taskId }), model, effort, permissionMode, cwd, policy, ...beside, startReason, ...written };
          if (plan.resumeFrom !== undefined) {
            try {
              handle = await sessions.startSession({ ...base, prompt: resumedContext(), continueFrom: plan.resumeFrom });
              short = known;
              return { session_id: handle.id, continuation: "resumed" as const };
            } catch (err) {
              if (!isContinuationRefusal(err)) throw err;
            }
          }
          if (plan.replay.ok) {
            handle = await sessions.startSession({ ...base, prompt: contextOf({ ...answerOf("replayed"), history: plan.replay.histories }) });
            return { session_id: handle.id, continuation: "replayed" as const };
          }
          if (!answersEarlier) return { refused: plan.replay.detail };
          // One whose resume was refused and whose replay is past its bound: a fresh start (below).
          handle = await sessions.startSession({ ...base, prompt: contextOf({ ...answerOf("fresh"), ...refs }) });
          return { session_id: handle.id };
        }
        const resumeId = advise || spoken ? undefined : interruptedAgentSession(store, agent, event.taskId);
        handle =
          resumeId === undefined
            ? await sessions.startSession({ agent, ...(event.taskId === null ? {} : { task: event.taskId }), prompt, model: wakeModel, ...(advise ? {} : { effort }), permissionMode, cwd, policy, ...beside, startReason, ...written })
            : await sessions.resumeSession(resumeId, { prompt, effort, permissionMode, cwd, policy, ...beside, ...written });
        return { session_id: handle.id };
      });
    } catch (err) {
      const refusal = admissionRefusal(err);
      if (refusal !== undefined) {
        // D259: a wait for the project says what it waits for, in words the chat shows.
        const detail = `${refusal.reason === "project_busy" ? (err as Error).message : `admission_refused: ${refusal.reason}`}; ${refusal.retryAt === null ? "retry time unknown" : `retry at ${refusal.retryAt}`}`;
        updateBrainMessage(store, row.id, ["queued", "parked"], { status: "parked", detail }, now());
      } else {
        fail(`session_refused: ${messageOf(err)}`);
      }
      throw err;
    }
    if ("refused" in started) {
      fail(started.refused);
      return;
    }
    if (spoken && handle !== undefined) talk.sent(started.session_id, { lines, at: short?.at ?? now().getTime(), studio });
    updateBrainMessage(store, row.id, ["queued", "parked"], { status: "running", sessionId: started.session_id, detail: null }, now());
    if (started.continuation !== undefined) setContinuation(store, row.id, started.continuation, now());
    else if (asked !== undefined && goesOn === undefined) recordNewConversation(store, row, asked, started.session_id, now());

    // e. The reply, when the session ends (only the delivery that started it holds its handle).
    if (handle !== undefined) attachReply(store, row, handle, now, started.continuation === "resumed");
    // A redelivery after a stop between the start and this line: that session's listener is gone, so nothing else would end the row.
    else if (!sessionStillLive(ctx.sessions, started.session_id)) settleStranded(store, now(), row.id);
  };
}
