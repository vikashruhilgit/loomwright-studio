const GLYPHS: Readonly<Record<string, string>> = {
  still: "M5 5h14a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2ZM3 16l5-4 4 3 3-2 6 4",
  moving: "M8 5h11a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2ZM12 9l4 3-4 3ZM3 8v8",
  reel: "M9.500 2.500h5A2.500 2.500 0 0 1 17 5v14a2.500 2.500 0 0 1-2.500 2.500h-5A2.500 2.500 0 0 1 7 19V5a2.500 2.500 0 0 1 2.500-2.500ZM11 9.500l3.500 2.500-3.500 2.500Z",
  film: "M4.500 5h15a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2h-15a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2ZM2.500 9h19M2.500 15h19M7 5v4M12 5v4M17 5v4M7 15v4M12 15v4M17 15v4",
  series: "M5 8h9a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-9a2 2 0 0 1 2-2ZM7 5h10.500A1.500 1.500 0 0 1 19 6.500V17M10.500 2H20a2 2 0 0 1 2 2v10",
  folder: "M3 6.500A1.500 1.500 0 0 1 4.500 5H9l2 2.500h8.500A1.500 1.500 0 0 1 21 9v8.500a1.500 1.500 0 0 1-1.500 1.500h-15A1.500 1.500 0 0 1 3 17.500Z",
  unknown: "M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18ZM12 8v5M12 16v.5",
};
export const Glyph = ({ name }: { readonly name: string }) => (
  <svg viewBox="0 0 24 24" aria-hidden="true">
    <path d={GLYPHS[name] ?? GLYPHS.unknown} />
  </svg>
);
