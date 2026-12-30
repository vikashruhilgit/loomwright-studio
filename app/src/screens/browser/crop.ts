// The small picture of a part, cut out of the page's still in this window. The still has its fields covered already.
import type { WindowPlace } from "../../api/contract";
import type { Crop } from "./held";

/** As the kernel takes them (`kernel/src/browser/page-parts.ts`): the longest side, and a fifth of what is left for all beside a drawing. */
const SIDE_MAX = 1_568;
const DATA_MAX = 90_000;

/** Null where no picture small enough can be made. Then the part goes without one, and the owner sees that. */
export async function cropOf(still: string, { x, y, width, height }: WindowPlace): Promise<Crop | null> {
  const image = new Image();
  image.src = still;
  await image.decode();
  let size = Math.min(1, SIDE_MAX / Math.max(width, height));
  for (let tries = 0; tries < 5; tries++, size *= 0.7) {
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(width * size));
    canvas.height = Math.max(1, Math.round(height * size));
    const pen = canvas.getContext("2d");
    if (pen === null) return null;
    pen.drawImage(image, x, y, width, height, 0, 0, canvas.width, canvas.height);
    for (const [type, quality] of [["image/png", undefined], ["image/jpeg", 0.85], ["image/jpeg", 0.6]] as const) {
      const url = canvas.toDataURL(type, quality);
      const data = url.slice(url.indexOf(",") + 1);
      if (url.startsWith(`data:${type}`) && data.length <= DATA_MAX) return { type, data, width: canvas.width, height: canvas.height };
    }
  }
  return null;
}
