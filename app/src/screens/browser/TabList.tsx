// The browser's tabs, under its entry in the sidebar (D263). Wright's is always the first and can't be moved, and its mark stands only
// there. Then the owner's own, with a site's name as plain text on one line, and a new one.
import type { KeyboardEvent } from "react";
import type { OwnTab, StudioBridge } from "../../api/contract";
import { Glyph } from "../../components/Glyph";
import { GLOBE } from "../../components/icons/globe";
import { showKeys } from "../../platform/keys";
import { WrightMark } from "../../shell/WrightFigure";
import { act, goToWright, tabName, useOwnTabs } from "./own-tabs";
import { LOCK, pressKept, useKeptTabs } from "./kept-tabs";
import { useBrowserNow } from "./task";

/** ↑ and ↓ move through the list, whatever each entry is. */
function moveOn(event: KeyboardEvent<HTMLUListElement>): void {
  if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
  const entries = [...event.currentTarget.querySelectorAll<HTMLElement>(".tab-entry")];
  const at = entries.indexOf(document.activeElement as HTMLElement);
  const next = entries[at + (event.key === "ArrowDown" ? 1 : -1)];
  if (at === -1 || next === undefined) return;
  event.preventDefault();
  next.focus();
}

function OwnEntry({ api, tab, open }: { readonly api: StudioBridge; readonly tab: OwnTab; readonly open: boolean }) {
  const name = tabName(tab);
  const letter = [...name][0]?.toUpperCase() ?? "";
  const close = (): void => act(api, { do: "close", tab: tab.id });
  return (
    <li className="own-tab" data-open={open ? "" : undefined}>
      <button
        type="button"
        className="tab-entry"
        aria-current={open ? "true" : undefined}
        data-tip={name}
        title={name}
        onClick={() => act(api, { do: "pick", tab: tab.id })}
        onAuxClick={(event) => event.button === 1 && close()}
        onKeyDown={(event) => {
          if (event.key !== "Delete" && event.key !== "Backspace") return;
          event.preventDefault();
          // The next entry gets the focus, or the one before; there is always Wright's and "New tab".
          const at = event.currentTarget.closest("li");
          (at?.nextElementSibling ?? at?.previousElementSibling)?.querySelector<HTMLElement>(".tab-entry")?.focus();
          close();
        }}
      >
        {tab.page || tab.address !== "" ? (
          <span className="tab-letter" aria-hidden="true">
            {letter}
          </span>
        ) : (
          <Glyph className="tab-glyph">{GLOBE}</Glyph>
        )}
        <span className="nav-text">{name}</span>
        {tab.kept === true ? (
          <>
            <span className="vh">, locks</span>
            <Glyph className="tab-lock">{LOCK}</Glyph>
          </>
        ) : null}
      </button>
      <button type="button" className="tab-close" aria-label={`Close ${name}`} tabIndex={-1} onClick={close}>
        <Glyph className="tab-close-glyph">
          <path d="M18 6 6 18M6 6l12 12" />
        </Glyph>
      </button>
    </li>
  );
}

const lockedTabs = (n: number): string => (n === 1 ? "1 locked tab" : `${n} locked tabs`);

export function TabList({ api }: { readonly api: StudioBridge }) {
  const { running, name } = useBrowserNow(api);
  const { tabs, open } = useOwnTabs(api);
  const { locked, waiting } = useKeptTabs(api);
  const label = running === undefined ? "Wright" : `${name} · reading`;
  return (
    <ul className="tab-list" aria-label="Tabs" onKeyDown={moveOn}>
      <li>
        <button type="button" className="tab-entry tab-wright" aria-current={open === null ? "true" : undefined} data-tip={label} onClick={() => goToWright(api)}>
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
      {tabs.map((tab) => (
        <OwnEntry key={tab.id} api={api} tab={tab} open={tab.id === open} />
      ))}
      {locked && waiting > 0 ? (
        <li>
          <button type="button" className="tab-entry tab-locked" data-tip={`${lockedTabs(waiting)}. Unlock`} onClick={() => void pressKept(api, { do: "unlock" })}>
            <Glyph className="tab-glyph">{LOCK}</Glyph>
            <span className="nav-text">{lockedTabs(waiting)}</span>
            <span className="tab-unlock">Unlock</span>
          </button>
        </li>
      ) : null}
      {api.ownTabs === undefined ? null : (
        <li>
          <button type="button" className="tab-entry tab-new" data-tip="New tab" onClick={() => act(api, { do: "new" })}>
            <Glyph className="tab-glyph">
              <path d="M12 5v14M5 12h14" />
            </Glyph>
            <span className="nav-text">New tab</span>
            <span className="nav-key" aria-hidden="true">
              {showKeys("⌘T")}
            </span>
          </button>
        </li>
      )}
    </ul>
  );
}
