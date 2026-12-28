// Settings, This Mac (D230): where a browser task starts, in the background or in Studio's window. It changes only what the owner
// sees. Not drawn where this Studio can't show the page.
import { useEffect, useId, useState } from "react";
import type { BrowserTaskPlace, StudioBridge } from "../../api/contract";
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
  const { prefs, failures, change } = preferences;
  if (!can || prefs === undefined) return null;
  const failure = failures.browser;
  return (
    <section className="settings-blk" aria-labelledby="settings-h-browser" data-testid={IDS.browser}>
      <div className="settings-sech">
        <h2 className="settings-label" id="settings-h-browser">
          Browser
        </h2>
      </div>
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
    </section>
  );
}
