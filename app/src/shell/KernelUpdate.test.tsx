// @vitest-environment jsdom
// The kernel's update on Windows, as the owner sees it: the words for each state, the two buttons, and which band is drawn.
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { KernelUpdate, StudioBridge } from "../api/contract";
import { fakeBridge } from "../store/fake-bridge";
import { KernelUpdateBand, KernelUpdateRow, OWN_ASKS, updateWords } from "./KernelUpdate";

let now: KernelUpdate;
let pressed: string[];
const api = (): StudioBridge => {
  const press = (what: string) => async () => {
    pressed.push(what);
    return now;
  };
  return { ...fakeBridge().bridge, kernelUpdate: { get: async () => now, start: press("start"), stop: press("stop"), keep: press("keep") } };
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
    expect(band()?.textContent).toContain("Studio's install isn't finished: one part is still from before.");
    await press("Finish installing");
    expect(pressed).toEqual(["start"]);
    await press("Later");
    expect(band()).toBeNull();
    now = { state: "offered", fits: true, failed: "no_start" };
    await settle(10_000);
    expect(band()?.textContent).toContain("The new part didn't start, so Studio went back to the one from before.");
    expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
  });

  it("says how it goes, lets the owner stop waiting, and says when it is done", async () => {
    await show({ state: "copying", percent: 42 });
    expect(band()?.textContent).toContain("Getting the new part ready: 42%.");
    now = { state: "waiting", running: 1 };
    await settle(1_000);
    expect(band()?.textContent).toContain("It waits for 1 session to finish;");
    await press("Stop waiting");
    expect(pressed).toEqual(["stop"]);
    now = { state: "changing" };
    await settle(1_000);
    expect(band()?.querySelector("button")).toBeNull();
    // The kernel is away for a moment, as expected: no red band about it.
    expect(screen.queryByText("the red band")).toBeNull();
    now = { state: "none" };
    await settle(1_000);
    expect(band()?.textContent).toContain("Studio's install is finished.");
    await press("Close");
    expect(band()).toBeNull();
  });

  it.each([
    [{ state: "offered", fits: false }, "Studio can't run until its install is finished."],
    [{ state: "misfit" }, "Install the newest Studio."],
    [{ state: "stuck" }, "The part from before couldn't be put back, so Studio can't run."],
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
  expect(screen.getByTestId("settings-kernel-update").textContent).toContain("The file that came with Studio is damaged, so nothing was changed.");
  await press("Try again");
  expect(pressed).toEqual(["start"]);
  cleanup();
  await show({ state: "none" }, true);
  expect(screen.getByTestId("settings-kernel-update").textContent).toContain("There is nothing left to finish.");
  cleanup();
  render(<ul><KernelUpdateRow api={fakeBridge().bridge} /></ul>);
  expect(screen.queryByTestId("settings-kernel-update")).toBeNull();
});

it("a number that isn't known is not called nothing", () => {
  expect(updateWords({ state: "waiting", running: null })?.text).toContain("It waits for the running work to finish;");
  expect(updateWords({ state: "waiting", running: 3 })?.text).toContain("It waits for 3 sessions to finish;");
});

describe("a Mac whose kernel came from the code", () => {
  const OWN: KernelUpdate = { state: "own", kept: false };

  it("is changed only after a second yes, and Cancel goes back", async () => {
    await show(OWN);
    await press("Change it…");
    expect(pressed).toEqual([]);
    expect(band()?.textContent).toContain(OWN_ASKS);
    await press("Cancel");
    expect(band()?.textContent).toContain("Studio leaves it as it is.");
    await press("Change it…");
    await press("Change it");
    expect(pressed).toEqual(["start"]);
  });

  it("is left alone for good, and Settings still has the way", async () => {
    await show(OWN);
    await press("Leave it");
    expect(pressed).toEqual(["keep"]);
    cleanup();
    await show({ state: "own", kept: true });
    expect(band()).toBeNull();
    cleanup();
    await show({ state: "own", kept: true }, true);
    // Studio's own button, not the browser's grey one.
    expect(screen.getByRole("button", { name: "Change it…" }).dataset.variant).toBe("secondary");
    await press("Change it…");
    await press("Change it");
    expect(pressed).toEqual(["keep", "start"]);
  });

  it("says when there is no kernel at all, in place of the red band", async () => {
    await show({ state: "offered", fits: true, failed: "no_kernel" });
    expect(band()?.textContent).toContain("Your data is kept.");
    expect(screen.queryByText("the red band")).toBeNull();
  });
});
