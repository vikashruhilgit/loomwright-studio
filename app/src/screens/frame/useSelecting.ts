// Which things are selected (D342). Shift selects a range, Cmd-A or Ctrl-A all that is shown, and Esc clears. Only what is
// on show can be selected: what goes out of sight isn't any more.
import { useEffect, useRef, useState } from "react";

export interface Selecting {
  readonly ids: ReadonlySet<string>;
  readonly on: boolean;
  /** Selects one or takes it out again. With `range`, everything between it and the one before is selected. */
  toggle(id: string, range?: boolean): void;
  /** Selects these and nothing else. */
  only(ids: readonly string[]): void;
  /** Takes these out, and leaves the rest as it is by then. */
  drop(ids: ReadonlySet<string>): void;
}

const isTyping = (target: EventTarget | null): boolean => target instanceof HTMLElement && target.closest("input:not([type=checkbox]), textarea, [contenteditable]") !== null;

export function useSelecting(shown: readonly string[]): Selecting {
  const [chosen, setChosen] = useState<ReadonlySet<string>>(new Set());
  const last = useRef<string | null>(null);
  const ids = new Set(shown.filter((id) => chosen.has(id)));
  const on = ids.size > 0;
  const only = (next: readonly string[]): void => {
    last.current = null;
    setChosen(new Set(next));
  };
  const drop = (out: ReadonlySet<string>): void => setChosen((was) => new Set([...was].filter((id) => !out.has(id))));
  const toggle = (id: string, range = false): void => {
    const from = range && last.current !== null ? shown.indexOf(last.current) : -1;
    const to = shown.indexOf(id);
    last.current = id;
    const next = new Set(ids);
    if (from !== -1) for (const one of shown.slice(Math.min(from, to), Math.max(from, to) + 1)) next.add(one);
    else if (!next.delete(id)) next.add(id);
    setChosen(next);
  };
  const now = useRef({ shown, on, only });
  now.current = { shown, on, only };
  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      // A dialog has the keys to itself.
      if (event.defaultPrevented || document.querySelector('[aria-modal="true"]') !== null) return;
      if (event.key === "Escape" && now.current.on) {
        event.preventDefault();
        now.current.only([]);
      } else if (event.key.toLowerCase() === "a" && (event.metaKey || event.ctrlKey) && !event.shiftKey && !event.altKey && !isTyping(event.target) && now.current.shown.length > 0) {
        event.preventDefault();
        now.current.only(now.current.shown);
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, []);
  return { ids, on, toggle, only, drop };
}
