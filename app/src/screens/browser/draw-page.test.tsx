// @vitest-environment jsdom
// Drawing on the held page (D306): the tools, what is asked before it is lost, and that only the picture and the owner's words go.
import { act, cleanup, fireEvent, render, screen as page } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { OwnPageStill, OwnTab, OwnTabsBridge, OwnTabsState, StudioBridge } from "../../api/contract";
import { fakeBridge, ok } from "../../store/fake-bridge";
import type { FakeBridge } from "../../store/fake-bridge";
import { AskWright } from "./AskWright";
import { HeldPage, HoldButtons } from "./HeldPage";
import type { Mark } from "./marks";

const drawn = vi.hoisted(() => ({ marks: [] as readonly unknown[], fails: false, wait: Promise.resolve() as Promise<void> }));
vi.mock("./marks", async (real) => ({ ...(await real<object>()), drawnOn: async (_still: unknown, marks: readonly unknown[]) => ((drawn.marks = marks), await drawn.wait, drawn.fails ? null : { type: "image/jpeg", data: "RFJBV04=", width: 800, height: 500 }) }));

const tab = (more: Partial<OwnTab> = {}): OwnTab => ({ id: 1, address: "https://harbourbooks.example/winter", title: "", loading: false, page: true, back: false, forward: false, trouble: null, ...more });
const STILL: OwnPageStill = { ok: true, picture: "data:image/png;base64,UElYRUxT", width: 800, height: 500, scale: 1, parts: [] };
let fake: FakeBridge;
let api: StudioBridge;
let tell: (state: OwnTabsState) => void;
let state: OwnTabsState;
beforeEach(() => {
  state = { tabs: [tab()], open: 1, keyboard: false };
  drawn.fails = false;
  drawn.wait = Promise.resolve();
  fake = fakeBridge();
  fake.route("GET /browser/tasks", () => ok({ running: null, tasks: [] }));
  fake.route("GET /agents", () => ok({ agents: [{ id: "wright", display_name: "Wright" }] }));
  fake.route("GET /agents/:id/edit", () => ok({ values: { browser: { access: "public" } } }));
  fake.route("POST /browser/read-parts", () => ok({ task: 7, message: 40 }));
  const own = { get: async () => state, act: async () => undefined, place: async () => true, still: async () => STILL, onState: (listener: typeof tell) => ((tell = (next) => listener((state = next))), () => undefined) };
  api = { ...fake.bridge, ownTabs: own as unknown as OwnTabsBridge };
  vi.stubGlobal("PointerEvent", MouseEvent);
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
const All = ({ at = tab() }: { readonly at?: OwnTab }) => (
  <>
    <HoldButtons api={api} tab={at} />
    <AskWright api={api} tab={at} />
    <HeldPage api={api} tab={at} />
  </>
);
const ROW = "Draw on a picture of the page";
const press = async (name: string | RegExp): Promise<void> => act(async () => void fireEvent.click(page.getByRole("button", { name })));
const open = async () => {
  const all = render(<All />);
  await press(ROW);
  return all;
};
const sheet = (): HTMLElement => page.getByTestId("draw-sheet");
const drag = async (...path: readonly (readonly [number, number])[]): Promise<void> => {
  const at = ([clientX, clientY]: readonly [number, number]): object => ({ clientX, clientY, button: 0 });
  await act(async () => void fireEvent.pointerDown(sheet(), at(path[0] as [number, number])));
  for (const spot of path.slice(1)) await act(async () => void fireEvent.pointerMove(sheet(), at(spot)));
  await act(async () => void fireEvent.pointerUp(sheet(), at(path.at(-1) as [number, number])));
};
const write = async (words: string, key = "Enter"): Promise<void> => {
  await press("Text");
  await drag([200, 120]);
  const field = page.getByLabelText("Your words on the page");
  await act(async () => void fireEvent.change(field, { target: { value: words } }));
  await act(async () => void fireEvent.keyDown(field, { key }));
  await act(async () => void fireEvent.blur(field));
};
const things = (): string | null => sheet().getAttribute("aria-label");

it("a drawing with words goes as one picture, with the owner's words beside it", async () => {
  await open();
  expect(page.queryByRole("button", { name: "Add picture" })).toBeNull();
  await drag([10, 10], [60, 40]);
  await press("Box");
  await press("Blue");
  await drag([100, 100], [300, 200]);
  await drag([100, 100], [101, 101]);
  await write(" Move  this up here ");
  await write("not this", "Escape");
  expect(things()).toBe("The page, with 3 things drawn on it");
  await press("Add picture");
  expect((drawn.marks as readonly Mark[]).map(({ tip, ink }) => [tip, ink])).toEqual([["pen", "red"], ["box", "blue"], ["text", "blue"]]);
  // It ends there, and nothing has left.
  expect(page.queryByTestId("held")).toBeNull();
  expect(fake.requests.some(({ req }) => req.method === "POST")).toBe(false);
  await press("Ask Wright, 1 added");
  expect(page.getByTestId("ask-items").textContent).toContain("Picture with your drawing800 × 500. Fields you can type in are covered");
  await press("See exactly what goes");
  expect(page.getByTestId("ask-exact").textContent).toContain("You wrote on it: Move this up here");
  await act(async () => void fireEvent.change(page.getByLabelText("Your question about this page"), { target: { value: "Can this go up?" } }));
  await press("Send");
  const sent = fake.requests.find(({ req }) => req.path === "/browser/read-parts")?.req.body;
  expect(sent).toEqual({ question: "Can this go up?", address: "https://harbourbooks.example/winter", parts: [], gaps: [], drawing: { picture: { type: "image/jpeg", data: "RFJBV04=" }, words: ["Move this up here"] } });
});

it("is asked about before it is lost, whichever way the owner leaves", async () => {
  await open();
  await drag([10, 10], [60, 40]);
  for (const leave of [() => press(ROW), () => act(async () => void fireEvent.keyDown(document.body, { key: "Escape" }))]) {
    await leave();
    expect(page.getByRole("alert").textContent).toBe("Throw your drawing away?");
    await press("Keep drawing");
    expect(things()).toBe("The page, with 1 thing drawn on it");
  }
  // Another tool keeps it.
  await press("Measure");
  await press("Draw");
  expect(things()).toBe("The page, with 1 thing drawn on it");
  await press(ROW);
  await press("Throw it away");
  expect(page.queryByTestId("held")).toBeNull();
  await press(ROW);
  expect(things()).toBe("The page, with 0 things drawn on it");
  await press("Done");
  expect(page.queryByTestId("held")).toBeNull();
});

it("takes back, draws again and hides", async () => {
  await open();
  const off = (name: string): boolean => (page.getByRole("button", { name }) as HTMLButtonElement).disabled;
  expect([off("Take back"), off("Draw it again"), off("Hide the drawing")]).toEqual([true, true, true]);
  await drag([10, 10], [60, 40]);
  await press("Take back");
  expect(things()).toBe("The page, with 0 things drawn on it");
  await act(async () => void fireEvent.keyDown(document.body, { key: "z", metaKey: true, shiftKey: true }));
  expect(things()).toBe("The page, with 1 thing drawn on it");
  await press("Hide the drawing");
  expect(page.getByRole("button", { name: "Hide the drawing" }).getAttribute("aria-pressed")).toBe("true");
  await drag([10, 60], [60, 90]);
  expect(page.getByRole("button", { name: "Hide the drawing" }).getAttribute("aria-pressed")).toBe("false");
  expect(things()).toBe("The page, with 2 things drawn on it");
});

it("says so when no picture can be made, and when there is one already", async () => {
  await open();
  await drag([10, 10], [60, 40]);
  drawn.fails = true;
  await press("Add picture");
  expect(page.getByTestId("held-bar").textContent).toContain("Studio couldn't make this picture.");
  expect(things()).toBe("The page, with 1 thing drawn on it");
  drawn.fails = false;
  await press("Add picture");
  await press(ROW);
  await drag([10, 10], [60, 40]);
  expect(page.getByTestId("held-bar").textContent).toContain("One picture is the most for one question.");
  expect((page.getByRole("button", { name: "Add picture" }) as HTMLButtonElement).disabled).toBe(true);
});

it("goes with its tab, and is offered at no other address", async () => {
  const { rerender } = await open();
  await drag([10, 10], [60, 40]);
  await press("Add picture");
  expect(page.queryByRole("button", { name: "Ask Wright, 1 added" })).toBeTruthy();
  rerender(<All at={tab({ address: "https://harbourbooks.example/other" })} />);
  expect(page.queryByRole("button", { name: "Ask Wright" })).toBeTruthy();
  rerender(<All />);
  act(() => tell({ tabs: [tab({ kept: true })], open: 1, keyboard: false }));
  expect(page.queryByRole("button", { name: "Ask Wright" })).toBeTruthy();
});

const WAS = "The page, with 1 thing drawn on it";
it("a drawing stays on the picture it was made on, also when the owner comes back after the page went elsewhere", async () => {
  const { rerender } = await open();
  await drag([10, 10], [60, 40]);
  // Another screen, or a page that failed: the held page is gone from the window meanwhile.
  rerender(<HoldButtons api={api} tab={tab()} />);
  rerender(<All />);
  expect(things()).toBe(WAS);
  rerender(<HoldButtons api={api} tab={tab()} />);
  rerender(<All at={tab({ address: "https://harbourbooks.example/other" })} />);
  expect(page.queryByTestId("draw-sheet")).toBeNull();
  expect(page.getByTestId("held-bar").textContent).toContain("The page has gone elsewhere.");
  expect(page.queryByRole("button", { name: "Add picture" })).toBeNull();
  await act(async () => void fireEvent.keyDown(document.body, { key: "Escape" }));
  expect(page.queryByTestId("held")).toBeNull();
  await press(ROW);
  expect(things()).toBe("The page, with 0 things drawn on it");
});

it("the button that ends the typing doesn't become the one that adds", async () => {
  await open();
  await press("Text");
  await drag([200, 120]);
  const field = page.getByLabelText("Your words on the page");
  await act(async () => void fireEvent.change(field, { target: { value: "Up" } }));
  const done = page.getByRole("button", { name: "Done" });
  await act(async () => void fireEvent.blur(field));
  expect(page.getByRole("button", { name: "Add picture" })).not.toBe(done);
  expect(done.isConnected).toBe(false);
});

it("a line has its end, however fast the moves come", async () => {
  await open();
  await press("Box");
  const at = (clientX: number, clientY: number): object => ({ clientX, clientY, button: 0 });
  await act(async () => {
    fireEvent.pointerDown(sheet(), at(100, 100));
    fireEvent.pointerMove(sheet(), at(200, 150));
    fireEvent.pointerUp(sheet(), at(300, 200));
  });
  await press("Add picture");
  expect(drawn.marks).toEqual([{ tip: "box", ink: "red", from: [100, 100], to: [300, 200] }]);
});

it("words nobody could see are not words", async () => {
  await open();
  await write("\u200b\uf8ff");
  expect(things()).toBe("The page, with 0 things drawn on it");
  await write("Up\uf8ff here");
  await press("Add picture");
  expect((drawn.marks as readonly Mark[]).map((mark) => mark.tip === "text" && mark.words)).toEqual(["Up here"]);
});

it("while the picture is made nothing more is drawn, and it goes nowhere if the owner left", async () => {
  const { rerender } = await open();
  await drag([10, 10], [60, 40]);
  let made: () => void = () => undefined;
  drawn.wait = new Promise((done) => (made = done));
  await press("Add picture");
  await drag([10, 60], [60, 90]);
  await act(async () => void fireEvent.keyDown(document.body, { key: "Escape" }));
  expect(things()).toBe(WAS);
  act(() => tell({ tabs: [tab(), tab({ id: 2 })], open: 2, keyboard: false }));
  rerender(<All at={tab({ id: 2 })} />);
  await press(ROW);
  await drag([10, 10], [60, 40]);
  await act(async () => made());
  expect(things()).toBe(WAS);
  expect(page.queryByRole("button", { name: "Ask Wright, 1 added" })).toBeNull();
});

it("what goes is no longer waiting, also when the owner closed the box meanwhile", async () => {
  let answer: () => void = () => undefined;
  const wait = new Promise<void>((done) => (answer = done));
  fake.route("POST /browser/read-parts", async () => (await wait, ok({ task: 7, message: 40 })));
  await open();
  await drag([10, 10], [60, 40]);
  await press("Add picture");
  await press("Ask Wright, 1 added");
  await act(async () => void fireEvent.change(page.getByLabelText("Your question about this page"), { target: { value: "Better?" } }));
  await press("Send");
  await act(async () => void fireEvent.pointerDown(document.body));
  expect(page.queryByTestId("ask-items")).toBeNull();
  await act(async () => answer());
  expect(page.queryByRole("button", { name: "Ask Wright, 1 added" })).toBeNull();
});

it("a click with the pen is no line", async () => {
  await open();
  await drag([100, 100]);
  expect(things()).toBe("The page, with 0 things drawn on it");
});
