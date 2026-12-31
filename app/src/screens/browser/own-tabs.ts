// The owner's own tabs as the window knows them (D263). The main process has them; this is the one copy the sidebar, the row and the
// page all read, so they can't disagree. Nothing here goes to the kernel: no address, title or number of tabs.
import { useSyncExternalStore } from "react";
import type { OwnTab, OwnTabReason, OwnTabsAction, OwnTabsState, SearchEngine, StudioBridge } from "../../api/contract";
import { WORDS } from "../../platform/words";

const NONE: OwnTabsState = Object.freeze({ tabs: [], open: null, keyboard: false });

interface Copy {
  now: OwnTabsState;
  readonly subscribe: (listener: () => void) => () => void;
}
const copies = new WeakMap<StudioBridge, Copy>();

function copyOf(api: StudioBridge): Copy {
  const known = copies.get(api);
  if (known !== undefined) return known;
  const listeners = new Set<() => void>();
  let off: (() => void) | undefined;
  const take = (state: OwnTabsState): void => {
    copy.now = state;
    for (const listener of [...listeners]) listener();
  };
  const copy: Copy = {
    now: NONE,
    subscribe: (listener) => {
      listeners.add(listener);
      if (off === undefined && api.ownTabs !== undefined) {
        let told = false;
        off = api.ownTabs.onState((state) => {
          told = true;
          take(state);
        });
        // What was told meanwhile is newer than this answer.
        api.ownTabs.get().then(
          (state) => void (told || take(state)),
          () => undefined,
        );
      }
      return () => {
        listeners.delete(listener);
        if (listeners.size > 0) return;
        off?.();
        off = undefined;
      };
    },
  };
  copies.set(api, copy);
  return copy;
}

export function useOwnTabs(api: StudioBridge): OwnTabsState {
  const copy = copyOf(api);
  return useSyncExternalStore(copy.subscribe, () => copy.now);
}

/** Tells of every new state of the tabs, until the answer is called. */
export function watchOwnTabs(api: StudioBridge, listener: (state: OwnTabsState) => void): () => void {
  const copy = copyOf(api);
  return copy.subscribe(() => listener(copy.now));
}

/** The tab the owner has open, or undefined while Wright's is. */
export function useOpenTab(api: StudioBridge): OwnTab | undefined {
  const { tabs, open } = useOwnTabs(api);
  return tabs.find((tab) => tab.id === open);
}

export const act = (api: StudioBridge, action: OwnTabsAction): void => void api.ownTabs?.act(action).catch(() => undefined);

/** Wright's tab, on the Browser screen. */
export function goToWright(api: StudioBridge): void {
  act(api, { do: "wright" });
  window.location.hash = "#/browser";
}

/**
 * The site first and without `https://`; anything else keeps what it starts with, so `http://` can be seen. Of a very long site the end
 * is kept, because the end says whose it is.
 */
export const shownAddress = (address: string): string =>
  address
    .replace(/^https:\/\//, "")
    .replace(/^([^/?#]+)\/$/, "$1")
    .replace(/^(http:\/\/)?([^/?#]{61,})/, (_all, start: string | undefined, site: string) => `${start ?? ""}…${site.slice(-50)}`);
export function siteOf(address: string): string {
  try {
    return new URL(address).hostname.replace(/^www\./, "");
  } catch {
    return "";
  }
}
export const tabName = (tab: OwnTab): string => tab.title || siteOf(tab.address) || (tab.empty === true ? "New window" : "New tab");

export const ENGINE_NAMES: Readonly<Record<SearchEngine, string>> = { duckduckgo: "DuckDuckGo", google: "Google", bing: "Bing", brave: "Brave", ecosia: "Ecosia" };

const SENTENCES: Readonly<Record<OwnTabReason, readonly [title: string, more: string]>> = {
  "not-web": ["This isn't a web address", "Studio opens addresses that start with https:// or http://."],
  "private-address": [`This address is on your ${WORDS.computer} or your own network`, "Studio doesn't open those, so that no web page can reach them through it."],
  "site-password": ["This address has a name and password in it", "Type it without them."],
  "not-found": ["This site wasn't found", "Check the address for a typing mistake, and that you are online."],
  "bad-certificate": ["This site couldn't prove who it is", "Someone could be reading along or pretending to be it, so Studio didn't open it."],
  "could-not-load": ["This page couldn't be loaded", "Check that you are online, then try again."],
  stopped: ["You stopped this page", "It hadn't come up yet."],
  crashed: ["This page stopped working", "Your other tabs are not affected."],
  download: ["Studio can't download files yet", "Open the page in your other browser for that."],
  "not-a-page": ["Studio can't show PDF files yet", "Open the address in your other browser for that."],
  "outside-app": ["The page wanted to open another app", "Studio doesn't let pages do that."],
  // Its line says where the window leads instead.
  window: ["This page wants to open a window", "Studio opens it only if you say so."],
  "no-other-browser": ["Your own browser didn't open", "Copy the address and open it there yourself."],
  "empty-window": ["Studio doesn't show this window", "It has no web address. The page that opened it may be writing in it itself, and Studio shows only pages that come from the web."],
  // Its title names the address, below.
  "local-link": [`This page tried to open an address on your ${WORDS.computer}`, "Studio doesn't let pages do that. To open it, type the address yourself."],
  "not-local": [`This address is on your ${WORDS.computer} or your own network`, `Studio opens pages from your ${WORDS.computer} by the names localhost, 127.0.0.1 and [::1], and none from other devices.`],
  "studio-address": ["This address belongs to Studio", "Studio never opens its own addresses in a tab, so that no page can reach them."],
  "studio-unsure": ["Studio can't open this now", `Studio can't tell right now which addresses on your ${WORDS.computer} are its own, so it opens none of them. Try again in a moment.`],
  "no-answer": ["Nothing answers at this address", "The program behind it may not be running. Start it, then try again."],
  "too-many-tabs": ["Studio keeps up to 30 tabs open", "Close one first."],
};
export function troubleText({ reason, site }: Pick<NonNullable<OwnTab["trouble"]>, "reason" | "site">): readonly [title: string, more: string] {
  const [title, more] = SENTENCES[reason];
  return reason === "local-link" && site !== undefined ? [`This page tried to open ${site} on your ${WORDS.computer}`, more] : [title, more];
}
