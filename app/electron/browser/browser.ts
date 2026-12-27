// Studio's browser (D230): one page, in the app's own process tree, with a profile apart from Studio's. No AI, no kernel
// link and no channel to the renderer: later steps call `StudioBrowser` from the main process.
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
import { READER_WORLD, READ_SCRIPT, cleanPlace, cleanReading, scrollScript } from "./page-reader";
import { LIMITS, failure } from "./types";
import type { BrowserEvent, BrowserFailure, BrowserLimits, BrowserReason, BrowserResult, PageInfo, PageReading, ScrollPlace, ScrollStep, SiteCheck } from "./types";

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

export interface StudioBrowser {
  /** Opens an address in the one page, replacing what was there. */
  open(address: string): Promise<BrowserResult<PageInfo>>;
  read(): Promise<BrowserResult<PageReading>>;
  scroll(step: ScrollStep): Promise<BrowserResult<ScrollPlace>>;
  /** Opens a link of the last `read`, by its address: the page's own click code never runs. */
  follow(linkId: string): Promise<BrowserResult<PageInfo>>;
  /** Moves the live page into `window`, at `bounds`. Call again to move or resize it. It goes back by itself when the window closes. */
  show(window: BaseWindow, bounds: Rectangle): BrowserResult<undefined>;
  hide(): BrowserResult<undefined>;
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
}

interface Page {
  readonly view: WebContentsView;
  readonly contents: WebContents;
  readonly home: BaseWindow;
  readonly proxy: GuardProxy;
  timer: NodeJS.Timeout | undefined;
  /** Set while the page is in Studio's window. */
  shownIn: { readonly window: BaseWindow; readonly leave: () => void } | undefined;
  /** The page's text is there and can be read. */
  ready: boolean;
  status: number;
  bytes: number;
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
const withoutFragment = (address: string): string => address.split("#", 1)[0] ?? "";

export function createStudioBrowser({ siteCheck, lookup = systemLookup, testPort, limits = LIMITS }: StudioBrowserOptions): StudioBrowser {
  const vet: Vet = createVet(lookup, testPort);
  const listeners = new Set<(event: BrowserEvent) => void>();
  let page: Page | undefined;
  let profile: Session | undefined;
  /** Every wait in progress. Ending the page settles them all, so no caller is left hanging on a dead page. */
  const waits = new Set<(reason: BrowserReason) => void>();
  let opening = false;
  /** Bumped by every end, so an `open` that was stopped before its page existed doesn't go on to make one. */
  let ends = 0;

  const emit = (kind: BrowserEvent["kind"], more: { address?: string; reason?: BrowserReason } = {}): void => {
    const address = more.address === undefined ? undefined : shortAddress(more.address);
    const event: BrowserEvent = { at: new Date().toISOString(), kind, ...(address === undefined ? {} : { address }), ...(more.reason === undefined ? {} : { reason: more.reason }) };
    for (const listener of listeners) {
      try {
        listener(event);
      } catch {
        // A listener's fault must not keep a page alive.
      }
    }
  };
  const refused = (reason: BrowserReason): void => {
    if (page === undefined || page.told.has(reason)) return;
    page.told.add(reason);
    emit("refused", { reason });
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
    ended.proxy.close();
    if (!ended.contents.isDestroyed()) {
      // Kills the page's process without asking it, so a page stuck in a loop goes too. `close` then ends its frames' processes.
      ended.contents.forcefullyCrashRenderer();
      ended.contents.close({ waitForBeforeUnload: false });
    }
    if (!ended.home.isDestroyed()) ended.home.destroy();
    emit("ended", { reason });
  }

  /** May this address be opened? Address first, then what its name resolves to, then the site rules. */
  async function gate(address: string): Promise<BrowserFailure | undefined> {
    const refusal = refuseAddress(address);
    if (refusal !== undefined) return failure(refusal);
    const url = new URL(address);
    const judged = await vet(url.hostname, Number(url.port || (url.protocol === "https:" ? 443 : 80)));
    if (!judged.ok) return failure(judged.reason);
    try {
      const site = await siteCheck(address);
      return site.allowed ? undefined : failure("site-not-allowed", site.message);
    } catch {
      return failure("site-not-allowed");
    }
  }

  /** The profile's locks. Set once; they read `page`, so with no page open everything is refused. */
  function lockProfile(): Session {
    // No disk cache: what the profile keeps is what sites store on purpose, not the pages that were read.
    const ses = session.fromPartition(PARTITION, { cache: false });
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
        // Sound and video are not needed to read a page, and one clip would use up its data.
        const reason = /^(data|blob):/.test(details.url) ? undefined : refuseAddress(details.url);
        if (reason !== undefined) refused(reason);
        return answer({ cancel: reason !== undefined || details.resourceType === "media" });
      }
      current.heading = undefined;
      const address = withoutFragment(details.url);
      const passed = current.passed === address;
      current.passed = undefined;
      void (passed ? Promise.resolve(undefined) : gate(address)).then((refusal) => {
        if (page !== current) return answer({ cancel: true });
        if (refusal !== undefined) {
          current.refusal = refusal;
          refused(refusal.reason);
        } else current.heading = hostOf(address);
        answer({ cancel: refusal !== undefined });
      });
    });
    ses.webRequest.onBeforeSendHeaders((details, answer) => {
      // A service worker outlives its page and could answer for a site later without the site being asked.
      const worker = Object.keys(details.requestHeaders).some((name) => name.toLowerCase() === "service-worker");
      if (worker) refused("background-worker");
      answer({ cancel: worker });
    });
    ses.webRequest.onHeadersReceived((details, answer) => {
      if (details.resourceType !== "mainFrame" && details.resourceType !== "subFrame") return answer({});
      // Electron would open a PDF in Chromium's own viewer, whose text can't be read here.
      if (headerValues(details.responseHeaders, "content-type").some((type) => /^application\/pdf/i.test(type))) {
        if (details.resourceType === "mainFrame" && page !== undefined) page.refusal = failure("not-a-page");
        refused("not-a-page");
        return answer({ cancel: true });
      }
      if (details.resourceType === "subFrame") return answer({});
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
    profile ??= lockProfile();
    const proxy = await startGuardProxy({
      vet,
      onBytes: (count) => {
        if (page?.proxy !== proxy) return;
        page.bytes += count;
        if (page.bytes > limits.pageBytes) end("too-big");
      },
      onRefused: (host, reason) => {
        if (page?.proxy !== proxy) return;
        if (host === page.heading) page.refusal = failure(reason);
        refused(reason);
      },
    });
    // `<-loopback>` takes away Chromium's habit of reaching this Mac without the proxy. An ended page leaves the setting
    // pointing at a closed port, so anything left over reaches nothing.
    await profile.setProxy({ mode: "fixed_servers", proxyRules: `http://127.0.0.1:${proxy.port}`, proxyBypassRules: "<-loopback>" });
    await profile.clearAuthCache();
    if (mine !== ends) {
      proxy.close();
      return undefined;
    }
    const view = new WebContentsView({
      webPreferences: {
        session: profile,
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
    const made: Page = { view, contents, home, proxy, timer: undefined, shownIn: undefined, ready: false, status: 0, bytes: 0, links: new Map(), passed: undefined, heading: undefined, refusal: undefined, told: new Set() };
    const live = (): boolean => page === made;
    contents.on("did-navigate", (_event, address, status) => {
      made.links = new Map();
      made.bytes = 0;
      made.status = Math.max(0, status);
      made.told.clear();
      if (live() && !opening) emit("moved", { address });
    });
    contents.on("did-navigate-in-page", (_event, _address, isMainFrame) => {
      if (isMainFrame) made.links = new Map();
    });
    // The page moved itself to somewhere that failed or was refused: what is on screen now is an error page.
    contents.on("did-fail-load", (_event, code, _text, _address, isMainFrame) => {
      if (live() && isMainFrame && !opening && code !== ABORTED) end(made.refusal?.reason ?? "could-not-load");
    });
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

  /** Settles when the page's text is there and it has finished loading, or has had `settleMs` more to do so. */
  function loaded(target: Page, address: string): Promise<void> {
    const { contents } = target;
    return new Promise((resolve, reject) => {
      let arrived = false;
      let settling: NodeJS.Timeout | undefined;
      const onNavigate = (): void => {
        arrived = true;
        clearTimeout(settling);
        settling = undefined;
      };
      const onText = (): void => void (arrived && (settling ??= setTimeout(finish, limits.settleMs)));
      const onFinish = (): void => void (arrived && finish());
      const onFail = (_event: unknown, code: number, _text: string, _address: string, isMainFrame: boolean): void => {
        if (!isMainFrame || code === ABORTED) return;
        if (code <= -200 && code > -300) target.refusal ??= failure("bad-certificate");
        finish(true);
      };
      const finish = (failed = false): void => {
        clearTimeout(settling);
        contents.off("did-navigate", onNavigate);
        contents.off("dom-ready", onText);
        contents.off("did-finish-load", onFinish);
        contents.off("did-fail-load", onFail);
        contents.off("destroyed", onGone);
        if (failed) reject(new Error("failed"));
        else resolve();
      };
      const onGone = (): void => finish(true);
      contents.on("did-navigate", onNavigate);
      contents.on("dom-ready", onText);
      contents.on("did-finish-load", onFinish);
      contents.on("did-fail-load", onFail);
      contents.on("destroyed", onGone);
      contents.loadURL(address).then(
        () => finish(),
        (err: unknown) => {
          // Aborted with nothing refused: the page moved itself on while it loaded, so its next page is the one to wait for.
          if ((err as { code?: unknown } | null)?.code === "ERR_ABORTED" && target.refusal === undefined) return;
          // A download fails the load a moment before it says that it is one.
          setTimeout(finish, DOWNLOAD_WORD_MS, true);
        },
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
        emit("refused", { reason: judged.value.reason });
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
    const raw = await within(limits.answerMs, "not-answering", from.contents.executeJavaScriptInIsolatedWorld(READER_WORLD, [{ code: script }]) as Promise<unknown>, "not-answering");
    if (!raw.ok) return raw;
    const answer = clean(raw.value);
    return page === from && answer !== undefined ? { ok: true, value: { from, answer } } : failure("not-answering");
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
      from.links = new Map(answer.links.map((link) => [link.id, link.address]));
      const address = from.contents.getURL();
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
    show(window, bounds) {
      const target = page;
      if (target === undefined || window.isDestroyed()) return failure("no-page");
      if (target.shownIn?.window !== window) {
        // `close`, not `closed`: by then the window has taken the page with it.
        const back = (): void => void hide();
        window.contentView.addChildView(target.view);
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
    stop: () => end("stopped"),
    async clearProfile() {
      end("stopped");
      profile ??= lockProfile();
      await profile.clearData();
      await profile.clearAuthCache();
    },
    onEvent(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    state: () => ({ open: page !== undefined, shown: page?.shownIn !== undefined }),
  };
}

/** A header's values, whichever way the site spelled its name. */
function headerValues(headers: Record<string, string[]> | undefined, wanted: string): string[] {
  return Object.entries(headers ?? {}).flatMap(([name, values]) => (name.toLowerCase() === wanted ? values : []));
}
