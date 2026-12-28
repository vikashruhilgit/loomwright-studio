// Between the kernel and Studio's browser (D230): the kernel asks, the app does. Every other call goes the other way, so
// the app fetches its asks: the heartbeat's answer says that a browser task is on, and from then until it is over one
// request at a time waits at the kernel. With no browser task there is no request and no timer here.
//
// - An ask is one of five looks. None says that a site was checked: the browser checks each address itself.
// - The wait goes on while an ask is being done, so a Stop arrives at once and ends the browser, not after the page.
// - A kernel that is gone can't say Stop, so after `GIVE_UP` failed requests in a row the browser is ended too.
// - Nothing here is logged: an ask holds an address and an answer holds the page.
import type { ApiResult, BrowserAction, BrowserAskResponse } from "../../src/api/contract";
import type { KernelConnection } from "../kernel-connection";
import type { StudioBrowser } from "./browser";
import type { BrowserResult, PageReading } from "./types";

export const GIVE_UP = 3;
const RETRY_MS = 500;
/** What one reading sends to the kernel, which cuts it again for the session. Well under the kernel's 1 MiB for a body. */
const SEND = Object.freeze({ links: 200, address: 1_000 });

export interface BrowserLink {
  /** A browser task is on. Does nothing when the link is already at work. */
  readonly wake: () => void;
  /** Whether a browser task is on, as far as the kernel has said. */
  readonly busy: () => boolean;
  /** Ends the browser and the link. */
  readonly stop: () => void;
}

function fitted(result: BrowserResult<PageReading>): BrowserResult<PageReading> {
  if (!result.ok) return result;
  const short = result.value.links.filter((link) => link.address.length <= SEND.address);
  return { ok: true, value: { ...result.value, links: short.slice(0, SEND.links), cut: result.value.cut || short.length < result.value.links.length || short.length > SEND.links } };
}

export function createBrowserLink({ kernel, browser, retryMs = RETRY_MS }: { readonly kernel: Pick<KernelConnection, "request">; readonly browser: StudioBrowser; readonly retryMs?: number }): BrowserLink {
  let working = false;
  let stopped = false;

  const act = (action: BrowserAction): Promise<BrowserResult<unknown>> | undefined => {
    switch (action.do) {
      case "open":
        return browser.open(action.address);
      case "follow":
        return browser.follow(action.link);
      case "search":
        return browser.search(action.words);
      case "scroll":
        return browser.scroll(action.step);
      case "read":
        return browser.read().then(fitted);
      default:
        return undefined;
    }
  };

  const doAsk = async (ask: NonNullable<BrowserAskResponse["ask"]>): Promise<void> => {
    let result: unknown;
    try {
      // A kernel that doesn't say which sites opens none.
      browser.onlySites(ask.sites === undefined ? [] : ask.sites);
      result = await act(ask.action);
    } catch {
      // The error is dropped: it can quote the page.
    }
    // An answer that doesn't arrive is the kernel's to time out.
    await kernel.request({ method: "POST", path: "/browser/asks/:id", params: { id: String(ask.id) }, body: { result: result ?? { ok: false, reason: "not-answering" } } }).catch(() => undefined);
  };

  const work = async (): Promise<void> => {
    let failed = 0;
    while (!stopped && failed < GIVE_UP) {
      const answer = await kernel.request({ method: "GET", path: "/browser/asks" }).catch((): ApiResult<unknown> => ({ ok: false, status: 0, body: { error: "failed" } }));
      if (!answer.ok) {
        failed += 1;
        await new Promise((done) => setTimeout(done, retryMs));
        continue;
      }
      failed = 0;
      const said = answer.body as BrowserAskResponse;
      if (said.on !== true) break;
      if (!stopped && said.ask !== undefined) void doAsk(said.ask);
    }
    browser.stop();
  };

  return {
    busy: () => working && !stopped,
    wake: () => {
      if (working || stopped) return;
      working = true;
      void work().finally(() => (working = false));
    },
    stop: () => {
      stopped = true;
      browser.stop();
    },
  };
}
