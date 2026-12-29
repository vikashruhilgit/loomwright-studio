// @vitest-environment jsdom
// Behind the eye (D283): the states of the approved picture, and what each press asks for. And the locked tabs in the sidebar.
import { act as acts, cleanup, fireEvent, render, screen as page, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { KeptTabsAction, KeptTabsAnswer, KeptTabsState, KeptTabsWhy, OwnTab, OwnTabsState, StudioBridge } from "../../api/contract";
import { fakeBridge, ok } from "../../store/fake-bridge";
import { sinceWhen } from "./EyePopup";
import { BrowserScreen, Row, shownParts } from "./index";
import { TabList } from "./TabList";

const tab = (id: number, address: string, more: Partial<OwnTab> = {}): OwnTab => ({ id, address, title: `Tab ${id}`, loading: false, page: true, back: false, forward: false, trouble: null, ...more });
const BOOKS = tab(1, "https://www.harbourbooks.example/shelf?x=1", { title: "Your bank" });
const FERN = tab(2, "https://fernhill.example/", { kept: true });
const site = (name: string, tabs: readonly number[] = [], saved = true) => ({ name, since: "2026-12-01T10:00:00.000Z", saved, tabs });
const OPEN: KeptTabsState = { ready: true, saved: true, locked: false, waiting: 0, sites: [site("fernhill.example", [2]), site("oldmill.example")] };
const LOCKED: KeptTabsState = { ready: true, saved: true, locked: true, waiting: 2, sites: [] };
const NOTHING: KeptTabsState = { ready: true, saved: false, locked: true, waiting: 0, sites: [] };

let api: StudioBridge;
let kept: KeptTabsState;
let did: KeptTabsAction[];
let answer: (action: KeptTabsAction) => KeptTabsAnswer | Promise<KeptTabsAnswer>;
let tell: (state: Omit<OwnTabsState, "keyboard">) => void;
let changed: () => void;
beforeEach(() => {
  did = [];
  kept = OPEN;
  answer = () => ({ ok: true });
  const fake = fakeBridge();
  fake.route("GET /browser/tasks", () => ok({ running: null, tasks: [] }));
  fake.route("GET /agents", () => ok({ agents: [] }));
  api = fake.bridge;
  api.ownTabs = {
    get: async () => ({ tabs: [], open: null, keyboard: false }),
    act: async () => undefined,
    place: async () => true,
    onState: (listener) => ((tell = (state) => listener({ keyboard: false, ...state })), () => undefined),
  };
  api.keptTabs = {
    get: async () => kept,
    act: async (action) => (did.push(action), answer(action)),
    onChange: (listener) => ((changed = listener), () => undefined),
  };
  document.elementFromPoint = () => null;
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const settle = () => acts(async () => void (await new Promise((done) => setTimeout(done, 0))));
async function draw(open: OwnTab, state: KeptTabsState = OPEN) {
  kept = state;
  render(
    <>
      <TabList api={api} />
      <Row api={api} />
      <BrowserScreen api={api} shown={shownParts(api)} />
    </>,
  );
  acts(() => tell({ tabs: [BOOKS, FERN].map((one) => (one.id === open.id ? open : one)), open: open.id }));
  await settle();
}
const eye = () => page.getByRole("button", { name: /^Your page/ });
const popup = () => page.getByTestId("eye-popup");
const said = () => popup().textContent ?? "";
const press = async (name: string | RegExp) => {
  fireEvent.click(within(popup()).getByRole("button", { name }));
  await settle();
};
async function look(open: OwnTab, state?: KeptTabsState) {
  await draw(open, state);
  fireEvent.click(eye());
  await settle();
}

describe("the eye", () => {
  it("is only a sign where this is off", async () => {
    delete api.keptTabs;
    await draw(BOOKS);
    expect(page.queryByRole("button", { name: /^Your page/ })).toBeNull();
    expect(document.querySelectorAll(".eye-button, .tab-locked")).toHaveLength(0);
  });
  it("opens and closes: pressed again, with Escape, beside it, and with another tab", async () => {
    await look(BOOKS);
    expect(document.activeElement).toBe(popup());
    fireEvent.keyDown(popup(), { key: "Escape" });
    expect([page.queryByTestId("eye-popup"), document.activeElement]).toEqual([null, eye()]);
    const closes = [() => fireEvent.click(eye()), () => fireEvent.pointerDown(document.body), () => acts(() => tell({ tabs: [BOOKS, FERN], open: 2 }))];
    for (const close of closes) {
      fireEvent.click(eye());
      expect(popup()).toBeTruthy();
      close();
      expect(page.queryByTestId("eye-popup")).toBeNull();
    }
  });
  it("in a new tab has only the list", async () => {
    await look(tab(1, "", { page: false }));
    expect(said()).not.toContain("Signed in on this page?");
    expect(said()).toContain("oldmill.example");
  });
});

describe("an ordinary tab", () => {
  it("names the site by its address, never by its title, and keeps it", async () => {
    await look(BOOKS);
    expect(said()).toContain("Studio can keep you signed in to harbourbooks.example, locked with your finger.");
    expect(said()).not.toContain("Your bank");
    expect(said()).not.toContain("Asks for your finger first");
    await press("I'm signed in");
    await press("Open oldmill.example");
    expect(did).toEqual([{ do: "keep", tab: 1, host: "harbourbooks.example" }, { do: "open", name: "oldmill.example" }]);
  });
  it("waits with the button until the owner has seen another site's name", async () => {
    await look(BOOKS);
    vi.useFakeTimers();
    const button = () => within(popup()).getByRole<HTMLButtonElement>("button", { name: "I'm signed in" });
    acts(() => tell({ tabs: [{ ...BOOKS, address: "https://oldmill.example/" }, FERN], open: 1 }));
    expect([button().disabled, said().includes("signed in to oldmill.example")]).toEqual([true, true]);
    fireEvent.click(button());
    acts(() => void vi.advanceTimersByTime(1_000));
    expect([button().disabled, did]).toEqual([false, []]);
  });
  it("says so when it asks for the finger first, and that they are locked, without a name", async () => {
    await look(BOOKS, LOCKED);
    expect(said()).toContain("Asks for your finger first, because your other sign-ins are locked.");
    expect(said()).toContain("Kept sign-insLocked");
    answer = () => ({ ok: false, why: "cancelled" });
    await press("Unlock");
    expect([did, within(popup()).queryByRole("alert")]).toEqual([[{ do: "unlock" }], null]);
  });
  it("has no list where nothing is kept, and no button without Touch ID", async () => {
    await look(BOOKS, { ...NOTHING, ready: false });
    expect(said()).toContain("Keeping a sign-in needs Touch ID");
    expect(within(popup()).queryAllByRole("button")).toEqual([]);
  });
  it("says that a site's sign-in can't be kept", async () => {
    await look(BOOKS, NOTHING);
    answer = () => ({ ok: false, why: "not-lasting" });
    await press("I'm signed in");
    expect(said()).toContain("This sign-in can't be kept");
    expect(said()).toContain("harbourbooks.example ends it when its page closes.");
    await press("OK");
    expect(page.queryByTestId("eye-popup")).toBeNull();
  });
  it.each(["locked", "moved", "already", "failed", "off", "no-finger"] satisfies KeptTabsWhy[])("says why it wasn't kept: %s", async (why) => {
    await look(BOOKS);
    answer = () => ({ ok: false, why });
    await press("I'm signed in");
    expect(within(popup()).getByRole("alert").textContent?.length).toBeGreaterThan(20);
  });
  it("keeps showing what was pressed until it is done, then what is missing", async () => {
    await look(BOOKS);
    let done = (_: KeptTabsAnswer): void => undefined;
    answer = () => new Promise((resolve) => (done = resolve));
    await press("I'm signed in");
    acts(() => tell({ tabs: [{ ...BOOKS, kept: true }, FERN], open: 1 }));
    expect(said()).toContain("Signed in on this page?");
    await press("I'm signed in");
    kept = { ...OPEN, sites: [...OPEN.sites, site("harbourbooks.example", [1], false)] };
    await acts(async () => done({ ok: true, left: true, also: ["oldmill.example"] }));
    await settle();
    expect(did).toHaveLength(1);
    expect(said()).toContain("You're signed in, but it isn't saved");
    expect(said()).toContain("may still be signed in there without the lock");
    expect(said()).toContain("You had signed in to oldmill.example through this site.");
    await press("Save again");
    expect(did.at(-1)).toEqual({ do: "save", name: "harbourbooks.example" });
  });
});

describe("a kept tab", () => {
  it("has a lock, and can be locked and signed out of", async () => {
    await look(FERN);
    expect(eye().getAttribute("aria-label")).toBe("Your page, and you stay signed in");
    expect(said()).toContain("You stay signed in to fernhill.example");
    expect(within(popup()).getByText("open now")).toBeTruthy();
    expect(within(popup()).queryByRole("button", { name: "Open fernhill.example" })).toBeNull();
    await press("Lock now");
    answer = () => ({ ok: false, why: "failed" });
    await press("Sign out");
    expect(did).toEqual([{ do: "lock" }, { do: "sign-out", name: "fernhill.example" }]);
    expect(within(popup()).getByRole("alert").textContent).toContain("You are still signed in");
  });
  it("on a site that isn't one of them says nothing about that one", async () => {
    await look({ ...FERN, address: "https://elsewhere.example/" }, { ...OPEN, sites: [site("fernhill.example")] });
    expect(said()).not.toContain("elsewhere.example");
    expect(within(popup()).queryByRole("button", { name: "Sign out" })).toBeNull();
  });
});

describe("signing out of everything", () => {
  it("asks first, and Cancel goes back", async () => {
    await look(BOOKS, LOCKED);
    await press("Sign out of everything…");
    expect(said()).toContain("All your tabs close, and what Wright is reading stops.");
    await press("Cancel");
    expect([did, said().includes("Signed in on this page?")]).toEqual([[], true]);
    await press("Sign out of everything…");
    await press("Sign out of everything");
    expect([did, page.queryByTestId("eye-popup")]).toEqual([[{ do: "sign-out-of-everything" }], null]);
  });
});

describe("the sidebar", () => {
  it("shows how many tabs are locked, and unlocks them", async () => {
    await draw(BOOKS, LOCKED);
    fireEvent.click(page.getByRole("button", { name: /^2 locked tabs/ }));
    expect(did).toEqual([{ do: "unlock" }]);
    kept = OPEN;
    acts(() => changed());
    await settle();
    expect(page.queryByText("2 locked tabs")).toBeNull();
    kept = { ...LOCKED, waiting: 1 };
    acts(() => changed());
    await settle();
    expect(page.getByText("1 locked tab")).toBeTruthy();
  });
});

it("says since when in plain words", () => {
  const now = new Date(2026, 11, 29, 15, 0);
  const since = (...at: [number, number, number, number, number]) => sinceWhen(new Date(...at).toISOString(), now);
  expect([since(2026, 11, 29, 14, 5), since(2026, 11, 28, 23, 0), since(2026, 11, 23, 1, 0), since(2026, 11, 22, 23, 0), since(2027, 0, 1, 0, 0), sinceWhen("x", now)]).toEqual(["since 14:05", "since Monday", "since Wednesday", "since 22 Dec", "since 1 Jan", ""]);
});
