// @vitest-environment jsdom
// Behind the eye (D283): the states of the approved picture, and what each press asks for. And the locked tabs in the sidebar.
import { act as acts, cleanup, fireEvent, render, screen as page, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { KeptTabsAction, KeptTabsAnswer, KeptTabsLock, KeptTabsState, KeptTabsWhy, OwnTab, OwnTabsState, StudioBridge } from "../../api/contract";
import { fakeBridge, ok } from "../../store/fake-bridge";
import { menubarActions } from "../menubar/MenubarHost";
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
    expect(said()).toContain("If this site signs you in through another one, such as Google, someone at your computer may get back in through it without your finger.");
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
    expect(said()).toContain("may still be signed in to harbourbooks.example without the lock");
    expect(said()).toContain("You had signed in to oldmill.example through harbourbooks.example.");
    await press("Save again");
    expect(did.at(-1)).toEqual({ do: "save", name: "harbourbooks.example" });
  });
});

describe("a kept tab", () => {
  it("has a lock, and can be locked and signed out of", async () => {
    await look(FERN);
    expect(eye().getAttribute("aria-label")).toBe("Your page, in a tab that locks");
    expect(said()).toContain("You stay signed in to fernhill.example");
    const [line, lock] = [within(popup()).getByText("Signing out closes all your tabs of this site, so save what you typed first."), within(popup()).getByRole("button", { name: "Lock now" })];
    expect(line.compareDocumentPosition(lock) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(within(popup()).getByText("open now")).toBeTruthy();
    expect(within(popup()).queryByRole("button", { name: "Open fernhill.example" })).toBeNull();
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
  it("a pop-up that was closed meanwhile shows the work when it opens again, and what came of it is said all the same", async () => {
    await look(BOOKS);
    const done = later();
    await press("I'm signed in");
    fireEvent.pointerDown(document.body);
    fireEvent.click(eye());
    expect(popup().getAttribute("aria-busy")).toBe("true");
    await press("I'm signed in");
    fireEvent.pointerDown(document.body);
    await done({ ok: false, why: "not-lasting" });
    expect(did).toHaveLength(1);
    expect(toasts()).toEqual(["This sign-in can't be kept."]);
    fireEvent.click(eye());
    expect(said()).toContain("Signed in on this page?");
  });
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
  it("signing out of everything goes ahead of a press that waits for a finger, and that one says nothing more", async () => {
    await look(BOOKS);
    const done = later();
    await press("I'm signed in");
    answer = () => ({ ok: true });
    await press("Sign out of everything…");
    await press("Sign out of everything");
    await settle();
    expect(did.map((one) => one.do)).toEqual(["keep", "sign-out-of-everything"]);
    await done({ ok: false, why: "locked" });
    expect(toasts()).toEqual([]);
  });
  it("signing out of everything isn't lost while Wright's reading is being stopped", async () => {
    await look(BOOKS);
    let stopped = (): void => undefined;
    fake.route("GET /browser/tasks", () => new Promise((resolve) => (stopped = () => resolve(ok({ running: null, tasks: [] })))));
    await press("Sign out of everything…");
    await press("Sign out of everything");
    fireEvent.pointerDown(document.body);
    fireEvent.click(eye());
    expect(within(popup()).queryByRole("button", { name: "I'm signed in" })).toBeNull();
    await acts(async () => stopped());
    await settle();
    expect(did).toEqual([{ do: "sign-out-of-everything" }]);
  });
  it("locks at once while another tab waits for a finger, and says why the rest waits", async () => {
    await look(BOOKS);
    later();
    await press("I'm signed in");
    acts(() => tell({ tabs: [BOOKS, FERN], open: 2 }));
    fireEvent.click(eye());
    await settle();
    expect(said()).toContain("still working on what you pressed before");
    expect(within(popup()).getByRole<HTMLButtonElement>("button", { name: "Sign out" }).disabled).toBe(true);
    await acts(async () => void (await new Promise((done) => setTimeout(done, 1_050))));
    await press("Lock now");
    expect(did.map((one) => one.do)).toEqual(["keep", "lock"]);
  });
  it("what came of it is said in a message when the page is elsewhere by then, before or after the answer", async () => {
    const away = () => acts(() => tell({ tabs: [{ ...BOOKS, address: "https://bank.example/" }], open: 1 }));
    await look(BOOKS);
    const done = later();
    await press("I'm signed in");
    away();
    await done({ ok: false, why: "moved" });
    expect(toasts()).toEqual(["Your sign-in to harbourbooks.example isn't kept."]);
    acts(() => tell({ tabs: [BOOKS], open: 1 }));
    await acts(async () => void (await new Promise((after) => setTimeout(after, 1_050))));
    const again = later();
    await press("I'm signed in");
    await again({ ok: false, why: "moved" });
    expect(toasts()).toHaveLength(1);
    away();
    expect(toasts()).toHaveLength(2);
  });
  it("a sign-in that is kept but not saved is said when the pop-up is closed", async () => {
    await look(BOOKS);
    const done = later();
    await press("I'm signed in");
    fireEvent.pointerDown(document.body);
    await done({ ok: true, unsaved: true });
    expect(toasts()).toEqual(["Your sign-in to harbourbooks.example isn't saved."]);
  });
  it("a lock takes the names out of the messages too, and while another screen is open", async () => {
    await look(BOOKS);
    const done = later();
    await press("Open fernhill.example");
    fireEvent.pointerDown(document.body);
    await done({ ok: false, why: "no-room" });
    cleanup();
    kept = LOCKED;
    changed();
    expect(menubarActions.getSnapshot().toasts.map(({ title }) => title)).toEqual(["The site didn't open."]);
    (api.keptTabs as { get: unknown }).get = () => new Promise(() => undefined);
    await look(BOOKS, LOCKED);
    expect(said()).not.toContain("fernhill.example");
  });
  it("what is missing is said while the kept page still loads", async () => {
    await look(BOOKS);
    const done = later();
    await press("I'm signed in");
    acts(() => tell({ tabs: [{ ...BOOKS, kept: true, page: false }], open: 1 }));
    await done({ ok: true, left: true });
    expect(said()).toContain("may still be signed in to harbourbooks.example");
  });
  it("not saved is said when a lock is about to close the tab", async () => {
    await look(BOOKS);
    const done = later();
    await press("I'm signed in");
    kept = LOCKED;
    changed();
    await done({ ok: true, unsaved: true });
    expect(toasts()).toEqual(["Your sign-in isn't saved."]);
  });
  it("isn't said again when the eye closes the pop-up, by mouse or keyboard", async () => {
    await look(BOOKS);
    answer = () => ({ ok: false, why: "failed" });
    await press("I'm signed in");
    fireEvent.click(eye());
    expect([page.queryByTestId("eye-popup"), toasts()]).toEqual([null, []]);
  });
  it("an unlock pressed twice is asked and answered once", async () => {
    await look(BOOKS, LOCKED);
    const done = later();
    await press("Unlock");
    fireEvent.click(page.getByRole("button", { name: /locked tab/ }));
    await done({ ok: false, why: "failed" });
    expect([did, toasts()]).toEqual([[{ do: "unlock" }], []]);
    expect(within(popup()).getByRole("alert")).toBeTruthy();
  });
  it("a lock takes the names away before anybody has asked again", async () => {
    await look(BOOKS);
    (api.keptTabs as { get: unknown }).get = () => new Promise(() => undefined);
    acts(() => changed({ locked: true, waiting: 1 }));
    expect(said()).not.toContain("fernhill.example");
    expect(page.getByText("1 locked tab")).toBeTruthy();
  });
  it("what was said about one site isn't said about the next", async () => {
    await look(BOOKS, NOTHING);
    for (const why of ["failed", "not-lasting"] as const) {
      acts(() => tell({ tabs: [BOOKS], open: 1 }));
      await acts(async () => void (await new Promise((done) => setTimeout(done, 1_050))));
      answer = () => ({ ok: false, why });
      await press("I'm signed in");
      acts(() => tell({ tabs: [{ ...BOOKS, address: "https://bank.example/" }], open: 1 }));
      expect(said()).toContain("signed in to bank.example");
      expect(within(popup()).queryByRole("alert")).toBeNull();
    }
  });
  it("another site's name has to be read before signing out of it, and after the question too", async () => {
    await look(FERN, { ...OPEN, sites: [site("fernhill.example", [2]), site("oldmill.example")] });
    vi.useFakeTimers();
    kept = { ...OPEN, sites: [site("fernhill.example"), site("oldmill.example", [2])] };
    await acts(async () => void (tell({ tabs: [BOOKS, { ...FERN, address: "https://oldmill.example/" }], open: 2 }), await vi.advanceTimersByTimeAsync(0)));
    const out = () => within(popup()).getByRole<HTMLButtonElement>("button", { name: "Sign out" });
    expect([said().includes("You stay signed in to oldmill.example"), out().disabled]).toEqual([true, true]);
    fireEvent.click(within(popup()).getByRole("button", { name: "Sign out of everything…" }));
    fireEvent.click(within(popup()).getByRole("button", { name: "Cancel" }));
    expect(out().disabled).toBe(true);
    await acts(async () => void (await vi.advanceTimersByTimeAsync(1_000)));
    expect(out().disabled).toBe(false);
  });
  it("Escape still closes it after a press that worked", async () => {
    await look(BOOKS);
    const done = later();
    within(popup()).getByRole("button", { name: "I'm signed in" }).focus();
    await press("I'm signed in");
    acts(() => tell({ tabs: [{ ...BOOKS, kept: true }, FERN], open: 1 }));
    kept = { ...OPEN, sites: [...OPEN.sites, site("harbourbooks.example", [1])] };
    await done({ ok: true });
    expect(document.activeElement).toBe(popup());
  });
  it("says that the site's other addresses are signed out, only while one is open in an ordinary tab", async () => {
    await look(BOOKS);
    const warned = () => said().includes("will be signed out");
    const beside = (...others: OwnTab[]) => {
      acts(() => tell({ tabs: [BOOKS, ...others], open: 1 }));
      return warned();
    };
    expect([
      beside(),
      // The same address goes along, another site and one that is kept already aren't touched.
      beside(tab(3, "https://harbourbooks.example/two"), tab(4, "https://notharbourbooks.example/"), tab(5, "https://post.harbourbooks.example/", { kept: true }), tab(6, "")),
      // One that hasn't loaded, or couldn't, belongs to the site all the same.
      beside(tab(3, "https://post.harbourbooks.example/", { page: false })),
    ]).toEqual([false, false, true]);
    expect(said()).toContain("Your other tabs of harbourbooks.example will be signed out. Save what you typed there first.");
    // Under an ending that many share, the next name is somebody else's.
    acts(() => tell({ tabs: [{ ...BOOKS, address: "https://a.github.io/" }, tab(3, "https://b.github.io/")], open: 1 }));
    expect([said().includes("signed in to a.github.io"), warned()]).toEqual([true, false]);
  });
  it("says that all tabs of the site load again when there are more", async () => {
    await look(BOOKS);
    expect(said()).toContain("The page loads once more");
    acts(() => tell({ tabs: [BOOKS, tab(3, "https://post.harbourbooks.example/")], open: 1 }));
    // Another name under the same ending stays where it is.
    expect(said()).toContain("The page loads once more");
    acts(() => tell({ tabs: [BOOKS, tab(3, "https://www.harbourbooks.example/two")], open: 1 }));
    expect(said()).toContain("Your tabs of this site load once more, so send what you typed first.");
  });
});

describe("signing out of everything", () => {
  it("stops what Wright is reading first, also a task the window hasn't heard of", async () => {
    const order: string[] = [];
    await look(BOOKS);
    fake.route("GET /browser/tasks", () => ok({ running: 7, tasks: [] }));
    fake.route("POST /browser/tasks/:id/stop", () => (order.push("stop"), ok({ stopped: true })));
    answer = (action) => (order.push(action.do), { ok: false, why: "failed" });
    await press("Sign out of everything…");
    await press("Sign out of everything");
    await settle();
    expect(order).toEqual(["stop", "sign-out-of-everything"]);
    expect(toasts()).toEqual(["Studio couldn't sign you out of everything."]);
  });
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
