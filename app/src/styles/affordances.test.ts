// Affordance guard (2026-12-09): the owner could not tell where to type. (Text selection has its own guard,
// `selection.test.ts`.) The run reply box was a bare `field-control`
// with no edge, and every resting field drew its edge only as a sunken fill about 1.05:1 against the page. These
// checks keep a text-entry control from shipping without a visible boundary again.
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const SRC = join(import.meta.dirname, "..");

/** The classes that draw a text-entry control's edge (each sets a `border` in `var(--border)`, sits in a dialog, or sits in a form that draws it: the browser's address, the line to Wright on Automations, the idea and the film's name on Frame's page). */
const CHROMED = ["field-control", "composer-input", "cp-input", "charter-ask-field", "memory-textarea", "own-address-input", "auto-ask-input", "find-input", "ask-question", "draw-words", "stop-card-field", "login-input", "frame-ask-input", "frame-title-input"] as const;

const NOT_TEXT = new Set(["checkbox", "radio", "hidden", "file", "range", "color"]);

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const path = join(dir, e.name);
    if (e.isDirectory()) return sources(path);
    return e.name.endsWith(".tsx") && !e.name.includes(".test.") ? [path] : [];
  });
}

describe("text-entry controls are visibly controls", () => {
  it("every textarea, text input and select carries a class that draws its edge", () => {
    const bare: string[] = [];
    for (const file of sources(SRC)) {
      // Comment lines name tags in prose (`a \`<textarea>\``); blank them so the scan reads only markup.
      const text = readFileSync(file, "utf8").replace(/^\s*(\/\/|\*|\/\*).*$/gm, "");
      for (const m of text.matchAll(/<(textarea|input|select)\b([\s\S]*?)\/?>/g)) {
        const attrs = m[2] ?? "";
        const type = /\btype="([^"]+)"/.exec(attrs)?.[1];
        if (type !== undefined && NOT_TEXT.has(type)) continue;
        if (/\btype=\{/.test(attrs)) continue; // a checkbox-or-radio picked at runtime
        if (CHROMED.some((c) => attrs.includes(c))) continue;
        const line = text.slice(0, m.index).split("\n").length;
        bare.push(`${file.slice(SRC.length + 1)}:${line} <${m[1]}>`);
      }
    }
    expect(bare).toEqual([]);
  });

  // Since the look with depth (2027-01-01) a field is sunken, with its 3:1 line along the bottom instead of all around.
  it("a resting field keeps a line in the border token along its bottom, not a transparent one", () => {
    const css = readFileSync(join(SRC, "components/Input/Input.css"), "utf8");
    const rest = /\n\.field \{([^}]*)\}/.exec(css)?.[1] ?? "";
    expect(rest).toMatch(/border-bottom-color:\s*var\(--border\)/);
    expect(rest).toMatch(/box-shadow:\s*var\(--shadow-well\)/);
    expect(css).toMatch(/:not\(\.field\) > \.field-control \{[^}]*border-bottom-color:\s*var\(--border\)/);
    // Hover darkens the line (never while focused); a disabled field has none, on the sunken fill.
    expect(/\n\.field:hover:not\(:focus-within\) \{([^}]*)\}/.exec(css)?.[1] ?? "").toMatch(/border-bottom-color:\s*var\(--ink-tertiary\)/);
    const disabled = /\n\.field:has\(> \.field-control:disabled\) \{([^}]*)\}/.exec(css)?.[1] ?? "";
    expect(disabled).toMatch(/border-color:\s*var\(--edge\)/);
    expect(disabled).toMatch(/background:\s*var\(--surface-sunken\)/);
    // The disabled rule comes after hover, so at equal specificity a disabled field never darkens on hover.
    expect(css.indexOf(".field:has(> .field-control:disabled)")).toBeGreaterThan(css.indexOf(".field:hover:not(:focus-within)"));
    const composer = /\n\.composer \{([^}]*)\}/.exec(css)?.[1] ?? "";
    // The message box is the one place to type that floats: it is over the page, at the same spot, with its words in it.
    expect(composer).toMatch(/background:\s*var\(--surface-raised\)/);
    expect(composer).toMatch(/box-shadow:\s*var\(--shadow-2\)/);
    const memory = readFileSync(join(SRC, "screens/memory/memory.css"), "utf8");
    const browser = readFileSync(join(SRC, "screens/browser/browser.css"), "utf8");
    expect(/\n\.ask-question \{([^}]*)\}/.exec(browser)?.[1] ?? "").toMatch(/border-bottom-color:\s*var\(--border\)/);
    expect(/\n\.login-input \{([^}]*)\}/.exec(browser)?.[1] ?? "").toMatch(/border-bottom-color:\s*var\(--border\)/);
    expect(/\n\.memory-field \{([^}]*)\}/.exec(memory)?.[1] ?? "").toMatch(/border-bottom-color:\s*var\(--border\)/);
  });
});

describe("depth instead of outlines", () => {
  const app = readFileSync(join(SRC, "styles/app.css"), "utf8");

  it("the unseen edges are real lines where the computer asks for more contrast", () => {
    expect(app).toMatch(/@media \(prefers-contrast: more\) \{\s*:root:root:root \{[^}]*--edge: var\(--border\);[^}]*--hairline: var\(--border\);/);
  });
});
