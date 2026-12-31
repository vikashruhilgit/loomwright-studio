// What happens when a token limit is reached (D327): the owner's choice, the quiet message, and the stop at five times.
//
// - The choice, per limit: `tell` (tell the owner, and the work goes on) or `wait` (finish this one, then wait). No row is
//   `wait`: what every limit did before, so a limit that was saved then behaves as it did. A number set where there was
//   none starts at `tell` (`numberSaved`, called by every writer of a number).
// - Under `tell`, five times the number opens a stop: the next tool call of a session it covers is held where it is
//   (`holdAtStop`, asked by the session manager before every call), nothing new starts or resumes, and a card asks the
//   owner. The session keeps running meanwhile and loses nothing. A stop outlives a restart and a new day: only the owner
//   ends it, by the card, or by a changed number or choice.
// - A number is an agent's, a playbook's (both per day) or an agent's for one browser task.
//
// Fixed part of the safety kernel (invariant 3): no session can write a choice, a number, an allowance or an answer
// (`isTokenLimitWrite`, refused to a session by the API server; the card is refused like every approval).
//
// How far past five times: a call is held only between two answers of the model, so each conversation at work, subagents
// included, can finish the answer it is on. A lane Loomwright started itself is another program: it is counted, but not held.
import { existsSync } from "node:fs";
import { agentSettingsPath, readAgentSettings } from "../agents/settings.js";
import { LIMIT_STOP_CARD_SOURCE, OWNER, getApproval, requestApproval } from "../approvals/store.js";
import { runLaunchOf } from "../automate/run-sessions.js";
import { enqueueEvent } from "../loop/queue.js";
import { admissionRefusalPatterns } from "../sessions/types.js";
import { recordNotification } from "../notifications/record.js";
import type { Store } from "../store/store.js";
import { agentCountedTokens, appendEvent, playbookCountedTokens, playbookTokenLimit } from "./internal.js";
import type { Clock, EventRef } from "./internal.js";

export const LIMIT_SCOPES = ["agent", "playbook", "browser"] as const;
export type LimitScope = (typeof LIMIT_SCOPES)[number];
export type LimitChoice = "tell" | "wait";
/** The stop is at this many times the owner's number. Fixed. */
export const STOP_TIMES = 5;
/** The browser tool that gives the report: never held, since the task is over with it. */
const REPORT_TOOL = "mcp__kernel__kernel_look_report";

const NO_REF: EventRef = { sessionId: null, taskId: null };

export interface LimitOf {
  readonly scope: LimitScope;
  /** The agent's id, or the playbook's as text. */
  readonly key: string;
}

// ---- The choice --------------------------------------------------------------------------------------------------

/** The owner's choice, or null when they never made one: that limit waits, as all did before D327. */
export function savedChoice(store: Store, of: LimitOf): LimitChoice | null {
  return store.prepare<[string, string], LimitChoice>("SELECT choice FROM token_limit_choices WHERE scope = ? AND key = ?").pluck().get(of.scope, of.key) ?? null;
}

export const goesOn = (store: Store, of: LimitOf): boolean => savedChoice(store, of) === "tell";

function writeChoice(store: Store, of: LimitOf, choice: LimitChoice, at: string): void {
  store.prepare("INSERT INTO token_limit_choices (scope, key, choice, set_at) VALUES (?, ?, ?, ?) ON CONFLICT (scope, key) DO UPDATE SET choice = excluded.choice, set_at = excluded.set_at").run(of.scope, of.key, choice, at);
}

/** The owner's own choice. */
export function saveChoice(store: Store, of: LimitOf, choice: LimitChoice, at: string): void {
  if (savedChoice(store, of) === choice) return;
  store.transaction(() => {
    writeChoice(store, of, choice, at);
    appendEvent(store, "token_limit_choice_set", NO_REF, { scope: of.scope, key: of.key, name: nameOf(store, of), choice, by: "owner" }, at);
  });
}

/**
 * Every writer of a number calls this with the number before and after, in the transaction that writes it: a first
 * number starts at `tell`, a changed one keeps its choice, and a removed one takes its choice with it.
 */
export function numberSaved(store: Store, of: LimitOf, was: number | null | undefined, now: number | null | undefined, at: string): void {
  if ((now ?? null) === null) store.prepare("DELETE FROM token_limit_choices WHERE scope = ? AND key = ?").run(of.scope, of.key);
  else if ((was ?? null) === null) writeChoice(store, of, "tell", at);
  if ((was ?? null) !== (now ?? null)) wakeHeldStarts(store, at, STOP_REASONS);
}

/** The number itself. `undefined`: it can't be read, or is damaged. */
export function numberOf(store: Store, of: LimitOf): number | null | undefined {
  if (of.scope === "playbook") return playbookTokenLimit(store.prepare<[number], unknown>("SELECT token_limit_per_day FROM playbooks WHERE id = ?").pluck().get(Number(of.key)) ?? null);
  // Reading Wright's settings creates the file when there is none, and a count must write nothing.
  if (!existsSync(agentSettingsPath(store.dataDir, of.key))) return null;
  const read = readAgentSettings(store.dataDir, of.key);
  if (!read.ok) return read.error === "model_unset" && of.scope === "agent" ? (read.limits?.tokens_per_day ?? null) : undefined;
  if (of.scope === "agent") return read.settings.limits?.tokens_per_day ?? null;
  const browser = read.settings.browser;
  return browser === undefined || browser.access === "off" ? null : (browser.limits?.tokens ?? null);
}

export function nameOf(store: Store, of: LimitOf): string {
  if (of.scope === "playbook") return store.prepare<[number], string>("SELECT name FROM playbooks WHERE id = ?").pluck().get(Number(of.key)) ?? `Playbook ${of.key}`;
  const name = of.key === "wright" ? "Wright" : (store.prepare<[string], string>("SELECT display_name FROM agents WHERE id = ?").pluck().get(of.key) ?? of.key);
  return of.scope === "browser" ? `${name}'s web task` : name;
}

// ---- What was used -----------------------------------------------------------------------------------------------

/** The API calls counted since each session's last result: the SDK repeats one call's usage on each of its messages. */
const calls = new WeakMap<Store, Map<number, Map<string, { spent: number; said: number }>>>();

/**
 * Counts a session's use while it works, since the budget counts only at a `result`. An answer's own length is reported
 * before it is complete, so what it says is estimated from its text (four bytes a token) when that is more. Hidden
 * thinking is missing until the result, which then replaces this count.
 */
export function countLive(store: Store, clock: Clock, session: number, message: unknown): void {
  const m = message as { readonly type?: unknown; readonly message?: { readonly id?: unknown; readonly usage?: Readonly<Record<string, unknown>>; readonly content?: unknown } };
  if (m.type !== "assistant" || typeof m.message?.id !== "string" || m.message.usage === undefined) return;
  const { usage, id } = m.message;
  const of = (name: string): number => (typeof usage[name] === "number" && (usage[name] as number) > 0 ? Math.trunc(usage[name] as number) : 0);
  let sessions = calls.get(store);
  if (sessions === undefined) calls.set(store, (sessions = new Map()));
  let mine = sessions.get(session);
  if (mine === undefined) sessions.set(session, (mine = new Map()));
  const before = mine.get(id) ?? { spent: 0, said: 0 };
  const said = before.said + Math.ceil(Buffer.byteLength(JSON.stringify(m.message.content ?? "")) / 4);
  const spent = Math.max(before.spent, of("input_tokens") + of("cache_creation_input_tokens") + Math.max(of("output_tokens"), said));
  mine.set(id, { spent, said });
  const more = spent - before.spent;
  if (more <= 0) return;
  store
    .prepare("INSERT INTO session_live_usage (session_id, day, tokens) VALUES (?, ?, ?) ON CONFLICT (session_id) DO UPDATE SET tokens = tokens + excluded.tokens, day = excluded.day")
    .run(session, clock.dayOf(clock.now()), more);
}

/** The result that was just metered holds it all. In the meter's transaction. */
export function liveMetered(store: Store, session: number): void {
  store.prepare("DELETE FROM session_live_usage WHERE session_id = ?").run(session);
  calls.get(store)?.delete(session);
}

/** Used today, with what the sessions at work haven't been metered for yet. Not for a browser task, which counts itself. */
export function usedToday(store: Store, of: LimitOf, day: string): number {
  const column = of.scope === "playbook" ? "playbook" : "agent";
  const key = of.scope === "playbook" ? Number(of.key) : of.key;
  const live = store.prepare<[string, string | number], number>(`SELECT COALESCE(SUM(l.tokens), 0) FROM session_live_usage l JOIN sessions s ON s.id = l.session_id WHERE l.day = ? AND s.${column} = ?`).pluck().get(day, key) ?? 0;
  return live + (of.scope === "playbook" ? playbookCountedTokens(store, Number(of.key), day) : agentCountedTokens(store, of.key, day));
}

/** From how much use on `day` the number counts: 0, or what was used when the owner let it go on. */
export function allowedFrom(store: Store, of: LimitOf, day: string): number {
  return store.prepare<[string, string, string], number>("SELECT base FROM token_limit_allowances WHERE scope = ? AND key = ? AND day = ?").pluck().get(of.scope, of.key, day) ?? 0;
}

function allow(store: Store, of: LimitOf, day: string, base: number, at: string): void {
  store.prepare("INSERT INTO token_limit_allowances (scope, key, day, base, at) VALUES (?, ?, ?, ?, ?) ON CONFLICT (scope, key, day) DO UPDATE SET base = MAX(base, excluded.base), at = excluded.at").run(of.scope, of.key, day, base, at);
}

// ---- The quiet message --------------------------------------------------------------------------------------------

export interface Reached {
  readonly of: LimitOf;
  readonly day: string;
  readonly limit: number;
  readonly used: number;
  readonly choice: LimitChoice;
  readonly session: number | null;
}

/** The message on Budget & audit that a number was reached. Once per day and number; never a pop-up. */
export function noteReached(store: Store, r: Reached, at: string): void {
  const base = allowedFrom(store, r.of, r.day);
  const added = store
    .prepare("INSERT OR IGNORE INTO token_limit_notices (scope, key, day, base, limit_tokens, used, choice, session_id, at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)")
    .run(r.of.scope, r.of.key, r.day, base, r.limit, r.used, r.choice, r.session, at).changes;
  if (added === 1 && r.choice === "tell") {
    appendEvent(store, "token_limit_told", { sessionId: r.session, taskId: null }, { scope: r.of.scope, key: r.of.key, name: nameOf(store, r.of), day: r.day, counted_tokens: r.used, limit: r.limit }, at);
  }
}

// ---- The stop ----------------------------------------------------------------------------------------------------

export interface StopRow {
  readonly id: number;
  readonly scope: LimitScope;
  readonly key: string;
  /** For a browser task `task:<id>`. */
  readonly day: string;
  readonly limit_tokens: number;
  readonly used: number;
  readonly approval_id: number;
  readonly status: "open" | "went_on" | "ended" | "changed" | "over";
  readonly opened_at: string;
  readonly closed_at: string | null;
}

export const openStop = (store: Store, of: LimitOf): StopRow | undefined => store.prepare<[string, string], StopRow>("SELECT * FROM token_limit_stops WHERE scope = ? AND key = ? AND status = 'open'").get(of.scope, of.key);
export const openStops = (store: Store): StopRow[] => store.prepare<[], StopRow>("SELECT * FROM token_limit_stops WHERE status = 'open' ORDER BY id").all();

function askOwner(store: Store, of: LimitOf, limit: number, used: number, now: Date): number {
  const name = nameOf(store, of);
  const payload = { source: LIMIT_STOP_CARD_SOURCE, scope: of.scope, key: of.key, name, limit, used };
  const action = `${name.slice(0, 120)} used ${STOP_TIMES} times its number of tokens. Go on?`;
  const { id } = requestApproval(store, { agent: name, sessionId: null, action, payload, source: "tool", notify: false }, now);
  recordNotification(store, { source: "kernel:limit-stop", title: action, body: "The work waits where it is, and nothing is lost. Answer in Approvals.", about: { card: id } }, now);
  return id;
}

/** Opens the stop and its card together, or answers the open one. */
function openAt(store: Store, of: LimitOf, day: string, limit: number, used: number, now: Date): StopRow {
  return store.transaction(() => {
    const open = openStop(store, of);
    if (open !== undefined) return open;
    const at = now.toISOString();
    const card = askOwner(store, of, limit, used, now);
    store.prepare("INSERT INTO token_limit_stops (scope, key, day, limit_tokens, used, approval_id, status, opened_at) VALUES (?, ?, ?, ?, ?, ?, 'open', ?)").run(of.scope, of.key, day, limit, used, card, at);
    appendEvent(store, "token_limit_stopped", NO_REF, { scope: of.scope, key: of.key, name: nameOf(store, of), counted_tokens: used, limit, approval_id: card }, at);
    return openStop(store, of) as StopRow;
  });
}

function close(store: Store, stop: StopRow, status: Exclude<StopRow["status"], "open">, day: string, now: Date): void {
  const at = now.toISOString();
  if (store.prepare("UPDATE token_limit_stops SET status = ?, closed_at = ?, closed_day = ? WHERE id = ? AND status = 'open'").run(status, at, day, stop.id).changes !== 1) return;
  if (store.prepare("UPDATE approvals SET status = 'denied', decision = 'deny', decided_by = 'kernel', decided_at = ? WHERE id = ? AND status = 'pending'").run(at, stop.approval_id).changes === 1) {
    appendEvent(store, "approval_decided", NO_REF, { id: stop.approval_id, decision: "deny", by: "kernel", withdrawn_question: `token_limit_${status}` }, at);
  }
  appendEvent(store, "token_limit_stop_closed", NO_REF, { scope: stop.scope, key: stop.key, name: nameOf(store, stop), outcome: status, approval_id: stop.approval_id }, at);
  wakeHeldStarts(store, at);
  if (status !== "ended" && status !== "over") goOnAfterRestart(store, stop, now);
}

/** Starts parked at a limit are asked about again on the loop's next pass. One that is still refused parks again. */
const STOP_REASONS = ["limit_stop", "limit_stop_ended"];
export function wakeHeldStarts(store: Store, at: string, reasons: readonly string[] = [...STOP_REASONS, "agent_daily_limit", "playbook_daily_limit"]): void {
  for (const reason of reasons) {
    const [withTime, without] = admissionRefusalPatterns(reason);
    store.prepare("UPDATE event_queue SET not_before = ? WHERE status = 'pending' AND not_before > ? AND (last_error LIKE ? OR last_error LIKE ?)").run(at, at, withTime, without);
  }
}

/**
 * A held session that a restart cut off goes on by a message to its agent, which resumes it. Not a playbook's run or a
 * Loomwright run: those carry on, or say that they ended, by their own rules.
 */
function goOnAfterRestart(store: Store, stop: StopRow, now: Date): void {
  const cut = store
    .prepare<[number], { id: number; agent: string }>(
      `SELECT s.id, s.agent FROM token_limit_stop_sessions h JOIN sessions s ON s.id = h.session_id
        WHERE h.stop_id = ? AND s.status = 'interrupted' AND s.agent IS NOT NULL AND s.playbook IS NULL
          AND NOT EXISTS (SELECT 1 FROM browser_tasks b WHERE b.session_id = s.id)
          AND s.id = (SELECT MAX(x.id) FROM sessions x WHERE x.agent = s.agent)`,
    )
    .all(stop.id);
  for (const s of cut) {
    if (runLaunchOf(store, s.id) !== undefined) continue;
    enqueueEvent(store, { kind: "message", payload: { agent: s.agent, text: "The owner let the work go on. Studio had stopped in between: carry on from where you were cut off." }, sourceRef: `token-limit-stop:${stop.id}` }, now);
  }
}

/** Whether a browser task is still the one at work. */
const taskRuns = (store: Store, day: string): boolean => store.prepare<[number], number>("SELECT 1 FROM browser_tasks WHERE id = ? AND status = 'running'").pluck().get(Number(day.slice(5))) !== undefined;

/** Acts on the owner's answer, or on a number or choice they changed since. Answers whether the stop is still open. */
export function settleStop(store: Store, clock: Clock, id: number, usedNow?: number): boolean {
  return store.transaction(() => {
    const stop = store.prepare<[number], StopRow>("SELECT * FROM token_limit_stops WHERE id = ?").get(id);
    if (stop === undefined || stop.status !== "open") return false;
    const now = clock.now();
    const today = clock.dayOf(now);
    const day = stop.scope === "browser" ? stop.day : today;
    const used = usedNow ?? (stop.scope === "browser" ? stop.used : usedToday(store, stop, today));
    const card = getApproval(store, stop.approval_id);
    if (card?.status === "approved") {
      allow(store, stop, day, used, now.toISOString());
      close(store, stop, "went_on", today, now);
      return false;
    }
    if (card?.status === "denied" && card.decided_by === OWNER) {
      close(store, stop, "ended", today, now);
      return false;
    }
    if (stop.scope === "browser") {
      if (taskRuns(store, stop.day)) return true;
      close(store, stop, "over", today, now);
      return false;
    }
    const number = numberOf(store, stop);
    // Read again only for a change of the owner's: a new day alone, or a file that can't be read, ends no stop.
    const changed = number !== undefined && (number !== stop.limit_tokens || !goesOn(store, stop));
    if (changed && (number === null || !goesOn(store, stop) || used < allowedFrom(store, stop, today) + STOP_TIMES * number)) {
      close(store, stop, "changed", today, now);
      return false;
    }
    // Something other than the owner took the card away: they are asked again.
    if (card?.status !== "pending") store.prepare("UPDATE token_limit_stops SET approval_id = ? WHERE id = ?").run(askOwner(store, stop, stop.limit_tokens, used, now), stop.id);
    return true;
  });
}

export function settleStops(store: Store, clock: Clock): void {
  for (const stop of openStops(store)) settleStop(store, clock, stop.id);
}

/** Whether the owner ended a stop of this limit today, and neither let it start again nor changed its number since. */
export function endedToday(store: Store, of: LimitOf, day: string): boolean {
  const ended = store.prepare<[string, string, string], { closed_at: string; limit_tokens: number }>("SELECT closed_at, limit_tokens FROM token_limit_stops WHERE scope = ? AND key = ? AND status = 'ended' AND closed_day = ? ORDER BY id DESC LIMIT 1").get(of.scope, of.key, day);
  if (ended === undefined) return false;
  const number = numberOf(store, of);
  if (number !== undefined && number !== ended.limit_tokens) return false;
  const at = ended.closed_at;
  const freed = store.prepare<[string, string, string], string>("SELECT at FROM token_limit_allowances WHERE scope = ? AND key = ? AND day = ?").pluck().get(of.scope, of.key, day);
  return freed === undefined || freed < at;
}

export interface LimitStopRefusal {
  readonly reason: "limit_stop" | "limit_stop_ended";
  readonly retryAt: string | null;
  readonly details: Readonly<Record<string, unknown>>;
}

/** Admission's part, for a start and a resume alike: nothing begins while a stop is open. In admission's transaction. */
export function limitStopRefusal(store: Store, clock: Clock, of: LimitOf, limit: number | null | undefined, now: Date): LimitStopRefusal | null {
  const day = clock.dayOf(now);
  const open = openStop(store, of);
  if (open !== undefined && settleStop(store, clock, open.id)) return { reason: "limit_stop", retryAt: null, details: { scope: of.scope, approval_id: open.approval_id, limit: open.limit_tokens } };
  if (endedToday(store, of, day)) return { reason: "limit_stop_ended", retryAt: clock.startOfNextDay(now).toISOString(), details: { scope: of.scope, day } };
  if ((limit ?? null) === null || !goesOn(store, of)) return null;
  const used = usedToday(store, of, day);
  if (used < allowedFrom(store, of, day) + STOP_TIMES * (limit as number)) return null;
  const stop = openAt(store, of, day, limit as number, used, now);
  return { reason: "limit_stop", retryAt: null, details: { scope: of.scope, approval_id: stop.approval_id, limit, counted_tokens: used } };
}

// ---- The gate ----------------------------------------------------------------------------------------------------

/** The running browser task of a session, as `../browser/looking.ts` counts it. */
export interface BrowserUse {
  readonly task: number;
  readonly agent: string;
  readonly limit: number;
  readonly tokens: number;
  readonly goesOn: boolean;
}

export interface HoldDeps {
  readonly store: Store;
  readonly clock: Clock;
  readonly browserUse?: (session: number) => BrowserUse | undefined;
  /** A held browser task's minutes stand still. */
  readonly browserHeld?: (session: number, held: boolean) => void;
  /** The owner ended the work: a browser task ends as one that reached its tokens. */
  readonly browserEnded?: (session: number) => void;
  readonly wait?: (ms: number) => Promise<void>;
}

/** `go`: the call is judged as always. `stop`: the owner ended the work. `gone`: the session ended or was replaced. `again`: held as long as one call can be. */
export type HoldAnswer = "go" | "stop" | "gone" | "again";
const POLL_MS = 1_000;
/** Longer than the owner is ever away, and less than the CLI waits for one hook (`GATE_TIMEOUT_S`, `../sessions/manager.ts`). */
const HOLD_MAX_MS = 13 * 24 * 60 * 60_000;

/** The stop that covers this session now, opened when its use calls for one; `ended` when the owner ended it. */
function coveringStop(deps: HoldDeps, session: number, browser: BrowserUse | undefined): StopRow | "ended" | undefined {
  const { store, clock } = deps;
  const row = store.prepare<[number], { agent: string | null; playbook: number | null }>("SELECT agent, playbook FROM sessions WHERE id = ?").get(session);
  if (row === undefined) return undefined;
  const now = clock.now();
  const at = now.toISOString();
  const today = clock.dayOf(now);
  const each: { of: LimitOf; day: string; used: () => number; limit: number | null | undefined; tell: boolean }[] = [];
  if (row.agent !== null) {
    const of = { scope: "agent", key: row.agent } as const;
    each.push({ of, day: today, used: () => usedToday(store, of, today), limit: numberOf(store, of), tell: goesOn(store, of) });
  }
  if (row.playbook !== null) {
    const of = { scope: "playbook", key: String(row.playbook) } as const;
    each.push({ of, day: today, used: () => usedToday(store, of, today), limit: numberOf(store, of), tell: goesOn(store, of) });
  }
  if (browser !== undefined) each.push({ of: { scope: "browser", key: browser.agent }, day: `task:${browser.task}`, used: () => browser.tokens, limit: browser.limit, tell: browser.goesOn });
  for (const { of, day, used, limit, tell } of each) {
    const open = openStop(store, of);
    if (open !== undefined && settleStop(store, clock, open.id, of.scope === "browser" ? browser?.tokens : undefined)) return open;
    if (of.scope === "browser" ? store.prepare<[string, string, string], number>("SELECT 1 FROM token_limit_stops WHERE scope = ? AND key = ? AND day = ? AND status = 'ended'").pluck().get(of.scope, of.key, day) !== undefined : endedToday(store, of, day)) return "ended";
    if (!tell || limit === null || limit === undefined) continue;
    const spent = used();
    const base = allowedFrom(store, of, day);
    if (spent >= base + limit) noteReached(store, { of, day, limit, used: spent, choice: "tell", session }, at);
    if (spent >= base + STOP_TIMES * limit) return openAt(store, of, day, limit, spent, now);
  }
  return undefined;
}

/** Asked before each tool call of a session: answers once no stop covers it. */
export async function holdAtStop(deps: HoldDeps, session: number, tool: string, gone: () => boolean): Promise<HoldAnswer> {
  const { store } = deps;
  if (tool === REPORT_TOOL) return "go";
  const wait = deps.wait ?? ((ms) => new Promise<void>((done) => setTimeout(done, ms)));
  let waited = 0;
  let held = false;
  try {
    for (;;) {
      if (gone() || !store.isOpen) return "gone";
      const stop = store.transaction(() => coveringStop(deps, session, deps.browserUse?.(session)));
      if (stop === undefined) return "go";
      if (stop === "ended") {
        deps.browserEnded?.(session);
        return "stop";
      }
      if (!held) {
        held = true;
        deps.browserHeld?.(session, true);
      }
      store.prepare("INSERT OR IGNORE INTO token_limit_stop_sessions (stop_id, session_id) VALUES (?, ?)").run(stop.id, session);
      if (waited >= HOLD_MAX_MS) return "again";
      await wait(POLL_MS);
      waited += POLL_MS;
    }
  } finally {
    if (held) deps.browserHeld?.(session, false);
  }
}

// ---- The owner's buttons -------------------------------------------------------------------------------------------

/** "Start now" under `wait`, or after the owner ended a stop: from here the number counts anew today. */
export function startNow(store: Store, clock: Clock, of: LimitOf): void {
  const now = clock.now();
  const at = now.toISOString();
  const day = clock.dayOf(now);
  store.transaction(() => {
    allow(store, of, day, usedToday(store, of, day), at);
    store.prepare("UPDATE token_limit_notices SET closed_at = ? WHERE scope = ? AND key = ? AND closed_at IS NULL").run(at, of.scope, of.key);
    appendEvent(store, "token_limit_let_on", NO_REF, { scope: of.scope, key: of.key, name: nameOf(store, of), day, by: "owner" }, at);
    wakeHeldStarts(store, at);
  });
}

/** The owner's writes here, all refused to a kernel-started session. */
export const isTokenLimitWrite = (method: string | undefined, path: string): boolean => method !== undefined && method !== "GET" && method !== "HEAD" && /^\/budget\/limits(\/|$)/.test(path);
