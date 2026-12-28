// Which of the board's columns are open, and what each says (D126 as amended: an empty column shrinks to its heading
// beside the field). The pure part: `TasksViews.tsx` draws the open ones, `ColumnHeads.tsx` the others.
//
// - A column is open while the whole board has a card for it. A search or a pick never opens or closes one.
// - A column that held a card since the owner came to the page stays open when its last card leaves (`held`), so the
//   board doesn't jump under them.
// - A column whose runs are not known is not known to be empty (D196), so it stays open and says so. While the runs are
//   only being read again over an earlier reading that had none, its heading says "–" instead, so coming back to the
//   page doesn't open and close it each time.
// - A pressed heading (`only`) shows that column alone; the others keep their headings and counts.
import type { ReactNode } from "react";
import type { PausedRunView, UnclosedRunView } from "../../api/contract";
import { cardsIn, isFiltering, mayHoldRuns } from "./filter";
import type { CountTrust, FilterSource, FilteredBoard, TaskFilter } from "./filter";
import type { BoardCard, BoardColumn, ColumnId } from "./model";
import type { RunsRead } from "./runs-read";

export interface ColumnView {
  readonly column: BoardColumn;
  readonly cards: readonly BoardCard[];
  readonly runs: readonly PausedRunView[];
  readonly unclosed: readonly UnclosedRunView[];
  /** The cards shown under the search and the pick. */
  readonly count: number;
  /** Every card the board has for it: what its width follows, so a search never changes a width. */
  readonly whole: number;
  readonly trust: CountTrust;
  readonly open: boolean;
  /** Its heading can be pressed to show it alone, or is pressed. */
  readonly press: boolean;
  readonly pressed: boolean;
  /** What an empty column says; `unknown` when the runs that could be in it are not known. */
  readonly empty: "none" | "no-match" | "unknown";
}

export interface ColumnsInput {
  readonly source: FilterSource;
  readonly view: FilteredBoard;
  readonly filter: TaskFilter;
  readonly runs: Pick<RunsRead, "state" | "at">;
  readonly trust: CountTrust;
  /** The columns that held a card since the owner came to the page. This adds to it. */
  readonly held: Set<ColumnId>;
  /** Parked carries a note of its own (28c), so it is open. */
  readonly parkNote: boolean;
}

export function columnsOf({ source, view, filter, runs, trust, held, parkNote }: ColumnsInput): readonly ColumnView[] {
  const all = source.board.columns.map(({ column }) => ({ column, whole: cardsIn(source, column.id).count }));
  for (const c of all) if (c.whole > 0) held.add(c.column.id);
  // A pressed column that is gone (Other, emptied) leaves the whole board.
  const only = all.some((c) => c.column.id === filter.only) ? filter.only : undefined;
  const several = all.filter((c) => c.whole > 0).length > 1;
  const rereading = runs.state === "reading" && runs.at !== undefined;
  return all.map(({ column, whole }) => {
    const { id } = column;
    const shown = cardsIn(view, id);
    const mayHold = id === "wait" || id === "work" || id === "park";
    const unknown = trust !== "known" && mayHold;
    const free = whole > 0 || held.has(id) || (unknown && !rereading) || (id === "park" && parkNote);
    const pressed = only === id;
    return {
      column,
      ...shown,
      whole,
      trust: unknown && mayHoldRuns({ ...filter, only: undefined }) ? trust : "known",
      open: only === undefined ? free : pressed,
      press: pressed || (whole > 0 && (several || only !== undefined)),
      pressed,
      empty: unknown && mayHoldRuns({ ...filter, only: undefined }) ? "unknown" : isFiltering(filter) && whole > shown.count ? "no-match" : unknown ? "unknown" : "none",
    };
  });
}

/** Above this many cards a column takes a double share, where that fits a second row of cards beside the first. */
const LONG = 6;
/** A card is never wider than this, so a column with few cards doesn't stretch them. */
const CARD_MAX = 300;
/** A double share is worth it from two of the narrowest cards with the gap between them. */
const TWO_CARDS = 440;
const GAP = 16;

/** Each open column's share of the board's width. `room` is the board's inner width; undefined before it is measured. */
export function shareOf(column: Pick<ColumnView, "whole">, open: readonly Pick<ColumnView, "whole">[], room: number | undefined): { readonly grow: number; readonly maxWidth: number } {
  const long = (c: Pick<ColumnView, "whole">): boolean => c.whole > LONG;
  const parts = open.length + open.filter(long).length;
  const fits = room !== undefined && ((room - GAP * (open.length - 1)) * 2) / parts >= TWO_CARDS;
  return { grow: long(column) && fits ? 2 : 1, maxWidth: Math.max(1, column.whole) * CARD_MAX };
}

/** A heading's words for a reader of the screen, and the empty column's own: never "nothing" while that isn't known. */
export function emptyWords(c: Pick<ColumnView, "column" | "empty">, unknown: ReactNode): ReactNode {
  return c.empty === "unknown" ? unknown : c.empty === "no-match" ? "No card here matches." : c.column.none;
}
