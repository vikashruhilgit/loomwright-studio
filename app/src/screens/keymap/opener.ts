// Where the Keyboard map was opened from, so the sidebar marks that screen while the map is open. The map is reached by `?`, by the
// palette's "Keyboard map" command or by its own link, and all three are plain hash changes, so the screen
// remembers the last hash that was not its own instead of depending on who navigated. `index.tsx` installs the
// tracker when the module is first loaded (screens are eager-imported, so before the first hash change).

import type { ScreenDefinition } from "../types";

const KEYMAP_HASH = /^#\/keymap(?![a-z0-9-])/;

/** What the sidebar marks when the window opened on the map itself (a deep link): the mockup's parent, Settings. */
export const FALLBACK_HASH = "#/settings";

let opener: string | undefined;

function remember(): void {
  const hash = window.location.hash;
  if (!KEYMAP_HASH.test(hash)) opener = hash;
}

/** Starts remembering; returns the stop. The hash the window has now counts unless it is the map's own. */
export function installOpenerTracker(): () => void {
  opener = undefined;
  if (typeof window === "undefined") return () => undefined;
  remember();
  window.addEventListener("hashchange", remember);
  return () => window.removeEventListener("hashchange", remember);
}

/** The hash the map was opened from (`""` is the default screen). */
export function openerHash(): string {
  return opener ?? FALLBACK_HASH;
}

/**
 * The id of the screen the map was opened from, which the sidebar marks while the map is open (the mockup's
 * `navHTML` marks the map's parent). The same `#/<id>` reading as `screenForHash` in `App.tsx`, which is not
 * imported here (it would make an import cycle); a hash that names no screen is the default screen, `DEFAULT_SCREEN`
 * there, which is `chat`. A deep link onto the map opens on `FALLBACK_HASH`, so Settings.
 */
export function openerScreenId(): string {
  return /^#\/([a-z][a-z0-9-]*)/.exec(openerHash())?.[1] ?? "chat";
}

/**
 * The screen the map was opened from, as the window shows it: `screenForHash` in `App.tsx` shows the default
 * screen, Chat, for a hash that names no screen, so that is the one returned too. The sidebar marks it.
 */
export function openerScreen(screens: readonly ScreenDefinition[]): ScreenDefinition | undefined {
  const id = openerScreenId();
  return screens.find((s) => s.id === id || s.formerly?.includes(id) === true) ?? screens.find((s) => s.id === "chat");
}
