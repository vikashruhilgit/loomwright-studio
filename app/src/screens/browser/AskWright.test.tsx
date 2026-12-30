// @vitest-environment jsdom
// "Ask Wright" beside the owner's page (D296): what goes, when nothing can, and what is said after the press.
import { act, cleanup, fireEvent, render, screen as page, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { ApiResult, OwnTab, StudioBridge } from "../../api/contract";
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
