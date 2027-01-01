// How much room things take, in words (D342). Counted as the computer's own file manager does: in thousands on a Mac, and
// in 1024s on Windows.
import type { FrameItem, FrameSize } from "../../api/contract";
import { platform } from "../../platform/platform";

const UNITS = [["KB", 0], ["MB", 1], ["GB", 2], ["TB", 2]] as const;

/** "4.2 MB", "over 4.2 MB" when not everything could be counted, or nothing when nothing could. */
export function sizeWords(size: FrameSize | null): string {
  if (size === null || (size.more && size.bytes === 0)) return "";
  const step = platform() === "windows" ? 1024 : 1000;
  let n = size.bytes;
  let unit = -1;
  while (n >= step && unit < UNITS.length - 1) {
    n /= step;
    unit += 1;
  }
  const [name, digits] = UNITS[unit] ?? [size.bytes === 1 ? "byte" : "bytes", 0];
  // "Over" a number that was rounded up could be wrong.
  const shown = Number(size.more ? (Math.floor(n * 10 ** digits) / 10 ** digits).toFixed(digits) : n.toFixed(digits));
  return `${size.more ? "over " : ""}${shown} ${name}`;
}

/** All of them together. Null: one isn't counted yet, so there is no number to say. A missing folder takes no room. */
export function totalOf(items: readonly Pick<FrameItem, "size" | "gone">[]): FrameSize | null {
  const there = items.filter((i) => !i.gone);
  if (there.length === 0 || there.some((i) => i.size === null)) return null;
  return { bytes: there.reduce((n, i) => n + (i.size?.bytes ?? 0), 0), more: there.some((i) => i.size?.more === true) };
}
