// The sites the owner stays signed in to, as the window knows them (D283). The main process has them; this is the one copy the sidebar
// and the two pop-ups read, the one behind the eye and the one under the key. Nothing here goes to the kernel: no name and no number.
import { createElement, useSyncExternalStore } from "react";
import type { BrowserTasksResponse, KeptTabsAction, KeptTabsAnswer, KeptTabsState, KeptTabsWhy, OwnTab, StudioBridge } from "../../api/contract";
import { menubarActions } from "../menubar/MenubarHost";
import { stopTask } from "./task";

/** Signing out goes on after this, whether the kernel has answered or not. */
const STOP_MS = 3_000;
/** What was said for less than this may not have been read. */
const READ_MS = 3_000;

const NONE: KeptTabsState = Object.freeze({ ready: false, saved: false, locked: true, waiting: 0, sites: [] });

/** Where a pop-up belongs: to a tab, by its number, or to the list under the key (D325). */
export const LIST = "list";
export type Place = number | typeof LIST;

/** What the owner pressed in a pop-up, and what came of it. It lives here, because the pop-up can be closed long before the answer. */
export interface KeptWork {
  readonly busy?: { readonly action: KeptTabsAction; readonly from?: PressedAt };
  /** Being signed out of everything. Goes ahead of what is under way. */
  readonly leaving?: true;
  /** To be said in the pop-up there, while its tab is on this host. The list has none. */
  readonly said?: Said & { readonly place: Place; readonly host: string; readonly at: number };
}
/** Where the owner pressed, as it was then. */
export interface PressedAt {
  readonly place: Place;
  readonly tab?: OwnTab;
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
  /** Whose pop-up is open, and where its tab is now. */
  popup: { readonly place: Place; readonly host: string } | undefined;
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
  let looking: Promise<void> | undefined;
  let next: Promise<void> | undefined;
  const copy: Copy = {
    now: NONE,
    work: {},
    popup: undefined,
    outs: 0,
    toasts: [],
    tell: () => {
      for (const listener of [...listeners]) listener();
    },
    // One question at a time, and one more after it: each starts a program, and a page can bring them about.
    look: () => {
      const ask = async (): Promise<void> => {
        const state = await api.keptTabs?.get().catch(() => undefined);
        // What was asked before a lock may still name sites. Another question follows it.
        if (state === undefined || (next !== undefined && copy.now.locked && !state.locked)) return;
        copy.now = state;
        copy.tell();
      };
      if (looking === undefined) return (looking = ask().finally(() => (looking = undefined)));
      return (next ??= looking.then(() => {
        next = undefined;
        return copy.look();
      }));
    },
    subscribe: (listener) => {
      listeners.add(listener);
      // Once and for good: a lock takes the names away also while another screen is open.
      if (!listening && api.keptTabs !== undefined) {
        listening = true;
        api.keptTabs.onChange((lock) => {
          // The names go at once. The rest waits for the answer.
          if (lock.locked) {
            const { never: _never, logins: _logins, loginsTrouble: _trouble, ...now } = copy.now;
            copy.now = { ...now, ...lock, sites: [] };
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

/** Whether there is anything to unlock, open or sign out of. */
export const anyKept = ({ saved, waiting, sites }: KeptTabsState): boolean => saved || waiting > 0 || sites.length > 0;

/** Asks anew: Touch ID may have been set up since, and a tab may have gone to another site. */
export const lookAgain = (api: StudioBridge): Promise<void> => copyOf(api).look();

/** Done, and what is known is of after it. */
async function actKept(api: StudioBridge, action: KeptTabsAction, password?: string): Promise<KeptTabsAnswer> {
  const answer = await (api.keptTabs?.act(action.do === "change-login" && password !== undefined ? { ...action, password } : action) ?? Promise.reject(new Error("off"))).catch((): KeptTabsAnswer => ({ ok: false, why: "failed" }));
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
  if (action.do === "remember") return remembered(action, at, answer, named);
  if (action.do === "fill-login") return answer.ok || answer.why === "cancelled" ? undefined : { kind: "failed", title: answer.why === "unsure" ? "Studio can't tell whether it was filled in" : "Nothing was filled in", body: fillWhy(answer.why) };
  if (action.do === "change-login" || action.do === "delete-login" || action.do === "delete-all-logins") return ofLogin(action.do, answer);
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
      if (why === "already") return failed(named ? `You already stay signed in to ${at}` : "That sign-in is already kept", "Open it from your sign-ins, behind the key beside the address.");
      return failed(title, "That didn't work. You are still signed in there, but nothing was kept.");
    }
    case "never":
      return failed("Studio may ask here again", `It couldn't be saved that Studio never asks at ${at}.`);
    case "ask-again":
      return failed("Studio still doesn't ask here", "That didn't work. Try again.");
    case "save":
      return failed(`Your sign-in${to} isn't saved`, "It still couldn't be saved.");
    case "open":
    case "open-login":
      return failed(`${named ? name : "The site"} didn't open`, why === "no-room" ? "Studio keeps up to 30 tabs open. Close one first." : why === "locked" ? "Your sign-ins are locked. Unlock them first." : "That didn't work. Try again.");
    case "sign-out":
      return failed(named ? `You are still signed in to ${name}` : "You are still signed in to a site", "Signing out didn't work: the saved sign-ins couldn't be changed. If they are locked now, unlock them, then sign out again.");
    case "unlock":
      return failed("Your sign-ins are still locked", why === "refused" ? CANT_OPEN.refused : CANT_OPEN.failed);
    case "lock":
      return undefined;
    case "sign-out-of-everything":
      return failed("Studio couldn't sign you out of everything", "Your tabs are closed, but some of it may be left. Try again.");
  }
}

type Did<A extends KeptTabsAction["do"]> = Extract<KeptTabsAction, { do: A }>;
/** What came of the question after a sign-in: of staying signed in, of the password, or of both. After a lock the page may be named only if nothing is kept or saved for it. */
function remembered({ stay, login, tab, host }: Did<"remember">, at: string, answer: KeptTabsAnswer, named: boolean): Words | undefined {
  const said = !login ? undefined : (answer.login ?? (answer.ok ? "failed" : answer.why));
  const told = named || !((stay && answer.ok) || said === "saved" || said === "already");
  if (stay && !answer.ok && answer.why === "locked" && said === "locked") return { kind: "failed", title: `Nothing was saved for ${at}`, body: "Your sign-ins are locked." };
  const kept = stay ? wordsFor({ do: "keep", tab, host }, at, answer, { named }) : undefined;
  const why = said === undefined || said === "saved" ? undefined : passwordWhy(said);
  const password: Words | undefined = why === undefined ? undefined : { kind: "failed", title: `The password${told ? ` for ${at}` : ""} isn't saved`, body: why };
  // It names the site, so it doesn't say that a password is saved there.
  if (kept !== undefined && !told && !answer.ok) return kept;
  if (kept !== undefined && password !== undefined) return { ...kept, kind: "failed", body: `${kept.body} ${password.title}. ${password.body}` };
  if (kept !== undefined) return said === "saved" ? { ...kept, body: `${kept.body} The password is saved.` } : kept;
  return password ?? (said === "saved" && !stay ? { kind: "more", title: `The password${told ? ` for ${at}` : ""} is saved`, body: "It is behind the key beside the address." } : undefined);
}
function passwordWhy(why: KeptTabsWhy): string {
  switch (why) {
    case "already":
      return "There is one with this username already. To replace it, press Change behind the key beside the address.";
    case "locked":
    case "cancelled":
      return "Your sign-ins are locked.";
    case "refused":
      return "Your saved passwords don't open. The key beside the address says what you can do.";
    case "full":
      return "Studio keeps up to 1,000 passwords. Delete one first.";
    case "bad-login":
      return "It has characters that Studio can't save.";
    default:
      return "That didn't work. Next time you sign in there, Studio asks again.";
  }
}
/** It names no site, so it can be said after a lock too. */
function fillWhy(why: KeptTabsWhy): string {
  if (why === "moved") return "The page changed meanwhile. Look at it, then press Fill in again.";
  if (why === "unsure") return "The page went or didn't answer. It may have your password.";
  if (why === "locked") return "Your sign-ins are locked now. Unlock them first.";
  if (why === "refused") return "The saved password can't be opened. Type it yourself, then press Change behind the key beside the address.";
  return "That didn't work. Try again, or type it yourself.";
}
function ofLogin(did: "change-login" | "delete-login" | "delete-all-logins", answer: KeptTabsAnswer): Words | undefined {
  if (answer.ok) return answer.left === true ? { kind: "failed", title: "The old password isn't quite gone", body: "It is off the list, but its locked file couldn't be deleted. Studio tries again when you next unlock." } : undefined;
  if (answer.why === "cancelled") return undefined;
  const locked = answer.why === "locked" ? "Your sign-ins are locked now. Unlock them first." : undefined;
  if (did === "change-login") return { kind: "failed", title: "Nothing was changed", body: locked ?? (answer.why === "already" ? "Another saved password there has this username." : answer.why === "bad-login" ? "It has characters that Studio can't save." : answer.why === "refused" ? "The saved password can't be opened. Type a new one too." : "That didn't work. Try again.") };
  return { kind: "failed", title: did === "delete-login" ? "The password isn't deleted" : "Not every password is deleted", body: locked ?? "That didn't work. Try again." };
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

/** This pop-up is open, on this host. `host` is empty while the page loads, and for the list. */
export function popupAt(api: StudioBridge, place: Place, host: string): void {
  const copy = copyOf(api);
  copy.popup = { place, host };
  const { said } = copy.work;
  if (said?.place === place && host !== "" && said.host !== host) unsay(copy, false);
}
/** `read`: the owner closed it themself. */
export function popupGone(api: StudioBridge, place: Place, read: boolean): void {
  const copy = copyOf(api);
  if (copy.popup?.place === place) copy.popup = undefined;
  if (copy.work.said?.place === place) unsay(copy, read);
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
 * The answer is said in the pop-up if that is still open there, else in a message. `from`: undefined for the sidebar. Answers whether it was done, with nothing left of it.
 * `password`: a new one for a saved login. It is beside the action, because that stays here while Studio works on it.
 */
export async function pressKept(api: StudioBridge, action: KeptTabsAction, from?: PressedAt, password?: string): Promise<boolean> {
  const copy = copyOf(api);
  if (copy.work.leaving === true) return false;
  if (action.do === "lock") return (await actKept(api, action)).ok;
  if (action.do === "sign-out-of-everything") {
    copy.outs += 1;
    const { said: _said, ...rest } = copy.work;
    copy.work = { ...rest, leaving: true };
    copy.tell();
    await stopReading(api);
    const answer = await actKept(api, action);
    const words = wordsFor(action, "", answer);
    const { leaving: _leaving, ...left } = copy.work;
    copy.work = left;
    copy.tell();
    if (words !== undefined) toast(words);
    return answer.ok;
  }
  if (copy.work.busy !== undefined) return false;
  const { outs } = copy;
  copy.work = { busy: { action, ...(from === undefined ? {} : { from }) } };
  copy.tell();
  const answer = await actKept(api, action, password);
  const { busy: _busy, ...rest } = copy.work;
  copy.work = rest;
  // A tab that a lock has closed may still be on the list here for a moment.
  const closes = copy.now.locked && (action.do === "sign-out" || (action.do === "keep" && answer.ok));
  const here = from !== undefined && copy.popup?.place === from.place && (copy.popup.host === from.host || copy.popup.host === "") && !closes;
  const words = wordsFor(action, from?.host ?? "", answer, { here: here && from.place !== LIST });
  const locked = wordsFor(action, from?.host ?? "", answer, { here: here && from.place !== LIST, named: false });
  const all = answer.ok && answer.left !== true;
  if (words === undefined || locked === undefined || outs !== copy.outs) {
    copy.tell();
    return all;
  }
  if (here) copy.work = { ...rest, said: { place: from.place, host: from.host, at: Date.now(), words: copy.now.locked ? locked : words, locked } };
  copy.tell();
  if (!here) inToast(copy, { words, locked });
  return all;
}

export const KEY = createElement("path", { d: "M12 15.9a4 4 0 1 1-8 0 4 4 0 0 1 8 0M10.8 13 19.5 4.5M15.9 8.1l2.9 2.9" });
export const LOCK = createElement("path", { d: "M6 11h12a1 1 0 0 1 1 1v8a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1v-8a1 1 0 0 1 1-1M8 11V7a4 4 0 0 1 8 0v4" });
