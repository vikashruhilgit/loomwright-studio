// How Wright looks (D216): the owner's pick, read by every avatar of Wright, so one change shows everywhere at once.
// It is only how this app draws Wright, so it lives beside the folded sidebar in the window's own storage: read before
// the first paint (no whale that turns into something else), and shared by every window of the app. The kernel never
// sees it. A missing or unknown value is the whale.
import { useSyncExternalStore } from "react";
import { WRIGHT_LOOKS } from "./creatures";
import type { WrightLook } from "./creatures";

export const WRIGHT_LOOK_KEY = "loomwright-studio.wright-look";
const DEFAULT_LOOK: WrightLook = "whale";

const listeners = new Set<() => void>();
let current: WrightLook | undefined;

function stored(): WrightLook {
  try {
    const value = window.localStorage.getItem(WRIGHT_LOOK_KEY);
    return WRIGHT_LOOKS.find((look) => look === value) ?? DEFAULT_LOOK;
  } catch {
    return DEFAULT_LOOK;
  }
}

function tell(look: WrightLook): void {
  current = look;
  for (const listener of listeners) listener();
}

export function wrightLook(): WrightLook {
  return (current ??= stored());
}

/** Changes Wright everywhere. False when it couldn't be kept: it then holds only until Studio closes. */
export function setWrightLook(look: WrightLook): boolean {
  let kept = true;
  try {
    window.localStorage.setItem(WRIGHT_LOOK_KEY, look);
  } catch {
    kept = false;
  }
  tell(look);
  return kept;
}

/** Another window changed it (`storage` never fires in the window that wrote). A null key is the storage cleared. */
function onStorage(event: StorageEvent): void {
  if (event.key === WRIGHT_LOOK_KEY || event.key === null) tell(stored());
}

function subscribe(listener: () => void): () => void {
  if (listeners.size === 0) window.addEventListener("storage", onStorage);
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) window.removeEventListener("storage", onStorage);
  };
}

export function useWrightLook(): WrightLook {
  return useSyncExternalStore(subscribe, wrightLook);
}
