// D187: the Requirements tab's rows. The kernel's requirement files (`GET …/requirements`) joined by path to the
// `/backlog` board's rows (the workspace read's `bodies.backlog`, read by `readBacklog`): one row per item, wherever it
// is named. Nothing is dropped on either side: a board row with no listed file is a row that says so, and so is a file
// the board has no row for. A state is only ever the board's own word. Pure: no React, no fetch.
import type { RequirementFile, RequirementsResponse } from "../../api/contract";
import { safe } from "../settings/model";
import { type BacklogItem, type BacklogView, BACKLOG_COLLAPSED, BACKLOG_STATE_ORDER, boardKey, matchesSearch, stateWords } from "./model";

/** One item: its file, its board row, or both (never neither). */
export interface ItemRow {
  /** The item as the board names it (`boardKey`); unique across the tab's lists. */
  readonly key: string;
  /** The listed file: the published copy when there is one, else the checkout's; null when no file is listed. */
  readonly file: RequirementFile | null;
  /** The checkout's copy, when its bytes differ from the published one's (`changed_here`). */
  readonly localCopy: RequirementFile | null;
  /** The board's row; null when it has none, or no usable board was read. */
  readonly board: BacklogItem | null;
}

/** The tab's lists, each item in exactly one of them. */
export interface ItemLists {
  /** Checkout files with no published copy. */
  readonly drafts: readonly ItemRow[];
  readonly requirements: readonly ItemRow[];
  readonly proposed: readonly ItemRow[];
  readonly plans: readonly ItemRow[];
}

type FileLists = Pick<RequirementsResponse, "requirements" | "plans" | "proposed" | "drafts">;

/** No file read: the board's rows still list. */
export const NO_FILES: FileLists = Object.freeze({ requirements: [], plans: [], proposed: [], drafts: [] });

const fileKey = (path: string): string => safe(boardKey(path));

/** The items in the board's state order, those the board has no row for last, then by name. */
function sorted(rows: readonly ItemRow[]): readonly ItemRow[] {
  const rank = (r: ItemRow): number => {
    if (r.board === null) return BACKLOG_STATE_ORDER.length + 1;
    const at = BACKLOG_STATE_ORDER.indexOf(r.board.state);
    return at < 0 ? BACKLOG_STATE_ORDER.length : at;
  };
  return [...rows].sort((a, b) => rank(a) - rank(b) || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
}

/**
 * The files joined to the board's rows by path (`board` null: no usable board, so no row has a state). A checkout file whose published copy is listed too is that item's
 * `localCopy`, not a second row. A board row under `proposed/` with no file is listed with the proposed items.
 */
export function itemLists(files: FileLists, board: Extract<BacklogView, { kind: "ok" }> | null): ItemLists {
  const rows = new Map<string, BacklogItem>();
  const nameless: BacklogItem[] = [];
  if (board !== null) {
    for (const item of board.groups.flatMap((g) => g.items)) {
      if (item.key === "") nameless.push(item);
      else if (!rows.has(item.key)) rows.set(item.key, item);
    }
  }
  const local = new Map(files.drafts.map((f) => [fileKey(f.path), f]));
  const listed = new Set<string>();
  const joined = (list: readonly RequirementFile[], published: boolean): ItemRow[] =>
    list.flatMap((file) => {
      const key = fileKey(file.path);
      if (listed.has(key)) return [];
      listed.add(key);
      return [{ key, file, localCopy: published ? (local.get(key) ?? null) : null, board: rows.get(key) ?? null }];
    });
  const requirements = joined(files.requirements, true);
  const proposed = joined(files.proposed, true);
  const plans = joined(files.plans, true);
  const drafts = joined(files.drafts, false);
  for (const [key, item] of rows) {
    if (!listed.has(key)) (key.startsWith("proposed/") ? proposed : requirements).push({ key, file: null, localCopy: null, board: item });
  }
  nameless.forEach((item, i) => requirements.push({ key: `(no name) ${i + 1}`, file: null, localCopy: null, board: item }));
  return { drafts: sorted(drafts), requirements: sorted(requirements), proposed: sorted(proposed), plans };
}

/** What the checkout's copy of a file is, in words, or null when there is nothing to say. */
export function localWords(f: Pick<RequirementFile, "local" | "place">): string | null {
  if (f.local === "only_here") return f.place === "checkout" ? "Not published" : null;
  if (f.local === "changed_here") return "Changed here, not published";
  return null;
}

/** Whether every search term is in the row's title, path, state, evidence, run, PR, lane or local words. */
export function rowMatches(terms: readonly string[], { key, file, board }: ItemRow): boolean {
  return matchesSearch(terms, file?.title, file?.path, key, file === null ? null : localWords(file), board?.state, board === null ? null : stateWords(board.state), board?.evidence, board?.pr, board?.prState, board?.run, board?.lane);
}

// ---- The state filter ----------------------------------------------------------------------------------------------

/** Every row except the settled ones (`BACKLOG_COLLAPSED`: done and abandoned): the default. */
export const FILTER_UNSETTLED = "unsettled";
export const FILTER_ALL = "all";
/** Files the board has no row for. */
export const FILTER_OFF_BOARD = "off-board";
/** Items whose checkout copy differs from the published one. */
export const FILTER_CHANGED = "changed";
/** One board state's filter value; prefixed, so a state can never be read as one of the filters above. */
export const stateFilter = (state: string): string => `state:${state}`;

/** Whether `row` passes `filter`. */
export function filterKeeps(filter: string, row: ItemRow): boolean {
  if (filter === FILTER_ALL) return true;
  if (filter === FILTER_UNSETTLED) return row.board === null || !BACKLOG_COLLAPSED.has(row.board.state);
  if (filter === FILTER_OFF_BOARD) return row.board === null;
  if (filter === FILTER_CHANGED) return row.file?.local === "changed_here";
  return row.board !== null && stateFilter(row.board.state) === filter;
}

export interface FilterOption {
  readonly value: string;
  readonly label: string;
}

/**
 * The filter's options over `rows`: the default, every item, each state a row is in (the board's order), then the two
 * file facts when any row has them. Counts are of the rows the search keeps (`searched`), so an option never vanishes
 * while the owner types.
 */
export function filterOptions(rows: readonly ItemRow[], searched: readonly ItemRow[]): readonly FilterOption[] {
  const option = (value: string, words: string): FilterOption => ({ value, label: `${words} (${searched.filter((r) => filterKeeps(value, r)).length})` });
  const states = [...new Set(sorted(rows).flatMap((r) => (r.board === null ? [] : [r.board.state])))];
  return [
    option(FILTER_UNSETTLED, "Not done or abandoned"),
    option(FILTER_ALL, "Every item"),
    ...states.map((s) => option(stateFilter(s), stateWords(s))),
    ...(rows.some((r) => r.board === null) ? [option(FILTER_OFF_BOARD, "Not on the board")] : []),
    ...(rows.some((r) => filterKeeps(FILTER_CHANGED, r)) ? [option(FILTER_CHANGED, "Changed here, not published")] : []),
  ];
}
