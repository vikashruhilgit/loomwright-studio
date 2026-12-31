// How a store of Studio's browsers, the owner's and Wright's, is parted from its guard proxy once its pages are ended.
import type { Session } from "electron";
import type { GuardProxy } from "./guard-proxy";

/** Where an ended store is led: to no program, because none can listen at port 0. `<-loopback>` takes away Chromium's habit of reaching this computer without the proxy. */
export const NOWHERE = { mode: "fixed_servers", proxyRules: "http://127.0.0.1:0", proxyBypassRules: "<-loopback>" } as const;
/** How long a store may take to let go of its proxy, or to take one. */
export const LET_GO_MS = 2_000;

/** Fails when that takes longer than `ms`. */
export function inTime(work: Promise<void>, ms: number): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([work, new Promise<void>((_done, fail) => (timer = setTimeout(fail, ms, new Error("no answer"))))]).finally(() => clearTimeout(timer));
}

/** Leads the store through this proxy and no other way. */
export const leadThrough = (store: Session, proxy: GuardProxy, ms: number): Promise<void> => inTime(store.setProxy({ ...NOWHERE, proxyRules: `http://127.0.0.1:${proxy.port}` }), ms);

/**
 * Nothing more gets through at once. The port stays taken until the store is led nowhere and has no connection left: another program there
 * would get what the store still sends. False if that fails or takes too long: then the port stays taken for good, and the store is to be given up.
 */
export async function letGo(proxy: GuardProxy, store: Session, ms: number): Promise<boolean> {
  proxy.refuse();
  try {
    await inTime(store.setProxy(NOWHERE), ms);
    await inTime(store.closeAllConnections(), ms);
    proxy.close();
    return true;
  } catch {
    return false;
  }
}
