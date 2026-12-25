// The Tasks board's search box and quick filter chips (D126). The filter itself is `./filter.ts`; the screen owns the
// one `TaskFilter` and hands it in, so it stays while the owner is on the screen (opening a card and coming back
// included).
//
// - One grid: a label column ("Search tasks", "State", "Kind") and a control column, so the search box and both chip
//   rows start on the same edge and the box runs the width the board below it runs.
// - The search box is the design system's `TextField` search variant: a visible label, a field that shows its edge at
//   rest, ⌘F focuses it (`./TasksScreen.tsx`), Esc clears it, and a second Esc on an empty box hands focus to the board.
// - The two chip rows answer two questions, and look it: each is labelled. A State chip carries its column's dot (the
//   same mark the column head below shows) and is a pill; a Kind chip has no dot and square corners.
// - Each chip group is a `role="group"` of toggle buttons (`aria-pressed`), one pressed at a time; a chip's text names
//   how many cards it would show. Tab reaches each chip; Enter or Space presses it.
// - A chip that would show nothing steps back (no dot, quieter ink, no fill) but stays pressable. Needs you, while it
//   holds a card, wears the attention tone the band above and the Waiting on you column wear.
// - While anything narrows the board, a polite status says how many cards show, and "Clear filters" puts it back (the
//   no-match state carries its own, so the bar's goes while nothing shows).
import type { ReactNode, Ref } from "react";
import { TextField } from "../../components/Input/Input";
import { Button } from "../../components/Button/Button";
import { printable } from "../approvals/printable";
import { KIND_CHIPS, NO_FILTER, STATE_CHIPS, isFiltering, mayHoldRuns, trustedCount } from "./filter";
import type { CountTrust, KindFilter, StateFilter, TaskFilter } from "./filter";

export interface TasksFilterBarProps {
  readonly filter: TaskFilter;
  readonly onFilter: (filter: TaskFilter) => void;
  readonly stateCounts: Readonly<Record<StateFilter, number>>;
  readonly kindCounts: Readonly<Record<KindFilter, number>>;
  /** The board holds a card in Other: its chip is drawn. */
  readonly showOther: boolean;
  readonly shown: number;
  readonly total: number;
  /** How sure the counts are of the Loomwright runs (D196); `note` says why they are not known. */
  readonly trust?: CountTrust;
  readonly note?: ReactNode;
  readonly searchRef?: Ref<HTMLInputElement>;
  /** Esc on an empty search box: focus goes back to the board. */
  readonly onLeave: () => void;
}

interface ChipProps {
  readonly pressed: boolean;
  readonly label: string;
  /** Absent when the filter has no one number to give (the Runs tab's All: it lists runs and items). */
  readonly count?: number;
  /** D196: how sure the count is. Left out: it is known. */
  readonly trust?: CountTrust;
  readonly testId: string;
  /** A State chip's dot: the column's (`.tasks-dot[data-column]`), or `failed`. None on All and on every Kind chip. */
  readonly dot?: string;
  /** "state" chips are pills, "kind" chips are square-cornered. */
  readonly group: "state" | "kind";
  /** Needs you while it holds a card. */
  readonly alert?: boolean;
  readonly onPress: () => void;
}

/** A filter as a toggle button with its count: the Tasks board's, and the Loomwright Runs and Requirements tabs' (D188, D193). */
export function FilterChip({ pressed, label, count, trust = "known", testId, dot, group, alert, onPress }: ChipProps) {
  const text = count === undefined ? "" : trustedCount(count, trust);
  const empty = count === 0;
  return (
    <button
      type="button"
      className="tasks-chip"
      aria-pressed={pressed}
      onClick={onPress}
      data-group={group}
      data-empty={empty ? "true" : undefined}
      data-alert={alert === true && !empty ? "true" : undefined}
      data-testid={testId}
    >
      {dot === undefined || empty ? null : <span className="tasks-dot" data-column={dot} aria-hidden="true" />}
      {label}
      {count === undefined ? null : (
        <>
          {" "}
          <span className="tasks-chip-count">
            {text}
            {text === String(count) ? null : <span className="tasks-vh">{count === 0 ? " not known yet" : " or more"}</span>}
          </span>
        </>
      )}
    </button>
  );
}

export function TasksFilterBar({ filter, onFilter, stateCounts, kindCounts, showOther, shown, total, trust = "known", note, searchRef, onLeave }: TasksFilterBarProps) {
  const filtering = isFiltering(filter);
  const sure = mayHoldRuns(filter) ? trust : "known";
  return (
    <div className="tasks-filter" data-testid="tasks-filter">
      <TextField
        ref={searchRef}
        variant="search"
        label="Search tasks"
        placeholder="Title, run id, project, agent or PR"
        kbd="⌘F"
        value={filter.query}
        maxLength={200}
        autoComplete="off"
        spellCheck={false}
        onChange={(e) => onFilter({ ...filter, query: e.target.value })}
        onKeyDown={(e) => {
          if (e.key !== "Escape") return;
          e.preventDefault();
          if (filter.query === "") onLeave();
          else onFilter({ ...filter, query: "" });
        }}
        data-testid="tasks-search-input"
      />
      <span className="field-label tasks-filter-label" aria-hidden="true">
        State
      </span>
      <div className="tasks-chips" role="group" aria-label="Filter by state" data-testid="tasks-state-chips">
        {STATE_CHIPS.filter((c) => c.id !== "other" || showOther || filter.state === "other").map((c) => (
          <FilterChip
            key={c.id}
            group="state"
            pressed={filter.state === c.id}
            label={c.label}
            count={stateCounts[c.id]}
            trust={mayHoldRuns({ ...filter, state: c.id }) ? trust : "known"}
            {...(c.id === "all" ? {} : { dot: c.id })}
            alert={c.id === "wait"}
            testId={`tasks-chip-state-${c.id}`}
            onPress={() => onFilter({ ...filter, state: c.id })}
          />
        ))}
      </div>
      <span className="field-label tasks-filter-label" aria-hidden="true">
        Kind
      </span>
      <div className="tasks-chips" role="group" aria-label="Filter by kind" data-testid="tasks-kind-chips">
        {KIND_CHIPS.map((c) => (
          <FilterChip key={c.id} group="kind" pressed={filter.kind === c.id} label={c.label} count={kindCounts[c.id]} trust={mayHoldRuns({ ...filter, kind: c.id }) ? trust : "known"} testId={`tasks-chip-kind-${c.id}`} onPress={() => onFilter({ ...filter, kind: c.id })} />
        ))}
      </div>
      <div className="tasks-filter-status">
        <span role="status" data-testid="tasks-filter-status">
          {filtering ? `Showing ${shown === 0 && sure !== "known" ? "none yet" : trustedCount(shown, sure)} of ${trustedCount(total, trust)} ${total === 1 && trust !== "partial" ? "card" : "cards"}.` : ""}
        </span>
        {filtering && shown > 0 ? (
          <Button size="row" variant="ghost" onClick={() => onFilter(NO_FILTER)} data-testid="tasks-filter-clear">
            Clear filters
          </Button>
        ) : null}
        {note}
      </div>
    </div>
  );
}

/** The board's no-match state: what narrowed it, and the way back. */
export function TasksNoMatch({ filter, capped, onClear }: { readonly filter: TaskFilter; readonly capped: boolean; readonly onClear: () => void }) {
  const query = printable(filter.query.trim());
  const chips = [STATE_CHIPS.find((c) => c.id === filter.state && c.id !== "all")?.label, KIND_CHIPS.find((c) => c.id === filter.kind && c.id !== "all")?.label].filter((x): x is string => x !== undefined);
  const what = [query === "" ? null : `"${query}"`, chips.length === 0 ? null : chips.join(" and ")].filter((x): x is string => x !== null).join(" in ");
  return (
    <div className="tasks-empty" data-testid="tasks-no-match">
      <h2 className="tasks-empty-title">No card matches.</h2>
      <p className="tasks-empty-note">
        {`Nothing on the board matches ${what}.`}
        {capped ? " Only the newest cards the board holds are searched; older ones are not shown." : ""}
      </p>
      <Button size="row" onClick={onClear} data-testid="tasks-no-match-clear">
        Clear filters
      </Button>
    </div>
  );
}
