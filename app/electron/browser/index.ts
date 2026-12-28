// Where Studio's browser joins the app (D230): the main process makes one and ends it on quit. Making it starts nothing.
import type { StudioBrowser } from "./browser";
import { createStudioBrowser } from "./browser";
import { createVet, systemLookup } from "./addresses";
import { createRobotsReader } from "./robots-read";
import { createSiteRules } from "./site-rules";
import { BROWSER_TEST_HANDLE, browserTestSeam } from "./test-seam";

export function setUpBrowser(env: Readonly<Record<string, string | undefined>>, isPackaged: boolean): StudioBrowser {
  const seam = browserTestSeam(env, isPackaged);
  // The site rules are part of the browser: whoever holds it can only ask it to open, and it asks them first.
  const siteCheck = createSiteRules(createRobotsReader(createVet(seam?.lookup ?? systemLookup, seam?.testPort)));
  if (seam === undefined) return createStudioBrowser({ siteCheck });
  const browser = createStudioBrowser({ ...seam, siteCheck: seam.siteCheck ?? siteCheck });
  (globalThis as Record<string, unknown>)[BROWSER_TEST_HANDLE] = browser;
  return browser;
}
