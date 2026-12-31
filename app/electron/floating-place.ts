// Where the floating window stands (D323): on which screen, and how far from that screen's right and bottom edge, kept in
// `floating-place.json`. While that screen is away it stands at the same distances on the main one, and goes back with it.
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Point, Rectangle } from "electron";
import { CARD, ROOM } from "../src/floating/shape";

export const FLOATING_PLACE_FILE = "floating-place.json";
const FIRST_GAP = 24;

export interface FloatingPlace {
  readonly screen: number;
  /** From the card's right and bottom edge to the screen's, without its bars. */
  readonly right: number;
  readonly bottom: number;
}
/** One screen: its number and its area without the bars. The main one comes first. */
export interface Screen {
  readonly id: number;
  readonly workArea: Rectangle;
}

const between = (n: number, least: number, most: number): number => Math.max(least, Math.min(n, Math.max(least, most)));

/** The window for the card at `place`, all of the card on a screen. */
export function windowAt(place: FloatingPlace | undefined, screens: readonly Screen[], small: boolean): Rectangle {
  const card = small ? CARD.small : CARD.big;
  const area = (screens.find((s) => s.id === place?.screen) ?? screens[0])?.workArea ?? { x: 0, y: 0, width: 1280, height: 800 };
  const right = between(place?.right ?? FIRST_GAP, 0, area.width - card.width);
  const bottom = between(place?.bottom ?? FIRST_GAP, 0, area.height - card.height);
  return {
    x: area.x + area.width - right - card.width - ROOM.left,
    y: area.y + area.height - bottom - card.height - ROOM.top,
    width: card.width + ROOM.left + ROOM.right,
    height: card.height + ROOM.top + ROOM.bottom,
  };
}

/** The place of a window the owner dragged to `at`: on the screen that has the middle of its card, or the nearest one. */
export function placeOf(at: Point, screens: readonly Screen[], small: boolean): FloatingPlace | undefined {
  const card = small ? CARD.small : CARD.big;
  const [x, y] = [at.x + ROOM.left, at.y + ROOM.top];
  const [midX, midY] = [x + card.width / 2, y + card.height / 2];
  const far = ({ workArea: a }: Screen): number => Math.hypot(midX - between(midX, a.x, a.x + a.width), midY - between(midY, a.y, a.y + a.height));
  const on = [...screens].sort((a, b) => far(a) - far(b))[0];
  if (on === undefined) return undefined;
  const { workArea: area } = on;
  return {
    screen: on.id,
    right: Math.round(between(area.x + area.width - x - card.width, 0, area.width - card.width)),
    bottom: Math.round(between(area.y + area.height - y - card.height, 0, area.height - card.height)),
  };
}

export function readPlace(dir: string): FloatingPlace | undefined {
  try {
    const { screen, right, bottom } = JSON.parse(readFileSync(join(dir, FLOATING_PLACE_FILE), "utf8")) as Record<string, unknown>;
    return [screen, right, bottom].every((n) => Number.isSafeInteger(n)) ? ({ screen, right, bottom } as FloatingPlace) : undefined;
  } catch {
    return undefined;
  }
}

export function keepPlace(dir: string, place: FloatingPlace): void {
  try {
    const path = join(dir, FLOATING_PLACE_FILE);
    mkdirSync(dir, { recursive: true });
    writeFileSync(`${path}.tmp`, JSON.stringify(place), { mode: 0o600 });
    renameSync(`${path}.tmp`, path);
  } catch {
    console.warn("loomwright-studio: could not keep the floating window's place");
  }
}
