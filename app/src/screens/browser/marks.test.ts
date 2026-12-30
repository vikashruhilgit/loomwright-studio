import { expect, it } from "vitest";
import { EMPTY, again, back, bend, fitting, isMark, standing, withMark, wordsOf } from "./marks";
import type { Mark } from "./marks";

const box = (x: number): Mark => ({ tip: "box", ink: "red", from: [0, 0], to: [x, 40] });

it("takes back and draws again, and something new ends what was taken back", () => {
  let now = withMark(withMark(EMPTY, box(50)), box(60));
  now = back(now);
  expect(standing(now)).toEqual([box(50)]);
  expect(standing(again(now))).toEqual([box(50), box(60)]);
  expect(again(again(now)).upTo).toBe(2);
  now = withMark(now, box(70));
  expect([standing(now), again(now).upTo]).toEqual([[box(50), box(70)], 2]);
  expect(back(back(back(now))).upTo).toBe(0);
});

it("an arrow bends by way of the drag's middle, and is straight along a straight drag", () => {
  expect(bend([[0, 0], [50, 0], [100, 0]]).by).toEqual([50, 0]);
  const { from, by, to } = bend([[0, 0], [50, 40], [100, 0]]);
  // The curve's own middle is where the drag went.
  expect([from[0] / 4 + by[0] / 2 + to[0] / 4, from[1] / 4 + by[1] / 2 + to[1] / 4]).toEqual([50, 40]);
  expect(bend([[5, 5]]).to).toEqual([5, 5]);
});

it("a click is no line, no box and no arrow", () => {
  expect(isMark({ tip: "box", ink: "red", from: [5, 5], to: [6, 6] })).toBe(false);
  expect(isMark({ tip: "arrow", ink: "red", path: [[5, 5]] })).toBe(false);
  expect(isMark({ tip: "pen", ink: "red", path: [[5, 5]] })).toBe(false);
  expect(isMark({ tip: "pen", ink: "red", path: [[5, 5], [30, 30], [5, 5]] })).toBe(true);
  expect(wordsOf([box(5), { tip: "text", ink: "blue", at: [1, 1], words: "Move this", room: 90 }])).toEqual(["Move this"]);
});

it("a picture is made only as small as it takes for no model to make it anew", () => {
  expect(fitting(1_200, 832)).toBe(1);
  for (const [width, height] of [[1_568, 1_000], [2_400, 1_300], [900, 1_900]] as const) {
    const size = fitting(width, height);
    const [w, h] = [Math.round(width * size), Math.round(height * size)];
    expect(Math.max(w, h)).toBeLessThanOrEqual(1_568);
    const tokens = Math.ceil(w / 28) * Math.ceil(h / 28);
    expect(tokens).toBeLessThanOrEqual(1_568);
    expect(tokens).toBeGreaterThan(1_400);
  }
});
