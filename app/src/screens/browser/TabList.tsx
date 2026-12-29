// The browser's tabs, under its entry in the sidebar (D263). Wright's is always the first. The owner's own follow it once their browser
// is built.
import type { StudioBridge } from "../../api/contract";
import { WrightMark } from "../../shell/WrightFigure";
import { useBrowserNow } from "./task";

export function TabList({ api }: { readonly api: StudioBridge }) {
  const { running, name } = useBrowserNow(api);
  const label = running === undefined ? "Wright" : `${name} · reading`;
  return (
    <ul className="tab-list" aria-label="Tabs">
      <li>
        <button type="button" className="tab-entry tab-wright" aria-current="true" data-tip={label} onClick={() => (window.location.hash = "#/browser")}>
          <WrightMark />
          <span className="nav-text">{label}</span>
          {running === undefined ? null : (
            <span className="tab-dots" aria-hidden="true">
              <i />
              <i />
              <i />
            </span>
          )}
        </button>
      </li>
    </ul>
  );
}
