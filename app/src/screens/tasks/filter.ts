// The Tasks board's search and quick filters (D126): the pure part. The screen keeps one `TaskFilter` while it is
// mounted (`./TasksScreen.tsx`), and the board, the Parked run cards and the Retired run cards are narrowed by it here.
//
// - Client-side only, over what the board already read: `GET /tasks`' newest page (`TASKS_LIMIT` rows) and
//   `GET /automate/paused-runs`. A card older than that page is not on the board, so it is not searched either; the
//   screen says so in its no-match state when the cap line shows.
// - The search box: every word must appear in one of the card's own texts (case-insensitive), the Loomwright screen's
//   rule (`matchesSearch`). The texts are what the card shows or names: its kind and number, its title, its state word,
//   its agent (id and roster name), its creator agent, its session, its item ref, its PR (repo, `#n`, ticket, link);
//   for a Loomwright run its run id, title, agent, workspace folder, repo, item, PR, pause reason and its lanes.
// - The state chips, one at a time: Needs you (the "Waiting on you" column, and a parked run with a lane waiting on
//   the owner), Working (the column, and a Working run card: a run whose lanes work on, D129), Parked (the column, the
//   Parked and Retired run cards), Done today, Failed (a card whose badge is red: the kernel wrote `failed` or an
//   unrecovered `failed:auth`), Other (only while a card is in it).
// - The kind chips, one at a time: Tasks, Pull requests (a ticket's PR card), Playbook runs, Sessions, Loomwright runs
//   (the Working, Parked and Retired run cards).
// - A chip's count is the cards it would show with the search and the other group's chip as they are now.
//
// Plain TypeScript: no React.
import type { PausedRunView, RosterEntry, UnclosedRunView } from "../../api/contract";
import { matchesSearch, searchTerms } from "../loomwright/model";
import { KIND_LABEL, cardTitle, pausedRunColumn, pausedRunLabel, toneOf } from "./model";
import type { Board, BoardCard, ColumnId, SessionTitles } from "./model";

export type StateFilter = "all" | "wait" | "work" | "park" | "done" | "failed" | "other";
export type KindFilter = "all" | "task" | "pr" | "playbook_run" | "session" | "loomwright_run";

export interface TaskFilter {
  /** The search box's text, as typed. */
  readonly query: string;
  readonly state: StateFilter;
  readonly kind: KindFilter;
}

export const NO_FILTER: TaskFilter = { query: "", state: "all", kind: "all" };

/** The state chips in the order the bar draws them, each with its label. `other` is drawn only while a card is in Other. */
export const STATE_CHIPS: readonly { readonly id: StateFilter; readonly label: string }[] = [
  { id: "all", label: "All" },
  { id: "wait", label: "Needs you" },
  { id: "work", label: "Working" },
  { id: "park", label: "Parked" },
  { id: "done", label: "Done today" },
  { id: "failed", label: "Failed" },
  { id: "other", label: "Other" },
];

export const KIND_CHIPS: readonly { readonly id: KindFilter; readonly label: string }[] = [
  { id: "all", label: "Any kind" },
  { id: "task", label: "Tasks" },
  { id: "pr", label: "Pull requests" },
  { id: "playbook_run", label: "Playbook runs" },
  { id: "session", label: "Sessions" },
  { id: "loomwright_run", label: "Loomwright runs" },
];

/** Whether anything narrows the board: a search word or a chip other than All. */
export function isFiltering(filter: TaskFilter): boolean {
  return searchTerms(filter.query).length > 0 || filter.state !== "all" || filter.kind !== "all";
}

// ---- the texts a search reads -----------------------------------------------------------------------------------

/** `#12` for a pull request link (`…/pull/12`), so the PR number a card shows is searchable as written; else nothing. */
function prNumberText(url: string | null | undefined): string | null {
  if (typeof url !== "string") return null;
  const m = /\/pull\/(\d+)(?:[/?#]|$)/.exec(url);
  return m === null ? null : `#${m[1]} PR #${m[1]}`;
}

function rosterName(agent: string | null, roster: readonly RosterEntry[] | undefined): string | null {
  if (agent === null) return null;
  return roster?.find((a) => a.id === agent)?.display_name ?? null;
}

/** Every text a board card is searched by. */
export function cardTexts(card: BoardCard, titles: SessionTitles, roster?: readonly RosterEntry[]): readonly (string | null)[] {
  const { item } = card;
  const pr = item.ticket_pr;
  return [
    `${KIND_LABEL[item.kind]} #${item.id}`,
    cardTitle(item, titles),
    item.state,
    item.agent,
    rosterName(item.agent, roster),
    item.creator_agent,
    rosterName(item.creator_agent, roster),
    item.item_ref,
    item.session === null ? null : `session #${item.session}`,
    pr === null ? null : `${pr.repo} #${pr.number} PR #${pr.number} ${pr.state}`,
    pr?.ticket ?? null,
    pr?.url ?? null,
  ];
}

/** Every text a Working or Parked run card is searched by. */
export function pausedRunTexts(run: PausedRunView, roster?: readonly RosterEntry[]): readonly (string | null)[] {
  return [
    pausedRunLabel(run),
    run.run_id,
    run.title,
    run.agent,
    rosterName(run.agent, roster),
    run.checkout,
    run.repo,
    run.item,
    run.pr,
    prNumberText(run.pr),
    run.pause_reason,
    run.stranded ? "stranded" : null,
    ...(run.lane_runs ?? []).flatMap((l) => [l.lane, l.run_id, l.item, l.state, l.pr, prNumberText(l.pr)]),
  ];
}

/** Every text a Retired run card is searched by. */
export function unclosedRunTexts(run: UnclosedRunView, roster?: readonly RosterEntry[]): readonly (string | null)[] {
  return ["Retired run", run.run_id, run.title, run.agent, rosterName(run.agent, roster), run.checkout, run.outcome, run.reason, run.pause_reason];
}

// ---- the chips ---------------------------------------------------------------------------------------------------

/** Whether a board card is in the state chip's set. */
export function cardInState(card: BoardCard, state: StateFilter): boolean {
  if (state === "all") return true;
  if (state === "failed") return toneOf(card.item.kind, card.item.state) === "danger";
  return card.column === state;
}

export function cardOfKind(card: BoardCard, kind: KindFilter): boolean {
  if (kind === "all") return true;
  if (kind === "pr") return card.item.ticket_pr !== null;
  if (kind === "loomwright_run") return false;
  return card.item.ticket_pr === null && card.item.kind === kind;
}

/**
 * A run card is in the column the kernel put it in (D129: Working while its lanes work on, else Parked); it also Needs
 * you while one of its lanes waits on the owner's answer.
 */
export function pausedRunInState(run: PausedRunView, state: StateFilter): boolean {
  if (state === "all") return true;
  if (state === "work" || state === "park") return pausedRunColumn(run) === state;
  if (state === "wait") return (run.lane_counts?.waiting ?? 0) > 0 || (run.lanes ?? []).some((l) => l.state === "awaiting_input");
  return false;
}

/** A Retired run card (retired, Loomwright did not close it) is in the Parked column and nowhere else. */
export function unclosedRunInState(state: StateFilter): boolean {
  return state === "all" || state === "park";
}

function runOfKind(kind: KindFilter): boolean {
  return kind === "all" || kind === "loomwright_run";
}

/** Whether a run card could show under `filter`: while the runs are not known, such a view is never called empty (D196). */
export function mayHoldRuns(filter: TaskFilter): boolean {
  return runOfKind(filter.kind) && filter.state !== "done" && filter.state !== "failed" && filter.state !== "other";
}

/**
 * How sure a count that includes the runs is (D196). `known`: the runs were read whole. `earlier`: they are from an
 * earlier reading. `partial`: they were never read, so the count holds only the other cards.
 */
export type CountTrust = "known" | "earlier" | "partial";

/** A count as the board writes it: never a zero, and never a bare number that leaves the runs out, while they are unknown. */
export function trustedCount(count: number, trust: CountTrust): string {
  if (trust === "known") return String(count);
  if (count === 0) return "–";
  return trust === "partial" ? `${count}+` : String(count);
}

// ---- narrowing the board ---------------------------------------------------------------------------------------

export interface FilterSource {
  readonly board: Board;
  readonly pausedRuns: readonly PausedRunView[];
  readonly unclosedRuns: readonly UnclosedRunView[];
  readonly titles: SessionTitles;
  readonly roster?: readonly RosterEntry[];
}

export interface FilteredBoard {
  /** The board with only the matching cards; the four columns stay (Other only while a matching card is in it). */
  readonly board: Board;
  readonly pausedRuns: readonly PausedRunView[];
  readonly unclosedRuns: readonly UnclosedRunView[];
  /** The cards shown, Parked and Retired run cards included. */
  readonly shown: number;
  /** Every card the board holds, Parked and Retired run cards included. */
  readonly total: number;
}

function narrow(src: FilterSource, filter: TaskFilter): FilteredBoard {
  const terms = searchTerms(filter.query);
  const columns = src.board.columns
    .map((c) => ({ column: c.column, cards: c.cards.filter((k) => cardInState(k, filter.state) && cardOfKind(k, filter.kind) && matchesSearch(terms, ...cardTexts(k, src.titles, src.roster))) }))
    .filter((c) => c.column.id !== "other" || c.cards.length > 0);
  const pausedRuns = runOfKind(filter.kind) ? src.pausedRuns.filter((r) => pausedRunInState(r, filter.state) && matchesSearch(terms, ...pausedRunTexts(r, src.roster))) : [];
  const unclosedRuns = runOfKind(filter.kind) && unclosedRunInState(filter.state) ? src.unclosedRuns.filter((r) => matchesSearch(terms, ...unclosedRunTexts(r, src.roster))) : [];
  const count = (id: ColumnId): number => columns.find((c) => c.column.id === id)?.cards.length ?? 0;
  const cards = columns.reduce((n, c) => n + c.cards.length, 0);
  return {
    board: { columns, total: cards, working: count("work"), waiting: count("wait") },
    pausedRuns,
    unclosedRuns,
    shown: cards + pausedRuns.length + unclosedRuns.length,
    total: src.board.total + src.pausedRuns.length + src.unclosedRuns.length,
  };
}

/** The board as the filter shows it. With nothing narrowing it, the same board and lists come back (same references). */
export function filterBoard(src: FilterSource, filter: TaskFilter): FilteredBoard {
  const total = src.board.total + src.pausedRuns.length + src.unclosedRuns.length;
  if (!isFiltering(filter)) return { board: src.board, pausedRuns: src.pausedRuns, unclosedRuns: src.unclosedRuns, shown: total, total };
  return narrow(src, filter);
}

/** How many cards each state chip would show with the search and the kind chip as they are. */
export function stateCounts(src: FilterSource, filter: TaskFilter): Readonly<Record<StateFilter, number>> {
  const of = (state: StateFilter): number => narrow(src, { ...filter, state }).shown;
  return { all: of("all"), wait: of("wait"), work: of("work"), park: of("park"), done: of("done"), failed: of("failed"), other: of("other") };
}

/** How many cards each kind chip would show with the search and the state chip as they are. */
export function kindCounts(src: FilterSource, filter: TaskFilter): Readonly<Record<KindFilter, number>> {
  const of = (kind: KindFilter): number => narrow(src, { ...filter, kind }).shown;
  return { all: of("all"), task: of("task"), pr: of("pr"), playbook_run: of("playbook_run"), session: of("session"), loomwright_run: of("loomwright_run") };
}

/** The page's own counts, unnarrowed: every card the board draws, the ones Working and the ones that need the owner. */
export interface BoardTally {
  readonly total: number;
  readonly working: number;
  readonly waiting: number;
}

/**
 * The counts the title bar's line ("37 cards · 1 working") and the attention band read. They are the All, Working and
 * Needs you chips' counts with nothing narrowing the board, so the line, the band, the chips and the column badges all
 * count the same cards: the board's rows and the Working, Parked and Retired run cards (a run card is a card too).
 */
export function boardTally(src: FilterSource): BoardTally {
  return { total: narrow(src, NO_FILTER).shown, working: narrow(src, { ...NO_FILTER, state: "work" }).shown, waiting: narrow(src, { ...NO_FILTER, state: "wait" }).shown };
}

/** Whether the board holds a card in Other (the Other chip is drawn only then). */
export function hasOther(board: Board): boolean {
  return board.columns.some((c) => c.column.id === "other" && c.cards.length > 0);
}
