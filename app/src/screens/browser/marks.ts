// What the owner draws on the still of their page (D306). One painter for what they see and for what goes, so that both are the same.
import type { Crop, Still } from "./held";

export const INKS = { red: "#c62828", blue: "#2952cc", black: "#17181c" } as const;
export type Ink = keyof typeof INKS;
export type Tip = "pen" | "arrow" | "box" | "text";
export type Spot = readonly [x: number, y: number];
export type Mark =
  | { readonly tip: "pen" | "arrow"; readonly ink: Ink; readonly path: readonly Spot[] }
  | { readonly tip: "box"; readonly ink: Ink; readonly from: Spot; readonly to: Spot }
  | { readonly tip: "text"; readonly ink: Ink; readonly at: Spot; readonly words: string; /** How wide it can be before it is pressed together. */ readonly room: number };

/** As the kernel takes them (`kernel/src/browser/page-parts.ts`). */
export const WORDS_MAX = 20;
export const WORD_MAX = 200;
/** A larger picture is made smaller on its way to some models: over this many points on a side, or this many tokens of 28 points square. */
const SIDE_MAX = 1_568;
const TOKENS_MAX = 1_568;
const DATA_MAX = 450_000;

export const LETTERS = 18;
const FONT = `600 ${LETTERS}px -apple-system, "Segoe UI", system-ui, sans-serif`;
const WIDE = 3;

/** Whether a drag came to anything. */
export function isMark(mark: Mark): boolean {
  if (mark.tip === "text") return mark.words !== "";
  const [first, last] = mark.tip === "box" ? [mark.from, mark.to] : [mark.path[0], mark.path.at(-1)];
  if (first === undefined || last === undefined) return false;
  // A pen can come back to where it began. A click with it is no line.
  if (mark.tip === "pen") return mark.path.some(([x, y]) => Math.hypot(x - first[0], y - first[1]) >= 2);
  return Math.hypot(last[0] - first[0], last[1] - first[1]) >= 6;
}

/** The bend of an arrow: a curve from end to end by way of the drag's middle. */
export function bend(path: readonly Spot[]): { readonly from: Spot; readonly by: Spot; readonly to: Spot } {
  const [from = [0, 0], to = [0, 0]] = [path[0], path.at(-1)];
  const steps = path.slice(1).map((at, i) => Math.hypot(at[0] - (path[i]?.[0] ?? 0), at[1] - (path[i]?.[1] ?? 0)));
  const half = steps.reduce((sum, step) => sum + step, 0) / 2;
  let gone = 0;
  const middle = path[1 + steps.findIndex((step) => (gone += step) >= half)] ?? to;
  return { from, by: [2 * middle[0] - (from[0] + to[0]) / 2, 2 * middle[1] - (from[1] + to[1]) / 2], to };
}

function shape(pen: CanvasRenderingContext2D, mark: Exclude<Mark, { readonly tip: "text" }>): void {
  pen.beginPath();
  if (mark.tip === "box") {
    const { from, to } = mark;
    pen.roundRect(Math.min(from[0], to[0]), Math.min(from[1], to[1]), Math.abs(to[0] - from[0]), Math.abs(to[1] - from[1]), 4);
  } else if (mark.tip === "pen") {
    mark.path.forEach(([x, y], i) => (i === 0 ? pen.moveTo(x, y) : pen.lineTo(x, y)));
  } else {
    const { from, by, to } = bend(mark.path);
    pen.moveTo(...from);
    pen.quadraticCurveTo(...by, ...to);
    // The curve comes in from `by`; where that is the end itself, from the start.
    const back = Math.hypot(to[0] - by[0], to[1] - by[1]) < 1 ? from : by;
    const way = Math.atan2(to[1] - back[1], to[0] - back[0]);
    for (const side of [2.6, -2.6]) {
      pen.moveTo(...to);
      pen.lineTo(to[0] + 16 * Math.cos(way + side), to[1] + 16 * Math.sin(way + side));
    }
  }
}

/** Draws the marks in the still's points. Each has a light edge, to be seen on any page. */
export function paint(pen: CanvasRenderingContext2D, marks: readonly Mark[]): void {
  pen.lineCap = pen.lineJoin = "round";
  for (const mark of marks) {
    pen.fillStyle = INKS[mark.ink];
    if (mark.tip === "text") {
      pen.font = FONT;
      pen.textBaseline = "middle";
      pen.strokeStyle = "#ffffff";
      pen.lineWidth = 5;
      const left = Math.max(4, Math.min(mark.at[0], 4 + mark.room - Math.min(mark.room, pen.measureText(mark.words).width)));
      pen.strokeText(mark.words, left, mark.at[1], mark.room);
      pen.fillText(mark.words, left, mark.at[1], mark.room);
      continue;
    }
    shape(pen, mark);
    pen.strokeStyle = "#ffffff";
    pen.lineWidth = WIDE + 3;
    pen.stroke();
    pen.strokeStyle = INKS[mark.ink];
    pen.lineWidth = WIDE;
    pen.stroke();
  }
}

/** How much smaller a picture of this size has to be for Claude to get it as it is. */
export function fitting(width: number, height: number): number {
  let size = Math.min(1, SIDE_MAX / Math.max(width, height));
  while (Math.ceil(Math.round(width * size) / 28) * Math.ceil(Math.round(height * size) / 28) > TOKENS_MAX) size *= 0.99;
  return size;
}

/** The whole still with the marks on it, or null where none small enough can be made. */
export async function drawnOn({ picture, width, height }: Pick<Still, "picture" | "width" | "height">, marks: readonly Mark[]): Promise<Crop | null> {
  const image = new Image();
  image.src = picture;
  await image.decode();
  let size = fitting(width, height);
  for (let tries = 0; tries < 4; tries++, size *= 0.8) {
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(width * size));
    canvas.height = Math.max(1, Math.round(height * size));
    const pen = canvas.getContext("2d");
    if (pen === null) return null;
    pen.drawImage(image, 0, 0, canvas.width, canvas.height);
    pen.scale(canvas.width / width, canvas.height / height);
    paint(pen, marks);
    for (const [type, quality] of [["image/png", undefined], ["image/jpeg", 0.88], ["image/jpeg", 0.7]] as const) {
      const url = canvas.toDataURL(type, quality);
      const data = url.slice(url.indexOf(",") + 1);
      if (url.startsWith(`data:${type}`) && data.length <= DATA_MAX) return { type, data, width: canvas.width, height: canvas.height };
    }
  }
  return null;
}

/** The words the owner wrote, in the order they came. */
export const wordsOf = (marks: readonly Mark[]): readonly string[] => marks.flatMap((mark) => (mark.tip === "text" ? [mark.words] : []));

/** Everything that was drawn, and how much of it stands: the rest was taken back and can come again. */
export interface Drawing {
  readonly marks: readonly Mark[];
  readonly upTo: number;
}
export const EMPTY: Drawing = { marks: [], upTo: 0 };
export const standing = ({ marks, upTo }: Drawing): readonly Mark[] => marks.slice(0, upTo);
export const withMark = (drawing: Drawing, mark: Mark): Drawing => ({ marks: [...standing(drawing), mark], upTo: drawing.upTo + 1 });
export const back = ({ marks, upTo }: Drawing): Drawing => ({ marks, upTo: Math.max(0, upTo - 1) });
export const again = ({ marks, upTo }: Drawing): Drawing => ({ marks, upTo: Math.min(marks.length, upTo + 1) });
