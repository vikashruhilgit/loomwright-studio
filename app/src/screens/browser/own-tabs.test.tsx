// @vitest-environment jsdom
// The owner's own tabs in the window (D263): the list, the row, the page's box, and what is said when there is no page.
import { act as acts, cleanup, fireEvent, render, screen as page, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { OWN_TAB_REASONS } from "../../api/contract";
import type { OwnTab, OwnTabsState, StudioBridge } from "../../api/contract";
import { commandRegistry } from "../../commands/registry";
import { fakeBridge, ok } from "../../store/fake-bridge";
import type { FakeBridge } from "../../store/fake-bridge";
import { coverOf } from "./OwnPage";
import { shownAddress, tabName, troubleText } from "./own-tabs";
import { BrowserScreen, Row, shownParts } from "./index";
import { TabList } from "./TabList";

const tab = (id: number, fields: Partial<OwnTab> = {}): OwnTab => ({ id, address: "", title: "", loading: false, page: false, back: false, forward: false, trouble: null, ...fields });
const BOATS = tab(1, { address: "https://www.tidewater.example/news", title: "Winter sailings", page: true, back: true });

let fake: FakeBridge;
let api: StudioBridge;
let did: unknown[];
let places: unknown[];
let tell: (state: Omit<OwnTabsState, "keyboard">) => void;
beforeEach(() => {
  did = [];
  places = [];
  fake = fakeBridge();
  fake.route("GET /browser/tasks", () => ok({ running: null, tasks: [] }));
  fake.route("GET /agents", () => ok({ agents: [{ id: "wright", display_name: "Wright" }] }));
  fake.route("GET /agents/:id/edit", () => ok({ values: { browser: { access: "public" } } }));
  api = fake.bridge;
  api.ownTabs = {
    get: async () => ({ tabs: [], open: null, keyboard: false }),
    act: async (action) => void did.push(action),
    place: async (place, cover) => (places.push([place, cover]), place !== null),
    onState: (listener) => {
      tell = (state) => listener({ keyboard: false, ...state });
      return () => undefined;
    },
  };
  document.elementFromPoint = () => null;
  window.location.hash = "#/browser";
});
afterEach(() => {
  cleanup();
  window.location.hash = "";
  vi.restoreAllMocks();
});

type Given = Omit<OwnTabsState, "keyboard">;
function draw(state?: Given) {
  const drawn = render(
    <>
      <TabList api={api} />
      <Row api={api} />
      <div className="content">
        <BrowserScreen api={api} shown={shownParts(api)} />
      </div>
    </>,
  );
  if (state !== undefined) acts(() => tell(state));
  return drawn;
}
const field = (): HTMLInputElement => page.getByRole("textbox", { name: "Address or search" });

describe("the empty page", () => {
  it("says both ways, each with its button", async () => {
    draw();
    fireEvent.click(within(await page.findByTestId("browser-yourself")).getByRole("button", { name: "New tab" }));
    expect(did).toEqual([{ do: "new" }]);
    expect((await page.findByTestId("browser-idle")).textContent).toContain("Ask Wright to look something up");
    expect(within(page.getByTestId("browser-idle")).getByRole("button")).toBeTruthy();
  });

  it("without the owner's tabs there is only Wright's way, and no New tab anywhere", async () => {
    delete api.ownTabs;
    draw();
    await page.findByTestId("browser-idle");
    expect(page.queryByTestId("browser-yourself")).toBeNull();
    expect(page.queryByText("New tab")).toBeNull();
  });
});

describe("the list", () => {
  it("has Wright first, then the owner's by name, then New tab", () => {
    draw({ tabs: [BOATS, tab(2)], open: 1 });
    const list = page.getByRole("list", { name: "Tabs" });
    expect([...list.querySelectorAll(".tab-entry .nav-text")].map((e) => e.textContent)).toEqual(["Wright", "Winter sailings", "New tab", "New tab"]);
    expect([...list.querySelectorAll('[aria-current="true"]')].map((e) => e.textContent)).toEqual(["WWinter sailings"]);
    fireEvent.click(within(list).getByRole("button", { name: "Wright" }));
    fireEvent.click(within(list).getByRole("button", { name: "Close Winter sailings" }));
    expect(did).toEqual([{ do: "wright" }, { do: "close", tab: 1 }]);
  });

  it("is walked with the arrow keys, and Delete closes", () => {
    draw({ tabs: [BOATS], open: null });
    const [wright, boats, fresh] = [...document.querySelectorAll<HTMLElement>(".tab-entry")];
    wright?.focus();
    fireEvent.keyDown(wright as HTMLElement, { key: "ArrowDown" });
    expect(document.activeElement).toBe(boats);
    fireEvent.keyDown(boats as HTMLElement, { key: "Delete" });
    expect(did).toEqual([{ do: "close", tab: 1 }]);
    expect(document.activeElement).toBe(fresh);
  });

  it("a site's title is text and nothing else", () => {
    const { container } = draw({ tabs: [tab(1, { ...BOATS, title: "<img src=x><b>Hi</b>" })], open: 1 });
    expect(container.querySelector("img[src=x]")).toBeNull();
    expect(page.getByRole("button", { name: "Close <img src=x><b>Hi</b>" })).toBeTruthy();
  });
});

describe("the row", () => {
  it("a new tab is ready to be typed in, and Enter opens the words", async () => {
    draw({ tabs: [tab(1)], open: 1 });
    expect(document.activeElement).toBe(field());
    fireEvent.change(field(), { target: { value: " winter boats " } });
    fireEvent.submit(field());
    expect(did).toEqual([{ do: "open", tab: 1, words: "winter boats" }]);
    await waitFor(() => expect(page.getByTestId("own-new").textContent).toContain("Words go to DuckDuckGo."));
  });

  it("shows where the page is, the whole address once it is pressed, and Escape puts it back", () => {
    draw({ tabs: [BOATS], open: 1 });
    expect(field().value).toBe("www.tidewater.example/news");
    fireEvent.focus(field());
    expect(field().value).toBe("https://www.tidewater.example/news");
    fireEvent.change(field(), { target: { value: "else" } });
    field().focus();
    fireEvent.keyDown(field(), { key: "Escape" });
    fireEvent.blur(field());
    expect(field().value).toBe("www.tidewater.example/news");
    expect(did).toEqual([]);
  });

  it("offers only what the page can do, and Stop while it loads", () => {
    draw({ tabs: [BOATS], open: 1 });
    expect((page.getByRole("button", { name: "Forward" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(page.getByRole("button", { name: "Back" }));
    fireEvent.click(page.getByRole("button", { name: "Load again" }));
    acts(() => tell({ tabs: [{ ...BOATS, loading: true }], open: 1 }));
    fireEvent.click(page.getByRole("button", { name: "Stop loading" }));
    expect(did).toEqual([{ do: "back", tab: 1 }, { do: "reload", tab: 1 }, { do: "stop", tab: 1 }]);
  });

  it("the tab's commands are there only while the owner's tab is open", () => {
    draw({ tabs: [BOATS], open: 1 });
    const ids = (): string[] => commandRegistry.list().map((c) => c.id).filter((id) => id.startsWith("browser."));
    expect(ids().sort()).toEqual(["browser.address", "browser.close-tab", "browser.find", "browser.new-tab", "browser.reload"]);
    acts(() => tell({ tabs: [BOATS], open: null }));
    expect(ids()).toEqual(["browser.new-tab"]);
  });

  it("no address, title or number of tabs goes to the kernel or into the window's address", () => {
    draw({ tabs: [BOATS, tab(2)], open: 1 });
    fireEvent.change(field(), { target: { value: "a private thing" } });
    fireEvent.submit(field());
    expect(JSON.stringify(fake.requests)).not.toMatch(/tidewater|Winter|private thing/);
    expect(`${window.location.href} ${document.title}`).not.toMatch(/tidewater|Winter/);
  });
});

describe("the page's box", () => {
  const rect = (x: number, y: number, width: number, height: number): DOMRect => ({ x, y, width, height, left: x, top: y, right: x + width, bottom: y + height, toJSON: () => ({}) });

  it("tells where it is, that a dialog lies over it, and that it is gone", async () => {
    vi.spyOn(Element.prototype, "getBoundingClientRect").mockReturnValue(rect(240, 40, 700, 600));
    const { unmount } = draw({ tabs: [BOATS], open: 1 });
    await waitFor(() => expect(places.at(-1)).toEqual([{ x: 240, y: 40, width: 700, height: 600 }, "none"]));
    await waitFor(() => expect(page.getByTestId("own-page").dataset["there"]).toBe(""));
    const dialog = document.body.appendChild(document.createElement("div"));
    dialog.setAttribute("aria-modal", "true");
    await waitFor(() => expect(places.at(-1)).toEqual([expect.anything(), "dialog"]));
    dialog.remove();
    await waitFor(() => expect(places.at(-1)).toEqual([expect.anything(), "none"]));
    unmount();
    expect(places.at(-1)).toEqual([null, "none"]);
  });

  it("comes back up beside a message the owner pressed away, but not for a new one or one that says something failed", async () => {
    vi.spyOn(Element.prototype, "getBoundingClientRect").mockReturnValue(rect(240, 40, 700, 600));
    const toast = (state: string): HTMLElement => {
      const stack = document.querySelector(".toast-stack") ?? document.body.appendChild(document.createElement("div"));
      stack.className = "toast-stack";
      const made = stack.appendChild(document.createElement("div"));
      made.className = "toast";
      made.innerHTML = `<span class="status-dot" data-state="${state}"></span>`;
      return made;
    };
    draw({ tabs: [BOATS], open: 1 });
    const cover = (): unknown => (places.at(-1) as unknown[])[1];
    await waitFor(() => expect(cover()).toBe("none"));
    const first = toast("done");
    document.elementFromPoint = () => first;
    await waitFor(() => expect(cover()).toBe("over"));
    fireEvent.wheel(page.getByTestId("own-page"));
    await new Promise((done) => setTimeout(done, 150));
    expect(cover()).toBe("over");
    fireEvent.pointerDown(page.getByTestId("own-page"));
    await waitFor(() => expect(cover()).toBe("none"));
    // Only the message was pressed away, not a menu that opens meanwhile.
    const menu = document.body.appendChild(document.createElement("div"));
    document.elementFromPoint = (x) => (x > 600 ? menu : first);
    await waitFor(() => expect(cover()).toBe("over"));
    menu.remove();
    document.elementFromPoint = () => first;
    await waitFor(() => expect(cover()).toBe("none"));
    const second = toast("failed");
    await waitFor(() => expect(cover()).toBe("over"));
    fireEvent.pointerDown(page.getByTestId("own-page"));
    await new Promise((done) => setTimeout(done, 150));
    expect(cover()).toBe("over");
    document.querySelector(".toast-stack")?.remove();
    // A press with no message there excuses nothing that comes later.
    document.elementFromPoint = () => page.getByTestId("own-page");
    await waitFor(() => expect(cover()).toBe("none"));
    fireEvent.pointerDown(page.getByTestId("own-page"));
    const later = document.body.appendChild(document.createElement("div"));
    document.elementFromPoint = () => later;
    await waitFor(() => expect(cover()).toBe("over"));
    later.remove();
    const palette = document.body.appendChild(document.createElement("div"));
    palette.className = "cp-overlay";
    await waitFor(() => expect(cover()).toBe("dialog"));
    palette.remove();
  });

  it("finds something small that lies over a corner", () => {
    const box = document.body.appendChild(document.createElement("div"));
    const toast = document.body.appendChild(document.createElement("div"));
    document.elementFromPoint = (x, y) => (x > 800 && y > 610 ? toast : box);
    expect(coverOf(box, { x: 240, y: 40, width: 700, height: 600 })).toBe("over");
    document.elementFromPoint = () => box;
    expect(coverOf(box, { x: 240, y: 40, width: 700, height: 600 })).toBe("none");
    box.remove();
    toast.remove();
  });
});

describe("when there is no page", () => {
  it("says why, and tries again", () => {
    draw({ tabs: [tab(1, { address: "https://tidewatr.example/", trouble: { reason: "not-found", instead: true } })], open: 1 });
    const said = page.getByTestId("own-trouble");
    expect(said.textContent).toContain("tidewatr.example");
    expect(page.queryByTestId("own-page")).toBeNull();
    fireEvent.click(within(said).getByRole("button", { name: "Try again" }));
    expect(did).toEqual([{ do: "reload", tab: 1 }]);
  });

  it("a refusal beside a page leaves the page, and OK takes it away", () => {
    draw({ tabs: [{ ...BOATS, trouble: { reason: "download", instead: false } }], open: 1 });
    expect(page.getByTestId("own-page")).toBeTruthy();
    fireEvent.click(within(page.getByTestId("own-note")).getByRole("button", { name: "OK" }));
    expect(did).toEqual([{ do: "dismiss", tab: 1 }]);
  });

  it("a window that was held back says where it leads, and the owner opens it or doesn't", () => {
    draw({ tabs: [{ ...BOATS, trouble: { reason: "window", instead: false, site: "https://harbour-map.example" } }], open: 1 });
    const note = page.getByTestId("own-note");
    expect(note.textContent).toContain("This page wants to open a window. It leads to harbour-map.example");
    fireEvent.click(within(note).getByRole("button", { name: "Open it" }));
    fireEvent.click(within(note).getByRole("button", { name: "Not now" }));
    expect(did).toEqual([{ do: "open-window", tab: 1, site: "https://harbour-map.example" }, { do: "dismiss", tab: 1 }]);
  });

  it("a window without an address is no new tab: it says that it opens, or that Studio doesn't show it", () => {
    const window = tab(2, { empty: true, loading: true });
    draw({ tabs: [BOATS, window], open: 2 });
    expect(page.getByText("Opening…")).toBeTruthy();
    expect(within(page.getByRole("list", { name: "Tabs" })).getByRole("button", { name: "New window" })).toBeTruthy();
    expect(page.queryByTestId("own-new")).toBeNull();
    expect(document.activeElement).not.toBe(field());
    acts(() => tell({ tabs: [BOATS, { ...window, loading: false, trouble: { reason: "empty-window", instead: true } }], open: 2 }));
    expect(page.getByTestId("own-trouble").textContent).toContain("Studio doesn't show this window");
    expect(page.queryByText("Opening…")).toBeNull();
    expect(page.queryByTestId("own-page")).toBeNull();
    expect(within(page.getByTestId("own-trouble")).queryByRole("button")).toBeNull();
  });

  it("a page that tried to open an address of this computer: the line names it and opens nothing", () => {
    draw({ tabs: [{ ...BOATS, trouble: { reason: "local-link", instead: false, site: "localhost:5173" } }], open: 1 });
    expect(page.getByTestId("own-note").textContent).toBe("This page tried to open localhost:5173 on your Mac. Studio doesn't let pages do that. To open it, type the address yourself.OK");
  });

  it("there are words for every reason", () => {
    for (const reason of OWN_TAB_REASONS) expect(troubleText({ reason }).every((words) => words.length > 5)).toBe(true);
  });
});

it("names a tab by its title, else its site", () => {
  expect([BOATS, { ...BOATS, title: "" }, tab(3)].map(tabName)).toEqual(["Winter sailings", "tidewater.example", "New tab"]);
  expect(["https://a.example/", "http://a.example/", "https://a.example/b?c"].map(shownAddress)).toEqual(["a.example", "http://a.example/", "a.example/b?c"]);
  // Whose site it is stands at the end of its name.
  expect(shownAddress(`https://accounts.bank.example.${"a".repeat(60)}.evil.example/in`)).toMatch(/^…a+\.evil\.example\/in$/);
});
