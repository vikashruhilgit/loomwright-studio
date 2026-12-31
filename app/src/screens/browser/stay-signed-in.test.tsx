// @vitest-environment jsdom
// "Stay signed in" (D325): under the key for the page in front, and the question that comes by itself.
import { act as acts, cleanup, fireEvent, render, screen as page, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { KeptTabsAction, KeptTabsAnswer, KeptTabsLock, KeptTabsState, KeptTabsWhy, OwnTab, OwnTabsAction, OwnTabsState, StudioBridge } from "../../api/contract";
import { fakeBridge, ok } from "../../store/fake-bridge";
import { menubarActions } from "../menubar/MenubarHost";
import { BrowserScreen, Row, shownParts } from "./index";
import { TabList } from "./TabList";

const tab = (id: number, address: string, more: Partial<OwnTab> = {}): OwnTab => ({ id, address, title: `Tab ${id}`, loading: false, page: true, back: false, forward: false, trouble: null, ...more });
const NEWS = tab(1, "https://morningnews.example/today");
const FERN = tab(2, "https://fernhill.example/", { kept: true });
const STAY = "Stay signed in to morningnews.example";
const site = (name: string, tabs: readonly number[] = [], saved = true) => ({ name, since: "2026-12-01T10:00:00.000Z", saved, tabs });
const OPEN: KeptTabsState = { ready: true, saved: true, locked: false, waiting: 0, sites: [site("fernhill.example", [2]), site("oldmill.example"), site("breadclub.example")] };
const LOCKED: KeptTabsState = { ready: true, saved: true, locked: true, waiting: 0, sites: [] };
const NOTHING: KeptTabsState = { ...LOCKED, saved: false };

let api: StudioBridge;
let fake: ReturnType<typeof fakeBridge>;
let kept: KeptTabsState;
let did: KeptTabsAction[];
let asked: OwnTabsAction[];
let answer: (action: KeptTabsAction) => KeptTabsAnswer | Promise<KeptTabsAnswer>;
let tell: (state: Omit<OwnTabsState, "keyboard">) => void;
let changed: (now?: KeptTabsLock) => void;
const toasts = () => vi.mocked(menubarActions.toast).mock.calls.map(([item]) => item.title);
beforeEach(() => {
  did = [];
  asked = [];
  answer = () => ({ ok: true });
  fake = fakeBridge();
  vi.spyOn(menubarActions, "toast");
  fake.route("GET /browser/tasks", () => ok({ running: null, tasks: [] }));
  fake.route("GET /agents", () => ok({ agents: [] }));
  api = fake.bridge;
  api.ownTabs = {
    get: async () => ({ tabs: [], open: null, keyboard: false }),
    act: async (action) => void asked.push(action),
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

describe("under the key", () => {
  it("names the site by its address, never by its title, and keeps it", async () => {
    await look({ ...NEWS, title: "Your bank" });
    expect(said()).toMatch(/^Mmorningnews\.exampleForgotten when you quit StudioStay signed inThe page loads once more\.Sign-ins/);
    expect(said()).not.toContain("Your bank");
    await press(STAY);
    expect(did).toEqual([{ do: "keep", tab: 1, host: "morningnews.example" }]);
  });
  it("isn't there for a kept tab, nor on a site that is kept already", async () => {
    for (const open of [FERN, tab(1, "https://shop.oldmill.example/")]) {
      await look(open);
      expect(within(box()).queryByRole("button", { name: /^Stay/ })).toBeNull();
      cleanup();
    }
  });
  it("keeps no other site than the one the owner was shown: another has to be asked for, and read", async () => {
    await look(NEWS);
    vi.useFakeTimers();
    acts(() => tell({ tabs: [{ ...NEWS, address: "https://bank.example/" }, FERN], open: 1 }));
    expect(within(box()).queryByRole("button", { name: /^Stay/ })).toBeNull();
    fireEvent.click(button("Show it"));
    expect(button("Stay signed in to bank.example").disabled).toBe(true);
    acts(() => void vi.advanceTimersByTime(1_000));
    expect([button("Stay signed in to bank.example").disabled, did]).toEqual([false, []]);
  });
  it("warns of what it brings along, each only where it does", async () => {
    const lines = async (open: OwnTab, state: KeptTabsState, ...others: OwnTab[]) => {
      await look(open, state, [open, ...others]);
      const found = [/Your finger is asked first/, /Your tabs of this site load once more/, /Your other tabs of morningnews\.example will be signed out/, /signed in through another site, such as Google/].map((line) => line.test(said()));
      cleanup();
      return found;
    };
    expect(await lines(NEWS, NOTHING)).toEqual([false, false, false, false]);
    expect(await lines(NEWS, LOCKED)).toEqual([true, false, false, false]);
    expect(await lines(NEWS, OPEN, tab(3, "https://www.morningnews.example/x"))).toEqual([false, true, false, false]);
    expect(await lines(NEWS, OPEN, tab(3, "https://post.morningnews.example/"))).toEqual([false, false, true, false]);
    expect(await lines(NEWS, OPEN, { ...tab(3, "https://post.morningnews.example/"), kept: true })).toEqual([false, false, false, false]);
    expect(await lines({ ...NEWS, through: true }, OPEN)).toEqual([false, false, false, true]);
  });
  it("has no button without Touch ID", async () => {
    await look(NEWS, { ...NOTHING, ready: false });
    expect(said()).toContain("Keeping a sign-in needs Touch ID");
    expect(within(box()).queryByRole("button", { name: /^Stay/ })).toBeNull();
  });
  it.each(["not-lasting", "locked", "moved", "already", "failed", "off", "no-finger"] satisfies KeptTabsWhy[])("says why it wasn't kept: %s", async (why) => {
    await look(NEWS);
    answer = () => ({ ok: false, why });
    await press(STAY);
    expect(within(box()).getByText(/(isn't kept|can't be kept|already stay signed in)/).parentElement?.textContent).toContain("morningnews.example");
  });
  it("shows what was pressed until it is done, then the site in the list and what is missing", async () => {
    await look(NEWS);
    const done = later();
    await press(STAY);
    acts(() => tell({ tabs: [{ ...NEWS, kept: true }, FERN], open: 1 }));
    await press(STAY);
    kept = { ...OPEN, sites: [...OPEN.sites, site("morningnews.example", [1], false)] };
    await done({ ok: true, left: true, unsaved: true, also: ["oldmill.example"] });
    expect([did.length, within(box()).queryByRole("button", { name: STAY }), document.activeElement]).toEqual([1, null, box()]);
    expect(said()).toContain("Your sign-in to morningnews.example isn't saved.");
    expect(said()).toContain("may still be signed in to morningnews.example without the lock");
    expect(said()).toContain("You had signed in to oldmill.example through morningnews.example.");
    expect(within(box()).getByText("Open now, not saved")).toBeTruthy();
  });
  it("the first site that is kept doesn't close the box, although the tab moves before the window hears of it", async () => {
    await look(NEWS, NOTHING, [NEWS]);
    const done = later();
    await press(STAY);
    acts(() => tell({ tabs: [{ ...NEWS, kept: true, page: false, loading: true }], open: 1 }));
    expect(box()).toBeTruthy();
    kept = { ...NOTHING, saved: true, locked: false, sites: [site("morningnews.example", [1])] };
    await done({ ok: true });
    expect(within(box()).getByRole("listitem").textContent).toContain("morningnews.example");
  });
  it("what came of it is said in a message when the box is closed, without a name once they are locked", async () => {
    await look(NEWS);
    let done = later();
    await press(STAY);
    fireEvent.pointerDown(document.body);
    await done({ ok: false, why: "not-lasting" });
    expect(toasts()).toEqual(["This sign-in can't be kept."]);
    fireEvent.click(key());
    await settle();
    done = later();
    await press(STAY);
    kept = LOCKED;
    acts(() => changed());
    await done({ ok: true, unsaved: true });
    expect(toasts().at(-1)).toBe("Your sign-in isn't saved.");
  });
  it("says when the list of those sites can't be read, and gives it up at the owner's word", async () => {
    await look(NEWS, { ...OPEN, never: "unreadable" });
    expect(said()).toContain("Studio can't read your list of \"Never\" sites, so it asks nowhere.");
    await press("Forget that list");
    expect(did).toEqual([{ do: "ask-again", tab: 1, host: "morningnews.example" }]);
  });
  it("undoes \"Never for this site\"", async () => {
    await look(NEWS, { ...OPEN, never: ["morningnews.example"] });
    expect(said()).toContain("Studio doesn't ask here after a sign-in.");
    answer = () => ((kept = OPEN), { ok: true });
    await press("Ask again");
    expect([did, said().includes("doesn't ask here")]).toEqual([[{ do: "ask-again", tab: 1, host: "morningnews.example" }], false]);
    cleanup();
    await look(NEWS, { ...OPEN, never: ["bank.example"] });
    expect(said()).not.toContain("doesn't ask here");
  });
  it("says so only while sign-ins are open: the line tells that the owner has an account there", async () => {
    const never = ["morningnews.example"];
    await look(NEWS, { ...OPEN, never });
    // At once with the lock, before the next answer is in.
    const link = api.keptTabs as NonNullable<StudioBridge["keptTabs"]>;
    const slow = vi.spyOn(link, "get").mockReturnValue(new Promise(() => undefined));
    acts(() => changed(LOCKED));
    expect([said().includes("Sign-ins are locked"), said().includes("ask here"), within(box()).queryByRole("button", { name: "Ask again" })]).toEqual([true, false, null]);
    cleanup();
    slow.mockRestore();
    api = { ...api, keptTabs: { ...link } };
    // Nothing is saved, so nothing is locked away.
    await look(NEWS, { ...NOTHING, never });
    expect(button("Ask again").disabled).toBe(false);
  });
});

describe("the question that comes by itself", () => {
  const ASKS = { ...NEWS, offer: "morningnews.example" };
  const offer = () => page.getByTestId("stay-offer");
  const choose = async (name: string) => {
    fireEvent.click(within(offer()).getByRole("button", { name }));
    await settle();
  };
  const NOT_NOW = { do: "not-now", tab: 1 };
  it("asks beside the key, names no other site while locked, and takes no keyboard", async () => {
    const before = document.activeElement;
    await draw(ASKS, LOCKED);
    expect(offer().textContent).toBe("MStay signed in to morningnews.example?Locked on this Mac. Only your finger opens it.The page loads once more. Your finger is asked first.Stay signed inNot nowNever for this site");
    expect([document.activeElement === before, page.getByText(/^Stay signed in to morningnews\.example\? The question/).getAttribute("role")]).toEqual([true, "status"]);
  });
  it("a press just as it comes was meant for the page", async () => {
    await draw(ASKS);
    await choose("Stay signed in");
    await choose("Never for this site");
    fireEvent.pointerDown(document.body);
    fireEvent.wheel(document.body);
    expect([did, asked]).toEqual([[], []]);
    await aSecond();
    await choose("Stay signed in");
    expect([did, asked]).toEqual([[{ do: "keep", tab: 1, host: "morningnews.example" }], [NOT_NOW]]);
  });
  it("waits when what it says of the press has just changed", async () => {
    await draw(ASKS);
    await aSecond();
    acts(() => tell({ tabs: [{ ...ASKS, through: true }], open: 1 }));
    await choose("Stay signed in");
    expect(did).toEqual([]);
    await aSecond();
    await choose("Stay signed in");
    expect(did).toHaveLength(1);
  });
  it("gives the keyboard to the key when it was in the question", async () => {
    await draw(ASKS);
    await aSecond();
    within(offer()).getByRole("button", { name: "Not now" }).focus();
    await choose("Not now");
    expect(document.activeElement).toBe(key());
  });
  it("never for this site", async () => {
    await draw(ASKS);
    await aSecond();
    answer = () => ({ ok: false, why: "failed" });
    await choose("Never for this site");
    expect([did, asked, toasts()]).toEqual([[{ do: "never", tab: 1, host: "morningnews.example" }], [NOT_NOW], ["Studio may ask here again."]]);
  });
  it("goes with Not now, the cross, Escape, and as soon as the owner goes on with the page", async () => {
    const goes = [() => choose("Not now"), () => choose("Close"), () => fireEvent.keyDown(offer(), { key: "Escape" }), () => fireEvent.pointerDown(document.body), () => fireEvent.wheel(document.body), () => fireEvent.click(key())];
    for (const go of goes) {
      asked = [];
      await draw(ASKS);
      await aSecond();
      await go();
      await settle();
      expect(asked).toContainEqual(NOT_NOW);
      cleanup();
    }
    expect(did).toEqual([]);
  }, 15_000);
  it("goes by itself, but not while the owner is at it or Studio works on it", async () => {
    await draw(ASKS);
    vi.useFakeTimers();
    acts(() => tell({ tabs: [{ ...ASKS, address: "https://bank.example/" }], open: 1 }));
    expect(page.queryByTestId("stay-offer")).toBeNull();
    acts(() => tell({ tabs: [ASKS], open: 1 }));
    acts(() => within(offer()).getByRole("button", { name: "Not now" }).focus());
    acts(() => void vi.advanceTimersByTime(60_000));
    expect(asked).toEqual([]);
    acts(() => (document.activeElement as HTMLElement).blur());
    acts(() => void vi.advanceTimersByTime(10_000));
    expect(asked).toEqual([NOT_NOW]);
  });
  it("isn't there where this is off, nor for a page that isn't there", async () => {
    await draw({ ...ASKS, page: false });
    expect(page.queryByTestId("stay-offer")).toBeNull();
    cleanup();
    delete api.keptTabs;
    await draw(ASKS);
    expect(page.queryByTestId("stay-offer")).toBeNull();
  });
});
