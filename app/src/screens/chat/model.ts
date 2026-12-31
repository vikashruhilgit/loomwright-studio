// Chat's plain helpers: the bridge fallback, routing, writes, and the small
// parsers the screen needs. No React here, so each is tested on its own.
//
// Every kernel string is untrusted data (invariant 3): nothing here builds
// markup or an `href` from one; the parsers only read the kernel's own fixed
// phrasing (`retry at <ISO>`, `agent:<id>`).
import type { BrainMessage, ApiResult, Approval, KernelConnectionState, RosterEntry, RoutePath, StudioBridge, Trigger } from "../../api/contract";
import { getBridge } from "../../api/bridge";
import type { AvatarState } from "../../components/Avatar/Avatar";
import type { EventKind } from "../../components/EventCard/EventCard";
import { type Failure, type ReadStep, failureOf } from "../../components/Failure/failure-model";
import { keepFailure } from "../../components/Failure/failure-log";
import type { StatusState } from "../../components/StatusDot/StatusDot";
import { liveStoreFor } from "../../store/react";
import type { ResourceName } from "../../store/resources";
import type { ResourceError } from "../../store/store";
import { countText, dateTimeText, timeText } from "../../components/format";

export const WRIGHT = "wright";

const UNREACHABLE: KernelConnectionState = { state: "unreachable", reason: "connection_failed" };

/**
 * The bridge used when there is none: no `api` prop and no `window.api` (the
 * shell's unit tests, before any preload). Every read answers "unreachable",
 * so the hooks run in their usual order, nothing throws, the Crew group shows
 * its empty line and the screen its error state.
 */
export const INERT_BRIDGE: StudioBridge = {
  connection: async () => UNREACHABLE,
  request: async <R>(): Promise<ApiResult<R>> => ({ ok: false, status: 0, connection: { state: "unreachable", reason: "connection_failed" } }),
  feed: {
    subscribe: async () => UNREACHABLE,
    unsubscribe: async () => undefined,
    onFrame: () => () => undefined,
  },
  onNavigate: () => () => undefined,
};

/** The bridge a Chat component uses: its prop, else `window.api`, else the inert one. */
export function resolveBridge(api: StudioBridge | undefined): StudioBridge {
  // `getBridge()` is typed non-null, but at runtime it is undefined when no preload ran (App.test.tsx): keep the `??`.
  return api ?? (getBridge() as StudioBridge | undefined) ?? INERT_BRIDGE;
}

// ---- routing ---------------------------------------------------------------------

/** The agent id a `#/chat/<id>` hash names; `undefined` for `#/chat` or anything else. */
export function hashAgent(hash: string): string | undefined {
  const match = /^#\/chat\/([^/?#]+)/.exec(hash);
  if (match?.[1] === undefined) return undefined;
  try {
    return decodeURIComponent(match[1]);
  } catch {
    return undefined;
  }
}

/** The route for `agent`'s thread: Wright's is always `#/chat`. */
export function threadHash(agent: string): string {
  return agent === WRIGHT ? "#/chat" : `#/chat/${encodeURIComponent(agent)}`;
}

/** The route to playbook `id`'s card in Wright's thread (`hashAgent` reads it as Wright's, the shell as Chat). */
export function playbookCardHash(id: number): string {
  return `#/chat?playbook=${id}`;
}

const PLAYBOOK_CARD_ROUTE = /^#\/chat\?playbook=([1-9][0-9]{0,15})$/;

/** The playbook a `#/chat?playbook=<id>` route names, or `undefined`. */
export function playbookFromHash(hash: string): number | undefined {
  const match = PLAYBOOK_CARD_ROUTE.exec(hash);
  const id = match === null ? Number.NaN : Number(match[1]);
  return Number.isSafeInteger(id) ? id : undefined;
}

/** Which part of a message row a reveal route names: the owner's turn (the Reply) or the agent's answer. */
export type MessagePart = "reply" | "answer";

/**
 * The route to message `id`'s row in `agent`'s thread, scrolled to `part`:
 * `#/chat?reply=<id>` (Wright's thread) or `#/chat/<agent>?answer=<id>`.
 * `hashAgent` still reads the agent, the shell still reads Chat.
 */
export function messageHash(agent: string, id: number, part: MessagePart): string {
  return `${threadHash(agent)}?${part}=${id}`;
}

const MESSAGE_ROUTE = /^#\/chat(?:\/[^/?#]+)?\?(reply|answer)=([1-9][0-9]{0,15})$/;

/** The message row (and part) a `messageHash` route names, or `undefined`. */
export function messageFromHash(hash: string): { readonly id: number; readonly part: MessagePart } | undefined {
  const match = MESSAGE_ROUTE.exec(hash);
  if (match === null) return undefined;
  const id = Number(match[2]);
  return Number.isSafeInteger(id) ? { id, part: match[1] === "answer" ? "answer" : "reply" } : undefined;
}

// Message rows a reveal looked for and could not find (the thread is gone, or its cursor ran out), per bridge
// for the app's lifetime: the link that named one is replaced by a plain sentence (CharterAsk).
const unfound = new WeakMap<StudioBridge, Set<number>>();
const unfoundListeners = new Set<() => void>();
let unfoundVersion = 0;

/** The thread says message `id`'s row cannot be found: every link to it reads as words instead. */
export function markMessageUnfound(api: StudioBridge, id: number): void {
  let ids = unfound.get(api);
  if (ids === undefined) {
    ids = new Set();
    unfound.set(api, ids);
  }
  if (ids.has(id)) return;
  ids.add(id);
  unfoundVersion += 1;
  for (const listener of [...unfoundListeners]) listener();
}

export function messageUnfound(api: StudioBridge, id: number): boolean {
  return unfound.get(api)?.has(id) === true;
}

export function subscribeUnfound(listener: () => void): () => void {
  unfoundListeners.add(listener);
  return () => {
    unfoundListeners.delete(listener);
  };
}

export function unfoundSnapshot(): number {
  return unfoundVersion;
}

export function navigate(hash: string): void {
  window.location.hash = hash;
}

/**
 * A link's click: following an `href` equal to the current hash fires no
 * `hashchange`, so say it again (the screen scrolls or selects once more).
 * The link itself still navigates; nothing else is done.
 */
export function rehashIfCurrent(href: string): void {
  if (window.location.hash === href) window.dispatchEvent(new HashChangeEvent("hashchange"));
}

/** The roster's specialists: every entry but Wright, who never appears under Crew (D25). */
export function specialists(roster: readonly RosterEntry[] | undefined): readonly RosterEntry[] {
  return (roster ?? []).filter((a) => a.id !== WRIGHT);
}

// ---- agent state -----------------------------------------------------------------------

/** The page a message sent to Wright (D296), or `undefined`: its address, and whether a part of that was left out. Its answer is a message of its own. As `pageSent` in `kernel/src/brain/messages.ts`. */
export function pageSent(item: { readonly source: string; readonly status: string; readonly detail: string | null }): { readonly address: string; readonly cut: boolean } | undefined {
  const [, cut, address] = (item.source === "ask" && item.status === "replied" && /^page_sent(_cut)?: (.+)$/.exec(item.detail ?? "")) || [];
  return address === undefined ? undefined : { address, cut: cut !== undefined };
}

/** "about 240 words": the count is a program's, so it isn't given to the last word. */
export function aboutWords(n: number): string {
  const step = n < 20 ? 1 : n < 1_000 ? 10 : 100;
  return `about ${countText(Math.round(n / step) * step)} ${n === 1 ? "word" : "words"}`;
}

/**
 * What stands under the owner's question in a message that sent Wright a page, by its address (D296) or by its text (D299) or parts
 * of it (D302), and what is said of it after the task. Of a text the kernel keeps only the site and the number of words (`pageRead`
 * there), of parts the site and how many (`pagePartsSent`).
 */
export function sentAlong(item: Parameters<typeof pageSent>[0]): { readonly line: string; readonly after: string } | undefined {
  const page = pageSent(item);
  if (page !== undefined) return { line: page.address, after: `This address went to Wright, to open in its own page, signed out.${page.cut ? " A part of it was left out, so Wright may have seen a different page." : ""}` };
  const [, parts, gaps, drawn, where] = (item.source === "ask" && item.status === "replied" && /^page_parts: (\d+) (\d+)( drawn)? (\S+)$/.exec(item.detail ?? "")) || [];
  if (where !== undefined) {
    const some = (n: number, one: string, more: string): string | undefined => (n === 0 ? undefined : `${n} ${n === 1 ? one : more}`);
    const what = [some(Number(parts), "part", "parts"), some(Number(gaps), "distance", "distances")].filter(Boolean).join(" and ");
    if (drawn !== undefined) return { line: `With your drawing on a page${where === "-" ? "" : ` on ${where}`}${what === "" ? "" : `, and ${what}`}`, after: `Wright was given the picture you drew on${what === "" ? "" : " and what you picked"}. Studio keeps none of it${where === "-" ? "" : ", only the site"}.` };
    return { line: `With ${what} of a page${where === "-" ? "" : ` on ${where}`}`, after: `Wright was given what you picked. Studio keeps only how many there were${where === "-" ? "" : " and the site"}.` };
  }
  const [, cut, words, site] = (item.source === "ask" && item.status === "replied" && /^page_read(_cut)?: (\d+) (\S+)$/.exec(item.detail ?? "")) || [];
  if (site === undefined) return undefined;
  return { line: `With the text of a page on ${site}, ${aboutWords(Number(words))}`, after: `Wright was given the text of the page. Studio keeps only the site and the number of words.${cut === undefined ? "" : " The page was very long, so only its beginning went."}` };
}

/** An agent's avatar state from the roster and the pending approvals. */
export function agentAvatarState(agent: RosterEntry | undefined, approvals: readonly Approval[] | undefined): AvatarState {
  if (agent === undefined) return "idle";
  if (agent.status === "off") return "danger";
  if ((approvals ?? []).some((a) => a.status === "pending" && a.requesting_agent === agent.id)) return "waiting";
  if (agent.sessions_running > 0) return "working";
  return "idle";
}

/** The title row's chip: the StatusDot state and its word. */
export function chipFor(state: AvatarState): { readonly dot: StatusState; readonly word: string } {
  switch (state) {
    case "danger":
      return { dot: "failed", word: "off" };
    case "waiting":
      return { dot: "waiting", word: "waiting on you" };
    case "working":
      return { dot: "working", word: "working" };
    default:
      return { dot: "idle", word: "idle" };
  }
}

/** A thread's title-row chip: the StatusDot state, its word, and the count that makes it actionable. */
export interface TitleChip {
  readonly dot: StatusState;
  readonly word: string;
  /** StatusDot's `meta`: how many of the agent's approvals wait on the owner, when any do. */
  readonly meta?: string;
}

/**
 * The title row's chip for `agent`. Unlike the avatar (`agentAvatarState`, where
 * a pending approval wins), a running session wins here: the row says the agent
 * is working, and its pending approvals ride along as the meta
 * ("working · 2 waiting on you"). With no session running, pending approvals
 * read "waiting on you · 2". An agent that is off reads "off" first.
 */
export function titleChipFor(agent: RosterEntry | undefined, approvals: readonly Approval[] | undefined): TitleChip {
  if (agent === undefined) return chipFor("idle");
  if (agent.status === "off") return chipFor("danger");
  const waiting = (approvals ?? []).filter((a) => a.status === "pending" && a.requesting_agent === agent.id).length;
  if (agent.sessions_running > 0) return waiting > 0 ? { ...chipFor("working"), meta: `${waiting} waiting on you` } : chipFor("working");
  if (waiting > 0) return { ...chipFor("waiting"), meta: String(waiting) };
  return chipFor("idle");
}

// ---- thread items -------------------------------------------------------------------------

/** A thread event's kind on EventCard's six (`trigger_fired` and `trigger_registered` read as a playbook line). */
export function eventKindOf(kind: string): EventKind {
  if (kind === "session_status" || kind.startsWith("session_")) return "session";
  if (kind.startsWith("playbook_") || kind === "trigger_fired" || kind === "trigger_registered") return "playbook";
  if (kind.startsWith("agent_")) return "agent";
  if (kind.startsWith("approval_")) return "approval";
  return "hook";
}

/** Where an event line's subject opens. */
export function eventTarget(kind: EventKind): string {
  switch (kind) {
    case "session":
      return "#/sessions";
    case "agent":
      return "#/team";
    case "approval":
      return "#/approvals";
    default:
      return "#/chat";
  }
}

/** The kernel's parked detail ends `retry at <ISO>` (kernel/src/brain/handler.ts); anything else is unknown. */
const RETRY_AT = /(?:^|;\s*)retry at (\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?Z)\s*$/;

/** The retry time inside a parked message's `detail`, or `null` when it does not name one. */
export function parseRetryAt(detail: string | null): string | null {
  if (detail === null) return null;
  const iso = RETRY_AT.exec(detail)?.[1];
  if (iso === undefined || Number.isNaN(Date.parse(iso))) return null;
  return iso;
}

/** A ref field (`ref` is `unknown` on the wire) as a positive integer id. */
export function refId(ref: unknown, field: string): number | undefined {
  if (typeof ref !== "object" || ref === null) return undefined;
  const value = (ref as Record<string, unknown>)[field];
  const n = typeof value === "string" && /^[1-9][0-9]*$/.test(value) ? Number(value) : value;
  return typeof n === "number" && Number.isSafeInteger(n) && n > 0 ? n : undefined;
}

// ---- triggers ------------------------------------------------------------------------------

/**
 * A trigger's schedule in words. `spec` is `unknown` and untrusted: it is read
 * by type checks only. `{at}` reads `once at <when>`, `{cron, tz}` reads
 * `cron <cron> (<tz>)`, and anything else reads as the trigger's kind alone.
 */
export function triggerSchedule(trigger: Trigger): string {
  if (trigger.watch !== undefined) return `starts when ${trigger.watch.waits}`;
  const spec = trigger.spec;
  if (typeof spec === "object" && spec !== null) {
    const { at, cron, tz } = spec as { readonly at?: unknown; readonly cron?: unknown; readonly tz?: unknown };
    if (typeof at === "string") return `once at ${when(at)}`;
    if (typeof cron === "string" && typeof tz === "string") return `cron ${cron} (${tz})`;
  }
  return trigger.kind;
}

export type TriggerState = "on" | "off" | "spent";

/**
 * A trigger's state: `on`, `off`, or `spent` (a `once` that is off because its
 * instant came: fired, or recorded as a miss). It mirrors the kernel's
 * `spentOnce` (kernel/src/triggers/store.ts) as far as `GET /triggers` lets the
 * app see: an off `once` nobody ever toggled, or one that fired after its
 * newest toggle, is spent. The kernel also reads the newest `trigger_toggled`
 * event, which the row does not carry, so a `once` someone turned on that was
 * then missed (not fired) reads `off` here, though the kernel counts it spent.
 */
export function triggerState(trigger: Trigger): TriggerState {
  if (trigger.enabled) return "on";
  if (trigger.kind !== "once") return "off";
  if (trigger.enabled_changed_by === null) return "spent";
  if (trigger.last_fired_at !== null && trigger.enabled_changed_at !== null && Date.parse(trigger.last_fired_at) > Date.parse(trigger.enabled_changed_at)) return "spent";
  return "off";
}

// ---- time --------------------------------------------------------------------------------

/** `HH:MM` local, or the raw text when it is not a time. */
export function clock(iso: string | null | undefined): string {
  if (iso === null || iso === undefined) return "";
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return iso;
  return timeText(at, { hour: "2-digit", minute: "2-digit", hour12: false }, []);
}

/** A date and time, for a retry or a next fire. */
export function when(iso: string): string {
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return iso;
  return dateTimeText(at, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", hour12: false }, []);
}

// ---- writes -------------------------------------------------------------------------------

/** A refusal carries the kernel's body when it answered one (thread continuity reads its `reason`, `size`, `bound`). */
export type WriteOutcome<R> =
  | { readonly ok: true; readonly status: number; readonly body: R }
  | { readonly ok: false; readonly status: number; readonly code: string; readonly text: string; readonly body?: unknown; readonly failure: Failure };

/** A refusal as the owner reads it: the kernel's `message` and its `error` code, as text. */
export function refusalOf(result: ApiResult<unknown> | undefined): { readonly status: number; readonly code: string; readonly text: string } {
  if (result === undefined) return { status: 0, code: "bridge_failed", text: "The request did not reach the kernel." };
  if (result.ok) return { status: result.status, code: "", text: "" };
  if ("connection" in result) return { status: 0, code: result.connection.state, text: "The kernel is not reachable." };
  const code = typeof result.body?.error === "string" ? result.body.error : "refused";
  const message = typeof result.body?.message === "string" ? result.body.message : "";
  return { status: result.status, code, text: message === "" ? code : `${message} (${code})` };
}

/** What each write does, in words, for the actual error (D240). */
const WRITES: Readonly<Partial<Record<RoutePath, string>>> = Object.freeze({
  "/automations/drafts": "Switch on an idea",
  "/approvals/:id/approve": "Allow a card",
  "/approvals/:id/deny": "Deny a card",
  "/ask": "Send a message",
  "/loomwright/requirement-threads/:id/turns": "Send a reply in a requirement chat",
  "/messages/:id/take-back": "Take a message back",
  "/playbooks/:id/archive": "Archive a playbook",
  "/playbooks/:id/off": "Turn a playbook off",
  "/playbooks/:id/restore": "Restore a playbook",
  "/playbooks/:id/run": "Run a playbook",
  "/playbooks/:id/set": "Change a playbook",
  "/sessions/:id/stop": "Stop a session",
  "/threads/:agent/:thread/rename": "Rename a thread",
  "/threads/:agent/:thread/start-fresh": "Start a thread fresh",
  "/threads/:agent/:thread/summarize": "Summarize a thread",
  "/triggers/:id/off": "Turn a schedule off",
  "/triggers/:id/on": "Turn a schedule on",
  "/workspaces": "Use a folder",
});

/** Writes that send the owner's words. */
const SENDS: ReadonlySet<RoutePath> = new Set(["/ask", "/loomwright/requirement-threads/:id/turns"]);

/** Refusals the caller answers with a next step, so nothing failed: a confirm, or the summary that is already there. */
const NEXT_STEPS: ReadonlySet<string> = new Set(["needs_confirmation", "summary_exists"]);

/**
 * One write through the bridge (`path` exactly as in `CONTRACT_ROUTES`), then
 * a refetch of each resource it changes once the kernel said yes.
 */
export async function write<R = unknown>(
  api: StudioBridge,
  path: RoutePath,
  params: Readonly<Record<string, string | number>> | undefined,
  body: unknown,
  refetch: readonly ResourceName[],
): Promise<WriteOutcome<R>> {
  let result: ApiResult<R> | undefined;
  try {
    result = await api.request<R>({ method: "POST", path, ...(params === undefined ? {} : { params }), ...(body === undefined ? {} : { body }) });
  } catch {
    result = undefined;
  }
  if (result?.ok === true) {
    const store = liveStoreFor(api);
    for (const name of refetch) store.refetch(name);
    return { ok: true, status: result.status, body: result.body };
  }
  const refused = result !== undefined && !result.ok && "body" in result ? result.body : undefined;
  const message = (refused as { readonly message?: unknown } | undefined)?.message;
  const failure = failureOf(result, {
    action: WRITES[path] ?? "Change something in Studio",
    request: `POST ${path}`,
    undone: SENDS.has(path) ? "nothing was sent" : "nothing was changed",
    check: SENDS.has(path) ? "Look in the thread before you send it again." : "Look at where it stands before you try again.",
    // A question, not a failure: the kernel's words alone, with no "Nothing was changed." after them.
    refused: (code) => (NEXT_STEPS.has(code) && typeof message === "string" ? message : undefined),
  });
  if (!NEXT_STEPS.has(failure.report.code)) keepFailure(failure.report);
  return { ok: false, ...refusalOf(result), text: failure.text, ...(refused === undefined ? {} : { body: refused }), failure };
}

/**
 * An in-flight guard: `run(fn)` calls `fn` unless an earlier call is still
 * pending, in which case it drops the call and resolves `false`. The guard is
 * synchronous (two clicks in one tick cannot both pass) and is released when
 * `fn` settles, a throw included.
 */
export interface InFlightGuard {
  readonly pending: () => boolean;
  readonly run: (fn: () => Promise<void>) => Promise<boolean>;
}

export function inFlightGuard(): InFlightGuard {
  let pending = false;
  return {
    pending: () => pending,
    run: async (fn) => {
      if (pending) return false;
      pending = true;
      try {
        await fn();
      } finally {
        pending = false;
      }
      return true;
    },
  };
}

/** A thread read, for a failure's details, and what is said while the kernel is down. */
export const READ_THREAD: ReadStep = { action: "Read a thread", request: "GET /threads/:agent" };
export const THREAD_DOWN = "The kernel is not reachable, so the thread can't load.";

// ---- the composer's focus -----------------------------------------------------------------

const FOCUS_EVENT = "studio-chat-focus-composer";
/** The agent whose composer is owed focus, if any. */
let focusOwedTo: string | null = null;

/**
 * Ask `agent`'s Chat composer for focus: now if it is mounted, else as soon as
 * it mounts. The request names the agent because navigation lands later than
 * this call (the hashchange is async): the composer still on screen belongs to
 * the thread being left and must not take a request meant for the next one.
 */
export function requestComposerFocus(agent: string): void {
  focusOwedTo = agent;
  window.dispatchEvent(new Event(FOCUS_EVENT));
}

/** `agent`'s composer side: run `focus` on each request for `agent`, and once at mount if one is owed to it. */
export function onComposerFocusRequest(agent: string, focus: () => void): () => void {
  const run = (): void => {
    if (focusOwedTo !== agent) return;
    focusOwedTo = null;
    focus();
  };
  window.addEventListener(FOCUS_EVENT, run);
  run();
  return () => window.removeEventListener(FOCUS_EVENT, run);
}

/** True when nothing holds focus: the focused control unmounted (focus fell to <body>). */
export function focusLost(): boolean {
  const active = document.activeElement;
  return active === null || active === document.body || !active.isConnected;
}

// ---- last seen, per agent ------------------------------------------------------------------

const SEEN_PREFIX = "studio.chat.lastSeen.";
const seenMemory = new Map<string, number>();
const seenListeners = new Set<() => void>();
let seenVersion = 0;

/** The newest message id the owner saw in `agent`'s thread (0 when none). Works with no storage at all. */
export function readSeen(agent: string): number {
  try {
    const stored = window.localStorage.getItem(SEEN_PREFIX + agent);
    if (stored !== null && /^[0-9]+$/.test(stored)) return Math.max(Number(stored), seenMemory.get(agent) ?? 0);
  } catch {
    // No storage (or it refuses): the in-memory copy is the record.
  }
  return seenMemory.get(agent) ?? 0;
}

export function writeSeen(agent: string, id: number): void {
  if (id <= readSeen(agent)) return;
  seenMemory.set(agent, id);
  try {
    window.localStorage.setItem(SEEN_PREFIX + agent, String(id));
  } catch {
    // Kept in memory only.
  }
  seenVersion += 1;
  for (const listener of [...seenListeners]) listener();
}

// ---- answers seen, per agent (D312) ---------------------------------------------------------
//
// An answer lands in the row of the message it answers, so a row that was seen says nothing about it: what is kept is
// when the newest answer seen was written, by the kernel's clock. A thread nothing is kept for yet counts from the newest
// answer there was when Studio first kept this, so no old conversation is marked.

const ANSWER_PREFIX = "studio.chat.answerSeen.";
const ANSWERS_FROM = "studio.chat.answersFrom";
const answerMemory = new Map<string, string>();

function keptAt(key: string): string | undefined {
  try {
    const stored = window.localStorage.getItem(key);
    if (stored !== null) return stored;
  } catch {
    // No storage (or it refuses): the in-memory copy is the record.
  }
  return answerMemory.get(key);
}

function keepAt(key: string, at: string): void {
  answerMemory.set(key, at);
  try {
    window.localStorage.setItem(key, at);
  } catch {
    // Kept in memory only.
  }
  seenVersion += 1;
  for (const listener of [...seenListeners]) listener();
}

/** When the newest answer in `agent`'s own chat was written (any agent's, without one); "" when there is none. */
export function newestAnswer(messages: readonly BrainMessage[] | undefined, agent?: string): string {
  let newest = "";
  for (const m of messages ?? []) {
    if ((agent === undefined || m.agent === agent) && m.status === "replied" && (m.reply_text ?? "").trim() !== "" && m.updated_at > newest) newest = m.updated_at;
  }
  return newest;
}

/** The first messages read since Studio keeps this: every answer in them is an old one. */
export function startAnswers(messages: readonly BrainMessage[]): void {
  if (keptAt(ANSWERS_FROM) === undefined) keepAt(ANSWERS_FROM, newestAnswer(messages));
}

export function writeAnswerSeen(agent: string, at: string): void {
  if (at > (keptAt(ANSWER_PREFIX + agent) ?? "")) keepAt(ANSWER_PREFIX + agent, at);
}

/** Whether `agent`'s chat holds an answer the owner has not seen. */
export function answerUnread(messages: readonly BrainMessage[] | undefined, agent: string): boolean {
  const from = keptAt(ANSWERS_FROM);
  const seen = keptAt(ANSWER_PREFIX + agent) ?? "";
  return from !== undefined && newestAnswer(messages, agent) > (seen > from ? seen : from);
}

export function subscribeSeen(listener: () => void): () => void {
  seenListeners.add(listener);
  return () => {
    seenListeners.delete(listener);
  };
}

export function seenSnapshot(): number {
  return seenVersion;
}

/** Test-only: forget the in-memory copy. */
export function resetSeenMemory(): void {
  seenMemory.clear();
  answerMemory.clear();
  seenVersion += 1;
}
