// Going back to a Loomwright tab shows its last reading at once instead of a blank page, and says it is the earlier one
// until the new read lands. Kept in memory while the Loomwright screen is open, one store per screen, so nothing passes
// between kernels, and only while it is recent: `KEEP_MS` later the tab loads as if for the first time.
import { createContext, useContext, useMemo, useSyncExternalStore } from "react";
import type { ReactNode } from "react";
import { Loader } from "../../components/Loader/Loader";

export const KEEP_MS = 5 * 60_000;
const KEEP_COUNT = 40;

interface Kept {
  readonly body: unknown;
  readonly at: number;
}

interface EarlierShown {
  readonly at: number;
  readonly failed: boolean;
}

export class LastReads {
  readonly #kept = new Map<string, Kept>();
  /** The reads on show now that are still an earlier reading, by their owner: each one's time, and whether its new read failed. */
  readonly #earlier = new Map<object, { readonly at: number; readonly failed: boolean }>();
  #shown: EarlierShown | undefined;
  readonly #listeners = new Set<() => void>();

  keep(key: string, body: unknown, at: number): void {
    this.#kept.delete(key);
    this.#kept.set(key, { body, at });
    const oldest = this.#kept.keys().next();
    if (this.#kept.size > KEEP_COUNT && oldest.done !== true) this.#kept.delete(oldest.value);
  }

  /** The last good reading under `key`, if it is recent. A key names one read, so its body is that read's type. */
  recent<R>(key: string, now: number): { readonly body: R; readonly at: number } | undefined {
    const kept = this.#kept.get(key);
    return kept === undefined || now - kept.at > KEEP_MS ? undefined : (kept as { readonly body: R; readonly at: number });
  }

  /** `owner` shows a reading from `at`; `undefined` once its own read came back good, or it is gone. */
  showing(owner: object, at: number | undefined): void {
    if (this.#earlier.get(owner)?.at === at) return;
    if (at === undefined) this.#earlier.delete(owner);
    else this.#earlier.set(owner, { at, failed: false });
    this.#changed();
  }

  /** `owner`'s new read failed, so its earlier reading stays on show. */
  failed(owner: object): void {
    const earlier = this.#earlier.get(owner);
    if (earlier === undefined || earlier.failed) return;
    this.#earlier.set(owner, { at: earlier.at, failed: true });
    this.#changed();
  }

  #changed(): void {
    const all = [...this.#earlier.values()];
    this.#shown = all.length === 0 ? undefined : { at: Math.min(...all.map((e) => e.at)), failed: all.some((e) => e.failed) };
    for (const tell of this.#listeners) tell();
  }

  readonly subscribe = (tell: () => void): (() => void) => {
    this.#listeners.add(tell);
    return () => this.#listeners.delete(tell);
  };

  /** The oldest of the earlier readings on show, and whether a new read for one of them failed. */
  readonly shown = (): EarlierShown | undefined => this.#shown;
}

const Context = createContext<LastReads | undefined>(undefined);
export const useLastReads = (): LastReads | undefined => useContext(Context);

export function LastReadsProvider({ children }: { readonly children: ReactNode }) {
  const store = useMemo(() => new LastReads(), []);
  return <Context.Provider value={store}>{children}</Context.Provider>;
}

const TIME = new Intl.DateTimeFormat([], { hour: "2-digit", minute: "2-digit" });
const none = (): (() => void) => () => undefined;
const nothing = (): undefined => undefined;

/** Says that what is on show is the earlier reading. Laid over the page's top edge, so it moves nothing. */
export function EarlierReading() {
  const store = useLastReads();
  const shown = useSyncExternalStore(store?.subscribe ?? none, store?.shown ?? nothing);
  if (shown === undefined) return null;
  return (
    <div className="ld-wait ld-late">
      <p className="ld-wait-line" role="status" data-testid="loomwright-earlier-reading">
        {shown.failed ? null : <Loader turns={3} />}
        {`Showing what was read at ${TIME.format(shown.at)}. ${shown.failed ? "The new read failed." : "Reading again…"}`}
      </p>
    </div>
  );
}
