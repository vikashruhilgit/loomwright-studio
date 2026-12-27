// Where Studio's browser joins the app (D230): the main process makes one and ends it on quit. Making it starts nothing.
import type { StudioBrowser } from "./browser";
import { createStudioBrowser } from "./browser";
import { BROWSER_TEST_HANDLE, browserTestSeam } from "./test-seam";
import { refuseEverySite } from "./types";
import type { SiteCheck } from "./types";

/** THE place for step 3's site rules: replace this one value. Until then no site opens. */
export const SITE_CHECK: SiteCheck = refuseEverySite;

export function setUpBrowser(env: Readonly<Record<string, string | undefined>>, isPackaged: boolean): StudioBrowser {
  const seam = browserTestSeam(env, isPackaged);
  if (seam === undefined) return createStudioBrowser({ siteCheck: SITE_CHECK });
  const browser = createStudioBrowser({ ...seam, siteCheck: seam.siteCheck ?? SITE_CHECK });
  (globalThis as Record<string, unknown>)[BROWSER_TEST_HANDLE] = browser;
  return browser;
}
