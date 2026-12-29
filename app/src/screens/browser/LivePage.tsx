// The place of a running task's page on the Browser screen (D230): from the row to the window's edges. This draws an empty box and
// tells the main process where it is. The page itself lies below the window's own drawing and shows through the box, so a dialog,
// a menu or a message lies over it like over anything else.
import { useEffect, useRef, useState } from "react";
import type { BrowserPlace, StudioBridge } from "../../api/contract";
import { Loading, SkeletonLines } from "../../components/Loader/Loader";

const LOOK_EVERY_MS = 100;

/** Where the page goes now, or null while there is no room for it. */
export function placeOf(box: Element): BrowserPlace | null {
  const at = box.getBoundingClientRect();
  // Something above can push the box down; the page must not go over the bottom bar.
  const within = box.closest(".content")?.getBoundingClientRect() ?? at;
  const [x, y] = [Math.max(at.left, within.left), Math.max(at.top, within.top)];
  const [width, height] = [Math.min(at.right, within.right) - x, Math.min(at.bottom, within.bottom) - y];
  return width > 0 && height > 0 ? { x, y, width, height } : null;
}

export function LivePage({ api }: { readonly api: StudioBridge }) {
  const box = useRef<HTMLDivElement>(null);
  const [there, setThere] = useState(false);
  useEffect(() => {
    const bridge = api.browser;
    const el = box.current;
    if (bridge === undefined || el === null) return undefined;
    let last: string | undefined;
    const send = (place: BrowserPlace | null): void => {
      const now = JSON.stringify(place);
      if (now === last) return;
      last = now;
      // The answer comes through `onShown` too; a call that failed is made again at the next look.
      bridge.place(place).then(
        (shown) => last === now && setThere(shown),
        () => last === now && (last = undefined),
      );
    };
    const look = (): void => send(placeOf(el));
    const off = bridge.onShown(setThere);
    look();
    // The box can move without changing its size, which no single event says.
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
      {there ? null : (
        <Loading text="Opening the page…">
          <SkeletonLines count={3} />
        </Loading>
      )}
    </div>
  );
}
