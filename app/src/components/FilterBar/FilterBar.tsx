// FilterBar: how a long list is made short (D326): a search box, the filters as one row of chips of which one is
// pressed, and what else belongs beside them. `useShown` and `ShowMore` page a list that is in memory already.
import type { ReactNode, Ref } from "react";
import { useKept } from "../../shell/navigation";
import { Button } from "../Button/Button";
import { TextField } from "../Input/Input";
import "./FilterBar.css";

export interface FilterChoice<F extends string> {
  readonly id: F;
  readonly label: string;
}

export interface FilterBarProps<F extends string> {
  /** What the box finds: "Find a playbook". */
  readonly find: string;
  readonly query: string;
  readonly onQuery: (query: string) => void;
  readonly filters: readonly FilterChoice<F>[];
  readonly filter: F;
  readonly onFilter: (filter: F) => void;
  /** `<testId>-find`, and `<testId>-<filter>` on each chip. */
  readonly testId: string;
  readonly pressedRef?: Ref<HTMLButtonElement>;
  readonly children?: ReactNode;
}

export function FilterBar<F extends string>({ find, query, onQuery, filters, filter, onFilter, testId, pressedRef, children }: FilterBarProps<F>) {
  return (
    <div className="filter-bar">
      <TextField
        variant="search"
        label={find}
        labelHidden
        placeholder={find}
        value={query}
        maxLength={200}
        onChange={(event) => onQuery(event.target.value)}
        onKeyDown={(event) => {
          if (event.key !== "Escape" || query === "") return;
          event.stopPropagation();
          onQuery("");
        }}
        data-testid={`${testId}-find`}
      />
      <span className="filter-chips" role="group" aria-label="Show">
        {filters.map((f) => (
          <button key={f.id} ref={f.id === filter ? pressedRef : undefined} type="button" className="filter-chip" aria-pressed={f.id === filter} onClick={() => onFilter(f.id)} data-testid={`${testId}-${f.id}`}>
            {f.label}
          </button>
        ))}
      </span>
      {children}
    </div>
  );
}

const PAGE = 50;

/** How many of a list to draw. A new search or filter (`of`) starts again at one page. */
export function useShown(key: string, of: string): { readonly shown: number; readonly more: () => void } {
  const [held, setHeld] = useKept(key, { of, shown: PAGE });
  const shown = held.of === of ? held.shown : PAGE;
  return { shown, more: () => setHeld({ of, shown: shown + PAGE }) };
}

export function ShowMore({ total, shown, onMore }: { readonly total: number; readonly shown: number; readonly onMore: () => void }) {
  return total <= shown ? null : (
    <div>
      <Button size="row" variant="secondary" onClick={onMore}>
        {`Show ${Math.min(PAGE, total - shown)} more`}
      </Button>
    </div>
  );
}

/** Whether every word of `query` is somewhere in `texts`. */
export function finds(query: string, texts: readonly (string | null | undefined)[]): boolean {
  const all = texts.filter((t) => typeof t === "string").join("\n").toLowerCase();
  return query
    .toLowerCase()
    .split(/\s+/)
    .every((word) => all.includes(word));
}
