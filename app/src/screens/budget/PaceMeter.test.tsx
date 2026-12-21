// @vitest-environment jsdom
// The limit window's one bar: use against time. Ahead of an even pace, the use past the mark is its own segment.
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { PaceMeter } from "./parts";

afterEach(cleanup);

describe("PaceMeter", () => {
  it("within pace: the fill stops before the mark and there is no ahead segment", () => {
    const { container } = render(<PaceMeter percent={40} time={{ percent: 60, steps: 7 }} label="week" />);
    expect(screen.getByRole("img", { name: "week" }).getAttribute("data-ahead")).toBe("false");
    expect((container.querySelector(".budget-pace-used") as HTMLElement).style.width).toBe("40%");
    expect((container.querySelector(".budget-pace-gone") as HTMLElement).style.width).toBe("60%");
    expect(container.querySelector(".budget-pace-over")).toBeNull();
    expect((container.querySelector(".budget-pace-cells") as HTMLElement).style.backgroundSize).toMatch(/^14\.28\d*% 100%$/);
  });

  it("ahead of pace: the fill runs to the mark and the rest is the ahead segment", () => {
    const { container } = render(<PaceMeter percent={90} time={{ percent: 70, steps: 7 }} label="week" />);
    expect(screen.getByRole("img", { name: "week" }).getAttribute("data-ahead")).toBe("true");
    expect((container.querySelector(".budget-pace-used") as HTMLElement).style.width).toBe("70%");
    const over = container.querySelector(".budget-pace-over") as HTMLElement;
    expect([over.style.left, over.style.width]).toEqual(["70%", "20%"]);
  });

  it("the mark at now is outside the clipped track, so its ends can run past it onto the surface", () => {
    const { container } = render(<PaceMeter percent={90} time={{ percent: 70, steps: 7 }} label="week" />);
    const now = container.querySelector(".budget-pace-now") as HTMLElement;
    expect(now.closest(".budget-pace-track")).toBeNull();
    expect(now.parentElement?.classList.contains("budget-pace")).toBe(true);
    expect(now.style.left).toBe("70%");
  });

  it("with no time known it is the plain meter", () => {
    const { container } = render(<PaceMeter percent={50} time={null} label="week" />);
    expect(container.querySelector(".budget-pace")).toBeNull();
    expect(screen.getByRole("img", { name: "week" })).toBeTruthy();
  });
});
