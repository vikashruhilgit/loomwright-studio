// Where Studio's browsers join the app (D230): the main process makes them and ends them on quit. Making them starts nothing.
import { app, session } from "electron";
import { existsSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createWalletHelper, walletProgram } from "../wallet/helper";
import type { StudioBrowser, StudioBrowserOptions } from "./browser";
import { PARTITION, createStudioBrowser } from "./browser";
import { createVet, systemLookup } from "./addresses";
import { PROVEN_ON } from "./hands-off";
import { createOwnerBrowser } from "./owner-browser";
import type { OwnerBrowser, OwnerBrowserOptions } from "./owner-browser";
import { createRobotsReader } from "./robots-read";
import { createSignedInSites } from "./signed-in";
import type { SignedInSites } from "./signed-in";
import { createSiteRules } from "./site-rules";
import { BROWSER_TEST_HANDLE, SIGNED_IN_TEST_HANDLE, browserTestSeam } from "./test-seam";
import type { BrowserSeam } from "./test-seam";

/** No `persist:`: Chromium keeps it in memory and writes nothing. */
const SIGNED_IN_PARTITION = "studio-signed-in";

function optionsFor(seam: BrowserSeam | undefined): Omit<StudioBrowserOptions, "used"> {
  // The site rules are part of the browser: whoever holds it can only ask it to open, and it asks them first.
  const siteCheck = createSiteRules(createRobotsReader(createVet(seam?.lookup ?? systemLookup, seam?.testPort)));
  return seam === undefined ? { siteCheck } : { lookup: seam.lookup, testPort: seam.testPort, limits: seam.limits, siteCheck: seam.siteCheck ?? siteCheck };
}

/** Whether the page of a task may be in Studio's window here. */
export const mayShowPage = (env: Readonly<Record<string, string | undefined>>, isPackaged: boolean, platform: string): boolean => PROVEN_ON.includes(platform) || browserTestSeam(env, isPackaged)?.showAnywhere === true;

export function setUpBrowser(env: Readonly<Record<string, string | undefined>>, isPackaged: boolean): StudioBrowser {
  const seam = browserTestSeam(env, isPackaged);
  const browser = createStudioBrowser({ ...optionsFor(seam), used: false });
  if (seam !== undefined) (globalThis as Record<string, unknown>)[BROWSER_TEST_HANDLE] = browser;
  return browser;
}

/**
 * Whether the owner's own tabs are on (D263). In the installed app on the Mac alone: the mouse and keys in a page are tried on GitHub's
 * three systems, a whole installed Studio with them only there.
 */
export const mayHaveOwnTabs = (isPackaged: boolean, platform: NodeJS.Platform): boolean => !isPackaged || platform === "darwin";

/** The owner's tabs. Nothing starts until the owner opens an address. No one else gets hold of it. */
export function setUpOwnerBrowser(env: Readonly<Record<string, string | undefined>>, isPackaged: boolean, options: Pick<OwnerBrowserOptions, "window" | "tell" | "menu" | "search" | "leave">): OwnerBrowser {
  const seam = browserTestSeam(env, isPackaged);
  return createOwnerBrowser(seam === undefined ? options : { ...options, lookup: seam.lookup, testPort: seam.testPort });
}

/**
 * Clearing the public browser's saved store empties it, but Chromium leaves some of the old text in its files. Those can only go while
 * no store is open, so a mark asks the next start to delete the folder.
 */
function clearedFully(browser: StudioBrowser): Pick<StudioBrowser, "clearProfile"> {
  const folder = join(app.getPath("userData"), "Partitions", PARTITION.replace("persist:", ""));
  const mark = `${folder}.delete`;
  if (existsSync(mark)) {
    try {
      rmSync(folder, { recursive: true, force: true });
      rmSync(mark);
    } catch {
      // The mark stays, for the next start.
    }
  }
  return {
    clearProfile: async () => {
      try {
        if (existsSync(folder)) writeFileSync(mark, "");
      } finally {
        await browser.clearProfile();
      }
    },
  };
}

/** The sites the owner is signed in to, and their lock. Call it once the app is ready, before any page is opened. */
export function setUpSignedIn(env: Readonly<Record<string, string | undefined>>, isPackaged: boolean, publicBrowser: StudioBrowser): SignedInSites {
  const seam = browserTestSeam(env, isPackaged);
  const store = () => session.fromPartition(SIGNED_IN_PARTITION, { cache: false });
  const sites = createSignedInSites({
    browser: createStudioBrowser({ ...optionsFor(seam), partition: SIGNED_IN_PARTITION, used: true }),
    publicBrowser: clearedFully(publicBrowser),
    cookies: () => {
      const { cookies } = store();
      return { get: (filter) => cookies.get(filter), set: (cookie) => cookies.set(cookie), onChange: (listener) => void cookies.on("changed", listener) };
    },
    wallet: createWalletHelper({
      program: seam?.wallet?.program ?? walletProgram(isPackaged, process.resourcesPath, app.getAppPath()),
      // A development build has a folder of its own: it runs a helper that a session may have changed.
      folder: join(app.getPath("userData"), isPackaged ? "wallet" : "wallet-development"),
      ...(seam?.wallet === undefined ? {} : { env: { PATH: env.PATH } }),
    }),
    ...(seam?.wallet?.idleMs === undefined ? {} : { idleMs: seam.wallet.idleMs }),
  });
  // The owner's own mouse and keys in a page. What a page does itself makes no such event.
  app.on("web-contents-created", (_event, contents) => {
    // Asked first: naming the store would make it.
    if (sites.locked() || contents.session !== store()) return;
    contents.on("input-event", () => sites.used());
  });
  app.on("child-process-gone", (_event, gone) => {
    if (gone.serviceName === "network.mojom.NetworkService") sites.lost();
  });
  if (seam !== undefined) (globalThis as Record<string, unknown>)[SIGNED_IN_TEST_HANDLE] = sites;
  return sites;
}
