// @vitest-environment jsdom
// "Fill in" for the page in front (D333), beside the address.
import { act as acts, cleanup, fireEvent, render, screen as page } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { KeptTabsAction, KeptTabsAnswer, KeptTabsLock, KeptTabsState, OwnTab, OwnTabsState, StudioBridge } from "../../api/contract";
import { fakeBridge, ok } from "../../store/fake-bridge";
import { menubarActions } from "../menubar/MenubarHost";
import { Row } from "./index";

const SITE = "https://shop.example";
const SHOP: OwnTab = { id: 1, address: `${SITE}/in`, title: "Shop", loading: false, page: true, back: false, forward: false, trouble: null, fills: SITE, fillsOn: 1 };
const login = (n: string, username: string, site = SITE) => ({ id: n.repeat(32), site, username });
const OPEN: KeptTabsState = { ready: true, saved: true, locked: false, waiting: 0, sites: [], logins: [login("a", "ada.lind"), login("b", "bea\u202E"), login("c", "cleo", "https://www.shop.example")] };
const LOCKED: KeptTabsState = { ready: true, saved: true, locked: true, waiting: 0, sites: [] };
let api: StudioBridge;
let kept: KeptTabsState;
let did: KeptTabsAction[];
let answer: () => KeptTabsAnswer | Promise<KeptTabsAnswer>;
let tell: (state: Omit<OwnTabsState, "keyboard">) => void;
let changed: (now?: KeptTabsLock) => void;
beforeEach(() => {
  did = [];
  answer = () => ({ ok: true });
  const fake = fakeBridge();
  fake.route("GET /browser/tasks", () => ok({ running: null, tasks: [] }));
  api = fake.bridge;
  vi.spyOn(menubarActions, "toast");
  api.ownTabs = { get: async () => ({ tabs: [], open: null, keyboard: false }), act: async () => undefined, place: async () => true, onState: (listener) => ((tell = (state) => listener({ keyboard: false, ...state })), () => undefined) };
  api.keptTabs = { get: async () => kept, act: async (action) => (did.push(action), answer()), onChange: (listener) => ((changed = (now = kept) => listener({ locked: now.locked, waiting: now.waiting })), () => undefined) };
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  for (const { id } of menubarActions.getSnapshot().toasts) menubarActions.dismiss(id);
});
const wait = (ms = 0) => acts(async () => void (await new Promise((done) => setTimeout(done, ms))));
const show = (tab: OwnTab) => acts(() => tell({ tabs: [tab], open: tab.id }));
async function draw(state: KeptTabsState, tab = SHOP): Promise<void> {
  kept = state;
  render(<Row api={api} />);
  show(tab);
  await wait();
}
const line = () => page.queryByTestId("fill-offer");
const press = (name = "Fill in ada.lind") => fireEvent.click(page.getByRole("button", { name }));
const toasts = () => vi.mocked(menubarActions.toast).mock.calls.map(([item]) => `${item.title} ${item.body}`);

it("names each login for this exact address, and hands on the one that was pressed", async () => {
  await draw(OPEN);
  expect(page.getAllByRole("button", { name: /^Fill in/ }).map((one) => one.getAttribute("aria-label"))).toEqual(["Fill in ada.lind", "Fill in bea[U+202E]"]);
  expect(line()?.textContent).toContain("Saved for shop.example");
  // Meant for the page.
  press();
  expect(did).toEqual([]);
  await wait(850);
  // The second half of a double click that was meant for the page.
  fireEvent.click(page.getByRole("button", { name: "Fill in ada.lind" }), { detail: 2 });
  expect(did).toEqual([]);
  press();
  await wait();
  expect(did).toEqual([{ do: "fill-login", tab: 1, id: "a".repeat(32), site: SITE }]);
  // Done, and the page still asks: it has the password now.
  expect([line(), toasts()]).toEqual([null, []]);
});
it.each([["the page asks for none", OPEN, { fills: undefined }], ["they are locked", LOCKED, {}], ["none is for this address", { ...OPEN, logins: [login("c", "cleo", "https://www.shop.example")] }, {}], ["Studio says something in its place", OPEN, { trouble: { reason: "crashed", instead: true } }]] as const)("isn't there while %s", async (_why, state, more) => {
  await draw(state, { ...SHOP, ...more });
  expect(line()).toBeNull();
});
it("goes when the owner goes on, and comes back for the next page that asks, or with the key", async () => {
  await draw(OPEN);
  // Meant for the page.
  fireEvent.pointerDown(document.body);
  expect(line()).not.toBeNull();
  await wait(850);
  fireEvent.pointerDown(document.body);
  expect(line()).toBeNull();
  // Out of sight and back.
  show({ ...SHOP, fills: undefined, fillsOn: undefined });
  show(SHOP);
  expect(line()).toBeNull();
  // The page moved within itself.
  show({ ...SHOP, address: `${SITE}/in#more` });
  expect(line()).toBeNull();
  // Loaded again.
  show({ ...SHOP, fillsOn: 2 });
  expect(line()).not.toBeNull();
  fireEvent.click(page.getByRole("button", { name: "Close" }));
  expect(line()).toBeNull();
  const key = () => page.getByRole("button", { name: "Sign-ins" });
  fireEvent.click(key());
  await wait();
  expect([line(), page.queryByTestId("sign-ins") !== null]).toEqual([null, true]);
  fireEvent.click(key());
  expect(line()).not.toBeNull();
});
it("can be pressed, and goes, however often the page changes its title", async () => {
  await draw(OPEN);
  for (let turn = 0; turn < 5; turn += 1) {
    await wait(200);
    show({ ...SHOP, title: `Shop ${turn}` });
  }
  press();
  await wait();
  expect([did.length, line()]).toEqual([1, null]);
  show({ ...SHOP, fillsOn: 2 });
  for (let turn = 0; turn < 5; turn += 1) {
    await wait(200);
    show({ ...SHOP, fillsOn: 2, title: `Shop ${turn}` });
  }
  expect(line()).not.toBeNull();
  fireEvent.pointerDown(document.body);
  expect(line()).toBeNull();
});
it("comes in place of the list once the owner has unlocked there", async () => {
  await draw(LOCKED, { ...SHOP, fills: undefined, fillsOn: undefined });
  fireEvent.click(page.getByRole("button", { name: "Sign-ins, locked" }));
  await wait(1_050);
  kept = OPEN;
  acts(() => changed());
  await wait();
  expect(page.queryByTestId("sign-ins")).not.toBeNull();
  show(SHOP);
  await wait();
  expect([page.queryByTestId("sign-ins"), line() !== null]).toEqual([null, true]);
});
it("stays for another try, and says why nothing was filled in unless the owner said no", async () => {
  await draw(OPEN);
  await wait(850);
  for (const why of ["cancelled", "moved", "locked", "refused", "failed", "unsure"] as const) {
    answer = () => ({ ok: false, why });
    press();
    await wait();
    expect(line()).not.toBeNull();
  }
  expect(toasts().map((text) => text.slice(0, 40))).toEqual(["Nothing was filled in. The page changed ", "Nothing was filled in. Your sign-ins are", "Nothing was filled in. The saved passwor", "Nothing was filled in. That didn't work.", "Studio can't tell whether it was filled "]);
  expect(toasts().join()).not.toMatch(/shop|ada/);
});
it("goes at once with a lock, also while the finger is asked", async () => {
  await draw(OPEN);
  await wait(850);
  answer = () => new Promise(() => undefined);
  press();
  expect(line()?.getAttribute("aria-busy")).toBe("true");
  fireEvent.pointerDown(document.body);
  expect(line()).not.toBeNull();
  kept = LOCKED;
  acts(() => changed());
  expect(line()).toBeNull();
});
