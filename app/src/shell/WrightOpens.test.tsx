// @vitest-environment jsdom
// Wright opens a screen (D219): what moves the window, what only offers, and what a key already on its way can do.
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { installKeyboardMap } from "../commands/keyboard";
import { createCommandRegistry } from "../commands/registry";
import type { EventFrame } from "../api/contract";
import { fakeBridge, ok } from "../store/fake-bridge";
import type { FakeBridge } from "../store/fake-bridge";
import { FRESH_MS, WrightOpens } from "./WrightOpens";

const NOW = Date.parse("2026-12-26T10:00:00.000Z");
let fake: FakeBridge;
let id = 100;
/** Events the kernel already had when the window opened. */
let tail: EventFrame[];

const event = (place: unknown, at = Date.now()): EventFrame => ({ type: "event", id: ++id, at: new Date(at).toISOString(), kind: "screen_open_asked", actor: "kernel", task_id: null, session_id: 7, payload: { place, message_id: 4 } }) as unknown as EventFrame;
const settle = () => act(async () => void (await vi.advanceTimersByTimeAsync(50)));
const ask = async (place: unknown, at?: number): Promise<void> => {
  await act(async () => fake.emit(event(place, at)));
  await settle();
};
const LANE = { screen: "loomwright", project: 1, tab: "lanes", run: "automate-1", item: { kind: "lane", id: "L34" } };
const LANE_HASH = "#/loomwright/1/lanes?run=automate-1&lane=L34";

beforeEach(async () => {
  vi.useFakeTimers({ now: NOW });
  window.location.hash = "#/chat";
  tail = [];
  fake = fakeBridge();
  fake.route("GET /events/tail", () => ok({ events: tail }));
});
afterEach(() => {
  cleanup();
  document.body.replaceChildren();
  vi.useRealTimers();
});

async function mount(): Promise<HTMLTextAreaElement> {
  render(
    <>
      <WrightOpens api={fake.bridge} />
      <textarea data-testid="box" />
    </>,
  );
  await settle();
  await act(async () => void (await vi.advanceTimersByTimeAsync(3_000)));
  return screen.getByTestId("box");
}

describe("what moves the window", () => {
  it("a fresh ask does, and says so", async () => {
    await mount();
    await ask(LANE);
    expect(window.location.hash).toBe(LANE_HASH);
    expect(screen.getByTestId("wright-opened").textContent).toBe("Wright opened Lane L34");
    expect(screen.queryByTestId("wright-offers")).toBeNull();
  });

  it("an empty message box with the cursor in it is not typing: the owner just sent the ask from there", async () => {
    const box = await mount();
    box.focus();
    fireEvent.keyDown(box, { key: "e" });
    fireEvent.keyDown(box, { key: "Enter" });
    await ask(LANE);
    expect(window.location.hash).toBe(LANE_HASH);
  });

  it("never one from before this window opened, one that is old, or one that names no place", async () => {
    tail = [event(LANE, NOW - 1_000)];
    await mount();
    expect(window.location.hash).toBe("#/chat");
    await act(async () => void (await vi.advanceTimersByTimeAsync(FRESH_MS * 2)));
    await ask(LANE, Date.now() - FRESH_MS - 1);
    await ask({ screen: "https://example.com" });
    await ask({ screen: "approvals", item: { kind: "approval", id: "1?a" } });
    expect(window.location.hash).toBe("#/chat");
    expect(screen.queryByTestId("wright-offers")).toBeNull();
  });
});

describe("the owner's hands come first", () => {
  it("a page of the owner's own tab has the keyboard: the window stays, and one line offers it", async () => {
    const state = { tabs: [], open: 1, keyboard: true };
    fake.bridge.ownTabs = { get: async () => state, act: async () => undefined, place: async () => true, onState: () => () => undefined };
    await mount();
    await ask(LANE);
    expect(window.location.hash).toBe("#/chat");
    expect(screen.getByTestId("wright-offers")).toBeTruthy();
  });

  it.each([
    ["words in the box", (box: HTMLTextAreaElement) => ((box.value = "and then"), box.focus())],
    ["a key a moment ago", (box: HTMLTextAreaElement) => (box.focus(), fireEvent.keyDown(box, { key: "a" }))],
    [
      "an open dialog",
      () => {
        const dialog = document.createElement("div");
        dialog.setAttribute("aria-modal", "true");
        document.body.append(dialog);
      },
    ],
  ])("%s: the window stays, and one line offers it", async (_what, busy) => {
    const box = await mount();
    busy(box);
    await ask(LANE);
    expect(window.location.hash).toBe("#/chat");
    expect(screen.getByTestId("wright-offers").textContent).toContain("Wright can show you Lane L34.");
    fireEvent.click(screen.getByRole("button", { name: "Show it" }));
    expect(window.location.hash).toBe(LANE_HASH);
    expect(screen.queryByTestId("wright-offers")).toBeNull();
  });

  it("Dismiss, or going somewhere else, takes the offer away", async () => {
    const box = await mount();
    box.value = "x";
    box.focus();
    await ask(LANE);
    fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
    expect(screen.queryByTestId("wright-offers")).toBeNull();
    await ask({ screen: "memory" });
    expect(screen.getByTestId("wright-offers").textContent).toContain("Memory");
    await act(async () => void window.dispatchEvent(new HashChangeEvent("hashchange")));
    expect(screen.queryByTestId("wright-offers")).toBeNull();
  });
});

describe("a key or a click already on its way", () => {
  it("answers nothing on the screen that opened, until the hands pause; ⌘ keys still work", async () => {
    const approve = vi.fn();
    const back = vi.fn();
    const registry = createCommandRegistry();
    registry.register("test", [
      { id: "t.approve", title: "Approve", group: "Test", shortcut: "A", run: approve },
      { id: "t.back", title: "Back", group: "Test", shortcut: "⌘[", run: back },
    ]);
    const stop = installKeyboardMap({ target: window, registry, openPalette: () => undefined, isPaletteOpen: () => false, killSwitch: { confirm: async () => false, engage: async () => undefined } });
    const pressed = vi.fn();
    await mount();
    const allow = document.createElement("button");
    allow.addEventListener("click", pressed);
    document.body.append(allow);
    await ask({ screen: "approvals", item: { kind: "approval", id: "12" } });
    expect(window.location.hash).toBe("#/approvals/12");
    // "And …", typed on: each letter within the pause of the last.
    for (const key of ["a", "n", "d", "a"]) {
      fireEvent.keyDown(document.body, { key });
      vi.advanceTimersByTime(600);
    }
    expect(approve).not.toHaveBeenCalled();
    fireEvent.keyDown(document.body, { key: "[", metaKey: true });
    expect(back).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(1_000);
    fireEvent.keyDown(document.body, { key: "a" });
    expect(approve).toHaveBeenCalledTimes(1);
    fireEvent.click(allow);
    expect(pressed).toHaveBeenCalledTimes(1);
    // A click right after a move does nothing.
    await ask({ screen: "approvals", item: { kind: "approval", id: "13" } });
    fireEvent.click(allow);
    expect(pressed).toHaveBeenCalledTimes(1);
    stop();
  });
});
