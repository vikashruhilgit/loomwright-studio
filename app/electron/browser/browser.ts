// Studio's browser (D230): one page, in the app's own process tree, with a profile apart from Studio's. No AI and no channel
// to the renderer. The main process calls `StudioBrowser`, for the kernel through `kernel-link.ts`.
//
// - The page always lives in a window: a hidden one, or Studio's while it is shown. It is moved, never recreated.
// - Nothing exists until the first `open`, and `stop` takes all of it away again: page, hidden window, proxy, timer.
// - The locks don't lean on each other: the page has no preload, no Node and Chromium's sandbox; its profile refuses
//   every permission, download and address that is not the web; and its only way to the network is `guard-proxy.ts`.
// - This file never logs. Page content and addresses leave it only as returned values and events.
import { BaseWindow, WebContentsView, app, session } from "electron";
import type { Rectangle, Session, WebContents } from "electron";
import { createVet, refuseAddress, systemLookup } from "./addresses";
import type { Lookup, Vet } from "./addresses";
import { startGuardProxy } from "./guard-proxy";
import type { GuardProxy } from "./guard-proxy";
import { handsOff } from "./hands-off";
import { LET_GO_MS, inTime, leadThrough, letGo } from "./let-go";
import { READER_WORLD, READ_SCRIPT, cleanPlace, cleanReading, cleanSearch, scrollScript, searchScript } from "./page-reader";
import { LIMITS, failure } from "./types";
import type { BrowserEvent, BrowserFailure, BrowserLimits, BrowserReason, BrowserResult, PageInfo, PageReading, ScrollPlace, ScrollStep, SiteCheck, SiteRefusal } from "./types";
import { isPacked, unasked } from "./unasked";
import { keepMouse } from "./window-mouse";

/** The profile's folder is `Partitions/studio-browser` under the app's user data. */
export const PARTITION = "persist:studio-browser";
const START_SIZE = { width: 1280, height: 900 };
const MEMORY_CHECK_MS = 1_000;
/**
 * Added to every page as a Content-Security-Policy. What it leaves out is the point: no `allow-modals`, so a page can't
 * put a print dialog on the owner's screen, and no top navigation, so an advert can't move the page.
 */
const PAGE_SANDBOX = "sandbox allow-scripts allow-same-origin allow-forms allow-popups allow-downloads";

const CSP = "content-security-policy";
/** Chromium's code for a navigation that was given up, not failed: a download, or the page moving on. */
const ABORTED = -3;
const DOWNLOAD_WORD_MS = 250;
/** How often, and how far apart, the page being left is cut off: at most a second in all. */
const CUT_TRIES = 50;
const CUT_WAIT_MS = 20;
const CLEAR_TRIES = 20;
/** A new network process answered within 40 ms on a Mac. Five seconds in all, less than a turn at the signed-in store takes. */
const CONNECTION_TRIES = 50;
const CONNECTION_WAIT_MS = 100;

export interface StudioBrowser {
  /** Opens an address in the one page, replacing what was there. */
  open(address: string): Promise<BrowserResult<PageInfo>>;
  read(): Promise<BrowserResult<PageReading>>;
  scroll(step: ScrollStep): Promise<BrowserResult<ScrollPlace>>;
  /** Opens a link of the last `read`, by its address: the page's own click code never runs. */
  follow(linkId: string): Promise<BrowserResult<PageInfo>>;
  /** Asks the page's own search box for `words`, by the address its form leads to: nothing is typed, and the page's code never runs. */
  search(words: string): Promise<BrowserResult<PageInfo>>;
  /**
   * Moves the live page into `window`, at `bounds`. Call again to move or resize it. It goes back by itself when the window closes.
   * Unless the owner uses the pages it fails until the first `open` is done, and whenever input can't be kept off the page.
   */
  show(window: BaseWindow, bounds: Rectangle): BrowserResult<undefined>;
  hide(): BrowserResult<undefined>;
  /** From now on only these sites open, `www.` or not, also by a redirect or when a page moves itself. Null: any the site rules allow. */
  onlySites(sites: readonly string[] | null): void;
  /** Ends the page at once, also one stuck in a loop. Safe to call at any time. */
  stop(): void;
  /** Ends the page and removes everything sites have stored: sign-ins, cookies, site storage. */
  clearProfile(): Promise<void>;
  /** Answers a function that stops listening. */
  onEvent(listener: (event: BrowserEvent) => void): () => void;
  state(): { readonly open: boolean; readonly shown: boolean };
}

export interface StudioBrowserOptions {
  readonly siteCheck: SiteCheck;
  readonly lookup?: Lookup;
  readonly testPort?: (host: string) => number | undefined;
  readonly limits?: BrowserLimits;
  /** Where sites store things. Without `persist:` in front it is in memory only. */
  readonly partition?: string;
  /** The owner types and clicks in its pages while they are shown. Otherwise they only watch: their mouse, wheel and keys never reach the page, and one that can't be kept so is never shown. */
  readonly used: boolean;
  /** For the tests. */
  readonly letGoMs?: number;
}

/** The page on its way in: from its main request until Chromium says that it has replaced the one before. */
interface Move {
  /** Chromium's number for the request, the same through every redirect. */
  readonly id: number;
  address: string;
  bytes: number;
  /** The site has begun to answer. Before that the new page can't ask for anything, so whatever is asked for is the old one's. */
  answered: boolean;
}

interface Page {
  /** See `keepMouse`. */
  readonly keepsMouse: () => boolean;
  readonly view: WebContentsView;
  readonly contents: WebContents;
  readonly home: BaseWindow;
  readonly proxy: GuardProxy;
  readonly store: Session;
  timer: NodeJS.Timeout | undefined;
  /** Set while the page is in Studio's window. */
  shownIn: { readonly window: BaseWindow; readonly leave: () => void } | undefined;
  /** Input is kept off it. Only when the owner just watches. */
  untouchable: boolean;
  /** The page's text is there and can be read. */
  ready: boolean;
  status: number;
  /** What this page has brought in. While a `move` is on, what arrives is the move's. */
  bytes: number;
  move: Move | undefined;
  /** Its connections were cut to let the next page in. If it was still loading, Chromium reports that as a failed load. */
  cutOff: boolean;
  /** The requests this page has made that are not finished, by Chromium's numbers. */
  readonly asked: Set<number>;
  /** Goes up whenever the page changes, so an answer about the page before can be told apart. */
  version: number;
  links: ReadonlyMap<string, string>;
  /** The address the gate has just passed for `open`, so the same request is not judged twice. */
  passed: string | undefined;
  /** The host the page is on its way to, and why it was refused. */
  heading: string | undefined;
  refusal: BrowserFailure | undefined;
  /** Reasons already told for this page: one that asks a thousand times makes one event. */
  readonly told: Set<BrowserReason>;
}

/** An address as an event carries it: no query, no fragment. */
function shortAddress(address: string): string | undefined {
  try {
    const { origin, pathname } = new URL(address);
    return origin + pathname;
  } catch {
    return undefined;
  }
}
const hostOf = (address: string): string => new URL(address).hostname.replace(/^\[|\]$/g, "");
/** `www.nodejs.org` and `nodejs.org` are one site to the owner. Any other name under it is not. */
const plainHost = (host: string): string => host.replace(/^www\./, "");
const withoutFragment = (address: string): string => address.split("#", 1)[0] ?? "";

export function createStudioBrowser({ siteCheck, lookup = systemLookup, testPort, limits = LIMITS, partition = PARTITION, used, letGoMs = LET_GO_MS }: StudioBrowserOptions): StudioBrowser {
  const vet: Vet = createVet(lookup, testPort);
  const listeners = new Set<(event: BrowserEvent) => void>();
  let page: Page | undefined;
  let profile: Session | undefined;
  /** The one with the folder. It is `profile`, unless it was given up. */
  let saved: Session | undefined;
  let givenUp = 0;
  /** Settles when the last page's proxy is gone for good, or the profile was given up. The next page waits for that. */
  let parted: Promise<void> | undefined;
  /** Every wait in progress. Ending the page settles them all, so no caller is left hanging on a dead page. */
  const waits = new Set<(reason: BrowserReason) => void>();
  let opening = false;
  let only: ReadonlySet<string> | undefined;
  /** Bumped by every end, so an `open` that was stopped before its page existed doesn't go on to make one. */
  let ends = 0;

  const emit = (kind: BrowserEvent["kind"], more: { address?: string; reason?: BrowserReason; site?: SiteRefusal | undefined } = {}): void => {
    const address = more.address === undefined ? undefined : shortAddress(more.address);
    const event: BrowserEvent = { at: new Date().toISOString(), kind, ...(address === undefined ? {} : { address }), ...(more.reason === undefined ? {} : { reason: more.reason }), ...(more.site === undefined ? {} : { site: more.site }) };
    for (const listener of listeners) {
      try {
        listener(event);
      } catch {
        // A listener's fault must not keep a page alive.
      }
    }
  };
  const refused = (reason: BrowserReason, site?: SiteRefusal): void => {
    if (page === undefined || page.told.has(reason)) return;
    page.told.add(reason);
    emit("refused", { reason, site });
  };

  /** Waits for `work`, but no longer than `ms`, and not past the page's end. `work`'s own error is dropped: it can quote the page. */
  function within<T>(ms: number, late: BrowserReason, work: Promise<T>, failed: BrowserReason): Promise<BrowserResult<T>> {
    return new Promise((resolve) => {
      const settle = (result: BrowserResult<T>): void => {
        clearTimeout(timer);
        waits.delete(cut);
        resolve(result);
      };
      const cut = (reason: BrowserReason): void => settle(failure(reason));
      const timer = setTimeout(cut, ms, late);
      waits.add(cut);
      work.then((value) => settle({ ok: true, value }), () => cut(failed));
    });
  }

  function end(reason: BrowserReason): void {
    ends += 1;
    const ended = page;
    page = undefined;
    for (const cut of [...waits]) cut(reason);
    if (ended === undefined) return;
    clearInterval(ended.timer);
    ended.shownIn?.leave();
    partFrom(ended.proxy, ended.store);
    if (!ended.contents.isDestroyed()) {
      // Kills the page's process without asking it, so a page stuck in a loop goes too. `close` then ends its frames' processes.
      ended.contents.forcefullyCrashRenderer();
      ended.contents.close({ waitForBeforeUnload: false });
    }
    if (!ended.home.isDestroyed()) ended.home.destroy();
    emit("ended", { reason });
  }

  /**
   * A profile that doesn't let go of its proxy is given up. The next page gets an empty one, in memory: Chromium opens a folder only once,
   * so what sites stored before is there again when Studio is started anew.
   */
  function partFrom(proxy: GuardProxy, store: Session): void {
    parted = letGo(proxy, store, letGoMs).then((done) => {
      if (done || profile !== store) return;
      profile = undefined;
      givenUp += 1;
      // What it still says is not about the next page.
      const { webRequest } = store;
      webRequest.onBeforeRequest((_details, answer) => answer({ cancel: true }));
      webRequest.onBeforeSendHeaders((_details, answer) => answer({ cancel: true }));
      webRequest.onHeadersReceived((_details, answer) => answer({ cancel: true }));
      webRequest.onCompleted(null);
      webRequest.onErrorOccurred(null);
    });
  }

  /** The profile for the next page. */
  function profileNow(): Session {
    if (profile === undefined) {
      profile = lockProfile(givenUp === 0 ? partition : `${partition.replace("persist:", "")}-${givenUp}`);
      if (givenUp === 0) saved = profile;
    }
    return profile;
  }

  /** May this address be opened? Address first, then the owner's own list, then what its name resolves to, then the site rules. */
  async function gate(address: string): Promise<BrowserFailure | undefined> {
    const refusal = refuseAddress(address);
    if (refusal !== undefined) return failure(refusal);
    const url = new URL(address);
    if (only !== undefined && !only.has(plainHost(url.hostname))) return failure("site-not-listed");
    const judged = await vet(url.hostname, Number(url.port || (url.protocol === "https:" ? 443 : 80)));
    if (!judged.ok) return failure(judged.reason);
    try {
      const site = await siteCheck(address);
      return site.allowed ? undefined : failure("site-not-allowed", site.message, site.site);
    } catch {
      return failure("site-not-allowed");
    }
  }

  /**
   * Starts the count of a new page at its main request. Chromium's word that the page has changed comes too late for that:
   * by then much of the page may be in. The page before is cut off first, or its last bytes would count as the new one's.
   */
  async function beginMove(ses: Session, from: Page, id: number, address: string): Promise<void> {
    // A move that led nowhere (a download, an empty answer) leaves its bytes with the page that made it.
    from.bytes += from.move?.bytes ?? 0;
    from.move = { id, address, bytes: 0, answered: false };
    if (!opening && from.bytes > limits.pageBytes) return end("too-big");
    from.told.clear();
    from.cutOff = true;
    // More than once when needed: a request that has no connection yet is not cut, and opens one a moment later.
    for (let tries = 0; tries < CUT_TRIES && page === from; tries += 1) {
      await ses.closeAllConnections();
      from.proxy.cut();
      if (from.asked.size === 0) break;
      await new Promise((done) => setTimeout(done, CUT_WAIT_MS));
    }
    from.asked.clear();
  }

  /** The profile's locks. Set once; they read `page`, so with no page open everything is refused. */
  function lockProfile(name: string): Session {
    // No disk cache: what the profile keeps is what sites store on purpose, not the pages that were read.
    const ses = session.fromPartition(name, { cache: false });
    ses.setPermissionRequestHandler((_contents, permission, decide) => {
      refused(permission === "openExternal" ? "outside-app" : "permission");
      decide(false);
    });
    ses.setPermissionCheckHandler(() => false);
    ses.setDevicePermissionHandler(() => false);
    ses.setSpellCheckerEnabled(false);
    ses.on("will-download", (event) => {
      event.preventDefault();
      if (page !== undefined) page.refusal = failure("download");
      refused("download");
    });
    ses.webRequest.onBeforeRequest((details, answer) => {
      const current = page;
      if (current === undefined) return answer({ cancel: true });
      if (details.resourceType !== "mainFrame") {
        // The page is being left: see `Move.answered`.
        if (current.move?.answered === false) return answer({ cancel: true });
        // Sound and video are not needed to read a page, and one clip would use up its data.
        const reason = /^(data|blob):/.test(details.url) ? undefined : refuseAddress(details.url);
        if (reason !== undefined) refused(reason);
        const cancel = reason !== undefined || details.resourceType === "media";
        if (!cancel) current.asked.add(details.id);
        return answer({ cancel });
      }
      current.heading = undefined;
      const redirected = current.move?.id === details.id;
      // The last move's refusal says nothing about this one.
      if (!redirected) current.refusal = undefined;
      const address = withoutFragment(details.url);
      const passed = current.passed === address;
      current.passed = undefined;
      void (passed ? Promise.resolve(undefined) : gate(address)).then((refusal) => {
        if (page !== current) return answer({ cancel: true });
        if (refusal !== undefined) {
          current.refusal = refusal;
          refused(refusal.reason, refusal.site);
        }
        answer({ cancel: refusal !== undefined });
      });
    });
    ses.webRequest.onBeforeSendHeaders((details, answer) => {
      const what = unasked(details.requestHeaders);
      if (what === "worker") refused("background-worker");
      if (what !== undefined) return answer({ cancel: true });
      const current = page;
      if (details.resourceType !== "mainFrame" || current === undefined) return answer({});
      // Only here is it known that the page moves: a page fetched ahead looked the same until now.
      const address = withoutFragment(details.url);
      const redirected = current.move?.id === details.id;
      if (redirected && current.move !== undefined) current.move.address = address;
      void (redirected ? Promise.resolve() : beginMove(ses, current, details.id, address)).then(() => {
        if (page === current) current.heading = hostOf(address);
        answer({ cancel: page !== current });
      });
    });
    // A move that led nowhere. The page that made it stays, and pays for what came in: counted apart until now, the two
    // together can be over the limit with nothing more to come.
    const moveLedNowhere = (id: number): void => {
      if (page?.move === undefined || page.move.id !== id) return;
      page.bytes += page.move.bytes;
      page.move = undefined;
      if (!opening && page.bytes > limits.pageBytes) end("too-big");
    };
    ses.webRequest.onCompleted((details) => {
      page?.asked.delete(details.id);
      // "No content": to Chromium that request went well, yet the page never changes.
      if (details.statusCode === 204 || details.statusCode === 205) moveLedNowhere(details.id);
    });
    ses.webRequest.onErrorOccurred((details) => {
      page?.asked.delete(details.id);
      moveLedNowhere(details.id);
    });
    ses.webRequest.onHeadersReceived((details, answer) => {
      if (page?.move?.id === details.id && (details.statusCode < 300 || details.statusCode > 399)) page.move.answered = true;
      // `object`: a page put into the page by an `object` or an `embed`, which is a frame by another name.
      if (!["mainFrame", "subFrame", "object"].includes(details.resourceType)) return answer({});
      // Electron would open a PDF in Chromium's own viewer, whose text can't be read here.
      const types = headerValues(details.responseHeaders, "content-type");
      if (isPacked(types) || types.some((type) => /^application\/pdf/i.test(type))) {
        if (details.resourceType === "mainFrame" && page !== undefined) page.refusal = failure("not-a-page");
        refused("not-a-page");
        return answer({ cancel: true });
      }
      if (details.resourceType !== "mainFrame") return answer({});
      const others = Object.entries(details.responseHeaders ?? {}).filter(([name]) => name.toLowerCase() !== CSP);
      answer({ responseHeaders: { ...Object.fromEntries(others), [CSP]: [...headerValues(details.responseHeaders, CSP), PAGE_SANDBOX] } });
    });
    return ses;
  }

  function lockContents(contents: WebContents, proxy: GuardProxy): void {
    contents.setAudioMuted(true);
    contents.setBackgroundThrottling(false);
    contents.setWebRTCIPHandlingPolicy("disable_non_proxied_udp");
    contents.setWindowOpenHandler(() => {
      refused("new-window");
      return { action: "deny" };
    });
    contents.on("will-frame-navigate", (event) => {
      if (/^https?:/i.test(event.url) || (!event.isMainFrame && /^(about|data|blob):/i.test(event.url))) return;
      event.preventDefault();
      refused("outside-app");
    });
    // "Leave this page?" is not the page's to ask.
    contents.on("will-prevent-unload", (event) => event.preventDefault());
    contents.on("login", (event, _details, asked, answer) => {
      event.preventDefault();
      if (asked.isProxy && asked.port === proxy.port) return answer(proxy.username, proxy.password);
      refused("site-password");
      answer();
    });
    contents.on("select-client-certificate", (event, _url, _list, answer) => {
      event.preventDefault();
      refused("client-certificate");
      // Electron's types leave out `null`, its word for "none": with no argument it throws and leaves the site waiting.
      (answer as unknown as (certificate: null) => void)(null);
    });
    contents.on("select-bluetooth-device", (event, _devices, answer) => {
      event.preventDefault();
      answer("");
    });
  }

  async function startPage(): Promise<Page | undefined> {
    const mine = ends;
    await parted;
    const store = profileNow();
    const proxy = await startGuardProxy({
      vet,
      onBytes: (count) => {
        if (page?.proxy !== proxy) return;
        const tally = page.move ?? page;
        tally.bytes += count;
        if (tally.bytes > limits.pageBytes) end("too-big");
      },
      onRefused: (host, reason) => {
        if (page?.proxy !== proxy) return;
        if (host === page.heading) page.refusal = failure(reason);
        refused(reason);
      },
    });
    // `<-loopback>` takes away Chromium's habit of reaching this Mac without the proxy. Once a page is ended, its
    // profile is led nowhere (`let-go.ts`), so anything left over reaches nothing.
    try {
      await leadThrough(store, proxy, letGoMs);
      await inTime(store.clearAuthCache(), letGoMs);
    } catch (error) {
      partFrom(proxy, store);
      throw error;
    }
    if (mine !== ends) {
      partFrom(proxy, store);
      return undefined;
    }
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
        backgroundThrottling: false,
      },
    });
    const home = new BaseWindow({ show: false, focusable: false, skipTaskbar: true, ...START_SIZE });
    home.contentView.addChildView(view);
    view.setBounds({ x: 0, y: 0, ...START_SIZE });
    const contents = view.webContents;
    lockContents(contents, proxy);
    const made: Page = { keepsMouse: keepMouse(contents, home, used), view, contents, home, proxy, store, timer: undefined, shownIn: undefined, untouchable: false, ready: false, status: 0, bytes: 0, move: undefined, cutOff: false, asked: new Set(), version: 0, links: new Map(), passed: undefined, heading: undefined, refusal: undefined, told: new Set() };
    const live = (): boolean => page === made;
    const changed = (): void => {
      made.version += 1;
      made.links = new Map();
    };
    contents.on("did-navigate", (_event, address, status) => {
      changed();
      // Only its own move settles here. A page that was already being replaced leaves the newer move's count alone.
      const own = made.move !== undefined && made.move.address === withoutFragment(address);
      made.bytes = own ? (made.move?.bytes ?? 0) : 0;
      if (own) made.move = undefined;
      made.cutOff = made.move !== undefined;
      made.status = Math.max(0, status);
      if (live() && !opening) emit("moved", { address });
    });
    contents.on("did-navigate-in-page", (_event, _address, isMainFrame) => {
      if (isMainFrame) changed();
    });
    // The page moved itself to somewhere that failed or was refused: what is on screen now is an error page.
    onLoadFailed(made, () => live() && !opening && end(made.refusal?.reason ?? "could-not-load"));
    contents.on("render-process-gone", () => live() && end("crashed"));
    contents.on("destroyed", () => live() && end("crashed"));
    // Cheap (Electron already holds the numbers), and only while a page is open.
    made.timer = setInterval(() => {
      let own: Set<number>;
      try {
        own = new Set(contents.mainFrame.framesInSubtree.map((frame) => frame.osProcessId));
      } catch {
        // A frame that is going away can't be asked. The next look, a second later, will do.
        return;
      }
      const held = app.getAppMetrics().reduce((sum, metric) => sum + (own.has(metric.pid) ? metric.memory.workingSetSize * 1024 : 0), 0);
      if (held > limits.memoryBytes) end("too-much-memory");
    }, MEMORY_CHECK_MS);
    page = made;
    return made;
  }

  /**
   * Calls `failed` when the page the browser is on, or on its way to, could not be loaded. Chromium tells of a page that never
   * came with both events, and of one that broke off halfway with `did-fail-load` alone. The second also comes for a page that
   * Studio cut off to open the next one, which says nothing about the next one. Answers a function that stops listening.
   */
  function onLoadFailed(target: Page, failed: (code: number) => void): () => void {
    const never = (_event: unknown, code: number, _text: string, _address: string, isMainFrame: boolean): void => {
      if (isMainFrame && code !== ABORTED) failed(code);
    };
    const halfway = (_event: unknown, code: number, _text: string, _address: string, isMainFrame: boolean): void => {
      if (isMainFrame && code !== ABORTED && !target.cutOff) failed(code);
    };
    target.contents.on("did-fail-provisional-load", never);
    target.contents.on("did-fail-load", halfway);
    return () => {
      target.contents.off("did-fail-provisional-load", never);
      target.contents.off("did-fail-load", halfway);
    };
  }

  /** Settles when the page's text is there and it has finished loading, or has had `settleMs` more to do so and is stopped there. */
  function loaded(target: Page, address: string): Promise<void> {
    const { contents } = target;
    return new Promise((resolve, reject) => {
      let arrived = false;
      const samePage = address.includes("#") && withoutFragment(address) === withoutFragment(contents.getURL());
      let settling: NodeJS.Timeout | undefined;
      const onNavigate = (): void => {
        // The page before can still report a move of its own; ours has not been asked for yet, or is still on its way.
        if (target.passed !== undefined || target.move !== undefined) return;
        arrived = true;
        clearTimeout(settling);
        settling = undefined;
        if (!contents.isLoading()) finish();
      };
      const onText = (): void => {
        if (!arrived) return;
        settling ??= setTimeout(() => {
          // Electron runs no script in a page that is still loading, so one that never finishes could never be read.
          contents.stop();
          finish();
        }, limits.settleMs);
      };
      const onFinish = (): void => void (arrived && finish());
      // A download or a refused address ends the load without a page. Without a refusal the page moved itself on while it
      // loaded, so its next page is the one to wait for. A download fails the load a moment before it says that it is one.
      const onRefused = (): void => void setTimeout(() => target.refusal !== undefined && finish(true), DOWNLOAD_WORD_MS);
      const offFailed = onLoadFailed(target, (code) => {
        if (code <= -200 && code > -300) target.refusal ??= failure("bad-certificate");
        finish(true);
      });
      const finish = (failed = false): void => {
        clearTimeout(settling);
        contents.off("did-navigate", onNavigate);
        contents.off("dom-ready", onText);
        contents.off("did-finish-load", onFinish);
        offFailed();
        contents.off("did-fail-provisional-load", onRefused);
        contents.off("destroyed", onGone);
        if (failed) reject(new Error("failed"));
        else resolve();
      };
      const onGone = (): void => finish(true);
      contents.on("did-navigate", onNavigate);
      contents.on("dom-ready", onText);
      contents.on("did-finish-load", onFinish);
      contents.on("did-fail-provisional-load", onRefused);
      contents.on("destroyed", onGone);
      contents.loadURL(address).then(
        // Electron settles this for whichever page finishes first, which can be the one before. A step within the same
        // page (`#part`) reports no move, so there its word is all there is.
        () => void ((arrived || samePage) && finish()),
        // It fails for the page before as well, when that one was cut off. A failure of ours comes through `onLoadFailed`.
        onRefused,
      );
    });
  }

  async function open(address: string): Promise<BrowserResult<PageInfo>> {
    if (opening) return failure("busy");
    opening = true;
    try {
      const started = Date.now();
      const left = (): number => Math.max(1, limits.loadMs - (Date.now() - started));
      const judged = await within(left(), "too-slow", gate(address), "could-not-load");
      if (!judged.ok) return judged;
      if (judged.value !== undefined) {
        emit("refused", { reason: judged.value.reason, site: judged.value.site });
        return judged.value;
      }
      const target = page ?? (await startPage());
      if (target === undefined) return failure("stopped");
      const before = target.contents.getURL();
      target.ready = false;
      target.refusal = undefined;
      target.passed = withoutFragment(new URL(address).href);
      const result = await within(left(), "too-slow", loaded(target, address), "could-not-load");
      target.passed = undefined;
      if (!result.ok) {
        // The page may have ended for a reason of its own (`result`'s), else a refusal says more than "could not load".
        if (page !== target) return result;
        const why = target.refusal ?? result;
        // A download never replaces the page it was asked from, so that page is still good.
        if (why.reason === "download" && before !== "" && target.contents.getURL() === before) target.ready = true;
        else end(why.reason);
        return why;
      }
      if (!used && !target.untouchable) {
        // Before `opened` is told: from then on the page may be shown.
        const held = await within(limits.answerMs, "not-answering", handsOff(target.contents, () => {
          target.untouchable = false;
          if (page === target) hide();
        }), "not-answering");
        target.untouchable = held.ok && held.value;
      }
      if (page !== target) return failure("crashed");
      target.ready = true;
      const info = { address: target.contents.getURL(), title: target.contents.getTitle(), status: target.status };
      emit("opened", { address: info.address });
      return { ok: true, value: info };
    } catch {
      end("could-not-load");
      return failure("could-not-load");
    } finally {
      opening = false;
    }
  }

  /** Runs one of `page-reader.ts`'s scripts in the page, apart from the page's own code. */
  async function ask<T>(script: string, clean: (raw: unknown) => T | undefined): Promise<BrowserResult<{ readonly from: Page; readonly answer: T }>> {
    if (opening) return failure("busy");
    const from = page;
    if (from === undefined || !from.ready) return failure("no-page");
    const version = from.version;
    const raw = await within(limits.answerMs, "not-answering", from.contents.executeJavaScriptInIsolatedWorld(READER_WORLD, [{ code: script }]) as Promise<unknown>, "not-answering");
    if (!raw.ok) return raw;
    if (page === from && from.version !== version) return failure("page-changed");
    const answer = clean(raw.value);
    return page === from && answer !== undefined ? { ok: true, value: { from, answer } } : failure("not-answering");
  }

  async function clear(store: Session): Promise<void> {
    await closeConnections(store);
    await store.clearData();
    await store.clearAuthCache();
    // A cookie from an answer that was already in can still be written after the clearing.
    for (let tries = 0; (await store.cookies.get({})).length > 0; tries += 1) {
      if (tries === CLEAR_TRIES) throw new Error("not cleared");
      await new Promise((done) => setTimeout(done, CUT_WAIT_MS));
      await store.clearData();
    }
  }

  function hide(): BrowserResult<undefined> {
    if (page === undefined) return failure("no-page");
    if (page.shownIn === undefined) return { ok: true, value: undefined };
    const { width, height } = page.view.getBounds();
    page.home.contentView.addChildView(page.view);
    page.view.setBounds({ x: 0, y: 0, width, height });
    page.shownIn.leave();
    emit("hidden");
    return { ok: true, value: undefined };
  }

  return {
    open,
    async read() {
      const result = await ask(READ_SCRIPT, cleanReading);
      if (!result.ok) return result;
      const { from, answer } = result.value;
      const address = from.contents.getURL();
      // The text can be the next page's before Chromium has said that the page changed.
      if (withoutFragment(answer.address) !== withoutFragment(address)) return failure("page-changed");
      from.links = new Map(answer.links.map((link) => [link.id, link.address]));
      emit("read", { address });
      return { ok: true, value: { ...answer, address, status: from.status } };
    },
    async scroll(step) {
      const result = await ask(scrollScript(step), cleanPlace);
      if (!result.ok) return result;
      emit("scrolled");
      return { ok: true, value: result.value.answer };
    },
    async follow(linkId) {
      if (page === undefined) return failure("no-page");
      const address = page.links.get(linkId);
      return address === undefined ? failure("link-gone") : open(address);
    },
    async search(words) {
      const result = await ask(searchScript(words), (raw) => cleanSearch(raw, page?.contents.getURL() ?? ""));
      if (!result.ok) return result;
      return result.value.answer === "" ? failure("no-search-box") : open(result.value.answer);
    },
    show(window, bounds) {
      const target = page;
      // Rather no page than one that takes the owner's input, or Studio's mouse, should an Electron come without the way to keep it (`window-mouse.ts`).
      if (target === undefined || window.isDestroyed() || (!used && !target.untouchable) || !target.keepsMouse()) return failure("no-page");
      if (target.shownIn?.window !== window) {
        // `close`, not `closed`: by then the window has taken the page with it.
        const back = (): void => void hide();
        // Below what Studio draws, never above it (`../studio-window.ts`).
        window.contentView.addChildView(target.view, 0);
        target.keepsMouse();
        target.shownIn?.leave();
        window.once("close", back);
        target.shownIn = {
          window,
          leave: () => {
            target.shownIn = undefined;
            window.off("close", back);
            if (page !== target && !window.isDestroyed()) window.contentView.removeChildView(target.view);
          },
        };
        emit("shown");
      }
      target.view.setBounds(bounds);
      return { ok: true, value: undefined };
    },
    hide,
    onlySites: (sites) => void (only = sites === null ? undefined : new Set(sites.map(plainHost))),
    stop: () => end("stopped"),
    async clearProfile() {
      end("stopped");
      const now = profileNow();
      await Promise.all([...new Set([saved ?? now, now])].map(clear));
    },
    onEvent(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    state: () => ({ open: page !== undefined, shown: page?.shownIn !== undefined }),
  };
}

/**
 * Right after Chromium's network process has ended, a call can still go to the one that is gone, and is then never answered.
 * So it is asked again until one is: the new process is there within a moment.
 */
export async function closeConnections(profile: Session): Promise<void> {
  let timer: NodeJS.Timeout | undefined;
  try {
    await new Promise<void>((done, failed) => {
      let tries = 0;
      const ask = (): void => {
        if (tries === CONNECTION_TRIES) return failed(new Error("no answer"));
        tries += 1;
        timer = setTimeout(ask, CONNECTION_WAIT_MS);
        profile.closeAllConnections().then(done, failed);
      };
      ask();
    });
  } finally {
    clearTimeout(timer);
  }
}

/** A header's values, whichever way the site spelled its name. */
function headerValues(headers: Record<string, string[]> | undefined, wanted: string): string[] {
  return Object.entries(headers ?? {}).flatMap(([name, values]) => (name.toLowerCase() === wanted ? values : []));
}
