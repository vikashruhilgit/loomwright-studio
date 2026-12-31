import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { CARD, ROOM } from "../src/floating/shape";
import { FLOATING_PLACE_FILE, keepPlace, placeOf, readPlace, windowAt } from "./floating-place";

const MAIN = { id: 1, workArea: { x: 0, y: 25, width: 1440, height: 800 } };
const LEFT = { id: 2, workArea: { x: -1920, y: 0, width: 1920, height: 1080 } };
/** The card itself, without the room around it. */
const cardIn = (at: { x: number; y: number; width: number; height: number }) => ({ left: at.x + ROOM.left, top: at.y + ROOM.top, right: at.x + at.width - ROOM.right, bottom: at.y + at.height - ROOM.bottom });

describe("where the floating window stands", () => {
  it("first at the bottom right of the main screen", () => {
    expect(cardIn(windowAt(undefined, [MAIN, LEFT], false))).toEqual({ left: 1440 - 24 - 356, top: 825 - 24 - 52, right: 1440 - 24, bottom: 825 - 24 });
  });

  it("keeps its bottom right corner when it is made small", () => {
    const [big, small] = [cardIn(windowAt(undefined, [MAIN], false)), cardIn(windowAt(undefined, [MAIN], true))];
    expect([small.right, small.bottom]).toEqual([big.right, big.bottom]);
    expect(small.right - small.left).toBe(CARD.small.width);
  });

  it("goes back to where it was dragged, on that screen", () => {
    const at = { ...windowAt(undefined, [MAIN, LEFT], false), x: -900, y: 300 };
    const place = placeOf(at, [MAIN, LEFT], false);
    expect(place?.screen).toBe(2);
    expect(windowAt(place, [MAIN, LEFT], false)).toMatchObject({ x: -900, y: 300 });
  });

  it("comes onto the main screen while its own is away, and goes back with it", () => {
    const place = { screen: 2, right: 1500, bottom: 900 };
    const card = cardIn(windowAt(place, [MAIN], false));
    expect(card.left).toBe(0);
    expect(card.top).toBe(25);
    expect(windowAt(place, [MAIN, LEFT], false).x).toBe(-1500 - CARD.big.width - ROOM.left);
  });

  it("is never kept half outside a screen", () => {
    for (const at of [{ x: 5000, y: 5000 }, { x: -400, y: -400 }]) {
      const card = cardIn(windowAt(placeOf(at, [MAIN], false), [MAIN], false));
      expect(card.left).toBeGreaterThanOrEqual(0);
      expect(card.top).toBeGreaterThanOrEqual(25);
      expect(card.right).toBeLessThanOrEqual(1440);
      expect(card.bottom).toBeLessThanOrEqual(825);
    }
  });

  it("is kept in a file of its own, and a broken one is no place", () => {
    const dir = mkdtempSync(join(tmpdir(), "floating-place-"));
    expect(readPlace(dir)).toBeUndefined();
    keepPlace(dir, { screen: 2, right: 10, bottom: 20 });
    expect(readPlace(dir)).toEqual({ screen: 2, right: 10, bottom: 20 });
    expect(Object.keys(JSON.parse(readFileSync(join(dir, FLOATING_PLACE_FILE), "utf8")) as object)).toEqual(["screen", "right", "bottom"]);
    for (const bad of ["{", "null", '{"screen":1}', '{"screen":1,"right":"2","bottom":3}']) {
      writeFileSync(join(dir, FLOATING_PLACE_FILE), bad);
      expect(readPlace(dir)).toBeUndefined();
    }
  });
});
