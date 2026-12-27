// Text is selectable by default (the owner can copy anything they can read). The body once carried
// `user-select: none`, so nothing was selectable unless a component opted back in, and a command cut off with "…"
// could be neither read nor copied. This scan fails any stylesheet that turns selection off outside the allowed list:
// real controls (app.css's one rule) and decorative gutters. The e2e guard (`e2e/selection.spec.ts`) checks the same
// in a real window, on the rendered screens.
import { describe, expect, it } from "vitest";

interface NodeFs {
  readFileSync(path: string, encoding: "utf8"): string;
  readdirSync(path: string, options: { recursive: true }): string[];
}
const nodeFs = (globalThis as unknown as { process: { getBuiltinModule(id: "node:fs"): NodeFs } }).process.getBuiltinModule("node:fs");
const here = (import.meta as unknown as { dirname: string }).dirname;
const SRC = `${here}/..`;

/** The selectors that may turn selection off: the controls in app.css, and decorative parts whose words are not content. */
const ALLOWED: ReadonlySet<string> = new Set([
  // app.css: real controls, whose words are a name, not content.
  "button",
  "select",
  "summary",
  '[role="button"]',
  '[role="tab"]',
  '[role="switch"]',
  '[role="menuitem"]',
  '[role="menuitemradio"]',
  '[role="slider"]',
  '[role="separator"]',
  'input[type="checkbox"]',
  'input[type="radio"]',
  'input[type="range"]',
  ".sidebar-titlebar",
  // A button's tooltip: the button's name again.
  ".iconbtn-tip",
  // Decorative gutters: DiffView's line numbers and sign, StreamingLog's time column.
  ".diffview-gutter",
  ".diffview-sign",
  ".streaming-log__time",
]);

/** Every `user-select: none` rule in `css`, as its selector list (comments stripped). */
function unselectableSelectors(css: string): string[] {
  const clean = css.replace(/\/\*[\s\S]*?\*\//g, "");
  const out: string[] = [];
  for (const m of clean.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    if (/(^|;|\s)(-webkit-)?user-select:\s*none/.test(m[2] as string)) out.push(...(m[1] as string).split(",").map((s) => s.trim()));
  }
  return out;
}

const sheets = nodeFs
  .readdirSync(SRC, { recursive: true })
  .filter((f) => f.endsWith(".css") && !f.includes("node_modules"))
  .map((f) => ({ file: f.replaceAll("\\", "/"), css: nodeFs.readFileSync(`${SRC}/${f}`, "utf8") }));

describe("text selection", () => {
  it("reads the app's stylesheets", () => {
    expect(sheets.map((s) => s.file)).toEqual(expect.arrayContaining(["styles/app.css", "components/DiffView/DiffView.css"]));
  });

  it("is never turned off on the body, the root or every element", () => {
    for (const { file, css } of sheets) {
      for (const selector of unselectableSelectors(css)) expect(["body", "html", ":root", "*", "#root"], `${file}: ${selector}`).not.toContain(selector);
    }
  });

  it("is turned off only on controls and decorative gutters", () => {
    const offenders = sheets.flatMap(({ file, css }) => unselectableSelectors(css).filter((s) => !ALLOWED.has(s)).map((s) => `${file}: ${s}`));
    expect(offenders).toEqual([]);
  });

  it("the scan finds a rule that turns it off (it is not vacuous)", () => {
    expect(unselectableSelectors("/* x */ body { color: red; user-select: none; } .a, .b{-webkit-user-select:none}")).toEqual(["body", ".a", ".b"]);
  });
});
