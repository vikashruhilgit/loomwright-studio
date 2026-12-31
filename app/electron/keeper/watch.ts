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

/** Another keeper turned out to be there, only without a door yet. It may wait for Windows for long. */
export const KEPT_MS = 5 * 60_000;
/** After this long without an answer from Windows a keeper is started all the same. It looks for itself whether it can run. */
export const UNSURE_MS = 5 * 60_000;

/** What Windows says of the PC now. Undefined: no answer. */
export interface Around {
  readonly linux: "none" | "whole" | "half" | "unknown";
  readonly installer: boolean | undefined;
  /** An update of the kernel was cut off, and its script may still be at work. */
  readonly cutOff: boolean;
}

/** Why the app may not start a keeper by itself now, in words for the log. `goneMs` is how long none has been there. */
export function whyNotNow({ linux, installer, cutOff }: Around, goneMs: number): string | undefined {
  if (cutOff) return "an update of the kernel was cut off, and may still be at work";
  if (installer === true) return "Studio is being installed or uninstalled";
  if (linux === "none" || linux === "half") return "Windows doesn't list Studio's Linux as ready";
  return (linux === "unknown" || installer === undefined) && goneMs < UNSURE_MS ? "Windows doesn't answer" : undefined;
}

export interface KeeperWatchDeps {
  /** Whether no keeper is there. "Not known" is false. */
  readonly gone: () => Promise<boolean>;
  /** `whyNotNow`, with what is around now. */
  readonly held: (goneMs: number) => Promise<string | undefined>;
  readonly start: () => void;
  readonly log: (line: string) => void;
  readonly now?: () => number;
}

export interface KeeperWatch {
  look(): Promise<void>;
  /** The one that this started found another there. */
  kept(): void;
  /** The owner opened Studio again: it is tried anew. */
  opened(): void;
  /** Studio quits. None is started any more, also by a look that has begun. */
  stop(): void;
}

export function createKeeperWatch({ gone, held, start, log, now = Date.now }: KeeperWatchDeps): KeeperWatch {
  let looking = false;
  let stopped = false;
  /** How long none has been there while the PC was awake: during sleep nothing else gets on either. */
  let goneMs = 0;
  let lookedAt: number | undefined;
  let thereSince: number | undefined;
  let starts = 0;
  let nextAt = 0;
  let keptUntil = 0;
  let startedAt = Number.NEGATIVE_INFINITY;
  let said: string | undefined;

  /** Each reason once, not every five seconds. */
  const say = (line: string): void => {
    if (line !== said) log(line);
    said = line;
  };

  const once = async (): Promise<void> => {
    if (!(await gone())) {
      goneMs = keptUntil = 0;
      lookedAt = undefined;
      thereSince ??= now();
      if (now() - thereSince >= STEADY_MS) {
        starts = nextAt = 0;
        said = undefined;
      }
      return;
    }
    thereSince = undefined;
    goneMs += Math.max(0, Math.min(now() - (lookedAt ?? now()), 2 * LOOK_EVERY_MS));
    lookedAt = now();
    if (goneMs < GONE_FOR_MS || now() < Math.max(nextAt, keptUntil)) return;
    const wait = WAITS_MS[starts];
    if (wait === undefined) return say("the keeper ended each time, so it is not started again by itself. Opening Studio tries once more");
    const why = await held(goneMs);
    if (stopped) return;
    if (why !== undefined) return say(`no keeper answers, and none is started now: ${why}`);
    starts++;
    startedAt = now();
    nextAt = startedAt + wait;
    goneMs = 0;
    say(`no keeper answers, so one is started (${starts} of ${WAITS_MS.length})`);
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
    kept: () => {
      starts = Math.max(0, starts - 1);
      keptUntil = now() + KEPT_MS;
    },
    opened: () => {
      starts = keptUntil = 0;
      // Links open Studio too, and may come in a row.
      nextAt = startedAt + WAITS_MS[0];
      said = undefined;
    },
    stop: () => void (stopped = true),
  };
}
