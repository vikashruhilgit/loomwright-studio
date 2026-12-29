// The place of a running task's page on the Browser screen (D230): from the row to the window's edges. This draws an empty box and
// tells the main process where it is. The page itself lies below the window's own drawing and shows through the box, so a dialog,
// a menu or a message lies over it like over anything else.
import { useEffect, useRef, useState } from "react";
import type { StudioBridge, WindowPlace } from "../../api/contract";
import { Loading, SkeletonLines } from "../../components/Loader/Loader";
import { placeOf } from "./OwnPage";
import { setOnScreen } from "./page-view";

const LOOK_EVERY_MS = 100;

export function LivePage({ api }: { readonly api: StudioBridge }) {
  const box = useRef<HTMLDivElement>(null);
  const [there, setThere] = useState(false);
  useEffect(() => {
    const bridge = api.browser;
    const el = box.current;
    if (bridge === undefined || el === null) return undefined;
    let last: string | undefined;
    const send = (place: WindowPlace | null): void => {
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
    const off = bridge.onShown((address) => {
      setThere(address !== null);
      setOnScreen(address);
    });
    look();
    // The box can move without changing its size, which no single event says.
    const timer = setInterval(look, LOOK_EVERY_MS);
    window.addEventListener("resize", look);
    return () => {
      clearInterval(timer);
      window.removeEventListener("resize", look);
      off();
      setOnScreen(null);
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
