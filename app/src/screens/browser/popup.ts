// What the pop-ups about the owner's sign-ins share: the one behind the eye and the two under the key.
import { useEffect, useLayoutEffect, useRef, useState } from "react";

/** After what a press is about has changed, its button waits this long, so that the owner sees the new name first. */
export const NEW_NAME_MS = 1_000;

/** Whether `name` changed so lately that the owner may not have read it. Also after it changed back. What stood there when the pop-up opened counts as read. */
export function useUnread(name: string): boolean {
  const [now, setNow] = useState({ name, unread: false });
  if (now.name !== name) setNow({ name, unread: true });
  useEffect(() => {
    if (!now.unread) return undefined;
    const timer = setTimeout(() => setNow({ name: now.name, unread: false }), NEW_NAME_MS);
    return () => clearTimeout(timer);
  }, [now]);
  return now.unread || now.name !== name;
}

/** For `onClickCapture`: the second click of a double click may have been meant for what stood there at the first. */
export function onlyFirst(event: { readonly detail: number; stopPropagation(): void; preventDefault(): void }): void {
  if (event.detail < 2) return;
  event.stopPropagation();
  event.preventDefault();
}

/** Calls `lost` when what draws `part`, a selector, goes away with the keyboard in it. The browser says nothing then: nothing has the keyboard any more. */
export function useGoesWithKeyboard(part: string, lost: () => void): void {
  const last = useRef(lost);
  useEffect(() => void (last.current = lost));
  // Before it is taken out of the page.
  useLayoutEffect(() => () => void (document.activeElement?.closest(part) && last.current()), [part]);
}

/** Nothing in Studio's window has the keyboard, and neither has a page: the owner may be typing there. */
export const keyboardIsFree = (): boolean => document.activeElement === document.body && document.hasFocus();

interface Has<T> {
  readonly current: T | null;
}
/** A press beside the pop-up closes it, and so does the keyboard going elsewhere. `button`: the one that opens it, which closes it by its own press. `byButton`: it is about to. */
export function usePressBeside(box: Has<HTMLElement>, button: Has<HTMLElement>, close: () => void, byButton: () => void): void {
  useEffect(() => {
    const away = (event: Event): void => {
      if (event.target instanceof Node && !box.current?.contains(event.target) && !button.current?.contains(event.target)) close();
    };
    // Also from the keyboard.
    const opener = button.current;
    opener?.addEventListener("click", byButton, true);
    document.addEventListener("pointerdown", away, true);
    document.addEventListener("focusin", away, true);
    return () => {
      document.removeEventListener("pointerdown", away, true);
      document.removeEventListener("focusin", away, true);
      opener?.removeEventListener("click", byButton, true);
    };
  }, [box, button, close, byButton]);
}
