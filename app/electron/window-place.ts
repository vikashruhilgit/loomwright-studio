// Where Studio's window was and how large (D312), for the next one. A place counts only while it is on a screen that is
// connected; otherwise the size alone is kept, and the computer chooses the place.
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { BaseWindow, Rectangle } from "electron";
import { TITLE_BAR_HEIGHT } from "./window-frame";

export const WINDOW_PLACE_FILE = "window.json";
export const SMALLEST = Object.freeze({ width: 900, height: 560 });
const FIRST = Object.freeze({ width: 1180, height: 760 });
/** This much of the title bar has to be on a screen, or the window couldn't be moved back. */
const HOLD_WIDTH = 120;
const SETTLED_MS = 500;

export type WindowPlace = { readonly width: number; readonly height: number; readonly x?: number; readonly y?: number };

function parse(text: string): Rectangle | undefined {
  try {
    const { x, y, width, height } = JSON.parse(text) as Record<string, unknown>;
    const all = [x, y, width, height];
    return all.every((n) => Number.isSafeInteger(n)) && (width as number) > 0 && (height as number) > 0 ? ({ x, y, width, height } as Rectangle) : undefined;
  } catch {
    return undefined;
  }
}

/** What of `last` still fits `screens` (each one's area without its bars, the main one first). Pure. */
export function placeOn(last: Rectangle | undefined, screens: readonly Rectangle[]): WindowPlace {
  if (last === undefined) return FIRST;
  const on = screens.find((s) => Math.min(last.x + last.width, s.x + s.width) - Math.max(last.x, s.x) >= HOLD_WIDTH && last.y >= s.y && last.y + TITLE_BAR_HEIGHT <= s.y + s.height);
  const room = on ?? screens[0] ?? { x: 0, y: 0, ...FIRST };
  const size = { width: Math.max(SMALLEST.width, Math.min(last.width, room.width)), height: Math.max(SMALLEST.height, Math.min(last.height, room.height)) };
  return on === undefined ? size : { ...size, x: last.x, y: last.y };
}

export interface WindowPlaces {
  /** For a new window. */
  next(): WindowPlace;
  /** Keeps where `window` goes. */
  attend(window: BaseWindow): void;
}

export function createWindowPlaces(dir: () => string, screens: () => readonly Rectangle[]): WindowPlaces {
  const read = (): Rectangle | undefined => {
    try {
      return parse(readFileSync(join(dir(), WINDOW_PLACE_FILE), "utf8"));
    } catch {
      return undefined;
    }
  };
  return {
    next: () => placeOn(read(), screens()),
    attend(window) {
      let timer: NodeJS.Timeout | undefined;
      const keep = (): void => {
        clearTimeout(timer);
        timer = undefined;
        if (window.isDestroyed()) return;
        try {
          // Not the whole screen's, while it fills that: the size it goes back to.
          const { x, y, width, height } = window.getNormalBounds();
          const path = join(dir(), WINDOW_PLACE_FILE);
          mkdirSync(dir(), { recursive: true });
          writeFileSync(`${path}.tmp`, JSON.stringify({ x, y, width, height }), { mode: 0o600 });
          renameSync(`${path}.tmp`, path);
        } catch {
          console.warn("loomwright-studio: could not keep the window's place");
        }
      };
      const soon = (): void => {
        clearTimeout(timer);
        timer = setTimeout(keep, SETTLED_MS);
      };
      window.on("resize", soon);
      window.on("move", soon);
      // Written at once: the app may end with it.
      window.on("close", () => (timer === undefined ? undefined : keep()));
    },
  };
}
