// The sites the owner stays signed in to, as the window knows them (D283). The main process has them; this is the one copy the sidebar
// and the pop-up behind the eye both read. Nothing here goes to the kernel: no name and no number.
import { createElement, useSyncExternalStore } from "react";
import type { KeptTabsAction, KeptTabsAnswer, KeptTabsState, OwnTab, StudioBridge } from "../../api/contract";
import { menubarActions } from "../menubar/MenubarHost";

const NONE: KeptTabsState = Object.freeze({ ready: false, saved: false, locked: true, waiting: 0, sites: [] });

/** What the owner pressed behind the eye, and what came of it. It lives here, because the pop-up can be closed long before the answer. */
export interface KeptWork {
  /** `tab` and `kept`: as they were at the press. */
  readonly busy?: { readonly action: KeptTabsAction; readonly tab: OwnTab; readonly kept: KeptTabsState };
  /** To be said in the pop-up of this tab, while it is on this host. */
  readonly said?: { readonly tab: number; readonly host: string; readonly words: Words };
}
export interface Words {
  readonly title: string;
  readonly body: string;
  readonly kind: "failed" | "more" | "not-lasting";
}

interface Copy {
  now: KeptTabsState;
  work: KeptWork;
  /** The tab whose pop-up is open. */
  popup: number | undefined;
  readonly tell: () => void;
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
    work: {},
    popup: undefined,
    tell: () => {
      for (const listener of [...listeners]) listener();
    },
    look: async () => {
      const mine = (asked += 1);
      const state = await api.keptTabs?.get().catch(() => undefined);
      // The answer to a later question is the newer one.
      if (state === undefined || mine !== asked) return;
      copy.now = state;
      copy.tell();
    },
    subscribe: (listener) => {
      listeners.add(listener);
      if (off === undefined && api.keptTabs !== undefined) {
        off = api.keptTabs.onChange((lock) => {
          // The names go at once. The rest waits for the answer.
          if (lock.locked) {
            copy.now = { ...copy.now, ...lock, sites: [] };
            copy.tell();
          }
          void copy.look();
        });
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
async function actKept(api: StudioBridge, action: KeptTabsAction): Promise<KeptTabsAnswer> {
  const answer = await (api.keptTabs?.act(action) ?? Promise.reject(new Error("off"))).catch((): KeptTabsAnswer => ({ ok: false, why: "failed" }));
  await lookAgain(api);
  return answer;
}

const CANT_OPEN = {
  refused: "Your saved sign-ins can't be opened any more. Sign out of everything, then sign in again.",
  failed: "Your sign-ins couldn't be opened. Try again.",
} as const;

/** What the owner has to hear of an answer, if anything. `host`: the site the tab was on. */
export function wordsFor(action: KeptTabsAction, host: string, answer: KeptTabsAnswer): Words | undefined {
  if (answer.ok) {
    const more = [
      ...(answer.left === true ? [`Another of your tabs may still be signed in to ${host} without the lock. Signing out of everything ends that too.`] : []),
      ...(answer.also === undefined ? [] : [`You had signed in to ${answer.also.join(", ")} through ${host}. If it asks again, it gets the sign-in from this tab.`]),
    ];
    return more.length === 0 ? undefined : { kind: "more", title: `You stay signed in to ${host}`, body: more.join(" ") };
  }
  const { why } = answer;
  const failed = (title: string, body: string): Words => ({ kind: "failed", title, body });
  if (why === "cancelled") return undefined;
  switch (action.do) {
    case "keep": {
      const title = `Your sign-in to ${host} isn't kept`;
      if (why === "not-lasting") return { kind: "not-lasting", title: "This sign-in can't be kept", body: `${host} ends it when its page closes. Sign in again next time.` };
      if (why === "locked") return failed(title, "Studio stayed locked, so nothing was kept.");
      if (why === "moved") return failed(title, "The page went to another address, so nothing was kept.");
      if (why === "already") return failed(title, `You already stay signed in to ${host}. Open it from the list behind the eye.`);
      return failed(title, "That didn't work. You are still signed in there, but nothing was kept.");
    }
    case "save":
      return failed(`Your sign-in to ${action.name} isn't saved`, "It still couldn't be saved.");
    case "open":
      return failed(`${action.name} didn't open`, why === "no-room" ? "Studio keeps up to 30 tabs open. Close one first." : "Your sign-ins are locked. Unlock them first.");
    case "sign-out":
      return failed(`You are still signed in to ${action.name}`, "The saved sign-ins couldn't be changed. If they are locked now, unlock them, then sign out again.");
    case "unlock":
      return failed("Your tabs are still locked", why === "refused" ? CANT_OPEN.refused : CANT_OPEN.failed);
    case "lock":
      return undefined;
    case "sign-out-of-everything":
      return failed("Studio couldn't sign you out of everything", "Your tabs are closed, but some of it may be left. Try again.");
  }
}

function inToast({ kind, title, body }: Words): void {
  menubarActions.toast({ status: kind === "more" ? { state: "ok", label: "kept" } : { state: "failed", label: "not done" }, title: `${title}.`, body });
}

export function useKeptWork(api: StudioBridge): KeptWork {
  const copy = copyOf(api);
  return useSyncExternalStore(copy.subscribe, () => copy.work);
}

/** This tab's pop-up is open. Answers what to do when it closes. What it has said is said then. */
export function popupOpen(api: StudioBridge, tab: number): () => void {
  const copy = copyOf(api);
  copy.popup = tab;
  return () => {
    if (copy.popup === tab) copy.popup = undefined;
    if (copy.work.said === undefined) return;
    const { said: _said, ...rest } = copy.work;
    copy.work = rest;
    copy.tell();
  };
}

/** One press at a time. The answer is said in the tab's pop-up if that is open then, else in a message. */
export async function pressKept(api: StudioBridge, action: KeptTabsAction, tab: OwnTab, kept: KeptTabsState, host: string): Promise<void> {
  const copy = copyOf(api);
  if (copy.work.busy !== undefined) return;
  copy.work = { busy: { action, tab, kept } };
  copy.tell();
  const words = wordsFor(action, host, await actKept(api, action));
  const here = copy.popup === tab.id && action.do !== "sign-out-of-everything";
  copy.work = words !== undefined && here ? { said: { tab: tab.id, host, words } } : {};
  copy.tell();
  if (words !== undefined && !here) inToast(words);
}

/** From the sidebar, where there is no place to say more. */
export async function unlock(api: StudioBridge): Promise<void> {
  const words = wordsFor({ do: "unlock" }, "", await actKept(api, { do: "unlock" }));
  if (words !== undefined) inToast(words);
}

export const LOCK = createElement("path", { d: "M6 11h12a1 1 0 0 1 1 1v8a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1v-8a1 1 0 0 1 1-1M8 11V7a4 4 0 0 1 8 0v4" });
