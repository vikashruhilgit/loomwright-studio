// @vitest-environment jsdom
// The owner's page held still (D302): picking parts of it, measuring, and what of that goes with a question.
import { act, cleanup, fireEvent, render, screen as page, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { OwnPageStill, OwnTab, OwnTabsBridge, OwnTabsState, StudioBridge } from "../../api/contract";
import { fakeBridge, ok } from "../../store/fake-bridge";
import type { FakeBridge } from "../../store/fake-bridge";
import { AskWright } from "./AskWright";
import { HeldPage, HoldButtons } from "./HeldPage";
import { aboutTokens, between, colourName, partAt, partLooks, partName } from "./held";
import type { StillPart } from "./held";

vi.mock("./crop", () => ({ cropOf: async (_still: string, at: { width: number; height: number }) => ({ type: "image/png", data: "UElYRUxT", width: at.width, height: at.height }) }));

const SHOP = "https://harbourbooks.example/winter";
const tab = (more: Partial<OwnTab> = {}): OwnTab => ({ id: 1, address: `${SHOP}?token=77ab`, title: "", loading: false, page: true, back: false, forward: false, trouble: null, ...more });
const part = (kind: StillPart["kind"], text: string, x: number, y: number, width: number, height: number): StillPart => ({ kind, text, width, height, ink: "#ffffff", ground: "#24536b", letters: 15, at: { x, y, width, height } });
const STILL: Extract<OwnPageStill, { ok: true }> = {
  ok: true,
  picture: "data:image/png;base64,UElYRUxT",
  width: 800,
  height: 500,
  scale: 1,
  parts: [part("section", "Stories See the winter table", 0, 0, 800, 250), part("button", "See the winter table", 40, 100, 169, 37), part("heading", "New this week", 40, 197, 700, 26)],
};
const ON = { button: [100, 110], heading: [100, 205], section: [500, 50] } as const;

let fake: FakeBridge;
let api: StudioBridge;
let tell: (state: OwnTabsState) => void;
let still: ReturnType<typeof vi.fn<NonNullable<OwnTabsBridge["still"]>>>;
let read: ReturnType<typeof vi.fn<NonNullable<OwnTabsBridge["read"]>>>;
beforeEach(() => {
  fake = fakeBridge();
  fake.route("GET /browser/tasks", () => ok({ running: null, tasks: [] }));
  fake.route("GET /agents", () => ok({ agents: [{ id: "wright", display_name: "Wright" }] }));
  fake.route("GET /agents/:id/edit", () => ok({ values: { browser: { access: "public" } } }));
  fake.route("POST /browser/read-parts", () => ok({ task: 7, message: 40 }));
  still = vi.fn(async () => STILL);
  read = vi.fn(async () => ({ ok: true, site: "harbourbooks.example", text: "All of it", words: 3, cut: false }) as const);
  const own = { get: async () => ({ tabs: [tab()], open: 1, keyboard: false }), act: async () => undefined, place: async () => true, read, still, onState: (listener: typeof tell) => ((tell = listener), () => undefined) };
  api = { ...fake.bridge, ownTabs: own as unknown as OwnTabsBridge };
  // jsdom has no pointer events of its own.
  vi.stubGlobal("PointerEvent", MouseEvent);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const All = ({ at = tab() }: { readonly at?: OwnTab }) => (
  <>
    <HoldButtons api={api} tab={at} />
    <AskWright api={api} tab={at} />
    <HeldPage api={api} tab={at} />
  </>
);
const press = async (name: string | RegExp): Promise<void> => act(async () => void fireEvent.click(page.getByRole("button", { name })));
async function held(at?: OwnTab) {
  const drawn = render(<All at={at} />);
  await press("Select a part of the page");
  return drawn;
}
const picture = (): HTMLElement => page.getByTestId("held-picture");
const at = ([clientX, clientY]: readonly [number, number]): object => ({ clientX, clientY, button: 0 });
const point = async (where: readonly [number, number]): Promise<void> => act(async () => void fireEvent.pointerMove(picture(), at(where)));
const click = async (where: readonly [number, number]): Promise<void> =>
  act(async () => {
    fireEvent.pointerDown(picture(), at(where));
    fireEvent.pointerUp(picture(), at(where));
  });
const drag = async (from: readonly [number, number], to: readonly [number, number]): Promise<void> => {
  await act(async () => void fireEvent.pointerDown(picture(), at(from)));
  await point(to);
  await act(async () => void fireEvent.pointerUp(picture(), at(to)));
};
const note = (text: string): void => void fireEvent.change(page.getByLabelText("Your note on this part"), { target: { value: text } });
const went = (): unknown[] => fake.requestsTo("POST /browser/read-parts").map((r) => r.req.body);
const ask = async (question: string): Promise<void> => {
  await press(/^Ask Wright/);
  fireEvent.change(page.getByLabelText("Your question about this page"), { target: { value: question } });
};

describe("picking a part", () => {
  it("shows the innermost part that is pointed at, says what it is, and adds it with the note; nothing goes before Send", async () => {
    await held();
    expect(still).toHaveBeenCalledExactlyOnceWith(1, SHOP);
    await point(ON.section);
    expect(page.getByRole("option").getAttribute("aria-label")).toBe("Section “Stories See the winter table”");
    await point(ON.button);
    expect(page.getByRole("option").getAttribute("aria-label")).toBe("Button “See the winter table”");
    await click(ON.button);
    const card = page.getByRole("dialog", { name: "Button “See the winter table”" });
    expect(card.textContent).toContain("169 × 37 points · white on blue · 15 point letters");
    expect(card.textContent).toContain("Nothing has left yet.");
    // The card is about this one, whatever is pointed at meanwhile.
    await point(ON.heading);
    expect(page.getByRole("option").getAttribute("aria-label")).toContain("Button");
    note("Too pale\nnext to the header");
    await press("Add");
    expect(page.queryByRole("dialog")).toBeNull();
    expect(page.getByRole("button", { name: "Ask Wright, 1 added" })).toBeTruthy();
    expect(fake.requestsTo("POST /browser/read-parts")).toEqual([]);

    await press("Done");
    expect(page.queryByTestId("held")).toBeNull();
    await ask("Can it match?");
    expect(read).not.toHaveBeenCalled();
    await press("Send");
    expect(went()).toEqual([{ question: "Can it match?", address: SHOP, parts: [{ kind: "button", text: "See the winter table", width: 169, height: 37, ink: "#ffffff", ground: "#24536b", letters: 15, note: "Too pale next to the header", picture: { type: "image/png", data: "UElYRUxT" } }], gaps: [], drawing: null }]);
    expect(page.getByRole("status").textContent).toBe("Wright looks at it now. The answer comes in Chat.");
    // What went no longer waits, and the page isn't read for that.
    expect(page.getByRole("button", { name: "Ask Wright" })).toBeTruthy();
    expect(read).not.toHaveBeenCalled();
  });

  it("works with the keyboard alone", async () => {
    await held();
    expect(document.activeElement).toBe(picture());
    fireEvent.keyDown(picture(), { key: "ArrowDown" });
    fireEvent.keyDown(picture(), { key: "ArrowRight" });
    expect(picture().getAttribute("aria-activedescendant")).toBe(page.getByRole("option").id);
    fireEvent.keyDown(picture(), { key: "Enter" });
    const field = page.getByLabelText("Your note on this part");
    expect(document.activeElement).toBe(field);
    await act(async () => void fireEvent.keyDown(field, { key: "Enter" }));
    expect(page.getByRole("button", { name: "Ask Wright, 1 added" })).toBeTruthy();
    expect(document.activeElement).toBe(picture());
    // Escape closes the card first, then lets the page go.
    fireEvent.keyDown(picture(), { key: "Enter" });
    fireEvent.keyDown(page.getByLabelText("Your note on this part"), { key: "Escape" });
    expect(page.queryByRole("dialog")).toBeNull();
    fireEvent.keyDown(picture(), { key: "Escape" });
    expect(page.queryByTestId("held")).toBeNull();
    expect(document.activeElement).toBe(page.getByRole("button", { name: "Select a part of the page" }));
  });

  it("takes five at most", async () => {
    await held();
    for (let i = 0; i < 5; i++) {
      await click(ON.button);
      await press("Add");
    }
    await click(ON.heading);
    expect(page.getByTestId("held-card").textContent).toContain("Five parts are the most for one question.");
    expect(page.getByRole<HTMLButtonElement>("button", { name: "Add" }).disabled).toBe(true);
    await act(async () => void fireEvent.submit(page.getByTestId("held-card")));
    expect(page.getByRole("button", { name: "Ask Wright, 5 added" })).toBeTruthy();
  });

  it.each([
    ["password", "Not on this page: it has a password field."],
    ["forbidden", "Not on this site: it forbids reading by programs."],
    ["unread", "Not now: Studio couldn't read this page."],
  ] as const)("says why there is nothing to pick: %s", async (why, words) => {
    still.mockResolvedValue({ ok: false, why });
    await held();
    expect(page.getByTestId("held-bar").textContent).toContain(words);
    expect([page.queryByTestId("held-picture"), page.queryByRole("button", { name: "Measure" })]).toEqual([null, null]);
    await press("Done");
    expect(page.queryByTestId("held")).toBeNull();
  });

  it("isn't offered for a kept tab, nor where Studio can't", () => {
    const { rerender } = render(<All at={tab({ kept: true })} />);
    expect(page.queryByRole("button", { name: "Select a part of the page" })).toBeNull();
    delete (api.ownTabs as { still?: unknown }).still;
    rerender(<All />);
    expect(page.queryByRole("button", { name: "Select a part of the page" })).toBeNull();
  });
});

describe("measuring", () => {
  it("a drag from one thing to another gives the space between them, and only the number is added", async () => {
    await held();
    await press("Measure");
    await drag(ON.button, ON.heading);
    expect(page.getByTestId("held-line").textContent).toBe("60 points");
    expect(page.getByTestId("held-bar").textContent).toContain("60 points from top to bottom.");
    await press("Add");
    await press("Done");
    await ask("Is that too much?");
    expect(within(page.getByTestId("ask-items")).getByText("A distance you measured, from top to bottom")).toBeTruthy();
    await press("Send");
    expect(went()).toEqual([{ question: "Is that too much?", address: SHOP, parts: [], gaps: [{ points: 60, way: "down" }], drawing: null }]);
  });

  it("two clicks or two presses of Enter do as well, and things in one another have no space between them", async () => {
    await held();
    await press("Measure");
    await click(ON.button);
    await click(ON.heading);
    expect(page.getByTestId("held-line").textContent).toBe("60 points");
    await drag(ON.section, ON.button);
    expect(page.queryByTestId("held-line")).toBeNull();
    expect(page.queryByRole("button", { name: "Add" })).toBeNull();
    await press("Select");
    await press("Measure");
    for (const key of ["ArrowUp", "Enter", "ArrowUp", "Enter"]) fireEvent.keyDown(picture(), { key });
    expect(page.getByTestId("held-line").textContent).toBe("60 points");
  });
});

describe("what waits to go", () => {
  const added = async () => {
    const drawn = await held();
    await click(ON.button);
    await press("Add");
    await press("Measure");
    await drag(ON.button, ON.heading);
    await press("Add");
    await press("Done");
    return drawn;
  };

  it("of a page from this computer the parts go without its address", async () => {
    await held(tab({ local: true }));
    await click(ON.button);
    await press("Add");
    await press("Done");
    await ask("Why?");
    await press("Send");
    expect(went()).toEqual([expect.objectContaining({ address: null })]);
  });

  it("each thing can be taken out, the address too, and all of it can be seen as it goes", async () => {
    await added();
    await ask("Why?");
    const items = page.getByTestId("ask-items");
    expect(within(items).getAllByRole("listitem")).toHaveLength(3);
    await press("See exactly what goes");
    const exact = page.getByTestId("ask-exact").textContent;
    for (const words of [SHOP, "#ffffff on #24536b", "See the winter table", "60 points from top to bottom"]) expect(exact).toContain(words);
    expect(document.body.textContent).not.toContain("77ab");
    await press(/^Take out harbourbooks/);
    await press("Take out 60 points");
    await press("Send");
    expect(went()).toEqual([expect.objectContaining({ address: null, gaps: [] })]);
  });

  it("is kept for later, on this page only, and goes with its tab", async () => {
    const { rerender } = await added();
    await ask("Why?");
    await press("Keep for later");
    expect(page.queryByTestId("ask-popup")).toBeNull();
    expect(page.getByRole("button", { name: "Ask Wright, 2 added" })).toBeTruthy();
    rerender(<All at={tab({ address: "https://harbourbooks.example/other" })} />);
    expect(page.getByRole("button", { name: "Ask Wright" })).toBeTruthy();
    rerender(<All />);
    expect(page.getByRole("button", { name: "Ask Wright, 2 added" })).toBeTruthy();
    act(() => tell({ tabs: [tab({ id: 2 })], open: 2, keyboard: false }));
    expect(page.getByRole("button", { name: "Ask Wright" })).toBeTruthy();
  });

  it("goes when the owner stays signed in with that tab", async () => {
    await added();
    act(() => tell({ tabs: [tab({ kept: true })], open: 1, keyboard: false }));
    expect(page.getByRole("button", { name: "Ask Wright" })).toBeTruthy();
  });

  it("stays after a refusal, with the reason in place", async () => {
    fake.route("POST /browser/read-parts", () => ({ ok: false, status: 409, body: { error: "text_over_limit", message: "x" } }));
    await added();
    await ask("Why?");
    await press("Send");
    expect(page.getByRole("alert").textContent).toContain("You can take something out");
    expect(within(page.getByTestId("ask-items")).getAllByRole("listitem")).toHaveLength(3);
  });

  it("the page is let go when the owner opens another tab", async () => {
    await held();
    act(() => tell({ tabs: [tab(), tab({ id: 2 })], open: 2, keyboard: false }));
    expect(page.queryByTestId("held")).toBeNull();
    await press("Select a part of the page");
    expect(page.getByTestId("held")).toBeTruthy();
    act(() => tell({ tabs: [tab()], open: 1, keyboard: false }));
  });

  it("a page that goes elsewhere stays in sight as it was, so that no press lands on another, until the owner ends it", async () => {
    const { rerender } = await held();
    await click(ON.button);
    rerender(<All at={tab({ address: `${SHOP}?token=other` })} />);
    expect(page.getByTestId("held-card")).toBeTruthy();
    rerender(<All at={tab({ address: "https://harbourbooks.example/other" })} />);
    expect(page.getByTestId("held-gone").querySelector("img")?.getAttribute("src")).toBe(STILL.picture);
    expect(page.getByTestId("held-bar").textContent).toBe("The page has gone elsewhere.Done");
    expect([page.queryByTestId("held-card"), page.queryByTestId("held-picture")]).toEqual([null, null]);
    expect(still).toHaveBeenCalledTimes(1);
    await press("Done");
    expect(page.queryByTestId("held")).toBeNull();
  });
});

describe("in words and numbers", () => {
  it.each([["#ffffff", "white"], ["#fbf7ef", "white"], ["#efe4d0", "cream"], ["#222222", "black"], ["#24536b", "blue"], ["#a5452e", "red"], ["#c48f2c", "orange"], ["#50704f", "green"], ["#805a8a", "purple"], ["#8b929a", "grey"], ["#dddddd", "light grey"], ["#444444", "dark grey"], ["#5a3a1a", "brown"]])("%s is %s", (hex, name) => expect(colourName(hex)).toBe(name));

  it("names a part without what it lacks", () => {
    const bare = { kind: "picture", text: "", width: 1, height: 2, ink: null, ground: null, letters: null } as const;
    expect([partName(bare), partLooks(bare), partLooks({ ...bare, ground: "#ffffff" })]).toEqual(["Picture", "1 × 2 points", "1 × 2 points · on white"]);
  });

  it("measures sideways, slantwise and in the page's own points", () => {
    const box = (x: number, y: number) => ({ x, y, width: 10, height: 10 });
    expect(between(box(0, 0), box(30, 2), 1)).toEqual({ gap: { points: 20, way: "across" }, line: { x: 10, y: 6, length: 20 } });
    expect(between(box(30, 60), box(0, 0), 2)?.gap).toEqual({ points: 25, way: "down" });
    expect(between(box(0, 0), box(10, 0), 1)).toBeUndefined();
    expect(partAt(STILL.parts, 900, 900)).toBeUndefined();
  });

  it("counts a picture's tokens by its size", () => {
    const one = (width: number, height: number) => [{ id: 1, tab: 1, address: SHOP, part: STILL.parts[1] as StillPart, note: "", picture: { type: "image/png", data: "", width, height } as const }];
    expect(aboutTokens(one(1_200, 832), [], [], "Why?") - aboutTokens(one(28, 28), [], [], "Why?")).toBe(1_300);
  });
});
