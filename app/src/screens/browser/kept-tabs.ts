// The sites the owner stays signed in to, as the window knows them (D283). The main process has them; this is the one copy the sidebar
// and the pop-up behind the eye both read. Nothing here goes to the kernel: no name and no number.
import { createElement, useSyncExternalStore } from "react";
import type { BrowserTasksResponse, KeptTabsAction, KeptTabsAnswer, KeptTabsState, OwnTab, StudioBridge } from "../../api/contract";
import { menubarActions } from "../menubar/MenubarHost";
import { stopTask } from "./task";

/** Signing out goes on after this, whether the kernel has answered or not. */
const STOP_MS = 3_000;
/** What was said for less than this may not have been read. */
const READ_MS = 3_000;

const NONE: KeptTabsState = Object.freeze({ ready: false, saved: false, locked: true, waiting: 0, sites: [] });

/** What the owner pressed behind the eye, and what came of it. It lives here, because the pop-up can be closed long before the answer. */
export interface KeptWork {
  readonly busy?: { readonly action: KeptTabsAction; readonly from?: PressedAt };
  /** Being signed out of everything. Goes ahead of what is under way. */
  readonly leaving?: true;
  /** To be said in the pop-up of this tab, while it is on this host. */
  readonly said?: Said & { readonly tab: number; readonly host: string; readonly at: number };
}
/** Where the owner pressed, as it was then. */
export interface PressedAt {
  readonly tab: OwnTab;
  readonly kept: KeptTabsState;
  readonly host: string;
}
/** `locked`: the same without a kept site's name, for when they are locked. */
interface Said {
  readonly words: Words;
  readonly locked: Words;
}
export interface Words {
  readonly title: string;
  readonly body: string;
  readonly kind: "failed" | "more" | "not-lasting";
}

interface Copy {
  now: KeptTabsState;
  work: KeptWork;
  /** The tab whose pop-up is open, and where it is now. */
  popup: { readonly tab: number; readonly host: string } | undefined;
  /** How often the owner signed out of everything: what was pressed before has nothing more to say. */
  outs: number;
  /** Messages with a kept site's name in them. */
  readonly toasts: { readonly id: string; readonly locked: Words }[];
  readonly tell: () => void;
  readonly look: () => Promise<void>;
  readonly subscribe: (listener: () => void) => () => void;
}
const copies = new WeakMap<StudioBridge, Copy>();

function copyOf(api: StudioBridge): Copy {
  const known = copies.get(api);
  if (known !== undefined) return known;
  const listeners = new Set<() => void>();
  let listening = false;
  let asked = 0;
  const copy: Copy = {
    now: NONE,
    work: {},
    popup: undefined,
    outs: 0,
    toasts: [],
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
      // Once and for good: a lock takes the names away also while another screen is open.
      if (!listening && api.keptTabs !== undefined) {
        listening = true;
        api.keptTabs.onChange((lock) => {
          // The names go at once. The rest waits for the answer.
          if (lock.locked) {
            copy.now = { ...copy.now, ...lock, sites: [] };
            const { said } = copy.work;
            if (said !== undefined) copy.work = { ...copy.work, said: { ...said, words: said.locked } };
            const open = new Set(menubarActions.getSnapshot().toasts.map(({ id }) => id));
            for (const { id, locked } of copy.toasts.splice(0)) {
              if (!open.has(id)) continue;
              menubarActions.dismiss(id);
              toast(locked);
            }
            copy.tell();
          }
          void copy.look();
        });
        void copy.look();
      }
      return () => {
        listeners.delete(listener);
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

/** What the owner has to hear of an answer, if anything. `at`: the host the tab was on. `named`: a kept site may be named. `here`: it is said in the pop-up, which shows by itself what isn't saved. */
export function wordsFor(action: KeptTabsAction, at: string, answer: KeptTabsAnswer, { named = true, here = false } = {}): Words | undefined {
  const failed = (title: string, body: string): Words => ({ kind: "failed", title, body });
  const name = "name" in action ? action.name : at;
  const to = named ? ` to ${name}` : "";
  if (answer.ok && action.do === "sign-out") {
    if (answer.left !== true) return undefined;
    return failed(named ? `You may still be signed in to ${name}` : "You may still be signed in to a site", "The kept sign-in is gone, but another of your tabs may still be signed in there. Signing out of everything ends that too.");
  }
  if (answer.ok) {
    const more = [
      ...(answer.left === true ? [`Another of your tabs may still be signed in${named ? to : " there"} without the lock. Signing out of everything ends that too.`] : []),
      ...(answer.also === undefined
        ? []
        : [named ? `You had signed in to ${answer.also.join(", ")} through ${name}. If it asks again, it gets the sign-in from this tab.` : "You had signed in to another kept site through it. If that asks again, it gets the new sign-in."]),
    ];
    if (answer.unsaved === true && !here) {
      return failed(`Your sign-in${to} isn't saved`, [named ? "If its tab locks now, you have to sign in again. Press the eye there to save it." : "You may have to sign in again.", ...more].join(" "));
    }
    return more.length === 0 ? undefined : { kind: "more", title: `You stay signed in${to}`, body: more.join(" ") };
  }
  const { why } = answer;
  if (why === "cancelled") return undefined;
  switch (action.do) {
    case "keep": {
      // That page isn't a kept one, so its name may be said, but for "already".
      const title = `Your sign-in to ${at} isn't kept`;
      if (why === "not-lasting") return { kind: "not-lasting", title: "This sign-in can't be kept", body: `${at} ends it when its page closes. Sign in again next time.` };
      if (why === "locked") return failed(title, "Your sign-ins are locked, so nothing was kept.");
      if (why === "moved") return failed(title, "The page went to another address, so nothing was kept.");
      if (why === "already") return failed(named ? `You already stay signed in to ${at}` : "That sign-in is already kept", "Open it from the list behind the eye.");
      return failed(title, "That didn't work. You are still signed in there, but nothing was kept.");
    }
    case "save":
      return failed(`Your sign-in${to} isn't saved`, "It still couldn't be saved.");
    case "open":
      return failed(`${named ? name : "The site"} didn't open`, why === "no-room" ? "Studio keeps up to 30 tabs open. Close one first." : why === "locked" ? "Your sign-ins are locked. Unlock them first." : "That didn't work. Try again.");
    case "sign-out":
      return failed(named ? `You are still signed in to ${name}` : "You are still signed in to a site", "Signing out didn't work: the saved sign-ins couldn't be changed. If they are locked now, unlock them, then sign out again.");
    case "unlock":
      return failed("Your tabs are still locked", why === "refused" ? CANT_OPEN.refused : CANT_OPEN.failed);
    case "lock":
      return undefined;
    case "sign-out-of-everything":
      return failed("Studio couldn't sign you out of everything", "Your tabs are closed, but some of it may be left. Try again.");
  }
}

function toast({ kind, title, body }: Words): void {
  menubarActions.toast({ status: kind === "more" ? { state: "ok", label: "kept" } : { state: "failed", label: "not done" }, title: `${title}.`, body });
}
function inToast(copy: Copy, { words, locked }: Said): void {
  if (copy.now.locked) return toast(locked);
  toast(words);
  const id = menubarActions.getSnapshot().toasts.at(-1)?.id;
  if (id !== undefined && (words.title !== locked.title || words.body !== locked.body)) copy.toasts.push({ id, locked });
}

export function useKeptWork(api: StudioBridge): KeptWork {
  const copy = copyOf(api);
  return useSyncExternalStore(copy.subscribe, () => copy.work);
}

/** What was said in the pop-up goes, and into a message if there was no time to read it. */
function unsay(copy: Copy, read: boolean): void {
  const { said, ...rest } = copy.work;
  if (said === undefined) return;
  copy.work = rest;
  copy.tell();
  if (!read && Date.now() - said.at < READ_MS) inToast(copy, said);
}

/** This tab's pop-up is open, on this host. `host` is empty while the page loads. */
export function popupAt(api: StudioBridge, tab: number, host: string): void {
  const copy = copyOf(api);
  copy.popup = { tab, host };
  const { said } = copy.work;
  if (said !== undefined && host !== "" && said.host !== host) unsay(copy, false);
}
/** `read`: the owner closed it themself. */
export function popupGone(api: StudioBridge, tab: number, read: boolean): void {
  const copy = copyOf(api);
  if (copy.popup?.tab === tab) copy.popup = undefined;
  unsay(copy, read);
}

/** Ends what Wright is reading. Asks the kernel itself: the window may not have heard of a task that has just begun. */
async function stopReading(api: StudioBridge): Promise<void> {
  const stop = async (): Promise<void> => {
    const now = await api.request<BrowserTasksResponse>({ method: "GET", path: "/browser/tasks" });
    if (now.ok && now.body.running !== null) await stopTask(api, now.body.running);
  };
  await Promise.race([stop().catch(() => undefined), new Promise((done) => setTimeout(done, STOP_MS))]);
}

/**
 * One press at a time, but locking and signing out of everything never wait for another: that one may be waiting for a finger.
 * The answer is said in the tab's pop-up if that is still open there, else in a message. `from`: undefined for the sidebar.
 */
export async function pressKept(api: StudioBridge, action: KeptTabsAction, from?: PressedAt): Promise<void> {
  const copy = copyOf(api);
  if (copy.work.leaving === true) return;
  if (action.do === "lock") return void (await actKept(api, action));
  if (action.do === "sign-out-of-everything") {
    copy.outs += 1;
    const { said: _said, ...rest } = copy.work;
    copy.work = { ...rest, leaving: true };
    copy.tell();
    await stopReading(api);
    const words = wordsFor(action, "", await actKept(api, action));
    const { leaving: _leaving, ...left } = copy.work;
    copy.work = left;
    copy.tell();
    if (words !== undefined) toast(words);
    return;
  }
  if (copy.work.busy !== undefined) return;
  const { outs } = copy;
  copy.work = { busy: { action, ...(from === undefined ? {} : { from }) } };
  copy.tell();
  const answer = await actKept(api, action);
  const { busy: _busy, ...rest } = copy.work;
  copy.work = rest;
  // A tab that a lock has closed may still be on the list here for a moment.
  const closes = copy.now.locked && (action.do === "sign-out" || (action.do === "keep" && answer.ok));
  const here = from !== undefined && copy.popup?.tab === from.tab.id && (copy.popup.host === from.host || copy.popup.host === "") && !closes;
  const words = wordsFor(action, from?.host ?? "", answer, { here });
  const locked = wordsFor(action, from?.host ?? "", answer, { here, named: false });
  if (words === undefined || locked === undefined || outs !== copy.outs) return copy.tell();
  if (here) copy.work = { ...rest, said: { tab: from.tab.id, host: from.host, at: Date.now(), words: copy.now.locked ? locked : words, locked } };
  copy.tell();
  if (!here) inToast(copy, { words, locked });
}

export const LOCK = createElement("path", { d: "M6 11h12a1 1 0 0 1 1 1v8a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1v-8a1 1 0 0 1 1-1M8 11V7a4 4 0 0 1 8 0v4" });
