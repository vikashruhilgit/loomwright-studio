// The window's one navigation history (D191). Every screen change in Studio is a hash change, so the browser's own
// history already has a step for each; this module numbers those steps (`history.state`) and keeps, beside each one,
// what the address can't say: the screen's own view state (`useKept`), what was scrolled, which folds were open and the
// link or row the owner left from. Back, ⌘[, a swipe and a mouse's back button all move the browser's history, so there
// is one list and no screen keeps its own.
//
// - Moving only ever changes what is on show. Nothing here presses a control, sends a request or confirms a dialog, and
//   focus is only ever returned to a link or a row, never to a button (an Enter pressed twice must not answer a card).
// - `popstate` is handled before any screen sees `hashchange`, so the outgoing screen is still in the DOM when its
//   scroll and folds are read, and an incoming one finds its kept state on its first render.
// - A half-written answer is not part of a step: it is kept by what it is about (`useDraft`), so it is there however
//   the owner comes back. Nothing here is written to disk: the history and the drafts end with the window's page.
// - Until `install()` (a unit test of one screen), nothing is kept and Back has nowhere to go.
import { useCallback, useEffect, useLayoutEffect, useReducer, useRef, useState, useSyncExternalStore } from "react";
import type { Dispatch, SetStateAction } from "react";
import type { AskPlace } from "../api/contract";
import { placeOf } from "./place";
import type { PlaceItem } from "./place";
import { placeName } from "./place-name";
import { readView, restoreView } from "./view-memory";
import type { ViewMemory } from "./view-memory";

/** Chromium keeps 50 steps per page; the list here never claims more. */
export const HISTORY_LIMIT = 50;
/** A link followed this recently names the place it was in (`data-nav-place`). */
const CLICK_NAMES_MS = 1_000;
/** A move the browser never answers stops holding the next one after this. */
const PENDING_MS = 700;

interface Step {
  readonly id: number;
  hash: string;
  /** Which click-through view of the screen this step is (`""` the screen itself), and the step it was opened from. */
  view: string;
  from: number | null;
  /** The name the screen gave this place, else `placeName(hash)`. */
  name: string | undefined;
  /** The project (or other owner) the place belongs to: said only when it differs from where the owner is. */
  context: string | undefined;
  /** What the screen has selected, for a message to Wright (`cameFrom`). */
  item: PlaceItem | undefined;
  /** The part of the page the owner left from (`data-nav-place`), the most exact name. */
  leftFrom: string | undefined;
  kept: Map<string, unknown>;
  memory: ViewMemory | undefined;
}

export type Arrival = "new" | "return";
type Move = (arrival: Arrival) => void;

/** What the title bar shows. */
export interface NavigationView {
  /** Where Back goes, or null when there is nowhere. */
  readonly back: string | null;
  readonly forward: string | null;
  /** Set after a return: the place now on show, for a screen reader. */
  readonly returnedTo: string | null;
  /** Why the owner is not where they asked to be: the place went away meanwhile. */
  readonly notice: string | null;
}

const NOWHERE: NavigationView = Object.freeze({ back: null, forward: null, returnedTo: null, notice: null });

/** `""` and `#/chat` are one place: the window opens with no hash on Chat. */
const placeKey = (step: Step): string => `${step.hash === "" || step.hash === "#" || step.hash === "#/" ? "#/chat" : step.hash}|${step.view}`;

export class Navigation {
  readonly #session = `studio-${Math.random().toString(36).slice(2)}`;
  #installed = false;
  #steps: Step[] = [];
  #at = 0;
  #nextId = 1;
  #arrival: Arrival = "new";
  #notice: string | null = null;
  #view: NavigationView = NOWHERE;
  #pendingUntil = 0;
  /** The hashchange still owed for a return: the screens' own route handlers ask `isReturn(event)`. */
  #returnOwed: string | null = null;
  #returnEvent: Event | null = null;
  #lastClick: { readonly target: Element; readonly at: number } | null = null;
  #stopRestoring: (() => void) | null = null;
  readonly #moves = new Set<Move>();
  readonly #listeners = new Set<() => void>();

  get installed(): boolean {
    return this.#installed;
  }

  get arrival(): Arrival {
    return this.#arrival;
  }

  /** Starts keeping the window's history; returns the stop, which forgets it. Called once, by the shell. */
  install(): () => void {
    this.#installed = true;
    this.#steps = [this.#step("", null)];
    this.#at = 0;
    this.#mark();
    const move = (): void => this.#sync();
    const hash = (event: Event): void => {
      this.#sync();
      if (this.#returnOwed !== null && this.#returnOwed === window.location.hash) this.#returnEvent = event;
      this.#returnOwed = null;
    };
    const click = (event: Event): void => {
      if (event.target instanceof Element) this.#lastClick = { target: event.target, at: performance.now() };
    };
    window.addEventListener("popstate", move, true);
    window.addEventListener("hashchange", hash, true);
    window.addEventListener("click", click, true);
    this.#changed();
    return () => {
      window.removeEventListener("popstate", move, true);
      window.removeEventListener("hashchange", hash, true);
      window.removeEventListener("click", click, true);
      this.#stopRestoring?.();
      this.#installed = false;
      this.#steps = [];
      this.#at = 0;
      this.#arrival = "new";
      this.#notice = null;
      this.#pendingUntil = 0;
      this.#returnOwed = null;
      this.#returnEvent = null;
      this.#lastClick = null;
      drafts.clear();
      this.#changed();
    };
  }

  // ---- moving ------------------------------------------------------------------------------------

  back(): boolean {
    return this.#go(this.#other(-1));
  }

  forward(): boolean {
    return this.#go(this.#other(1));
  }

  /**
   * A click-through view of the screen on show (a task's card, a playbook) becomes a step of its own, so Back leaves it
   * for the list it was opened from. Call it before setting the state that opens the view.
   */
  open(view: string): void {
    if (!this.#installed || this.#steps[this.#at]?.view === view) return;
    this.#leave();
    const from = this.#steps[this.#at]?.id ?? null;
    window.history.pushState(null, "");
    this.#push(this.#step(view, from));
  }

  /**
   * Up to `view` (`""`: the screen itself) by the breadcrumb or Esc: back along the steps that opened this view, when
   * they are there. False when they are not; the screen then changes its own state.
   */
  up(view: string): boolean {
    if (!this.#installed) return false;
    if (this.#held()) return true;
    let at = this.#at;
    for (;;) {
      const step = this.#steps[at];
      if (step === undefined || step.from === null || this.#steps[at - 1]?.id !== step.from) return false;
      at -= 1;
      if (this.#steps[at]?.view === view) return this.#go(at);
    }
  }

  /** The place asked for is gone: this step becomes `hash` (its nearest parent), and the page says why. */
  fallBack(hash: string, why: string): void {
    const step = this.#steps[this.#at];
    if (step === undefined) return;
    // The parent is the screen itself, so the list it was opened from is not offered again as another place.
    step.view = "";
    step.from = null;
    if (hash !== step.hash) {
      step.hash = hash;
      step.name = undefined;
      step.item = undefined;
      step.leftFrom = undefined;
      step.kept = new Map();
      step.memory = undefined;
      this.#stopRestoring?.();
      window.history.replaceState(window.history.state, "", hash);
      this.#arrival = "new";
      window.dispatchEvent(new HashChangeEvent("hashchange"));
    }
    this.#notice = why;
    this.#changed();
  }

  dismissNotice(): void {
    this.#notice = null;
    this.#changed();
  }

  /** True for the hashchange a return caused: the kept state wins over what the address alone would select. */
  isReturn(event: Event): boolean {
    return this.#returnEvent === event;
  }

  /** The part of this place the owner left from (`data-nav-place`), after a return to it. */
  get leftFrom(): string | undefined {
    return this.#arrival === "return" ? this.#steps[this.#at]?.leftFrom : undefined;
  }

  // ---- what a step keeps -------------------------------------------------------------------------

  has(key: string): boolean {
    return this.#installed && this.#steps[this.#at]?.kept.has(key) === true;
  }

  kept(key: string): unknown {
    return this.#steps[this.#at]?.kept.get(key);
  }

  keep(key: string, value: unknown): void {
    if (this.#installed) this.#steps[this.#at]?.kept.set(key, value);
  }

  name(name: string | undefined, context: string | undefined, item?: PlaceItem): void {
    const step = this.#installed ? this.#steps[this.#at] : undefined;
    if (step === undefined) return;
    step.item = item;
    if (step.name === name && step.context === context) return;
    step.name = name;
    step.context = context;
    this.#changed();
  }

  /**
   * The last place before this one that is not Chat, for a message to Wright: what the owner means by "this card".
   * `key` changes when they go to another place or select something else, so a place they removed stays removed.
   */
  cameFrom(): { readonly key: string; readonly place: AskPlace } | undefined {
    return this.#placeFrom(this.#at - 1);
  }

  /** The place on show, or in Chat the one before it: what a message said out loud names. */
  openNow(): { readonly key: string; readonly place: AskPlace } | undefined {
    return this.#placeFrom(this.#at);
  }

  #placeFrom(newest: number): { readonly key: string; readonly place: AskPlace } | undefined {
    for (let at = newest; at >= 0; at -= 1) {
      const step = this.#steps[at];
      const place = step === undefined ? undefined : placeOf(step.hash, step.item);
      if (step !== undefined && place !== undefined) return { key: `${step.id}:${JSON.stringify(place)}`, place };
    }
    return undefined;
  }

  onMove(listener: Move): () => void {
    this.#moves.add(listener);
    return () => {
      this.#moves.delete(listener);
    };
  }

  readonly subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
    };
  };

  readonly snapshot = (): NavigationView => this.#view;

  // ---- inside ------------------------------------------------------------------------------------

  #step(view: string, from: number | null): Step {
    const id = this.#nextId;
    this.#nextId += 1;
    return { id, hash: window.location.hash, view, from, name: undefined, context: undefined, item: undefined, leftFrom: undefined, kept: new Map(), memory: undefined };
  }

  /** Writes this step's number on the browser's own entry, so a move to it is recognised. */
  #mark(): void {
    window.history.replaceState({ studio: this.#session, step: this.#steps[this.#at]?.id }, "");
  }

  #held(): boolean {
    return performance.now() < this.#pendingUntil;
  }

  /** The nearest step in `direction` that is another place than this one. */
  #other(direction: -1 | 1): number {
    const here = this.#steps[this.#at];
    if (here === undefined) return -1;
    for (let at = this.#at + direction; at >= 0 && at < this.#steps.length; at += direction) {
      if (placeKey(this.#steps[at] as Step) !== placeKey(here)) return at;
    }
    return -1;
  }

  #go(at: number): boolean {
    if (!this.#installed || at < 0 || this.#held()) return false;
    this.#pendingUntil = performance.now() + PENDING_MS;
    window.history.go(at - this.#at);
    return true;
  }

  /** The browser's entry against this list: a numbered one is a return, an unnumbered one is a new step. */
  #sync(): void {
    const state = window.history.state as { readonly studio?: unknown; readonly step?: unknown } | null;
    const at = state?.studio === this.#session ? this.#steps.findIndex((s) => s.id === state.step) : -1;
    if (at === this.#at) return;
    this.#leave();
    if (at < 0) {
      this.#push(this.#step("", null));
      return;
    }
    this.#pendingUntil = 0;
    const hashMoved = this.#steps[this.#at]?.hash !== this.#steps[at]?.hash;
    this.#at = at;
    this.#arrival = "return";
    this.#notice = null;
    this.#returnOwed = hashMoved ? window.location.hash : null;
    for (const move of [...this.#moves]) move("return");
    this.#changed();
    const memory = this.#steps[at]?.memory;
    if (memory !== undefined) this.#stopRestoring = restoreView(memory);
  }

  #push(step: Step): void {
    this.#pendingUntil = 0;
    this.#steps = [...this.#steps.slice(0, this.#at + 1), step].slice(-HISTORY_LIMIT);
    this.#at = this.#steps.length - 1;
    this.#mark();
    this.#arrival = "new";
    this.#notice = null;
    this.#returnOwed = null;
    for (const move of [...this.#moves]) move("new");
    this.#changed();
  }

  /** Reads what the outgoing page shows, while it is still drawn. */
  #leave(): void {
    this.#stopRestoring?.();
    this.#stopRestoring = null;
    const step = this.#steps[this.#at];
    if (step === undefined) return;
    step.memory = readView();
    const click = this.#lastClick;
    const place = click !== null && performance.now() - click.at < CLICK_NAMES_MS ? click.target.closest<HTMLElement>("[data-nav-place]") : null;
    step.leftFrom = place?.dataset.navPlace;
    this.#lastClick = null;
  }

  #label(at: number): string | null {
    const step = this.#steps[at];
    if (step === undefined) return null;
    const here = this.#steps[this.#at];
    const own = step.name ?? placeName(step.hash);
    // The part left from is the better name, except on that part's own page: "Back to Lane L31" on Lane L31 says nothing.
    const name = step.leftFrom === undefined || here === undefined || step.leftFrom === (here.name ?? placeName(here.hash)) ? own : step.leftFrom;
    return step.context === undefined || here?.context === undefined || step.context === here.context ? name : `${name} in ${step.context}`;
  }

  #changed(): void {
    const next: NavigationView = {
      back: this.#label(this.#other(-1)),
      forward: this.#label(this.#other(1)),
      returnedTo: this.#arrival === "return" ? (this.#steps[this.#at]?.name ?? placeName(this.#steps[this.#at]?.hash ?? "")) : null,
      notice: this.#notice,
    };
    const last = this.#view;
    if (last.back === next.back && last.forward === next.forward && last.returnedTo === next.returnedTo && last.notice === next.notice) return;
    this.#view = next;
    for (const listener of [...this.#listeners]) listener();
  }
}

// ---- drafts -----------------------------------------------------------------------------------------

/** What the owner has typed and not sent, by what it is about; for this window only, never on disk. */
class Drafts {
  readonly #held = new Map<string, unknown>();
  readonly #listeners = new Set<() => void>();
  readonly subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
    };
  };
  has(key: string): boolean {
    return this.#held.has(key);
  }
  get(key: string): unknown {
    return this.#held.get(key);
  }
  set(key: string, value: unknown): void {
    this.#held.set(key, value);
    this.#tell();
  }
  delete(key: string): void {
    if (this.#held.delete(key)) this.#tell();
  }
  clear(): void {
    this.#held.clear();
    this.#tell();
  }
  #tell(): void {
    for (const listener of [...this.#listeners]) listener();
  }
}

const drafts = new Drafts();

/** The window's one history. */
export const navigation = new Navigation();

// ---- hooks ------------------------------------------------------------------------------------------

export function useNavigationView(): NavigationView {
  return useSyncExternalStore(navigation.subscribe, navigation.snapshot);
}

/**
 * `useState` for what the owner chose to look at (a selection, a filter, a search, an open fold): Back and Forward put
 * it back as it was on that step. A fresh visit starts from `initial`, as before. Never for an armed confirm or a
 * request's outcome. `key` names the screen and what the state is about (`lanes:<run>:sort`), so no two uses collide.
 */
export function useKept<T>(key: string, initial: T | (() => T)): [T, Dispatch<SetStateAction<T>>] {
  const start = (): { readonly key: string; readonly value: T } => ({
    key,
    value: navigation.has(key) ? (navigation.kept(key) as T) : typeof initial === "function" ? (initial as () => T)() : initial,
  });
  const [held, setHeld] = useState(start);
  let shown = held;
  if (held.key !== key) {
    // The same component now shows something else (another run, another project): its own state, not the last one's.
    shown = start();
    setHeld(shown);
  }
  const { value } = shown;
  const latest = useRef(value);
  useLayoutEffect(() => {
    latest.current = value;
    navigation.keep(key, value);
  });
  useEffect(() => {
    // The shell installs the history after its children's first layout effects.
    navigation.keep(key, latest.current);
    return navigation.onMove((arrival) => {
      if (arrival === "new") navigation.keep(key, latest.current);
      else if (navigation.has(key)) {
        const back = navigation.kept(key) as T;
        latest.current = back;
        setHeld({ key, value: back });
      }
    });
  }, [key]);
  const setValue = useCallback<Dispatch<SetStateAction<T>>>((next) => {
    setHeld((now) => {
      const to = typeof next === "function" ? (next as (prev: T) => T)(now.value) : next;
      return Object.is(to, now.value) ? now : { key: now.key, value: to };
    });
  }, []);
  return [value, setValue];
}

/** A held draft from outside React, and a change to it: the talk reads and fills Chat's message box. */
export function readDraft<T>(key: string): T | undefined {
  return drafts.get(key) as T | undefined;
}
export function writeDraft(key: string, value: unknown): void {
  drafts.set(key, value);
}

/**
 * `useState` for text the owner is writing: kept by `key` (what it is about) for as long as the window is open, so it
 * is there however they come back. Setting `initial` again forgets it, also after the screen has gone (a send that
 * answers late clears what it sent). Never for a secret, and never for a typed confirmation.
 */
export function useDraft<T>(key: string, initial: T): [T, (next: SetStateAction<T>) => void] {
  const first = useRef(initial);
  const [, redraw] = useReducer((n: number) => n + 1, 0);
  const value = useSyncExternalStore(drafts.subscribe, () => (drafts.has(key) ? (drafts.get(key) as T) : first.current));
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      // Outside a window's history nothing outlives its screen. Asked a moment later: StrictMode only looks like an unmount.
      queueMicrotask(() => {
        if (!mounted.current && !navigation.installed) drafts.delete(key);
      });
    };
  }, [key]);
  const set = useCallback(
    (next: SetStateAction<T>): void => {
      const now = drafts.has(key) ? (drafts.get(key) as T) : first.current;
      const to = typeof next === "function" ? (next as (prev: T) => T)(now) : next;
      if (Object.is(to, first.current)) drafts.delete(key);
      else drafts.set(key, to);
      // This screen redraws now, even before its subscription is live (a key pressed the moment it is drawn).
      redraw();
    },
    [key],
  );
  return [value, set];
}

/**
 * Names the place on show for the Back control of the next one; `undefined` leaves it to the address. `item` is what is
 * selected here, which a message to Wright names (`cameFrom`).
 */
export function usePlaceName(name: string | undefined, context?: string, item?: PlaceItem): void {
  useLayoutEffect(() => {
    navigation.name(name, context, item);
  });
}

/**
 * The place a return asked for: `"gone"` once the page knows it is no longer there. Then `goUp` runs once: it calls
 * `navigation.fallBack` with the nearest parent. A place that leaves while the owner looks at it is the page's to say.
 */
export function useGoneAfterReturn(state: "reading" | "here" | "gone", goUp: () => void): void {
  const settled = useRef(false);
  const run = useRef(goUp);
  useLayoutEffect(() => {
    run.current = goUp;
  });
  useEffect(
    () =>
      navigation.onMove(() => {
        settled.current = false;
      }),
    [],
  );
  useEffect(() => {
    if (settled.current || state === "reading") return;
    settled.current = true;
    if (state === "gone" && navigation.arrival === "return") run.current();
  });
}

/** Whether any of these drafts is held: for a mark that says a page out of view has changes not saved. */
export function useAnyDraft(keys: readonly string[]): boolean {
  return useSyncExternalStore(drafts.subscribe, () => keys.some((key) => drafts.has(key)));
}
