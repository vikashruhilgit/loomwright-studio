// @vitest-environment jsdom
// Saved passwords in the window (D328): the question after a sign-in, their lines under the key, changing and deleting one.
import { act as acts, cleanup, fireEvent, render, screen as page, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { KeptLogin, KeptTabsAction, KeptTabsAnswer, KeptTabsLock, KeptTabsState, KeptTabsWhy, OwnTab, OwnTabsAction, OwnTabsState, StudioBridge } from "../../api/contract";
import { fakeBridge, ok } from "../../store/fake-bridge";
import { menubarActions } from "../menubar/MenubarHost";
import { plainly } from "./SavedLogin";
import { rowsOf } from "./SignIns";
import { BrowserScreen, Row, shownParts } from "./index";

const tab = (id: number, address: string, more: Partial<OwnTab> = {}): OwnTab => ({ id, address, title: `Tab ${id}`, loading: false, page: true, back: false, forward: false, trouble: null, ...more });
const NEWS = tab(1, "https://morningnews.example/today");
const HARBOUR = tab(2, "https://harbourbooks.example/account", { offer: "harbourbooks.example", login: { site: "https://harbourbooks.example", username: "ada.lind" } });
const site = (name: string, tabs: readonly number[] = []) => ({ name, since: "2026-12-01T10:00:00.000Z", saved: true, tabs });
const login = (n: number, at: string, username: string): KeptLogin => ({ id: String(n).repeat(32), site: at, username });
const ADA = login(1, "https://harbourbooks.example", "ada.lind");
const MIRA = login(2, "https://tidewater.example", "mira@tidewater.example");
const OPEN: KeptTabsState = { ready: true, saved: true, locked: false, waiting: 0, sites: [site("harbourbooks.example"), site("fernhill.example")], logins: [ADA, MIRA] };
const LOCKED: KeptTabsState = { ready: true, saved: true, locked: true, waiting: 0, sites: [] };

let api: StudioBridge;
let kept: KeptTabsState;
let did: KeptTabsAction[];
let asked: OwnTabsAction[];
let answer: (action: KeptTabsAction) => KeptTabsAnswer | Promise<KeptTabsAnswer>;
let tell: (state: Omit<OwnTabsState, "keyboard">) => void;
let changed: (now?: KeptTabsLock) => void;
const toasts = () => vi.mocked(menubarActions.toast).mock.calls.map(([item]) => `${item.title} ${item.body ?? ""}`);
beforeEach(() => {
  did = [];
  asked = [];
  answer = () => ({ ok: true });
  const fake = fakeBridge();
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
  vi.restoreAllMocks();
  for (const { id } of menubarActions.getSnapshot().toasts) menubarActions.dismiss(id);
});
const settle = () => acts(async () => void (await new Promise((done) => setTimeout(done, 0))));
const aSecond = () => acts(async () => void (await new Promise((done) => setTimeout(done, 1_050))));
async function draw(open: OwnTab, state: KeptTabsState) {
  kept = state;
  render(
    <>
      <Row api={api} />
      <BrowserScreen api={api} shown={shownParts(api)} />
    </>,
  );
  acts(() => tell({ tabs: [open], open: open.id }));
  await settle();
}
async function look(state: KeptTabsState = OPEN, open = NEWS) {
  await draw(open, state);
  fireEvent.click(page.getByRole("button", { name: /^Sign-ins(, locked)?$/ }));
  await settle();
}
const box = () => page.getByTestId("sign-ins");
const button = (name: string | RegExp, where = box()) => within(where).getByRole<HTMLButtonElement>("button", { name });
const press = async (name: string | RegExp, where?: HTMLElement) => {
  fireEvent.click(button(name, where));
  await settle();
};

describe("the question after a sign-in", () => {
  const offer = () => page.getByTestId("stay-offer");
  const ticks = () => within(offer()).getAllByRole<HTMLInputElement>("checkbox");
  const ask = async (open = HARBOUR, state: KeptTabsState = LOCKED) => {
    await draw(open, state);
    await aSecond();
  };
  it("asks for both at once, both ticked, and does nothing before the press", async () => {
    await ask();
    expect(offer().textContent).toContain("Remember harbourbooks.example?");
    expect(offer().textContent).toContain("ada.lind");
    expect([ticks().map(({ checked }) => checked), did]).toEqual([[true, true], []]);
    await press("Remember", offer());
    expect(did).toEqual([{ do: "remember", tab: 2, host: "harbourbooks.example", stay: true, login: true }]);
    expect(asked).toContainEqual({ do: "not-now", tab: 2 });
  });
  it("names the port where it isn't the usual one, and only where a password is saved for it", async () => {
    const at = { ...HARBOUR, address: "https://harbourbooks.example:8443/account", login: { site: "https://harbourbooks.example:8443", username: "ada.lind" } };
    await ask(at);
    expect(offer().getAttribute("aria-label")).toBe("Remember harbourbooks.example:8443?");
    expect(offer().querySelector("h2")?.textContent).toBe("Remember harbourbooks.example:8443?");
    expect(page.getAllByRole("status").map(({ textContent }) => textContent)).toContain("Remember harbourbooks.example:8443? The question is beside the address.");
    await press("Remember", offer());
    expect(did).toEqual([{ do: "remember", tab: 2, host: "harbourbooks.example", stay: true, login: true }]);
    cleanup();
    const { login: _login, ...plain } = at;
    await ask(plain);
    expect(offer().querySelector("h2")?.textContent).toBe("Stay signed in to harbourbooks.example?");
  });
  it("does only what is ticked, and nothing without a tick", async () => {
    await ask();
    const [stay, password] = ticks();
    fireEvent.click(stay as HTMLInputElement);
    fireEvent.click(password as HTMLInputElement);
    expect(button("Remember", offer()).disabled).toBe(true);
    fireEvent.click(password as HTMLInputElement);
    await press("Remember", offer());
    expect(did).toEqual([{ do: "remember", tab: 2, host: "harbourbooks.example", stay: false, login: true }]);
  });
  it("is about staying signed in alone when no password was read", async () => {
    const { login: _login, ...plain } = HARBOUR;
    await ask(plain);
    expect(within(offer()).queryAllByRole("checkbox")).toHaveLength(0);
    await press("Stay signed in", offer());
    expect(did).toEqual([{ do: "keep", tab: 2, host: "harbourbooks.example" }]);
  });
  it("says where the password was typed when that is another address, and that no username was found", async () => {
    await ask({ ...HARBOUR, login: { site: "https://login.harbourbooks.example", username: "" } });
    expect(offer().textContent).toContain("The password is for login.harbourbooks.example.");
    expect(offer().textContent).toContain("No username");
  });
  it("says it as well when only www or the port differs", async () => {
    for (const site of ["https://www.harbourbooks.example", "https://harbourbooks.example:8443"]) {
      await ask({ ...HARBOUR, login: { site, username: "ada" } });
      expect(offer().textContent).toContain(`The password is for ${site.slice(8)}.`);
      cleanup();
    }
    await ask();
    expect(offer().textContent).not.toContain("The password is for");
  });
  it("Never for this site, and the ways to close it, save nothing", async () => {
    await ask();
    await press("Never for this site", offer());
    expect(did).toEqual([{ do: "never", tab: 2, host: "harbourbooks.example" }]);
    cleanup();
    did = [];
    await ask();
    await press("Not now", offer());
    expect([did, asked.at(-1)]).toEqual([[], { do: "not-now", tab: 2 }]);
  });
  it.each<[KeptTabsAnswer, RegExp | undefined]>([
    [{ ok: true, login: "saved" }, undefined],
    // Locked by then: the site is a kept one now, so it isn't named.
    [{ ok: true, login: "already" }, /^The password isn't saved.*username already/],
    [{ ok: true, also: ["bank.example"], login: "saved" }, /^You stay signed in\. You had signed in to another kept site(?!.*(bank|harbour))/],
    [{ ok: false, why: "refused", login: "refused" }, /Your saved passwords don't open/],
    [{ ok: false, why: "locked", login: "locked" }, /^Nothing was saved for harbourbooks\.example/],
    [{ ok: false, why: "not-lasting", login: "saved" }, /^This sign-in can't be kept(?!.*password)/],
    [{ ok: false, why: "failed", login: "failed" }, /^Your sign-in to harbourbooks\.example isn't kept.*The password for harbourbooks\.example isn't saved/],
    [{ ok: false, why: "failed" }, /^Your sign-in to harbourbooks\.example isn't kept.*The password for harbourbooks\.example isn't saved/],
  ])("says what came of it: %j", async (said, words) => {
    answer = () => said;
    await ask();
    await press("Remember", offer());
    expect(toasts()).toEqual(words === undefined ? [] : [expect.stringMatching(words)]);
  });
});

describe("the list under the key", () => {
  it("has each password under its site, a site with a password alone, and never a password", async () => {
    await look();
    const rows = within(box()).getAllByRole("listitem").map(({ textContent }) => textContent ?? "");
    expect(rows).toHaveLength(3);
    expect(rows[0]).toMatch(/^Hharbourbooks\.example.*ada\.lind ••••••••••ChangeDelete$/);
    expect(rows[1]).toMatch(/^Ffernhill\.example.*no password saved/);
    expect(rows[2]).toMatch(/^Ttidewater\.exampleSigned outOpenmira@tidewater\.example/);
    expect(within(box()).queryByRole("button", { name: /show|add/i })).toBeNull();
    await press("Open tidewater.example");
    expect(did).toEqual([{ do: "open-login", id: MIRA.id }]);
  });
  it("puts one under the site it belongs to, and says for which address it is", () => {
    const rows = rowsOf({ sites: [site("shop.example")], logins: [login(1, "https://login.shop.example", "a"), login(2, "https://bank.example:8443", "b"), login(3, "https://www.bank.example", "c")] });
    expect(rows.map(({ name, kept: is, logins }) => [name, is !== undefined, logins.map(({ username }) => username)])).toEqual([["shop.example", true, ["a"]], ["bank.example", false, ["c"]], ["bank.example:8443", false, ["b"]]]);
  });
  it("tells two addresses of one site apart, in the list and in the question", async () => {
    await look({ ...OPEN, logins: [ADA, login(3, "https://www.harbourbooks.example", "ada.lind")] });
    const text = within(box()).getAllByRole("listitem")[0]?.textContent;
    expect(text).toMatch(/ada\.lind •+harbourbooks\.exampleChange.*ada\.lind •+www\.harbourbooks\.exampleChange/);
    await press("Delete the password of ada.lind at www.harbourbooks.example");
    expect(box().textContent).toContain("Delete this password?ada.lind at www.harbourbooks.example");
  });
  it("writes out a blank that draws nothing, and marks that pile up", () => {
    expect([plainly("ada\u2800"), plainly("e\u0301"), plainly("e\u0301\u0301\u0301"), plainly("No username")]).toEqual(["ada[U+2800]", "e\u0301", "e\u0301\u0301[U+0301]", "No username"]);
  });
  it("asks once, in its place, before it deletes, and Keep goes back", async () => {
    await look();
    await press("Delete the password of ada.lind at harbourbooks.example");
    expect([box().textContent?.includes("Delete this password?ada.lindNo undo. You stay signed in."), did]).toEqual([true, []]);
    expect(document.activeElement).toBe(button("Keep"));
    await press("Keep");
    expect([box().textContent?.includes("Delete this password?"), did]).toEqual([false, []]);
    await aSecond();
    await press("Delete the password of ada.lind at harbourbooks.example");
    const sure = "Delete the password of ada.lind at harbourbooks.example";
    // What stands there now has just come.
    expect(button(sure).disabled).toBe(true);
    await aSecond();
    await press(sure);
    expect(did).toEqual([{ do: "delete-login", id: ADA.id }]);
  });
  it.each([
    ["a site the owner stays signed in to stays, without a password", ADA, "harbourbooks.example", /^Hharbourbooks\.example.*no password saved/],
    ["a site with nothing else goes from the list", MIRA, "tidewater.example", undefined],
  ])("after a password is deleted, %s, and the keyboard stays in the box", async (_what, gone, name, row) => {
    await look();
    const which = `Delete the password of ${gone.username} at ${name}`;
    await press(which);
    await aSecond();
    answer = () => {
      kept = { ...OPEN, logins: [ADA, MIRA].filter(({ id }) => id !== gone.id) };
      return { ok: true };
    };
    button(which).focus();
    await press(which);
    const rows = within(box()).getAllByRole("listitem").map(({ textContent }) => textContent ?? "").filter((text) => text.includes(name));
    expect(rows).toEqual(row === undefined ? [] : [expect.stringMatching(row)]);
    expect(box().textContent).not.toContain("Delete this password?");
    expect(box().contains(document.activeElement)).toBe(true);
    expect(within(box()).getByText("The password is deleted").getAttribute("role")).toBe("status");
  });
  it("after the very last one there is no list, and the box keeps the keyboard", async () => {
    await look({ ...OPEN, sites: [], logins: [MIRA] });
    const which = "Delete the password of mira@tidewater.example at tidewater.example";
    await press(which);
    await aSecond();
    answer = () => {
      kept = { ...OPEN, saved: false, sites: [], logins: [] };
      return { ok: true };
    };
    await press(which);
    expect(within(box()).queryAllByRole("listitem")).toHaveLength(0);
    expect(within(box()).queryByRole("button", { name: "Lock now" })).toBeNull();
    expect(document.activeElement).toBe(box());
  });
  it("shows no name once it is locked, also while one is being changed", async () => {
    await look();
    await press("Change ada.lind at harbourbooks.example");
    acts(() => {
      kept = LOCKED;
      changed();
    });
    expect(page.queryByLabelText("Password")).toBeNull();
    expect(document.body.textContent).not.toMatch(/ada\.lind|tidewater/);
  });
  it.each([["later", "couldn't be opened"], ["older", "are missing"]] as const)("says when it isn't as it should be: %s", async (loginsTrouble, words) => {
    await look({ ...OPEN, logins: [], loginsTrouble });
    expect(box().textContent).toContain(words);
    expect(within(box()).queryByRole("button", { name: "Delete them" })).toBeNull();
  });
  it("gives up a list that can't be opened, after asking", async () => {
    await look({ ...OPEN, logins: [], loginsTrouble: "lost" });
    await press("Delete them");
    expect(did).toEqual([]);
    await aSecond();
    await press("Delete");
    expect(did).toEqual([{ do: "delete-all-logins" }]);
  });
});

describe("changing one", () => {
  const field = (name: string) => within(box()).getByLabelText<HTMLInputElement>(name);
  const type = (name: string, value: string) => fireEvent.change(field(name), { target: { value } });
  const start = async () => {
    await look();
    await press("Change ada.lind at harbourbooks.example");
    await aSecond();
  };
  it("sends a new password once and keeps it nowhere in the window", async () => {
    let done = (_: KeptTabsAnswer): void => undefined;
    answer = () => new Promise((resolve) => (done = resolve));
    await start();
    expect([field("Password").value, field("Password").type, document.activeElement === field("Password"), button("Save").disabled]).toEqual(["", "password", true, true]);
    type("Password", "a-new-one");
    const typed = field("Password");
    await press("Save");
    expect(did).toEqual([{ do: "change-login", id: ADA.id, username: "ada.lind", password: "a-new-one" }]);
    kept = { ...OPEN, logins: [{ ...ADA, id: "9".repeat(32) }, MIRA] };
    await acts(async () => done({ ok: true }));
    await settle();
    expect([within(box()).queryByLabelText("Password"), typed.value, document.documentElement.innerHTML.includes("a-new-one")]).toEqual([null, "", false]);
  });
  it("a new username alone says that the finger is asked, and sends no password", async () => {
    await start();
    type("Username", "ada");
    expect(box().textContent).toContain("Your finger is asked first");
    await press("Save");
    expect(did).toEqual([{ do: "change-login", id: ADA.id, username: "ada" }]);
  });
  it.each<[KeptTabsWhy, string | undefined]>([["already", "has this username"], ["bad-login", "can't save"], ["failed", "Try again"], ["cancelled", undefined]])("stays when it didn't work, and says why: %s", async (why, words) => {
    answer = () => ({ ok: false, why });
    await start();
    type("Password", "a-new-one");
    await press("Save");
    const said = within(box()).queryByRole("alert")?.textContent;
    if (words === undefined) expect(said).toBeUndefined();
    else expect(said).toContain(words);
    expect(field("Password").value).toBe("a-new-one");
  });
  it("Cancel goes back to the list and sends nothing", async () => {
    await start();
    type("Password", "a-new-one");
    await press("Cancel");
    expect([did, within(box()).getAllByRole("listitem").length]).toEqual([[], 3]);
  });
});

it("an odd character in a username is shown by its number, and can't change how the rest reads", async () => {
  const odd = `ada\u202Egpj.\u200B\u3164\u00A0\u{E0041}x`;
  expect([plainly(odd), plainly("Zoë ada+1@post.example"), plainly("")]).toEqual(["ada[U+202E]gpj.[U+200B][U+3164][U+00A0][U+E0041]x", "Zoë ada+1@post.example", "No username"]);
  await look({ ...OPEN, logins: [{ ...ADA, username: odd }] });
  // None of them is anywhere in the box, also not in what is read out.
  expect(box().outerHTML).not.toMatch(/[\u202E\u200B\u3164\u{E0041}]/u);
  expect(within(box()).getAllByText("U+202E")).toHaveLength(1);
});
