// A page of the owner's held still, for them to pick parts of (D302). It goes to Studio's window, and nowhere else before the
// owner's press.
//
// - One picture of what is in sight, and a list of what lies where. Nothing stays in the page, and it learns nothing of where the
//   owner points: from here on they point at the picture.
// - Every field, frame and drawn area is covered in the picture before the window gets it. Where they lie is asked before and after it
//   was taken; if anything moved, it is taken again, and given up when it doesn't come to rest.
// - The list is the page's word, so it is held to known kinds and limits, and its texts lose what nobody can see.
import { PAGE_PART_KINDS } from "../../src/api/contract";
import type { OwnPageStill, PagePartKind } from "../../src/api/contract";
import { isPage, onOneLine } from "./own-page-text";

const PARTS_MAX = 2_000;
const COVERS_MAX = 2_000;
const TEXT_MAX = 500;
/** A plain grey, in the order of a bitmap: blue, green, red, opaque. */
const BLOCK = Buffer.from([0x9a, 0x92, 0x8b, 0xff]);

type Box = readonly [number, number, number, number];
export interface Laid {
  /** The size of the page's window as the page counts it. */
  readonly width: number;
  readonly height: number;
  /** How far the owner pinched it larger. */
  readonly scale: number;
  /** How many frames were found and covered. */
  readonly frames: number;
  readonly covers: readonly Box[];
  readonly parts: readonly unknown[];
}
export interface Size {
  readonly width: number;
  readonly height: number;
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null;
const number = (value: unknown, most = 1_000_000): value is number => typeof value === "number" && Number.isFinite(value) && Math.abs(value) <= most;
const isBox = (value: unknown): value is Box => Array.isArray(value) && value.length === 4 && value.every((n) => number(n));

/** What the script answered of the page at `address`, or why there is no still of it. */
export function readLaid(raw: unknown, address: string): Laid | Extract<OwnPageStill, { ok: false }>["why"] {
  if (!isRecord(raw)) return "unread";
  const { address: said, password, width, height, scale, frames, covers, parts } = raw;
  const url = URL.parse(address);
  if (url === null || typeof said !== "string" || !isPage(said, url.origin + url.pathname)) return "unread";
  if (password !== false) return "password";
  if (!number(width, 20_000) || !number(height, 20_000) || width < 1 || height < 1 || !number(scale, 100) || scale < 0.01 || !number(frames) || !Array.isArray(covers) || covers.length > COVERS_MAX || !covers.every(isBox) || !Array.isArray(parts)) return "unread";
  return { width, height, scale, frames, covers, parts };
}

/** Whether everything that is covered lies where it lay. */
export const atRest = (a: Laid, b: Laid): boolean =>
  a.width === b.width && a.height === b.height && a.scale === b.scale && a.covers.length === b.covers.length && a.covers.every((box, i) => box.every((n, side) => Math.abs(n - (b.covers[i]?.[side] ?? NaN)) < 0.5));

/** Paints a plain block over every covered place, in the picture's own bytes. `bitmap` has four bytes a pixel and is `size` large. */
export function coverUp(bitmap: Buffer, size: Size, laid: Laid): void {
  const [across, down] = [size.width / laid.width, size.height / laid.height];
  // One pixel more on each side: edges are drawn softly. In a page of another size the half point that `atRest` allows can be more than that,
  // and so can what Chromium rounds the page's width by.
  const more = (scale: number): number => (Math.abs(scale - 1) < 0.01 ? 1 : 1 + Math.ceil(scale));
  const [moreX, moreY] = [more(across), more(down)];
  for (const [left, top, right, bottom] of laid.covers) {
    const [x, y] = [Math.max(0, Math.floor(left * across) - moreX), Math.max(0, Math.floor(top * down) - moreY)];
    const [endX, endY] = [Math.min(size.width, Math.ceil(right * across) + moreX), Math.min(size.height, Math.ceil(bottom * down) + moreY)];
    for (let row = y; row < endY && x < endX; row++) bitmap.fill(BLOCK, (row * size.width + x) * 4, (row * size.width + endX) * 4);
  }
}

const colour = (value: unknown): string | null => (typeof value === "string" && /^#[0-9a-f]{6}$/.test(value) ? value : null);
const points = (value: unknown): number | undefined => (number(value, 100_000) && value >= 0.5 ? Math.round(value) : undefined);

/** The parts as the window gets them, in the picture's own points. */
export function partsIn(laid: Laid, size: Size): Extract<OwnPageStill, { ok: true }>["parts"] {
  const [across, down] = [size.width / laid.width, size.height / laid.height];
  return laid.parts.slice(0, PARTS_MAX).flatMap((raw) => {
    if (!isRecord(raw) || !PAGE_PART_KINDS.some((kind) => kind === raw.kind) || typeof raw.text !== "string" || !isBox(raw.at)) return [];
    const [width, height] = [points(raw.width), points(raw.height)];
    if (width === undefined || height === undefined) return [];
    const [left, top] = [Math.max(0, Math.floor(raw.at[0] * across)), Math.max(0, Math.floor(raw.at[1] * down))];
    const at = { x: left, y: top, width: Math.min(size.width, Math.ceil(raw.at[2] * across)) - left, height: Math.min(size.height, Math.ceil(raw.at[3] * down)) - top };
    if (at.width < 1 || at.height < 1) return [];
    return [{ kind: raw.kind as PagePartKind, text: onOneLine(raw.text, TEXT_MAX), width, height, ink: colour(raw.ink), ground: colour(raw.ground), letters: points(raw.letters) ?? null, at }];
  });
}
