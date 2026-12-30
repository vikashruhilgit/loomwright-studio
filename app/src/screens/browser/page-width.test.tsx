// @vitest-environment jsdom
// How wide the owner's page is drawn (D305): the menu, the chip, the edge, and that nobody but this window learns of it.
import { act, cleanup, fireEvent, render, screen as page } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { OwnTab, OwnTabsBridge, StudioBridge } from "../../api/contract";
import { fakeBridge, ok } from "../../store/fake-bridge";
import type { FakeBridge } from "../../store/fake-bridge";
import { commandRegistry } from "../../commands/registry";
import { OwnPage, OwnRow } from "./OwnPage";

const tab = (more: Partial<OwnTab> = {}): OwnTab => ({ id: 1, address: "https://harbourbooks.example/", title: "", loading: false, page: true, back: false, forward: false, trouble: null, ...more });
/** The place for the page: from 200 to 1200 of the window. */
const PLACE = { left: 200, width: 1_000 };
let zoom = 1;
let fake: FakeBridge;
let api: StudioBridge;
let did: ReturnType<typeof vi.fn>;
let grow: () => void;

const wide = (): number => {
  const said = /min\(100% - 40px, ([\d.]+)px\)/.exec(page.getByTestId("own-page").dataset["width"] ?? "")?.[1];
  return said === undefined ? PLACE.width : Math.min(PLACE.width - 40, Number(said));
};
beforeEach(() => {
  zoom = 1;
  fake = fakeBridge();
  fake.route("GET /browser/tasks", () => ok({ running: null, tasks: [] }));
  did = vi.fn(async () => undefined);
  const own = { get: async () => ({ tabs: [tab()], open: 1, keyboard: false }), act: did, place: async () => true, onState: () => () => undefined, zoom: () => zoom };
  api = { ...fake.bridge, ownTabs: own as unknown as OwnTabsBridge };
  document.elementFromPoint = () => page.queryByTestId("own-page");
  vi.stubGlobal("PointerEvent", MouseEvent);
  const seen = new Set<() => void>();
  grow = () => act(() => seen.forEach((tell) => tell()));
  vi.stubGlobal("ResizeObserver", class {
    constructor(private readonly tell: () => void) {}
    observe(): void { seen.add(this.tell); }
    disconnect(): void { seen.delete(this.tell); }
  });
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(PLACE.width);
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
    if (!this.classList.contains("own-page")) return new DOMRect(0, 0, 1_200, 800);
    const width = wide();
    return new DOMRect(PLACE.left + (PLACE.width - width) / 2, 40, width, 700);
  });
  vi.stubGlobal("DOMRect", class {
    readonly right: number; readonly bottom: number; readonly left: number; readonly top: number;
    constructor(readonly x: number, readonly y: number, readonly width: number, readonly height: number) { [this.left, this.top, this.right, this.bottom] = [x, y, x + width, y + height]; }
  });
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const All = ({ at = tab() }: { readonly at?: OwnTab }) => (
  <>
    <OwnRow api={api} tab={at} />
    <OwnPage api={api} tab={at} />
  </>
);
const choose = async (name: string): Promise<void> => {
  if (page.queryByTestId("page-menu") === null) await act(async () => void fireEvent.click(page.getByRole("button", { name: "More for this page" })));
  await act(async () => void fireEvent.click(page.getByRole("radio", { name })));
  grow();
};
const chip = (): string | undefined => page.queryByTestId("width-chip")?.textContent ?? undefined;

it("the menu sets the page's width, and the chip says it and takes it back", async () => {
  render(<All />);
  grow();
  expect([chip(), page.queryByTestId("own-edge")]).toEqual([undefined, null]);
  await choose("Phone");
  expect([wide(), chip()]).toEqual([390, "Phone, 390 wide"]);
  await choose("Tablet");
  expect([wide(), chip()]).toEqual([820, "Tablet, 820 wide"]);
  expect(page.getByTestId("page-menu").textContent).toContain("Only the width changes. The site still sees a computer.");
  await act(async () => void fireEvent.keyDown(page.getByTestId("page-menu"), { key: "Escape" }));
  expect(page.queryByTestId("page-menu")).toBeNull();
  await act(async () => void fireEvent.click(page.getByRole("button", { name: "Back to full width" })));
  expect([wide(), chip()]).toEqual([PLACE.width, undefined]);
  // It is nobody else's business.
  expect(did).not.toHaveBeenCalled();
  expect(fake.requests.filter(({ req }) => req.method !== "GET")).toEqual([]);
});

it("counts in the page's points when Studio itself is drawn larger, and says what there is room for", async () => {
  zoom = 1.25;
  render(<All />);
  await choose("Phone");
  expect([wide(), chip()]).toEqual([312, "Phone, 390 wide"]);
  zoom = 0.8;
  act(() => void window.dispatchEvent(new Event("resize")));
  grow();
  expect([wide(), chip()]).toEqual([487.5, "Phone, 390 wide"]);
  await choose("Tablet");
  // 1025 of Studio's points would be needed, and there are 960.
  expect([wide(), chip()]).toEqual([960, "Tablet, 768 wide"]);
});

it("dragging the edge keeps the page in the middle and its width free, within what fits", async () => {
  render(<All />);
  await choose("Phone");
  const edge = page.getByTestId("own-edge");
  const move = async (kind: "pointerDown" | "pointerMove" | "pointerUp", clientX: number): Promise<void> => {
    await act(async () => void fireEvent[kind](edge, { clientX, button: 0 }));
    grow();
  };
  await move("pointerMove", 1_000);
  expect(chip()).toBe("Phone, 390 wide");
  // Taken 5 points beside the page's right side, at 895.
  await move("pointerDown", 900);
  expect(page.getByTestId("own-dragging")).toBeTruthy();
  await move("pointerMove", 950);
  expect([wide(), chip()]).toEqual([490, "Free, 490 wide"]);
  await move("pointerMove", 3_000);
  expect(wide()).toBe(960);
  await move("pointerMove", 0);
  expect(wide()).toBe(320);
  await move("pointerUp", 0);
  expect(page.queryByTestId("own-dragging")).toBeNull();
  await act(async () => void fireEvent.keyDown(edge, { key: "ArrowRight" }));
  grow();
  expect(chip()).toBe("Free, 330 wide");
  expect(edge.getAttribute("aria-valuenow")).toBe("330");
});

it("each tab has its own width, and a tab without a page has no menu", async () => {
  const { rerender } = render(<All />);
  await choose("Phone");
  rerender(<All at={tab({ id: 2 })} />);
  grow();
  expect(chip()).toBeUndefined();
  rerender(<All at={tab({ page: false, address: "" })} />);
  expect([chip(), page.queryByRole("button", { name: "More for this page" })]).toEqual([undefined, null]);
  rerender(<All />);
  grow();
  expect(chip()).toBe("Phone, 390 wide");
});

it("a page that failed has no width to change and no corner to go to", () => {
  render(<OwnRow api={api} tab={tab({ trouble: { reason: "crashed", instead: true } })} />);
  expect(page.queryByRole("button", { name: "More for this page" })).toBeNull();
});

it("the second of two presses on Stop doesn't load the page again", async () => {
  const { rerender } = render(<OwnRow api={api} tab={tab({ loading: true })} />);
  fireEvent.click(page.getByRole("button", { name: "Stop loading" }));
  rerender(<OwnRow api={api} tab={tab()} />);
  fireEvent.click(page.getByRole("button", { name: "Load again" }));
  expect(did.mock.calls).toEqual([[{ do: "stop", tab: 1 }]]);
  const now = performance.now();
  vi.spyOn(performance, "now").mockReturnValue(now + 600);
  fireEvent.click(page.getByRole("button", { name: "Load again" }));
  expect(did.mock.calls.at(-1)).toEqual([{ do: "reload", tab: 1 }]);
});

it("a press on Stop just as the page got ready doesn't load it again", () => {
  const { rerender } = render(<OwnRow api={api} tab={tab({ loading: true })} />);
  rerender(<OwnRow api={api} tab={tab()} />);
  did.mockClear();
  fireEvent.click(page.getByRole("button", { name: "Load again" }));
  expect(did).not.toHaveBeenCalled();
  const now = performance.now();
  vi.spyOn(performance, "now").mockReturnValue(now + 301);
  fireEvent.click(page.getByRole("button", { name: "Load again" }));
  expect(did.mock.calls).toEqual([[{ do: "reload", tab: 1 }]]);
});

describe("Find, Zoom and Open in my own browser (D314)", () => {
  const more = async (): Promise<void> => act(async () => void fireEvent.click(page.getByRole("button", { name: "More for this page" })));
  const press = (name: string | RegExp): boolean => fireEvent.click(page.getByRole("button", { name }));

  it("Find opens from the menu, says which one of how many, and Esc gives the page the keyboard", async () => {
    const { rerender } = render(<OwnRow api={api} tab={tab()} />);
    await more();
    press(/^Find in this page/);
    expect(page.queryByTestId("page-menu")).toBeNull();
    const field = page.getByRole<HTMLInputElement>("textbox", { name: "Find in this page" });
    expect(document.activeElement).toBe(field);
    did.mockClear();
    fireEvent.change(field, { target: { value: "table" } });
    expect(did).toHaveBeenLastCalledWith({ do: "find", tab: 1, words: "table" });
    // Asked for again, its words are there to be typed over.
    field.setSelectionRange(2, 2);
    act(() => commandRegistry.list().find(({ id }) => id === "browser.find")?.run());
    expect([field.selectionStart, field.selectionEnd]).toEqual([0, 5]);
    rerender(<OwnRow api={api} tab={tab({ found: { at: 2, of: 1_300 } })} />);
    expect(page.getByTestId("find-field").textContent).toBe("2 of 1,300");
    fireEvent.keyDown(field, { key: "Enter" });
    expect(did).toHaveBeenLastCalledWith({ do: "find", tab: 1, words: "table", way: "next" });
    fireEvent.keyDown(field, { key: "Enter", shiftKey: true });
    expect(did).toHaveBeenLastCalledWith({ do: "find", tab: 1, words: "table", way: "back" });
    rerender(<OwnRow api={api} tab={tab({ found: { at: 0, of: 0 } })} />);
    expect(page.getByTestId("find-field").textContent).toBe("Not found");
    expect((page.getByRole("button", { name: "The next one" }) as HTMLButtonElement).disabled).toBe(true);
    did.mockClear();
    // The next page is searched for the same.
    rerender(<OwnRow api={api} tab={tab({ address: "https://harbourbooks.example/next" })} />);
    expect(did.mock.calls).toEqual([[{ do: "find", tab: 1, words: "table" }]]);
    did.mockClear();
    fireEvent.keyDown(field, { key: "Escape" });
    expect(did.mock.calls[0]).toEqual([{ do: "find-end", tab: 1, back: true }]);
    expect(page.queryByTestId("find-field")).toBeNull();
  });

  it("another tab has no Find open, and none comes back with the first", async () => {
    const { rerender } = render(<OwnRow api={api} tab={tab()} />);
    await more();
    press(/^Find in this page/);
    rerender(<OwnRow api={api} tab={tab({ id: 2 })} />);
    expect(page.queryByTestId("find-field")).toBeNull();
    expect(did).toHaveBeenLastCalledWith({ do: "find-end", tab: 1 });
    rerender(<OwnRow api={api} tab={tab()} />);
    expect(page.queryByTestId("find-field")).toBeNull();
  });

  it("the menu shows the page's size and changes it, and opens the address elsewhere", async () => {
    render(<OwnRow api={api} tab={tab({ zoom: 125 })} />);
    await more();
    press("Larger");
    press("Smaller");
    press("125%, back to 100%");
    press("Open in my own browser");
    expect(did.mock.calls).toEqual([...["in", "out", "reset"].map((way) => [{ do: "zoom", tab: 1, way }]), [{ do: "outside", tab: 1, address: "https://harbourbooks.example/" }]]);
    expect(page.queryByTestId("page-menu")).toBeNull();
  });

  it("a page that goes on while the menu is open isn't opened elsewhere by the press that was meant for the last one", async () => {
    const { rerender } = render(<OwnRow api={api} tab={tab()} />);
    await more();
    rerender(<OwnRow api={api} tab={tab({ address: "https://elsewhere.example/" })} />);
    did.mockClear();
    press("Open in my own browser");
    expect(did).not.toHaveBeenCalled();
    expect(page.getByTestId("page-menu").textContent).toContain("The page has moved on.");
    await more();
    await more();
    press("Open in my own browser");
    expect(did.mock.calls).toEqual([[{ do: "outside", tab: 1, address: "https://elsewhere.example/" }]]);
  });
});
