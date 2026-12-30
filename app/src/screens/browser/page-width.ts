// How wide the owner's page is drawn (D305): the whole place, a tablet's width, a phone's, or one the owner drags. Kept per tab in
// this window and nowhere else. Only the width changes: the site still sees a computer.
import { useSyncExternalStore } from "react";
import type { StudioBridge } from "../../api/contract";

export const WIDTHS = { full: "Full", tablet: "Tablet", phone: "Phone", free: "Free" } as const;
export type WidthName = keyof typeof WIDTHS;
/** In the page's own points. */
const POINTS = { tablet: 820, phone: 390 } as const;
export const NARROWEST = 320;
/** On each side of a narrower page, for its edge. */
export const ROOM = 20;

export interface PageWidth {
  readonly name: WidthName;
  /** What it should be. The place can have less room. */
  readonly points: number | undefined;
}
const FULL: PageWidth = { name: "full", points: undefined };

interface Now {
  readonly widths: ReadonlyMap<number, PageWidth>;
  /** How wide the page in sight is, in its own points. */
  readonly shown: number | undefined;
}
interface Store {
  now: Now;
  readonly listeners: Set<() => void>;
}
const stores = new WeakMap<StudioBridge, Store>();
function storeOf(api: StudioBridge): Store {
  const known = stores.get(api);
  if (known !== undefined) return known;
  const store: Store = { now: { widths: new Map(), shown: undefined }, listeners: new Set() };
  stores.set(api, store);
  return store;
}
function change(api: StudioBridge, next: Partial<Now>): void {
  const store = storeOf(api);
  store.now = { ...store.now, ...next };
  for (const listener of [...store.listeners]) listener();
}

export function useWidth(api: StudioBridge, tab: number): PageWidth & { readonly shown: number | undefined } {
  const store = storeOf(api);
  const now = useSyncExternalStore(
    (listener) => {
      store.listeners.add(listener);
      return () => void store.listeners.delete(listener);
    },
    () => store.now,
  );
  return { ...(now.widths.get(tab) ?? FULL), shown: now.shown };
}

export function setWidth(api: StudioBridge, tab: number, name: WidthName, points?: number): void {
  const { widths, shown } = storeOf(api).now;
  const free = points ?? (widths.get(tab)?.name === "full" || !widths.has(tab) ? Math.min(600, shown ?? 600) : (shown ?? 600));
  const next = new Map(widths);
  if (name === "full") next.delete(tab);
  else next.set(tab, { name, points: name === "free" ? Math.max(NARROWEST, Math.round(free)) : POINTS[name] });
  change(api, { widths: next });
}

export function setShown(api: StudioBridge, shown: number): void {
  if (storeOf(api).now.shown !== shown) change(api, { shown });
}

/** How much larger Studio itself is drawn. A page isn't, so its points are smaller than Studio's by as much. */
export function useZoom(api: StudioBridge): number {
  return useSyncExternalStore(
    (listener) => {
      window.addEventListener("resize", listener);
      return () => window.removeEventListener("resize", listener);
    },
    () => api.ownTabs?.zoom?.() ?? 1,
  );
}
