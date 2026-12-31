// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { FloatingWright } from "./FloatingWright";
import type { FloatingView } from "./shape";

beforeAll(() => {
  Element.prototype.setPointerCapture = () => undefined;
});
afterEach(cleanup);

const VIEW: FloatingView = { state: "listening", mic: "mute", title: "Listening", words: "What finished since lunch?", level: 2, needs: 0, small: false, keys: false };
function show(patch: Partial<FloatingView> = {}) {
  const page = { onView: () => () => undefined, press: vi.fn(), drag: vi.fn() };
  const drawn = render(<FloatingWright view={{ ...VIEW, ...patch }} page={page} />);
  return { ...page, again: (next: Partial<FloatingView>) => drawn.rerender(<FloatingWright view={{ ...VIEW, ...next }} page={page} />) };
}
const names = () => screen.getAllByRole("button").map((b) => b.getAttribute("aria-label") ?? b.textContent);

describe("Wright above other apps", () => {
  it("has a name for each button in each state, and says the state to a screen reader", () => {
    const { again } = show();
    const tools = ["Go back to Studio", "Make it small", "Hide it"];
    for (const [patch, first, title] of [
      [{}, ["Mute", "End talk"], "Listening"],
      [{ state: "speaking", title: "Wright speaks" }, ["Mute", "End talk"], "Wright speaks"],
      [{ state: "muted", mic: "unmute", title: "Muted" }, ["Unmute", "End talk"], "Muted"],
      [{ state: "hold", mic: "carry-on", title: "On hold" }, ["Carry on", "End talk"], "On hold"],
      [{ state: "starting", mic: "none", title: "Getting ready" }, ["End talk"], "Getting ready"],
      [{ state: "needs", title: "Something needs you", words: "" }, ["Open Studio", "Mute", "End talk"], "Something needs you"],
    ] as const) {
      again(patch as Partial<FloatingView>);
      expect(names()).toEqual([...first, ...tools]);
      expect(screen.getByRole("status").textContent).toBe(title);
    }
  });

  it("each button says what it is", () => {
    const { press } = show({ state: "needs", mic: "unmute" });
    for (const b of screen.getAllByRole("button")) fireEvent.click(b);
    expect(press.mock.calls.flat()).toEqual(["open", "unmute", "end", "open", "small", "hide"]);
  });

  it("small, a click opens it and a drag doesn't; so does a key", () => {
    const { press, drag } = show({ small: true, state: "muted", mic: "unmute", title: "Muted" });
    const wright = screen.getByRole("button", { name: "Open Wright: muted" });
    fireEvent.pointerDown(wright, { button: 0, screenX: 10, screenY: 10 });
    fireEvent.pointerMove(wright, { screenX: 60, screenY: 10 });
    fireEvent.pointerUp(wright);
    fireEvent.click(wright, { detail: 1 });
    expect(press).not.toHaveBeenCalled();
    expect(drag.mock.calls.flat()).toEqual(["start", "move", "end"]);
    fireEvent.pointerDown(wright, { button: 0, screenX: 10, screenY: 10 });
    fireEvent.pointerUp(wright);
    fireEvent.click(wright, { detail: 1 });
    expect(press.mock.calls).toEqual([["big"]]);
    fireEvent.click(wright, { detail: 0 });
    expect(press).toHaveBeenCalledTimes(2);
  });

  it("a press on a button is no drag", () => {
    const { drag } = show();
    fireEvent.pointerDown(screen.getByRole("button", { name: "Mute" }), { button: 0 });
    expect(drag).not.toHaveBeenCalled();
  });

  it("with the keyboard the first button has the focus, and Esc gives the keyboard back", () => {
    const { press, again } = show();
    fireEvent.keyDown(window, { key: "Escape" });
    expect(press).not.toHaveBeenCalled();
    again({ keys: true });
    expect(document.activeElement?.getAttribute("aria-label")).toBe("Mute");
    again({ keys: true, words: "And since then?" });
    fireEvent.keyDown(window, { key: "Escape" });
    expect(press.mock.calls).toEqual([["keys-off"]]);
  });
});
