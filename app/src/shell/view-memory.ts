// What a page looked like when the owner left it (D191): how far each pane was scrolled, which `<details>` were open,
// and the link or row they left from. Read from the DOM, so no screen has to report it, and put back once the page has
// drawn enough to hold it. An element is found again by its path under `.content`: test id, the ids its row carries and
// its place among its like, never by index alone in a list that may have changed.
//
// Focus goes back only to a link or a row. A button is never focused: the key that brought the owner back must not
// press something on arrival.

interface PathStep {
  readonly match: string;
  readonly nth: number;
}
type Path = readonly PathStep[];

export interface ViewMemory {
  readonly scroll: readonly { readonly path: Path; readonly top: number; readonly left: number }[];
  readonly folds: readonly { readonly path: Path; readonly open: boolean }[];
  readonly focus: Path | null;
}

/** How long a page may take to draw what is being restored. */
export const RESTORE_MS = 5_000;
/** The scroll is held this many frames once reached: a page's own scroll-into-view runs as its data lands. */
const HOLD_FRAMES = 12;

const ROW_IDS = ["lane", "run", "id", "path", "key", "cardKey", "approval", "screen", "agentId"] as const;
const RETURNS_FOCUS = 'a[href], [role="option"], [role="row"], [data-card-key], [data-nav-row]';

const root = (): HTMLElement | null => document.querySelector<HTMLElement>(".content");

/** One element's own mark: its test id and its row's ids, else its tag and first class. */
function markOf(el: Element): string {
  const data = el instanceof HTMLElement ? el.dataset : {};
  const ids = ROW_IDS.flatMap((k) => (data[k] === undefined ? [] : [`${k}=${data[k]}`]));
  return [el.tagName, data.testid ?? el.classList[0] ?? "", ...ids].join("|");
}

function pathOf(el: Element, top: Element): Path {
  const steps: PathStep[] = [];
  for (let at: Element | null = el; at !== null && at !== top; at = at.parentElement) {
    const match = markOf(at);
    let nth = 0;
    for (let prev = at.previousElementSibling; prev !== null; prev = prev.previousElementSibling) if (markOf(prev) === match) nth += 1;
    steps.unshift({ match, nth });
  }
  return steps;
}

function find(path: Path, top: Element): HTMLElement | null {
  let at: Element = top;
  for (const step of path) {
    const next = [...at.children].filter((c) => markOf(c) === step.match)[step.nth];
    if (next === undefined) return null;
    at = next;
  }
  return at instanceof HTMLElement ? at : null;
}

/** What the page shows now. */
export function readView(): ViewMemory | undefined {
  const top = root();
  if (top === null) return undefined;
  const scroll: { path: Path; top: number; left: number }[] = [];
  for (const el of [top, ...top.querySelectorAll<HTMLElement>("*")]) {
    // A pane that follows its end (a conversation, a log) and is at it goes back to its end by itself.
    if (el.dataset?.followsEnd !== undefined && el.scrollHeight - el.scrollTop - el.clientHeight < 8) continue;
    if (el.scrollTop > 0 || el.scrollLeft > 0) scroll.push({ path: pathOf(el, top), top: el.scrollTop, left: el.scrollLeft });
  }
  const folds = [...top.querySelectorAll("details")].map((el) => ({ path: pathOf(el, top), open: el.open }));
  const active = document.activeElement;
  const from = active !== null && top.contains(active) && active.matches(RETURNS_FOCUS) ? pathOf(active, top) : null;
  return { scroll, folds, focus: from };
}

const focusIsLost = (): boolean => {
  const active = document.activeElement;
  return active === null || active === document.body || !active.isConnected;
};

/** Puts `memory` back as the page draws. Stops at the owner's first touch, wheel or key; returns the stop. */
export function restoreView(memory: ViewMemory): () => void {
  const until = performance.now() + RESTORE_MS;
  const folds = new Set(memory.folds);
  let held = 0;
  let frame = 0;
  let done = false;
  let focused = false;
  const inputs = ["wheel", "pointerdown", "keydown", "touchstart"] as const;
  const stop = (): void => {
    if (done) return;
    done = true;
    cancelAnimationFrame(frame);
    for (const type of inputs) window.removeEventListener(type, stop, true);
  };
  const focus = (el: HTMLElement | null): void => {
    if (el === null || focused || !focusIsLost()) return;
    focused = true;
    el.focus({ preventScroll: true });
  };
  const tick = (): void => {
    const top = root();
    if (done || top === null) return stop();
    for (const fold of folds) {
      const el = find(fold.path, top);
      if (!(el instanceof HTMLDetailsElement)) continue;
      folds.delete(fold);
      if (el.open !== fold.open) el.open = fold.open;
    }
    let reached = true;
    for (const spot of memory.scroll) {
      const el = find(spot.path, top);
      if (el === null) {
        reached = false;
        continue;
      }
      if (Math.abs(el.scrollTop - spot.top) > 1) el.scrollTop = spot.top;
      if (Math.abs(el.scrollLeft - spot.left) > 1) el.scrollLeft = spot.left;
      if (Math.abs(el.scrollTop - spot.top) > 1) reached = false;
    }
    const from = memory.focus === null ? null : find(memory.focus, top);
    focus(from);
    held = reached && (memory.focus === null || from !== null) ? held + 1 : 0;
    if (held >= HOLD_FRAMES || performance.now() > until) {
      // The control the owner left from is gone, or it was not a link: the keyboard starts at the screen, not at the window.
      const screen = top.querySelector<HTMLElement>('[data-testid^="screen-"]');
      if (screen !== null && focusIsLost() && !focused) {
        if (!screen.hasAttribute("tabindex")) screen.setAttribute("tabindex", "-1");
        focus(screen);
      }
      return stop();
    }
    frame = requestAnimationFrame(tick);
  };
  frame = requestAnimationFrame(tick);
  // The key or button that asked for the return is still going down or up: listen from the next frame on.
  requestAnimationFrame(() => {
    if (!done) for (const type of inputs) window.addEventListener(type, stop, { capture: true, passive: true });
  });
  return stop;
}
