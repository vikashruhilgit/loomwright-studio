// @vitest-environment jsdom
// The loading system (D192): what is said and when, the way out, how many loaders move at once, when they freeze, and
// the stylesheet's limits (only `transform` moves, in at most about 20 steps a second, and each for a short while).
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Bar, LargeLoader, Loader, Loading, LoadingLine, LoadingSpot, MOVING_BARS, SkeletonLines } from "./Loader";
import { states } from "./Loader.states";
import { isOverloaded, reportMachineLoad, watchWindowForLoaders } from "./motion";
import { TURN_MS, TWIST_BOX, TWIST_FRAMES, TWIST_PATH } from "./twist";

const css = readFileSync(join(import.meta.dirname, "Loader.css"), "utf8");
const wait = (seconds: number): void => act(() => void vi.advanceTimersByTime(seconds * 1000));
const said = (): string[] => screen.getAllByRole("status").map((n) => n.textContent ?? "");

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  cleanup();
  reportMachineLoad(undefined);
  vi.useRealTimers();
});

describe("LoadingSpot, in the place of a link", () => {
  it("holds the link's room unseen, is named for a screen reader, and shows words with a way out only from 15 seconds", () => {
    const onRetry = vi.fn();
    render(
      <LoadingSpot text="Reading lanes…" testId="spot" onRetry={onRetry}>
        <a href="#x">Lanes</a>
      </LoadingSpot>,
    );
    const spot = screen.getByTestId("spot");
    expect(said()).toEqual(["Reading lanes…"]);
    expect(spot.querySelector(".ld-spot-room")?.textContent).toBe("Lanes");
    expect(screen.queryByRole("link")).toBeNull();
    expect(css).toMatch(/\.ld-spot-room \{\s*visibility: hidden;/);
    expect(spot.querySelectorAll(".ld")).toHaveLength(1);
    wait(10);
    expect(screen.queryByRole("button")).toBeNull();
    wait(5);
    // No endless loader: the twist gives way to words.
    expect(spot.querySelector(".ld")).toBeNull();
    expect(spot.querySelector(".ld-spot-words")?.textContent).toContain("Reading lanes");
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(onRetry).toHaveBeenCalledTimes(1);
    expect(spot.querySelectorAll(".ld")).toHaveLength(1);
    wait(15);
    fireEvent.click(screen.getByRole("button", { name: "Stop waiting" }));
    expect(spot.textContent).toContain("Stopped waiting");
  });

  it("shares the page's one moving line", () => {
    render(
      <>
        <LoadingSpot text="A…" testId="a">x</LoadingSpot>
        <LoadingSpot text="B…" testId="b">x</LoadingSpot>
      </>,
    );
    const turns = (id: string): string => screen.getByTestId(id).querySelector<HTMLElement>(".ld-film")?.style.animationIterationCount ?? "";
    expect([turns("a"), turns("b")]).toEqual(["3", "0"]);
  });
});

describe("Loading, a section's skeleton", () => {
  it("says what it reads once, beside the busy region, and once more at 5 and at 15 seconds", () => {
    render(
      <Loading text="Reading the runs…" testId="runs">
        <SkeletonLines />
      </Loading>,
    );
    const region = screen.getByTestId("runs");
    expect(region.getAttribute("aria-busy")).toBe("true");
    expect(region.querySelector("[role='status']")).toBeNull();
    expect(said()).toEqual(["Reading the runs…"]);
    wait(5);
    const first = said();
    expect(first).toEqual(["Still waiting: Reading the runs"]);
    wait(5);
    expect(said()).toEqual(first);
    expect(region.textContent).toContain("10 s");
    wait(5);
    expect(said()).toEqual(["Reading the runs: this is taking a while. You can stop waiting."]);
  });

  it("offers no way out before 15 seconds, then Try again and Stop waiting", () => {
    const onRetry = vi.fn();
    render(
      <Loading text="Reading the runs…" testId="runs" onRetry={onRetry}>
        <SkeletonLines />
      </Loading>,
    );
    wait(10);
    expect(screen.queryByRole("button")).toBeNull();
    wait(5);
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(onRetry).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("button")).toBeNull();
    wait(15);
    fireEvent.click(screen.getByRole("button", { name: "Stop waiting" }));
    const region = screen.getByTestId("runs");
    expect(region.getAttribute("aria-busy")).toBeNull();
    expect(region.querySelector(".ld-bar, .ld")).toBeNull();
    expect(region.textContent).toContain("Stopped waiting. It still shows here if it arrives.");
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(region.querySelectorAll(".ld-bar").length).toBeGreaterThan(0);
  });

  it("without a read to start again, stopping offers Wait again", () => {
    render(
      <Loading text="Reading the runs…">
        <SkeletonLines />
      </Loading>,
    );
    wait(15);
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Stop waiting" }));
    expect(screen.getByRole("button", { name: "Wait again" })).toBeTruthy();
  });
});

describe("what moves", () => {
  it("moves at most four bars of a skeleton, however long it is", () => {
    const { container } = render(
      <Loading text="Reading…">
        <SkeletonLines count={12} />
      </Loading>,
    );
    expect(container.querySelectorAll(".ld-shape-item")).toHaveLength(12);
    expect(container.querySelectorAll(".ld-bar[data-move]")).toHaveLength(MOVING_BARS);
    expect(render(<Bar move={MOVING_BARS} />).container.querySelector("[data-move]")).toBeNull();
  });

  it("moves only HTML elements: an svg can't move on the compositor, so it would wake the page on every frame", () => {
    render(
      <>
        <Loader />
        <Loading text="Reading…">
          <Bar move={0} />
        </Loading>
        <LargeLoader text="Starting…" />
      </>,
    );
    const moving = [...document.querySelectorAll(".ld-film, .ld-pane, .ld-strip")];
    expect(moving).toHaveLength(4);
    for (const el of moving) expect(el).toBeInstanceOf(HTMLElement);
  });

  it("moves one skeleton and one line at a time; the turn is free again once its owner goes", () => {
    const page = (first: boolean) => (
      <>
        {first ? <LoadingLine text="One…" testId="one" /> : null}
        <LoadingLine text="Two…" testId="two" />
        <Loading text="A…" testId="a">
          <Bar move={0} />
        </Loading>
        <Loading text="B…" testId="b">
          <Bar move={0} />
        </Loading>
      </>
    );
    const { rerender } = render(page(true));
    const turns = (id: string): string | undefined => screen.getByTestId(id).querySelector<HTMLElement>(".ld-film")?.style.animationIterationCount;
    expect(turns("one")).toBe("3");
    expect(turns("two")).toBe("0");
    expect(screen.getByTestId("a").dataset.moves).toBe("");
    expect(screen.getByTestId("b").dataset.moves).toBeUndefined();
    rerender(page(false));
    render(<LoadingLine text="Three…" testId="three" />);
    expect(turns("three")).toBe("3");
  });

  it("freezes while the window is not in front, and shows stills on an overloaded Mac", () => {
    const focus = vi.spyOn(document, "hasFocus").mockReturnValue(true);
    const mode = (): string | undefined => document.documentElement.dataset.loaders;
    const stop = watchWindowForLoaders();
    expect(mode()).toBe("play");
    focus.mockReturnValue(false);
    window.dispatchEvent(new Event("blur"));
    expect(mode()).toBe("paused");
    focus.mockReturnValue(true);
    window.dispatchEvent(new Event("focus"));
    expect(mode()).toBe("play");
    const busy = { at: "2026-12-24T10:00:00Z", load1: 40, cpus: 12, swap_used_mb: 0, pressure: "normal", warnings: [] } as const;
    reportMachineLoad(busy);
    expect(mode()).toBe("still");
    reportMachineLoad({ ...busy, load1: 20 });
    expect(mode()).toBe("play");
    stop();
    focus.mockRestore();
  });

  it("calls a Mac overloaded where Loomwright does: 3 per CPU, or critical memory pressure; an unknown load is not", () => {
    expect(isOverloaded({ load1: 35.9, cpus: 12, pressure: "normal" })).toBe(false);
    expect(isOverloaded({ load1: 36, cpus: 12, pressure: "normal" })).toBe(true);
    expect(isOverloaded({ load1: 1, cpus: 12, pressure: "critical" })).toBe(true);
    expect(isOverloaded({ load1: null, cpus: 12, pressure: null })).toBe(false);
    expect(isOverloaded(undefined)).toBe(false);
  });
});

describe("the large loader", () => {
  it("says what is starting, and hands Stop waiting to its page", () => {
    const onStop = vi.fn();
    render(<LargeLoader text="Connecting to the kernel…" testId="start" onStop={onStop} />);
    expect(said()).toEqual(["Connecting to the kernel…"]);
    wait(15);
    fireEvent.click(screen.getByRole("button", { name: "Stop waiting" }));
    expect(onStop).toHaveBeenCalledTimes(1);
  });

  it("keeps the way out's row from the start, and the same row holds it at 15 seconds and once stopped", () => {
    render(<LargeLoader text="Reading the machine…" testId="start" />);
    const row = screen.getByTestId("start").querySelector(".ld-way");
    expect(row).not.toBeNull();
    expect(row?.childElementCount).toBe(0);
    wait(15);
    const stop = screen.getByRole("button", { name: "Stop waiting" });
    expect(row?.contains(stop)).toBe(true);
    fireEvent.click(stop);
    expect(row?.contains(screen.getByRole("button", { name: "Wait again" }))).toBe(true);
    expect(css).toMatch(/\.ld-way \{[^}]*min-height: var\(--type-body-line\);/);
  });

  it("names one theme's strip at a time, so only that file is read", () => {
    const rules = css.replace(/\/\*[\s\S]*?\*\//g, "").match(/[^{}]*\.ld-big\s*\{[^}]*\}/g) ?? [];
    expect(rules).toHaveLength(3);
    for (const rule of rules) expect(rule.match(/running-(light|dark)\.webp/g)).toHaveLength(1);
  });
});

describe("the stylesheet's limits", () => {
  const moves = [...css.matchAll(/animation:\s*(ld-(?:film|turn-back))\s+([\d.]+)(ms|s)\s+steps\((\d+)\)\s+(\d+)/g)].map((m) => ({
    name: m[1],
    ms: Number(m[2]) * (m[3] === "s" ? 1000 : 1),
    steps: Number(m[4]),
    times: Number(m[5]),
  }));

  it("moves only transform", () => {
    for (const block of css.matchAll(/@keyframes (ld-[\w-]+)\s*\{((?:[^{}]*\{[^{}]*\})*)\s*\}/g)) {
      if (block[1] === "ld-in") continue;
      const properties = [...(block[2] ?? "").matchAll(/([\w-]+):/g)].map((m) => m[1]);
      expect(new Set(properties)).toEqual(new Set(["transform"]));
    }
  });

  it("redraws at most about 20 times a second, and every loader rests within 16 seconds", () => {
    expect(moves.map((m) => m.name).sort()).toEqual(["ld-film", "ld-film", "ld-turn-back"]);
    for (const m of moves) {
      // A skeleton's steps are per stretch of its keyframes: 34% of the three seconds.
      const ms = m.name === "ld-turn-back" ? m.ms * 0.34 : m.ms;
      expect(m.steps / (ms / 1000)).toBeLessThanOrEqual(20);
      expect(m.ms * m.times).toBeLessThanOrEqual(16_000);
    }
    expect(css).not.toMatch(/infinite/);
  });

  it("holds every loader still under reduced motion", () => {
    const block = css.slice(css.indexOf("@media (prefers-reduced-motion: reduce)"));
    expect(block).toMatch(/\.ld > \.ld-film,\s*\.ld-pane,\s*\.ld-strip \{\s*animation: none;/);
  });

  it("has no colour of its own", () => {
    expect(css.replace(/url\([^)]*\)/g, "")).not.toMatch(/#[0-9a-fA-F]{3,8}\b|\b(?:rgba?|hsla?)\(/);
  });

  it("agrees with the drawing on the small loader's frames and pace", () => {
    expect(css).toContain(`width: ${TWIST_FRAMES * 100}%`);
    expect(css).toContain(`ld-film ${TURN_MS}ms steps(${TWIST_FRAMES})`);
    const xs = [...TWIST_PATH.matchAll(/[ML](-?[\d.]+) (-?[\d.]+)/g)].map((m) => [Number(m[1]), Number(m[2])] as const);
    // Every frame stays inside its own square, or its neighbour would show at the edge.
    xs.forEach(([x, y], i) => {
      const frame = Math.floor(i / (xs.length / TWIST_FRAMES));
      expect(x - frame * TWIST_BOX).toBeGreaterThanOrEqual(0.4);
      expect(x - frame * TWIST_BOX).toBeLessThanOrEqual(TWIST_BOX - 0.4);
      expect(y).toBeGreaterThanOrEqual(0.4);
      expect(y).toBeLessThanOrEqual(TWIST_BOX - 0.4);
    });
  });
});

describe("the gallery", () => {
  it("renders every state", () => {
    expect(new Set(states.map((s) => s.id)).size).toBe(states.length);
    for (const state of states) render(state.render()).unmount();
    expect(render(<Loader />).container.querySelector(".ld")?.getAttribute("aria-hidden")).toBe("true");
  });
});
