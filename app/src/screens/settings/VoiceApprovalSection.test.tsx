// Settings, Talk: approving a card by voice. Off until the owner turns it on, on only with a phrase that worked three times.
// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { PhraseHeard, PhraseTry, PhraseWeakness, StudioBridge, VoiceApprovalState } from "../../api/contract";
import { fakeBridge } from "../../store/fake-bridge";
import { VoiceApprovalSection } from "./VoiceApprovalSection";

afterEach(cleanup);
const SET: VoiceApprovalState = { on: false, since: "2026-12-28T10:00:00.000Z", unreadable: false };

async function show(first: VoiceApprovalState = { on: false, since: null, unreadable: false }) {
  let state = first;
  let tell: (t: PhraseTry) => void = () => undefined;
  let end: (how: PhraseHeard) => void = () => undefined;
  const bridge = {
    get: vi.fn(async () => state),
    set: vi.fn(async (on: boolean) => (state = { ...state, on })),
    weakness: vi.fn(async (): Promise<PhraseWeakness | null> => null),
    listen: vi.fn((_text: string | null) => new Promise<PhraseHeard>((done) => void (end = done))),
    cancel: vi.fn(async () => undefined),
    save: vi.fn(async () => (state = { on: true, since: "2026-12-28T10:00:00.000Z", unreadable: false })),
    onTry: (l: (t: PhraseTry) => void) => ((tell = l), () => undefined),
  };
  const api: StudioBridge = { ...fakeBridge().bridge, voiceApproval: bridge };
  const view = render(<VoiceApprovalSection api={api} active />);
  const toggle = await screen.findByRole("switch");
  return { bridge, toggle, view, api, tell: (t: PhraseTry) => act(() => tell(t)), end: (how: PhraseHeard) => act(async () => end(how)) };
}
const press = (name: string | RegExp) => fireEvent.click(screen.getByRole("button", { name }));
const type = (value: string) => fireEvent.change(screen.getByRole("textbox", { name: "Your approval phrase" }), { target: { value } });

it("is off at first, says what it covers and that it isn't a lock", async () => {
  const t = await show();
  expect(t.toggle.getAttribute("aria-checked")).toBe("false");
  expect(document.body.textContent).toContain("Merging, deleting, money and access always need your press.");
  expect(document.body.textContent).toContain("It isn't a lock.");
  expect(document.body.textContent).toContain("Say no to stop it, until 5 seconds after the tone.");
});

it("the switch asks for a phrase first, tries it three times, and only then turns on", async () => {
  const t = await show();
  fireEvent.click(t.toggle);
  expect(t.bridge.set).not.toHaveBeenCalled();
  type("purple kettle dancing");
  press("Test it: say it 3 times");
  await screen.findByText(/Say it the way you would in a talk/);
  expect(t.bridge.listen).toHaveBeenCalledWith("purple kettle dancing");
  t.tell({ n: 1, words: "purple kettle dancing", same: true });
  t.tell({ n: 2, words: "purple cattle dancing", same: true });
  expect(screen.queryByRole("button", { name: "Save and turn on" })).toBeNull();
  t.tell({ n: 3, words: "purple kettle dancing", same: true });
  await t.end("works");
  press("Save and turn on");
  await waitFor(() => expect(screen.getByRole("switch").getAttribute("aria-checked")).toBe("true"));
  // Nothing of it is left to read.
  expect(document.body.innerHTML).not.toMatch(/kettle|cattle/);
  expect(document.body.textContent).toContain("Set on 28 December. It's hidden, and only this Mac has it.");
});

it("says when the phrase can't be read, what that stops, and lets the owner pick another or turn it off", async () => {
  const t = await show({ on: true, since: null, unreadable: true });
  expect(document.body.textContent).toContain("Studio can't read it, so don't say it. Until you pick a new one or turn this off, no talk starts.");
  fireEvent.click(t.toggle);
  await waitFor(() => expect(t.bridge.set).toHaveBeenCalledWith(false));
  await waitFor(() => expect(document.body.textContent).not.toContain("no talk starts"));
  press("Pick a new phrase");
  expect(screen.getByRole("textbox", { name: "Your approval phrase" })).toBeTruthy();
});

it("a weak phrase is refused with a reason, and never listened for", async () => {
  const t = await show();
  fireEvent.click(t.toggle);
  t.bridge.weakness.mockResolvedValueOnce("common");
  type("go ahead then please");
  press("Test it: say it 3 times");
  await screen.findByText(/Too common/);
  expect(t.bridge.listen).not.toHaveBeenCalled();
});

it("can be said instead of typed", async () => {
  const t = await show();
  fireEvent.click(t.toggle);
  press("Say it instead");
  expect(t.bridge.listen).toHaveBeenCalledWith(null);
  t.tell({ n: 1, words: "purple kettle dancing", same: true });
  await t.end("heard");
  expect((screen.getByRole("textbox") as HTMLInputElement).value).toBe("purple kettle dancing");
});

it("a try that sounds different says so, and leaves nothing to save", async () => {
  const t = await show();
  fireEvent.click(t.toggle);
  type("purple kettle dancing");
  press("Test it: say it 3 times");
  await screen.findByText(/Say it the way/);
  t.tell({ n: 1, words: "people get dancing", same: false });
  await t.end("differs");
  expect(document.body.textContent).toContain("sounds different");
  expect(screen.queryByRole("button", { name: "Save and turn on" })).toBeNull();
  press("Pick another");
  expect(screen.getByRole("textbox")).toBeTruthy();
});

it("with a phrase, the switch only turns it on and off", async () => {
  const t = await show(SET);
  fireEvent.click(t.toggle);
  await waitFor(() => expect(t.toggle.getAttribute("aria-checked")).toBe("true"));
  fireEvent.click(t.toggle);
  await waitFor(() => expect(t.toggle.getAttribute("aria-checked")).toBe("false"));
  expect(t.bridge.listen).not.toHaveBeenCalled();
});

it("a phrase that can't be read any more is picked again", async () => {
  const t = await show(SET);
  t.bridge.set.mockRejectedValueOnce(new Error("no_phrase"));
  fireEvent.click(t.toggle);
  await screen.findByRole("textbox", { name: "Your approval phrase" });
  expect(screen.getByRole("alert").textContent).toContain("couldn't turn it on");
});

it("leaving the page closes the microphone", async () => {
  const t = await show();
  fireEvent.click(t.toggle);
  press("Say it instead");
  t.bridge.cancel.mockClear();
  t.view.rerender(<VoiceApprovalSection api={t.api} active={false} />);
  expect(t.bridge.cancel).toHaveBeenCalled();
});

it("a kernel that doesn't answer leaves the switch unusable, and says why", async () => {
  const t = await show({ on: null, since: null, unreadable: false });
  expect((t.toggle as HTMLButtonElement).disabled).toBe(true);
  expect(document.body.textContent).toContain("Studio can't tell if this is on");
});
