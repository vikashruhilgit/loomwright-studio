// The Tasks screen's pure model (phase 7 item 03): the ONE home of the
// state -> column mapping, the badge tones, the "Done today" filter, the feed
// refetch predicate and the words a card and its facts show.
//
// Honest status. `GET /tasks` groups by each source's own state, verbatim, and
// the three vocabularies differ: `tasks.state` is free text (the kernel defines
// no states), a playbook run has `PLAYBOOK_RUN_STATUSES` and a session has
// `SessionStatus`. The board fixes four columns (the mockup's `COLS`) and this
// module maps every word it knows onto one of them. A badge is green (`ok`) only
// for task `done`, run `done` and session `completed`: every other word is shown
// as the kernel wrote it and is never green. A word this module does not know
// (a task's `waiting on owner`, a status a newer kernel adds) is never hidden,
// never green and never guessed into a column: it sits in the "Other" group,
// drawn only while a card is in it, with a neutral badge and its own word.
//
// Every string a row carries (a title, an agent, an item ref) is untrusted: it
// passes through `printable` (the kernel's own escaping, imported read-only from
// the Approvals screen) before it is shown. The history's sentences are
// `./history.ts`'s.
//
// Plain TypeScript: no React.
import type { EventFrame, PausedRunView, PlaybookRun, SessionSummary, TaskBoardGroup, TaskBoardItem, TaskBoardKind, TruncatedEventFrame } from "../../api/contract";
import type { BadgeTone } from "../../components/Badge/Badge";
import { printable } from "../approvals/printable";
import { runWhyText } from "../playbooks/model";
import { sessionTitle } from "../sessions/model";
import { countText, dateText, timeText } from "../../components/format";

// ---- columns -----------------------------------------------------------------------------

export type ColumnId = "wait" | "work" | "park" | "done" | "other";

export interface BoardColumn {
  readonly id: ColumnId;
  /** The mockup's column label. */
  readonly label: string;
  /** Said in place of the cards when the column is empty (the mockup's `none`). */
  readonly none: string;
}

/** The mockup's `COLS`, in its order. */
export const BOARD_COLUMNS: readonly BoardColumn[] = [
  { id: "wait", label: "Waiting on you", none: "Nothing waits on you." },
  { id: "work", label: "Working", none: "Nothing is running." },
  { id: "park", label: "Parked", none: "Nothing is parked." },
  { id: "done", label: "Done today", none: "Nothing finished yet." },
];

/**
 * The Other group: where a state word this module has not heard of is shown. It is not one of the four fixed
 * columns (`BOARD_COLUMNS`): `buildBoard` adds it only while a card is in it.
 */
export const OTHER_COLUMN: BoardColumn = { id: "other", label: "Other", none: "" };

/** A table with no prototype: a state word like `constructor` or `__proto__` is just an unknown word. Every word table here and in `./TicketPrCard.tsx` is one. */
export function table<V>(entries: Readonly<Record<string, V>>): Readonly<Record<string, V>> {
  return Object.freeze(Object.assign(Object.create(null) as Record<string, V>, entries));
}

/** D129: the board column the kernel put the run in (`board_column`); an older kernel that sends none reads Parked. */
export function pausedRunColumn(run: Pick<PausedRunView, "board_column">): "work" | "park" {
  return run.board_column === "working" ? "work" : "park";
}

/** The card's label: a run the kernel reads as going is a Working run, every other a Parked run (D129). */
export function pausedRunLabel(run: Pick<PausedRunView, "board_column">): string {
  return pausedRunColumn(run) === "work" ? "Working run" : "Parked run";
}

/** `tasks.state` (free text). Anything not listed goes to Other, never guessed into a column. */
const TASK_COLUMNS = table<ColumnId>({ waiting: "wait", working: "work", parked: "park", done: "done" });

/** `PLAYBOOK_RUN_STATUSES`. */
const RUN_COLUMNS = table<ColumnId>({
  running: "work",
  parked: "park",
  done: "done",
  failed: "done",
  skipped_duplicate: "done",
  skipped_not_enabled: "done",
  // 28d: the session started nothing and the next poll wakes the item again; the run itself is over.
  deferred: "done",
});

/**
 * `SessionStatus`. `failed:auth` is paused on the token: it waits on the owner, until a later session proves the
 * auth works again (`auth_recovered_by`, see `columnOf`).
 */
const SESSION_COLUMNS = table<ColumnId>({
  "failed:auth": "wait",
  starting: "work",
  running: "work",
  interrupted: "park",
  orphaned: "park",
  completed: "done",
  failed: "done",
  stopped: "done",
  abandoned: "done",
});

/**
 * The column a card sits in: the one mapping table above. A state this app has
 * not heard of (a task's free text; a run or session status a newer kernel adds)
 * goes to Other, shown verbatim with a neutral badge. No synonym is guessed.
 */
export function columnOf(item: Pick<TaskBoardItem, "kind" | "state"> & Partial<Pick<TaskBoardItem, "auth_recovered_by">>): ColumnId {
  const { kind, state } = item;
  // A refused token that a later session got past waits on no one: the failure is history (Done, kept to its day).
  if (kind === "session" && state === "failed:auth" && typeof item.auth_recovered_by === "number") return "done";
  if (kind === "task") {
    return TASK_COLUMNS[state] ?? "other";
  }
  if (kind === "playbook_run") return RUN_COLUMNS[state] ?? "other";
  return SESSION_COLUMNS[state] ?? "other";
}

// ---- skipped runs ------------------------------------------------------------------------

/** Local midnight of `now`'s day, as `GET /tasks`' `skipped_since` takes it: the board's "today". */
export function startOfToday(now: number): string {
  return new Date(startOfDay(now)).toISOString();
}

/**
 * The one line that stands for today's skipped runs (they are not cards), or `null` for none. Each status is said in
 * words; one this app does not know is named by its own word, never hidden.
 */
export function skippedText(skipped: { readonly count: number; readonly by_status: Readonly<Record<string, number>> } | null | undefined): string | null {
  if (skipped === null || skipped === undefined || skipped.count <= 0) return null;
  const words: Readonly<Record<string, string>> = { skipped_duplicate: "already done", skipped_not_enabled: "playbook off" };
  const parts = Object.entries(skipped.by_status)
    .filter(([, n]) => n > 0)
    .map(([status, n]) => `${countText(n)} ${Object.hasOwn(words, status) ? words[status] : printable(status)}`);
  const runs = skipped.count === 1 ? "1 run" : `${countText(skipped.count)} runs`;
  return `${runs} skipped today without starting anything (${parts.join(", ")}). They are in each playbook's history.`;
}

// ---- tones -----------------------------------------------------------------------------------

/** The mockup's `STATE_BADGE`, by the state word. `done` / `completed` are not here: `toneOf` decides green. */
const TONES = table<BadgeTone>({
  waiting: "attention",
  working: "accent",
  running: "accent",
  parked: "parked",
  interrupted: "parked",
  failed: "danger",
  "failed:auth": "danger",
});

/** The one state word per source that is green: what the kernel recorded as done. */
const OK_STATE: Readonly<Record<TaskBoardKind, string>> = { task: "done", playbook_run: "done", session: "completed" };

/** The badge tone for a state: `ok` only for task `done`, run `done` and session `completed`; anything unlisted is neutral. */
export function toneOf(kind: TaskBoardKind, state: string): BadgeTone {
  if (state === OK_STATE[kind]) return "ok";
  return TONES[state] ?? "neutral";
}

// ---- today -----------------------------------------------------------------------------------

/** Whether `iso` is on the same local calendar day as `now` (ms since the epoch). A time that does not parse is not known to be earlier, so it counts. */
export function isToday(iso: string | null, now: number): boolean {
  if (iso === null) return true;
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return true;
  const today = new Date(now);
  return at.getFullYear() === today.getFullYear() && at.getMonth() === today.getMonth() && at.getDate() === today.getDate();
}

// ---- the board ---------------------------------------------------------------------------------

export interface BoardCard {
  /** `kind:id`: the React key and the focus target. Never an index. */
  readonly key: string;
  readonly item: TaskBoardItem;
  readonly column: ColumnId;
}

export interface BoardColumnView {
  readonly column: BoardColumn;
  readonly cards: readonly BoardCard[];
}

export interface Board {
  /** The four columns, always, in order, then the Other group only while a card is in it. */
  readonly columns: readonly BoardColumnView[];
  /** The cards on the board (a card that finished before today is not one). */
  readonly total: number;
  /** Cards in Working. */
  readonly working: number;
  /** Cards in Waiting on you. */
  readonly waiting: number;
}

export function cardKey(item: Pick<TaskBoardItem, "kind" | "id">): string {
  return `${item.kind}:${item.id}`;
}

function timeOf(iso: string): number {
  const ms = Date.parse(iso);
  return Number.isNaN(ms) ? Number.NEGATIVE_INFINITY : ms;
}

/** The kernel's own order: newest `updated` first, then `kind`, then `id` descending. */
function newestFirst(a: TaskBoardItem, b: TaskBoardItem): number {
  const ta = timeOf(a.updated);
  const tb = timeOf(b.updated);
  if (ta !== tb) return ta < tb ? 1 : -1;
  if (a.kind !== b.kind) return a.kind < b.kind ? -1 : 1;
  return b.id - a.id;
}

/**
 * The response's groups as the four columns, plus Other while a card is in it. Every card lands in one; a
 * terminal card that ended before today (local time) is not on the board. Each
 * column is newest first, as the kernel orders the rows.
 *
 * `columnFor` lets the caller place a card the plain tables above do not describe (a ticket's PR, `./TicketPrCard.tsx`):
 * a column it returns wins, `undefined` falls back to `columnOf`, so every card it passes over keeps its plain column.
 */
export function buildBoard(groups: readonly TaskBoardGroup[], now: number, columnFor?: (item: TaskBoardItem) => ColumnId | undefined): Board {
  const seen = new Set<string>();
  const byColumn = new Map<ColumnId, BoardCard[]>([...BOARD_COLUMNS, OTHER_COLUMN].map((c) => [c.id, []]));
  for (const group of groups) {
    for (const item of group.items) {
      const key = cardKey(item);
      if (seen.has(key)) continue;
      const column = columnFor?.(item) ?? columnOf(item);
      if (column === "done" && !isToday(item.ended ?? item.updated, now)) continue;
      seen.add(key);
      byColumn.get(column)?.push({ key, item, column });
    }
  }
  const sorted = (column: BoardColumn): BoardColumnView => ({ column, cards: [...(byColumn.get(column.id) ?? [])].sort((a, b) => newestFirst(a.item, b.item)) });
  const other = sorted(OTHER_COLUMN);
  const columns = [...BOARD_COLUMNS.map(sorted), ...(other.cards.length === 0 ? [] : [other])];
  const count = (id: ColumnId): number => columns.find((c) => c.column.id === id)?.cards.length ?? 0;
  return { columns, total: columns.reduce((sum, c) => sum + c.cards.length, 0), working: count("work"), waiting: count("wait") };
}

/** The cards in the order J / K walk them: column by column, top to bottom. */
export function cardOrder(board: Board): BoardCard[] {
  return board.columns.flatMap((c) => c.cards);
}

// ---- the words on a card ------------------------------------------------------------------------

export const KIND_LABEL: Readonly<Record<TaskBoardKind, string>> = { task: "Task", playbook_run: "Playbook run", session: "Session" };

/** The words for a card with neither an assignee nor a creator agent (the mockup's own). */
export const NO_AGENT = "No agent recorded";

/** The agent, escaped, or `No agent recorded`. */
export function agentText(agent: string | null): string {
  return agent === null ? NO_AGENT : printable(agent);
}

/** The agent a card names: the assignee, else the agent whose session created the task, else none. */
export function cardAgent(item: Pick<TaskBoardItem, "agent" | "creator_agent">): string | null {
  return item.agent ?? item.creator_agent;
}

/**
 * Session id -> the kernel's title for it (`SessionSummary.title` from
 * `GET /sessions`, raw and untrusted). `GET /tasks` sends no title for a
 * session card (`NULL AS title` in `kernel/src/gui/tasks.ts`), so the screen
 * matches it by id here.
 */
export type SessionTitles = ReadonlyMap<number, string>;

/** The id -> title map of what `GET /sessions` answered; a session with no title is left out. */
export function sessionTitles(sessions: readonly Pick<SessionSummary, "id" | "title">[] | undefined): SessionTitles {
  const titles = new Map<number, string>();
  for (const session of sessions ?? []) {
    if (session.title !== undefined) titles.set(session.id, session.title);
  }
  return titles;
}

/**
 * What the card is called: a task's title, a run's playbook name; for a
 * session (the board's row has no title) the kernel's session title matched
 * by id in `titles` (phase 8 item 17), else `Session #<id>`, the kernel's own
 * fallback for any other session. Every title is escaped. `titles` is optional:
 * a caller with none (a ticket card) gets the fallback for a session.
 */
export function cardTitle(item: TaskBoardItem, titles?: SessionTitles): string {
  if (item.title !== null && item.title.trim() !== "") return printable(item.title);
  if (item.kind === "session") return sessionTitle({ id: item.id, title: titles?.get(item.id) });
  return `${KIND_LABEL[item.kind]} #${item.id}`;
}

/** The kernel's state word, escaped, exactly as it came. */
export function stateText(item: Pick<TaskBoardItem, "state">): string {
  return printable(item.state);
}

/** The card button's accessible name: the mockup's `aria-label`, `Kind id: title, state` (`titles` as for `cardTitle`). */
export function cardLabel(item: TaskBoardItem, titles?: SessionTitles): string {
  return `${KIND_LABEL[item.kind]} ${item.id}: ${cardTitle(item, titles)}, ${stateText(item)}`;
}

/** `HH:MM` in the owner's locale; empty when not a time. */
export function clockText(iso: string | null): string {
  if (iso === null) return "";
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return "";
  return timeText(at, { hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
}

/** `today 14:10`, or the date and time for an earlier day; `-` when not a time. */
export function whenText(iso: string | null, now: number): string {
  if (iso === null) return "-";
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return printable(iso);
  if (isToday(iso, now)) return `today ${clockText(iso)}`;
  return `${dateText(at, { month: "short", day: "numeric" })} ${clockText(iso)}`;
}

/**
 * A card's time: `14:10` today, `Oct 29 20:54` on an earlier day this year, `Oct 29, 2025 20:54` in another
 * year. A bare clock time on a card from weeks ago reads as today, so any other day is always named. Empty
 * when not a time. `now` is the board's clock (`startOfDay` is enough: only the day matters).
 */
export function cardTimeText(iso: string | null, now: number): string {
  const clock = clockText(iso);
  if (clock === "" || iso === null || isToday(iso, now)) return clock;
  const at = new Date(iso);
  const sameYear = at.getFullYear() === new Date(now).getFullYear();
  return `${dateText(at, sameYear ? { month: "short", day: "numeric" } : { month: "short", day: "numeric", year: "numeric" })} ${clock}`;
}

/** Local midnight of `now`'s day, in ms: what a card needs to date its time, and changes once a day. */
export function startOfDay(now: number): number {
  const day = new Date(now);
  day.setHours(0, 0, 0, 0);
  return day.getTime();
}

/** The card's last line after the agent: `since 14:10` while it works, else the time it last changed; dated when not today (`cardTimeText`). */
export function metaText(card: BoardCard, now: number): string {
  const { item, column } = card;
  if (column === "work") return `since ${cardTimeText(item.started ?? item.updated, now)}`;
  return cardTimeText(item.ended ?? item.updated, now);
}

/**
 * A one-line note for the states whose word alone is not enough. Only what the
 * mapping above states: `failed:auth` is a session paused on the token.
 */
export function reasonText(item: Pick<TaskBoardItem, "kind" | "state"> & Partial<Pick<TaskBoardItem, "auth_recovered_by" | "settled">>): string | null {
  if (item.kind === "session" && item.state === "failed:auth") {
    if (typeof item.auth_recovered_by === "number") return `The token was refused; session #${item.auth_recovered_by} later ran fine.`;
    return "Paused: the subscription token was refused.";
  }
  if (item.kind === "session" && item.state === "abandoned") return settledText(item.settled ?? null);
  return null;
}

/** How the kernel knew a settled session's run was over (`TaskSessionSettled.run`), in words. */
const RUN_OVER_WORDS = table<string>({ done: "is done", retired: "was retired", no_run: "is no longer in its workspace" });

/**
 * D128: why an abandoned session was settled, from the kernel's `settled` (its newest `session_status` event to
 * `abandoned`). A reason this app does not know is named by its own word; no record says nothing.
 */
export function settledText(settled: TaskBoardItem["settled"]): string | null {
  if (settled === null || settled.reason === null) return null;
  if (settled.reason === "run_finished") {
    const run = settled.run_id === null ? "Its run" : `Its run ${printable(settled.run_id)}`;
    const how = settled.run === null ? "is over" : (RUN_OVER_WORDS[settled.run] ?? `is over (${printable(settled.run)})`);
    return `${run} ${how}, so Studio closed this session.`;
  }
  if (settled.reason === "dismissed_by_owner") return "Dismissed by you.";
  if (settled.reason === "abandoned_by_owner") return "Released by you.";
  return `Closed: ${printable(settled.reason)}.`;
}

/** `14,208 tokens`, or `-` when the kernel has no count. */
export function tokensText(tokens: number | null): string {
  return tokens === null ? "-" : `${countText(tokens)} tokens`;
}

// ---- the open card's facts ------------------------------------------------------------------------

export interface Fact {
  readonly label: string;
  /** Escaped text. */
  readonly text: string;
  /** When set the value is a link to this session's own card (the creator's), if the screen can open it. */
  readonly session?: number;
  /** When set the value is shown as a badge of this tone (the state). */
  readonly tone?: BadgeTone;
  /** When set a Copy control copies this full value (a PR link, a whole commit sha), named `copyWhat`. */
  readonly copy?: string;
  readonly copyWhat?: string;
}

/** The label of the fact naming the session that created a task. */
export const CREATED_IN = "Created in";

/**
 * The facts for the open card, from its row and what its history carries (the
 * session's summary, the run's own row). A fact the kernel has no value for is left out, never guessed.
 */
export function factsOf(item: TaskBoardItem, now: number, session?: SessionSummary, run?: PlaybookRun): Fact[] {
  const facts: Fact[] = [];
  const add = (label: string, text: string | null | undefined, tone?: BadgeTone): void => {
    if (text === null || text === undefined || text === "") return;
    facts.push(tone === undefined ? { label, text } : { label, text, tone });
  };
  if (item.kind === "task") {
    add("State", stateText(item), toneOf(item.kind, item.state));
    add("Assignee", item.agent === null ? null : printable(item.agent));
    add("Session", item.session === null ? null : `#${item.session}`);
    if (item.creator_session !== null) facts.push({ label: CREATED_IN, text: `session #${item.creator_session}`, session: item.creator_session });
    add("Created", whenText(item.started, now));
    add("Updated", whenText(item.updated, now));
  } else if (item.kind === "playbook_run") {
    add("Playbook", `${cardTitle(item)}${item.playbook === null ? "" : ` (#${item.playbook})`}`);
    add("Status", stateText(item), toneOf(item.kind, item.state));
    // 28d: a deferred run started nothing; the reason is its session's text (data, shown printable).
    if (run?.status === "deferred") {
      const why = typeof run.deferred_reason === "string" && run.deferred_reason !== "" ? `${printable(run.deferred_reason)} · ` : "";
      add("Deferred", `${why}the next poll wakes it again`);
    }
    // D313: why it failed, parked or waits, and when it is tried again.
    add("Why", run === undefined ? null : runWhyText(run, (iso) => whenText(iso, now)));
    add("Run kind", run === undefined ? null : printable(run.kind));
    add("Version", run === undefined ? null : `v${run.version}`);
    add("Tokens", item.tokens === null ? null : tokensText(item.tokens));
    add("Item", item.item_ref === null ? null : printable(item.item_ref));
    add("Revision", run?.item_revision == null ? null : printable(run.item_revision));
    add("Session", item.session === null ? null : `#${item.session}`);
    add("Started", whenText(item.started, now));
    add("Ended", item.ended === null ? (item.state === "running" ? "still running" : null) : whenText(item.ended, now));
  } else {
    add("Agent", item.agent === null ? null : printable(item.agent));
    add("Status", stateText(item), toneOf(item.kind, item.state));
    add("Model", session?.model == null ? null : printable(session.model));
    add("Playbook", item.playbook === null ? null : `#${item.playbook}`);
    add("Tokens", item.tokens === null ? null : tokensText(item.tokens));
    add("Started", whenText(item.started, now));
    add("Ended", item.ended === null ? (item.state === "running" || item.state === "starting" ? "still running" : null) : whenText(item.ended, now));
  }
  return facts;
}

// ---- the feed -------------------------------------------------------------------------------------

type Frame = EventFrame | TruncatedEventFrame;

/** The feed event announcing new output rows: the log reads those, the board does not. */
export const SESSION_OUTPUT_APPENDED = "session_output_appended";

/** Whether an event of this kind makes the board refetch `GET /tasks`: every kind except new session output. */
export function refetchWanted(kind: string): boolean {
  return kind !== "session_output_appended";
}

/** The id of the newest event that makes the board refetch (0 when none): the screen's refetch trigger. */
export function refetchMark(eventLog: readonly Frame[]): number {
  for (let i = eventLog.length - 1; i >= 0; i -= 1) {
    const frame = eventLog[i];
    if (frame !== undefined && refetchWanted(frame.kind)) return frame.id;
  }
  return 0;
}

/** A truncated frame carries no `session_id`: it may be anyone's. */
function isTruncated(frame: Frame): frame is TruncatedEventFrame {
  return (frame as { truncated?: unknown }).truncated === true;
}

/**
 * Whether the open session's log should be read again: a frame above `prev` announces output for it, or the
 * log lost frames unseen (more arrived at once than it keeps, or it was reset by a wiped event table).
 * `prev` is the last event id this screen acted on, never a list length or an index.
 */
export function outputAnnounced(eventLog: readonly Frame[], prev: number, sessionId: number): boolean {
  const last = eventLog[eventLog.length - 1]?.id ?? 0;
  if (last < prev) return true;
  if (last === prev) return false;
  // Before any event has been seen (`prev` 0) the first id says nothing about what was missed.
  const first = eventLog[0]?.id;
  if (prev > 0 && first !== undefined && first > prev + 1) return true;
  for (let i = eventLog.length - 1; i >= 0; i -= 1) {
    const frame = eventLog[i];
    if (frame === undefined || frame.id <= prev) break;
    if (frame.kind !== SESSION_OUTPUT_APPENDED) continue;
    if (isTruncated(frame) || frame.session_id === sessionId) return true;
  }
  return false;
}

// ---- the open card's session ----------------------------------------------------------------------

/**
 * The session whose log the open card shows: a session card's own id; a task's owner or a run's session
 * (`item.session`); else, for a task a session owns through `sessions.task_id`, the running one, else the newest.
 */
export function logSessionOf(item: TaskBoardItem, sessions: readonly SessionSummary[], isLive: (status: string) => boolean): number | null {
  if (item.kind === "session") return item.id;
  if (item.session !== null) return item.session;
  const live = sessions.filter((s) => isLive(s.status)).sort((a, b) => b.id - a.id)[0];
  return (live ?? [...sessions].sort((a, b) => b.id - a.id)[0])?.id ?? null;
}
