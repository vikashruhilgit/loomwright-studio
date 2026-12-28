// The place of a running task's page on the Browser screen (D230): from the row to the window's edges. This draws an empty box and
// tells the main process where it is; the page itself lies above the window, not in it.
//
// So nothing Studio draws can lie over the page. While a dialog, the command palette, a menu or a message would, the page goes
// to the background, or the owner would be asked something they can't see. It comes back by itself.
import { useEffect, useRef, useState } from "react";
import type { BrowserPlace, StudioBridge } from "../../api/contract";
import { Loading, SkeletonLines } from "../../components/Loader/Loader";

const LOOK_EVERY_MS = 100;
const OVER_IT = '[aria-modal="true"], .dialog-overlay, .cp-overlay, .toast, .cup-menu';

const meet = (a: DOMRect, b: DOMRect): boolean => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;

/** Where the page goes now, or null while it must not be there. */
export function placeOf(box: Element): BrowserPlace | null {
  const at = box.getBoundingClientRect();
  // Something above can push the box down; the page must not go over the bottom bar.
  const within = box.closest(".content")?.getBoundingClientRect() ?? at;
  const [x, y] = [Math.max(at.left, within.left), Math.max(at.top, within.top)];
  const [width, height] = [Math.min(at.right, within.right) - x, Math.min(at.bottom, within.bottom) - y];
  if (width <= 0 || height <= 0) return null;
  for (const over of document.querySelectorAll(OVER_IT)) if (meet(over.getBoundingClientRect(), at)) return null;
  return { x, y, width, height };
}

export function LivePage({ api }: { readonly api: StudioBridge }) {
  const box = useRef<HTMLDivElement>(null);
  const [there, setThere] = useState(false);
  /** Something of Studio's lies over it: the page is not on its way, so nothing says it is. */
  const [covered, setCovered] = useState(false);
  useEffect(() => {
    const bridge = api.browser;
    const el = box.current;
    if (bridge === undefined || el === null) return undefined;
    let last: string | undefined;
    const send = (place: BrowserPlace | null): void => {
      const now = JSON.stringify(place);
      if (now === last) return;
      last = now;
      setCovered(place === null);
      // The answer comes through `onShown` too; a call that failed is made again at the next look.
      bridge.place(place).then(
        (shown) => last === now && setThere(shown),
        () => last === now && (last = undefined),
      );
    };
    const look = (): void => send(placeOf(el));
    const off = bridge.onShown(setThere);
    look();
    // The box can move without changing its size, and a dialog can open anywhere, which no single event says.
    const timer = setInterval(look, LOOK_EVERY_MS);
    window.addEventListener("resize", look);
    return () => {
      clearInterval(timer);
      window.removeEventListener("resize", look);
      off();
      void bridge.place(null).catch(() => undefined);
    };
  }, [api]);
  return (
    <div ref={box} className="browser-live" data-testid="browser-live" data-there={there ? "" : undefined}>
      {there || covered ? null : (
        <Loading text="Opening the page…">
          <SkeletonLines count={3} />
        </Loading>
      )}
    </div>
  );
}
