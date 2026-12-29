// The owner's own browser (D263): their tabs, beside Wright's browser (`browser.ts`) and apart from it. Nothing is shared but the
// check of addresses and the kind of proxy, so nothing had to be loosened for Wright.
//
// - No session knows of it. It isn't given to `kernel-link.ts`, and it never logs. Titles and addresses go to Studio's window alone.
// - Its store is in memory: no tab, cookie or sign-in outlives Studio.
// - A person reads here, so the site rules and the limits of Wright's browser don't apply. What stays: no address on this computer or
//   its own network, no permission, no download, no other app, no dialog of a page's own, no background worker.
// - The open tab's page lies above Studio's own drawing, in its rectangle only, because the owner's mouse and keys must reach it.
//   While Studio draws something over that rectangle, the page lies below it and gets neither.
import { WebContentsView, session } from "electron";
import type { BaseWindow, Input, Session, WebContents } from "electron";
import { OWN_TAB_REASONS } from "../../src/api/contract";
import type { OwnTab, OwnTabReason, OwnTabTrouble, OwnTabsState } from "../../src/api/contract";
import type { StudioWindow } from "../studio-window";
import { createVet, refuseAddress, systemLookup } from "./addresses";
import type { Lookup } from "./addresses";
import { startGuardProxy } from "./guard-proxy";
import type { GuardProxy } from "./guard-proxy";
import { placeIn } from "./place-in";
import { addressFor } from "./typed";
import type { BrowserReason } from "./types";

/** No `persist:`: Chromium keeps it in memory and writes nothing. */
const PARTITION = "studio-own-tabs";
export const MOST_TABS = 30;
const LONGEST_TYPED = 8_192;
const LONGEST_TITLE = 200;
/** A new window counts as the owner's own only this soon after their click or key, and once for each. */
const OWN_PRESS_MS = 2_000;
const ABORTED = -3;
const CSP = "content-security-policy";
/** Added to every page. What it leaves out is the point: no `allow-modals`, so no page puts a dialog on the owner's screen. */
const PAGE_SANDBOX = "sandbox allow-scripts allow-same-origin allow-forms allow-popups allow-downloads allow-top-navigation-by-user-activation";
/** Studio's own keys, with the key that menus use. They work while the page has the keyboard: the kill switch above all. */
const STUDIOS_KEYS = /^[1-9kltwr,]$/;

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
}

export interface OwnerBrowserOptions {
  readonly window: () => StudioWindow | undefined;
  readonly tell: (state: OwnTabsState) => void;
  /** The right-click menu in a page. */
  readonly menu: (contents: WebContents) => void;
  readonly lookup?: Lookup;
  readonly testPort?: (host: string) => number | undefined;
  readonly platform?: NodeJS.Platform;
}

interface Page {
  readonly view: WebContentsView;
  readonly contents: WebContents;
  /** Something has been loaded, so there is a page to look at. */
  there: boolean;
  /** The host it is on its way to, and why that was refused. */
  heading: string | undefined;
  refusal: BrowserReason | undefined;
  /** When the owner last clicked or typed in it. */
  pressed: number;
}

interface Tab {
  readonly id: number;
  page: Page | undefined;
  address: string;
  title: string;
  loading: boolean;
  trouble: OwnTabTrouble | undefined;
}

/** A site's own words, for one line of Studio's: no line breaks, nothing invisible, nothing that turns the direction of reading. */
export const oneLine = (text: string): string => [...text.replace(/[\p{C}\p{Zl}\p{Zp}\s]+/gu, " ").trim()].slice(0, LONGEST_TITLE).join("");
/** A WebSocket goes where a web address goes, so it is judged as one. */
const refuse = (address: string): BrowserReason | undefined => refuseAddress(address.replace(/^ws(s?):/i, "http$1:"));
/** The window knows a sentence for each of its own reasons. Any other is said as a page that couldn't be loaded. */
const told = (reason: BrowserReason | OwnTabReason): OwnTabReason => OWN_TAB_REASONS.find((known) => known === reason) ?? "could-not-load";
const hostOf = (address: string): string => new URL(address).hostname.replace(/^\[|\]$/g, "");

export function createOwnerBrowser({ window: studio, tell, menu, lookup = systemLookup, testPort, platform = process.platform }: OwnerBrowserOptions): OwnerBrowser {
  const vet = createVet(lookup, testPort);
  let tabs: Tab[] = [];
  /** The open tab, or undefined for Wright's. */
  let open: number | undefined;
  let nextId = 1;
  let started: Promise<{ readonly store: Session; readonly proxy: GuardProxy }> | undefined;
  let running: GuardProxy | undefined;
  /** Bumped by `stop`, so that a start in progress doesn't outlive it. */
  let ends = 0;
  let wanted: unknown = null;
  let covered = false;
  let shown: { readonly view: WebContentsView; readonly window: BaseWindow; covered: boolean } | undefined;
  /** Who had the keyboard last. */
  let keyboard: "page" | "studio" = "studio";
  /** The tab whose next page gets the keyboard: the owner just typed its address and has pressed nothing in Studio since. */
  let next: number | undefined;

  const byId = (id: unknown): Tab | undefined => tabs.find((tab) => tab.id === id);
  const byContents = (contentsId: number | undefined): Tab | undefined => tabs.find((tab) => tab.page?.contents.id === contentsId);
  const state = (): OwnTabsState => ({
    open: open ?? null,
    tabs: tabs.map(({ id, page, address, title, loading, trouble }): OwnTab => {
      const history = page === undefined || page.contents.isDestroyed() ? undefined : page.contents.navigationHistory;
      return { id, address, title, loading, page: page?.there === true, back: history?.canGoBack() === true, forward: history?.canGoForward() === true, trouble: trouble ?? null };
    }),
  });
  const changed = (): void => {
    settle();
    tell(state());
  };

  // ---- the page's place ------------------------------------------------------------------------------------------------

  function takeAway(): void {
    if (shown === undefined) return;
    const { view, window } = shown;
    shown = undefined;
    if (!window.isDestroyed()) window.contentView.removeChildView(view);
    if (keyboard === "page") giveKeyboardBack();
  }
  function giveKeyboardBack(): void {
    keyboard = "studio";
    const window = studio();
    if (window !== undefined && !window.isDestroyed()) window.webContents.focus();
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
    if (shown?.covered !== covered) {
      if (covered) window.contentView.addChildView(view, 0);
      else window.contentView.addChildView(view);
      shown = { view, window, covered };
    }
    view.setBounds(place);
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

  function lockStore(): Session {
    const store = session.fromPartition(PARTITION, { cache: false });
    store.setPermissionRequestHandler((_contents, _permission, decide) => decide(false));
    store.setPermissionCheckHandler(() => false);
    store.setDevicePermissionHandler(() => false);
    store.setSpellCheckerEnabled(false);
    store.on("will-download", (event, _item, contents) => {
      event.preventDefault();
      note(byContents(contents?.id), "download");
    });
    store.webRequest.onBeforeRequest((details, answer) => {
      const tab = byContents(details.webContentsId);
      if (details.resourceType !== "mainFrame") return answer({ cancel: !/^(data|blob):/i.test(details.url) && refuse(details.url) !== undefined });
      const page = tab?.page;
      if (page === undefined) return answer({ cancel: true });
      page.refusal = refuse(details.url);
      page.heading = page.refusal === undefined ? hostOf(details.url) : undefined;
      if (page.heading === undefined) return answer({ cancel: true });
      const { hostname, port, protocol } = new URL(details.url);
      // The proxy judges it again when it connects. Here only so that the owner is told why.
      void vet(hostname, Number(port || (protocol === "https:" ? 443 : 80))).then((judged) => {
        if (!judged.ok) page.refusal = judged.reason;
        answer({ cancel: !judged.ok });
      });
    });
    store.webRequest.onBeforeSendHeaders((details, answer) => {
      // A background worker outlives its page and could answer for a site later without the site being asked.
      answer({ cancel: Object.keys(details.requestHeaders).some((name) => name.toLowerCase() === "service-worker") });
    });
    store.webRequest.onHeadersReceived((details, answer) => {
      if (details.resourceType !== "mainFrame") return answer({});
      const headers = Object.entries(details.responseHeaders ?? {});
      const own = headers.filter(([name]) => name.toLowerCase() === CSP).flatMap(([, values]) => values);
      answer({ responseHeaders: { ...Object.fromEntries(headers.filter(([name]) => name.toLowerCase() !== CSP)), [CSP]: [...own, PAGE_SANDBOX] } });
    });
    return store;
  }

  function start(): Promise<{ readonly store: Session; readonly proxy: GuardProxy }> {
    const mine = ends;
    started ??= (async () => {
      const store = lockStore();
      const proxy = await startGuardProxy({
        vet,
        onBytes: () => undefined,
        onRefused: (host, reason) => {
          for (const { page } of tabs) if (page !== undefined && page.heading === host) page.refusal ??= reason;
        },
      });
      if (mine !== ends) {
        proxy.close();
        throw new Error("stopped");
      }
      running = proxy;
      // `<-loopback>` takes away Chromium's habit of reaching this computer without the proxy.
      await store.setProxy({ mode: "fixed_servers", proxyRules: `http://127.0.0.1:${proxy.port}`, proxyBypassRules: "<-loopback>" });
      return { store, proxy };
    })();
    started.catch(() => void (mine === ends && (started = undefined)));
    return started;
  }

  // ---- a tab's page ----------------------------------------------------------------------------------------------------

  /** Judged here, before anything is asked for, a refused address leaves the page the owner is on. */
  function stays(tab: Tab, event: { readonly url: string; preventDefault(): void }): void {
    const reason = /^https?:/i.test(event.url) ? refuse(event.url) : "outside-app";
    if (reason === undefined) return;
    event.preventDefault();
    note(tab, reason);
  }

  function onKey(event: { preventDefault(): void }, input: Input, tab: Tab): void {
    const held = platform === "win32" ? input.control && !input.meta : input.meta && !input.control;
    if (input.type !== "keyDown" || !held || input.alt) return;
    const key = input.key.toLowerCase();
    if (key === "[" || key === "]") {
      event.preventDefault();
      return go(tab, key === "[" ? "back" : "forward");
    }
    if (!STUDIOS_KEYS.test(key)) return;
    event.preventDefault();
    const window = studio();
    if (window === undefined || window.isDestroyed() || input.isAutoRepeat) return;
    giveKeyboardBack();
    window.webContents.sendInputEvent({ type: "keyDown", keyCode: key, modifiers: [platform === "win32" ? "control" : "meta", ...(input.shift ? (["shift"] as const) : [])] });
  }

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
        autoplayPolicy: "document-user-activation-required",
      },
    });
    const contents = view.webContents;
    const page: Page = { view, contents, there: false, heading: undefined, refusal: undefined, pressed: 0 };
    const live = (): boolean => tab.page === page;
    const update = (change: () => void) => (): void => {
      if (!live()) return;
      change();
      changed();
    };
    contents.setWebRTCIPHandlingPolicy("disable_non_proxied_udp");
    contents.setWindowOpenHandler(({ url, disposition }) => {
      const own = Date.now() - page.pressed < OWN_PRESS_MS;
      page.pressed = 0;
      if (own && live()) newTab(url, tab, disposition !== "background-tab");
      return { action: "deny" };
    });
    contents.on("input-event", (_event, input) => {
      if (input.type === "mouseDown" || input.type === "mouseUp" || input.type === "keyDown" || input.type === "rawKeyDown") page.pressed = Date.now();
    });
    contents.on("before-input-event", (event, input) => onKey(event, input, tab));
    contents.on("focus", () => void (keyboard = "page"));
    contents.on("will-navigate", (event) => stays(tab, event));
    contents.on("will-redirect", (event) => event.isMainFrame && stays(tab, event));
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
    contents.on("did-stop-loading", update(() => void (tab.loading = false)));
    contents.on("page-title-updated", (_event, title) => update(() => void (tab.title = oneLine(title)))());
    contents.on("did-navigate", (_event, address) => {
      update(() => {
        page.there = true;
        tab.address = address;
        tab.title = "";
        tab.trouble = undefined;
        tab.loading = contents.isLoading();
      })();
      if (next !== tab.id) return;
      next = undefined;
      if (shown?.view === view && !shown.covered) contents.focus();
    });
    contents.on("did-navigate-in-page", (_event, address, isMainFrame) => isMainFrame && update(() => void (tab.address = address))());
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
    contents.on("did-fail-load", failed);
    contents.on("render-process-gone", () => live() && trouble(tab, "crashed", true));
    menu(contents);
    return page;
  }

  async function load(tab: Tab, address: string): Promise<void> {
    const reason = refuse(address);
    if (reason !== undefined) {
      if (tab.page?.there !== true) tab.address = "";
      return note(tab, reason);
    }
    tab.trouble = undefined;
    tab.loading = true;
    if (tab.page?.there !== true) tab.address = address;
    changed();
    try {
      const { store, proxy } = await start();
      if (byId(tab.id) !== tab) return;
      tab.page ??= makePage(tab, store, proxy);
      // It rejects for what the page's own events have told already.
      await tab.page.contents.loadURL(address).catch(() => undefined);
    } catch {
      if (byId(tab.id) !== tab) return;
      tab.loading = false;
      trouble(tab, "could-not-load", true);
    }
  }

  function newTab(address?: string, after?: Tab, show = true): void {
    if (tabs.length >= MOST_TABS) return note(after ?? byId(open), "too-many-tabs");
    const tab: Tab = { id: nextId, page: undefined, address: "", title: "", loading: false, trouble: undefined };
    nextId += 1;
    const at = after === undefined ? tabs.length : tabs.indexOf(after) + 1;
    // A window a page opens on an address that isn't the web says so where the owner is, and opens nothing.
    const reason = address === undefined ? undefined : refuse(address);
    if (reason !== undefined) return note(after, reason);
    tabs = [...tabs.slice(0, at), tab, ...tabs.slice(at)];
    if (show) open = tab.id;
    if (address === undefined) changed();
    else void load(tab, address);
  }

  function end(tab: Tab): void {
    const { page } = tab;
    tab.page = undefined;
    if (page === undefined) return;
    if (shown?.view === page.view) takeAway();
    if (!page.contents.isDestroyed()) page.contents.close({ waitForBeforeUnload: false });
  }
  function close(tab: Tab): void {
    const at = tabs.indexOf(tab);
    tabs = tabs.filter((other) => other !== tab);
    if (open === tab.id) open = (tabs[at] ?? tabs[at - 1])?.id;
    end(tab);
    changed();
  }

  function go(tab: Tab, way: "back" | "forward"): void {
    const history = tab.page?.contents.navigationHistory;
    if (history === undefined || !(way === "back" ? history.canGoBack() : history.canGoForward())) return;
    if (way === "back") history.goBack();
    else history.goForward();
  }

  function act(raw: unknown): void {
    if (typeof raw !== "object" || raw === null) return;
    const { do: what, tab: id, words } = raw as Record<string, unknown>;
    if (what === "new") return newTab();
    if (what === "wright") {
      open = undefined;
      return changed();
    }
    const tab = byId(id);
    if (tab === undefined) return;
    if (what === "pick") {
      open = tab.id;
      return changed();
    }
    if (what === "close") return close(tab);
    if (what === "open") {
      const address = typeof words === "string" && words.length <= LONGEST_TYPED ? addressFor(words) : undefined;
      if (address === undefined) return;
      next = tab.id;
      return void load(tab, address);
    }
    if (what === "back" || what === "forward") return go(tab, what);
    if (what === "stop") return tab.page?.contents.stop();
    if (what === "dismiss" && tab.trouble?.instead === false) {
      tab.trouble = undefined;
      return changed();
    }
    // What failed never became a page that could be loaded again.
    if (what === "reload" && tab.trouble?.instead === true && tab.trouble.reason !== "crashed") return void (tab.address !== "" && load(tab, tab.address));
    if (what === "reload") {
      tab.trouble = undefined;
      tab.page?.contents.reload();
      changed();
    }
  }

  return {
    state,
    act,
    put: (place, cover) => {
      wanted = place ?? null;
      // Anything but the one word that says it is free puts the page below.
      covered = cover !== "none";
      const there = settle();
      if (cover === "dialog" && keyboard === "page") giveKeyboardBack();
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
      window.on("close", forget);
      window.webContents.on("did-start-navigation", (details) => details.isMainFrame && !details.isSameDocument && forget());
      window.webContents.on("render-process-gone", forget);
      window.webContents.on("before-input-event", (_event, input) => {
        if (input.type === "keyDown") next = undefined;
      });
      let held: typeof keyboard = "studio";
      window.webContents.on("focus", () => void (keyboard = "studio"));
      window.on("blur", () => void (held = keyboard));
      // After `studio-window.ts`, which gives Studio the keyboard each time the window gets it.
      window.on("focus", () => {
        const page = byId(open)?.page;
        if (held === "page" && shown?.covered === false && page?.view === shown.view) page.contents.focus();
      });
    },
    stop: () => {
      ends += 1;
      const all = tabs;
      tabs = [];
      open = undefined;
      for (const tab of all) end(tab);
      running?.close();
      running = undefined;
      started = undefined;
    },
  };
}
