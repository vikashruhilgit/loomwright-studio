// Where the talk is shown (D310): in the bottom bar, or in a row of its own above it. The owner moves it, by its arrow
// or by dragging it, and the choice is this window's, kept as the folded sidebar's is. What has to be read opens the row by itself.
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import type { PointerEvent as ReactPointerEvent } from "react";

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

let movedAt = -Infinity;
/** The owner moves the talk. */
export function moveTalk(to: TalkPlace): void {
  movedAt = performance.now();
  setPinned(to === "row");
}
/** Whether the owner moved it just now, so it comes in with a short move. Opened by itself, the row is simply there. */
export const movedNow = (): boolean => performance.now() - movedAt < 200;

/**
 * Where the talk is now. `reads`: something to read is there (`true`), or was said just now (the thing itself), or `null`.
 * `moves`: the owner can move it. While there is something to read it stays in the row.
 */
export function useTalkRow(reads: true | object | null): { readonly at: TalkPlace; readonly moves: boolean } {
  const pinned = useSyncExternalStore(pinnedOf.subscribe, pinnedOf.read);
  const [over, setOver] = useState<object | null>(null);
  const said = reads === true ? null : reads;
  useEffect(() => {
    if (said === null) return;
    const timer = setTimeout(() => setOver(said), READ_MS);
    return () => clearTimeout(timer);
  }, [said]);
  const moves = reads !== true && (said === null || said === over);
  return { at: pinned || !moves ? "row" : "bar", moves };
}

/** So far the talk stays where it is: a hand that shakes on Mute or End presses the button. */
export const DRAG_FROM = 12;
/** Let go after this much, it moves. Before, it goes back. */
export const DRAG_MOVES = 24;
const DRAG_MOST = 44;

/** Dragging the talk up out of the bar, or down into it. Esc puts it back. Gives what the talk does when it is pressed. */
export function useTalkDrag(place: TalkPlace, moves: boolean): (event: ReactPointerEvent<HTMLElement>) => void {
  const stop = useRef<(() => void) | undefined>(undefined);
  useEffect(() => () => stop.current?.(), []);
  return (down) => {
    stop.current?.();
    if (!moves || down.button !== 0) return;
    const el = down.currentTarget;
    const [x, y] = [down.clientX, down.clientY];
    let drags = false;
    const far = (e: PointerEvent): number => (place === "bar" ? y - e.clientY : e.clientY - y);
    const move = (e: PointerEvent): void => {
      const by = far(e);
      if (!drags) {
        // Sideways it is a selection of words.
        if (by < DRAG_FROM || by < Math.abs(e.clientX - x)) return;
        drags = true;
        el.dataset.dragged = "";
      }
      // The words stay selectable (`styles/selection.test.ts`), so what the hand selects on its way is let go.
      window.getSelection()?.removeAllRanges();
      const shown = Math.min(Math.max(by, 0), DRAG_MOST);
      el.style.setProperty("--talk-drag", `${place === "bar" ? -shown : shown}px`);
    };
    const over = (): void => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", over);
      window.removeEventListener("blur", over);
      window.removeEventListener("keydown", key, true);
      delete el.dataset.dragged;
      el.style.removeProperty("--talk-drag");
      stop.current = undefined;
    };
    const up = (e: PointerEvent): void => {
      const [was, by] = [drags, far(e)];
      over();
      if (!was) return;
      noClick();
      if (by >= DRAG_MOVES) moveTalk(place === "bar" ? "row" : "bar");
    };
    const key = (e: KeyboardEvent): void => {
      if (e.key !== "Escape" || !drags) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      over();
      // The button is still down. Letting it go presses nothing.
      window.addEventListener("pointerup", noClick, { once: true });
    };
    stop.current = over;
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", over);
    window.addEventListener("blur", over);
    window.addEventListener("keydown", key, true);
  };
}
/** A drag that began on Mute or End ends without pressing it: its click comes right after. */
function noClick(): void {
  const eat = (e: Event): void => {
    e.preventDefault();
    e.stopPropagation();
  };
  window.addEventListener("click", eat, true);
  setTimeout(() => window.removeEventListener("click", eat, true), 0);
}

/** The button that gets the focus once it is there: the one that had it is gone. */
type Goes = "move" | "start" | "end";
let goes: Goes | undefined;
export const focusAfter = (to: Goes): void => void (goes = to);
export function takeFocus(to: Goes): boolean {
  if (goes !== to) return false;
  goes = undefined;
  return true;
}
