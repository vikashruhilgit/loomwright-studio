// One slow read shared by every reader, served stale while it refreshes (D70, the System health hang of 2026-12-11).
//
// Under load `machine-health.sh` takes longer than the page's poll. The old cache expired a fixed interval after a read
// STARTED and was keyed per reader, so a slow read was overlapped by the next one, each one slowed the others, and
// `GET /health` outlived the app's request deadline: the page never left "Reading the machine…" exactly when the
// machine was busiest. This holds the rules that end that:
//   - at most one read in flight, ever (a reader that finds one in flight never starts another);
//   - a reader gets the last good value at once, with its age and whether a refresh is running; only a reader with no
//     value yet waits;
//   - the next read is due a gap after the last one FINISHED, and that gap is at least as long as the last read took, so
//     the read runs at most half the time however slow the machine is; a failed read doubles the gap, up to a ceiling;
//   - a failed read keeps the last good value (its note says why), rather than replacing numbers with nothing; with no
//     good value yet, the newest failed one is served.
// Mechanism only (invariant 1): a cache and a clock, no threshold about the machine.

export interface SingleFlightOptions {
  /** The shortest gap between one read finishing and the next starting. */
  readonly minIntervalMs: number;
  /** The longest gap, however slow or failing the read. */
  readonly maxBackoffMs: number;
  /** Milliseconds now. Default `Date.now`. */
  readonly clock?: () => number;
}

/** One read's outcome. `ok: false` backs off, and keeps the previous value when there is one. */
export interface ReadOutcome<T> {
  readonly value: T;
  readonly ok: boolean;
  /** Why the read failed (`ok: false`), shown beside the value that was kept. */
  readonly note?: string | null;
}

export interface Served<T> {
  readonly value: T;
  /** Milliseconds since the served value's read finished. */
  readonly ageMs: number;
  /** A newer read is running now. */
  readonly refreshing: boolean;
  /** Why the newest read did not replace this value, or null when it did. */
  readonly note: string | null;
}

export class SingleFlight<T> {
  readonly #min: number;
  readonly #max: number;
  readonly #clock: () => number;
  #key: string | undefined;
  #value: { readonly value: T; readonly doneMs: number; readonly ok: boolean } | undefined;
  #note: string | null = null;
  #flight: Promise<void> | undefined;
  #failure: { readonly gen: number; readonly error: unknown } | undefined;
  #gen = 0;
  #gapMs: number;
  #dueMs = 0;

  constructor(options: SingleFlightOptions) {
    this.#min = options.minIntervalMs;
    this.#max = Math.max(options.maxBackoffMs, options.minIntervalMs);
    this.#clock = options.clock ?? Date.now;
    this.#gapMs = this.#min;
  }

  /** Whether a read is running now. */
  get inFlight(): boolean {
    return this.#flight !== undefined;
  }

  /** The gap after the last read before the next is due (for the tests and the evidence). */
  get gapMs(): number {
    return this.#gapMs;
  }

  /**
   * The value for `key` (a different key, such as another install, drops the old value). Starts a read only when none
   * is running and the value is missing or due; waits only when there is no value yet. Rejects only when a read for
   * the current key threw and there is still no value.
   */
  async get(key: string, load: () => Promise<ReadOutcome<T>>): Promise<Served<T>> {
    if (key !== this.#key) {
      this.#key = key;
      this.#drop();
    }
    if (this.#flight === undefined && (this.#value === undefined || this.#clock() >= this.#dueMs)) this.#start(load);
    while (this.#value === undefined) {
      if (this.#flight === undefined) {
        const failed = this.#failure;
        if (failed !== undefined && failed.gen === this.#gen) {
          this.#failure = undefined;
          throw failed.error;
        }
        this.#start(load);
      }
      await this.#flight;
    }
    return { value: this.#value.value, ageMs: Math.max(0, this.#clock() - this.#value.doneMs), refreshing: this.#flight !== undefined, note: this.#note };
  }

  /** Forget the value (after a write it would misreport): the next `get` waits for a read that started after this. */
  invalidate(): void {
    this.#drop();
  }

  #drop(): void {
    this.#gen += 1;
    this.#value = undefined;
    this.#note = null;
    this.#dueMs = 0;
  }

  #start(load: () => Promise<ReadOutcome<T>>): void {
    const gen = this.#gen;
    const startMs = this.#clock();
    const flight = (async () => {
      try {
        const out = await load();
        const doneMs = this.#clock();
        if (gen !== this.#gen) return;
        const took = Math.max(0, doneMs - startMs);
        if (out.ok) {
          this.#value = { value: out.value, doneMs, ok: true };
          this.#note = null;
          this.#gapMs = Math.min(this.#max, Math.max(this.#min, took));
        } else {
          // Only a good value is kept over a failed read; a newer failed one replaces an older failed one.
          if (this.#value === undefined || !this.#value.ok) this.#value = { value: out.value, doneMs, ok: false };
          this.#note = out.note ?? null;
          this.#gapMs = Math.min(this.#max, Math.max(this.#min, took, this.#gapMs * 2));
        }
        this.#dueMs = doneMs + this.#gapMs;
      } catch (error) {
        if (gen !== this.#gen) return;
        this.#failure = { gen, error };
        this.#gapMs = Math.min(this.#max, Math.max(this.#min, this.#gapMs * 2));
        this.#dueMs = this.#clock() + this.#gapMs;
      }
    })().finally(() => {
      if (this.#flight === flight) this.#flight = undefined;
    });
    this.#flight = flight;
  }
}
