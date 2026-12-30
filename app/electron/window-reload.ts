// A window whose page ended by itself (D312) shows nothing and can't be used, so its page is loaded again. One that goes on
// ending is left after `MOST` tries in `WITHIN_MS`, and tried once more each time the owner comes back to the window.

const MOST = 3;
const WITHIN_MS = 60_000;

export interface WindowReload {
  /** Its page ended, for Electron's `reason`. */
  gone(reason: string): void;
  /** The owner came to the window. */
  focused(): void;
}

/** `load(fresh)`: the same page again, or from the start when the place itself may be what ends it. */
export function createWindowReload(load: (fresh: boolean) => void, now: () => number = () => performance.now()): WindowReload {
  let tries: number[] = [];
  let left = false;
  const again = (): void => {
    left = false;
    tries.push(now());
    load(tries.length > 1);
  };
  return {
    gone(reason) {
      // It ended because it was told to.
      if (reason === "clean-exit") return;
      tries = tries.filter((at) => now() - at < WITHIN_MS);
      if (tries.length < MOST) again();
      else left = true;
    },
    focused() {
      if (left) again();
    },
  };
}
