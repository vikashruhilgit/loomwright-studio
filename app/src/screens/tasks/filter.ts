// The Tasks board's one field (D126, D264): the pure part. The screen keeps one `TaskFilter` while it is
// mounted (`./TasksScreen.tsx`), and the board, the Parked run cards and the Retired run cards are narrowed by it here.
//
// - Client-side only, over what the board already read: `GET /tasks`' newest page (`TASKS_LIMIT` rows) and
//   `GET /automate/paused-runs`. A card older than that page is not on the board, so it is not searched either; the
//   screen says so in its no-match state when the cap line shows.
// - The search box: every word must appear in one of the card's own texts (case-insensitive), the Loomwright screen's
//   rule (`matchesSearch`). The texts are what the card shows or names: its kind and number, its title, its state word,
//   its agent (id and roster name), its creator agent, its session, its item ref, its PR (repo, `#n`, ticket, link);
//   for a Loomwright run its run id, title, agent, workspace folder, repo, item, PR, pause reason and its lanes.
// - The picks in the field's short list, one at a time (`picksOf`): the kinds (Tasks, Pull requests (a ticket's PR card),
//   Playbook runs, Sessions, Loomwright runs (the Working, Parked and Retired run cards)), Needs you (the "Waiting on
//   you" column, and a run with a lane waiting on the owner) and Failed (a card whose badge is red: the kernel wrote
//   `failed` or an unrecovered `failed:auth`). Only what the board holds is offered.
// - A pressed heading shows one column alone (`only`). The other columns keep their counts, so `only` never narrows
//   what `filterBoard` returns; `cardsIn` reads a column from it.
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
  /** The one column shown, after a press on its heading. Absent: every column. */
  readonly only?: ColumnId | undefined;
}

export const NO_FILTER: TaskFilter = { query: "", state: "all", kind: "all" };

/** One row of the field's short list: a kind, or one of the two states no heading shows. */
export interface FilterPick {
  readonly id: Exclude<KindFilter, "all"> | "wait" | "failed";
  readonly label: string;
  readonly filter: PickFilter;
}
type PickFilter = { readonly state: StateFilter; readonly kind: KindFilter };

const kind = (id: Exclude<KindFilter, "all">, label: string): FilterPick => ({ id, label, filter: { kind: id, state: "all" } });

export const PICKS: readonly FilterPick[] = [
  kind("task", "Tasks"),
  kind("pr", "Pull requests"),
  kind("playbook_run", "Playbook runs"),
  kind("session", "Sessions"),
  kind("loomwright_run", "Loomwright runs"),
  { id: "wait", label: "Needs you", filter: { kind: "all", state: "wait" } },
  { id: "failed", label: "Failed", filter: { kind: "all", state: "failed" } },
];

/** The pick the filter holds, if any. */
export function pickOf(filter: TaskFilter): FilterPick | undefined {
  return PICKS.find((p) => p.filter.kind === filter.kind && p.filter.state === filter.state);
}

/** Whether anything narrows the board: a search word, a pick or a pressed heading. */
export function isFiltering(filter: TaskFilter): boolean {
  return searchTerms(filter.query).length > 0 || filter.state !== "all" || filter.kind !== "all" || filter.only !== undefined;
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

// ---- the picks ---------------------------------------------------------------------------------------------------

/** Whether a board card is in the state's set. */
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
  return runOfKind(filter.kind) && filter.state !== "done" && filter.state !== "failed" && filter.state !== "other" && filter.only !== "done" && filter.only !== "other";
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
  /** The board with only the matching cards. Every column it had stays, so a search never opens or closes one. */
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
  const columns = src.board.columns.map((c) => ({ column: c.column, cards: c.cards.filter((k) => cardInState(k, filter.state) && cardOfKind(k, filter.kind) && matchesSearch(terms, ...cardTexts(k, src.titles, src.roster))) }));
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

/** How many cards each state would show with the search and the kind as they are. */
export function stateCounts(src: FilterSource, filter: TaskFilter): Readonly<Record<StateFilter, number>> {
  const of = (state: StateFilter): number => narrow(src, { ...filter, state }).shown;
  return { all: of("all"), wait: of("wait"), work: of("work"), park: of("park"), done: of("done"), failed: of("failed"), other: of("other") };
}

/** How many cards each kind would show with the search and the state as they are. */
export function kindCounts(src: FilterSource, filter: TaskFilter): Readonly<Record<KindFilter, number>> {
  const of = (kind: KindFilter): number => narrow(src, { ...filter, kind }).shown;
  return { all: of("all"), task: of("task"), pr: of("pr"), playbook_run: of("playbook_run"), session: of("session"), loomwright_run: of("loomwright_run") };
}

/** The cards one column shows, run cards included (D129: a run is in the column the kernel put it in). */
export function cardsIn(view: Pick<FilteredBoard, "board" | "pausedRuns" | "unclosedRuns">, column: ColumnId): { readonly cards: readonly BoardCard[]; readonly runs: readonly PausedRunView[]; readonly unclosed: readonly UnclosedRunView[]; readonly count: number } {
  const cards = view.board.columns.find((c) => c.column.id === column)?.cards ?? [];
  const runs = column === "work" || column === "park" ? view.pausedRuns.filter((r) => pausedRunColumn(r) === column) : [];
  const unclosed = column === "park" ? view.unclosedRuns : [];
  return { cards, runs, unclosed, count: cards.length + runs.length + unclosed.length };
}

export interface PickOffer extends FilterPick {
  readonly count: number;
  readonly trust: CountTrust;
}

/**
 * The rows the field's short list offers, each with the cards it would show under the search. Only what the board holds:
 * never a zero. Needs you is there only while it holds more than the Waiting on you column does (a run in Parked or
 * Working asks the owner something), since otherwise that column's heading is the same press. While the runs are not
 * known, Loomwright runs stays, with a count that says so (D196).
 */
export function picksOf(src: FilterSource, query: string, trust: CountTrust): readonly PickOffer[] {
  const free: TaskFilter = { ...NO_FILTER, query };
  const kinds = kindCounts(src, free);
  const waiting = narrow(src, { ...free, state: "wait" });
  const counts: Readonly<Record<FilterPick["id"], number>> = {
    task: kinds.task,
    pr: kinds.pr,
    playbook_run: kinds.playbook_run,
    session: kinds.session,
    loomwright_run: kinds.loomwright_run,
    wait: waiting.shown > waiting.board.waiting ? waiting.shown : 0,
    failed: narrow(src, { ...free, state: "failed" }).shown,
  };
  return PICKS.map((p) => ({ ...p, count: counts[p.id], trust: p.id === "loomwright_run" || p.id === "wait" ? trust : ("known" as const) })).filter((p) => p.count > 0 || (p.id === "loomwright_run" && p.trust !== "known"));
}

/** The page's own counts, unnarrowed: every card the board draws, the ones Working and the ones that need the owner. */
export interface BoardTally {
  readonly total: number;
  readonly working: number;
  readonly waiting: number;
}

/**
 * The counts the title bar's line ("37 cards · 1 working") and the attention band read. Nothing narrows them, so
 * the line, the band, the short list and the column badges all count the same cards: the board's rows and the Working, Parked and Retired run cards (a run card is a card too).
 */
export function boardTally(src: FilterSource): BoardTally {
  return { total: narrow(src, NO_FILTER).shown, working: narrow(src, { ...NO_FILTER, state: "work" }).shown, waiting: narrow(src, { ...NO_FILTER, state: "wait" }).shown };
}
