// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import type { FloatingSettings, StudioBridge } from "../../api/contract";
import { fakeBridge } from "../../store/fake-bridge";
import { FloatingSection } from "./FloatingSection";

afterEach(cleanup);

const show = async (fails = false) => {
  let kept: FloatingSettings = { on: false, small: false };
  const set = async (patch: Partial<FloatingSettings>) => {
    if (fails) throw new Error("full");
    return (kept = { ...kept, ...patch });
  };
  render(<FloatingSection api={{ ...fakeBridge().bridge, floating: { get: async () => kept, set } } as unknown as StudioBridge} active />);
  return { above: await screen.findByRole("switch", { name: "Float above other apps" }), small: screen.getByRole("switch", { name: "Start small" }) as HTMLButtonElement };
};
const on = (one: HTMLElement) => one.getAttribute("aria-checked");

it("is off at first, says who else sees it, and starts small only once it floats", async () => {
  const { above, small } = await show();
  expect([on(above), on(small), small.disabled]).toEqual(["false", "false", true]);
  expect(screen.getByText("When you share your whole screen, others see it too,")).toBeTruthy();
  fireEvent.click(above);
  await waitFor(() => expect(on(above)).toBe("true"));
  fireEvent.click(small);
  await waitFor(() => expect(on(small)).toBe("true"));
});

it("a change that isn't saved is said, and it stays off", async () => {
  const { above } = await show(true);
  fireEvent.click(above);
  expect((await screen.findByRole("alert")).textContent).toBe("That change wasn't saved. Try again.");
  expect(on(above)).toBe("false");
});

it("says so when this copy can't float, and offers no switch", async () => {
  render(<FloatingSection api={{ ...fakeBridge().bridge, floating: { get: async () => null } } as unknown as StudioBridge} active />);
  expect(await screen.findByText(/^Wright can't float above other apps here/)).toBeTruthy();
  expect(screen.queryAllByRole("switch")).toEqual([]);
});

it("shows nothing where Studio can't float", () => {
  expect(render(<FloatingSection api={fakeBridge().bridge} active />).container.innerHTML).toBe("");
});
