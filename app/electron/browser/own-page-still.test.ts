// What Studio makes of a page's own answer for a still (D302). The script itself needs a real page: `e2e/own-tabs.spec.ts`.
import { describe, expect, it } from "vitest";
import { coverUp, partsIn, readLaid } from "./own-page-still";
import type { Laid } from "./own-page-still";

const AT = "https://harbourbooks.example/hours?token=1";
const PART = { kind: "text", text: "Open 9 to 6", at: [10, 10, 110, 30], width: 100, height: 20, ink: "#222222", ground: null, letters: 15 };
const answer = (more: object = {}): object => ({ address: AT, password: false, width: 1_000, height: 800, scale: 1, frames: 0, covers: [], parts: [PART], ...more });

describe("a page's still", () => {
  it.each([
    ["nothing", null],
    ["another page", answer({ address: "https://harbourbooks.example/other" })],
    ["no size", answer({ width: 0 })],
    ["no number of frames", answer({ frames: undefined })],
    ["no scale", answer({ scale: undefined })],
    ["covers that aren't places", answer({ covers: [[1, 2, 3]] })],
    ["a cover without an end", answer({ covers: [[1, 2, 3, Infinity]] })],
    ["too many covers", answer({ covers: Array.from({ length: 2_001 }, () => [1, 2, 3, 4]) })],
    ["no parts", answer({ parts: undefined })],
  ])("is none with %s", (_, raw) => expect(readLaid(raw, AT)).toBe("unread"));

  it("is none where the page can't say that it asks for no password", () => expect([readLaid(answer({ password: undefined }), AT), readLaid(answer({ password: true }), AT)]).toEqual(["password", "password"]));

  it("covers a field whole at every size of the page, also one that moved by what counts as resting", () => {
    const open: string[] = [];
    for (const zoom of [0.5, 0.67, 0.75, 0.8, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2, 2.5, 3])
      for (let wide = 390; wide < 1_400; wide += 7)
        // The page's own width is a whole number, rounded either way.
        for (const width of [Math.floor(wide / zoom), Math.ceil(wide / zoom)]) {
          const [left, right] = [width * 0.6 + 0.3, width * 0.9];
          const picture = Buffer.alloc(wide * 4);
          coverUp(picture, { width: wide, height: 1 }, { width, height: 1, scale: zoom, frames: 0, parts: [], covers: [[left, 0, right, 1]] });
          for (const x of [Math.floor((left - 0.49) * zoom), Math.ceil((right + 0.49) * zoom) - 1]) if (picture[x * 4 + 3] !== 255) open.push(`${zoom} ${wide} ${x}`);
        }
    expect(open).toEqual([]);
  });

  it("keeps only parts of a known kind, with plain texts and colours, within the picture", () => {
    const of = (...parts: unknown[]): ReturnType<typeof partsIn> => partsIn(readLaid(answer({ parts }), AT) as Laid, { width: 500, height: 400 });
    expect(of(PART)).toEqual([{ kind: "text", text: "Open 9 to 6", width: 100, height: 20, ink: "#222222", ground: null, letters: 15, at: { x: 5, y: 5, width: 50, height: 10 } }]);
    expect(of({ ...PART, kind: "the owner's order" }, { ...PART, text: 7 }, { ...PART, at: [1] }, { ...PART, width: NaN }, { ...PART, at: [2_000, 10, 2_100, 30] }, null)).toEqual([]);
    expect(of({ ...PART, text: ` a\u200b\n b\u2028${"c".repeat(600)}`, ink: "red;", ground: 7, letters: "x", at: [-50, -50, 5_000, 5_000] })).toMatchObject([{ text: `a b ${"c".repeat(496)}`, ink: null, ground: null, letters: null, at: { x: 0, y: 0, width: 500, height: 400 } }]);
  });
});
