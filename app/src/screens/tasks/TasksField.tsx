// The Tasks board's one field (D126 as amended): it searches as the owner types, and on a click or on focus it opens a
// short list of what the board holds, to show only that.
//
// - The list closes as soon as a word is typed, so it never covers what the search finds; the down arrow, or a click,
//   opens it again. Up and Down move in it, Enter takes a row, Tab leaves it.
// - A pick stands in the field as a tag with an ×. One pick at a time; Backspace in an empty field takes it out.
// - Esc closes the list, then clears everything that narrows the board, then hands focus to the board.
// - For a screen reader it is a combobox whose list is a listbox; each row says its count.
import type { FocusEvent, KeyboardEvent, MouseEvent, RefObject } from "react";
import { useId, useRef, useState } from "react";
import { TextField } from "../../components/Input/Input";
import { CountText } from "./ColumnHeads";
import { pickOf } from "./filter";
import type { PickOffer, TaskFilter } from "./filter";

export interface TasksFieldProps {
  readonly filter: TaskFilter;
  readonly onFilter: (filter: TaskFilter) => void;
  readonly picks: readonly PickOffer[];
  readonly filtering: boolean;
  readonly onClear: () => void;
  readonly inputRef: RefObject<HTMLInputElement | null>;
  /** Set before focus is handed to the field by the screen itself: that focus opens no list. */
  readonly quiet: RefObject<boolean>;
  /** Esc with nothing left to clear: focus goes back to the board. */
  readonly onLeave: () => void;
}

export function TasksField({ filter, onFilter, picks, filtering, onClear, inputRef, quiet, onLeave }: TasksFieldProps) {
  const id = useId();
  const [asked, setAsked] = useState(false);
  const [at, setAt] = useState(0);
  const away = useRef(false);
  const picked = pickOf(filter);
  const open = asked && picks.length > 0;
  const active = Math.min(at, picks.length - 1);
  const rowId = (i: number): string => `${id}-row-${i}`;

  const show = (): void => {
    if (!open) setAt(0);
    setAsked(true);
  };
  const unpick = (): void => onFilter({ ...filter, kind: "all", state: "all" });
  const take = (pick: PickOffer | undefined): void => {
    if (pick === undefined) return;
    setAsked(false);
    if (pick.id === picked?.id) unpick();
    else onFilter({ ...filter, ...pick.filter });
  };

  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>): void => {
    if (e.nativeEvent.isComposing) return;
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      if (!open) show();
      else setAt((active + (e.key === "ArrowDown" ? 1 : picks.length - 1)) % picks.length);
    } else if (e.key === "Enter" && open) {
      e.preventDefault();
      take(picks[active]);
    } else if (e.key === "Backspace" && filter.query === "" && picked !== undefined) {
      e.preventDefault();
      unpick();
    } else if (e.key === "Escape") {
      e.preventDefault();
      if (open) setAsked(false);
      else if (filtering) onClear();
      else onLeave();
    }
  };

  // The whole field is the target, its chevron included; the tag's × is its own button.
  const onMouseDown = (e: MouseEvent<HTMLDivElement>): void => {
    const on = e.target as HTMLElement;
    if (on === inputRef.current || on.closest("button, [role=listbox]") !== null) return;
    e.preventDefault();
    inputRef.current?.focus();
    if (open) setAsked(false);
    else show();
  };

  return (
    <div
      className="tasks-field"
      onMouseDown={onMouseDown}
      onBlur={(e: FocusEvent<HTMLDivElement>) => {
        // The window going to the back is not leaving the field: coming back must not open the list again.
        away.current = document.activeElement === inputRef.current;
        if (!e.currentTarget.contains(e.relatedTarget)) setAsked(false);
      }}
    >
      <TextField
        ref={inputRef}
        variant="search"
        label="Search tasks or pick a kind"
        labelHidden
        placeholder={picked === undefined ? "Search or pick a kind" : ""}
        title="Finds a title, run id, project, agent or PR"
        kbd="⌘F"
        opens
        {...(picked === undefined
          ? {}
          : {
              tag: (
                <span className="tasks-tag" data-testid="tasks-tag">
                  <span className="tasks-tag-text">{picked.label}</span>
                  <button
                    type="button"
                    aria-label={`Stop showing only ${picked.label}`}
                    data-testid="tasks-tag-remove"
                    onClick={() => {
                      setAsked(false);
                      unpick();
                      quiet.current = true;
                      inputRef.current?.focus();
                      quiet.current = false;
                    }}
                  >
                    ×
                  </button>
                </span>
              ),
            })}
        value={filter.query}
        maxLength={200}
        autoComplete="off"
        spellCheck={false}
        role="combobox"
        aria-haspopup="listbox"
        aria-autocomplete="none"
        aria-expanded={open}
        aria-controls={open ? `${id}-list` : undefined}
        aria-activedescendant={open ? rowId(active) : undefined}
        aria-description={picked === undefined ? undefined : `Showing only ${picked.label}`}
        onChange={(e) => {
          setAsked(e.target.value === "");
          onFilter({ ...filter, query: e.target.value });
        }}
        onFocus={() => {
          if (!quiet.current && !away.current) show();
          away.current = false;
        }}
        onClick={show}
        onKeyDown={onKeyDown}
        data-testid="tasks-search-input"
      />
      {open ? (
        <div className="tasks-picks" id={`${id}-list`} role="listbox" aria-label="Show only" data-testid="tasks-picks" onMouseDown={(e) => e.preventDefault()}>
          <div className="tasks-picks-head" aria-hidden="true">
            Show only
          </div>
          {picks.map((p, i) => (
            <div key={p.id} id={rowId(i)} className="tasks-pick" role="option" aria-selected={p.id === picked?.id} data-active={i === active ? "" : undefined} data-testid={`tasks-pick-${p.id}`} onMouseMove={() => setAt(i)} onClick={() => take(p)}>
              <span>{p.label}</span>{" "}
              <span className="tasks-pick-count">
                <CountText count={p.count} trust={p.trust} />
              </span>
            </div>
          ))}
        </div>
      ) : null}
    </div>
  );
}
