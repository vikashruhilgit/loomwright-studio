// What a watching source answers (`./watch.ts` says how it is used). Apart, so a source and `./watch.ts` make no cycle.
import type { SourceItem, WatchPollSpec } from "../integrations/types.js";
import type { Store } from "../store/store.js";
import type { ReadPage } from "../web/page-read.js";

/** What a source reads through. Tests give their own reader; the kernel's is the real one. */
export interface WatchDeps {
  readonly readPage?: ReadPage;
}

export interface WatchProblem {
  readonly code: string;
  /** A plain sentence in Studio's words. Never a page's. */
  readonly says: string;
  /** It won't pass by itself: the owner is told at the first look that meets it. */
  readonly lasts: boolean;
}

/** What one look came to, beside what was remembered. */
export interface Looked {
  /** What to remember. Absent: what was remembered stays. */
  readonly state?: unknown;
  /** What to remember instead when the start must wait for room (`mostStarts`). Absent: what was remembered stays. */
  readonly heldState?: unknown;
  /** What is new: one start of the playbook each. A source that can find several gives no more than `room`. */
  readonly items: readonly SourceItem[];
  /** How many more are new and had no room. `state` leaves them out, so they are still new at a later look. */
  readonly waiting?: number;
  /** A plain sentence for the Automations page. */
  readonly found: string;
  readonly problem?: WatchProblem;
  /** Look again this soon, when the playbook's own interval is longer. */
  readonly againInSeconds?: number;
  /** Look again no sooner than this. */
  readonly notBefore?: string;
}

export type Settle = (at: { readonly store: Store; readonly state: unknown; readonly now: Date; readonly playbook: number; readonly room: number }) => Looked;

/** What a source is to the owner, in plain words. */
export interface WatchWords {
  /** "the page https://… changes": what the playbook waits for. */
  readonly waits: string;
  /** What counts, and what doesn't. */
  readonly counts: string;
  /** How often it looks. */
  readonly looks: string;
}

export interface WatchSource<S extends WatchPollSpec = WatchPollSpec> {
  readonly source: S["source"];
  readonly filterKeys: readonly string[];
  readonly leastSeconds: number;
  /**
   * The most starts in a day: a bound of the kernel's, not a policy. What a playbook does can change the page or start the
   * run it waits for, by ways nobody can follow, and this ends such a circle.
   */
  readonly mostStarts: number;
  /** Whether `state` is one this source wrote. */
  readonly knows: (state: unknown) => boolean;
  /** The spec's filters, checked and as they are stored. Throws `TriggerError`. */
  readonly filters: (given: Readonly<Record<string, unknown>>) => S["filters"];
  /** What only the store can say, when the spec is saved. Answers the filters as they are stored. */
  readonly check?: (store: Store, spec: S) => S["filters"];
  readonly look: (store: Store, spec: S, deps: WatchDeps) => Promise<Settle>;
  /** What is there now, for a dry run: nothing is remembered. */
  readonly preview: (store: Store, spec: S, deps: WatchDeps, now: Date) => Promise<{ readonly items: readonly SourceItem[] } | { readonly problem: WatchProblem }>;
  readonly words: (store: Store, spec: S) => WatchWords;
}

/** "every 15 minutes", "every 2 hours", "every day". */
export function everyWords(seconds: number): string {
  for (const [unit, size] of [["day", 86_400], ["hour", 3_600], ["minute", 60]] as const) {
    if (seconds % size === 0) return seconds === size ? `every ${unit}` : `every ${seconds / size} ${unit}s`;
  }
  return `every ${seconds} seconds`;
}
