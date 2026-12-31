// The owner's page in a corner of Studio's other screens (D307), to keep an eye on while they do something else. The page itself is the
// main process's and lies over the window, so this looks all the time whether anything is there that must stay in sight, and then takes
// the page away. The page gets the wheel, no click and no key.
import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { WORDS } from "../../platform/words";
import { CORNER_BAR } from "../../api/corner-size";
import type { OwnTab, StudioBridge, WindowPlace } from "../../api/contract";
import { modalOpen } from "../../commands/keyboard";
import { Glyph } from "../../components/Glyph";
import { HIDDEN } from "./glyphs";
import { act, useOwnTabs } from "./own-tabs";

/** The page's part of the frame, and how far the frame stays from the window's right and lower edge. */
const PAGE = { width: 360, height: 226 };
const FROM = { right: 16, bottom: 100, field: 8 };
/** In a window narrower than this it would lie over what the owner is reading. */
export const NARROWEST_WINDOW = 1_100;
const LOOK_EVERY_MS = 100;
/** What the page may never lie over: what asks the owner something, says something, or takes what they type or answer. */
const KEEP_CLEAR = [
  "[data-approval], [data-approval-id], .approvals-merge, .approvals-detail, .dialog-panel, .toast, .talk-strip, .loomwright-dashboard-full, [popover]",
  '[role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"], [role="alert"]',
  '.chat-composer, .composer, input, textarea, select, [contenteditable="true"], .btn[data-variant="primary"], .btn[data-variant="danger"]',
].join(", ");
/** Nor over a button that ends something or answers a question. */
const ANSWERS = /^\W*(stop|kill|end|cancel|pause|retire|keep|discard|delete|remove|abandon|archive|clear|reset|revoke|turn off|send|allow|approve|accept|confirm|deny|reject|refuse|merge|yes|no|not now|disconnect|unpair|decline|sign out)\b/i;

const wide = (): boolean => window.innerWidth >= NARROWEST_WINDOW;
function onResize(listener: () => void): () => void {
  window.addEventListener("resize", listener);
  return () => window.removeEventListener("resize", listener);
}

/** Why this tab's page can't be kept in a corner now, or undefined. */
export function useNoCorner(tab: OwnTab): string | undefined {
  const room = useSyncExternalStore(onResize, wide);
  return tab.local === true ? `Not for pages from your ${WORDS.computer}.` : tab.kept === true ? "Not for sites you stay signed in to." : room ? undefined : "Only in a wider window.";
}

/** Puts it there, and goes to Chat: on the Browser screen the page has its own place. */
export function keepInCorner(api: StudioBridge, tab: number): void {
  act(api, { do: "corner", tab });
  window.location.hash = "#/chat";
}

/** Where the frame goes, or undefined while something must stay in sight there. */
export function frameOf(): WindowPlace | undefined {
  if (!wide() || modalOpen() || document.querySelector(".cp-overlay") !== null) return undefined;
  const field = document.querySelector(".chat-composer")?.getBoundingClientRect();
  const bottom = Math.max(FROM.bottom, field === undefined || field.height === 0 ? 0 : window.innerHeight - field.top + FROM.field);
  const height = PAGE.height + CORNER_BAR;
  const at = { x: window.innerWidth - FROM.right - PAGE.width, y: window.innerHeight - bottom - height, width: PAGE.width, height };
  if (at.y < 0) return undefined;
  const touches = (one: Element): boolean => {
    const { left, right, top, bottom: low } = one.getBoundingClientRect();
    return right > left && low > top && left < at.x + at.width && right > at.x && top < at.y + at.height && low > at.y && one.closest(".corner") === null;
  };
  if ([...document.querySelectorAll(KEEP_CLEAR)].some(touches)) return undefined;
  for (const one of document.querySelectorAll('button, [role="button"]')) if (touches(one) && ANSWERS.test(one.getAttribute("aria-label") ?? one.textContent)) return undefined;
  return at;
}

/** The frame goes, and may hold the keyboard: the screen gets it, none of its controls. */
function leaveFrame(): void {
  if (document.activeElement?.closest(".corner") == null) return;
  const root = document.querySelector<HTMLElement>('.content [data-testid^="screen-"]');
  if (root === null) return;
  if (!root.hasAttribute("tabindex")) root.setAttribute("tabindex", "-1");
  root.focus({ preventScroll: true });
}

const same = (a: WindowPlace | undefined, b: WindowPlace | undefined): boolean => a?.x === b?.x && a?.y === b?.y;

/** `screen`: the one the owner is on. */
export function Corner({ api, screen }: { readonly api: StudioBridge; readonly screen: string }) {
  const { corner } = useOwnTabs(api);
  const tab = corner?.tab;
  const home = screen === "browser";
  // Back on the Browser screen the page is whole again.
  const was = useRef(home);
  useEffect(() => {
    if (home && !was.current && tab !== undefined) act(api, { do: "corner-end", tab });
    was.current = home;
  }, [api, home, tab]);
  return corner === undefined || home ? null : <Framed key={corner.tab} api={api} tab={corner.tab} muted={corner.muted} />;
}

function Framed({ api, tab, muted }: { readonly api: StudioBridge; readonly tab: number; readonly muted: boolean }) {
  const [at, setAt] = useState<WindowPlace | undefined>(undefined);
  /** The page is there. Until then the frame would be empty. */
  const [there, setThere] = useState(false);
  // Before the frame is taken out of the window, while it is still known where the keyboard was.
  useLayoutEffect(() => leaveFrame, []);
  useEffect(() => {
    let [over, frame] = [false, 0];
    let last: string | undefined;
    const look = (): void => {
      if (over) return;
      const now = frameOf();
      // The frame goes with the page, and may hold the keyboard.
      if (now === undefined) leaveFrame();
      setAt((before) => (same(before, now) ? before : now));
      const place = now === undefined ? null : { x: now.x, y: now.y + CORNER_BAR, width: PAGE.width, height: PAGE.height };
      const words = JSON.stringify(place);
      if (words === last) return;
      last = words;
      api.ownTabs?.place(place, "none", true).then(
        (is) => void (last === words && !over && setThere(is)),
        // Asked again at the next look.
        () => void (last === words && (last = undefined)),
      );
    };
    const soon = (): void => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(look);
    };
    look();
    const timer = setInterval(look, LOOK_EVERY_MS);
    const seen = new MutationObserver(soon);
    seen.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ["class", "style", "open", "hidden"] });
    window.addEventListener("resize", soon);
    document.addEventListener("scroll", soon, true);
    return () => {
      over = true;
      clearInterval(timer);
      cancelAnimationFrame(frame);
      seen.disconnect();
      window.removeEventListener("resize", soon);
      document.removeEventListener("scroll", soon, true);
      void api.ownTabs?.place(null, "none", true).catch(() => undefined);
    };
  }, [api]);
  if (at === undefined || !there) return null;
  const button = (label: string, press: () => void, glyph: string) => (
    <button type="button" className="own-row-button" aria-label={label} title={label} onClick={press}>
      <Glyph className="own-row-glyph">
        <path d={glyph} />
      </Glyph>
    </button>
  );
  return (
    <aside className="corner" aria-label="Your page, in the corner" aria-description="To watch only. It takes no click and no key." data-testid="corner" style={{ left: at.x, top: at.y, width: at.width, height: at.height }}>
      <header>
        <Glyph className="own-row-glyph">{HIDDEN}</Glyph>
        <span title="Wright can't see it.">Your page</span>
        {button(muted ? "Turn its sound on" : "Turn its sound off", () => act(api, { do: "corner-mute", tab }), muted ? "M11 5 6 9H3v6h3l5 4ZM16 9l5 6M21 9l-5 6" : "M11 5 6 9H3v6h3l5 4ZM15.5 9a4 4 0 0 1 0 6M18 6.5a8 8 0 0 1 0 11")}
        {button(
          "Back to the page",
          () => {
            act(api, { do: "pick", tab });
            window.location.hash = "#/browser";
          },
          "M20 13v6a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1h6M20 4l-8 8M12 7v5h5",
        )}
        {button("Close the corner", () => {
            leaveFrame();
            act(api, { do: "corner-end", tab });
          }, "M18 6 6 18M6 6l12 12")}
      </header>
    </aside>
  );
}
