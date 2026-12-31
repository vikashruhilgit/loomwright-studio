// What the pop-ups about the owner's sign-ins share: the one behind the eye and the one under the key.
import { useEffect, useState } from "react";

/** After what a press is about has changed, its button waits this long, so that the owner sees the new name first. */
const NEW_NAME_MS = 1_000;

/** Whether `name` came so lately that the owner may not have read it. What stood there when the pop-up opened counts as read. */
export function useUnread(name: string): boolean {
  const [read, setRead] = useState(name);
  const unread = read !== name;
  useEffect(() => {
    if (!unread) return undefined;
    const timer = setTimeout(() => setRead(name), NEW_NAME_MS);
    return () => clearTimeout(timer);
  }, [name, unread]);
  return unread;
}

interface Has<T> {
  readonly current: T | null;
}
/** A press beside the pop-up closes it. `button`: the one that opens it, which closes it by its own press. `byButton`: it is about to. */
export function usePressBeside(box: Has<HTMLElement>, button: Has<HTMLElement>, close: () => void, byButton: () => void): void {
  useEffect(() => {
    const away = (event: Event): void => {
      if (event.target instanceof Node && !box.current?.contains(event.target) && !button.current?.contains(event.target)) close();
    };
    // Also from the keyboard.
    const opener = button.current;
    opener?.addEventListener("click", byButton, true);
    document.addEventListener("pointerdown", away, true);
    return () => {
      document.removeEventListener("pointerdown", away, true);
      opener?.removeEventListener("click", byButton, true);
    };
  }, [box, button, close, byButton]);
}
