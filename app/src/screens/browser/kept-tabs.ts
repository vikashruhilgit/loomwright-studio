// The sites the owner stays signed in to, as the window knows them (D283). The main process has them; this is the one copy the sidebar
// and the pop-up behind the eye both read. Nothing here goes to the kernel: no name and no number.
import { createElement, useSyncExternalStore } from "react";
import type { KeptTabsAction, KeptTabsAnswer, KeptTabsState, StudioBridge } from "../../api/contract";
import { menubarActions } from "../menubar/MenubarHost";

const NONE: KeptTabsState = Object.freeze({ ready: false, saved: false, locked: true, waiting: 0, sites: [] });

interface Copy {
  now: KeptTabsState;
  readonly look: () => Promise<void>;
  readonly subscribe: (listener: () => void) => () => void;
}
const copies = new WeakMap<StudioBridge, Copy>();

function copyOf(api: StudioBridge): Copy {
  const known = copies.get(api);
  if (known !== undefined) return known;
  const listeners = new Set<() => void>();
  let off: (() => void) | undefined;
  let asked = 0;
  const copy: Copy = {
    now: NONE,
    look: async () => {
      const mine = (asked += 1);
      const state = await api.keptTabs?.get().catch(() => undefined);
      // The answer to a later question is the newer one.
      if (state === undefined || mine !== asked) return;
      copy.now = state;
      for (const listener of [...listeners]) listener();
    },
    subscribe: (listener) => {
      listeners.add(listener);
      if (off === undefined && api.keptTabs !== undefined) {
        off = api.keptTabs.onChange(() => void copy.look());
        void copy.look();
      }
      return () => {
        listeners.delete(listener);
        if (listeners.size > 0) return;
        off?.();
        off = undefined;
      };
    },
  };
  copies.set(api, copy);
  return copy;
}

export function useKeptTabs(api: StudioBridge): KeptTabsState {
  const copy = copyOf(api);
  return useSyncExternalStore(copy.subscribe, () => copy.now);
}

/** Asks anew: Touch ID may have been set up since, and a tab may have gone to another site. */
export const lookAgain = (api: StudioBridge): Promise<void> => copyOf(api).look();

/** Done, and what is known is of after it. */
export async function actKept(api: StudioBridge, action: KeptTabsAction): Promise<KeptTabsAnswer> {
  const answer = await (api.keptTabs?.act(action) ?? Promise.reject(new Error("off"))).catch((): KeptTabsAnswer => ({ ok: false, why: "failed" }));
  await lookAgain(api);
  return answer;
}

export const CANT_OPEN = {
  refused: "Your saved sign-ins can't be opened any more. Sign out of everything, then sign in again.",
  failed: "Your sign-ins couldn't be opened. Try again.",
} as const;

/** From the sidebar, where there is no place to say more. */
export async function unlock(api: StudioBridge): Promise<void> {
  const answer = await actKept(api, { do: "unlock" });
  if (answer.ok || answer.why === "cancelled") return;
  menubarActions.toast({ status: { state: "failed", label: "still locked" }, title: "Your tabs are still locked.", body: answer.why === "refused" ? CANT_OPEN.refused : CANT_OPEN.failed });
}

export const LOCK = createElement("path", { d: "M6 11h12a1 1 0 0 1 1 1v8a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1v-8a1 1 0 0 1 1-1M8 11V7a4 4 0 0 1 8 0v4" });
