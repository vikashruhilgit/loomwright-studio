// Settings, Talk: the owner's own words to hold and end a talk. Saved only after three tries that worked, and there is no field
// for starting one by name, since that doesn't work yet.
// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { TALK_PHRASES } from "../../api/contract";
import type { PhraseTry, StudioBridge, TalkPhraseKind, TalkPhraseProblem, TalkPhraseTried, TalkPhrases } from "../../api/contract";
import { fakeBridge } from "../../store/fake-bridge";
import { talkOf } from "../../shell/TalkView";
import { TalkPhrasesSection } from "./TalkPhrasesSection";

afterEach(cleanup);
const WORKS: TalkPhraseTried = { how: "works", heard: 3, ways: [], often: false, problem: null };

async function show(first: TalkPhrases = TALK_PHRASES) {
  let now = first;
  let tell: (t: PhraseTry) => void = () => undefined;
  let end: (how: TalkPhraseTried) => void = () => undefined;
  const bridge = {
    get: vi.fn(async () => now),
    check: vi.fn(async (_kind: TalkPhraseKind, _text: string): Promise<TalkPhraseProblem | null> => null),
    listen: vi.fn((_kind: TalkPhraseKind, _text: string | null) => new Promise<TalkPhraseTried>((done) => void (end = done))),
    cancel: vi.fn(async () => undefined),
    save: vi.fn(async () => (now = { ...now, hold: [...now.hold, { text: "hang on", heard: [] }] })),
    remove: vi.fn(async (kind: TalkPhraseKind, text: string) => (now = { ...now, [kind]: now[kind].filter((p) => p.text !== text) })),
    reset: vi.fn(async (kind: TalkPhraseKind) => (now = { ...now, [kind]: TALK_PHRASES[kind] })),
    onTry: (l: (t: PhraseTry) => void) => ((tell = l), () => undefined),
  };
  const api: StudioBridge = { ...fakeBridge().bridge, talkPhrases: bridge };
  const view = render(<TalkPhrasesSection api={api} active />);
  await screen.findByRole("list", { name: "Your phrases" });
  return { bridge, view, api, tell: (t: PhraseTry) => act(() => tell(t)), end: (how: TalkPhraseTried) => act(async () => end(how)) };
}
const press = (name: string | RegExp) => fireEvent.click(screen.getByRole("button", { name }));
const field = () => screen.getByRole("textbox", { name: /A phrase to/ });
const type = (value: string) => fireEvent.change(field(), { target: { value } });
const page = () => document.body.textContent ?? "";
async function tried(t: Awaited<ReturnType<typeof show>>, text: string, how: TalkPhraseTried, ...words: string[]) {
  type(text);
  press("Test it: say it 3 times");
  await screen.findByText(/Say it the way you would in a talk/);
  words.forEach((w, i) => t.tell({ n: i + 1, words: w, same: w === text }));
  await t.end(how);
}

it("shows the words for both, and nothing for starting a talk", async () => {
  await show();
  expect(page()).toContain("Say “hold on” or “one moment”.");
  expect(page()).toContain("Say “end the talk” or “finish the talk”.");
  expect(page()).toContain("never sent to Claude");
  expect(page()).not.toMatch(/hey studio|start with a name/i);
  expect(screen.queryByRole("textbox")).toBeNull();
});

it("one is typed, said three times, and saved only then", async () => {
  const t = await show();
  press("Change the phrases for Hold");
  type("hang on");
  press("Test it: say it 3 times");
  await screen.findByText(/Say it the way you would in a talk/);
  expect(t.bridge.listen).toHaveBeenCalledWith("hold", "hang on");
  t.tell({ n: 1, words: "hang on", same: true });
  expect(screen.queryByRole("button", { name: "Save" })).toBeNull();
  await t.end(WORKS);
  expect(page()).toContain("Works well. Heard 3 of 3 times.");
  press("Save");
  await waitFor(() => expect(page()).toContain("Say “hold on” or “one moment” or “hang on”."));
  // Three is the most, so there is nothing to type in.
  expect(page()).toContain("You have three. Remove one first.");
  expect(screen.queryByRole("textbox")).toBeNull();
});

it("one the Mac never wrote down can't be saved; one it missed can, with a word", async () => {
  const t = await show();
  press("Change the phrases for End");
  await tried(t, "bas", { ...WORKS, how: "differs", heard: 0 }, "bus", "bus", "baz");
  expect(page()).toContain("Won't work.");
  expect(screen.queryByRole("button", { name: "Save" })).toBeNull();
  press("Pick another");
  await tried(t, "suno studio", { ...WORKS, heard: 2 }, "suno studio", "sooner studio", "suno studio");
  expect(page()).toContain("Might miss you. Heard 2 of 3 times.");
  expect(screen.getByRole("button", { name: "Save" })).toBeTruthy();
});

it("warns of accidents beside the result, and says how the Mac writes it", async () => {
  const t = await show();
  press("Change the phrases for End");
  await tried(t, "hey wright", { ...WORKS, ways: ["hey right"], often: true }, "hey right", "hey right", "hey right");
  expect(page()).toContain("Your Mac writes it as “hey right”, and that counts too.");
  expect(page()).toContain("It can come by accident.");
  expect(page()).toContain("your talk may end when you don't mean it");
  expect(document.querySelectorAll('.settings-phrase-tries [data-same="true"]')).toHaveLength(3);
});

it("a refusal comes at the field, before the microphone or after it, and doesn't say which words it is close to", async () => {
  const t = await show();
  press("Change the phrases for Hold");
  t.bridge.check.mockResolvedValueOnce("taken");
  type("yes");
  press("Test it: say it 3 times");
  await screen.findByText(/It has a job already, or is too close to words that do/);
  expect(t.bridge.listen).not.toHaveBeenCalled();
  await tried(t, "purple kettle", { ...WORKS, how: "differs", heard: 0, problem: "taken" });
  expect(page()).toContain("It has a job already, or is too close to words that do.");
  expect(page()).not.toContain("approval phrase");
  expect(screen.queryByRole("button", { name: "Save" })).toBeNull();
});

it("one is picked by saying it, corrected, and forgotten when the owner leaves", async () => {
  const t = await show();
  press("Change the phrases for Hold");
  press("Say it instead");
  expect(t.bridge.listen).toHaveBeenCalledWith("hold", null);
  t.tell({ n: 1, words: "give me a minute", same: true });
  await t.end({ ...WORKS, how: "heard", heard: 0 });
  expect((field() as HTMLInputElement).value).toBe("give me a minute");
  t.bridge.cancel.mockClear();
  t.view.rerender(<TalkPhrasesSection api={t.api} active={false} />);
  expect(t.bridge.cancel).toHaveBeenCalled();
  expect(screen.queryByRole("textbox")).toBeNull();
});

it("while the other section tries a phrase nothing here opens the microphone, and its line stays true", async () => {
  const t = await show();
  press("Change the phrases for Hold");
  type("hang on");
  act(() => talkOf(t.api).trying(true));
  expect((screen.getByRole("button", { name: "Say it instead" }) as HTMLButtonElement).disabled).toBe(true);
  expect((screen.getByRole("button", { name: "Test it: say it 3 times" }) as HTMLButtonElement).disabled).toBe(true);
  expect(page()).toContain("The microphone is in use.");
  // A second try that is refused ends at once. The first one still listens.
  act(() => (talkOf(t.api).trying(true), talkOf(t.api).trying(false)));
  expect(talkOf(t.api).snapshot().trying).toBe(true);
  act(() => talkOf(t.api).trying(false));
  expect(talkOf(t.api).snapshot().trying).toBe(false);
});

it("the focus goes to the field, and to the result once the button that had it is gone", async () => {
  const t = await show();
  press("Change the phrases for Hold");
  expect(document.activeElement).toBe(field());
  await tried(t, "hang on", WORKS, "hang on", "hang on", "hang on");
  expect(document.activeElement?.textContent).toContain("Works well.");
  press("Pick another");
  expect(document.activeElement).toBe(field());
});

it("removes any but the last, and goes back to the first ones", async () => {
  const t = await show();
  press("Change the phrases for Hold");
  expect(screen.queryByRole("button", { name: /Go back to/ })).toBeNull();
  press("Remove “hold on”");
  await waitFor(() => expect(page()).toContain("Say “one moment”."));
  expect(within(screen.getByRole("list", { name: "Phrases for Hold" })).queryByRole("button")).toBeNull();
  press("Go back to “hold on” and “one moment”");
  await waitFor(() => expect(page()).toContain("Say “hold on” or “one moment”."));
  t.bridge.remove.mockRejectedValueOnce(new Error("ipc"));
  press("Remove “hold on”");
  await waitFor(() => expect(screen.getByRole("alert").textContent).toContain("wasn't removed"));
});
