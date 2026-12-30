// The owner's own browser (D263): their tabs, beside Wright's browser (`browser.ts`) and apart from it. Nothing is shared but the
// check of addresses and the kind of proxy, so nothing had to be loosened for Wright.
//
// - No session knows of it. It isn't given to `kernel-link.ts`, and it never logs. Titles and addresses go to Studio's window alone.
// - Its stores are in memory: no tab or cookie outlives Studio. What is saved of a kept one is `signed-in.ts`'s.
// - Each tab has one of two stores, each with its own cookies and its own proxy: `own` for ordinary pages, `kept` for sites the owner
//   stays signed in to. A page never changes store by itself, and no link leads from `own` to `kept`.
// - A person reads here, so the site rules and the limits of Wright's browser don't apply. What stays: no address on this computer or
//   its own network, no permission but to copy after the owner's press, no download, no other app, no dialog of a page's own, no background worker.
// - The open tab's page lies above Studio's own drawing, in its rectangle only, because the owner's mouse and keys must reach it.
//   While Studio draws something over that rectangle, the page lies below it and gets no click, and under a dialog no key.
import { WebContentsView, session } from "electron";
import type { BaseWindow, Input, Session, WebContents } from "electron";
import { OWN_TAB_REASONS } from "../../src/api/contract";
import type { OwnTab, OwnTabReason, OwnTabTrouble, OwnTabsState, SearchEngine } from "../../src/api/contract";
import type { StudioWindow } from "../studio-window";
import { createVet, refuseAddress, systemLookup } from "./addresses";
import type { Lookup } from "./addresses";
import { startGuardProxy } from "./guard-proxy";
import type { GuardProxy } from "./guard-proxy";
import { placeIn } from "./place-in";
import { addressFor, isSearch } from "./typed";
import type { BrowserReason } from "./types";
import { isPacked, unasked } from "./unasked";
import { giveTo, noDragging } from "./window-mouse";

export type TabStore = "own" | "kept";
/** No `persist:`: Chromium keeps them in memory and writes nothing. */
const PARTITIONS: Readonly<Record<TabStore, string>> = { own: "studio-own-tabs", kept: "studio-kept-tabs" };
/** The owner has seen the page by then, so a press in it is meant for it. */
const SETTLED_MS = 500;
const MODIFIER = /^(?:Shift|Control|Alt|AltGraph|Meta|CapsLock|Fn|Dead)$/;
/** A page can load from places without end, so past this many Studio no longer knows them all, and says so. */
const MOST_PLACES = 5_000;
export const MOST_TABS = 30;
const LONGEST_TYPED = 8_192;
const LONGEST_TITLE = 200;
/** A new window counts as the owner's own only this soon after their click or key, and once for each. */
const OWN_PRESS_MS = 2_000;
const ABORTED = -3;
const CSP = "content-security-policy";
/** Added to every page. What it leaves out is the point: no `allow-modals`, so no page puts a dialog on the owner's screen. */
const PERMISSIONS = "permissions-policy";
/** A small window with the page's own picture would float above Studio's dialogs. */
const NO_FLOATING = "picture-in-picture=()";
const PAGE_SANDBOX = "sandbox allow-scripts allow-same-origin allow-forms allow-popups allow-downloads allow-top-navigation-by-user-activation";
/** Studio's own keys, with the key that menus use. They work while the page has the keyboard: the kill switch above all. */
const STUDIOS_KEYS = /^[1-9jkltwr,]$/;
/** Taken before the page sees them, so that no page keeps the owner from quitting, hiding or minimising. Windows has a key for the last alone. */
const LEAVING: Readonly<Record<string, Leaving>> = { q: "quit", h: "hide", m: "minimise" };
/** A held-back window's line pushes the page down, maybe under a press that was meant for the page: that press is ignored. */
const TOO_SOON_MS = 500;
/** With the menus' key, never part of typing: Studio's own, hiding, leaving and quitting, and that key alone. */
const NOT_TYPING = /^(?:[1-9jkltwr,hmq]|meta|control|shift|alt)$/;
/** How long clicks are held back after a page closed itself, and how long until that can happen again. */
const [HOLD_MS, HOLD_AGAIN_MS] = [500, 3_000];
/** The owner may be in the middle of a double click for this long after a press. */
const CLICKED_MS = 700;
/** The window hears of a change at most this often: a page can change its title and address without end. */
const TELL_EVERY_MS = 100;
const LONGEST_ADDRESS = 2_048;
const LONGEST_HOST = 253;
/** When a page loses the keyboard without the owner's doing, what they were typing must not land in Studio: it is dropped until they pause. */
const PAUSE_MS = 900;
/** Parts of Chromium that no page gets: drawing pages ahead, and the windows that hand a site files or folders to read and write. */
const NOT_FOR_PAGES = "Prerender2,DocumentPictureInPictureAPI,FencedFrames,FileSystemAccess,FileSystemAccessLocal";

export type Leaving = "quit" | "hide" | "minimise";

export interface OwnerBrowser {
  readonly state: () => OwnTabsState;
  /** What the window asks for. Anything it can't read is ignored. */
  readonly act: (raw: unknown) => void;
  /** Where the open tab's page goes, in the window's own pixels, or null; and what Studio draws over it (`PageCover`). Answers whether it is there. */
  readonly put: (place: unknown, cover: unknown) => boolean;
  /** The swipe between pages. False when no page of the owner's is on screen. */
  readonly swipe: (way: "back" | "forward") => boolean;
  /** Call it for each window of Studio. */
  readonly attend: (window: StudioWindow) => void;
  /** Ends every tab. */
  readonly stop: () => void;
  /** Ends the tabs of one store and its proxy. What sites stored there stays until its owner empties it. */
  readonly end: (store: TabStore) => void;
  /**
   * The origins that the store's pages and their frames asked for. A picture or a script from elsewhere isn't among them and can have
   * set a cookie all the same: cookies are to be listed from the session. Undefined when there were too many. Never for the window or a log.
   */
  readonly origins: (store: TabStore) => readonly string[] | undefined;
  /** The store was emptied, so its origins no longer matter. Ignored while it has a tab, which can have stored something since. */
  readonly emptied: (store: TabStore) => void;
  /** The hosts the tab was on in its present store or came through on the way there, each with its first and its last turn. Undefined when there were too many. Never for the window or a log. */
  readonly visits: (tab: number) => ReadonlyMap<string, Visit> | undefined;
  /** The store itself, with everything its pages are held to. */
  readonly session: (store: TabStore) => Session;
  /** The store's tabs with their whole addresses, in their order. `headed`: hosts that one is on its way to. Never for the window or a log. */
  readonly tabs: (store: TabStore) => readonly { readonly id: number; readonly address: string; readonly headed?: readonly string[] }[];
  /**
   * What these hosts still have to answer in this store counts no more: it is dropped, cookies and all. A request can outlive the page
   * that made it. One that is under way to another host is stopped if it is sent on to one of these.
   */
  readonly dropAnswers: (store: TabStore, theirs: (host: string) => boolean) => void;
  /** Loads the tab's address again in the other store, as a new page. */
  readonly move: (tab: number, into: TabStore) => void;
  /** Adds a tab behind the others that loads its address once the owner picks it. Its id, or undefined when there is no room. */
  readonly wait: (address: string) => number | undefined;
  /** Closes these tabs together. */
  readonly close: (tabs: readonly number[]) => void;
  /** Ends the store's tabs and begins with a new, empty store in its place, for when the old one no longer answers. No page is left that could reach the old one. */
  readonly renew: (store: TabStore) => void;
  /** The owner hears the kept page in sight, with Studio in front. */
  readonly heard: () => boolean;
}
/** Counted up in one tab when it sets out: of two visits the later one has the higher number. */
export interface Visit {
  /** It was before the address the owner typed last, so it has nothing to do with where the tab went from there. */
  readonly before?: true;
  readonly first: number;
  readonly last: number;
}

export interface OwnerBrowserOptions {
  readonly window: () => StudioWindow | undefined;
  readonly tell: (state: OwnTabsState) => void;
  /** The right-click menu in a page. */
  readonly menu: (contents: WebContents) => void;
  /** Where typed words go, asked for each search. */
  readonly search: () => SearchEngine;
  /** The owner pressed the key for it while a page had the keyboard. */
  readonly leave: (how: Leaving) => void;
  readonly lookup?: Lookup;
  readonly testPort?: (host: string) => number | undefined;
  readonly platform?: NodeJS.Platform;
  /**
   * Which store an address opens in. Without `opener` the owner typed it. Otherwise a page in a kept tab asks for a new one, and
   * `opener` is the page or the frame in it that does, as Chromium names it: a frame of another site must not pass for the page around
   * it. One that isn't named, and any page in an ordinary tab, gets an ordinary tab without a question. Missing: everything is ordinary.
   */
  readonly storeFor?: (address: string, opener?: string) => TabStore;
  /**
   * Whether a kept tab that Studio sent to `from` stays kept when it is sent on to `to` before the owner has done anything in it.
   * `byLink`: a page chose `from`, not the owner. If not, `to` loads in an ordinary tab. Missing: it stays.
   */
  readonly mayFollow?: (from: string, to: string, byLink: boolean) => boolean;
  /** The owner's own mouse or keys in a kept page. What a page does by itself isn't told. */
  readonly used?: () => void;
  /** For the tests. */
  readonly mostPlaces?: number;
}

interface Store {
  readonly name: TabStore;
  /** How often it was replaced. */
  renewed: number;
  session: Session | undefined;
  started: Promise<{ readonly store: Session; readonly proxy: GuardProxy }> | undefined;
  running: GuardProxy | undefined;
  /** Bumped when it is ended, so that a start in progress doesn't outlive that. */
  ends: number;
  readonly origins: Set<string>;
  /** Requests that aren't answered yet, with the host each goes to, and those whose answer is to be dropped. */
  readonly asked: Map<number, string>;
  readonly dropped: Set<number>;
  /** Requests under way to other hosts, with those they may not be sent on to. */
  readonly barred: Map<number, (host: string) => boolean>;
}

interface Page {
  readonly view: WebContentsView;
  readonly contents: WebContents;
  /** Its number, which is still needed when it is gone. */
  readonly id: number;
  /** Something has been loaded, so there is a page to look at. */
  there: boolean;
  /** The host it is on its way to, and why that was refused. */
  heading: string | undefined;
  refusal: BrowserReason | undefined;
  /** The last request for a page of its own, and the hosts that one was sent through. They count as visits once it arrives. */
  way: { readonly request: number; readonly hosts: string[] } | undefined;
  /** A notice was shown since the owner last pressed something in it. */
  noted: boolean;
  /** When the owner last clicked or typed in it. */
  pressed: number;
  /** The same, until that press was used for a copy. */
  copies: number;
  /** When a mouse button last went down in it. */
  clicked: number;
  /** A mouse button is down: since this page, or since the one that stood here before. */
  down: "no" | "here" | "before";
  /** It was asked about a window since the owner last pressed something in it. Apart from `noted`, so that asking hides no refusal. */
  asked: boolean;
  /** The window it wanted without a press. It goes with the page, and counts only while `trouble` says so. */
  heldBack: { readonly address: string; readonly opener: string; readonly at: number } | undefined;
}

/** Where Studio itself sent a tab. Until the owner does something in the page that came of it, whatever moves the tab on belongs to that way. */
interface Sent {
  readonly from: string;
  readonly byLink: boolean;
  /** What held for the page that stands there until this one arrives. */
  readonly before: Sent | undefined;
  /** Chromium was asked for it. */
  going: boolean;
  /** When its last page came. */
  arrived: number | undefined;
}

interface Tab {
  readonly id: number;
  store: Store;
  sent: Sent | undefined;
  visits: Map<string, Visit>;
  turn: number;
  page: Page | undefined;
  address: string;
  title: string;
  loading: boolean;
  trouble: OwnTabTrouble | undefined;
  /** Loads once the owner picks it. */
  waiting: boolean;
}

/** A site's own words, for one line of Studio's: no line breaks, nothing invisible, nothing that turns the direction of reading. */
export const oneLine = (text: string): string => [...text.replace(/[\p{C}\p{Zl}\p{Zp}\s\u115f\u1160\u2800\u3164\uffa0]+/gu, " ").trim()].slice(0, LONGEST_TITLE).join("");
/** The page's title. For a page without one Chromium gives its address, with or without the scheme: that is no title. */
export const titleIn = (title: string, address: string): string => (["", "http://", "https://"].some((scheme) => URL.parse(scheme + title)?.href === address) ? "" : title);
/** A WebSocket goes where a web address goes, so it is judged as one. */
const refuse = (address: string): BrowserReason | undefined => refuseAddress(address.replace(/^ws(s?):/i, "http$1:"));
/** The window knows a sentence for each of its own reasons. Any other is said as a page that couldn't be loaded. */
const told = (reason: BrowserReason | OwnTabReason): OwnTabReason => OWN_TAB_REASONS.find((known) => known === reason) ?? "could-not-load";
const hostOf = (address: string): string => new URL(address).hostname.replace(/^\[|\]$/g, "");

export function createOwnerBrowser({ window: studio, tell, menu, search, leave, lookup = systemLookup, testPort, platform = process.platform, storeFor = () => "own", mayFollow = () => true, used = () => undefined, mostPlaces = MOST_PLACES }: OwnerBrowserOptions): OwnerBrowser {
  const vet = createVet(lookup, testPort);
  let tabs: Tab[] = [];
  /** The open tab, or undefined for Wright's. */
  let open: number | undefined;
  let nextId = 1;
  const newStore = (name: TabStore): Store => ({ name, renewed: 0, session: undefined, started: undefined, running: undefined, ends: 0, origins: new Set(), asked: new Map(), dropped: new Set(), barred: new Map() });
  const stores: Readonly<Record<TabStore, Store>> = { own: newStore("own"), kept: newStore("kept") };
  let wanted: unknown = null;
  let covered = false;
  let shown: { readonly view: WebContentsView; readonly window: BaseWindow; covered: boolean } | undefined;
  /** Who had the keyboard last. */
  let keyboard: "page" | "studio" = "studio";
  /** The tab whose next page gets the keyboard: the owner just typed its address and has pressed nothing in Studio since. */
  let next: { readonly tab: number; readonly ofPage: boolean; arrived: boolean } | undefined;
  /** The page that had the keyboard when the window lost it. */
  let held: Page | undefined;
  /** After a page closed itself, no page takes a click for a moment: the owner may be in the middle of a double click. */
  let noClicksUntil = -Infinity;
  let droppedUntil = 0;
  let toldLast = "";
  let toldAt = 0;
  let telling: ReturnType<typeof setTimeout> | undefined;

  /** Asked with the address as the page would have it, so that one site isn't judged by two spellings. */
  function choose(address: string, opener?: string): Store {
    const url = URL.parse(address);
    return url === null ? stores.own : stores[storeFor(url.href, opener)];
  }

  const byId = (id: unknown): Tab | undefined => tabs.find((tab) => tab.id === id);
  const byContents = (contentsId: number | undefined): Tab | undefined => tabs.find((tab) => tab.page !== undefined && tab.page.id === contentsId);
  const state = (): OwnTabsState => ({
    open: open ?? null,
    keyboard: keyboard === "page",
    tabs: tabs.map(({ id, store, page, address, title, loading, trouble }): OwnTab => {
      const history = page === undefined || page.contents.isDestroyed() ? undefined : page.contents.navigationHistory;
      return { id, address: address.slice(0, LONGEST_ADDRESS), title: oneLine(title), loading, page: page?.there === true, back: history?.canGoBack() === true, forward: history?.canGoForward() === true, trouble: trouble ?? null, ...(store.name === "kept" ? { kept: true as const } : {}) };
    }),
  });
  const tellSoon = (): void => {
    telling ??= setTimeout(() => {
      telling = undefined;
      toldAt = performance.now();
      const now = state();
      const words = JSON.stringify(now);
      if (words === toldLast) return;
      toldLast = words;
      tell(now);
    }, Math.max(0, toldAt + TELL_EVERY_MS - performance.now()));
  };
  const changed = (): void => {
    settle();
    tellSoon();
  };

  // ---- the page's place ------------------------------------------------------------------------------------------------

  function takeAway(): void {
    if (shown === undefined) return;
    const { view, window } = shown;
    shown = undefined;
    if (!window.isDestroyed()) window.contentView.removeChildView(view);
    if (keyboard === "page") giveKeyboardBack(true);
  }
  /** `unasked`: the owner didn't do it, so they may be in the middle of a word. */
  function giveKeyboardBack(unasked: boolean): void {
    droppedUntil = unasked ? performance.now() + PAUSE_MS : 0;
    // Only the page's own new tab may take the keyboard after this.
    if (next?.ofPage !== true) next = undefined;
    keyboard = "studio";
    held = undefined;
    tellSoon();
    const window = studio();
    // Giving a part of the window the keyboard would bring the whole window before the app the owner is in.
    if (window !== undefined && !window.isDestroyed() && window.isFocused()) window.webContents.focus();
  }

  /** Puts the open tab's page where the window wants it, or away. Safe to call at any time. */
  function settle(): boolean {
    const window = studio();
    const tab = byId(open);
    const page = tab?.page;
    const place = wanted === null || window === undefined || window.isDestroyed() ? undefined : placeIn(wanted, window.webContents.getZoomFactor(), window.getContentBounds());
    const view = page?.there === true && !page.contents.isDestroyed() && (tab?.trouble?.instead ?? false) === false ? page.view : undefined;
    if (window === undefined || place === undefined || view === undefined) {
      takeAway();
      return false;
    }
    if (shown !== undefined && (shown.view !== view || shown.window !== window)) takeAway();
    const below = covered || performance.now() < noClicksUntil;
    if (shown?.covered !== below) {
      if (below) window.contentView.addChildView(view, 0);
      else window.contentView.addChildView(view);
      shown = { view, window, covered: below };
    }
    view.setBounds(place);
    if (!below && next?.arrived === true && next.tab === open) {
      next = undefined;
      if (window.isFocused()) page?.contents.focus();
      else held = page;
    }
    return true;
  }

  // ---- the store and its locks -----------------------------------------------------------------------------------------

  const trouble = (tab: Tab | undefined, reason: BrowserReason | OwnTabReason, instead: boolean): void => {
    if (tab === undefined) return;
    tab.trouble = { reason: told(reason), instead };
    changed();
  };
  /** A refusal that leaves the page as it is. */
  const note = (tab: Tab | undefined, reason: BrowserReason | OwnTabReason): void => trouble(tab, reason, tab?.page?.there !== true);
  /** The same for what a page did by itself: once, until the owner presses something in it. */
  const noteOfPage = (tab: Tab | undefined, reason: BrowserReason | OwnTabReason): void => {
    if (tab?.page === undefined || tab.page.noted) return;
    tab.page.noted = true;
    note(tab, reason);
  };

  /** A window without a press isn't opened: the owner is asked, once until they press something in the page. A line that stands isn't replaced. */
  function holdBack(tab: Tab, address: string, opener: string): void {
    // A longer name than any site can have would be told to the window again and again.
    if (tab.page === undefined || tab.page.asked || tab.trouble !== undefined || refuseAddress(address) !== undefined || hostOf(address).length > LONGEST_HOST) return;
    tab.page.asked = true;
    tab.page.heldBack = { address, opener, at: performance.now() };
    tab.trouble = { reason: "window", instead: false, site: new URL(address).origin };
    changed();
  }

  /**
   * The one permission a page gets: to put something on the clipboard, once for each press of the owner's in it, while it is the open tab
   * and nothing lies over it. Reading is another permission, and so are formats of a page's own. Studio isn't told what is copied, nor
   * asked again when it lands.
   */
  function mayCopy(contents: WebContents): boolean {
    const page = tabs.find((tab) => tab.page?.contents === contents)?.page;
    if (page === undefined || shown?.view !== page.view || shown.covered || performance.now() - page.copies >= OWN_PRESS_MS) return false;
    page.copies = -Infinity;
    return true;
  }

  /** Everything a store's pages are held to. No session of a store is handed out without it. */
  function lockStore({ name, renewed, origins, asked, dropped, barred }: Store): Session {
    const store = session.fromPartition(renewed === 0 ? PARTITIONS[name] : `${PARTITIONS[name]}-${renewed}`, { cache: false });
    store.setPermissionRequestHandler((contents, permission, decide, { isMainFrame }) => decide(permission === "clipboard-sanitized-write" && isMainFrame && mayCopy(contents)));
    store.setPermissionCheckHandler(() => false);
    store.setDevicePermissionHandler(() => false);
    store.setSpellCheckerEnabled(false);
    store.on("will-download", (event, _item, contents) => {
      event.preventDefault();
      noteOfPage(tabs.find((tab) => tab.page !== undefined && tab.page.contents === contents), "download");
    });
    store.webRequest.onBeforeRequest((details, answer) => {
      const tab = byContents(details.webContentsId);
      if (details.resourceType !== "mainFrame") {
        const web = !/^(data|blob):/i.test(details.url);
        const cancel = web && refuse(details.url) !== undefined;
        // A page can sit in an `<object>` as well.
        if (web && !cancel && (details.resourceType === "subFrame" || details.resourceType === "object")) seen(origins, details.url);
        return answer({ cancel });
      }
      const page = tab?.page;
      if (page === undefined) return answer({ cancel: true });
      page.refusal = refuse(details.url);
      page.heading = page.refusal === undefined ? hostOf(details.url) : undefined;
      if (page.heading === undefined) return answer({ cancel: true });
      const { hostname, port, protocol } = new URL(details.url);
      if (page.way !== undefined && page.way.request === details.id) page.way.hosts.push(hostname);
      else page.way = { request: details.id, hosts: [hostname] };
      // The proxy judges it again when it connects. Here only so that the owner is told why.
      void vet(hostname, Number(port || (protocol === "https:" ? 443 : 80))).then((judged) => {
        if (!judged.ok) page.refusal = judged.reason;
        else if (tab?.page === page) seen(origins, details.url);
        answer({ cancel: !judged.ok });
      });
    });
    store.webRequest.onBeforeSendHeaders((details, answer) => {
      if (unasked(details.requestHeaders) !== undefined) return answer({ cancel: true });
      const host = hostOf(details.url);
      const cancel = barred.get(details.id)?.(host) === true;
      if (!cancel) asked.set(details.id, host);
      answer({ cancel });
    });
    const over = ({ id }: { readonly id: number }): void => {
      asked.delete(id);
      dropped.delete(id);
      barred.delete(id);
    };
    store.webRequest.onCompleted(over);
    store.webRequest.onErrorOccurred(over);
    store.webRequest.onHeadersReceived((details, answer) => {
      if (dropped.has(details.id)) return answer({ cancel: true });
      if (details.resourceType !== "mainFrame" && details.resourceType !== "subFrame" && details.resourceType !== "object") return answer({});
      const headers = Object.entries(details.responseHeaders ?? {});
      const valuesOf = (header: string): string[] => headers.filter(([name]) => name.toLowerCase() === header).flatMap(([, values]) => values);
      if (isPacked(valuesOf("content-type"))) return answer({ cancel: true });
      // Electron would open it in Chromium's own viewer.
      if (valuesOf("content-type").some((value) => /^\s*application\/(?:x-)?pdf\b/i.test(value))) {
        const page = details.resourceType === "mainFrame" ? byContents(details.webContentsId)?.page : undefined;
        if (page !== undefined) page.refusal = "not-a-page";
        return answer({ cancel: true });
      }
      if (details.resourceType !== "mainFrame") return answer({});
      const others = headers.filter(([name]) => name.toLowerCase() !== CSP && name.toLowerCase() !== PERMISSIONS);
      // The site's own permissions are left out: a broken line of the site's could take Studio's with it, and Studio itself says which one a page gets.
      answer({ responseHeaders: { ...Object.fromEntries(others), [CSP]: [...valuesOf(CSP), PAGE_SANDBOX], [PERMISSIONS]: [NO_FLOATING] } });
    });
    return store;
  }

  const seen = (origins: Set<string>, address: string): void => void (origins.size <= mostPlaces && origins.add(new URL(address).origin));
  /** `turn`: when it set out, because a slow lookup can be told of late. */
  function visited(tab: Tab, host: string, turn: number): void {
    const earlier = tab.visits.get(host);
    const known = earlier === undefined || earlier.before === true ? { first: turn, last: turn } : earlier;
    if (tab.visits.has(host) || tab.visits.size <= mostPlaces) tab.visits.set(host, { first: Math.min(known.first, turn), last: Math.max(known.last, turn) });
  }

  function start(of: Store): Promise<{ readonly store: Session; readonly proxy: GuardProxy }> {
    const mine = of.ends;
    const started = (of.started ??= (async () => {
      // Once for each: a second time would hear everything twice.
      const store = (of.session ??= lockStore(of));
      const proxy = await startGuardProxy({
        vet,
        onBytes: () => undefined,
        onRefused: (host, reason) => {
          for (const { page, store: its } of tabs) if (its === of && page !== undefined && page.heading === host) page.refusal ??= reason;
        },
      });
      if (mine !== of.ends) {
        proxy.close();
        throw new Error("stopped");
      }
      of.running = proxy;
      // `<-loopback>` takes away Chromium's habit of reaching this computer without the proxy.
      await store.setProxy({ mode: "fixed_servers", proxyRules: `http://127.0.0.1:${proxy.port}`, proxyBypassRules: "<-loopback>" });
      if (mine !== of.ends) throw new Error("stopped");
      return { store, proxy };
    })());
    started.catch(() => {
      if (mine !== of.ends) return;
      of.running?.close();
      of.running = undefined;
      of.started = undefined;
    });
    return started;
  }

  // ---- a tab's page ----------------------------------------------------------------------------------------------------

  /** Judged here, before anything is asked for, a refused address leaves the page the owner is on. */
  function stays(tab: Tab, event: { readonly url: string; preventDefault(): void }): void {
    const reason = /^https?:/i.test(event.url) ? refuse(event.url) : "outside-app";
    if (reason === undefined) return;
    event.preventDefault();
    noteOfPage(tab, reason);
  }

  /** Before the owner has done anything in it, a kept tab can be sent on only to where `mayFollow` allows. Elsewhere it goes on as an ordinary tab. */
  function follows(tab: Tab, page: Page, event: { readonly url: string; readonly defaultPrevented?: boolean; preventDefault(): void }): void {
    if (event.defaultPrevented === true || tab.page !== page || tab.store !== stores.kept || tab.sent === undefined || mayFollow(tab.sent.from, event.url, tab.sent.byLink)) return;
    event.preventDefault();
    const { url } = event;
    const { sent } = tab;
    // Chromium tells of the stop before the timer: that isn't an address that nothing came of.
    sent.going = false;
    // Not from inside the event of the page that this ends. Unless the owner has sent the tab elsewhere since.
    setTimeout(() => tab.page === page && tab.sent === sent && byId(tab.id) === tab && void load(tab, url, stores.own), 0);
  }
  /** The owner did something in the page, or in a frame of it. The second half of a double click that opened the tab isn't meant for it. */
  function usedPage(tab: Tab, page: Page): void {
    if (tab.page === page && tab.sent?.arrived !== undefined && performance.now() - tab.sent.arrived >= SETTLED_MS) tab.sent = undefined;
  }
  function pressedIn(page: Page | undefined): void {
    if (page === undefined) return;
    page.pressed = page.copies = performance.now();
    page.noted = page.asked = false;
  }

  /** Held with the key that menus use, and nothing that makes it a letter. */
  const menuChord = (input: Input): boolean => (platform === "win32" ? input.control && !input.meta : input.meta && !input.control) && !input.alt;

  const leavingBy = (input: Input, key: string): Leaving | undefined => (input.shift || (platform === "win32" && key !== "m") || (platform === "linux" && key === "h") ? undefined : LEAVING[key]);

  function onKey(event: { preventDefault(): void }, input: Input, tab: Tab): void {
    if (input.type === "keyDown" && !input.isAutoRepeat && (input.key === "Enter")) pressedIn(tab.page);
    if (input.type !== "keyDown" || !menuChord(input)) return;
    const key = input.key.toLowerCase();
    const leaving = leavingBy(input, key);
    if (leaving !== undefined) {
      event.preventDefault();
      // A key held down is one press: the second quit goes through without a question.
      return input.isAutoRepeat ? undefined : leave(leaving);
    }
    if (key === "[" || key === "]") {
      event.preventDefault();
      return go(tab, key === "[" ? "back" : "forward");
    }
    if (!STUDIOS_KEYS.test(key)) return;
    event.preventDefault();
    const window = studio();
    if (window === undefined || window.isDestroyed() || input.isAutoRepeat) return;
    giveKeyboardBack(false);
    window.webContents.sendInputEvent({ type: "keyDown", keyCode: key, modifiers: [platform === "win32" ? "control" : "meta", ...(input.shift ? (["shift"] as const) : [])] });
  }

  function holdClicks(): void {
    noClicksUntil = performance.now() + HOLD_MS;
    setTimeout(settle, HOLD_MS + 10);
  }
  /** Seldom, because a page can bring it about: it could keep the owner from clicking. */
  const holdClicksAgain = (): void => void (performance.now() > noClicksUntil + HOLD_AGAIN_MS && holdClicks());

  function makePage(tab: Tab, store: Session, proxy: GuardProxy): Page {
    const view = new WebContentsView({
      webPreferences: {
        session: store,
        contextIsolation: true,
        nodeIntegration: false,
        nodeIntegrationInSubFrames: false,
        nodeIntegrationInWorker: false,
        sandbox: true,
        webSecurity: true,
        allowRunningInsecureContent: false,
        webviewTag: false,
        plugins: false,
        spellcheck: false,
        devTools: false,
        disableDialogs: true,
        navigateOnDragDrop: false,
        focusOnNavigation: false,
        disableBlinkFeatures: NOT_FOR_PAGES,
        autoplayPolicy: "document-user-activation-required",
      },
    });
    const contents = view.webContents;
    const page: Page = { view, contents, id: contents.id, there: false, heading: undefined, refusal: undefined, way: undefined, noted: false, pressed: -Infinity, copies: -Infinity, clicked: -Infinity, down: "no", asked: false, heldBack: undefined };
    const live = (): boolean => tab.page === page;
    const update = (change: () => void) => (): void => {
      if (!live()) return;
      change();
      changed();
    };
    contents.setWebRTCIPHandlingPolicy("disable_non_proxied_udp");
    noDragging(contents);
    const home = studio();
    if (home !== undefined && !home.isDestroyed()) giveTo(contents, home);
    contents.setWindowOpenHandler(({ url, disposition, referrer }) => {
      const own = performance.now() - page.pressed < OWN_PRESS_MS;
      page.pressed = -Infinity;
      if (live()) own ? newTab(url, tab, disposition !== "background-tab", referrer.url) : holdBack(tab, url, referrer.url);
      return { action: "deny" };
    });
    // Asked before the page gets it, too: `input-event` tells neither of a frame of another site nor of a key that Studio takes.
    const inUse = (): void => void (live() && tab.store === stores.kept && used());
    contents.on("before-mouse-event", inUse);
    contents.on("input-event", (_event, input) => {
      inUse();
      if (input.type === "mouseDown") {
        page.clicked = performance.now();
        page.down = "here";
      }
      if (input.type !== "mouseUp") return;
      if (page.down !== "before") pressedIn(page);
      page.down = "no";
    });
    contents.on("before-input-event", (event, input) => {
      inUse();
      onKey(event, input, tab);
    });
    contents.on("before-mouse-event", (_event, { type, button }) => type === "mouseDown" && button !== "right" && usedPage(tab, page));
    contents.on("before-input-event", (_event, input) => input.type === "keyDown" && !input.isAutoRepeat && !menuChord(input) && !MODIFIER.test(input.key) && usedPage(tab, page));
    contents.on("focus", () => {
      keyboard = "page";
      tellSoon();
    });
    contents.on("will-navigate", (event) => {
      stays(tab, event);
      follows(tab, page, event);
    });
    contents.on("will-redirect", (event) => {
      if (!event.isMainFrame) return;
      stays(tab, event);
      follows(tab, page, event);
    });
    contents.on("will-frame-navigate", (event) => {
      if (!event.isMainFrame && !/^(https?|about|data|blob):/i.test(event.url)) event.preventDefault();
    });
    contents.on("will-prevent-unload", (event) => event.preventDefault());
    contents.on("login", (event, _details, asked, answer) => {
      event.preventDefault();
      if (asked.isProxy && asked.host === "127.0.0.1" && asked.port === proxy.port) return answer(proxy.username, proxy.password);
      answer();
    });
    contents.on("select-client-certificate", (event, _url, _list, answer) => {
      event.preventDefault();
      // Electron's types leave out `null`, its word for "none".
      (answer as unknown as (certificate: null) => void)(null);
    });
    contents.on("select-bluetooth-device", (event, _devices, answer) => {
      event.preventDefault();
      answer("");
    });
    contents.on("did-start-loading", update(() => void (tab.loading = true)));
    contents.on(
      "did-stop-loading",
      update(() => {
        tab.loading = false;
        if (!contents.isLoadingMainFrame()) page.way = undefined;
        // Stopped, a file, or answered with nothing: the page from before is still the one in use.
        if (page.there && tab.sent?.going === true && tab.sent.arrived === undefined && !contents.isLoadingMainFrame()) tab.sent = tab.sent.before;
        // Stopped, or answered with nothing, before there was a page.
        if (!page.there && tab.address !== "") tab.trouble ??= { reason: "could-not-load", instead: true };
      }),
    );
    contents.on("page-title-updated", (_event, title) => {
      if (!live()) return;
      tab.title = title;
      tellSoon();
    });
    contents.on("did-navigate", (_event, address) => {
      // A press was meant for the page it was in, not for the one it led to.
      page.pressed = page.copies = -Infinity;
      if (page.down === "here") page.down = "before";
      if (live() && next?.tab === tab.id) {
        if (open === tab.id) next.arrived = true;
        else next = undefined;
      }
      // Where it was only headed for doesn't count. Going back may ask for nothing, and is a visit all the same.
      if (live() && /^https?:/i.test(address)) {
        const { hostname } = new URL(address);
        for (const host of page.way?.hosts.at(-1) === hostname ? page.way.hosts : [hostname]) visited(tab, host, (tab.turn += 1));
        page.way = undefined;
        if (tab.sent !== undefined) tab.sent.arrived = performance.now();
      }
      // The line above the page goes, and the page moves up to where the owner may be about to press "Not now".
      if (live() && tab.trouble?.reason === "window" && shown?.view === view && !shown.covered) holdClicksAgain();
      update(() => {
        page.there = true;
        page.heldBack = undefined;
        tab.address = address;
        // Chromium tells of a title only when it changes: not after "Load again", nor for a page gone back to.
        tab.title = titleIn(contents.getTitle(), address);
        tab.trouble = undefined;
        tab.loading = contents.isLoading();
      })();
    });
    contents.on("did-navigate-in-page", (_event, address, isMainFrame) => {
      if (!isMainFrame || !live()) return;
      tab.address = address;
      tellSoon();
    });
    const failed = (_event: unknown, code: number, _text: string, address: string, isMainFrame: boolean): void => {
      if (!isMainFrame || code === ABORTED || !live()) return;
      // What the view holds now is Chromium's own error page.
      page.there = false;
      tab.address = address;
      tab.title = "";
      tab.loading = false;
      trouble(tab, page.refusal ?? (code <= -200 && code > -300 ? "bad-certificate" : code === -105 ? "not-found" : "could-not-load"), true);
    };
    contents.on("did-fail-provisional-load", failed);
    // Alone, it tells of a page that broke off halfway: what came of it stays.
    contents.on("did-fail-load", (event, code, text, address, isMainFrame) => void (page.there || failed(event, code, text, address, isMainFrame)));
    contents.on("render-process-gone", () => live() && trouble(tab, "crashed", true));
    // A page may close itself. Then its tab closes, as in any browser.
    contents.on("destroyed", () => {
      if (!live()) return;
      // Not for a page out of sight, nor again for the next one in a row unless the owner just clicked in it: they could keep the owner
      // from clicking.
      if (shown?.view === view && !shown.covered) {
        next = undefined;
        if (performance.now() - page.clicked < CLICKED_MS) holdClicks();
        else holdClicksAgain();
      }
      close(tab);
    });
    menu(contents);
    return page;
  }

  /** `into`: the store to load it in. Another than the tab's own is only ever for an address the owner typed. */
  async function load(tab: Tab, address: string, into = tab.store, from: Pick<Sent, "from" | "byLink"> = { from: address, byLink: false }): Promise<void> {
    const reason = refuse(address);
    if (reason !== undefined) {
      if (tab.page?.there !== true) tab.address = "";
      return note(tab, reason);
    }
    if (tab.store !== into) {
      // A page can't be moved: the new store gets a new one, and the way back goes with the old.
      end(tab);
      tab.store = into;
      tab.title = "";
      tab.visits = new Map();
    }
    const sent: Sent = { from: from.from, byLink: from.byLink, before: tab.sent?.arrived === undefined ? tab.sent?.before : tab.sent, going: false, arrived: undefined };
    tab.sent = sent;
    tab.waiting = false;
    tab.trouble = undefined;
    tab.loading = true;
    if (tab.page !== undefined) tab.page.noted = tab.page.asked = false;
    if (tab.page?.there !== true) tab.address = address;
    changed();
    const { ends } = into;
    /** The tab is gone or went to the other store, or its store was ended meanwhile. */
    const over = (): boolean => byId(tab.id) !== tab || tab.store !== into || into.ends !== ends;
    try {
      const { store, proxy } = await start(into);
      if (over()) return;
      tab.page ??= makePage(tab, store, proxy);
      sent.going = true;
      // It rejects for what the page's own events have told already.
      await tab.page.contents.loadURL(address).catch(() => undefined);
    } catch {
      if (over()) return;
      tab.loading = false;
      trouble(tab, "could-not-load", true);
    }
  }

  function newTab(address?: string, after?: Tab, show = true, opener = ""): void {
    if (tabs.length >= MOST_TABS) {
      // It is said in a tab, so the owner's own press leads to one.
      if (after === undefined) open ??= tabs.at(-1)?.id;
      return after === undefined ? note(byId(open), "too-many-tabs") : noteOfPage(after, "too-many-tabs");
    }
    // From a kept tab, `choose` says whether the new one stays kept. From an ordinary one it never becomes so.
    const store = after?.store.name === "kept" && address !== undefined && opener !== "" ? choose(address, opener) : stores.own;
    const tab: Tab = { id: nextId, store, sent: undefined, visits: new Map(), turn: 0, page: undefined, address: "", title: "", loading: false, trouble: undefined, waiting: false };
    nextId += 1;
    const at = after === undefined ? tabs.length : tabs.indexOf(after) + 1;
    // A window a page opens on an address that isn't the web says so where the owner is, and opens nothing.
    const reason = address === undefined ? undefined : refuse(address);
    if (reason !== undefined) return noteOfPage(after, reason);
    tabs = [...tabs.slice(0, at), tab, ...tabs.slice(at)];
    if (show) open = tab.id;
    // Who was in the page that opened it is in the new one.
    if (show && address !== undefined && keyboard === "page") next = { tab: tab.id, ofPage: true, arrived: false };
    if (address === undefined) changed();
    else void load(tab, address, store, { from: address, byLink: opener !== "" });
  }

  function end(tab: Tab): void {
    const { page } = tab;
    tab.page = undefined;
    if (page === undefined) return;
    if (shown?.view === page.view) takeAway();
    if (!page.contents.isDestroyed()) page.contents.close({ waitForBeforeUnload: false });
  }
  /** Who comes forward for a tab that goes: the next one, then the one before. Never one that waits, because only the owner's pick loads it. */
  function nextTo(id: number | undefined, stays: (tab: Tab) => boolean): number | undefined {
    const at = tabs.findIndex((tab) => tab.id === id);
    const may = (tab: Tab): boolean => stays(tab) && !tab.waiting;
    return (tabs.slice(at + 1).find(may) ?? tabs.slice(0, at).findLast(may))?.id;
  }
  function close(tab: Tab): void {
    if (open === tab.id) open = nextTo(tab.id, (other) => other !== tab);
    tabs = tabs.filter((other) => other !== tab);
    end(tab);
    changed();
  }

  function go(tab: Tab, way: "back" | "forward"): void {
    if (tab.page === undefined || tab.page.contents.isDestroyed()) return;
    tab.page.noted = tab.page.asked = false;
    const history = tab.page.contents.navigationHistory;
    if ( !(way === "back" ? history.canGoBack() : history.canGoForward())) return;
    if (way === "back") history.goBack();
    else history.goForward();
  }

  function act(raw: unknown): void {
    if (typeof raw !== "object" || raw === null) return;
    const { do: what, tab: id, words, site } = raw as Record<string, unknown>;
    if (what === "new" || what === "wright" || what === "pick") next = undefined;
    if (what === "new") return newTab();
    if (what === "wright") {
      open = undefined;
      return changed();
    }
    const tab = byId(id);
    if (tab === undefined) return;
    if (what === "pick") {
      open = tab.id;
      if (tab.waiting) return void load(tab, tab.address);
      return changed();
    }
    if (what === "close") return close(tab);
    if (what === "open") {
      // The window shows a very long address cut; pressing Enter on it means the whole one.
      const engine = search();
      const unchanged = words === tab.address.slice(0, LONGEST_ADDRESS) && words !== "";
      const address = unchanged ? tab.address : typeof words === "string" && words.length <= LONGEST_TYPED ? addressFor(words, engine) : undefined;
      if (address === undefined) return;
      next = { tab: tab.id, ofPage: false, arrived: false };
      // Another way begins. Where the tab was before has nothing to do with where it goes now.
      if (!unchanged && refuse(address) === undefined) tab.visits = new Map([...tab.visits].map(([host, visit]) => [host, { ...visit, before: true }]));
      // The page may have chosen the address that stands there, so Enter alone doesn't take it into the kept store. Out of it, it may.
      // Nor do words: the owner named no site, and what a search finds has no business beside the kept sign-ins.
      const ordinary = unchanged ? tab.store === stores.own : isSearch(address, engine);
      return void load(tab, address, ordinary ? stores.own : choose(address));
    }
    if (what === "open-window") {
      const { page, trouble: said } = tab;
      const heldBack = page?.heldBack;
      if (page === undefined || heldBack === undefined || said?.reason !== "window" || said.site !== site || performance.now() - heldBack.at < TOO_SOON_MS) return;
      tab.trouble = page.heldBack = undefined;
      page.noted = false;
      changed();
      return newTab(heldBack.address, tab, true, heldBack.opener);
    }
    if (what === "back" || what === "forward") return go(tab, what);
    if (tab.page?.contents.isDestroyed() === true) return;
    if (what === "stop") return tab.page?.contents.stop();
    if (what === "dismiss" && tab.trouble?.instead === false) {
      tab.trouble = undefined;
      if (tab.page !== undefined) tab.page.heldBack = undefined;
      return changed();
    }
    // What failed never became a page that could be loaded again.
    if (what === "reload" && tab.trouble?.instead === true && tab.trouble.reason !== "crashed") return void (tab.address !== "" && load(tab, tab.address, tab.store, tab.sent ?? { from: tab.address, byLink: false }));
    if (what === "reload") {
      tab.trouble = undefined;
      if (tab.page !== undefined) tab.page.noted = tab.page.asked = false;
      tab.page?.contents.reload();
      changed();
    }
  }

  /** All at once, so that none of them comes forward while the others go. */
  function closeAll(which: (tab: Tab) => boolean, before = (): void => undefined): void {
    const going = tabs.filter(which);
    const stays = (tab: Tab): boolean => !which(tab);
    if (going.some((tab) => tab.id === open)) {
      const inSight = shown !== undefined;
      open = nextTo(open, stays);
      // Another page comes forward right where the owner may be clicking. Otherwise their next click is for Studio and must count.
      if (inSight && open !== undefined) holdClicks();
    }
    tabs = tabs.filter(stays);
    for (const tab of going) end(tab);
    before();
    if (going.length > 0) changed();
  }
  function endStore(store: Store): void {
    store.ends += 1;
    closeAll((tab) => tab.store === store, () => {
      store.running?.close();
      store.running = undefined;
      store.started = undefined;
    });
  }

  const mute = (muted: boolean): void => {
    for (const { page } of tabs) if (page !== undefined && !page.contents.isDestroyed()) page.contents.setAudioMuted(muted);
  };

  return {
    state,
    act,
    put: (place, cover) => {
      wanted = place ?? null;
      // Anything but the one word that says it is free puts the page below.
      covered = cover !== "none";
      const there = settle();
      if (cover === "dialog" && keyboard === "page") giveKeyboardBack(true);
      return there;
    },
    swipe: (way) => {
      const tab = byId(open);
      if (shown === undefined || tab === undefined) return false;
      if (!shown.covered) go(tab, way);
      return true;
    },
    attend: (window) => {
      const forget = (): void => {
        if (studio() !== window) return;
        wanted = null;
        takeAway();
      };
      // `close`, not `closed`: by then the window has taken the page with it.
      window.on("close", () => {
        forget();
        // Pages stay open without a window, but nobody could tell where a sound comes from.
        mute(true);
      });
      mute(false);
      window.webContents.on("did-start-navigation", (details) => details.isMainFrame && !details.isSameDocument && forget());
      window.webContents.on("render-process-gone", forget);
      window.webContents.on("before-input-event", (event, input) => {
        const key = input.key.toLowerCase();
        const chord = menuChord(input);
        // The question on quitting takes the keyboard from the page, so the rest of a long press comes here. It must not answer it.
        if (input.isAutoRepeat && chord && leavingBy(input, key) !== undefined) return event.preventDefault();
        // Pasting and the like belong to what was being typed in the page.
        if (performance.now() < droppedUntil && !(chord && NOT_TYPING.test(key))) {
          event.preventDefault();
          if (input.type !== "keyDown") return;
          droppedUntil = performance.now() + PAUSE_MS;
          if (next?.ofPage !== true) next = undefined;
          return;
        }
        if (input.type !== "keyDown") return;
        next = undefined;
        // One of Studio's own keys: what follows is meant for Studio.
        if (chord && STUDIOS_KEYS.test(key)) droppedUntil = 0;
      });
      // The second click of two that a page asked for, after it closed itself at the first.
      let withheld = false;
      window.webContents.on("before-mouse-event", (event, mouse) => {
        if (mouse.type === "mouseDown") withheld = performance.now() < noClicksUntil;
        // A button let go is held back only with its press, or Studio would think it still down.
        if (withheld && (mouse.type === "mouseDown" || mouse.type === "mouseUp")) event.preventDefault();
      });
      window.webContents.on("input-event", (_event, input) => {
        if (input.type !== "mouseDown" || performance.now() < noClicksUntil) return;
        droppedUntil = 0;
        next = undefined;
      });
      window.webContents.on("focus", () => {
        keyboard = "studio";
        tellSoon();
      });
      window.on("blur", () => void (held = keyboard === "page" ? byId(open)?.page : undefined));
      // After `studio-window.ts`, which gives Studio the keyboard each time the window gets it.
      window.on("focus", () => {
        const page = byId(open)?.page;
        if (page !== undefined && page === held && shown?.covered === false && page.view === shown.view && !page.contents.isDestroyed()) page.contents.focus();
      });
    },
    stop: () => {
      open = undefined;
      for (const store of Object.values(stores)) endStore(store);
      clearTimeout(telling);
      telling = undefined;
    },
    end: (name) => endStore(stores[name]),
    emptied: (name) => {
      if (!tabs.some((tab) => tab.store.name === name)) stores[name].origins.clear();
    },
    origins: (store) => (stores[store].origins.size > mostPlaces ? undefined : [...stores[store].origins]),
    visits: (id) => {
      const visits = byId(id)?.visits;
      return visits === undefined || visits.size > mostPlaces ? undefined : new Map(visits);
    },
    session: (name) => (stores[name].session ??= lockStore(stores[name])),
    tabs: (name) => tabs.filter((tab) => tab.store.name === name && tab.address !== "").map(({ id, address, sent, loading, page }) => {
      const headed = [...(sent !== undefined && sent.arrived === undefined ? [hostOf(sent.from)] : []), ...(loading ? (page?.way?.hosts.slice(-1) ?? []) : [])];
      return { id, address, ...(headed.length > 0 ? { headed } : {}) };
    }),
    dropAnswers: (name, theirs) => {
      const { asked, dropped, barred } = stores[name];
      for (const [id, host] of asked) {
        const already = barred.get(id);
        if (theirs(host)) dropped.add(id);
        else barred.set(id, (next) => already?.(next) === true || theirs(next));
      }
    },
    move: (id, into) => {
      const tab = byId(id);
      if (tab !== undefined && tab.store.name !== into && tab.address !== "") void load(tab, tab.address, stores[into]);
    },
    wait: (address) => {
      if (tabs.length >= MOST_TABS || refuse(address) !== undefined) return undefined;
      const id = nextId;
      tabs = [...tabs, { id, store: choose(address), sent: undefined, visits: new Map(), turn: 0, page: undefined, address, title: "", loading: false, trouble: undefined, waiting: true }];
      nextId += 1;
      changed();
      return id;
    },
    close: (ids) => closeAll((tab) => ids.includes(tab.id)),
    renew: (name) => {
      const store = stores[name];
      endStore(store);
      // What it still holds is only in memory. If it does answer one day, that goes too.
      store.session?.clearData().catch(() => undefined);
      store.session = undefined;
      store.renewed += 1;
      store.origins.clear();
      store.asked.clear();
      store.dropped.clear();
      store.barred.clear();
    },
    heard: () => {
      const tab = byId(open);
      if (tab?.store !== stores.kept || tab.page === undefined || shown?.covered !== false || shown.view !== tab.page.view || tab.page.contents.isDestroyed()) return false;
      // Elsewhere it is no kept site that the owner listens to.
      return choose(tab.address) === stores.kept && studio()?.isFocused() === true && tab.page.contents.isCurrentlyAudible() && !tab.page.contents.isAudioMuted();
    },
  };
}
