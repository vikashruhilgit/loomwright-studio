// The moment after the window moved by itself (D219). The owner did not make that move, so a key or a click already on its
// way was meant for the screen that is gone: on Approvals a bare `A` allows the selected card. Until their hands pause,
// keys and clicks do nothing.
//
// - Keys are dropped for `KEY_PAUSE_MS` after the move, and each dropped key starts that wait again, so the rest of a
//   word that was being typed is dropped too. A chord with ⌘ or ⌃ still works (Back, the kill switch), except with Enter.
// - Clicks are dropped for `CLICK_PAUSE_MS`, once.
const KEY_PAUSE_MS = 900;
const CLICK_PAUSE_MS = 700;

let keysUntil = 0;
let clicksUntil = 0;

/** Called right before the window moves without the owner's own click or key. */
export function handsOff(now: number = Date.now()): void {
  keysUntil = now + KEY_PAUSE_MS;
  clicksUntil = now + CLICK_PAUSE_MS;
}

/** Whether this key was meant for the screen that is gone. The shortcut listener asks too, so the listeners' order never matters. */
export function keyIsHeld(event: Pick<KeyboardEvent, "key" | "metaKey" | "ctrlKey">, now: number = Date.now()): boolean {
  if (now >= keysUntil) return false;
  if ((event.metaKey || event.ctrlKey) && event.key !== "Enter") return false;
  keysUntil = now + KEY_PAUSE_MS;
  return true;
}

/** Drops held keys and clicks before any screen sees them. Mounted once, by `WrightOpens`. */
export function installHandsOff(): () => void {
  const drop = (event: Event): void => {
    event.preventDefault();
    event.stopImmediatePropagation();
  };
  const onKey = (event: KeyboardEvent): void => {
    if (keyIsHeld(event)) drop(event);
  };
  const onClick = (event: MouseEvent): void => {
    if (Date.now() < clicksUntil) drop(event);
  };
  window.addEventListener("keydown", onKey, true);
  window.addEventListener("click", onClick, true);
  return () => {
    window.removeEventListener("keydown", onKey, true);
    window.removeEventListener("click", onClick, true);
    keysUntil = 0;
    clicksUntil = 0;
  };
}
