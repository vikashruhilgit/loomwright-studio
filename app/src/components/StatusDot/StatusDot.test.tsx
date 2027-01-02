/// <reference types="node" />
// @vitest-environment jsdom
// StatusDot: the six states, the state word always present (visibly or as an
// aria-label), honest `ok` (AC5), only `working` animates (the two-ring SVG,
// whose registered custom properties the rings inherit) and it stops, apart,
// under reduced motion (AC9), and the token-only source rule, `color-mix()` of
// tokens included (AC7). CSS is read from
// disk with readFileSync, never `?raw` (vitest's css-disable plugin empties it).
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { StatusDot, type StatusState } from "./StatusDot";
import { states } from "./StatusDot.states";

const read = (file: string) => readFileSync(fileURLToPath(new URL(file, import.meta.url)), "utf8");
const css = read("./StatusDot.css");

const REDUCED_MOTION = "@media (prefers-reduced-motion: reduce)";

/** Splits CSS into its top-level blocks: `[prelude, body]` per rule, at-rule or keyframes. */
function topLevelBlocks(source: string): Array<[string, string]> {
  const text = source.replace(/\/\*[\s\S]*?\*\//g, "");
  const blocks: Array<[string, string]> = [];
  let depth = 0;
  let start = 0;
  let open = 0;
  for (let i = 0; i < text.length; i++) {
    if (text[i] === "{") {
      if (depth === 0) open = i;
      depth++;
    } else if (text[i] === "}") {
      depth--;
      if (depth === 0) {
        blocks.push([text.slice(start, open).trim(), text.slice(open + 1, i)]);
        start = i + 1;
      }
    }
  }
  return blocks;
}

afterEach(cleanup);

describe("StatusDot", () => {
  it.each<[StatusState, string]>([
    ["idle", "idle"],
    ["working", "working"],
    ["waiting", "waiting on you"],
    ["paused", "paused at cap"],
    ["failed", "failed"],
  ])("%s shows its dot and the word %j", (state, word) => {
    const { container } = render(<StatusDot state={state} />);
    const dot = container.querySelector(".status-dot");
    expect(dot?.getAttribute("data-state")).toBe(state);
    expect(dot?.getAttribute("aria-hidden")).toBe("true");
    expect(screen.getByText(word)).toBeTruthy();
  });

  it("working renders an SVG with two circles and keeps data-state=\"working\" on the mark (AC4)", () => {
    for (const hideLabel of [false, true]) {
      const { container, unmount } = render(<StatusDot state="working" hideLabel={hideLabel} />);
      const mark = container.querySelector(".status-dot");
      expect(mark?.tagName.toLowerCase()).toBe("svg");
      expect(mark?.getAttribute("data-state")).toBe("working");
      expect(mark?.getAttribute("viewBox")).toBe("0 0 16 16");
      expect(mark?.getAttribute("width")).toBe("16");
      expect(mark?.getAttribute("height")).toBe("16");
      expect(mark?.getAttribute("shape-rendering")).toBe("geometricPrecision");
      const rings = [...(mark?.querySelectorAll("circle") ?? [])];
      expect(rings).toHaveLength(2);
      // Ring B is drawn first (underneath), Ring A on top: the same circle.
      expect(rings.map((ring) => ring.getAttribute("class"))).toEqual(["status-ring status-ring-b", "status-ring status-ring-a"]);
      for (const ring of rings) {
        expect([ring.getAttribute("cx"), ring.getAttribute("cy"), ring.getAttribute("r")]).toEqual(["8", "8", "4.4"]);
        expect(ring.getAttribute("stroke-width")).toBe("1.4");
        expect(ring.getAttribute("fill")).toBe("none");
      }
      unmount();
    }
  });

  it("the other states keep an 8px dot, centred in the working mark's 16px slot without changing the line's height (AC4)", () => {
    for (const state of ["idle", "waiting", "paused", "failed"] as const) {
      const { container, unmount } = render(<StatusDot state={state} />);
      expect(container.querySelector(".status-dot")?.tagName.toLowerCase()).toBe("span");
      unmount();
    }
    const base = /\.status-dot\s*\{([^}]*)\}/.exec(css)?.[1] ?? "";
    expect(base).toMatch(/width:\s*8px/);
    expect(base).toMatch(/height:\s*8px/);
    expect(base).toMatch(/margin-inline:\s*4px/);
    const working = /\.status-dot\[data-state="working"\]\s*\{([^}]*)\}/.exec(css)?.[1] ?? "";
    expect(working).toMatch(/width:\s*16px/);
    expect(working).toMatch(/height:\s*16px/);
    // The 16×16 SVG sits centred (-4px block margins) in a block slot with an
    // 8px dot's 16×8 footprint: a 16px-tall first flex item would lower the
    // row's synthesised baseline and grow a 14px caption line to 18px.
    expect(working).toMatch(/margin:\s*-4px 0/);
    const slot = /\.status-slot\s*\{([^}]*)\}/.exec(css)?.[1] ?? "";
    expect(slot).toMatch(/display:\s*block/);
    expect(slot).toMatch(/width:\s*16px/);
    expect(slot).toMatch(/height:\s*8px/);
    const { container } = render(<StatusDot state="working" />);
    expect(container.querySelector(".status-slot > .status-dot")?.getAttribute("data-state")).toBe("working");
    expect(/\.status\s*\{[^}]*gap:\s*6px/.test(css)).toBe(true);
  });

  it("each state's mark and colour follow the README table", () => {
    const rule = (state: StatusState) => new RegExp(`\\.status-dot\\[data-state="${state}"\\]\\s*\\{([^}]*)\\}`).exec(css)?.[1] ?? "";
    const ring = (name: "a" | "b") =>
      new RegExp(`\\.status-dot\\[data-state="working"\\]\\s+\\.status-ring-${name}\\s*\\{([^}]*)\\}`).exec(css)?.[1] ?? "";
    expect(rule("idle")).toMatch(/border:\s*2px solid var\(--idle\)/);
    expect(rule("idle")).not.toMatch(/background/);
    // Working: two rings on one 2.4s cycle, the slide eased and the colour swap linear.
    expect(rule("working")).toMatch(/animation:[^;]*\bstatus-ring-slide 2\.4s cubic-bezier\(\s*0?\.65,\s*0,\s*0?\.35,\s*1\s*\) infinite\b/);
    expect(rule("working")).toMatch(/animation:[^;]*\bstatus-ring-swap 2\.4s linear infinite\b/);
    expect(rule("working")).not.toMatch(/background/);
    // Ring A starts in --working and blends to --ink; Ring B is its mirror.
    expect(ring("a")).toMatch(/transform:\s*translateX\(var\(--status-ring-x\)\)/);
    expect(ring("a")).toMatch(/stroke:\s*color-mix\(in srgb, var\(--working\) var\(--status-ring-mix\), var\(--ink\)\)/);
    expect(ring("b")).toMatch(/transform:\s*translateX\(calc\(-1 \* var\(--status-ring-x\)\)\)/);
    expect(ring("b")).toMatch(/stroke:\s*color-mix\(in srgb, var\(--ink\) var\(--status-ring-mix\), var\(--working\)\)/);
    const keyframes = (name: string) => topLevelBlocks(css).find(([prelude]) => prelude === `@keyframes ${name}`)?.[1].replace(/\s+/g, " ") ?? "";
    expect(keyframes("status-ring-slide")).toMatch(/0%, 100% \{ --status-ring-x: -2px; \} 50% \{ --status-ring-x: 2px; \}/);
    expect(keyframes("status-ring-swap")).toMatch(/0%, 20%, 80%, 100% \{ --status-ring-mix: 100%; \} 30%, 70% \{ --status-ring-mix: 0%; \}/);
    expect(rule("waiting")).toMatch(/background:\s*var\(--attention\)/);
    expect(rule("paused")).toMatch(/background:\s*var\(--parked\)/);
    expect(css).toMatch(/\.status-dot\[data-state="paused"\]::after\s*\{[^}]*content:\s*""/);
    expect(rule("ok")).toMatch(/background:\s*var\(--ok\)/);
    expect(rule("failed")).toMatch(/background:\s*var\(--danger\)/);
  });

  it("uses the caller's word and shows meta in caption", () => {
    const { container } = render(<StatusDot state="paused" label="paused at cap" meta="resets Thu 06:00" />);
    expect(container.querySelector(".status-meta")?.textContent).toBe("· resets Thu 06:00");
    expect(/\.status-meta\s*\{[^}]*font-size:\s*var\(--type-caption-size\)/.test(css)).toBe(true);
  });

  it("hideLabel moves the word into the dot's aria-label", () => {
    render(<StatusDot state="working" hideLabel />);
    const dot = screen.getByRole("img", { name: "working" });
    expect(dot.getAttribute("data-state")).toBe("working");
    expect(screen.queryByText("working")).toBeNull();
  });

  describe("honest ok (AC5)", () => {
    it("renders the ok dot only with the kernel-verified flag, naming the verification time in its meta", () => {
      const { container } = render(<StatusDot state="ok" label="CI green" verified={{ at: "14:02" }} />);
      expect(container.querySelector('.status-dot[data-state="ok"]')).not.toBeNull();
      expect(screen.getByText("CI green")).toBeTruthy();
      expect(container.querySelector(".status-meta")?.textContent).toBe("· verified 14:02");
    });

    it("without the flag renders ink-tertiary text and no dot", () => {
      const { container } = render(<StatusDot state="ok" label="CI green" />);
      expect(container.querySelector(".status-dot")).toBeNull();
      const guess = container.querySelector(".status-guess");
      expect(guess?.getAttribute("data-verified")).toBe("false");
      expect(guess?.textContent).toBe("CI green");
      expect(css).toMatch(/\.status-guess\s*\{\s*color:\s*var\(--ink-tertiary\);\s*\}/);
    });

    it("without the flag still shows its word even when hideLabel is set (there is no dot to carry it)", () => {
      const { container } = render(<StatusDot state="ok" hideLabel />);
      expect(container.querySelector(".status-dot")).toBeNull();
      expect(container.textContent).toBe("ok");
    });

    it("a verified flag with an empty time is still a guess", () => {
      const { container } = render(<StatusDot state="ok" label="CI green" verified={{ at: "  " }} />);
      expect(container.querySelector(".status-dot")).toBeNull();
      expect(container.textContent).toBe("CI green");
    });

    it("an unverified ok never claims verification in its text", () => {
      const { container } = render(<StatusDot state="ok" meta="2 checks" />);
      expect(container.textContent).not.toMatch(/verified/);
    });
  });

  it("renders every gallery state with its word visible or as an aria-label", () => {
    expect(new Set(states.map((s) => s.id)).size).toBe(states.length);
    for (const state of states) {
      const { container, unmount } = render(state.render());
      for (const status of container.querySelectorAll(".status")) {
        const word = status.querySelector(".status-label")?.textContent ?? status.querySelector("[role=img]")?.getAttribute("aria-label");
        expect(word?.trim()).toBeTruthy();
      }
      unmount();
    }
  });
});

describe("StatusDot motion (AC9)", () => {
  const blocks = topLevelBlocks(css);

  it("only working animates", () => {
    const animated = blocks.filter(([prelude, body]) => !prelude.startsWith("@") && /\banimation(?:-name)?\s*:/.test(body));
    expect(animated.map(([prelude]) => prelude)).toEqual(['.status-dot[data-state="working"]']);
  });

  it("the working mark has a layer of its own, so a step of it doesn't paint the card around it again", () => {
    expect(read("StatusDot.css")).toMatch(/status-ring-swap 2\.4s linear infinite;[^}]*will-change: transform;/);
  });

  it("the working dot is static under prefers-reduced-motion: reduce", () => {
    const reduced = blocks.find(([prelude]) => prelude === REDUCED_MOTION)?.[1] ?? "";
    expect(reduced).toMatch(/\.status-dot\[data-state="working"\]\s*\{[^}]*animation:\s*none/);
    // Still and overlapped: Ring A (--working) left at -1.6px, Ring B (--ink) right at +1.6px.
    expect(reduced).toMatch(/\.status-dot\[data-state="working"\]\s*\{[^}]*--status-ring-x:\s*-1\.6px\s*;/);
    expect(reduced).toMatch(/\.status-dot\[data-state="working"\]\s*\{[^}]*--status-ring-mix:\s*100%\s*;/);
  });

  it("the rings' custom properties are registered and inherit, so the circles read the SVG's animated values (AC4)", () => {
    const property = (name: string) => (blocks.find(([prelude]) => prelude === `@property ${name}`)?.[1] ?? "").replace(/\s+/g, " ").trim();
    expect(property("--status-ring-x")).toMatch(/^syntax: ["']<length>["']; inherits: true; initial-value: -2px;$/);
    expect(property("--status-ring-mix")).toMatch(/^syntax: ["']<percentage>["']; inherits: true; initial-value: 100%;$/);
  });

  it("the rings themselves carry no animation: only the mark animates (AC4)", () => {
    const rings = blocks.filter(([prelude]) => /\.status-ring/.test(prelude));
    expect(rings.length).toBeGreaterThan(0);
    for (const [, body] of rings) expect(body).not.toMatch(/\b(?:animation|transition)(?:-[\w-]+)?\s*:/);
  });
});

describe("StatusDot source (AC7)", () => {
  const sources = { "StatusDot.css": css, "StatusDot.tsx": read("./StatusDot.tsx"), "StatusDot.states.tsx": read("./StatusDot.states.tsx") };

  it.each(Object.entries(sources))("%s is non-empty and has no hard-coded colour", (_name, source) => {
    expect(source.trim().length).toBeGreaterThan(0);
    expect(source).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    expect(source).not.toMatch(/\b(?:rgba?|hsla?)\(/);
  });

  it("every color-mix( in StatusDot.css mixes only var(--…) operands (AC12)", () => {
    const code = css.replace(/\/\*[\s\S]*?\*\//g, "");
    const mixes = [...code.matchAll(/color-mix\(((?:[^()]|\([^()]*\))*)\)/g)].map((m) => m[1] ?? "");
    // Non-vacuous: the working rings blend --working and --ink at each crossing.
    expect(mixes).toHaveLength(2);
    expect(code.split("color-mix(").length - 1).toBe(mixes.length);
    const token = String.raw`var\(--[\w-]+\)`;
    const operand = new RegExp(String.raw`^${token}(?:\s+(?:${token}|\d+(?:\.\d+)?%))?$`);
    for (const mix of mixes) {
      const [space, ...operands] = mix.split(/,(?![^(]*\))/).map((part) => part.trim());
      expect(space).toBe("in srgb");
      expect(operands).toHaveLength(2);
      for (const part of operands) expect(part).toMatch(operand);
    }
  });
});
