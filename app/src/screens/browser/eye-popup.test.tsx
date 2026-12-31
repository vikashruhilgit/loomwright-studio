// @vitest-environment jsdom
// Behind the eye (D283): the states of the approved picture, and what each press asks for. The list of all sites is in `sign-ins.test.tsx`.
import { act as acts, cleanup, fireEvent, render, screen as page, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { KeptTabsAction, KeptTabsAnswer, KeptTabsLock, KeptTabsState, OwnTab, OwnTabsState, StudioBridge } from "../../api/contract";
import { fakeBridge, ok } from "../../store/fake-bridge";
import { menubarActions } from "../menubar/MenubarHost";
import { BrowserScreen, Row, shownParts } from "./index";
import { TabList } from "./TabList";

const tab = (id: number, address: string, more: Partial<OwnTab> = {}): OwnTab => ({ id, address, title: `Tab ${id}`, loading: false, page: true, back: false, forward: false, trouble: null, ...more });
const BOOKS = tab(1, "https://www.harbourbooks.example/shelf?x=1", { title: "Your bank" });
const FERN = tab(2, "https://fernhill.example/", { kept: true });
const site = (name: string, tabs: readonly number[] = [], saved = true) => ({ name, since: "2026-12-01T10:00:00.000Z", saved, tabs });
const OPEN: KeptTabsState = { ready: true, saved: true, locked: false, waiting: 0, sites: [site("fernhill.example", [2]), site("oldmill.example")] };
const LOCKED: KeptTabsState = { ready: true, saved: true, locked: true, waiting: 2, sites: [] };

let api: StudioBridge;
let fake: ReturnType<typeof fakeBridge>;
const toasts = () => vi.mocked(menubarActions.toast).mock.calls.map(([item]) => item.title);
let kept: KeptTabsState;
let did: KeptTabsAction[];
let answer: (action: KeptTabsAction) => KeptTabsAnswer | Promise<KeptTabsAnswer>;
let tell: (state: Omit<OwnTabsState, "keyboard">) => void;
let changed: (now?: KeptTabsLock) => void;
beforeEach(() => {
  did = [];
  kept = OPEN;
  answer = () => ({ ok: true });
  fake = fakeBridge();
  vi.spyOn(menubarActions, "toast");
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
    onChange: (listener) => ((changed = (now = kept) => listener({ locked: now.locked, waiting: now.waiting })), () => undefined),
  };
  document.elementFromPoint = () => null;
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  for (const { id } of menubarActions.getSnapshot().toasts) menubarActions.dismiss(id);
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
  it.each([true, false])("for a page of this computer it says what such a page can do, with nothing to press (kept tabs here: %s)", async (keeps) => {
    if (!keeps) delete api.keptTabs;
    await look(tab(1, "http://localhost:5173/", { local: true }));
    expect(said()).toContain("This page comes from a program on your Mac");
    expect(said()).toContain("Scripts it loads from the web can do whatever the page can.");
    expect(said()).toContain("If another program takes over this address, it opens here too, until you quit Studio.");
    expect(within(popup()).queryAllByRole("button")).toHaveLength(0);
    expect(document.activeElement).toBe(popup());
    fireEvent.keyDown(popup(), { key: "Escape" });
    expect([page.queryByTestId("eye-popup"), document.activeElement]).toEqual([null, eye()]);
    fireEvent.click(eye());
    fireEvent.pointerDown(document.body);
    expect(page.queryByTestId("eye-popup")).toBeNull();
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
  it("is about this page only: no other site, and nothing to press on an ordinary page or in a new tab", async () => {
    await look(BOOKS);
    expect([said(), within(popup()).queryAllByRole("button")]).toEqual(["Your page. Wright can't see it.", []]);
    cleanup();
    await look(FERN);
    expect([said().includes("oldmill.example"), within(popup()).queryByRole("button", { name: /everything/ })]).toEqual([false, null]);
    cleanup();
    await look(tab(1, "", { page: false }), LOCKED);
    expect([said(), within(popup()).queryAllByRole("button")]).toEqual(["Your page. Wright can't see it.", []]);
  });
});

describe("a kept tab", () => {
  it("has a lock, and can be locked and signed out of", async () => {
    await look(FERN);
    expect(eye().getAttribute("aria-label")).toBe("Your page, in a tab that locks");
    expect(said()).toContain("You stay signed in to fernhill.example");
    const [line, lock] = [within(popup()).getByText("Signing out closes all your tabs of this site, so save what you typed first."), within(popup()).getByRole("button", { name: "Lock now" })];
    expect(line.compareDocumentPosition(lock) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    await press("Lock now");
    answer = () => ({ ok: false, why: "failed" });
    await press("Sign out");
    expect(did).toEqual([{ do: "lock" }, { do: "sign-out", name: "fernhill.example" }]);
    expect(within(popup()).getByRole("alert").textContent).toContain("couldn't be changed");
  });
  it("on a site that isn't one of them says nothing about that one", async () => {
    await look({ ...FERN, address: "https://elsewhere.example/" }, { ...OPEN, sites: [site("fernhill.example")] });
    expect(said()).not.toContain("elsewhere.example");
    expect(within(popup()).queryByRole("button", { name: "Sign out" })).toBeNull();
  });
});

describe("when things cross", () => {
  /** An answer that comes when the test says so. */
  function later() {
    let done = (_: KeptTabsAnswer): void => undefined;
    answer = () => new Promise((resolve) => (done = resolve));
    return async (said: KeptTabsAnswer): Promise<void> => {
      await acts(async () => done(said));
      await settle();
    };
  }
  it("a sign-out that may have left something says so, without a name once it is locked", async () => {
    await look(FERN);
    let done = later();
    await press("Sign out");
    await done({ ok: true, left: true });
    expect(said()).toContain("another of your tabs may still be signed in there");
    done = later();
    await press("Sign out");
    kept = LOCKED;
    acts(() => (tell({ tabs: [BOOKS], open: 1 }), changed()));
    await done({ ok: true, left: true });
    expect(toasts()).toEqual(["You may still be signed in to a site."]);
  });
  it("a sign-out that failed is said although the lock has closed the tab", async () => {
    await look(FERN);
    const done = later();
    await press("Sign out");
    kept = LOCKED;
    acts(() => (tell({ tabs: [BOOKS], open: 1 }), changed()));
    await done({ ok: false, why: "failed" });
    expect(toasts()).toEqual(["You are still signed in to a site."]);
  });
  it("another site's name has to be read before signing out of it", async () => {
    await look(FERN, { ...OPEN, sites: [site("fernhill.example", [2]), site("oldmill.example")] });
    vi.useFakeTimers();
    kept = { ...OPEN, sites: [site("fernhill.example"), site("oldmill.example", [2])] };
    await acts(async () => void (tell({ tabs: [BOOKS, { ...FERN, address: "https://oldmill.example/" }], open: 2 }), await vi.advanceTimersByTimeAsync(0)));
    const out = () => within(popup()).getByRole<HTMLButtonElement>("button", { name: "Sign out" });
    expect([said().includes("You stay signed in to oldmill.example"), out().disabled]).toEqual([true, true]);
    await acts(async () => void (await vi.advanceTimersByTimeAsync(1_000)));
    expect(out().disabled).toBe(false);
  });
});
