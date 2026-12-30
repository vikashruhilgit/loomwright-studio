// Whether the page of a running task is in Studio's window (D230): on the Browser screen, in the background, or behind the list
// of what it did. The choice is for one task, and starts as Settings says. The main process moves the page.
import { useEffect, useSyncExternalStore } from "react";
import type { StudioBridge } from "../../api/contract";
import { handsOff } from "../../commands/hands-off";
import { isEditableTarget, modalOpen } from "../../commands/keyboard";
import { goToWright } from "./own-tabs";

/** `page`: in the window. `list`: what it did, in the page's place. */
export type PageView = "background" | "page" | "list";

let can = false;
/** Show it was pressed before the window knew which task runs. */
let asked = false;
let choice: { readonly task: number; readonly view: PageView } | undefined;
/** The page that is in the window now. */
let onScreen: string | null = null;
const listeners = new Set<() => void>();
const tell = (): void => {
  for (const listener of [...listeners]) listener();
};
const subscribe = (listener: () => void): (() => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};

export function setPageView(task: number, view: PageView): void {
  choice = { task, view };
  tell();
}

/** `address` is null once no page is there. */
export function setOnScreen(address: string | null): void {
  onScreen = address;
  tell();
}

/** The address of the page in the window: what is really there, also after a page moved itself. */
export const useOnScreen = (): string | null => useSyncExternalStore(subscribe, () => onScreen);

/** What the owner sees of task `id`. Undefined where this Studio can't show the page at all: then no control for it is drawn. */
export const usePageView = (id: number | undefined): PageView | undefined => useSyncExternalStore(subscribe, () => (!can || id === undefined ? undefined : choice?.task === id ? choice.view : "background"));

/** The globe and the menu bar's Show it: Wright's tab, with the page of the running task in it. */
export function openBrowser(api: StudioBridge, id: number | undefined): void {
  // The list of what it did stays, when that is what the owner has open.
  if (id === undefined) asked = true;
  else if (!(choice?.task === id && choice.view === "list")) setPageView(id, "page");
  goToWright(api);
}

/** Whether a move of the window would take something from under the owner's hands. */
function ownerBusy(): boolean {
  if (modalOpen()) return true;
  const at = document.activeElement;
  if (at === null || !isEditableTarget(at)) return false;
  return (at instanceof HTMLInputElement || at instanceof HTMLTextAreaElement ? at.value : (at.textContent ?? "")) !== "";
}

/**
 * Applies the owner's default to a task that begins. Mounted once, for the window's whole life. A task starts from Chat, so from
 * there, and only from there, the window goes to the page by itself.
 */
export function usePageDefault(api: StudioBridge, known: boolean, id: number | undefined): void {
  useEffect(() => {
    let over = false;
    api.browser?.can().then(
      (yes) => {
        if (over) return;
        can = yes;
        tell();
      },
      () => undefined,
    );
    return () => {
      over = true;
      can = false;
      choice = undefined;
    };
  }, [api]);
  useEffect(() => {
    // Nothing runs, so there was nothing to show.
    if (known && id === undefined) asked = false;
    if (!known || id === undefined || api.browser === undefined || api.prefs === undefined) return undefined;
    let over = false;
    void Promise.all([api.browser.can(), api.prefs.get()]).then(
      ([yes, prefs]) => {
        const pressed = asked;
        asked = false;
        // The owner may have pressed Show it, or Move to background, while this was read.
        if (over || !yes || choice?.task === id || !(pressed || prefs.browserTasks === "window")) return;
        setPageView(id, "page");
        if (!/^#\/chat(?:[/?]|$)/.test(window.location.hash || "#/chat") || ownerBusy()) return;
        handsOff();
        goToWright(api);
      },
      () => undefined,
    );
    return () => {
      over = true;
    };
  }, [api, known, id]);
}
