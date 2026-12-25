// How many windows follow a store's event feed right now (D219). `feed.ts` writes it as sockets come and go; the
// open-screen tool reads it, so Wright is told when there is no window to move. No import of the feed (or of `ws`): the
// `studio` CLI loads the reader.
import type { Store } from "../store/store.js";

const CLIENTS = new WeakMap<Store, number>();

/** The feed's own count for `store`. */
export function setLiveClients(store: Store, count: number): void {
  CLIENTS.set(store, count);
}

/** Whether anything follows `store`'s feed. */
export function hasLiveClient(store: Store): boolean {
  return (CLIENTS.get(store) ?? 0) > 0;
}
