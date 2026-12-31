// What the owner picked of their pages to ask Wright about (D302), and the tool they are picking with. It lives in this window's memory
// alone: nothing of it leaves before Send, and it goes when its tab does.
import { useSyncExternalStore } from "react";
import type { OwnPageStill, OwnTabsState, PageGap, PagePart, PagePicture, StudioBridge, WindowPlace } from "../../api/contract";
import { EMPTY, standing } from "./marks";
import type { Drawing } from "./marks";
import { watchOwnTabs } from "./own-tabs";

/** As the kernel takes them (`kernel/src/browser/page-parts.ts`). */
export const PARTS_MAX = 5;
export const GAPS_MAX = 10;
export const NOTE_MAX = 500;

export type HoldTool = "select" | "draw" | "measure";
export type Still = Extract<OwnPageStill, { ok: true }>;
export type StillPart = Still["parts"][number];
export interface Crop extends PagePicture {
  readonly width: number;
  readonly height: number;
}
interface Added {
  readonly id: number;
  readonly tab: number;
  /** The page it was picked on: it is offered on no other. */
  readonly address: string;
}
export interface PickedPart extends Added {
  readonly part: PagePart;
  readonly note: string;
  readonly picture: Crop | null;
}
export interface PickedGap extends Added {
  readonly gap: PageGap;
}
/** The page with the owner's drawing on it. One for a question. */
export interface PickedDrawing extends Added {
  readonly picture: Crop;
  readonly words: readonly string[];
}
export interface Held {
  readonly tool: { readonly tab: number; readonly name: HoldTool } | undefined;
  readonly parts: readonly PickedPart[];
  readonly gaps: readonly PickedGap[];
  readonly drawings: readonly PickedDrawing[];
  /** What is being drawn with the tool in use, not added yet. */
  readonly drawing: Drawing;
  /** The picture it is drawn on, and of which page. A drawing never moves to another one. */
  readonly on: { readonly address: string; readonly still: Still } | undefined;
  /** The owner wanted to end with that still there, and is asked. */
  readonly leaving: boolean;
}

interface Store {
  now: Held;
  readonly change: (next: Partial<Held>) => void;
  readonly subscribe: (listener: () => void) => () => void;
}
const NONE: Held = { tool: undefined, parts: [], gaps: [], drawings: [], drawing: EMPTY, on: undefined, leaving: false };
const DONE = { tool: undefined, drawing: EMPTY, on: undefined, leaving: false } as const;
const stores = new WeakMap<StudioBridge, Store>();
let last = 0;

function storeOf(api: StudioBridge): Store {
  const known = stores.get(api);
  if (known !== undefined) return known;
  const listeners = new Set<() => void>();
  let unwatch: (() => void) | undefined;
  const look = ({ tabs, open }: OwnTabsState): void => {
    const { tool, parts, gaps, drawings } = store.now;
    // A kept tab's page is never sent.
    const there = ({ tab }: { readonly tab: number }): boolean => tabs.some(({ id, kept }) => id === tab && kept !== true);
    const over = tool !== undefined && (tool.tab !== open || !there(tool));
    if (over || ![...parts, ...gaps, ...drawings].every(there)) store.change({ ...(over ? DONE : {}), parts: parts.filter(there), gaps: gaps.filter(there), drawings: drawings.filter(there) });
  };
  const store: Store = {
    now: NONE,
    change: (next) => {
      store.now = { ...store.now, ...next };
      const { tool, parts, gaps, drawings } = store.now;
      if (tool !== undefined || parts.length + gaps.length + drawings.length > 0) unwatch ??= watchOwnTabs(api, look);
      else {
        unwatch?.();
        unwatch = undefined;
      }
      for (const listener of [...listeners]) listener();
    },
    subscribe: (listener) => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
  };
  stores.set(api, store);
  return store;
}

/** The tool in use on this tab, and what was added of the page at `address`. */
export function useHeld(api: StudioBridge, tab: number, address: string | undefined): { readonly tool: HoldTool | undefined; readonly parts: readonly PickedPart[]; readonly gaps: readonly PickedGap[]; readonly drawings: readonly PickedDrawing[]; readonly drawing: Drawing; readonly leaving: boolean } {
  const store = storeOf(api);
  const { tool, parts, gaps, drawings, drawing, leaving } = useSyncExternalStore(store.subscribe, () => store.now);
  const here = (added: Added): boolean => added.tab === tab && added.address === address;
  return { tool: tool?.tab === tab ? tool.name : undefined, parts: parts.filter(here), gaps: gaps.filter(here), drawings: drawings.filter(here), drawing, leaving };
}

export const hold = (api: StudioBridge, tab: number, name: HoldTool | undefined): void => storeOf(api).change(name === undefined ? DONE : { tool: { tab, name }, leaving: false });
/** Ends it, unless something is drawn that wasn't added: then the owner is asked first. */
/** `address`: where the page is now. If it went elsewhere there is nothing left to draw on. */
export const leave = (api: StudioBridge, tab: number, address: string | undefined): void => (standing(storeOf(api).now.drawing).length === 0 || storeOf(api).now.on?.address !== address ? hold(api, tab, undefined) : storeOf(api).change({ leaving: true }));
export const stay = (api: StudioBridge): void => storeOf(api).change({ leaving: false });
/** The picture that waits with something drawn on it, for when the owner comes back to it. */
export function waiting(api: StudioBridge): Held["on"] {
  const { on, drawing } = storeOf(api).now;
  return drawing.marks.length === 0 ? undefined : on;
}
export const drawOn = (api: StudioBridge, on: NonNullable<Held["on"]>): void => storeOf(api).change({ on });
/** Whether that drawing is still the one on the sheet. */
export const isDrawing = (api: StudioBridge, tab: number, drawing: Drawing): boolean => storeOf(api).now.tool?.tab === tab && storeOf(api).now.drawing === drawing;
export const draw = (api: StudioBridge, drawing: Drawing): void => storeOf(api).change({ drawing });
export const addDrawing = (api: StudioBridge, drawing: Omit<PickedDrawing, "id">): void => storeOf(api).change({ drawings: [...storeOf(api).now.drawings, { ...drawing, id: (last += 1) }], drawing: EMPTY });
export const addPart = (api: StudioBridge, part: Omit<PickedPart, "id">): void => storeOf(api).change({ parts: [...storeOf(api).now.parts, { ...part, id: (last += 1) }] });
export const addGap = (api: StudioBridge, gap: Omit<PickedGap, "id">): void => storeOf(api).change({ gaps: [...storeOf(api).now.gaps, { ...gap, id: (last += 1) }] });
export function takeOut(api: StudioBridge, ids: readonly number[]): void {
  const { parts, gaps, drawings } = storeOf(api).now;
  const stays = ({ id }: Added): boolean => !ids.includes(id);
  storeOf(api).change({ parts: parts.filter(stays), gaps: gaps.filter(stays), drawings: drawings.filter(stays) });
}

// ---- In words ------------------------------------------------------------------------------------------------------

/** A colour by its everyday name. The exact one is in "See exactly what goes". */
export function colourName(hex: string): string {
  const [r = 0, g = 0, b = 0] = [1, 3, 5].map((at) => parseInt(hex.slice(at, at + 2), 16) / 255);
  const [most, least] = [Math.max(r, g, b), Math.min(r, g, b)];
  const [light, strong] = [(most + least) / 2, most - least];
  if (light > 0.92) return "white";
  if (light < 0.12 || (strong < 0.06 && light < 0.2)) return "black";
  if (strong < 0.1) return light > 0.7 ? "light grey" : light < 0.35 ? "dark grey" : "grey";
  const turn = most === r ? ((g - b) / strong + 6) % 6 : most === g ? (b - r) / strong + 2 : (r - g) / strong + 4;
  const hue = turn * 60;
  if (hue >= 15 && hue < 50 && light < 0.35) return "brown";
  if (hue >= 15 && hue < 65 && light > 0.8) return "cream";
  const names = [[15, "red"], [40, "orange"], [68, "yellow"], [165, "green"], [190, "teal"], [255, "blue"], [295, "purple"], [345, "pink"], [361, "red"]] as const;
  return names.find(([until]) => hue < until)?.[1] ?? "red";
}

const plural = (n: number): string => `${n} ${n === 1 ? "point" : "points"}`;
const capital = (word: string): string => word.charAt(0).toUpperCase() + word.slice(1);

export const partName = ({ kind, text }: PagePart): string => `${capital(kind)}${text === "" ? "" : ` “${text.length > 80 ? `${text.slice(0, 79).trimEnd()}…` : text}”`}`;
export function partLooks({ width, height, ink, ground, letters }: PagePart): string {
  const colours = ink !== null && ground !== null ? `${colourName(ink)} on ${colourName(ground)}` : ink !== null ? `${colourName(ink)} letters` : ground !== null ? `on ${colourName(ground)}` : undefined;
  return [`${width} × ${height} points`, colours, letters === null ? undefined : `${letters} point letters`].filter(Boolean).join(" · ");
}
export const gapName = ({ points }: PageGap): string => plural(points);
export const gapWay = ({ way }: PageGap): string => (way === "down" ? "from top to bottom" : "from side to side");

// ---- On the picture ------------------------------------------------------------------------------------------------

/** The innermost part at a point. */
export function partAt(parts: readonly StillPart[], x: number, y: number): number | undefined {
  let found: number | undefined;
  let size = Infinity;
  parts.forEach(({ at }, i) => {
    const area = at.width * at.height;
    if (x >= at.x && x < at.x + at.width && y >= at.y && y < at.y + at.height && area <= size) [found, size] = [i, area];
  });
  return found;
}

export interface Measured {
  readonly gap: PageGap;
  /** Where its line is on the picture: from one end to the other. */
  readonly line: { readonly x: number; readonly y: number; readonly length: number };
}

/** The empty space between two parts, along the way they lie apart. Undefined where they touch or one is in the other. */
export function between(a: WindowPlace, b: WindowPlace, scale: number): Measured | undefined {
  const across = Math.max(a.x, b.x) - Math.min(a.x + a.width, b.x + b.width);
  const down = Math.max(a.y, b.y) - Math.min(a.y + a.height, b.y + b.height);
  const way = down >= across ? "down" : "across";
  const length = Math.max(down, across);
  const points = Math.round(length / scale);
  if (length <= 0 || points < 1) return undefined;
  const middle = (start: number, size: number, other: number, otherSize: number): number => (Math.max(start, other) + Math.min(start + size, other + otherSize)) / 2;
  return {
    gap: { points, way },
    line: way === "down" ? { x: middle(a.x, a.width, b.x, b.width), y: Math.min(a.y + a.height, b.y + b.height), length } : { x: Math.min(a.x + a.width, b.x + b.width), y: middle(a.y, a.height, b.y, b.height), length },
  };
}

/** About how many tokens sending takes. The instructions and the report tool came to about 900 when it was measured. */
export function aboutTokens(parts: readonly PickedPart[], gaps: readonly PickedGap[], drawings: readonly PickedDrawing[], question: string): number {
  const words = parts.reduce((sum, { part, note }) => sum + 160 + part.text.length + note.length, question.length + gaps.length * 70 + drawings.reduce((sum, { words }) => sum + 330 + words.join("--").length, 0));
  const pictures = [...parts, ...drawings].reduce((sum, { picture }) => sum + (picture === null ? 0 : Math.ceil(picture.width / 28) * Math.ceil(picture.height / 28)), 0);
  return Math.ceil((900 + words / 3 + pictures) / 100) * 100;
}
