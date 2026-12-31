// The open app looks after its keeper: one that ended by itself is started again, so Studio never stays without a kernel
// until it is opened anew (docs/architecture/keeper.md). It knows nothing of Windows: `index.ts` gives it that. Two
// keepers never run, whatever this does, because the keeper's own lock ends the second.

export const LOOK_EVERY_MS = 5_000;
/** A keeper that has just been started has no door yet, and an installer that closes Studio ends the keeper first. */
export const GONE_FOR_MS = 10_000;
/** How long to wait after each start, before the next. After the last one Studio leaves it to the owner. */
export const WAITS_MS = [30_000, 2 * 60_000, 5 * 60_000, 15 * 60_000, 30 * 60_000] as const;
/** A keeper that was there for so long worked, and the next one that ends is a new case. */
export const STEADY_MS = 10 * 60_000;

export interface KeeperWatchDeps {
  /** Whether no keeper is there. "Not known" is false. */
  readonly gone: () => Promise<boolean>;
  /** Why none may be started now, in words for the log. `goneMs` is how long none has been there. */
  readonly held: (goneMs: number) => Promise<string | undefined>;
  readonly start: () => void;
  readonly log: (line: string) => void;
  readonly now?: () => number;
}

export interface KeeperWatch {
  look(): Promise<void>;
  /** The owner opened Studio again: it is tried anew. */
  opened(): void;
  /** Studio quits. None is started any more, also by a look that has begun. */
  stop(): void;
}

export function createKeeperWatch({ gone, held, start, log, now = Date.now }: KeeperWatchDeps): KeeperWatch {
  let looking = false;
  let stopped = false;
  let goneSince: number | undefined;
  let thereSince: number | undefined;
  let starts = 0;
  let nextAt = 0;
  let said: string | undefined;

  /** Each reason once, not every five seconds. */
  const say = (line: string): void => {
    if (line !== said) log(line);
    said = line;
  };

  const once = async (): Promise<void> => {
    if (!(await gone())) {
      goneSince = undefined;
      thereSince ??= now();
      if (now() - thereSince >= STEADY_MS) {
        starts = nextAt = 0;
        said = undefined;
      }
      return;
    }
    thereSince = undefined;
    goneSince ??= now();
    if (now() - goneSince < GONE_FOR_MS || now() < nextAt) return;
    const wait = WAITS_MS[starts];
    if (wait === undefined) return say("the keeper ended each time, so it is not started again by itself. Opening Studio tries once more");
    const why = await held(now() - goneSince);
    if (stopped) return;
    if (why !== undefined) return say(`no keeper runs, and none is started now: ${why}`);
    starts++;
    nextAt = now() + wait;
    goneSince = undefined;
    say(`no keeper runs, so it is started again (${starts} of ${WAITS_MS.length})`);
    start();
  };

  return {
    async look() {
      if (looking || stopped) return;
      looking = true;
      try {
        await once();
      } catch {
        // Not known this time.
      } finally {
        looking = false;
      }
    },
    opened: () => {
      starts = nextAt = 0;
      said = undefined;
    },
    stop: () => void (stopped = true),
  };
}
