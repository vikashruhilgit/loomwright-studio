// @vitest-environment jsdom
// The kernel's update on Windows, as the owner sees it: the words for each state, the two buttons, and which band is drawn.
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { KernelUpdate, StudioBridge } from "../api/contract";
import { fakeBridge } from "../store/fake-bridge";
import { KernelUpdateBand, KernelUpdateRow, updateWords } from "./KernelUpdate";

let now: KernelUpdate;
let pressed: string[];
const api = (): StudioBridge => {
  const press = (what: string) => async () => {
    pressed.push(what);
    return now;
  };
  return { ...fakeBridge().bridge, kernelUpdate: { get: async () => now, start: press("start"), stop: press("stop") } };
};
const settle = (ms = 0): Promise<void> => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));
const show = async (state: KernelUpdate, row = false): Promise<void> => {
  now = state;
  const bridge = api();
  render(row ? <ul><KernelUpdateRow api={bridge} /></ul> : <KernelUpdateBand api={bridge} otherwise={<p>the red band</p>} />);
  await settle();
};
const band = (): HTMLElement | null => screen.queryByTestId("kernel-update-band");
const press = async (name: string): Promise<void> => {
  fireEvent.click(screen.getByRole("button", { name }));
  await settle();
};

beforeEach(() => {
  vi.useFakeTimers();
  pressed = [];
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("the band", () => {
  it("is not there with nothing to update, nor on the Mac", async () => {
    await show({ state: "none" });
    expect(band()).toBeNull();
    expect(screen.getByText("the red band")).toBeTruthy();
    cleanup();
    render(<KernelUpdateBand api={fakeBridge().bridge} otherwise={null} />);
    await settle();
    expect(band()).toBeNull();
  });

  it("offers the update, and Later closes it until there is something new to say", async () => {
    await show({ state: "offered", fits: true });
    expect(band()?.textContent).toContain("This Studio came with a different kernel from the one in use.");
    await press("Update the kernel");
    expect(pressed).toEqual(["start"]);
    await press("Later");
    expect(band()).toBeNull();
    now = { state: "offered", fits: true, failed: "no_start" };
    await settle(10_000);
    expect(band()?.textContent).toContain("The new kernel didn't start, so the old one is back.");
    expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
  });

  it("says how it goes, lets the owner stop waiting, and says when it is done", async () => {
    await show({ state: "copying", percent: 42 });
    expect(band()?.textContent).toContain("Copying the new kernel: 42%.");
    now = { state: "waiting", running: 1 };
    await settle(1_000);
    expect(band()?.textContent).toContain("Waiting for 1 session to finish.");
    await press("Stop waiting");
    expect(pressed).toEqual(["stop"]);
    now = { state: "changing" };
    await settle(1_000);
    expect(band()?.querySelector("button")).toBeNull();
    // The kernel is away for a moment, as expected: no red band about it.
    expect(screen.queryByText("the red band")).toBeNull();
    now = { state: "none" };
    await settle(1_000);
    expect(band()?.textContent).toContain("The new kernel runs.");
    await press("Close");
    expect(band()).toBeNull();
  });

  it.each([
    [{ state: "offered", fits: false }, "The kernel and this Studio don't fit together, so the kernel can't run."],
    [{ state: "misfit" }, "Install the newest Studio."],
    [{ state: "stuck" }, "The old kernel couldn't be put back, so no kernel runs."],
  ] as const)("says why there is no kernel instead of the red band, and can't be put off: %j", async (state, words) => {
    await show(state);
    expect(band()?.textContent).toContain(words);
    expect(band()?.className).toContain("band-danger");
    expect(screen.queryByText("the red band")).toBeNull();
    expect(screen.queryByRole("button", { name: "Later" })).toBeNull();
  });
});

it("Settings has the same words and buttons, also after Later, and no row on the Mac", async () => {
  await show({ state: "offered", fits: true, failed: "damaged" }, true);
  expect(screen.getByTestId("settings-kernel-update").textContent).toContain("The new kernel's file is damaged, so nothing was changed.");
  await press("Try again");
  expect(pressed).toEqual(["start"]);
  cleanup();
  await show({ state: "none" }, true);
  expect(screen.getByTestId("settings-kernel-update").textContent).toContain("There is nothing to update.");
  cleanup();
  render(<ul><KernelUpdateRow api={fakeBridge().bridge} /></ul>);
  expect(screen.queryByTestId("settings-kernel-update")).toBeNull();
});

it("a number that isn't known is not called nothing", () => {
  expect(updateWords({ state: "waiting", running: null })?.text).toContain("Waiting for the running work to finish.");
  expect(updateWords({ state: "waiting", running: 3 })?.text).toContain("Waiting for 3 sessions to finish.");
});
