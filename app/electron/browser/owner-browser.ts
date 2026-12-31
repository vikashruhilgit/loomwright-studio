// The owner's own browser (D263): their tabs, beside Wright's browser (`browser.ts`) and apart from it. Nothing is shared but the
// check of addresses and the kind of proxy, so nothing had to be loosened for Wright.
//
// - No session knows of it. It isn't given to `kernel-link.ts`, and it never logs. Titles and addresses go to Studio's window alone, and so
//   does a page's text, which is read only when the owner asks Wright about that page (`own-page-text.ts`).
// - Its stores are in memory: no tab or cookie outlives Studio. What is saved of a kept one is `signed-in.ts`'s.
// - Each tab has a store with its own cookies and its own proxy: `own` for ordinary pages, `kept` for sites the owner stays signed in
//   to, and one for each address on this computer that the owner typed (`local-pages.ts`). A page never changes store by itself, and no
//   link leads from one to `kept` or to this computer.
// - A person reads here, so the site rules and the limits of Wright's browser don't apply. What stays: no other address on this computer
//   or its own network, no permission but to copy after the owner's press, no download, no other app, no dialog of a page's own, no background worker.
// - The open tab's page lies above Studio's own drawing, in its rectangle only, because the owner's mouse and keys must reach it.
//   While Studio draws something over that rectangle, the page lies below it and gets no click, and under a dialog no key.
import { createHash, randomUUID } from "node:crypto";
import { WebContentsView, nativeImage, session, webContents } from "electron";
import { CORNER_BAR } from "../../src/api/corner-size";
import type { BaseWindow, HandlerDetails, Input, MouseInputEvent, Rectangle, Session, WebContents, WebFrameMain, WebPreferences, WindowOpenHandlerResponse } from "electron";
import { OWN_TAB_REASONS } from "../../src/api/contract";
import type { OwnPageStill, OwnPageText, OwnTab, OwnTabReason, OwnTabTrouble, OwnTabsState, SearchEngine } from "../../src/api/contract";
import type { StudioWindow } from "../studio-window";
import { createVet, refuseAddress, systemLookup } from "./addresses";
import type { Lookup, Vet } from "./addresses";
import { startGuardProxy } from "./guard-proxy";
import { isAt, localPlace, localVet, studiosOwn } from "./local-pages";
import type { LocalPlace, StudiosPorts } from "./local-pages";
import type { GuardProxy } from "./guard-proxy";
import { FILL_WITHIN_MS, FILL_WORLD, LOOK_SCRIPT, fillScript, markScript, mayFill } from "./fill-login";
import { findPlace } from "./find-box";
import type { FindBox, MakeFindBox } from "./find-box";
import { LONGEST_FIND } from "../../src/find/bridge";
import { atRest, coverUp, partsIn, readLaid } from "./own-page-still";
import type { Laid } from "./own-page-still";
import { PAGE_DRAWN_SCRIPT, PAGE_STILL_SCRIPT, PAGE_TEXT_SCRIPT, TEXT_WORLD, cleanPageText, isPage, mayNotRead } from "./own-page-text";
import { createSignInHints } from "./sign-in-hint";
import type { HintTab } from "./sign-in-hint";
import type { TypedLogin } from "./typed-login";
import { placeIn } from "./place-in";
import { siteAt, siteOf } from "./signed-in";
import { siteFor } from "../wallet/logins";
import { addressFor, isSearch } from "./typed";
import type { BrowserReason } from "./types";
import { isPacked, unasked } from "./unasked";
import { giveTo, noDragging } from "./window-mouse";

export type TabStore = "own" | "kept";
/** No `persist:`: Chromium keeps them in memory and writes nothing. */
const PARTITIONS: Readonly<Record<TabStore, string>> = { own: "studio-own-tabs", kept: "studio-kept-tabs" };
/** A window without an address: its opener fills it, or gives it one later. */
const EMPTY = /^(?:about:blank)?$/i;
/** Where an ended store is led: to no program, because none can listen at port 0. `<-loopback>` takes away Chromium's habit of reaching this computer without the proxy. */
const NOWHERE = { mode: "fixed_servers", proxyRules: "http://127.0.0.1:0", proxyBypassRules: "<-loopback>" } as const;
/** An empty window says "Opening…" for this long. Then its opener most likely writes into it, and Studio says that it doesn't show that. */
const EMPTY_MS = 4_000;
/** How long a store may take to let go of its proxy, or to take one. */
const LET_GO_MS = 2_000;
/** The next page is placed well within this after an empty window in front closed. */
const STEPS_IN_MS = 1_000;
/** Electron lays what a page asks for over the real window it hands on, so a page that names this gets no window of Chromium's own. */
const TAKES_OVER = /webcontents/i;
/** The owner has seen the page by then, so a press in it is meant for it. */
const SETTLED_MS = 500;
/** How many moves a page may have under way: more than anybody presses before one arrives. */
const MOST_WAYS = 10;
const MODIFIER = /^(?:Shift|Control|Alt|AltGraph|Meta|CapsLock|Fn|Dead)$/;
/** A page can load from places without end, so past this many Studio no longer knows them all, and says so. */
const MOST_PLACES = 5_000;
export const MOST_TABS = 30;
const LONGEST_TYPED = 8_192;
/** The sizes that Zoom goes through. */
const ZOOMS = [0.5, 0.67, 0.75, 0.8, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2, 2.5, 3];
const LONGEST_TITLE = 200;
/** A page that is stuck answers nothing. */
const READ_MS = 5_000;
/** How often a picture is tried of a page that doesn't come to rest. */
const STILL_TRIES = 4;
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
const STUDIOS_KEYS = /^[1-9fjkltwr,]$/;
/** With Shift it is a page's own: some search all their files with it. */
const FIND_KEY = "f";
/** The page's size, on each keyboard: with and without Shift. */
const ZOOM_KEYS: Readonly<Record<string, "in" | "out" | "reset">> = { "+": "in", "=": "in", "-": "out", _: "out", "0": "reset" };
/** Taken before the page sees them, so that no page keeps the owner from quitting, hiding or minimising. Windows has a key for the last alone. */
const LEAVING: Readonly<Record<string, Leaving>> = { q: "quit", h: "hide", m: "minimise" };
/** A held-back window's line pushes the page down, maybe under a press that was meant for the page: that press is ignored. */
const TOO_SOON_MS = 500;
/** How long a page may still write a new address because Find moved it. */
const FIND_MOVES_MS = 1_000;
/** With the menus' key, never part of typing: Studio's own, hiding, leaving and quitting, and that key alone. */
const NOT_TYPING = /^(?:[1-9fjkltwr,hmq]|meta|control|shift|alt)$/;
/** What a page in the corner gets of the mouse. */
const UNKNOWN = "?";
const WATCHES = /^mouse(?:Wheel|Move|Enter|Leave)$/;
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
/** How often the page in front is asked whether it wants a saved login (D333): only at an address that has one, while they are unlocked. */
const FILL_LOOK_MS = 700;
/** Parts of Chromium that no page gets: drawing pages ahead, and the windows that hand a site files or folders to read and write. */
const NOT_FOR_PAGES = "Prerender2,DocumentPictureInPictureAPI,FencedFrames,FileSystemAccess,FileSystemAccessLocal";

export type Leaving = "quit" | "hide" | "minimise";

export interface OwnerBrowser {
  readonly state: () => OwnTabsState;
  /** What the window asks for. Anything it can't read is ignored. */
  readonly act: (raw: unknown) => void;
  /**
   * Where the open tab's page goes, in the window's own pixels, or null; and what Studio draws over it (`PageCover`). Answers whether it is there.
   * `corner`: the same for the page in the corner, which nothing may lie over. `findFree`: what lies over the page doesn't lie over Find's box.
   */
  readonly put: (place: unknown, cover: unknown, corner?: unknown, findFree?: unknown) => boolean;
  /** The text of the page in the open tab, for the window alone. Never of a kept tab. */
  readonly read: (tab: unknown, address: unknown) => Promise<OwnPageText>;
  /** A picture of what is in sight of it, with its fields covered, and its parts. As `read`. */
  readonly still: (tab: unknown, address: unknown) => Promise<OwnPageStill>;
  /** The swipe between pages. False when no page of the owner's is on screen. */
  readonly swipe: (way: "back" | "forward") => boolean;
  /** Call it for each window of Studio. */
  readonly attend: (window: StudioWindow) => void;
  /** Ends every tab. */
  readonly stop: () => void;
  /** Ends the tabs of one store and its proxy. What sites stored there stays until its owner empties it. With `own`, the pages of this computer go too, and what they stored. */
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
  /** The store's tabs with their whole addresses, in their order. `headed`: hosts that one is on its way to. A kept tab whose page emptied itself has no address, and can still go back. Never for the window or a log. */
  readonly tabs: (store: TabStore) => readonly ({ readonly id: number; readonly address: string; readonly headed?: readonly string[] } & Led)[];
  /**
   * What these hosts still have to answer in this store counts no more: it is dropped, cookies and all. A request can outlive the page
   * that made it. One that is under way to another host is stopped if it is sent on to one of these.
   */
  readonly dropAnswers: (store: TabStore, theirs: (host: string) => boolean) => void;
  /** Loads the tab's address again in the other store, as a new page. */
  readonly move: (tab: number, into: TabStore) => void;
  /** Adds a tab behind the others that loads its address once the owner picks it. Its id, "no-room" when there are too many tabs, or undefined when the address is never opened here. */
  readonly wait: (address: string, led?: Led) => number | "no-room" | undefined;
  /** Closes these tabs together. */
  readonly close: (tabs: readonly number[]) => void;
  /** Ends the store's tabs and begins with a new, empty store in its place, for when the old one no longer answers. No page is left that could reach the old one. */
  readonly renew: (store: TabStore) => void;
  /** The login the owner typed in this tab, for whoever saves and overwrites it. `host`: the site they were asked about. Never for the window or a log. */
  readonly takeLogin: (tab: number, host: string) => TypedLogin | undefined;
  /** Overwrites the logins that were read and not saved, everywhere or on one site. */
  readonly forgetLogins: (site?: string) => void;
  /**
   * The owner pressed "Fill in" for the page in front, at this exact site. Chooses its fields, before any password is open. Undefined if
   * this tab isn't in front, has another address or doesn't ask for one password. Whoever gets it ends it.
   */
  readonly fillIn: (tab: number, site: string) => Promise<FillIn | undefined>;
  /** The owner hears the kept page in sight, with Studio in front. */
  readonly heard: () => boolean;
}
/** One fill, into the fields of one page. */
export interface FillIn {
  /** The page moved, the tab isn't in front any more, or it is gone. Then nothing is filled. */
  readonly over: AbortSignal;
  /** Once. Everything is looked at again first, here and in the page. "nothing": the page has no password. "unsure": it went or got stuck before it could say. */
  readonly fill: (username: string, password: Buffer) => Promise<"filled" | "nothing" | "unsure">;
  readonly end: () => void;
}
/** How a tab came to its address, for when it is loaded there again. */
export interface Led {
  /** Another site led it there, so it isn't the owner's choice. */
  readonly brought?: true;
  /** A page chose the address, of whatever site, and the owner has done nothing in the tab since. */
  readonly byLink?: true;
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
  /** Opens an address in the owner's own browser. */
  readonly outside: (address: string) => Promise<void>;
  /** The owner pressed the key for it while a page had the keyboard. */
  readonly leave: (how: Leaving) => void;
  /** Makes the box of Find for a window. Missing: there is no Find. */
  readonly findBox?: MakeFindBox;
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
  /** The ports Studio itself uses. Missing: no page from this computer is opened. */
  readonly studiosPorts?: StudiosPorts | undefined;
  /** Whether Studio may ask if the owner wants to stay signed in at this address. Missing: it looks for no sign-in at all. */
  readonly mayAsk?: (address: string) => Promise<boolean>;
  /** Whether Studio may read what the owner types in a sign-in there, to offer to save it (D328). Missing: it never does. */
  readonly mayRead?: (address: string) => Promise<boolean>;
  /** Whether this login is still to be saved. */
  readonly wantsLogin?: (login: { readonly site: string; readonly username: string }) => boolean;
  /** Whether a login is saved for this exact address and can be used now (D333). Missing: no page is asked for its fields. */
  readonly hasLogin?: (address: string) => boolean;
  /** The kept store no longer answers, so whoever fills it is to have it renewed. */
  readonly gaveUp?: () => void;
  /** For the tests. */
  readonly mostPlaces?: number;
  readonly letGoMs?: number;
}

interface Store {
  readonly name: TabStore | "local";
  readonly partition: string;
  /** With `local`: the one place its pages are from. */
  readonly place: LocalPlace | undefined;
  /** Where its proxy may connect to. */
  readonly vet: Vet;
  /** How often it was replaced. */
  renewed: number;
  session: Session | undefined;
  started: Promise<{ readonly store: Session; readonly proxy: GuardProxy }> | undefined;
  running: GuardProxy | undefined;
  /** Settles when the last run's proxy is gone for good, or the store was given up for a new one. Its next run waits for that. */
  letGo: Promise<void> | undefined;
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
  refusal: BrowserReason | OwnTabReason | undefined;
  /** The last request for a page of its own, and the hosts that one was sent through. They count as visits once it arrives. */
  way: { readonly request: number; readonly hosts: string[] } | undefined;
  /** A notice was shown since the owner last pressed something in it. */
  noted: boolean;
  /** When the owner last clicked in it or in a frame of it, or pressed Enter. */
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
  /** The page that opened it and can still reach it. */
  readonly from: Page | undefined;
  /** It opened such a window. */
  led: boolean;
  /** It has shown a page from the web. From then on the page that opened it can't send it elsewhere by itself. */
  began: boolean;
  /** Where it goes from an empty page of Studio's own, so that the site doesn't take it for the owner's doing. */
  startsFor: string | undefined;
  /** Where it is on its way to, the latest first. Chromium often lets one arrive that another has overtaken, and tells of none that was stopped. */
  ways: readonly Way[];
  /** When the page that stands there came, and whether the owner has pressed something in it since. */
  since: number;
  used: boolean;
  /** The page that opened it went while this one was still loading. */
  left: boolean;
  /** As it was last laid out on the Browser screen. The corner shows it as wide. */
  size: { readonly width: number; readonly height: number } | undefined;
  /** The corner's size it is drawn for now. UNKNOWN: it was, and another document came since. */
  small: string | undefined;
  /** It crashed, and nothing has come in its place yet. */
  gone: boolean;
  /** The site whose saved login it asks for, as it last said. */
  fills: string | undefined;
  /** A password was filled into the page that stands there. Until it goes, nobody reads it for Wright: it could write the password into its text. */
  filled: boolean;
  /** Pictures being taken of it now. */
  stills: number;
  /** The search in it that runs now. */
  find: { request: number; readonly at: number; found: { readonly at: number; readonly of: number } | undefined } | undefined;
}

interface Way {
  /** The address it set out for. A redirect may lead it to another. */
  readonly from: string;
  /** The origin of the page or frame that began it, "null" if that is nobody's. Undefined if Studio or the owner did. For a page that goes back it is that page's, whoever chose the address before. */
  readonly by: string | undefined;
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
  /** By the owner, before there was a page. */
  stopped?: true;
}

/** A page sent it there, in a window that Chromium made. */
const byPage = (from: string): Sent => ({ from, byLink: true, before: undefined, going: true, arrived: undefined });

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
  /** The whole address it had when the window was last told of one, and since when. */
  seen?: { readonly address: string; readonly at: number };
  /** How large its page is drawn. It outlives the page, as a tab gets a new one now and then. */
  zoom?: number;
  /** Loads once the owner picks it. */
  waiting: boolean;
  /** The last address the owner typed for it, or picked. Any other was a page's choice. */
  owns: string | undefined;
  /** Another site led it to where it is. After a lock it doesn't come back as the owner's choice. */
  brought: boolean;
  /** Every address it was at that way, each as a short sum: a page can make them long and many. Going back to one doesn't make it the owner's, nor the site's own. */
  readonly strange: Set<string>;
  /** The site whose page opened it and can reach it. */
  opener?: string | undefined;
}

/** There is no address in it yet, or no longer. It is never shown: what stands in it didn't come from the web, so it has none of what Studio adds to a page. */
const isEmpty = ({ page, address }: Tab): boolean => page !== undefined && !page.there && address === "";
/** Nothing from the web is in it, whatever address it was sent to. The page that opened it may write into it. */
const isBare = ({ page, loading }: Tab): boolean => page !== undefined && !page.there && !loading && !page.contents.isDestroyed() && EMPTY.test(page.contents.getURL());

/** A site's own words, for one line of Studio's: no line breaks, nothing invisible, nothing that turns the direction of reading. */
export const oneLine = (text: string): string => [...text.replace(/[\p{C}\p{Zl}\p{Zp}\s\u115f\u1160\u2800\u3164\uffa0]+/gu, " ").trim()].slice(0, LONGEST_TITLE).join("");
/** The page's title. For a page without one Chromium gives its address, with or without the scheme: that is no title. */
export const titleIn = (title: string, address: string): string => (["", "http://", "https://"].some((scheme) => URL.parse(scheme + title)?.href === address) ? "" : title);
/** A WebSocket goes where a web address goes, so it is judged as one. */
const refuse = (address: string): BrowserReason | undefined => refuseAddress(address.replace(/^ws(s?):/i, "http$1:"));
/** What one store's pages may not reach. The pages of this computer have their own place as well. */
const refuseIn = ({ place }: Store, address: string): BrowserReason | undefined => (place !== undefined && isAt(place, address) ? undefined : refuse(address));
/** Whether it is a place on this computer other than the store's own. */
const isOtherPlace = ({ place }: Store, address: string): boolean => localPlace(address) !== undefined && (place === undefined || !isAt(place, address));
/** The window knows a sentence for each of its own reasons. Any other is said as a page that couldn't be loaded. */
const told = (reason: BrowserReason | OwnTabReason): OwnTabReason => OWN_TAB_REASONS.find((known) => known === reason) ?? "could-not-load";
/** What every page of the owner's is held to. All of it is named, also what is Electron's own choice: a page may ask for some of it when it opens a window. */
const limitsOf = (store: Session): WebPreferences => ({
  session: store,
  javascript: true,
  zoomFactor: 1,
  // Chromium would keep a size for the site, and so change the owner's other tabs of it.
  zoomMode: "isolated",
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
});
/** As Chromium decides which cookies go along: `http` isn't the same as `https`. */
const crosses = (from: string, to: string): boolean => siteAt(from) === undefined || siteAt(from) !== siteAt(to) || URL.parse(from)?.protocol !== URL.parse(to)?.protocol;
/** Without what follows the "?" or the "#": a lock keeps neither. */
const bare = (address: string): string => address.split(/[?#]/, 1)[0] ?? "";
const sumOf = (address: string): string => createHash("sha256").update(bare(address)).digest("base64");
/** The same address, however it is written. */
const isSame = (one: string, other: string | undefined): boolean => other !== undefined && (one === other || URL.parse(one)?.href === URL.parse(other)?.href);
const hostOf = (address: string): string => new URL(address).hostname.replace(/^\[|\]$/g, "");

export function createOwnerBrowser({ window: studio, tell, menu, search, outside, leave, lookup = systemLookup, testPort, platform = process.platform, storeFor = () => "own", mayFollow = () => true, used = () => undefined, studiosPorts, mayAsk, mayRead, wantsLogin, hasLogin, mostPlaces = MOST_PLACES, gaveUp, letGoMs = LET_GO_MS, findBox: makeBox }: OwnerBrowserOptions): OwnerBrowser {
  const vet = createVet(lookup, testPort);
  let tabs: Tab[] = [];
  /** The open tab, or undefined for Wright's. */
  let open: number | undefined;
  let nextId = 1;
  const newStore = (name: Store["name"], partition: string, place?: LocalPlace, reach = vet): Store => ({ name, partition, place, vet: reach, renewed: 0, session: undefined, started: undefined, running: undefined, letGo: undefined, ends: 0, origins: new Set(), asked: new Map(), dropped: new Set(), barred: new Map() });
  const stores: Readonly<Record<TabStore, Store>> = { own: newStore("own", PARTITIONS.own), kept: newStore("kept", PARTITIONS.kept) };
  /** The addresses on this computer the owner typed since Studio started, each with its store. */
  const locals = new Map<string, Store>();
  let madeLocals = 0;
  let wanted: unknown = null;
  let covered = false;
  let shown: { readonly view: WebContentsView; readonly window: BaseWindow; covered: boolean; readonly small: boolean } | undefined;
  /** The tab whose page is kept in a corner of Studio's other screens (D307), and the corner's place while there is one. */
  let corner: { readonly tab: number; muted: boolean } | undefined;
  let cornerAt: unknown = null;
  /** Where the page in the corner just stood, and until when what is under it takes no press: one may have been meant for the page. */
  let uncovered: { readonly at: Rectangle; readonly until: number } | undefined;
  /** Who had the keyboard last. */
  let keyboard: "page" | "studio" | "find" = "studio";
  /** The open tab's page is being searched. `match`: where the page shows the one that was found, in the window. */
  let finding: { readonly tab: number; words: string; match: Rectangle | undefined; /** The match it made room for. */ aside?: Rectangle | undefined } | undefined;
  let box: { readonly window: BaseWindow; readonly is: FindBox } | undefined;
  /** Where the box is. */
  let boxAt: Rectangle | undefined;
  let boxCovered = false;
  let dialog = false;
  /** When the owner last pressed a mouse button in it. */
  let boxPressedAt = -Infinity;
  /** Where it just was: until then the page takes no press there, because the owner may still be clicking. */
  let boxLeft: readonly { readonly at: Rectangle; readonly until: number }[] = [];
  let boxMoves: ReturnType<typeof setTimeout> | undefined;
  /** The box had the keyboard when the window lost it. */
  let boxHeld = false;
  let [askedToFind, searches, askedOver] = [0, 0, ""];
  /** The tab whose next page gets the keyboard: the owner just typed its address and has pressed nothing in Studio since. */
  let next: { readonly tab: number; readonly ofPage: boolean; arrived: boolean } | undefined;
  /** The page that had the keyboard when the window lost it. */
  let held: Page | undefined;
  /** After a page closed itself, no page takes a click for a moment: the owner may be in the middle of a double click. */
  let noClicksUntil = -Infinity;
  /** When Studio closed an empty window in front, so that another page comes forward by itself. */
  let steppedInAt = -Infinity;
  let droppedUntil = 0;
  let toldLast = "";
  let toldAt = 0;
  let telling: ReturnType<typeof setTimeout> | undefined;

  /** Asked with the address as the page would have it, so that one site isn't judged by two spellings. */
  function choose(address: string, opener?: string): Store {
    const url = URL.parse(address);
    return url === null ? stores.own : stores[storeFor(url.href, opener)];
  }

  /** Only for what the owner typed: this is what allows the address. */
  function localStore(place: LocalPlace, ports: StudiosPorts): Store {
    const known = locals.get(place.origin);
    if (known !== undefined) return known;
    const store = newStore("local", `studio-local-${(madeLocals += 1)}`, place, localVet(place, ports, vet));
    locals.set(place.origin, store);
    return store;
  }
  const hints = mayAsk === undefined ? undefined : createSignInHints({ may: mayAsk, mayRead, wants: wantsLogin, changed: () => tellSoon() });
  const hintTabs = new WeakMap<Page, HintTab>();
  function hintTab(tab: Tab, page: Page): HintTab {
    const known = hintTabs.get(page) ?? {
      address: () => (tab.page === page && tab.store === stores.own && page.there && !page.contents.isDestroyed() ? page.contents.getURL() : undefined),
      loading: () => tab.loading,
      ask: (script: string) => asked(page, script),
    };
    hintTabs.set(page, known);
    return known;
  }
  /**
   * The sites from which an ordinary tab went on to another one, or a window did that they opened and can reach. A sign-in there may have
   * gone through that other site. It is remembered for the site and not for the tab: the owner may keep it from another tab, or type an address first.
   */
  const through = new Set<string>();
  const wentThrough = ({ address }: Tab): boolean => through.has(siteAt(address) ?? "") || through.size > mostPlaces;

  const byId = (id: unknown): Tab | undefined => tabs.find((tab) => tab.id === id);
  const byContents = (contentsId: number | undefined): Tab | undefined => tabs.find((tab) => tab.page !== undefined && tab.page.id === contentsId);
  const state = (): OwnTabsState => ({
    open: open ?? null,
    keyboard: keyboard === "page",
    ...(corner === undefined ? {} : { corner: { ...corner } }),
    ...(boxAt === undefined ? {} : { find: inPoints(boxAt) }),
    tabs: tabs.map((tab): OwnTab => {
      const { id, store, page, address, title, loading, trouble, zoom = 1 } = tab;
      const offer = store.name === "own" && page?.there === true && trouble?.instead !== true ? hints?.offered(id) : undefined;
      const login = offer === undefined ? undefined : hints?.login(id);
      const fills = page?.fills !== undefined && page.fills === fillSite(tab) ? page.fills : undefined;
      const history = page === undefined || page.contents.isDestroyed() ? undefined : page.contents.navigationHistory;
      return { id, address: address.slice(0, LONGEST_ADDRESS), title: oneLine(title), loading, page: page?.there === true, back: history?.canGoBack() === true, forward: history?.canGoForward() === true, trouble: trouble ?? null, ...(isEmpty({ page, address } as Tab) ? { empty: true as const } : {}), ...(store.name === "kept" ? { kept: true as const } : {}), ...(store.name === "local" ? { local: true as const } : {}), ...(zoom === 1 ? {} : { zoom: Math.round(zoom * 100) }), ...(offer === undefined ? {} : { offer }), ...(login === undefined ? {} : { login }), ...(fills === undefined ? {} : { fills }), ...(hints !== undefined && id === open && store.name === "own" && wentThrough(tab) ? { through: true as const } : {}) };
    }),
  });
  const tellSoon = (): void => {
    telling ??= setTimeout(() => {
      telling = undefined;
      toldAt = performance.now();
      for (const tab of tabs) if (tab.seen?.address !== tab.address) tab.seen = { address: tab.address, at: toldAt };
      const now = state();
      const words = JSON.stringify(now);
      if (words === toldLast) return;
      toldLast = words;
      tell(now);
    }, Math.max(0, toldAt + TELL_EVERY_MS - performance.now()));
  };
  const changed = (): void => {
    if (corner !== undefined && cornerPage() === undefined) endCorner();
    settle();
    checkFill();
    lookSoon();
    tellSoon();
  };

  // ---- the page's place ------------------------------------------------------------------------------------------------

  function takeAway(): void {
    if (shown === undefined) return;
    const { view, window, small } = shown;
    shown = undefined;
    if (small && !window.isDestroyed()) {
      // Its bar goes too, and the owner may just be pressing something there.
      const [at, bar] = [view.getBounds(), Math.ceil(CORNER_BAR * (studio()?.webContents.getZoomFactor() ?? 1))];
      uncovered = { at: { ...at, y: at.y - bar, height: at.height + bar }, until: performance.now() + HOLD_MS };
    }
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

  // ---- the page in the corner --------------------------------------------------------------------------------------------

  const mayBeInCorner = (tab: Tab | undefined): Page | undefined => (tab?.store === stores.own && tab.trouble?.instead !== true && tab.page?.there === true && !tab.page.contents.isDestroyed() ? tab.page : undefined);
  const cornerPage = (): Page | undefined => (corner === undefined ? undefined : mayBeInCorner(byId(corner.tab)));
  /** The page is in the corner now. It is there to be watched: it gets the wheel, no click and no key. */
  const isSmall = (page: Page): boolean => shown?.small === true && shown.view === page.view;
  function endCorner(): void {
    const page = byId(corner?.tab)?.page;
    corner = undefined;
    cornerAt = null;
    if (page === undefined || page.contents.isDestroyed()) return;
    page.contents.setAudioMuted(false);
    drawAs(page, undefined);
  }
  /** Draws the page as wide as it was, only smaller. Not by zooming: Chromium keeps that for the site, so the owner's other tabs would change too. */
  function drawAs(page: Page, small: Rectangle | undefined): void {
    const [now, size] = [small === undefined ? undefined : `${small.width} ${small.height}`, page.size];
    // Of a page that crashed nothing is drawn, and asking for it could end Studio with it.
    if (page.small === now || page.contents.isCrashed()) return;
    page.small = now;
    if (small === undefined || size === undefined) return page.contents.disableDeviceEmulation();
    const scale = small.width / size.width;
    page.contents.enableDeviceEmulation({ screenPosition: "desktop", screenSize: { width: 0, height: 0 }, viewPosition: { x: 0, y: 0 }, deviceScaleFactor: 0, viewSize: { width: size.width, height: Math.round(small.height / scale) }, scale });
  }

  /** Puts the open tab's page where the window wants it, or the one for the corner, or none. Safe to call at any time. */
  function settle(): boolean {
    const window = studio();
    const small = wanted === null && corner !== undefined;
    const tab = byId(small ? corner?.tab : open);
    const page = tab?.page;
    const at = small ? cornerAt : wanted;
    const place = at === null || window === undefined || window.isDestroyed() ? undefined : placeIn(at, window.webContents.getZoomFactor(), window.getContentBounds());
    const view = page?.there === true && !page.contents.isDestroyed() && (tab?.trouble?.instead ?? false) === false ? page.view : undefined;
    if (small || view === undefined || finding?.tab !== open) endFinding(true);
    if (window === undefined || place === undefined || view === undefined) {
      endFinding(true);
      takeAway();
      return false;
    }
    if (shown !== undefined && (shown.view !== view || shown.window !== window || shown.small !== small)) takeAway();
    // It comes forward right where the owner may be clicking.
    if (!small && shown === undefined && performance.now() - steppedInAt < STEPS_IN_MS) {
      steppedInAt = -Infinity;
      holdClicksAgain();
    }
    const below = !small && (covered || performance.now() < noClicksUntil);
    const moved = shown?.covered !== below;
    if (moved) {
      if (below) window.contentView.addChildView(view, 0);
      else window.contentView.addChildView(view);
      shown = { view, window, covered: below, small };
    }
    if (page !== undefined && !small) page.size = { width: place.width, height: place.height };
    // Before it gets its place, so that it is never laid out as narrow as the corner.
    if (page !== undefined) drawAs(page, small ? place : undefined);
    view.setBounds(place);
    // It is there again, so a press on its bar counts.
    if (small) uncovered = undefined;
    else {
      boxFor(window);
      putBox(window, place, moved);
    }
    if (!small && !below && next?.arrived === true && next.tab === open) {
      next = undefined;
      if (window.isFocused()) page?.contents.focus();
      else held = page;
    }
    return true;
  }

  // ---- the store and its locks -----------------------------------------------------------------------------------------

  const trouble = (tab: Tab | undefined, reason: BrowserReason | OwnTabReason, instead: boolean, site?: string): void => {
    if (tab === undefined) return;
    tab.trouble = { reason: reason === "private-address" && studiosPorts !== undefined ? "not-local" : told(reason), instead, ...(site === undefined ? {} : { site }) };
    changed();
  };
  /** A refusal that leaves the page as it is. */
  const note = (tab: Tab | undefined, reason: BrowserReason | OwnTabReason, site?: string): void => trouble(tab, reason, tab?.page?.there !== true, site);
  /** The same for what a page did by itself: once, until the owner presses something in it. `to`: where it wanted to go. */
  const noteOfPage = (tab: Tab | undefined, reason: BrowserReason | OwnTabReason, to = ""): void => {
    if (tab?.page === undefined || tab.page.noted) return;
    tab.page.noted = true;
    // The owner can type it, a page can't lead there.
    const place = studiosPorts === undefined ? undefined : localPlace(to);
    if (place === undefined) note(tab, reason);
    else note(tab, "local-link", new URL(place.origin).host);
  };

  /** A window without a press isn't opened: the owner is asked, once until they press something in the page. A line that stands isn't replaced. */
  function holdBack(tab: Tab, address: string, opener: string): void {
    // A longer name than any site can have would be told to the window again and again.
    if (tab.page?.there !== true || tab.page.asked || tab.trouble !== undefined || !/^https?:/i.test(address) || refuseIn(tab.store, address) !== undefined || hostOf(address).length > LONGEST_HOST) return;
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
    if (page === undefined || shown?.view !== page.view || shown.covered || shown.small || performance.now() - page.copies >= OWN_PRESS_MS) return false;
    page.copies = -Infinity;
    return true;
  }

  /** Everything a store's pages are held to. No session of a store is handed out without it. */
  function lockStore(of: Store): Session {
    const { name, partition, place, renewed, origins, asked, dropped, barred } = of;
    const store = session.fromPartition(renewed === 0 ? partition : `${partition}-${renewed}`, { cache: false });
    store.setPermissionRequestHandler((contents, permission, decide, { isMainFrame }) => decide(permission === "clipboard-sanitized-write" && isMainFrame && mayCopy(contents)));
    store.setPermissionCheckHandler(() => false);
    store.setDevicePermissionHandler(() => false);
    store.setSpellCheckerEnabled(false);
    store.on("will-download", (event, _item, contents) => {
      event.preventDefault();
      noteOfPage(tabs.find((tab) => tab.page !== undefined && tab.page.contents === contents), "download");
    });
    if (name === "own" && hints !== undefined) {
      store.cookies.on("changed", (_event, { domain = "", session: ends, httpOnly }, _cause, removed) => {
        if (!removed && ends !== true) hints.cookie(siteOf(domain.replace(/^\./, "")), httpOnly === true);
      });
    }
    store.webRequest.onBeforeRequest((details, answer) => {
      const tab = byContents(details.webContentsId);
      if (details.resourceType !== "mainFrame") {
        const web = !/^(data|blob):/i.test(details.url);
        const framed = details.resourceType === "subFrame" || details.resourceType === "object";
        // A frame of another site inside a page of this computer would share its way to it.
        const cancel = web && (refuseIn(of, details.url) !== undefined || (framed && place !== undefined && !isAt(place, details.url)));
        // A page can sit in an `<object>` as well.
        if (web && !cancel && framed) seen(origins, details.url);
        return answer({ cancel });
      }
      const page = tab?.page;
      if (page === undefined) return answer({ cancel: true });
      // A page of this computer stays there. Where it leads elsewhere, `stays` has opened an ordinary tab.
      page.refusal = refuseIn(of, details.url) ?? (place === undefined || isAt(place, details.url) ? undefined : "could-not-load");
      page.heading = page.refusal === undefined ? hostOf(details.url) : undefined;
      if (page.heading === undefined) return answer({ cancel: true });
      if (tab !== undefined && isEmpty(tab)) {
        tab.address = details.url;
        // Until it arrives. A page that was there before may only be going back.
        tab.brought ||= !page.began || isStrange(tab, details.url) || page.ways[0]?.by !== undefined;
        if (!page.began) tab.sent = byPage(details.url);
        if (tab.trouble?.reason === "empty-window") tab.trouble = undefined;
        changed();
      }
      const { hostname, port, protocol } = new URL(details.url);
      if (page.way !== undefined && page.way.request === details.id) page.way.hosts.push(hostname);
      else page.way = { request: details.id, hosts: [hostname] };
      // The proxy judges it again when it connects. Here only so that the owner is told why.
      void (async () => {
        const own = place === undefined || studiosPorts === undefined ? undefined : await studiosOwn(place.port, studiosPorts);
        if (own !== undefined) {
          page.refusal = own;
          return answer({ cancel: true });
        }
        const judged = await of.vet(hostname, Number(port || (protocol === "https:" ? 443 : 80)));
        if (!judged.ok) page.refusal = judged.reason;
        else if (tab?.page === page) seen(origins, details.url);
        answer({ cancel: !judged.ok });
      })();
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
    if (hints !== undefined && tab.store === stores.own && through.size <= mostPlaces) {
      const site = siteOf(host);
      for (const [other, { before }] of tab.visits) if (before !== true && siteOf(other) !== site) through.add(siteOf(other));
      if (tab.opener !== undefined && tab.opener !== site) through.add(tab.opener);
    }
    if (tab.visits.has(host) || tab.visits.size <= mostPlaces) tab.visits.set(host, { first: Math.min(known.first, turn), last: Math.max(known.last, turn) });
  }

  /** Fails when that takes longer than a store may. */
  function inTime(work: Promise<void>): Promise<void> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    return Promise.race([work, new Promise<void>((_done, fail) => (timer = setTimeout(fail, letGoMs, new Error("no answer"))))]).finally(() => clearTimeout(timer));
  }
  /** A new, empty store in place of this one. No page is left that could reach the old one. */
  function replace(of: Store): void {
    // What it still holds is only in memory. If it does answer one day, that goes too.
    of.session?.clearData().catch(() => undefined);
    of.session = undefined;
    // The new one has nothing to wait for.
    of.letGo = undefined;
    of.renewed += 1;
    of.origins.clear();
    of.asked.clear();
    of.dropped.clear();
    of.barred.clear();
  }
  /**
   * Nothing more gets through at once. The port stays taken until the store is led nowhere and has no connection left: another program there
   * would get what the store still sends. If that fails or takes too long, the port stays taken for good, and the store is given up.
   */
  function letGo(of: Store, proxy: GuardProxy, store: Session): void {
    proxy.refuse();
    of.letGo = (async () => {
      try {
        await inTime(store.setProxy(NOWHERE));
        await inTime(store.closeAllConnections());
        proxy.close();
      } catch {
        if (of.session !== store) return;
        if (of === stores.kept && gaveUp !== undefined) gaveUp();
        if (of.session === store) replace(of);
      }
    })();
  }
  function start(of: Store): Promise<{ readonly store: Session; readonly proxy: GuardProxy }> {
    const mine = of.ends;
    const started = (of.started ??= (async () => {
      await of.letGo;
      // Once for each: a second time would hear everything twice.
      const store = (of.session ??= lockStore(of));
      const proxy = await startGuardProxy({
        vet: of.vet,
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
      await inTime(store.setProxy({ ...NOWHERE, proxyRules: `http://127.0.0.1:${proxy.port}` }));
      if (mine !== of.ends) throw new Error("stopped");
      return { store, proxy };
    })());
    started.catch(() => {
      if (mine !== of.ends) return;
      if (of.running !== undefined && of.session !== undefined) letGo(of, of.running, of.session);
      of.running = undefined;
      of.started = undefined;
    });
    return started;
  }

  // ---- filling in a saved login (D333) ------------------------------------------------------------------------------------

  /** The exact site of the tab's page. Never a page of this computer. */
  function lookSite({ store, page, trouble: said }: Tab): string | undefined {
    if (hasLogin === undefined || store.place !== undefined || said?.instead === true || page?.there !== true || page.gone || page.contents.isDestroyed() || page.contents.isCrashed()) return undefined;
    return siteFor(page.contents.getURL());
  }
  /** The same, if a login is saved for it. */
  function fillSite(tab: Tab): string | undefined {
    const site = lookSite(tab);
    return site !== undefined && tab.page !== undefined && hasLogin?.(tab.page.contents.getURL()) === true ? site : undefined;
  }
  let fillLook: ReturnType<typeof setTimeout> | undefined;
  let looking: Page | undefined;
  /** Goes on only while the page in front is one of a site at all. Whether a login is saved for it makes no difference to the page: it can notice the look. */
  function lookSoon(): void {
    const tab = byId(open);
    if (fillLook !== undefined || hasLogin === undefined || tab?.page?.there !== true || tab.store.place !== undefined || !tab.address.startsWith("https:")) return;
    fillLook = setTimeout(() => {
      fillLook = undefined;
      void lookForFill();
      lookSoon();
    }, FILL_LOOK_MS);
  }
  async function lookForFill(): Promise<void> {
    const tab = byId(open);
    const page = tab?.page;
    if (tab === undefined || page === undefined || looking === page || shown?.view !== page.view || shown.small) return;
    const site = lookSite(tab);
    let fills: string | undefined;
    if (site !== undefined && !page.contents.isLoadingMainFrame()) {
      looking = page;
      const answer = await inTimeOr(page.contents.executeJavaScriptInIsolatedWorld(FILL_WORLD, [{ code: LOOK_SCRIPT }]));
      if (looking === page) looking = undefined;
      if (tab.page !== page || page.contents.isDestroyed()) return;
      if (fillSite(tab) === site && mayFill(answer, site)) fills = site;
    }
    if (page.fills === fills) return;
    page.fills = fills;
    tellSoon();
  }
  /** Undefined when a page is stuck, or gone. The reason could quote the script. */
  function inTimeOr(answer: Promise<unknown>): Promise<unknown> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    return Promise.race([answer.catch(() => undefined), new Promise<undefined>((done) => (timer = setTimeout(done, FILL_WITHIN_MS, undefined)))]).finally(() => clearTimeout(timer));
  }

  /** The page, or one that opened its window and can write into it, has a password that Studio filled in. */
  function hasFilled(page: Page): boolean {
    for (let from: Page | undefined = page; from !== undefined; from = from.from) if (from.filled) return true;
    return false;
  }
  /** The page goes. What it wrote into the windows it opened stays there. */
  function leaveFilled(page: Page): void {
    if (!page.filled) return;
    for (const { page: other } of tabs) if (other !== undefined && other !== page && hasFilled(other)) other.filled = true;
    page.filled = false;
  }

  /** The one fill under way. */
  let filling: { readonly tab: Tab; readonly page: Page; readonly site: string; readonly address: string; readonly over: AbortController } | undefined;
  /** The tab is in front, on the Browser screen, and its page is the one the owner pressed for. */
  const mayGoOn = ({ tab, page, site, address }: Omit<NonNullable<typeof filling>, "over">): boolean =>
    byId(open) === tab && tab.page === page && shown?.view === page.view && !shown.small && fillSite(tab) === site && page.contents.getURL() === address && tab.address === address && !page.contents.isLoadingMainFrame();
  function endFill(page?: Page): void {
    if (filling === undefined || (page !== undefined && filling.page !== page)) return;
    const { over } = filling;
    filling = undefined;
    over.abort();
  }
  const checkFill = (): void => void (filling !== undefined && !mayGoOn(filling) && endFill());
  async function fillIn(id: number, site: string): Promise<FillIn | undefined> {
    const tab = byId(id);
    const page = tab?.page;
    if (filling !== undefined || tab === undefined || page === undefined || page.contents.isDestroyed()) return undefined;
    const mine = { tab, page, site, address: page.contents.getURL(), over: new AbortController() };
    if (!mayGoOn(mine)) return undefined;
    filling = mine;
    const holds = (): boolean => {
      checkFill();
      return filling === mine;
    };
    const end = (): void => void (filling === mine && endFill());
    const ask = (code: string): Promise<unknown> => inTimeOr(page.contents.executeJavaScriptInIsolatedWorld(FILL_WORLD, [{ code }]));
    const mark = randomUUID();
    if (!mayFill(await ask(markScript(mark)), site) || !holds()) {
      end();
      return undefined;
    }
    let done = false;
    return {
      over: mine.over.signal,
      end,
      fill: async (username, password) => {
        if (done || !holds()) return "nothing";
        done = true;
        const had = page.filled;
        // Before the page has it, and also if it never says so.
        page.filled = true;
        const said = await ask(fillScript(mark, site, Date.now() + FILL_WITHIN_MS, username, password));
        // Only this answer says that it has none.
        if (said === null && filling === mine) {
          page.filled = had;
          return "nothing";
        }
        return said === "filled" ? "filled" : "unsure";
      },
    };
  }

  // ---- a tab's page ----------------------------------------------------------------------------------------------------

  /** Judged here, before anything is asked for, a refused address leaves the page the owner is on. */
  function stays(tab: Tab, page: Page, event: { readonly url: string; readonly defaultPrevented?: boolean; preventDefault(): void }): void {
    const { url } = event;
    const reason = /^https?:/i.test(url) ? refuseIn(tab.store, url) : "outside-app";
    if (reason === undefined && (tab.store.place === undefined || isAt(tab.store.place, url))) return;
    // One that was stopped already was not the page's to make.
    const stopped = event.defaultPrevented === true;
    event.preventDefault();
    if (reason !== undefined) return noteOfPage(tab, reason, url);
    if (stopped || tab.page !== page) return;
    // From a page of this computer to the web: that is an ordinary tab, as nothing from the web stands in this store.
    if (!page.there) return goesOn(tab, page, url);
    const own = performance.now() - page.pressed < OWN_PRESS_MS;
    page.pressed = -Infinity;
    if (own) newTab(url, tab, true, tab.address);
    else holdBack(tab, url, tab.address);
  }
  /** The tab goes on to where it was sent, as an ordinary one with a new page. */
  function goesOn(tab: Tab, page: Page, url: string): void {
    const { sent } = tab;
    // Chromium tells of the stop before the timer: that isn't an address that nothing came of.
    if (sent !== undefined) sent.going = false;
    // Not from inside the event of the page that this ends. Unless the owner has sent the tab elsewhere since.
    setTimeout(() => {
      if (tab.page !== page || tab.sent !== sent || byId(tab.id) !== tab) return;
      // The site chose this address, also where the owner once typed the same.
      tab.owns = undefined;
      led(tab, url, true);
      void load(tab, url, stores.own, { from: url, byLink: true });
    }, 0);
  }

  /**
   * Whether this may send the page elsewhere. A page from the web can always move itself. The one that opened it may until it has shown
   * its first page, and after that once for each press of the owner's in the page that asks: else it could swap what the owner is looking
   * at. The same goes for a window that is empty again, because the page that opened it can act from inside it.
   */
  function mayMove(page: Page, to: string, by: WebFrameMain | null | undefined): boolean {
    const { from } = page;
    if (from === undefined || !page.began || page.startsFor === to) return true;
    const asks = by === null || by === undefined ? undefined : webContents.fromFrame(by);
    if (asks === page.contents && page.there) return true;
    if ((asks !== page.contents && asks !== from.contents) || performance.now() - from.pressed >= OWN_PRESS_MS) return false;
    from.pressed = -Infinity;
    return true;
  }

  /**
   * Who sent the tab there decides, as with Chromium's cookies: that may be a frame of another site. Where nobody in a page did, it goes by
   * the address that this way set out for: the owner's, or one that the tab was at before.
   */
  function comesTo(tab: Tab, address: string): void {
    const { ways } = tab.page ?? { ways: [] };
    const found = ways.findIndex(({ from }) => isSame(from, address));
    const way = ways[Math.max(found, 0)] ?? { from: tab.address || address, by: undefined };
    const isTyped = ({ from, by }: Way): boolean => by === undefined && isSame(from, tab.owns);
    // The last: a new window whose sender nobody named.
    const isOthers = ({ from, by }: Way): boolean => (!isTyped({ from, by }) && isStrange(tab, from)) || (by === undefined ? siteAt(from) !== siteAt(address) || (tab.brought && !isTyped({ from, by }) && isSame(from, tab.address)) : crosses(by, address));
    // Sent on from one of two: if either is another's, so is this.
    const brought = isOthers(way) || (found < 0 && ways.some(isOthers));
    if (isTyped(way) && !brought) for (const one of [way.from, address]) tab.strange.delete(sumOf(one));
    if (tab.page !== undefined) tab.page.ways = ways.slice(0, Math.max(found, 0));
    led(tab, address, brought);
  }
  const setsOut = (page: Page, from: string, by?: string): void => void (page.ways = [{ from, by }, ...page.ways.filter((way) => !isSame(way.from, from))].slice(0, MOST_WAYS));
  const isStrange = ({ strange }: Tab, address: string): boolean => strange.size > mostPlaces || strange.has(sumOf(address));
  function led(tab: Tab, address: string, brought: boolean): void {
    tab.brought = brought;
    if (brought && tab.strange.size <= mostPlaces) tab.strange.add(sumOf(address));
  }
  /** What holds for the page that stands there, also while the next one is on its way. */
  const byLink = ({ sent, page }: Tab): boolean => (page?.there === true && sent !== undefined && sent.arrived === undefined ? sent.before : sent)?.byLink === true;

  /** Before the owner has done anything in it, a kept tab can be sent on only to where `mayFollow` allows. Elsewhere it goes on as an ordinary tab. */
  function follows(tab: Tab, page: Page, event: { readonly url: string; readonly defaultPrevented?: boolean; preventDefault(): void }): void {
    if (event.defaultPrevented === true || tab.page !== page || tab.store !== stores.kept || tab.sent === undefined || mayFollow(tab.sent.from, event.url, tab.sent.byLink)) return;
    event.preventDefault();
    goesOn(tab, page, event.url);
  }
  /** The owner did something in the page, or in a frame of it. The second half of a double click that opened the tab isn't meant for it. */
  function usedPage(tab: Tab, page: Page): void {
    page.used ||= performance.now() - page.since >= SETTLED_MS;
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

  function zoomBy(tab: Tab, way: "in" | "out" | "reset"): void {
    const page = tab.page;
    if (page?.there !== true || page.contents.isDestroyed() || page.contents.isCrashed()) return;
    const now = tab.zoom ?? 1;
    tab.zoom = way === "reset" ? 1 : ((way === "in" ? ZOOMS.find((one) => one > now) : ZOOMS.findLast((one) => one < now)) ?? now);
    page.contents.setZoomFactor(tab.zoom);
    changed();
  }

  function endFind(page: Page | undefined): void {
    if (page?.find === undefined) return;
    page.find = undefined;
    if (!page.contents.isDestroyed() && !page.contents.isCrashed()) page.contents.stopFindInPage("clearSelection");
  }

  // ---- Find (D315) -------------------------------------------------------------------------------------------------------

  const inPoints = ({ x, y, width, height }: Rectangle): Rectangle => {
    const zoom = studio()?.webContents.getZoomFactor() ?? 1;
    return { x: x / zoom, y: y / zoom, width: width / zoom, height: height / zoom };
  };
  const tellBox = (): void => {
    const found = byId(finding?.tab)?.page?.find?.found;
    box?.is.tell({ asked: askedToFind, over: askedOver, search: searches, ...(found === undefined ? {} : { found }) });
  };
  /** Its own process, made with the first page, so that it is there when the owner asks for it. */
  function boxFor(window: StudioWindow): FindBox | undefined {
    if (box?.window === window) return box.is;
    box?.is.end();
    const is = makeBox?.(window, {
      act: fromBox,
      key: (event, input) => {
        const tab = byId(finding?.tab);
        if (tab !== undefined) onKey(event, input, tab, true);
      },
      pressed: () => void (boxPressedAt = performance.now()),
      focused: () => {
        // It never has it unasked.
        if (finding === undefined) return giveKeyboardBack(false);
        keyboard = "find";
        next = undefined;
        tellSoon();
      },
      gone: () => {
        endFinding(true);
        box = undefined;
      },
    });
    box = is === undefined ? undefined : { window, is };
    return is;
  }
  function openFind(tab: Tab): void {
    const page = tab.page;
    const window = studio();
    // Behind a dialog it would take the keyboard unseen.
    if (dialog || window === undefined || window.isDestroyed() || tab.id !== open || page?.there !== true || page.stills > 0 || page.contents.isDestroyed() || page.contents.isCrashed() || shown?.view !== page.view || shown.small) return;
    const is = boxFor(window);
    if (is === undefined) return;
    askedToFind += 1;
    if (finding === undefined) finding = { tab: tab.id, words: "", match: undefined };
    askedOver = finding.words;
    // The menu it was asked from is still there for a moment.
    settle();
    tellBox();
    next = undefined;
    droppedUntil = 0;
    if (window.isFocused()) is.focus();
    else boxHeld = true;
    tellSoon();
  }
  /** `unasked`: not by the owner's own doing. Otherwise the page has the keyboard next, if it is there to be typed in. */
  function endFinding(unasked: boolean): void {
    if (finding === undefined) return;
    const page = byId(finding.tab)?.page;
    // The second press on its × is not for the page.
    if (boxAt !== undefined && performance.now() < boxPressedAt + HOLD_MS) leftFrom(boxAt);
    finding = boxAt = undefined;
    // Told now and not when it opens again: by then the owner may be typing.
    searches += 1;
    askedOver = "";
    boxHeld = false;
    clearTimeout(boxMoves);
    endFind(page);
    if (keyboard === "find") {
      if (!unasked && page !== undefined && shown?.view === page.view && !shown.covered && !shown.small && !page.contents.isDestroyed() && studio()?.isFocused() === true) page.contents.focus();
      else giveKeyboardBack(unasked);
    }
    box?.is.hide();
    tellBox();
    tellSoon();
  }
  function fromBox(raw: unknown): void {
    if (finding === undefined || typeof raw !== "object" || raw === null) return;
    const { do: what, words, search: of = searches } = raw as Record<string, unknown>;
    if (what === "end") return endFinding(false);
    if (what === "next" || what === "back") return seek(what);
    // Typed behind the last search's words, which are gone from the box by now.
    if (of !== searches) return;
    if (what !== "words" || typeof words !== "string" || words.length > LONGEST_FIND || words === finding.words) return;
    finding.words = words;
    if (words === "") {
      endFind(byId(finding.tab)?.page);
      finding.match = undefined;
      settle();
      return tellBox();
    }
    seek();
  }
  /** `way`: on from the one the page shows. Without it the search begins anew. */
  function seek(way?: "next" | "back"): void {
    const page = byId(finding?.tab)?.page;
    if (finding === undefined || finding.words === "" || page?.there !== true || page.stills > 0 || page.contents.isDestroyed() || page.contents.isCrashed()) return;
    const on = way !== undefined && page.find !== undefined;
    // Other words, with the last ones still marked: Chromium would find a match above, and not scroll back to it.
    if (!on) endFind(page);
    page.find = { found: on ? page.find?.found : undefined, request: -1, at: performance.now() };
    page.find.request = page.contents.findInPage(finding.words, { forward: way !== "back", findNext: !on });
    tellBox();
  }
  const leftFrom = (at: Rectangle): void => void (boxLeft = [...boxLeft.filter(({ until }) => performance.now() < until), { at, until: performance.now() + HOLD_MS }]);
  /** Whether a press in a page is one for the box, which was there a moment ago. */
  function meantForBox({ x, y, globalX, globalY }: MouseInputEvent, view: Rectangle): boolean {
    const window = studio();
    boxLeft = boxLeft.filter(({ until }) => performance.now() < until);
    if (boxLeft.length === 0 || window === undefined || window.isDestroyed()) return false;
    if (globalX === undefined || globalY === undefined) return true;
    // Either will do: a frame of another site counts from its own corner, and a screen with a scale can count in other points.
    const frame = window.getContentBounds();
    const places = [[globalX - frame.x, globalY - frame.y], [view.x + x, view.y + y]] as const;
    return boxLeft.some(({ at }) => places.some(([right, down]) => right >= at.x && down >= at.y && right < at.x + at.width && down < at.y + at.height));
  }
  /** `again`: the page was just put on top. */
  function putBox(window: StudioWindow, page: Rectangle, again: boolean): void {
    if (finding === undefined) return;
    const zoom = window.webContents.getZoomFactor();
    // It doesn't go from under a mouse that goes on from one to the next.
    const stays = boxPressedAt + HOLD_MS - performance.now();
    clearTimeout(boxMoves);
    if (finding.match !== finding.aside) {
      if (stays > 0) boxMoves = setTimeout(() => settle() && tellSoon(), stays + 10);
      else {
        const right = window.getContentBounds().width;
        const [was, will] = [findPlace(page, right, zoom, finding.aside), findPlace(page, right, zoom, finding.match)];
        if (was.x !== will.x || was.y !== will.y) leftFrom(was);
        finding.aside = finding.match;
      }
    }
    boxAt = findPlace(page, window.getContentBounds().width, zoom, finding.aside);
    // A page that isn't covered lies above Studio's drawing, so what is below that is below the page too.
    boxFor(window)?.put(boxAt, zoom, !boxCovered ? "top" : shown?.covered === true ? 1 : 0, again);
  }

  /** `inBox`: pressed in Find's box, so the page has no part in it. */
  function onKey(event: { preventDefault(): void }, input: Input, tab: Tab, inBox = false): void {
    if (!inBox && input.type === "keyDown" && !input.isAutoRepeat && input.key === "Enter") pressedIn(tab.page);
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
    const size = ZOOM_KEYS[key];
    if (size !== undefined) {
      event.preventDefault();
      return zoomBy(tab, size);
    }
    if (!STUDIOS_KEYS.test(key) || (key === FIND_KEY && input.shift)) return;
    event.preventDefault();
    // Not by way of the window: what is typed right after it is meant for the box.
    if (key === FIND_KEY) return input.isAutoRepeat ? undefined : openFind(tab);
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

  /** `given`: a window that Chromium made for a page, and that page if the two can reach each other. */
  function makePage(tab: Tab, store: Session, proxy: GuardProxy, given?: { readonly contents: WebContents; readonly from: Page | undefined }): Page {
    // Given again for a window that Chromium made: with the page alone some of them are lost.
    const view = new WebContentsView({ ...(given === undefined ? {} : { webContents: given.contents }), webPreferences: limitsOf(store) });
    const contents = view.webContents;
    const page: Page = { view, contents, id: contents.id, there: false, gone: false, fills: undefined, filled: false, stills: 0, find: undefined, heading: undefined, refusal: undefined, way: undefined, noted: false, pressed: -Infinity, copies: -Infinity, clicked: -Infinity, down: "no", asked: false, heldBack: undefined, from: given?.from, led: false, began: false, startsFor: undefined, ways: [], since: -Infinity, used: false, left: false, size: undefined, small: undefined };
    const live = (): boolean => tab.page === page;
    const update = (change: () => void) => (): void => {
      if (!live()) return;
      change();
      changed();
    };
    contents.setWebRTCIPHandlingPolicy("disable_non_proxied_udp");
    contents.setZoomMode("isolated");
    if (tab.zoom !== undefined) contents.setZoomFactor(tab.zoom);
    noDragging(contents);
    const home = studio();
    if (home !== undefined && !home.isDestroyed()) giveTo(contents, home);
    contents.setWindowOpenHandler((asked) => {
      const { url, disposition, referrer, features } = asked;
      const own = !isSmall(page) && performance.now() - page.pressed < OWN_PRESS_MS;
      page.pressed = -Infinity;
      if (!live()) return { action: "deny" };
      if (own && tab.store === stores.own && tabs.length < MOST_TABS && !TAKES_OVER.test(features) && (EMPTY.test(url) || refuse(url) === undefined)) return letOpen(tab, page, store, proxy, asked);
      if (own) newTab(url, tab, disposition !== "background-tab", referrer.url);
      else holdBack(tab, url, referrer.url);
      return { action: "deny" };
    });
    // Asked before the page gets it, too: `input-event` tells neither of a frame of another site nor of a key that Studio takes.
    const inUse = (): void => void (live() && tab.store === stores.kept && used());
    contents.on("before-mouse-event", (event, mouse) => {
      const { type, button } = mouse;
      if (isSmall(page)) return void (WATCHES.test(type) || event.preventDefault());
      if (type === "mouseDown" && meantForBox(mouse, view.getBounds())) {
        page.down = "before";
        event.preventDefault();
        // A press can bring the page the keyboard, even if the page never hears of it.
        if (finding !== undefined && !boxCovered) box?.is.focus();
        return;
      }
      inUse();
      if (type === "mouseDown") {
        page.clicked = performance.now();
        page.down = "here";
      }
      // A "Sign in with …" button is often a frame of another site. A press there counts for a window, never for a copy.
      if (type === "mouseUp" && button !== "right" && page.down !== "before") page.pressed = performance.now();
    });
    contents.on("input-event", (_event, input) => {
      if (isSmall(page)) return;
      inUse();
      if (input.type === "mouseDown") {
        page.clicked = performance.now();
        page.down = "here";
      }
      if (input.type !== "mouseUp") return;
      if (page.down !== "before" && (input as MouseInputEvent).button !== "right") pressedIn(page);
      page.down = "no";
    });
    contents.on("before-input-event", (event, input) => {
      if (isSmall(page)) return event.preventDefault();
      inUse();
      onKey(event, input, tab);
      if (input.type === "keyDown" && !MODIFIER.test(input.key) && tab.page === page && tab.store === stores.own) hints?.typed(tab.id, hintTab(tab, page), input.isAutoRepeat ? undefined : input.key);
    });
    contents.on("before-mouse-event", (_event, { type, button }) => {
      if (type === "mouseDown" && button !== "right" && !isSmall(page) && tab.page === page && tab.store === stores.own) hints?.pressed(tab.id, hintTab(tab, page));
    });
    contents.on("before-mouse-event", (_event, { type, button }) => type === "mouseDown" && button !== "right" && !isSmall(page) && page.down !== "before" && usedPage(tab, page));
    contents.on("before-input-event", (_event, input) => !isSmall(page) && input.type === "keyDown" && !input.isAutoRepeat && !menuChord(input) && !MODIFIER.test(input.key) && usedPage(tab, page));
    contents.on("focus", () => {
      if (isSmall(page)) return giveKeyboardBack(false);
      keyboard = "page";
      tellSoon();
    });
    // It comes before `will-navigate`, and for every way: also for those that no page began.
    contents.on("did-start-navigation", ({ url, isMainFrame, isSameDocument }) => {
      if (isMainFrame) endFill(page);
      if (!isMainFrame || isSameDocument || (page.startsFor !== undefined && EMPTY.test(url))) return;
      setsOut(page, url);
    });
    contents.on("will-navigate", (event) => {
      // Stopped between Studio's own step and the page's first move.
      if (page.startsFor === event.url && tab.sent?.stopped === true) return event.preventDefault();
      // A frame that is gone by now may have been anybody's.
      setsOut(page, event.url, page.startsFor === event.url ? undefined : (event.initiator?.origin ?? "null"));
      if (mayMove(page, event.url, event.initiator)) stays(tab, page, event);
      else event.preventDefault();
      // Studio's own step from the empty page to where the tab was sent.
      if (page.startsFor === event.url) page.startsFor = undefined;
      else follows(tab, page, event);
    });
    contents.on("will-redirect", (event) => {
      if (!event.isMainFrame) return;
      stays(tab, page, event);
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
        // The empty page only, and what it is for comes next.
        if (page.startsFor !== undefined) return;
        tab.loading = false;
        // Nobody else would ever fill it.
        if (page.left && isBare(tab)) {
          if (open === tab.id) steppedInAt = performance.now();
          return close(tab);
        }
        if (!contents.isLoadingMainFrame()) page.way = undefined;
        // Stopped, a file, or answered with nothing: the page from before is still the one in use.
        if (page.there && tab.sent?.going === true && tab.sent.arrived === undefined && !contents.isLoadingMainFrame()) tab.sent = tab.sent.before;
        hints?.moved(tab.id, hintTab(tab, page), tab.address, false);
        // On the next page the same words are looked for again. Where they were found, the page stays at the one it shows.
        if (finding?.tab === tab.id && (page.find?.found?.of ?? 0) === 0) seek();
        // Stopped, or answered with nothing, before there was a page.
        if (!page.there && tab.address !== "") tab.trouble ??= { reason: "could-not-load", instead: true };
      }),
    );
    contents.on("page-title-updated", (_event, title) => {
      if (!live() || !page.there) return;
      tab.title = title;
      tellSoon();
    });
    contents.on("did-navigate", (_event, address) => {
      // The next page can have another process, which knows nothing of the size.
      page.gone = false;
      leaveFilled(page);
      page.fills = undefined;
      endFill(page);
      if (page.small !== undefined) page.small = UNKNOWN;
      endFind(page);
      if (finding?.tab === tab.id) finding.match = undefined;
      if (page.startsFor !== undefined && EMPTY.test(address)) return;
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
      if (live() && tab.trouble?.reason === "window" && shown?.view === view && !shown.covered && !shown.small) holdClicksAgain();
      // Another document stands here, so nobody is left who could fill the empty windows of the one before.
      if (live()) closeEmpty(page);
      update(() => {
        page.there = /^https?:/i.test(address);
        page.began ||= page.there;
        if (page.there) comesTo(tab, address);
        else page.ways = [];
        // The tab went on. If another page sends it back there, that is no longer the owner's doing.
        if (page.there && !isSame(address, tab.owns)) tab.owns = undefined;
        [page.since, page.used] = [performance.now(), false];
        page.heldBack = undefined;
        tab.address = page.there ? address : "";
        if (!page.there) sayEmpty(tab, page);
        // Chromium tells of a title only when it changes: not after "Load again", nor for a page gone back to.
        tab.title = page.there ? titleIn(contents.getTitle(), address) : "";
        tab.trouble = undefined;
        tab.loading = contents.isLoading();
        hints?.moved(tab.id, hintTab(tab, page), tab.address, true);
      })();
    });
    contents.on("did-navigate-in-page", (_event, address, isMainFrame) => {
      // A page can give an empty window an address without loading anything.
      if (isMainFrame) endFill(page);
      if (!isMainFrame || !live() || !page.there) return;
      // Where the page changes its own address, the site leads on, but only once the owner uses it.
      led(tab, address, isStrange(tab, address) || (tab.brought && !page.used));
      const on = !isSame(address, tab.address);
      // Other content may stand here now, so Find begins anew. Not where the search itself moved the page, and the page wrote
      // down how far it is: Find would never get past the first one.
      const anew = page.find !== undefined && performance.now() - page.find.at >= FIND_MOVES_MS && address.split("#")[0] !== tab.address.split("#")[0];
      tab.address = address;
      hints?.moved(tab.id, hintTab(tab, page), address, on);
      if (anew && finding?.tab === tab.id) {
        endFind(page);
        seek();
      }
      tellSoon();
    });
    const failed = (_event: unknown, code: number, _text: string, address: string, isMainFrame: boolean): void => {
      if (!isMainFrame || code === ABORTED || !live()) return;
      // What the view holds now is Chromium's own error page.
      page.there = false;
      comesTo(tab, address);
      // Never a place on this computer that the owner didn't type: Enter on what stands in the field would then allow it.
      tab.address = studiosPorts !== undefined && isOtherPlace(tab.store, address) ? "" : address;
      tab.title = "";
      tab.loading = false;
      trouble(tab, page.refusal ?? (code <= -200 && code > -300 ? "bad-certificate" : tab.store.place !== undefined ? "no-answer" : code === -105 ? "not-found" : "could-not-load"), true);
    };
    contents.on("did-fail-provisional-load", failed);
    // Alone, it tells of a page that broke off halfway: what came of it stays.
    contents.on("did-fail-load", (event, code, text, address, isMainFrame) => void (page.there || failed(event, code, text, address, isMainFrame)));
    contents.on("found-in-page", (_event, { requestId, activeMatchOrdinal: at, matches: of, finalUpdate, selectionArea }) => {
      // An answer to what was looked for before is late. One that isn't the last can still say too few.
      if (page.find?.request !== requestId || finding?.tab !== tab.id || shown?.view !== view) return;
      if (selectionArea.width > 0 || (of === 0 && finalUpdate)) {
        const { x, y } = view.getBounds();
        finding.match = of === 0 ? undefined : { ...selectionArea, x: selectionArea.x + x, y: selectionArea.y + y };
        settle();
        tellSoon();
      }
      if (!finalUpdate) return;
      page.find.found = { at, of };
      tellBox();
    });
    contents.on("render-process-gone", () => {
      page.find = undefined;
      endFill(page);
      if (!live()) return;
      page.startsFor = undefined;
      page.gone = true;
      // Nothing comes after a sign-in there any more.
      hints?.gone(tab.id);
      closeEmpty(page);
      trouble(tab, "crashed", true);
    });
    // A page may close itself. Then its tab closes, as in any browser.
    contents.on("destroyed", () => {
      if (!live()) return;
      // Not for a page out of sight, nor again for the next one in a row unless the owner just clicked in it: they could keep the owner
      // from clicking.
      if (shown?.view === view && !shown.covered && !shown.small) {
        next = undefined;
        if (performance.now() - page.clicked < CLICKED_MS) holdClicks();
        else holdClicksAgain();
      }
      close(tab);
    });
    menu(contents);
    return page;
  }

  /** Chromium makes the window itself, so that the two pages can reach each other if the page asked for that. It is a tab with every limit before it asks for anything. */
  function letOpen(after: Tab, opener: Page, store: Session, proxy: GuardProxy, { url, disposition, referrer }: HandlerDetails): WindowOpenHandlerResponse {
    return {
      action: "allow",
      // Which ones go with their opener is decided in `closeEmpty`.
      outlivesOpener: true,
      overrideBrowserWindowOptions: { webPreferences: limitsOf(store) },
      createWindow: (options) => {
        const { webContents: contents } = options as { readonly webContents: WebContents };
        const from = contents.opener === null ? undefined : opener;
        opener.led ||= from !== undefined;
        const tab = addTab(stores.own, after, disposition !== "background-tab", EMPTY.test(url) ? "" : url);
        tab.loading = true;
        if (from !== undefined) tab.opener = siteAt(from.contents.getURL());
        if (tab.address !== "") {
          // A site can leave its name out, so this isn't remembered before it is known who sent it.
          tab.brought = crosses(referrer.url, url);
          tab.sent = byPage(url);
        }
        tab.page = makePage(tab, store, proxy, { contents, from });
        if (tab.address === "") sayEmpty(tab, tab.page);
        changed();
        // The page that asked went between the question and the window.
        if (after.page !== opener || byId(after.id) !== after) setTimeout(() => tab.page?.contents === contents && close(tab), 0);
        return contents;
      },
    };
  }
  function sayEmpty(tab: Tab, page: Page): void {
    setTimeout(() => {
      if (tab.page === page && isEmpty(tab) && byId(tab.id) === tab && tab.trouble === undefined) trouble(tab, "empty-window", true);
    }, EMPTY_MS);
  }
  /**
   * The windows this page opened that are still empty: nobody else would ever fill them. `gone`: the page is ended, not only on to the
   * next one. Then those still loading go too, because what stands in them is that page's own and would outlive it.
   */
  function closeEmpty(from: Page, gone = false): void {
    for (const tab of tabs.filter((other) => other.page?.from === from)) {
      if (tab.page !== undefined) tab.page.left = true;
      if (!isEmpty(tab) && !isBare(tab) && !(gone && tab.loading && tab.page?.there !== true)) continue;
      if (open === tab.id) steppedInAt = performance.now();
      close(tab);
    }
  }

  /** `into`: the store to load it in. Another than the tab's own is only ever for an address the owner typed. `afresh`: no page that could reach the one before reaches this one. The same goes for what Studio loads for a page: the other could step in on the way. */
  async function load(tab: Tab, address: string, into = tab.store, from: Pick<Sent, "from" | "byLink"> = { from: address, byLink: false }, afresh = false): Promise<void> {
    const reason = refuseIn(into, address);
    if (reason !== undefined) {
      if (tab.page?.there !== true) tab.address = "";
      return note(tab, reason);
    }
    const other = tab.store !== into;
    const chosen = !isSame(address, tab.owns);
    if (other || ((afresh || chosen) && (tab.page?.from !== undefined || tab.page?.led === true))) {
      // A page can't be moved: the new store gets a new one, and the way back goes with the old.
      end(tab);
      tab.store = into;
      tab.title = "";
      if (other) tab.visits = new Map();
    }
    const sent: Sent = { from: from.from, byLink: from.byLink, before: tab.sent?.arrived === undefined ? tab.sent?.before : tab.sent, going: false, arrived: undefined };
    tab.sent = sent;
    tab.waiting = false;
    tab.trouble = undefined;
    tab.loading = true;
    if (tab.page !== undefined) tab.page.noted = tab.page.asked = false;
    // Of a page that crashed nothing is left to go back to: what counts is where the owner goes now.
    if (tab.page?.gone === true) tab.page.there = false;
    if (tab.page?.there !== true) {
      tab.address = address;
      if (!chosen) tab.brought = false;
    }
    changed();
    const { ends } = into;
    /** The owner stopped it or sent the tab elsewhere, the tab is gone or went to the other store, or its store was ended meanwhile. */
    const over = (): boolean => sent.stopped === true || tab.sent !== sent || byId(tab.id) !== tab || tab.store !== into || into.ends !== ends;
    try {
      const { store, proxy } = await start(into);
      if (over()) return;
      const page = (tab.page ??= makePage(tab, store, proxy));
      // Chromium tells a site who sent for its page. For an address that Studio loads it says: the owner. Then the site gets all its
      // cookies, also those it keeps from other sites. So what a page chose starts from an empty page, which is no site's.
      page.startsFor = chosen ? address : undefined;
      setsOut(page, address);
      // It rejects for what the page's own events have told already.
      if (page.startsFor === undefined) {
        sent.going = true;
        await page.contents.loadURL(address).catch(() => undefined);
        return;
      }
      await page.contents.loadURL("about:blank").catch(() => undefined);
      if (over() || tab.page !== page || page.startsFor !== address || page.contents.isDestroyed()) return;
      sent.going = true;
      void page.contents.mainFrame.executeJavaScript(`window.location.replace(${JSON.stringify(address)})`).catch(() => undefined);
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
    // A page of this computer can open another of its own place, and no other page can.
    const store = after?.store.name === "kept" && address !== undefined && opener !== "" ? choose(address, opener) : after?.store.place !== undefined && address !== undefined && isAt(after.store.place, address) ? after.store : stores.own;
    // A window a page opens on an address that isn't the web says so where the owner is, and opens nothing.
    const reason = address === undefined ? undefined : refuseIn(store, address);
    if (reason !== undefined) return noteOfPage(after, reason, address);
    const tab = addTab(store, after, show);
    // Here the page that asked is known to be of the same site, so that site may have all its cookies. Chromium takes the same name without
    // encryption for another site.
    if (store === stores.kept && address !== undefined && new URL(address).protocol === URL.parse(opener)?.protocol) tab.owns = address;
    if (address !== undefined) led(tab, address, crosses(opener, address));
    if (address === undefined) changed();
    else void load(tab, address, store, { from: address, byLink: opener !== "" });
  }
  /**
   * `after`: the tab whose page wants it. Whoever was in that page is in the new one. If the owner went to another tab since their press,
   * it opens behind that one, and the keyboard stays where it is.
   */
  function addTab(store: Store, after: Tab | undefined, show: boolean, address = ""): Tab {
    const tab: Tab = { id: nextId, store, sent: undefined, visits: new Map(), turn: 0, page: undefined, address, title: "", loading: false, trouble: undefined, waiting: false, owns: undefined, brought: false, strange: new Set() };
    nextId += 1;
    const at = after === undefined ? tabs.length : tabs.indexOf(after) + 1;
    tabs = [...tabs.slice(0, at), tab, ...tabs.slice(at)];
    const front = show && (after === undefined || after.id === open);
    if (front) open = tab.id;
    if (front && after !== undefined && keyboard === "page") next = { tab: tab.id, ofPage: true, arrived: false };
    return tab;
  }

  function end(tab: Tab): void {
    const { page } = tab;
    hints?.gone(tab.id);
    tab.page = undefined;
    if (page === undefined) return;
    endFill(page);
    leaveFilled(page);
    if (shown?.view === page.view) takeAway();
    if (!page.contents.isDestroyed()) page.contents.close({ waitForBeforeUnload: false });
    closeEmpty(page, true);
  }
  /** Who comes forward for a tab that goes: the next one, then the one before. Never one that waits, because only the owner's pick loads it. */
  function nextTo(id: number | undefined, stays: (tab: Tab) => boolean): number | undefined {
    const at = tabs.findIndex((tab) => tab.id === id);
    const may = (tab: Tab): boolean => stays(tab) && !tab.waiting;
    return (tabs.slice(at + 1).find(may) ?? tabs.slice(0, at).findLast(may))?.id;
  }
  function close(tab: Tab): void {
    // After a window that a page opened the owner is back at that page.
    if (open === tab.id) open = (tab.page?.from === undefined ? undefined : tabs.find((other) => other.page === tab.page?.from))?.id ?? nextTo(tab.id, (other) => other !== tab);
    tabs = tabs.filter((other) => other !== tab);
    end(tab);
    changed();
  }

  function go(tab: Tab, way: "back" | "forward"): void {
    if (tab.page === undefined || tab.page.contents.isDestroyed()) return;
    tab.page.noted = tab.page.asked = false;
    const history = tab.page.contents.navigationHistory;
    if ( !(way === "back" ? history.canGoBack() : history.canGoForward())) return;
    // Where it was sent before no longer counts.
    tab.page.startsFor = undefined;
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
      if (tab.waiting) return void load(tab, tab.address, tab.store, { from: tab.address, byLink: byLink(tab) });
      return changed();
    }
    if (what === "close") return close(tab);
    if (what === "zoom") {
      const { way } = raw as Record<string, unknown>;
      return way === "in" || way === "out" || way === "reset" ? zoomBy(tab, way) : undefined;
    }
    if (what === "find") return openFind(tab);
    if (what === "outside") {
      const { address } = raw as Record<string, unknown>;
      // Only a page the owner has in front of them. Nothing but the address goes.
      if (tab.id !== open || tab.page?.there !== true) return;
      // Only the address they saw, and for long enough: a page can go elsewhere just as they press. Of a very long one the window has only
      // the beginning, so they can't have seen it.
      const saw = address === tab.address && address.length <= LONGEST_ADDRESS && tab.seen?.address === tab.address && performance.now() - tab.seen.at >= TOO_SOON_MS;
      if (!saw || !/^https?:/i.test(tab.address) || refuseIn(tab.store, tab.address) !== undefined) return note(tab, "no-other-browser");
      return void outside(tab.address).catch(() => note(byId(tab.id), "no-other-browser"));
    }
    if (what === "corner") {
      // Only the tab the owner has in front of them, and only by their press.
      const page = mayBeInCorner(tab);
      if (tab.id !== open || page?.size === undefined || corner?.tab === tab.id) return;
      if (corner !== undefined) endCorner();
      corner = { tab: tab.id, muted: false };
      next = undefined;
      // The last press in the page was for what it was then.
      page.pressed = page.copies = -Infinity;
      return changed();
    }
    if (what === "corner-end" || what === "corner-mute") {
      if (corner?.tab !== tab.id) return;
      if (what === "corner-mute") {
        tab.page?.contents.setAudioMuted((corner.muted = !corner.muted));
        return changed();
      }
      endCorner();
      changed();
      // The owner sees it go, so the next press is meant for what is there.
      uncovered = undefined;
      return undefined;
    }
    if (what === "open") {
      // The window shows a very long address cut; pressing Enter on it means the whole one.
      const engine = search();
      const unchanged = words === tab.address.slice(0, LONGEST_ADDRESS) && words !== "";
      const wanted = unchanged ? tab.address : typeof words === "string" && words.length <= LONGEST_TYPED ? addressFor(words, engine) : undefined;
      if (wanted === undefined) return;
      // As Chromium writes it: `owns` is compared with where the page arrives, and "bank.example" arrives at "https://bank.example/".
      const address = URL.parse(wanted)?.href ?? wanted;
      next = { tab: tab.id, ofPage: false, arrived: false };
      // Another way begins. Where the tab was before has nothing to do with where it goes now.
      if (!unchanged && refuse(address) === undefined) tab.visits = new Map([...tab.visits].map(([host, visit]) => [host, { ...visit, before: true }]));
      // The page may have chosen the address that stands there, so Enter alone doesn't take it into the kept store. Out of it, it may.
      // Nor do words: the owner named no site, and what a search finds has no business beside the kept sign-ins.
      tab.owns = address;
      // The owner's typing is what allows a page of this computer. Enter on what stands there already is that only where it was allowed.
      const place = studiosPorts === undefined || (unchanged && isOtherPlace(tab.store, address)) ? undefined : localPlace(address);
      if (place !== undefined && studiosPorts !== undefined) return void load(tab, address, localStore(place, studiosPorts), { from: address, byLink: false }, true);
      const ordinary = unchanged ? tab.store !== stores.kept : isSearch(address, engine);
      return void load(tab, address, ordinary ? stores.own : choose(address), { from: address, byLink: false }, true);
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
    if (what === "stop") {
      // Said here, because Chromium tells of an end but not of whose doing it was. Without a page yet, `load` sees that it is over.
      if (tab.loading && (tab.page?.there !== true || tab.page.gone) && tab.address !== "") {
        if (tab.sent !== undefined) tab.sent.stopped = true;
        tab.loading = false;
        trouble(tab, "stopped", true);
      }
      return tab.page?.contents.stop();
    }
    if (what === "not-now") return hints?.answered(tab.id);
    if (what === "dismiss" && tab.trouble?.instead === false) {
      tab.trouble = undefined;
      if (tab.page !== undefined) tab.page.heldBack = undefined;
      return changed();
    }
    // What failed never became a page that could be loaded again.
    if (what === "reload" && tab.trouble?.instead === true && (tab.trouble.reason !== "crashed" || tab.page?.there !== true)) return void (tab.address !== "" && load(tab, tab.address, tab.store, tab.sent ?? { from: tab.address, byLink: false }));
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
    if (store === stores.own) through.clear();
    store.ends += 1;
    closeAll((tab) => tab.store === store, () => {
      if (store.running !== undefined && store.session !== undefined) letGo(store, store.running, store.session);
      store.running = undefined;
      store.started = undefined;
    });
  }

  /** Ends the tabs of this computer's pages and forgets what was allowed, with everything those pages stored. */
  function endLocals(): void {
    for (const store of locals.values()) {
      endStore(store);
      store.session?.clearData().catch(() => undefined);
    }
    locals.clear();
  }

  const mute = (muted: boolean): void => {
    for (const { page } of tabs) if (page !== undefined && !page.contents.isDestroyed()) page.contents.setAudioMuted(muted);
  };

  const asked = (page: Page, code: string): Promise<unknown> => page.contents.executeJavaScriptInIsolatedWorld(TEXT_WORLD, [{ code }]).catch(() => undefined);

  /**
   * Asks something of the open tab's page, for the window alone: never of a kept tab, nor where the site forbids it. What came counts
   * only if the page is still the one at `address`. `limit` ends the wait for a page that is stuck.
   */
  async function ofPage<T>(id: unknown, address: unknown, ask: (page: Page, limit: <A>(answer: Promise<A>) => Promise<A | undefined>) => Promise<T>, read: (got: T, after: string) => OwnPageText | OwnPageStill): Promise<OwnPageText | OwnPageStill> {
    const tab = byId(open);
    const page = tab?.page;
    const unread = { ok: false, why: "unread" } as const;
    if (tab === undefined || tab.id !== id || tab.store === stores.kept || tab.trouble?.instead === true || page === undefined || page.contents.isDestroyed()) return unread;
    const before = page.contents.getURL();
    const no = mayNotRead(before) ?? (hasFilled(page) ? ({ ok: false, why: "password" } as const) : undefined);
    if (no !== undefined) return no;
    // A page can lead the tab elsewhere between the owner's click and this. Then it isn't the one they were shown.
    if (!isPage(before, address)) return unread;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<undefined>((done) => (timer = setTimeout(done, READ_MS, undefined)));
    const got = await ask(page, (answer) => Promise.race([answer, late])).catch(() => undefined);
    clearTimeout(timer);
    if (got === undefined || tab.page !== page || page.contents.isDestroyed()) return unread;
    // Studio filled one in meanwhile.
    if (hasFilled(page)) return { ok: false, why: "password" };
    // Where it is now: what came counts only if it came from there.
    const after = page.contents.getURL();
    return mayNotRead(after) ?? (isPage(after, address) ? read(got, after) : unread);
  }

  /** The page's picture with its fields covered, and its parts. Taken again when something moved meanwhile. */
  async function takeStill(page: Page, limit: <A>(answer: Promise<A>) => Promise<A | undefined>): Promise<OwnPageStill> {
    // Find's marks are no part of the page. They are gone before the first look at it, which waits until it is drawn anew.
    endFinding(true);
    const laid = async (): Promise<Laid | Extract<OwnPageStill, { ok: false }>["why"]> => readLaid(await limit(asked(page, PAGE_STILL_SCRIPT)), page.contents.getURL());
    const drawn = async (): Promise<boolean> => (await limit(asked(page, PAGE_DRAWN_SCRIPT))) === true;
    if (!(await drawn())) return { ok: false, why: "unread" };
    let before = await laid();
    for (let tries = 0; tries < STILL_TRIES; tries++) {
      if (typeof before === "string") return { ok: false, why: before };
      // The picture can be of the frame before: that one must already show what was just said.
      const window = studio();
      if (window === undefined || window.isDestroyed() || !(await drawn())) return { ok: false, why: "unread" };
      const taken = await limit(page.contents.capturePage());
      const after = await laid();
      if (taken === undefined || taken.isEmpty() || typeof after === "string") return { ok: false, why: typeof after === "string" ? after : "unread" };
      // One that the page has and the script didn't find is in a part that the page keeps closed, so nothing says where.
      if (page.contents.mainFrame.frames.length > after.frames) return { ok: false, why: "unread" };
      if (atRest(before, after)) {
        // In the points of Studio's window, which the owner can make larger.
        const [bounds, zoom] = [page.view.getBounds(), window.webContents.getZoomFactor()];
        // One pixel for each: what the owner sees here is what goes, and more would bring Claude nothing.
        const picture = taken.resize({ width: Math.round(bounds.width / zoom), height: Math.round(bounds.height / zoom), quality: "best" });
        const bytes = Buffer.from(picture.toBitmap());
        const size = picture.getSize();
        if (bytes.length !== size.width * size.height * 4) return { ok: false, why: "unread" };
        coverUp(bytes, size, after);
        return { ok: true, picture: nativeImage.createFromBitmap(bytes, size).toDataURL(), ...size, scale: (size.width / after.width) * after.scale, parts: partsIn(after, size) };
      }
      before = after;
    }
    return { ok: false, why: "unread" };
  }

  return {
    state,
    act,
    put: (place, cover, inCorner, findFree) => {
      if (inCorner === true) {
        cornerAt = place ?? null;
        return settle() && shown?.small === true;
      }
      // The owner is back on the Browser screen, where the page is whole.
      const back = wanted === null && place !== null && place !== undefined && corner !== undefined;
      if (back) {
        endCorner();
        tellSoon();
      }
      wanted = place ?? null;
      // Anything but the one word that says it is free puts the page below.
      covered = cover !== "none";
      dialog = cover === "dialog";
      // It can stand beside the page, where a menu can lie over it alone. Until the window has seen where it is, it is as covered as the page.
      boxCovered = dialog || (typeof findFree === "boolean" ? !findFree : covered);
      const there = settle() && shown?.small === false;
      checkFill();
      // The owner went there, so what they press is meant for this screen.
      if (back) uncovered = undefined;
      // Nobody types into what they don't see.
      if ((dialog && keyboard !== "studio") || (findFree === false && keyboard === "find")) giveKeyboardBack(true);
      return there;
    },
    read: async (id, address) => (await ofPage(id, address, (page, limit) => limit(asked(page, PAGE_TEXT_SCRIPT)), (raw, after) => cleanPageText(raw, after))) as OwnPageText,
    still: async (id, address) => {
      const page = typeof id === "number" ? byId(id)?.page : undefined;
      if (page !== undefined) page.stills += 1;
      try {
        return (await ofPage(id, address, takeStill, (taken) => taken)) as OwnPageStill;
      } finally {
        if (page !== undefined) page.stills -= 1;
      }
    },
    swipe: (way) => {
      const tab = byId(open);
      if (shown === undefined || shown.small || tab === undefined) return false;
      if (!shown.covered) go(tab, way);
      return true;
    },
    attend: (window) => {
      const forget = (): void => {
        if (studio() !== window) return;
        wanted = cornerAt = null;
        endFinding(true);
        takeAway();
      };
      // `close`, not `closed`: by then the window has taken the page with it.
      window.on("close", () => {
        endCorner();
        forget();
        // Pages stay open without a window, but nobody could tell where a sound comes from.
        mute(true);
        if (box?.window !== window) return;
        box.is.end();
        box = undefined;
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
      const withheld = new Set<string | undefined>();
      window.webContents.on("before-mouse-event", (event, mouse) => {
        if (mouse.type === "mouseDown") {
          const { at, until } = uncovered ?? { at: undefined, until: -Infinity };
          const under = at !== undefined && mouse.x >= at.x && mouse.x < at.x + at.width && mouse.y >= at.y && mouse.y < at.y + at.height;
          if (performance.now() < noClicksUntil || (under && performance.now() < until)) withheld.add(mouse.button);
          else withheld.delete(mouse.button);
        }
        // A button let go is held back only with its press, or Studio would think it still down.
        if ((mouse.type === "mouseDown" || mouse.type === "mouseUp") && withheld.has(mouse.button)) event.preventDefault();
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
      window.on("blur", () => {
        held = keyboard === "page" ? byId(open)?.page : undefined;
        boxHeld = keyboard === "find";
      });
      // After `studio-window.ts`, which gives Studio the keyboard each time the window gets it.
      window.on("focus", () => {
        if (boxHeld && finding !== undefined && !boxCovered) return box?.is.focus();
        const page = byId(open)?.page;
        if (page !== undefined && page === held && shown?.covered === false && page.view === shown.view && !page.contents.isDestroyed()) page.contents.focus();
      });
    },
    stop: () => {
      endFinding(true);
      box?.is.end();
      box = undefined;
      open = corner = undefined;
      for (const store of Object.values(stores)) endStore(store);
      endLocals();
      clearTimeout(telling);
      clearTimeout(fillLook);
      telling = fillLook = undefined;
    },
    end: (name) => {
      endStore(stores[name]);
      if (name === "own") endLocals();
    },
    emptied: (name) => {
      if (!tabs.some((tab) => tab.store.name === name)) stores[name].origins.clear();
    },
    origins: (store) => (stores[store].origins.size > mostPlaces ? undefined : [...stores[store].origins]),
    visits: (id) => {
      const visits = byId(id)?.visits;
      return visits === undefined || visits.size > mostPlaces ? undefined : new Map(visits);
    },
    session: (name) => (stores[name].session ??= lockStore(stores[name])),
    tabs: (name) => tabs.filter((tab) => tab.store.name === name && (tab.address !== "" || name === "kept")).map((tab) => {
      const { id, address, sent, loading, page, brought } = tab;
      const headed = [...(sent !== undefined && sent.arrived === undefined && !tab.waiting ? [hostOf(sent.from)] : []), ...(loading ? (page?.way?.hosts.slice(-1) ?? []) : [])];
      return { id, address, ...(headed.length > 0 ? { headed } : {}), ...(brought ? { brought: true as const } : {}), ...(byLink(tab) ? { byLink: true as const } : {}) };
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
      if (tab !== undefined && tab.store.name !== into && tab.address !== "") void load(tab, tab.address, stores[into], { from: tab.address, byLink: byLink(tab) });
    },
    wait: (address, { brought = false, byLink = false } = {}) => {
      if (refuse(address) !== undefined) return undefined;
      if (tabs.length >= MOST_TABS) return "no-room";
      const id = nextId;
      tabs = [...tabs, { id, store: choose(address), sent: { from: address, byLink, before: undefined, going: false, arrived: undefined }, visits: new Map(), turn: 0, page: undefined, address, title: "", loading: false, trouble: undefined, waiting: true, owns: brought ? undefined : address, brought, strange: new Set(brought ? [sumOf(address)] : []) }];
      nextId += 1;
      changed();
      return id;
    },
    close: (ids) => closeAll((tab) => ids.includes(tab.id)),
    renew: (name) => {
      const store = stores[name];
      endStore(store);
      replace(store);
    },
    takeLogin: (id, host) => hints?.take(id, host),
    forgetLogins: (site) => hints?.forget(site),
    fillIn,
    heard: () => {
      const tab = byId(open);
      if (tab?.store !== stores.kept || tab.page === undefined || shown?.covered !== false || shown.view !== tab.page.view || tab.page.contents.isDestroyed()) return false;
      // Elsewhere it is no kept site that the owner listens to.
      return choose(tab.address) === stores.kept && studio()?.isFocused() === true && tab.page.contents.isCurrentlyAudible() && !tab.page.contents.isAudioMuted();
    },
  };
}
