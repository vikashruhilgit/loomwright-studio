// "A browser task is still working" (D230, D263): what the owner is asked when they quit Studio while one is. The main process
// holds the quit until one of the three buttons is pressed.
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { StudioBridge } from "../../api/contract";
import { Button } from "../../components/Button/Button";
import "../../components/Dialog/Dialog.css";
import { useModalFocus } from "../../components/Dialog/useModalFocus";

export function QuitCard({ api, name }: { readonly api: StudioBridge; readonly name: string }) {
  const [asked, setAsked] = useState(false);
  const panel = useRef<HTMLDivElement>(null);
  const quit = api.quit;
  useEffect(() => {
    if (quit === undefined) return undefined;
    const off = quit.onAsked(() => setAsked(true));
    // Quit pressed with no window open: this one opened for the question.
    quit.waits().then(
      (waits) => waits && setAsked(true),
      () => undefined,
    );
    return off;
  }, [quit]);
  const answer = (how: "close" | "quit" | "cancel"): void => {
    setAsked(false);
    void quit?.answer(how).catch(() => undefined);
  };
  useModalFocus(panel, asked, () => answer("cancel"));
  if (!asked) return null;
  return createPortal(
    <div className="dialog-overlay" data-state="open">
      <div ref={panel} className="dialog-panel" data-wide="true" role="alertdialog" aria-modal="true" aria-labelledby="quit-title" aria-describedby="quit-text" tabIndex={-1} data-testid="quit-card">
        <h2 className="dialog-title" id="quit-title">
          A browser task is still working
        </h2>
        <p className="dialog-description" id="quit-text">
          If you quit, {name} stops and you get no answer. You can start it again later, from the beginning. To let it carry on, close the window instead.
        </p>
        <div className="dialog-actions quit-actions">
          <Button variant="primary" onClick={() => answer("close")}>
            Close the window
          </Button>
          <Button onClick={() => answer("quit")}>Quit anyway</Button>
          <Button onClick={() => answer("cancel")}>Cancel</Button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
