// The cookies of one store in memory, read and written exactly (D263). Electron's own cookie calls leave out which surrounding site a
// cookie is tied to. Written back without that, it can take the place of the site's own cookie of the same name.
//
// - So they go through Chromium's debugging calls, on a blank page of Studio's own that lives for one call, or for one step that makes
//   several (`hold`), because each new page takes a while. No site is ever loaded in it, and no debugging connection is ever made to a site's page.
// - Nothing here is logged: cookies are as good as passwords.
import { WebContentsView } from "electron";
import type { Session } from "electron";
import { closeConnections } from "./browser";

/** As Chromium's debugging calls tell it. A `domain` without a dot in front belongs to that one host. */
export interface JarCookie {
  readonly name: string;
  readonly value: string;
  readonly domain: string;
  readonly path: string;
  readonly secure: boolean;
  readonly httpOnly: boolean;
  /** It ends with the browser. */
  readonly session: boolean;
  readonly expires: number;
  readonly sameSite?: "Strict" | "Lax" | "None";
  /** The site around it that it is tied to. */
  readonly partitionKey?: { readonly topLevelSite: string; readonly hasCrossSiteAncestor: boolean };
}

export interface CookieJar {
  all(): Promise<readonly JarCookie[]>;
  /** How many of them the store took. One that it doesn't take costs none of the others. */
  put(cookies: readonly JarCookie[]): Promise<number>;
  /** Everything of these origins goes, also what they stored inside other sites, and what others stored inside them. */
  clear(origins: readonly string[]): Promise<void>;
  /** Everything goes. Fails if something is left. */
  empty(): Promise<void>;
  /** From now until the answer is called, all calls share one blank page. */
  hold(): () => void;
  /** Tells of every cookie that is added, changed or gone. */
  onChange(listener: () => void): void;
}

const CLEAR_TRIES = 20;
const CLEAR_WAIT_MS = 50;
/** The blank page goes this long after the last call began, also when Chromium never answers. Longer than anyone waits for the answer (`signed-in.ts`). */
const PAGE_MS = 20_000;

export const hostOf = (cookie: Pick<JarCookie, "domain">): string => cookie.domain.replace(/^\./, "");
/** Two cookies with the same one take each other's place. */
export const sameCookie = ({ name, domain, path, partitionKey }: JarCookie): string => JSON.stringify([name, domain, path, partitionKey?.topLevelSite, partitionKey?.hasCrossSiteAncestor]);

const only = ({ name, value, domain, path, secure, httpOnly, session, expires, sameSite, partitionKey }: JarCookie): JarCookie => ({
  name,
  value,
  domain,
  path,
  secure,
  httpOnly,
  session,
  expires,
  ...(sameSite === undefined ? {} : { sameSite }),
  ...(partitionKey === undefined ? {} : { partitionKey: { topLevelSite: partitionKey.topLevelSite, hasCrossSiteAncestor: partitionKey.hasCrossSiteAncestor } }),
});

function toSet({ session, expires, domain, ...cookie }: JarCookie): Record<string, unknown> {
  const url = `${cookie.secure ? "https" : "http"}://${hostOf({ domain })}${cookie.path}`;
  return { ...cookie, url, ...(domain.startsWith(".") ? { domain } : {}), ...(session ? {} : { expires }) };
}

/** The views of the blank pages. In no window, a view that nothing holds is cleaned up at any moment, and Electron ends its page with it. */
const inUse = new Set<WebContentsView>();

type Ask = (call: string, given?: Record<string, unknown>) => Promise<unknown>;

/** `store` hands out the session with everything it is held to. */
export function createCookieJar(store: () => Session): CookieJar {
  interface Blank {
    readonly of: Session;
    readonly ask: Promise<Ask>;
    /** Puts its end off. */
    stay(): void;
    close(): void;
    gone(): boolean;
    /** Calls that wait for it. While there are any it stays: closing it fails them. */
    calls: number;
  }
  let holders = 0;
  let shared: Blank | undefined;
  function open(of: Session): Blank {
    const view = new WebContentsView({ webPreferences: { session: of, sandbox: true, contextIsolation: true, nodeIntegration: false } });
    const page = view.webContents;
    inUse.add(view);
    let timer: NodeJS.Timeout | undefined;
    const close = (): void => {
      clearTimeout(timer);
      inUse.delete(view);
      if (!page.isDestroyed()) page.close({ waitForBeforeUnload: false });
    };
    const ready = async (): Promise<Ask> => {
      page.setWindowOpenHandler(() => ({ action: "deny" }));
      await page.loadURL("about:blank");
      page.debugger.attach("1.3");
      return (call, given) => page.debugger.sendCommand(call, given);
    };
    return {
      of,
      ask: ready(),
      stay: () => {
        clearTimeout(timer);
        timer = setTimeout(close, PAGE_MS);
      },
      close,
      gone: () => page.isDestroyed(),
      calls: 0,
    };
  }
  const done = (blank: Blank): void => void (blank !== shared && blank.calls === 0 && blank.close());
  async function asking<T>(work: (ask: Ask) => Promise<T>): Promise<T> {
    const of = store();
    // One that a call failed on, that is gone or that belongs to a store given up isn't used again.
    const blank = shared?.of === of && !shared.gone() ? shared : open(of);
    if (holders > 0 && shared !== blank) {
      const other = shared;
      shared = blank;
      if (other !== undefined) done(other);
    }
    blank.stay();
    blank.calls += 1;
    try {
      return await work(await blank.ask);
    } catch (error) {
      if (shared === blank) shared = undefined;
      throw error;
    } finally {
      blank.calls -= 1;
      done(blank);
    }
  }
  const all = (): Promise<readonly JarCookie[]> =>
    asking(async (ask) => ((await ask("Network.getAllCookies")) as { readonly cookies: readonly (JarCookie & { readonly partitionKeyOpaque?: boolean })[] }).cookies.filter((cookie) => cookie.partitionKeyOpaque !== true).map(only));

  return {
    all,
    put: (cookies) =>
      cookies.length === 0
        ? Promise.resolve(0)
        : asking(async (ask) => {
            const answers = await Promise.allSettled(cookies.map((cookie) => ask("Network.setCookie", toSet(cookie))));
            return answers.filter((answer) => answer.status === "fulfilled" && (answer.value as { readonly success?: boolean }).success !== false).length;
          }),
    clear: async (origins) => {
      if (origins.length === 0) return;
      // Each reaches what the other leaves: the site inside others, and others inside the site.
      const own = store();
      await own.clearData({ origins: [...origins], originMatchingMode: "origin-in-all-contexts" });
      await own.clearData({ origins: [...origins] });
    },
    empty: async () => {
      const own = store();
      await closeConnections(own);
      await own.clearData();
      await own.clearAuthCache();
      // A cookie from an answer that was already in can still be written after the clearing.
      for (let tries = 0; (await own.cookies.get({})).length > 0; tries += 1) {
        if (tries === CLEAR_TRIES) throw new Error("not cleared");
        await new Promise((done) => setTimeout(done, CLEAR_WAIT_MS));
        await own.clearData();
      }
    },
    hold: () => {
      holders += 1;
      let held = true;
      return () => {
        if (!held) return;
        held = false;
        holders -= 1;
        if (holders > 0) return;
        const last = shared;
        shared = undefined;
        if (last !== undefined) done(last);
      };
    },
    onChange: (listener) => void store().cookies.on("changed", listener),
  };
}
