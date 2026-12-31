// @vitest-environment jsdom
// "Ask Wright" beside the owner's page (D296): what goes, when nothing can, and what is said after the press.
import { act, cleanup, fireEvent, render, screen as page, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { ApiResult, OwnPageText, OwnTab, OwnTabsBridge, StudioBridge } from "../../api/contract";
import { fakeBridge, ok } from "../../store/fake-bridge";
import type { FakeBridge } from "../../store/fake-bridge";
import { AskWright, addressToSend } from "./AskWright";

const tab = (address: string, more: Partial<OwnTab> = {}): OwnTab => ({ id: 1, address, title: "", loading: false, page: true, back: false, forward: false, trouble: null, ...more });
const refused = (status: number, body: { readonly error: string; readonly message: string }): ApiResult<unknown> => ({ ok: false, status, body });
const SHOP = "https://harbourbooks.example/opening-hours";

let fake: FakeBridge;
let api: StudioBridge;
beforeEach(() => {
  fake = fakeBridge();
  fake.route("GET /browser/tasks", () => ok({ running: null, tasks: [] }));
  fake.route("GET /agents", () => ok({ agents: [{ id: "wright", display_name: "Wright" }] }));
  fake.route("GET /agents/:id/edit", () => ok({ values: { browser: { access: "public" } } }));
  fake.route("POST /browser/ask-wright", () => ok({ task: 7, message: 40 }));
  api = fake.bridge;
  window.location.hash = "#/browser";
});
afterEach(() => {
  cleanup();
  window.location.hash = "";
});

const sent = (): unknown[] => fake.requestsTo("POST /browser/ask-wright").map((r) => r.req.body);
const field = (): HTMLInputElement => page.getByLabelText<HTMLInputElement>("Your question about this page");
const button = (): HTMLButtonElement => page.getByRole<HTMLButtonElement>("button", { name: "Send the address" });
async function open(at: OwnTab = tab(SHOP)) {
  const drawn = render(<AskWright api={api} tab={at} />);
  await act(async () => void fireEvent.click(page.getByRole("button", { name: "Ask Wright" })));
  return drawn;
}

describe("the address that would go", () => {
  it.each([
    [tab(`${SHOP}?token=secret#part`), SHOP],
    [tab("http://harbourbooks.example/"), "http://harbourbooks.example/"],
    [tab("https://harbourbooks.example:8443/a%20b?"), "https://harbourbooks.example:8443/a%20b"],
    [tab(SHOP, { trouble: { reason: "download", instead: false } }), SHOP],
    [tab(SHOP, { kept: true }), undefined],
    [tab(SHOP, { page: false }), undefined],
    [tab(SHOP, { trouble: { reason: "not-found", instead: true } }), undefined],
    [tab("https://me:pw@harbourbooks.example/"), undefined],
    [tab("about:blank"), undefined],
    [tab(""), undefined],
  ])("%j", (at, address) => {
    expect(addressToSend(at)).toBe(address);
    render(<AskWright api={api} tab={at} />);
    expect(page.queryByRole("button", { name: "Ask Wright" }) !== null).toBe(address !== undefined);
  });

  it.each([`https://${"a.".repeat(60)}example/x`, "https://harbourbooks.example/", "http://harbourbooks.example/", `https://harbourbooks.example/reset/${"4f".repeat(200)}`, "https://xn--hrbourbooks-k7a.example/%E2%80%AEa%20b", "https://harbourbooks.example/paid/a@b/https://other.example/"])("shows character for character what goes: %s", async (address) => {
    await open(tab(`${address}?q=1`));
    fireEvent.change(field(), { target: { value: "When?" } });
    const shown = page.getByTestId("ask-address").textContent;
    await act(async () => void fireEvent.click(button()));
    expect(shown).toBe(address);
    expect(sent()).toEqual([{ question: "When?", address: shown, cut: true }]);
  });
});

describe("a page of this computer", () => {
  it("offers its text alone, as Wright's own page can't open the address", async () => {
    api = { ...api, ownTabs: { read: async () => ({ ok: true, site: "localhost", text: "Hello", words: 1, cut: false }) } as unknown as OwnTabsBridge };
    fake.route("POST /browser/read-page", () => ok({ task: 7, message: 40 }));
    await open(tab("http://localhost:5173/", { local: true }));
    expect(page.queryByTestId("ask-address")).toBeNull();
    fireEvent.change(field(), { target: { value: "What is it?" } });
    await act(async () => void fireEvent.click(page.getByRole("button", { name: "Send the text" })));
    expect(sent()).toEqual([]);
    expect(fake.requestsTo("POST /browser/read-page").map((r) => r.req.body)).toEqual([{ question: "What is it?", site: "localhost", text: "Hello", cut: false }]);
  });
  it("sends nothing when its text can't be read", async () => {
    api = { ...api, ownTabs: { read: async () => ({ ok: false, why: "password" }) } as unknown as OwnTabsBridge };
    await open(tab("http://localhost:5173/", { local: true }));
    fireEvent.change(field(), { target: { value: "What is it?" } });
    expect(page.getByRole<HTMLButtonElement>("button", { name: "Send the text" }).disabled).toBe(true);
  });
});

describe("asking", () => {
  it("nothing goes before the press, then the question and the address the owner was shown, once", async () => {
    let answer = (_: unknown): void => undefined;
    fake.route("POST /browser/ask-wright", () => new Promise((resolve) => (answer = resolve as typeof answer)) as never);
    const { rerender } = await open(tab(`${SHOP}?token=77ab`));
    expect(document.activeElement).toBe(field());
    expect(button().disabled).toBe(true);
    expect(document.body.textContent).not.toContain("77ab");
    fireEvent.change(field(), { target: { value: "  When is it open?  " } });
    // The page moves under the owner's eyes: what goes is still what stands there.
    rerender(<AskWright api={api} tab={tab("https://other.example/your-secret")} />);
    expect(page.getByTestId("ask-address").textContent).toBe(SHOP);
    expect(sent()).toEqual([]);
    fireEvent.click(button());
    fireEvent.submit(button().form as HTMLFormElement);
    expect(sent()).toEqual([{ question: "When is it open?", address: SHOP, cut: true }]);
    await act(async () => answer(ok({ task: 7, message: 40 })));
    await waitFor(() => expect(page.getByRole("status").textContent).toBe("Wright opens the address in its own page now. The answer comes in Chat."));
    fireEvent.click(page.getByRole("button", { name: "Open the chat" }));
    expect(window.location.hash).toBe("#/chat?reply=40");
  });

  it.each([["https://videos.example/watch?v=42", true], ["https://app.example/#/item/7", true], [SHOP, false], [`${SHOP}?`, false]])("says beforehand, and tells the kernel, whether a part was left out: %s", async (at, cut) => {
    await open(tab(at));
    expect(page.queryByText(/was left out.*Wright may see a different page/) !== null).toBe(cut);
    fireEvent.change(field(), { target: { value: "How long is it?" } });
    await act(async () => void fireEvent.click(button()));
    expect(sent()).toMatchObject([{ cut }]);
  });

  it("Enter brings the end of a long address into sight first, and sends only then", async () => {
    await open(tab(`https://harbourbooks.example/${"a".repeat(900)}`));
    fireEvent.change(field(), { target: { value: "When?" } });
    const [address, box] = [page.getByTestId("ask-address").closest(".ask-way") as HTMLElement, page.getByTestId("ask-popup")];
    let bottom = 480;
    box.getBoundingClientRect = () => ({ bottom: 440 }) as DOMRect;
    address.getBoundingClientRect = () => ({ bottom }) as DOMRect;
    address.scrollIntoView = () => void (bottom = 440);
    await act(async () => void fireEvent.submit(button().form as HTMLFormElement));
    expect([sent(), bottom]).toEqual([[], 440]);
    // `false`: the key's default, which submits, was held back.
    expect([fireEvent.keyDown(field(), { key: "Enter", repeat: true }), fireEvent.keyDown(field(), { key: "Enter" })]).toEqual([false, true]);
    await act(async () => void fireEvent.submit(button().form as HTMLFormElement));
    expect(sent()).toHaveLength(1);
  });

  it("a refusal is said in place, the question stays, and it can be sent again", async () => {
    fake.route("POST /browser/ask-wright", () => refused(409, { error: "site_not_listed", message: "kernel words" }));
    await open();
    fireEvent.change(field(), { target: { value: "When?" } });
    fireEvent.click(button());
    expect((await page.findByRole("alert")).textContent).toContain("Wright may only open the sites you listed");
    expect(field().value).toBe("When?");
    fake.route("POST /browser/ask-wright", () => refused(409, { error: "machine_busy", message: "This Mac is over the level you set." }));
    fireEvent.click(button());
    await waitFor(() => expect(page.getByRole("alert").textContent).toContain("This Mac is over the level you set."));
    expect(sent()).toHaveLength(2);
  });

  it("says so beforehand while the browser is busy, and when the address is too long", async () => {
    fake.route("GET /browser/tasks", () => ok({ running: 3, tasks: [{ id: 3, agent: "scout", status: "running" }] }));
    await open();
    fireEvent.change(field(), { target: { value: "When?" } });
    await page.findByText("The browser is on another task. It does one at a time.");
    expect(button().disabled).toBe(true);
    fireEvent.submit(button().form as HTMLFormElement);
    cleanup();
    fake.route("GET /browser/tasks", () => ok({ running: null, tasks: [] }));
    await open(tab(`https://harbourbooks.example/${"a".repeat(1_000)}`));
    fireEvent.change(field(), { target: { value: "When?" } });
    expect(page.queryByText("This address is too long to send.")).not.toBeNull();
    expect(button().disabled).toBe(true);
    expect(sent()).toEqual([]);
  });

  it("while Wright may not browse there is only the way to let it", async () => {
    fake.route("GET /agents/:id/edit", () => ok({ values: { browser: { access: "off" } } }));
    await open();
    fireEvent.click(await page.findByRole("button", { name: "Let Wright use it" }));
    expect(window.location.hash).toContain("wright");
    expect(page.queryByRole("button", { name: "Send the address" })).toBeNull();
  });

  it("Escape and × close it and give the button the keyboard; a press beside it closes it; nothing went", async () => {
    await open();
    const ask = page.getByRole("button", { name: "Ask Wright" });
    fireEvent.keyDown(field(), { key: "Escape" });
    expect([page.queryByTestId("ask-popup"), document.activeElement]).toEqual([null, ask]);
    await act(async () => void fireEvent.click(ask));
    fireEvent.click(page.getByRole("button", { name: "Close" }));
    expect(page.queryByTestId("ask-popup")).toBeNull();
    await act(async () => void fireEvent.click(ask));
    fireEvent.pointerDown(document.body);
    expect(page.queryByTestId("ask-popup")).toBeNull();
    expect(sent()).toEqual([]);
  });
});

describe("the text of the page (D299)", () => {
  const TEXT = "Harbour Books\nNew Year's Eve, 9 to 2";
  const READ: OwnPageText = { ok: true, site: "harbourbooks.example", text: TEXT, words: 243, cut: false };
  let reads: unknown[];
  const given = (answer: () => Promise<OwnPageText>): void => {
    reads = [];
    const ownTabs: OwnTabsBridge = { get: async () => ({ tabs: [], open: 1, keyboard: false }), act: async () => undefined, place: async () => true, onState: () => () => undefined, read: (id, address) => (reads.push([id, address]), answer()) };
    api = { ...fake.bridge, ownTabs };
    fake.route("POST /browser/read-page", () => ok({ task: 7, message: 40 }));
  };
  const posted = (): unknown[] => fake.requestsTo("POST /browser/read-page").map((r) => r.req.body);
  const radio = (name: string): HTMLInputElement => page.getByRole<HTMLInputElement>("radio", { name });
  const ADDRESS = "Wright opens this address in its own page, signed out";
  const PAGE = "Let Wright read this page";
  const send = (): HTMLButtonElement => page.getByRole<HTMLButtonElement>("button", { name: "Send the text" });

  it("the address is chosen at first; the text is read once and goes only when the owner picks it and presses, as it was shown", async () => {
    given(async () => READ);
    await open();
    expect(reads).toEqual([[1, SHOP]]);
    expect([radio(ADDRESS).checked, radio(PAGE).checked]).toEqual([true, false]);
    expect(document.body.textContent).toContain("The text of this whole page goes to Claude, about 240 words.");
    expect(page.queryByTestId("ask-text")).toBeNull();
    fireEvent.click(page.getByRole("button", { name: "See the text" }));
    // Looking at it chooses nothing.
    expect(radio(ADDRESS).checked).toBe(true);
    const shown = page.getByTestId("ask-text").textContent;
    expect(shown).toBe(TEXT);
    fireEvent.change(field(), { target: { value: " When is it open? " } });
    fireEvent.click(radio(PAGE));
    expect(page.queryByRole("button", { name: "Send the address" })).toBeNull();
    expect([posted(), sent()]).toEqual([[], []]);
    await act(async () => void fireEvent.click(send()));
    expect(posted()).toEqual([{ question: "When is it open?", site: "harbourbooks.example", text: shown, cut: false }]);
    expect(sent()).toEqual([]);
    expect(page.getByRole("status").textContent).toBe("Wright reads the text now. The answer comes in Chat.");
    expect(reads).toEqual([[1, SHOP]]);
  });

  it("the address still goes alone when the owner leaves it chosen", async () => {
    given(async () => READ);
    await open();
    fireEvent.change(field(), { target: { value: "When?" } });
    await act(async () => void fireEvent.click(button()));
    expect(sent()).toEqual([{ question: "When?", address: SHOP, cut: false }]);
    expect(posted()).toEqual([]);
  });

  it.each([
    ["password", "Not on this page: it has a password field."],
    ["forbidden", "Not on this site: it forbids reading by programs."],
    ["empty", "Not on this page: Studio found no text on it."],
    ["unread", "Not now: Studio couldn't read this page."],
  ] as const)("can't be picked when the answer is %s, and says why", async (why, words) => {
    given(async () => ({ ok: false, why }));
    await open();
    expect(page.getByText(words)).toBeTruthy();
    expect([radio(PAGE).disabled, radio(ADDRESS).checked]).toEqual([true, true]);
    expect(page.queryByRole("button", { name: "See the text" })).toBeNull();
  });

  it("can't be picked while the page is read, nor when the reading fails", async () => {
    let fail = (): void => undefined;
    given(() => new Promise((_, no) => (fail = () => no(new Error("gone")))));
    await open();
    expect(radio(PAGE).disabled).toBe(true);
    await act(async () => fail());
    expect(page.getByText("Not now: Studio couldn't read this page.")).toBeTruthy();
  });

  it("isn't read while Wright may not browse", async () => {
    given(async () => READ);
    fake.route("GET /agents/:id/edit", () => ok({ values: { browser: { access: "off" } } }));
    await open();
    expect(reads).toEqual([]);
  });

  it("goes also from a page whose address is too long to send, and a very long page says that only its beginning goes", async () => {
    given(async () => ({ ...READ, words: 10_412, cut: true }));
    await open(tab(`https://harbourbooks.example/${"a".repeat(1_100)}`));
    expect(document.body.textContent).toContain("Its first 10,400 words or so go to Claude.");
    fireEvent.change(field(), { target: { value: "When?" } });
    expect(button().disabled).toBe(true);
    fireEvent.click(radio(PAGE));
    expect(page.queryByText("This address is too long to send.")).toBeNull();
    await act(async () => void fireEvent.click(send()));
    expect(posted()).toEqual([expect.objectContaining({ cut: true })]);
  });

  it("closing it drops the text, and the next opening reads the page again", async () => {
    given(async () => READ);
    await open();
    fireEvent.click(page.getByRole("button", { name: "See the text" }));
    fireEvent.click(page.getByRole("button", { name: "Close" }));
    expect(document.body.textContent).not.toContain("New Year's Eve");
    await act(async () => void fireEvent.click(page.getByRole("button", { name: "Ask Wright" })));
    expect(reads).toHaveLength(2);
  });

  it("is refused in plain words when it is over the owner's own limit", async () => {
    given(async () => READ);
    fake.route("POST /browser/read-page", () => refused(409, { error: "text_over_limit", message: "x" }));
    await open();
    fireEvent.change(field(), { target: { value: "When?" } });
    fireEvent.click(radio(PAGE));
    await act(async () => void fireEvent.click(send()));
    expect(page.getByRole("alert").textContent).toContain("longer than the tokens you allow");
  });

  it("a refusal keeps the question and the text, and never repeats the text", async () => {
    given(async () => READ);
    fake.route("POST /browser/read-page", () => refused(409, { error: "busy", message: "x" }));
    await open();
    fireEvent.change(field(), { target: { value: "When?" } });
    fireEvent.click(radio(PAGE));
    await act(async () => void fireEvent.click(send()));
    expect(page.getByRole("alert").textContent).toContain("The browser is on another task.");
    expect([field().value, radio(PAGE).checked]).toEqual(["When?", true]);
    expect(page.getByRole("alert").textContent).not.toContain("Harbour");
  });
});
