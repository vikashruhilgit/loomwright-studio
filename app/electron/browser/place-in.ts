// A part of Studio's window that the window itself named, as a rectangle to put a page in.
import type { Rectangle } from "electron";

/** The place in the window's own points, cut to the window. Undefined when it is no place at all. */
export function placeIn(place: unknown, zoom: number, size: { readonly width: number; readonly height: number }): Rectangle | undefined {
  if (typeof place !== "object" || place === null) return undefined;
  const given = place as Record<string, unknown>;
  const [x, y, width, height] = [given.x, given.y, given.width, given.height].map((side) => (typeof side === "number" && Number.isFinite(side) ? Math.round(side * zoom) : undefined));
  if (x === undefined || y === undefined || width === undefined || height === undefined) return undefined;
  const left = Math.max(0, x);
  const top = Math.max(0, y);
  const cut = { x: left, y: top, width: Math.min(x + width, size.width) - left, height: Math.min(y + height, size.height) - top };
  return cut.width > 0 && cut.height > 0 ? cut : undefined;
}
