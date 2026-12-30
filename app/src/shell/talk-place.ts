// Where the talk is shown (D310): in the bottom bar, or pinned in a row of its own above it. The choice is this window's, kept as
// the folded sidebar's is. What has to be read opens the row by itself.
import { useEffect, useState, useSyncExternalStore } from "react";

export type TalkPlace = "bar" | "row";
const PINNED = "loomwright-studio.talk-pinned";
/** How long the row stays open for something that is over and still has to be read. */
export const READ_MS = 20_000;

const listeners = new Set<() => void>();
export const pinnedOf = {
  read: (): boolean => window.localStorage.getItem(PINNED) === "1",
  subscribe: (listener: () => void): (() => void) => {
    listeners.add(listener);
    return () => void listeners.delete(listener);
  },
};
export function setPinned(pinned: boolean): void {
  window.localStorage.setItem(PINNED, pinned ? "1" : "0");
  for (const listener of [...listeners]) listener();
}

/** Where the talk is now. `reads`: something to read is there (`true`), or was said just now (the thing itself), or `null`. */
export function useTalkRow(reads: true | object | null): TalkPlace {
  const pinned = useSyncExternalStore(pinnedOf.subscribe, pinnedOf.read);
  const [over, setOver] = useState<object | null>(null);
  const said = reads === true ? null : reads;
  useEffect(() => {
    if (said === null) return;
    const timer = setTimeout(() => setOver(said), READ_MS);
    return () => clearTimeout(timer);
  }, [said]);
  return pinned || reads === true || (said !== null && said !== over) ? "row" : "bar";
}

/** The button that gets the focus once it is there: the one that had it is gone. */
type Goes = "pin" | "start" | "end";
let goes: Goes | undefined;
export const focusAfter = (to: Goes): void => void (goes = to);
export function takeFocus(to: Goes): boolean {
  if (goes !== to) return false;
  goes = undefined;
  return true;
}
