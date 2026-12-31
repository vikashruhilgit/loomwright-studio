// Where Studio's browsers join the app (D230): the main process makes them and ends them on quit. Making them starts nothing.
import { app } from "electron";
import { existsSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Vault } from "../approval-phrase";
import { createWalletHelper, walletProgram } from "../wallet/helper";
import type { WalletHelper } from "../wallet/helper";
import { createSavedLogins } from "../wallet/logins";
import type { SavedLogins } from "../wallet/logins";
import type { StudioBrowser, StudioBrowserOptions } from "./browser";
import { PARTITION, createStudioBrowser } from "./browser";
import { createVet, systemLookup } from "./addresses";
import { createCookieJar } from "./cookie-jar";
import { PROVEN_ON } from "./hands-off";
import { createNeverAsk } from "./never-ask";
import { createOwnerBrowser } from "./owner-browser";
import type { OwnerBrowser, OwnerBrowserOptions } from "./owner-browser";
import type { KernelWhere } from "../kernel-place";
import { allStudiosPorts } from "./local-pages";
import { createRobotsReader } from "./robots-read";
import { createSignedInSites } from "./signed-in";
import type { SignedInSites } from "./signed-in";
import { createSiteRules } from "./site-rules";
import { BROWSER_TEST_HANDLE, OWN_TABS_TEST_HANDLE, SIGNED_IN_TEST_HANDLE, browserTestSeam } from "./test-seam";
import type { BrowserSeam } from "./test-seam";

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

/** Pages of this computer in the owner's tabs (D329, D331). In the installed app not on Windows, where the kernel's ports aren't all known. */
export const mayOpenLocalPages = (isPackaged: boolean, platform: NodeJS.Platform): boolean => !isPackaged || platform !== "win32";

/** Off in the installed app until the attack review of kept tabs has nothing serious open. The wallet's helper is the Mac's alone. */
export const mayKeepSignIns = (isPackaged: boolean, platform: NodeJS.Platform): boolean => !isPackaged && platform !== "win32";

/** The owner's tabs. Nothing starts until the owner opens an address. No one else gets hold of it. `signedIn` says which of them are kept. */
export function setUpOwnerBrowser(env: Readonly<Record<string, string | undefined>>, isPackaged: boolean, given: Pick<OwnerBrowserOptions, "window" | "tell" | "menu" | "search" | "outside" | "findBox" | "leave">, signedIn: () => SignedInSites | undefined, kernel: () => Promise<KernelWhere>): OwnerBrowser {
  const seam = browserTestSeam(env, isPackaged);
  const options: OwnerBrowserOptions = { ...given, ...(mayOpenLocalPages(isPackaged, process.platform) ? { studiosPorts: allStudiosPorts(kernel) } : {}), storeFor: (address, opener) => signedIn()?.storeFor(address, opener) ?? "own", mayFollow: (from, to, byLink) => signedIn()?.mayFollow(from, to, byLink) ?? false, used: () => signedIn()?.used(), gaveUp: () => signedIn()?.renew(), ...(mayKeepSignIns(isPackaged, process.platform) ? { mayAsk: async (address: string) => (await signedIn()?.mayAsk(address)) === true, mayRead: async (address: string) => (await signedIn()?.mayRead(address)) === true, wantsLogin: (login: { readonly site: string; readonly username: string }) => signedIn()?.wantsLogin(login) === true, hasLogin: (address: string) => signedIn()?.hasLogin(address) === true } : {}) };
  const tabs = createOwnerBrowser(seam === undefined ? options : { ...options, lookup: seam.lookup, testPort: seam.testPort });
  if (seam !== undefined) (globalThis as Record<string, unknown>)[OWN_TABS_TEST_HANDLE] = tabs;
  return tabs;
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

export { keptTabsAct, keptTabsAction, keptTabsState } from "./kept-tabs-link";

/** The one helper for everything that is locked away. Two would ask the owner two things at once. */
export function setUpWallet(env: Readonly<Record<string, string | undefined>>, isPackaged: boolean): WalletHelper {
  const seam = browserTestSeam(env, isPackaged);
  return createWalletHelper({
    program: seam?.wallet?.program ?? walletProgram(isPackaged, process.resourcesPath, app.getAppPath()),
    // A development build has a folder of its own: it runs a helper that a session may have changed.
    folder: join(app.getPath("userData"), isPackaged ? "wallet" : "wallet-development"),
    ...(seam?.wallet === undefined ? {} : { env: { PATH: env.PATH } }),
  });
}

/** The owner's saved usernames and passwords (D316). Opened, locked, and on and off with the kept sign-ins (D328). */
export const setUpSavedLogins = (isPackaged: boolean, wallet: WalletHelper): SavedLogins => createSavedLogins({ wallet, on: mayKeepSignIns(isPackaged, process.platform), idleMs: null });

/** The sites the owner stays signed in to, and their lock. Call it once the app is ready, before any page is opened. */
export function setUpSignedIn(env: Readonly<Record<string, string | undefined>>, isPackaged: boolean, publicBrowser: StudioBrowser, tabs: OwnerBrowser, wallet: WalletHelper, vault: Vault, logins: SavedLogins): SignedInSites {
  const seam = browserTestSeam(env, isPackaged);
  const sites = createSignedInSites({
    tabs,
    jars: { own: createCookieJar(() => tabs.session("own")), kept: createCookieJar(() => tabs.session("kept")) },
    on: mayKeepSignIns(isPackaged, process.platform),
    never: createNeverAsk(join(app.getPath("userData"), isPackaged ? "never-ask" : "never-ask-development"), vault),
    publicBrowser: clearedFully(publicBrowser),
    wallet,
    logins,
    ...(seam?.wallet?.idleMs === undefined ? {} : { idleMs: seam.wallet.idleMs }),
  });
  app.on("child-process-gone", (_event, gone) => {
    if (gone.serviceName === "network.mojom.NetworkService") sites.lost();
  });
  if (seam !== undefined) (globalThis as Record<string, unknown>)[SIGNED_IN_TEST_HANDLE] = sites;
  return sites;
}
