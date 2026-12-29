// The bottom bar's sign that a task works in Studio's browser, on every screen, with its Stop (D230). Nothing while none does.
import type { StudioBridge } from "../../api/contract";
import { Glyph } from "../../components/Glyph";
import { GLOBE } from "../../components/icons/globe";
import { openBrowser, usePageDefault } from "./page-view";
import { QuitCard } from "./QuitCard";
import { stopTask, useBrowserNow, useSaidOnce, useStopping } from "./task";
import "./browser.css";

export function DockSign({ api }: { readonly api: StudioBridge }) {
  const now = useBrowserNow(api);
  const said = useSaidOnce(now);
  const { running, name } = now;
  usePageDefault(api, now.known, running?.id);
  const stopping = useStopping(running?.id);
  return (
    <>
      <span className="vh" role="status" data-testid="browser-said">
        {said}
      </span>
      <QuitCard api={api} name={name} />
      {running === undefined ? null : (
        <div className="dock-group dock-browser" role="group" aria-label="Studio's browser">
          <button type="button" className="dock-browser-open" onClick={() => openBrowser(api, running.id)}>
            <Glyph className="dock-glyph">{GLOBE}</Glyph>
            <span>{name} is using the browser</span>
          </button>
          <button type="button" className="dock-browser-stop" aria-label="Stop the browser task" aria-disabled={stopping ? true : undefined} onClick={() => void stopTask(api, running.id)}>
            {stopping ? "Stopping…" : "Stop"}
          </button>
        </div>
      )}
    </>
  );
}
