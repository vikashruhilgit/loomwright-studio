// @vitest-environment jsdom
// The key beside the address, the list it opens, and the sidebar's line (D325).
import { act as acts, cleanup, fireEvent, render, screen as page, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { KeptTabsAction, KeptTabsAnswer, KeptTabsLock, KeptTabsState, OwnTab, OwnTabsState, StudioBridge } from "../../api/contract";
import { fakeBridge, ok } from "../../store/fake-bridge";
import { menubarActions } from "../menubar/MenubarHost";
import { sinceWhen } from "./SignIns";
import { BrowserScreen, Row, shownParts } from "./index";
import { TabList } from "./TabList";

const tab = (id: number, address: string, more: Partial<OwnTab> = {}): OwnTab => ({ id, address, title: `Tab ${id}`, loading: false, page: true, back: false, forward: false, trouble: null, ...more });
const NEWS = tab(1, "https://morningnews.example/today");
const FERN = tab(2, "https://fernhill.example/", { kept: true });
const NEW = tab(1, "", { page: false });
const site = (name: string, tabs: readonly number[] = [], saved = true) => ({ name, since: "2026-12-01T10:00:00.000Z", saved, tabs });
const OPEN: KeptTabsState = { ready: true, saved: true, locked: false, waiting: 0, sites: [site("fernhill.example", [2]), site("oldmill.example"), site("breadclub.example")] };
const LOCKED: KeptTabsState = { ready: true, saved: true, locked: true, waiting: 0, sites: [] };
const NOTHING: KeptTabsState = { ...LOCKED, saved: false };

let api: StudioBridge;
let fake: ReturnType<typeof fakeBridge>;
let kept: KeptTabsState;
let did: KeptTabsAction[];
let answer: (action: KeptTabsAction) => KeptTabsAnswer | Promise<KeptTabsAnswer>;
let tell: (state: Omit<OwnTabsState, "keyboard">) => void;
let changed: (now?: KeptTabsLock) => void;
const toasts = () => vi.mocked(menubarActions.toast).mock.calls.map(([item]) => item.title);
beforeEach(() => {
  did = [];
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
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  for (const { id } of menubarActions.getSnapshot().toasts) menubarActions.dismiss(id);
});

const settle = () => acts(async () => void (await new Promise((done) => setTimeout(done, 0))));
const aSecond = () => acts(async () => void (await new Promise((done) => setTimeout(done, 1_050))));
async function draw(open: OwnTab, state: KeptTabsState = OPEN, tabs: readonly OwnTab[] = open.id === 2 ? [NEWS, open] : [open, FERN]) {
  kept = state;
  render(
    <>
      <TabList api={api} />
      <Row api={api} />
      <BrowserScreen api={api} shown={shownParts(api)} />
    </>,
  );
  acts(() => tell({ tabs, open: open.id }));
  await settle();
}
const key = () => page.getByRole("button", { name: /^Sign-ins(, locked)?$/ });
const box = () => page.getByTestId("sign-ins");
const said = () => box().textContent ?? "";
const button = (name: string | RegExp) => within(box()).getByRole<HTMLButtonElement>("button", { name });
const press = async (name: string | RegExp) => {
  fireEvent.click(button(name));
  await settle();
};
async function look(open: OwnTab, state?: KeptTabsState, tabs?: readonly OwnTab[]) {
  await draw(open, state, tabs);
  fireEvent.click(key());
  await settle();
}
/** An answer that comes when the test says so. */
function later() {
  let done = (_: KeptTabsAnswer): void => undefined;
  answer = () => new Promise((resolve) => (done = resolve));
  return async (said: KeptTabsAnswer): Promise<void> => {
    await acts(async () => done(said));
    await settle();
  };
}

describe("the key", () => {
  it("stands right after the address, with a lock while they are locked, also in a new tab", async () => {
    for (const [open, state, name] of [[NEWS, OPEN, "Sign-ins"], [NEW, LOCKED, "Sign-ins, locked"], [FERN, OPEN, "Sign-ins"]] as const) {
      await draw(open, state);
      acts(() => changed());
      await settle();
      expect([key().getAttribute("aria-label"), key().querySelector(".key-lock") !== null, key().previousElementSibling?.className]).toEqual([name, state === LOCKED, "own-address"]);
      cleanup();
    }
  });
  it("is there on every page of a site, without a lock while nothing is saved, but not in a new tab, nor where this is off", async () => {
    await look(NEWS, NOTHING);
    expect([key().getAttribute("aria-label"), key().querySelector(".key-lock"), document.querySelector(".tab-locked")]).toEqual(["Sign-ins", null, null]);
    expect([said().includes("Forgotten when you quit Studio"), said().includes("Unlock"), said().includes("Lock now")]).toEqual([true, false, false]);
    cleanup();
    await draw(NEW, NOTHING);
    expect(document.querySelectorAll(".key-button, .tab-locked")).toHaveLength(0);
    cleanup();
    delete api.keptTabs;
    await draw(NEWS);
    expect(document.querySelectorAll(".key-button, .tab-locked")).toHaveLength(0);
  });
  it("offers nothing for a page from this computer (D329)", async () => {
    const DEV = tab(1, "http://localhost:5173/", { local: true });
    await draw(DEV, NOTHING);
    expect(document.querySelectorAll(".key-button")).toHaveLength(0);
    kept = OPEN;
    acts(() => changed());
    await settle();
    fireEvent.click(key());
    await settle();
    expect(said()).not.toContain("localhost");
    expect(within(box()).queryByRole("button", { name: /^Stay signed in/ })).toBeNull();
  });
  it("is there for a site that is kept but not saved", async () => {
    await look(FERN, { ...OPEN, saved: false, sites: [site("fernhill.example", [2], false), site("oldmill.example", [], false)] });
    expect(within(box()).getByText("Open now, not saved")).toBeTruthy();
    expect(within(box()).getByText("Not saved")).toBeTruthy();
  });
  it("opens and closes: pressed again, with Escape, beside it, and with another tab, also when the owner comes back", async () => {
    await look(NEWS);
    expect(document.activeElement).toBe(box());
    fireEvent.keyDown(box(), { key: "Escape" });
    expect([page.queryByTestId("sign-ins"), document.activeElement]).toEqual([null, key()]);
    const closes = [() => fireEvent.click(key()), () => fireEvent.pointerDown(document.body), () => (acts(() => tell({ tabs: [NEWS, FERN], open: 2 })), acts(() => tell({ tabs: [NEWS, FERN], open: 1 })))];
    for (const close of closes) {
      fireEvent.click(key());
      expect(box()).toBeTruthy();
      close();
      expect(page.queryByTestId("sign-ins")).toBeNull();
    }
  });
});

describe("locked", () => {
  it("says so, without a name or a number, and the finger brings the list", async () => {
    await look(NEW, { ...LOCKED, waiting: 2 });
    expect(said()).toBe("Sign-ins are lockedYour finger shows the sites.UnlockWright can't see theseSign out of everything…");
    answer = () => ((kept = OPEN), { ok: true });
    await press("Unlock");
    expect([did, said().includes("oldmill.example")]).toEqual([[{ do: "unlock" }], true]);
    // It stands where "Unlock" was: the second of two presses isn't for it.
    expect(button("Lock now").disabled).toBe(true);
    await aSecond();
    await press("Lock now");
    expect(did.at(-1)).toEqual({ do: "lock" });
  });
  it("a lock takes the names away before anybody has asked again", async () => {
    await look(NEWS);
    (api.keptTabs as { get: unknown }).get = () => new Promise(() => undefined);
    acts(() => changed({ locked: true, waiting: 1 }));
    expect([said().includes("fernhill.example"), said().includes("Sign-ins are locked")]).toEqual([false, true]);
  });
  it("also while a press on a name is under way", async () => {
    await look(NEWS);
    const done = later();
    await press("Sign out of oldmill.example");
    kept = LOCKED;
    acts(() => changed());
    expect(said()).not.toContain("oldmill.example");
    await done({ ok: false, why: "failed" });
    expect(toasts()).toEqual(["You are still signed in to a site."]);
    expect(page.queryByText(/Signed out of/)).toBeNull();
  });
  it("an unlock pressed here and in the sidebar is asked and answered once", async () => {
    await look(NEWS, LOCKED);
    const done = later();
    await press("Unlock");
    fireEvent.click(page.getByRole("button", { name: "Sign-ins, locked. Unlock" }));
    await done({ ok: false, why: "failed" });
    expect([did, toasts(), within(box()).getByRole("alert").textContent]).toEqual([[{ do: "unlock" }], [], "Your sign-ins are still locked. Your sign-ins couldn't be opened. Try again."]);
  });
  it("a finger taken away says nothing", async () => {
    await look(NEWS, LOCKED);
    answer = () => ({ ok: false, why: "cancelled" });
    await press("Unlock");
    expect([within(box()).queryByRole("alert"), toasts()]).toEqual([null, []]);
  });
});

describe("the list", () => {
  it("has every site with how it is, and what can be done", async () => {
    await look(NEWS);
    expect(within(box()).getAllByRole("listitem").map((row) => row.textContent)).toEqual(["Ffernhill.exampleOpen nowGo to tabSign out", expect.stringMatching(/^Ooldmill\.exampleSince .+OpenSign out$/), expect.stringMatching(/^Bbreadclub/)]);
    await press("Go to the tab of fernhill.example");
    await press("Open oldmill.example");
    expect(did).toEqual([{ do: "open", name: "fernhill.example" }, { do: "open", name: "oldmill.example" }]);
  });
  it("has no way to the tab the owner is at", async () => {
    await look(FERN);
    expect([within(box()).queryByRole("button", { name: /fernhill/ })?.textContent, within(box()).queryByRole("button", { name: /^Go to/ })]).toEqual(["Sign out", null]);
  });
  it("signs out of a site that has no tab, says so, and the next name waits until it is read", async () => {
    await look(NEWS);
    answer = () => ((kept = { ...OPEN, sites: OPEN.sites.filter(({ name }) => name !== "oldmill.example") }), { ok: true });
    await press("Sign out of oldmill.example");
    expect([did, said().includes("oldmill.example"), document.activeElement]).toEqual([[{ do: "sign-out", name: "oldmill.example" }], false, box()]);
    expect(page.getByText("Signed out of oldmill.example").getAttribute("role")).toBe("status");
    // It stands where the other one was.
    expect([button("Sign out of breadclub.example").disabled, button("Open breadclub.example").disabled]).toEqual([true, true]);
    fireEvent.click(button("Sign out of breadclub.example"));
    await aSecond();
    expect([button("Sign out of breadclub.example").disabled, did.length]).toEqual([false, 1]);
  });
  it("says at once that tabs close, whichever are open, so that no line comes and goes above the rows", async () => {
    await look(NEWS, { ...OPEN, sites: [site("oldmill.example")] }, [NEWS]);
    expect(said()).toContain("Signing out of a site closes its tabs, and those that were on it before. Save what you typed first.");
    acts(() => tell({ tabs: [NEWS, tab(3, "https://post.oldmill.example/")], open: 1 }));
    expect(button("Sign out of oldmill.example").disabled).toBe(false);
  });
  it("whatever the page in front and its other tabs do, no row moves, waits or goes until the owner asks to see it", async () => {
    await look(NEWS, OPEN, [NEWS]);
    const rows = () => within(box()).getAllByRole("listitem").map((row) => row.textContent);
    const [first, before] = [box().querySelector(".sign-ins-here")?.textContent, rows()];
    const ways: readonly (readonly OwnTab[])[] = [
      [{ ...NEWS, through: true }],
      [NEWS, tab(3, "https://post.morningnews.example/")],
      [NEWS, tab(3, "https://morningnews.example/two")],
      [{ ...NEWS, address: "https://b.morningnews.example/" }],
      [{ ...NEWS, page: false }],
      [{ ...NEWS, address: "https://oldmill.example/" }],
    ];
    for (const tabs of ways) {
      acts(() => tell({ tabs, open: 1 }));
      const part = box().querySelector<HTMLElement>(".sign-ins-here");
      expect([part?.textContent, part?.style.height !== "", rows()]).toEqual(["This page has changed. Show it", true, before]);
      // Also when it changes back: what stood there may be drawn otherwise by now.
      acts(() => tell({ tabs: [NEWS], open: 1 }));
      expect([box().querySelector(".sign-ins-here")?.textContent, rows(), button("Sign out of oldmill.example").disabled]).toEqual(["This page has changed. Show it", before, true]);
      await press("Show it");
      expect(box().querySelector(".sign-ins-here")?.textContent).toBe(first);
      await aSecond();
    }
    acts(() => tell({ tabs: ways[0] as readonly OwnTab[], open: 1 }));
    await press("Show it");
    expect([said().includes("such as Google"), document.activeElement, button("Sign out of oldmill.example").disabled, button("Stay signed in to morningnews.example").disabled]).toEqual([true, box(), true, true]);
  }, 20_000);
  it("a page can't keep the rows' buttons waiting by changing on and on, also where Studio never asks", async () => {
    await look(NEWS, { ...OPEN, never: ["morningnews.example"] }, [NEWS]);
    vi.useFakeTimers();
    const off: boolean[] = [];
    for (let n = 0; n < 12; n += 1) {
      const other = n % 2 === 0;
      kept = { ...OPEN, never: other ? [] : ["morningnews.example"] };
      await acts(async () => void (tell({ tabs: [other ? { ...NEWS, address: "https://b.morningnews.example/" } : NEWS], open: 1 }), await vi.advanceTimersByTimeAsync(700)));
      off.push(button("Sign out of oldmill.example").disabled);
    }
    expect(off.slice(2)).toEqual(Array.from({ length: 10 }, () => false));
  });
  it("the page's part keeps its height through the question about everything, and the keyboard stays in the box", async () => {
    vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(() => new DOMRect(0, 0, 388, 91));
    await look(NEWS, OPEN, [NEWS]);
    button("Stay signed in to morningnews.example").focus();
    await press("Sign out of everything…");
    acts(() => tell({ tabs: [{ ...NEWS, address: "https://b.morningnews.example/" }], open: 1 }));
    await press("Cancel");
    expect(box().querySelector<HTMLElement>(".sign-ins-here")?.style.height).toBe("91px");
    await press("Show it");
    await aSecond();
    button("Stay signed in to b.morningnews.example").focus();
    acts(() => tell({ tabs: [NEWS], open: 1 }));
    expect(document.activeElement).toBe(box());
  });
  it("a page that comes only now is offered below the list", async () => {
    await look(FERN);
    acts(() => tell({ tabs: [NEWS, { ...tab(2, "https://elsewhere.example/") }], open: 2 }));
    expect([box().querySelector(".sign-ins-here"), box().querySelector("ul")?.nextElementSibling?.textContent]).toEqual([null, "This page has changed. Show it"]);
    await press("Show it");
    expect(button("Stay signed in to elsewhere.example").disabled).toBe(true);
  });
  it("shows no other site as the one that is being kept", async () => {
    const ASKS = { ...NEWS, offer: "morningnews.example" };
    const BANK = tab(3, "https://bank.example/");
    await draw(ASKS, OPEN, [ASKS, BANK]);
    await aSecond();
    later();
    fireEvent.click(within(page.getByTestId("stay-offer")).getByRole("button", { name: "Stay signed in" }));
    acts(() => tell({ tabs: [ASKS, BANK], open: 3 }));
    fireEvent.click(key());
    await settle();
    expect([did.length, button("Stay signed in to bank.example").getAttribute("aria-busy"), button("Stay signed in to bank.example").disabled]).toEqual([1, null, true]);
  });
  it("the second click of a double click presses nothing", async () => {
    await look(NEWS);
    fireEvent.click(button("Sign out of oldmill.example"), { detail: 2 });
    await settle();
    expect(did).toEqual([]);
  });
  it("asks one question at a time however often a tab changes sides, and one more after it", async () => {
    await look(NEWS);
    const answers: (() => void)[] = [];
    (api.keptTabs as { get: unknown }).get = () => new Promise((done) => answers.push(() => done(OPEN)));
    for (let n = 0; n < 9; n += 1) acts(() => tell({ tabs: [NEWS, tab(3, `https://s${n}.example/`)], open: 1 }));
    expect(answers).toHaveLength(1);
    await acts(async () => answers[0]?.());
    await settle();
    expect(answers).toHaveLength(2);
  });
  it("closes when the keyboard goes elsewhere", async () => {
    await look(NEWS);
    acts(() => page.getByRole("textbox", { name: "Address or search" }).focus());
    expect(page.queryByTestId("sign-ins")).toBeNull();
  });
  it("a page can't move the keyboard by opening an empty window, nor by taking the key away", async () => {
    await draw(NEWS, NOTHING, [NEWS]);
    const address = page.getByRole<HTMLInputElement>("textbox", { name: "Address or search" });
    address.blur();
    const EMPTY = { ...tab(3, ""), page: false, empty: true as const };
    acts(() => tell({ tabs: [NEWS, EMPTY], open: 3 }));
    expect([document.querySelector(".key-button"), document.activeElement]).toEqual([null, document.body]);
    acts(() => tell({ tabs: [NEWS], open: 1 }));
    // The owner is at the key, or in its box, of the one tab: the other is another tab.
    for (const open of [false, true]) {
      key().focus();
      if (open) fireEvent.click(key());
      await settle();
      acts(() => tell({ tabs: [NEWS, EMPTY], open: 3 }));
      expect(document.activeElement).toBe(document.body);
      acts(() => tell({ tabs: [NEWS], open: 1 }));
    }
  });
  it("what a page changes doesn't bring the keyboard to the box while the owner is in the page", async () => {
    await look(NEWS, OPEN, [NEWS]);
    box().blur();
    vi.spyOn(document, "hasFocus").mockReturnValue(false);
    acts(() => tell({ tabs: [{ ...NEWS, through: true }], open: 1 }));
    expect([said().includes("This page has changed"), document.activeElement]).toEqual([true, document.body]);
  });
  it("closes with the last one, and the keyboard goes to the address", async () => {
    await look(NEW, { ...OPEN, sites: [site("oldmill.example")] });
    answer = () => ((kept = { ...NOTHING, locked: false }), { ok: true });
    await press("Sign out of oldmill.example");
    expect([page.queryByTestId("sign-ins"), document.querySelector(".key-button"), document.activeElement]).toEqual([null, null, page.getByRole("textbox", { name: "Address or search" })]);
    expect(page.getByText("Signed out of oldmill.example")).toBeTruthy();
  });
  it("doesn't say that the owner is signed out when something may be left, nor again after a lock", async () => {
    await look(NEWS);
    answer = () => ({ ok: true, left: true });
    await press("Sign out of oldmill.example");
    expect([page.queryByText("Signed out of oldmill.example"), within(box()).getByRole("alert").textContent?.includes("may still be signed in")]).toEqual([null, true]);
    await aSecond();
    answer = () => ((kept = { ...OPEN, sites: OPEN.sites.filter(({ name }) => name !== "oldmill.example") }), { ok: true });
    await press("Sign out of oldmill.example");
    expect(page.getByText("Signed out of oldmill.example")).toBeTruthy();
    kept = LOCKED;
    acts(() => changed());
    kept = OPEN;
    acts(() => changed());
    await settle();
    expect(page.queryByText("Signed out of oldmill.example")).toBeNull();
  });
  it("names the site in what went wrong", async () => {
    await look(NEWS);
    answer = () => ({ ok: false, why: "failed" });
    await press("Sign out of oldmill.example");
    expect(within(box()).getByRole("alert").textContent).toContain("You are still signed in to oldmill.example.");
    expect(page.queryByText(/Signed out of/)).toBeNull();
    await aSecond();
    answer = () => ({ ok: false, why: "no-room" });
    await press("Open oldmill.example");
    expect(within(box()).getByRole("alert").textContent).toBe("oldmill.example didn't open. Studio keeps up to 30 tabs open. Close one first.");
  });
  it("what came of it is said in a message when the list is closed, and without the name once they are locked", async () => {
    await look(NEWS);
    const done = later();
    await press("Open oldmill.example");
    fireEvent.pointerDown(document.body);
    await done({ ok: false, why: "no-room" });
    expect(toasts()).toEqual(["oldmill.example didn't open."]);
    cleanup();
    kept = LOCKED;
    changed();
    expect(menubarActions.getSnapshot().toasts.map(({ title }) => title)).toEqual(["The site didn't open."]);
  });
  it("isn't said in the eye's pop-up, nor the other way round", async () => {
    await look(NEWS);
    const done = later();
    await press("Open oldmill.example");
    fireEvent.pointerDown(document.body);
    fireEvent.click(page.getByRole("button", { name: /^Your page/ }));
    await settle();
    expect(page.getByTestId("eye-popup").textContent).toContain("still working on what you pressed before");
    await done({ ok: false, why: "no-room" });
    expect([within(page.getByTestId("eye-popup")).queryByRole("alert"), toasts()]).toEqual([null, ["oldmill.example didn't open."]]);
  });
  it("locks at once while another press waits", async () => {
    await look(NEWS);
    later();
    await press("Sign out of oldmill.example");
    expect([button("Sign out of breadclub.example").disabled, button("Lock now").disabled]).toEqual([true, false]);
    await press("Lock now");
    expect(did.map((one) => one.do)).toEqual(["sign-out", "lock"]);
  });
});

describe("signing out of everything", () => {
  it("asks first, also while they are locked, and Cancel goes back", async () => {
    await look(NEWS, LOCKED);
    await press("Sign out of everything…");
    expect(said()).toContain("All your tabs close, and what Wright is reading stops.");
    await press("Cancel");
    expect([did, said().includes("Sign-ins are locked")]).toEqual([[], true]);
    await press("Sign out of everything…");
    await press("Sign out of everything");
    expect([did, page.queryByTestId("sign-ins")]).toEqual([[{ do: "sign-out-of-everything" }], null]);
  });
  it("stops what Wright is reading first, also a task the window hasn't heard of", async () => {
    const order: string[] = [];
    await look(NEWS);
    fake.route("GET /browser/tasks", () => ok({ running: 7, tasks: [] }));
    fake.route("POST /browser/tasks/:id/stop", () => (order.push("stop"), ok({ stopped: true })));
    answer = (action) => (order.push(action.do), { ok: false, why: "failed" });
    await press("Sign out of everything…");
    await press("Sign out of everything");
    await settle();
    expect([order, toasts()]).toEqual([["stop", "sign-out-of-everything"], ["Studio couldn't sign you out of everything."]]);
  });
  it("goes ahead of a press that waits for a finger, and that one says nothing more", async () => {
    await look(NEWS, LOCKED);
    const done = later();
    await press("Unlock");
    answer = () => ({ ok: true });
    await press("Sign out of everything…");
    await press("Sign out of everything");
    await settle();
    expect(did.map((one) => one.do)).toEqual(["unlock", "sign-out-of-everything"]);
    await done({ ok: false, why: "failed" });
    expect(toasts()).toEqual([]);
  });
  it("isn't lost while Wright's reading is being stopped", async () => {
    await look(NEWS);
    let stopped = (): void => undefined;
    fake.route("GET /browser/tasks", () => new Promise((resolve) => (stopped = () => resolve(ok({ running: null, tasks: [] })))));
    await press("Sign out of everything…");
    await press("Sign out of everything");
    fireEvent.pointerDown(document.body);
    fireEvent.click(key());
    expect([within(box()).queryByRole("listitem"), box().getAttribute("aria-busy")]).toEqual([null, "true"]);
    await acts(async () => stopped());
    await settle();
    expect(did).toEqual([{ do: "sign-out-of-everything" }]);
  });
});

describe("a row with little room", () => {
  /** What watches the address, and how wide that is. */
  async function drawAt(wide: () => number, open: OwnTab, state: KeptTabsState) {
    let look = (): void => undefined;
    vi.stubGlobal("ResizeObserver", class {
      constructor(private readonly tell: () => void) {}
      observe(el: Element) {
        if (el.className === "own-address") (look = this.tell), this.tell();
      }
      disconnect() {}
    });
    const rect = Element.prototype.getBoundingClientRect;
    vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
      return this.className === "own-address" ? new DOMRect(0, 0, wide(), 28) : rect.call(this);
    });
    await draw(open, state);
    return () => acts(() => look());
  }
  it("has the key's line in the menu instead, and it comes back only with room to spare", async () => {
    let wide = 219;
    const again = await drawAt(() => wide, NEWS, LOCKED);
    expect(document.querySelector(".key-button")).toBeNull();
    const more = page.getByRole("button", { name: "More for this page" });
    fireEvent.click(more);
    fireEvent.click(within(page.getByTestId("page-menu")).getByRole("button", { name: "Sign-ins Locked" }));
    expect([page.queryByTestId("page-menu"), document.activeElement]).toEqual([null, box()]);
    fireEvent.keyDown(box(), { key: "Escape" });
    expect(document.activeElement).toBe(more);
    for (const [now, there] of [[259, false], [260, true], [220, true], [219, false]] as const) {
      wide = now;
      again();
      expect(document.querySelector(".key-button") !== null, String(now)).toBe(there);
    }
  });
  it("keeps the key where there is no menu", async () => {
    await drawAt(() => 100, NEW, LOCKED);
    expect(key()).toBeTruthy();
  });
});

describe("the sidebar", () => {
  it("offers to unlock whenever something is saved and locked, also after a restart, when no tab waits", async () => {
    await draw(NEWS, LOCKED);
    const line = () => page.queryByRole("button", { name: "Sign-ins, locked. Unlock" });
    expect(line()?.textContent).toBe("Sign-insUnlock");
    fireEvent.click(line() as HTMLElement);
    expect(did).toEqual([{ do: "unlock" }]);
    for (const [state, there] of [[OPEN, false], [NOTHING, false], [{ ...NOTHING, waiting: 1 }, true]] as const) {
      kept = state;
      acts(() => changed());
      await settle();
      expect(line() !== null).toBe(there);
    }
  });
});

it("says since when in plain words", () => {
  const now = new Date(2026, 11, 29, 15, 0);
  const since = (...at: [number, number, number, number, number]) => sinceWhen(new Date(...at).toISOString(), now);
  expect([since(2026, 11, 29, 14, 5), since(2026, 11, 28, 23, 0), since(2026, 11, 23, 1, 0), since(2026, 11, 22, 23, 0), since(2027, 0, 1, 0, 0), sinceWhen("x", now)]).toEqual(["Since 14:05", "Since Monday", "Since Wednesday", "Since 22 Dec", "Since 1 Jan", ""]);
});
