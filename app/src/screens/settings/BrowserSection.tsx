// Settings, This Mac: where the words go that the owner types in their own tabs (D263), and where a browser task starts, in the
// background or in Studio's window (D230). The second changes only what the owner sees. Each is drawn only where this Studio has it.
import { useEffect, useId, useState } from "react";
import { SEARCH_ENGINES } from "../../api/contract";
import type { AppPreferences, BrowserTaskPlace, StudioBridge } from "../../api/contract";
import { ENGINE_NAMES } from "../browser/own-tabs";
import type { Preferences } from "./useSettings";
import { SETTINGS_TEST_IDS as IDS } from "./model";

const PLACES: readonly { readonly place: BrowserTaskPlace; readonly title: string; readonly text: string }[] = [
  { place: "background", title: "In the background", text: "Carry on with your work. Open it whenever you like." },
  { place: "window", title: "In Studio's window", text: "See each page as it goes." },
];

export function BrowserSection({ api, preferences }: { readonly api: StudioBridge; readonly preferences: Preferences }) {
  const id = useId();
  const [can, setCan] = useState(false);
  useEffect(() => {
    let over = false;
    api.browser?.can().then(
      (yes) => !over && setCan(yes),
      () => undefined,
    );
    return () => {
      over = true;
    };
  }, [api]);
  const { prefs, failures, change, busy } = preferences;
  const own = api.ownTabs !== undefined;
  if (!(can || own) || prefs === undefined) return null;
  return (
    <section className="settings-blk" aria-labelledby="settings-h-browser" data-testid={IDS.browser}>
      <div className="settings-sech">
        <h2 className="settings-label" id="settings-h-browser">
          Browser
        </h2>
      </div>
      {own ? (
        <ul className="settings-box" aria-label="Browser">
          <li>
            <span className="settings-ttext">
              <b id={`${id}-search`}>Search engine</b>
              <span className="settings-cap" id={`${id}-search-text`}>
                Words you type in your own tabs go here.
              </span>
              {failures.search === undefined ? null : (
                <span className="settings-cap" data-tone="danger" role="alert">
                  {failures.search.text}
                </span>
              )}
            </span>
            <span className="settings-chips" role="group" aria-labelledby={`${id}-search`} aria-describedby={`${id}-search-text`}>
              {SEARCH_ENGINES.map((engine) => (
                <button key={engine} type="button" className="settings-chip" aria-pressed={(prefs.searchEngine ?? SEARCH_ENGINES[0]) === engine} aria-busy={busy.has("search") ? "true" : undefined} onClick={() => void change("search", { searchEngine: engine })}>
                  {ENGINE_NAMES[engine]}
                </button>
              ))}
            </span>
          </li>
        </ul>
      ) : null}
      {can ? <Start id={id} prefs={prefs} preferences={preferences} /> : null}
    </section>
  );
}

function Start({ id, prefs, preferences: { failures, change } }: { readonly id: string; readonly prefs: AppPreferences; readonly preferences: Preferences }) {
  const failure = failures.browser;
  return (
    <>
      <fieldset className="settings-box settings-browser" aria-describedby={`${id}-note`}>
        <legend>Where a task starts</legend>
        {PLACES.map(({ place, title, text }) => (
          <label key={place}>
            <input type="radio" name={id} value={place} checked={(prefs.browserTasks ?? "background") === place} onChange={() => void change("browser", { browserTasks: place })} aria-labelledby={`${id}-${place}`} aria-describedby={`${id}-${place}-text`} />
            <b id={`${id}-${place}`}>{title}</b>
            <span id={`${id}-${place}-text`}>{text}</span>
          </label>
        ))}
      </fieldset>
      {failure === undefined ? null : (
        <p className="settings-notice" data-tone="danger" role="alert">
          {failure.text}
        </p>
      )}
      <p className="settings-cap" id={`${id}-note`}>
        This changes only what you see. What Wright and the crew may open, and what they must ask you, stays the same.
      </p>
    </>
  );
}
