// A column's share of the board's width (`shareOf`), at the board's inner widths for 1440, about 1164 and 900 wide windows.
import { describe, expect, it } from "vitest";
import { shareOf } from "./columns";

const col = (whole: number): { whole: number } => ({ whole });

describe("a column's share of the width", () => {
  it("a long column takes two parts where that fits a second row of cards", () => {
    const open = [col(2), col(3), col(1), col(11)];
    expect(open.map((c) => shareOf(c, open, 1160).grow)).toEqual([1, 1, 1, 2]);
    expect(open.map((c) => shareOf(c, open, 884).grow)).toEqual([1, 1, 1, 1]);
    expect(open.map((c) => shareOf(c, open, 620).grow)).toEqual([1, 1, 1, 1]);
  });

  it("no column is wider than its cards need", () => {
    expect(shareOf(col(1), [col(1)], 1160).maxWidth).toBe(300);
    expect(shareOf(col(22), [col(22)], 1160).maxWidth).toBeGreaterThan(1160);
    // Emptied but still open: as wide as one card.
    expect(shareOf(col(0), [col(0), col(22)], 1160).maxWidth).toBe(300);
  });

  it("is even until the board is measured", () => {
    expect(shareOf(col(11), [col(2), col(11)], undefined).grow).toBe(1);
  });
});
