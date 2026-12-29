// Wright opens a screen (D219). The kernel checks the place Wright named and writes one `screen_open_asked` event; this
// window follows the feed and changes its address, as a click on a link does. It never presses, sends or answers
// anything, and the title bar's Back returns.
//
// - Only a fresh ask moves the window: written after this window opened and in the last few seconds, so a restart or a
//   reconnect that replays old events never moves it.
// - The owner's hands come first. While they are typing, or a dialog is open, the window stays and the place is offered in
//   one line instead. An empty message box with the cursor in it is not typing: that is where "show me" was just sent.
//   A page in the owner's own tab that has the keyboard counts as typing: this window can't see what is typed there.
// - A key or a click already on its way when the window moves was meant for the old screen: it does nothing (`handsOff`).
// - The payload is data: `placeHash` rebuilds the place from a closed list, or there is nothing to open.
import { useEffect, useRef, useState } from "react";
import type { StudioBridge } from "../api/contract";
import { handsOff, installHandsOff } from "../commands/hands-off";
import { isEditableTarget, modalOpen } from "../commands/keyboard";
import { useOwnTabs } from "../screens/browser/own-tabs";
import { useLiveStore } from "../store/react";
import { placeHash, placeText } from "./place";

const ASKED = "screen_open_asked";
/** An ask older than this is not acted on. */
export const FRESH_MS = 15_000;
/** A key pressed in a field this recently is typing, also when the field is empty again. */
export const TYPING_MS = 2_000;

interface Offer {
  readonly hash: string;
  readonly text: string;
}

/** Whether the owner's hands are on something a move would take from under them. */
function ownerBusy(lastKeyAt: number, sentAt: number): boolean {
  if (modalOpen()) return true;
  const at = document.activeElement;
  if (at !== null && isEditableTarget(at)) {
    const text = at instanceof HTMLInputElement || at instanceof HTMLTextAreaElement ? at.value : (at.textContent ?? "");
    if (text !== "") return true;
  }
  return lastKeyAt > sentAt && Date.now() - lastKeyAt < TYPING_MS;
}

export function WrightOpens({ api }: { readonly api: StudioBridge }) {
  const { eventLog } = useLiveStore(api);
  const inPage = useRef(false);
  inPage.current = useOwnTabs(api).keyboard;
  const [offer, setOffer] = useState<Offer | null>(null);
  const [opened, setOpened] = useState("");
  const openedAt = useRef(Date.now());
  const seen = useRef(0);
  const lastKey = useRef(0);
  const lastEnter = useRef(0);

  useEffect(() => installHandsOff(), []);

  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if (!isEditableTarget(event.target)) return;
      if (event.key === "Enter") lastEnter.current = Date.now();
      else if (!event.metaKey && !event.ctrlKey) lastKey.current = Date.now();
    };
    // The owner went somewhere: what was offered is no longer about where they are.
    const onMove = (): void => setOffer(null);
    window.addEventListener("keydown", onKey, true);
    window.addEventListener("hashchange", onMove);
    return () => {
      window.removeEventListener("keydown", onKey, true);
      window.removeEventListener("hashchange", onMove);
    };
  }, []);

  useEffect(() => {
    const newest = eventLog.findLast((e) => e.kind === ASKED);
    if (newest === undefined || newest.id === seen.current || "truncated" in newest) return;
    seen.current = newest.id;
    const at = Date.parse(newest.at);
    // The kernel and this window read the same Mac's clock.
    if (!(at >= openedAt.current) || Date.now() - at > FRESH_MS) return;
    const open = placeHash((newest.payload as { readonly place?: unknown } | null)?.place);
    if (open === undefined || open.hash === window.location.hash) return;
    const next = { hash: open.hash, text: placeText(open.place) };
    if (inPage.current || ownerBusy(lastKey.current, lastEnter.current)) {
      setOffer(next);
      return;
    }
    handsOff();
    window.location.hash = next.hash;
    setOpened(`Wright opened ${next.text}`);
  }, [eventLog]);

  return (
    <>
      <span className="nav-back-status" role="status" data-testid="wright-opened">
        {opened}
      </span>
      {offer === null ? null : (
        <div className="band nav-notice" role="status" data-testid="wright-offers">
          <span>Wright can show you {offer.text}. It waited because you were busy here.</span>
          <button
            type="button"
            className="toast-band-action"
            onClick={() => {
              window.location.hash = offer.hash;
              setOffer(null);
            }}
          >
            Show it
          </button>
          <button type="button" className="toast-band-action" onClick={() => setOffer(null)}>
            Dismiss
          </button>
        </div>
      )}
    </>
  );
}
