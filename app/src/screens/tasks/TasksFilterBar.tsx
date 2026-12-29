// The filter chip the Loomwright Runs and Requirements tabs use (D188, D193), and the Tasks board's no-match state. The
// board itself had these chips until its one field took their place (`./TasksField.tsx`).
import { Button } from "../../components/Button/Button";
import { printable } from "../approvals/printable";
import { pickOf, trustedCount } from "./filter";
import type { CountTrust, TaskFilter } from "./filter";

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

/** A filter as a toggle button with its count. */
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

/** The board's no-match state: what narrowed it, and the way back. */
export function TasksNoMatch({ filter, capped, onClear }: { readonly filter: TaskFilter; readonly capped: boolean; readonly onClear: () => void }) {
  const query = printable(filter.query.trim());
  const what = [query === "" ? null : `"${query}"`, pickOf(filter)?.label ?? null].filter((x): x is string => x !== null).join(" in ");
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
