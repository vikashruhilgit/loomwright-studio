// @vitest-environment jsdom
// The page in a corner (D307): what the window asks for, and when it takes the page away.
import { act, cleanup, fireEvent, render, screen as page } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { OwnTab, OwnTabsAction, OwnTabsBridge, OwnTabsState, StudioBridge } from "../../api/contract";
import { fakeBridge } from "../../store/fake-bridge";
import { Corner, frameOf } from "./Corner";
import { PageMenu } from "./PageWidth";

const tab = (more: Partial<OwnTab> = {}): OwnTab => ({ id: 1, address: "https://harbourbooks.example/", title: "Secret title", loading: false, page: true, back: false, forward: false, trouble: null, ...more });
let api: StudioBridge;
let did: OwnTabsAction[];
let places: unknown[];
let tell: (state: OwnTabsState) => void;
let state: OwnTabsState;
beforeEach(() => {
  vi.useFakeTimers();
  window.innerWidth = 1_440;
  window.innerHeight = 900;
  did = [];
  places = [];
  state = { tabs: [tab()], open: 1, keyboard: false, corner: { tab: 1, muted: false } };
  const own: OwnTabsBridge = {
    get: async () => state,
    act: async (action) => void did.push(action),
    place: async (place, _cover, corner) => (places.push(corner === true ? place : "whole"), place !== null),
    onState: (listener) => ((tell = (next) => listener((state = next))), () => undefined),
  };
  api = { ...fakeBridge().bridge, ownTabs: own };
});
afterEach(() => {
  cleanup();
  document.body.innerHTML = "";
  vi.useRealTimers();
  vi.restoreAllMocks();
});
const later = (): Promise<void> => act(async () => void (await vi.advanceTimersByTimeAsync(150)));
/** Puts something of Studio's somewhere in the window. */
function put(html: string, at: { readonly left: number; readonly top: number; readonly right: number; readonly bottom: number }): HTMLElement {
  const one = document.createElement("div");
  one.innerHTML = html;
  const el = one.firstElementChild as HTMLElement;
  el.getBoundingClientRect = () => ({ ...at, x: at.left, y: at.top, width: at.right - at.left, height: at.bottom - at.top, toJSON: () => at });
  document.body.append(el);
  return el;
}
const UNDER = { left: 1_100, top: 600, right: 1_200, bottom: 640 };

it("stands bottom right, says only whose page it is, and its buttons do what they say", async () => {
  render(<Corner api={api} screen="chat" />);
  await later();
  expect(places.at(-1)).toEqual({ x: 1_064, y: 574, width: 360, height: 226 });
  expect(page.getByTestId("corner").textContent).toBe("Your page");
  expect(page.getByTestId("corner").outerHTML).not.toMatch(/Secret|harbour/);
  fireEvent.click(page.getByRole("button", { name: "Turn its sound off" }));
  fireEvent.click(page.getByRole("button", { name: "Close the corner" }));
  fireEvent.click(page.getByRole("button", { name: "Back to the page" }));
  expect(did).toEqual([{ do: "corner-mute", tab: 1 }, { do: "corner-end", tab: 1 }, { do: "pick", tab: 1 }]);
  expect(window.location.hash).toBe("#/browser");
  act(() => tell({ ...state, corner: { tab: 1, muted: true } }));
  expect(page.getByRole("button", { name: "Turn its sound on" })).toBeTruthy();
});

it.each([
  ["an approval", '<div data-approval="3"></div>'],
  ["an approval's details", '<section class="approvals-detail"></section>'],
  ["a menu", '<div role="menu"></div>'],
  ["a message", '<div class="toast"></div>'],
  ["what stops something", "<button>Stop the lane</button>"],
  ["what ends a connection", "<button>Disconnect</button>"],
  ["what ends a run", "<button>Retire run</button>"],
  ["what deletes", '<button class="btn" data-variant="danger">Delete on origin</button>'],
  ["what is offered", '<button class="btn" data-variant="primary">Start</button>'],
  ["a field", "<textarea></textarea>"],
  ["a popover", '<div popover="manual"></div>'],
  ["Insights in full", '<div class="loomwright-dashboard-full"></div>'],
  ["what stops something by its name", '<button aria-label="Stop the browser task"></button>'],
])("gives way to %s, and comes back", async (_, html) => {
  render(<Corner api={api} screen="tasks" />);
  await later();
  expect(places.at(-1)).not.toBeNull();
  const one = put(html, UNDER);
  await later();
  expect(places.at(-1)).toBeNull();
  expect(page.queryByTestId("corner")).toBeNull();
  one.remove();
  await later();
  expect(page.getByTestId("corner")).toBeTruthy();
});

it("gives way to a dialog wherever it is, and not to what lies elsewhere", () => {
  put('<div data-approval="3"></div>', { left: 300, top: 100, right: 900, bottom: 400 });
  put("<button>Add a task</button>", UNDER);
  expect(frameOf()).toBeDefined();
  put('<div aria-modal="true"></div>', { left: 0, top: 0, right: 10, bottom: 10 });
  expect(frameOf()).toBeUndefined();
});

it("stays above the message field when that grows, and out of a small window", () => {
  put('<div class="chat-composer"></div>', { left: 260, top: 620, right: 1_440, bottom: 870 });
  expect(frameOf()?.y).toBe(620 - 8 - 258);
  window.innerWidth = 1_099;
  expect(frameOf()).toBeUndefined();
});

it("ends when the owner comes back to the Browser screen, and not while they are still there", async () => {
  const { rerender } = render(<Corner api={api} screen="browser" />);
  await later();
  expect([did, places]).toEqual([[], []]);
  rerender(<Corner api={api} screen="chat" />);
  await later();
  rerender(<Corner api={api} screen="browser" />);
  await later();
  expect(did).toEqual([{ do: "corner-end", tab: 1 }]);
  expect(places.at(-1)).toBeNull();
});

it("the menu puts it there, and says why where it can't", async () => {
  const { rerender } = render(<PageMenu api={api} tab={tab()} />);
  fireEvent.click(page.getByRole("button", { name: "More for this page" }));
  fireEvent.click(page.getByRole("button", { name: "Keep in a corner" }));
  expect(did).toEqual([{ do: "corner", tab: 1 }]);
  expect(window.location.hash).toBe("#/chat");
  rerender(<PageMenu api={api} tab={tab({ kept: true })} />);
  expect(page.getByText("Not for sites you stay signed in to.")).toBeTruthy();
  fireEvent.click(page.getByRole("button", { name: "Keep in a corner" }));
  expect(did).toHaveLength(1);
  rerender(<PageMenu api={api} tab={tab()} />);
  await act(async () => {
    window.innerWidth = 1_000;
    window.dispatchEvent(new Event("resize"));
  });
  expect(page.getByText("Only in a wider window.")).toBeTruthy();
});

it("puts the keyboard back in the screen when it goes", async () => {
  render(<><div className="content"><div data-testid="screen-tasks" /></div><Corner api={api} screen="tasks" /></>);
  await later();
  page.getByRole("button", { name: "Close the corner" }).focus();
  put('<div role="alert"></div>', UNDER);
  await later();
  expect(document.activeElement).toBe(page.getByTestId("screen-tasks"));
});

it("puts the keyboard back also when the page ends by itself", async () => {
  render(<><div className="content"><div data-testid="screen-tasks" /></div><Corner api={api} screen="tasks" /></>);
  await later();
  page.getByRole("button", { name: "Back to the page" }).focus();
  await act(async () => tell({ tabs: [], open: null, keyboard: false }));
  expect(document.activeElement).toBe(page.getByTestId("screen-tasks"));
});
