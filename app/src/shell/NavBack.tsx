// The window's one Back control (D191): first in the title bar on every screen, named for the place it returns to. It
// is not drawn when there is nowhere to go back to. A breadcrumb inside a screen is the other question ("what is this
// part of?"): it has no chevron and never says Back.
//
// Also the window's other ways to go back and forward: ⌘[ and ⌘] (registered commands, so the palette and the Keyboard
// map list them), a mouse's back and forward buttons, and macOS's swipe between pages. All of them only move.
import { useEffect, useRef } from "react";
import type { StudioBridge } from "../api/contract";
import { modalOpen } from "../commands/keyboard";
import type { CommandRegistry } from "../commands/registry";
import { Button } from "../components/Button/Button";
import { Icon } from "../components/icons";
import { navigation, useNavigationView } from "./navigation";
import { ariaKeys, showKeys } from "../platform/keys";

export const BACK_COMMAND_ID = "shell.back";
export const FORWARD_COMMAND_ID = "shell.forward";
const OWNER = "shell-navigation";

export function NavBack() {
  const { back } = useNavigationView();
  if (back === null) return null;
  return (
    <Button
      size="row"
      variant="ghost"
      className="nav-back"
      icon={<Icon name="back" className="nav-back-glyph" />}
      aria-keyshortcuts={ariaKeys("Meta+[")}
      title={`Back to ${back} (${showKeys("⌘[")})`}
      data-testid="nav-back"
      onClick={() => navigation.back()}
    >
      {`Back to ${back}`}
    </Button>
  );
}

/** Says where a return landed, for a screen reader; always drawn, so the change is announced. */
export function NavStatus() {
  const { returnedTo } = useNavigationView();
  return (
    <span className="nav-back-status" role="status" data-testid="nav-returned">
      {returnedTo === null ? "" : `Back at ${returnedTo}`}
    </span>
  );
}

/** Why the owner landed on a parent: the place they were going back to is gone. Goes with the next move, or Dismiss. */
export function NavNotice() {
  const { notice } = useNavigationView();
  if (notice === null) return null;
  return (
    <div className="band nav-notice" role="status" data-testid="nav-notice">
      <span>{notice}</span>
      <button type="button" className="toast-band-action" onClick={() => navigation.dismissNotice()}>
        Dismiss
      </button>
    </div>
  );
}

const MOUSE_BACK = 3;
const MOUSE_FORWARD = 4;

/** Keeps the history while the shell is mounted, and listens for the keys, the mouse's buttons and the swipe. */
export function useNavigationInputs(api: StudioBridge, registry: CommandRegistry): void {
  const { back, forward } = useNavigationView();
  const view = useRef({ back, forward });
  view.current = { back, forward };

  useEffect(
    () =>
      registry.register(OWNER, [
        { id: BACK_COMMAND_ID, title: "Back", group: "Go", shortcut: "⌘[", keywords: ["previous", "return"], notWhileTyping: true, enabled: () => view.current.back !== null, run: () => void navigation.back() },
        { id: FORWARD_COMMAND_ID, title: "Forward", group: "Go", shortcut: "⌘]", keywords: ["next"], notWhileTyping: true, enabled: () => view.current.forward !== null, run: () => void navigation.forward() },
      ]),
    [registry],
  );

  useEffect(() => {
    const onMouse = (event: MouseEvent): void => {
      if (event.button !== MOUSE_BACK && event.button !== MOUSE_FORWARD) return;
      // One press is one step: the page's own handling of these buttons, where it has any, never adds a second.
      event.preventDefault();
      if (event.type !== "mouseup" || modalOpen()) return;
      if (event.button === MOUSE_BACK) navigation.back();
      else navigation.forward();
    };
    window.addEventListener("mousedown", onMouse, true);
    window.addEventListener("mouseup", onMouse, true);
    const offSwipe = api.onHistorySwipe?.((direction) => {
      if (modalOpen()) return;
      if (direction === "back") navigation.back();
      else navigation.forward();
    });
    return () => {
      window.removeEventListener("mousedown", onMouse, true);
      window.removeEventListener("mouseup", onMouse, true);
      offSwipe?.();
    };
  }, [api]);
}
