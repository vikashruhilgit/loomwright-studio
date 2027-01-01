// @vitest-environment jsdom
// D341: a still from Frame's page: the idea box, the sentence and the row before the press, the press itself, and what is
// said while it runs and after it ended.
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { FrameMaker, FrameMaking, FrameResponse } from "../../api/contract";
import { fakeBridge, ok } from "../../store/fake-bridge";
import { FrameScreen } from "./FrameScreen";

const HOME: FrameResponse = { install: { state: "installed", version: "0.6.0", reason: null }, commands: [], run: null, making: null };
const GROK: FrameMaker = { id: "grok", label: "Grok", ready: true, why: null, shapes: ["1:1", "3:2"], quality: [] };
const OTHER: FrameMaker = { id: "other", label: "Other AI", ready: false, why: "its program isn’t installed", shapes: ["16:9"], quality: ["normal", "fine"] };
const PLAN: FrameMaking["plan"] = {
  parts: [{ text: "One red mug", given: true, before: ", " }, { text: "a wooden table", given: true, before: " on " }, { text: "steam", given: false, before: ", with " }],
  style: { text: "a close photograph", given: false },
  never: [{ text: "writing", given: false }],
  colours: ["#101010", "#202020", "#303030"],
};
const making = (extra: Partial<FrameMaking> = {}): FrameMaking => ({ id: 4, idea: "a red mug on a table", status: "planned", plan: PLAN, order: null, item: null, made: 0, may_count: false, can_make: true, message: null, look_message: null, tokens: null, ...extra });
const ORDER = { shape: "3:2", count: 4, maker: "grok", quality: null };

let fake: ReturnType<typeof fakeBridge>;
beforeEach(() => {
  fake = fakeBridge();
  fake.route("GET /frame", () => ok(HOME));
  fake.route("GET /frame/makers", () => ok({ makers: [GROK] }));
  Object.defineProperty(window, "api", { value: fake.bridge, configurable: true });
});
afterEach(() => {
  cleanup();
  Reflect.deleteProperty(window, "api");
  window.location.hash = "";
});
function open(now: () => FrameMaking): void {
  fake.route("GET /frame/making/:id", () => ok(now()));
  window.location.hash = "#/frame/make/4";
  render(<FrameScreen pollMs={10} />);
}
const pressed = () => fake.requestsTo("POST /frame/making/:id/make");
const makeIt = (n: number) => screen.findByRole<HTMLButtonElement>("button", { name: `Make ${n} picture${n === 1 ? "" : "s"}` });

describe("the idea box", () => {
  it("says what it uses, sends the idea on the press only, and opens it", async () => {
    fake.route("POST /frame/making", () => ok(making({ plan: null, status: "planning", can_make: false })));
    fake.route("GET /frame/making/:id", () => ok(making({ plan: null, status: "planning", can_make: false })));
    render(<FrameScreen pollMs={10} />);
    const box = await screen.findByLabelText("Your idea");
    expect(screen.getByTestId("frame-ready").textContent).toContain("which uses tokens");
    expect(screen.getByRole<HTMLButtonElement>("button", { name: "Make it" }).disabled).toBe(true);
    fireEvent.change(box, { target: { value: "a red mug on a table" } });
    expect(fake.requestsTo("POST /frame/making")).toHaveLength(0);
    fireEvent.keyDown(box, { key: "Enter" });
    await screen.findByText("“a red mug on a table”");
    expect(window.location.hash).toBe("#/frame/make/4");
    expect(fake.requestsTo("POST /frame/making").map((r) => r.req.body)).toEqual([{ idea: "a red mug on a table" }]);
  });

  it("offers the idea still open, and keeps the words when one can't be read", async () => {
    fake.route("GET /frame", () => ok({ ...HOME, making: 4 }));
    open(() => making({ plan: null, status: "failed", can_make: false, message: "it ended without an answer" }));
    expect((await screen.findByTestId("frame-stands")).textContent).toContain("it ended without an answer");
    fireEvent.click(screen.getByRole("button", { name: "Back to your idea" }));
    expect((await screen.findByLabelText<HTMLTextAreaElement>("Your idea")).value).toBe("a red mug on a table");
    fireEvent.click(await screen.findByRole("button", { name: "Go on with it" }));
    await screen.findByTestId("frame-make");
  });
});

describe("before a still", () => {
  it("shows the sentence with what was filled in paler, in the idea's colours", async () => {
    open(making);
    expect((await screen.findByTestId("frame-sentence")).textContent).toBe("One red mug on a wooden table, with steam. It is a close photograph.");
    // The AI isn't told this, so it isn't in the sentence "Grok gets".
    expect(screen.getByTestId("frame-never").textContent).toBe("Checked afterwards, and not told to the AI: no writing.");
    expect(screen.getAllByRole("textbox").map((t) => [t.textContent, t.className])).toEqual([["One red mug", ""], ["a wooden table", ""], ["steam", "frame-guess"], ["a close photograph", "frame-guess"], ["writing", "frame-guess"]]);
    expect((document.querySelector(".frame-sky") as HTMLElement).style.getPropertyValue("--frame-a")).toBe("#101010");
  });

  it("offers only the shapes and quality the AI has, and names it and how many before the press", async () => {
    fake.route("GET /frame/makers", () => ok({ makers: [GROK, OTHER] }));
    open(making);
    const shapes = within(await screen.findByRole("group", { name: "Shape" }));
    expect(shapes.getAllByRole("button").map((b) => b.textContent)).toEqual(["Square", "Photo"]);
    expect(screen.queryByRole("group", { name: "Quality" })).toBeNull();
    expect(screen.getByText("Grok has no quality setting for pictures")).toBeTruthy();
    fireEvent.click(within(screen.getByRole("group", { name: "How many to choose from" })).getByRole("button", { name: "2" }));
    expect(screen.getByTestId("frame-press-says").textContent).toMatch(/Grok gets this sentence and is asked for 2 pictures.*counts against your plan.*uses tokens/);
    expect(screen.getByTestId("frame-wall").children).toHaveLength(2);
    fireEvent.click(screen.getByRole("button", { name: "Other AI" }));
    expect(screen.getByTestId("frame-press-says").textContent).toBe("Other AI isn’t ready: its program isn’t installed.");
    expect((await makeIt(2)).disabled).toBe(true);
    expect(within(screen.getByRole("group", { name: "Quality" })).getAllByRole("button").map((b) => b.getAttribute("aria-pressed"))).toEqual(["false", "false"]);
  });

  it("sends what is on the screen, once", async () => {
    let now = making();
    open(() => now);
    fake.route("POST /frame/making/:id/make", () => ok((now = making({ status: "making", order: ORDER, can_make: false }))));
    const button = await makeIt(4);
    const part = screen.getByRole("textbox", { name: "Change: steam" });
    part.textContent = "no steam at all";
    fireEvent.input(part);
    fireEvent.click(screen.getByRole("button", { name: "Square" }));
    fireEvent.click(button);
    fireEvent.click(button);
    await screen.findByText(/Picture 1 of 4 is being made/);
    expect(pressed().map((r) => [r.req.params, r.req.body])).toEqual([[{ id: "4" }, { parts: ["One red mug", "a wooden table", "no steam at all"], style: "a close photograph", never: ["writing"], shape: "1:1", count: 4, maker: "grok", quality: null }]]);
  });

  it("sends the sentence on the screen after a part is emptied, and no other", async () => {
    open(making);
    fake.route("POST /frame/making/:id/make", () => ok(making({ status: "making", order: ORDER, can_make: false })));
    const empty = (name: string) => {
      const part = screen.getByRole("textbox", { name: `Change: ${name}` });
      part.textContent = "";
      fireEvent.input(part);
      return part;
    };
    const button = await makeIt(4);
    const said = () => screen.getByTestId("frame-sentence").textContent;
    // Out of sight, but still there: it can be typed in again for as long as it has the keyboard.
    const never = empty("writing");
    expect([screen.getByTestId("frame-never").dataset.gone, never.isConnected]).toEqual(["true", true]);
    empty("One red mug");
    expect(said()).toBe("a wooden table, with steam. It is a close photograph.");
    // It has to say what kind of picture it is, so that one comes back on the screen before anything can be pressed.
    const style = empty("a close photograph");
    expect(button.disabled).toBe(true);
    fireEvent.blur(style);
    expect([said(), button.disabled]).toEqual(["a wooden table, with steam. It is a close photograph.", false]);
    fireEvent.click(screen.getByRole("button", { name: "Put back how it was" }));
    expect(said()).toBe("One red mug on a wooden table, with steam. It is a close photograph.");
    expect(screen.queryByRole("button", { name: "Put back how it was" })).toBeNull();
    empty("writing");
    fireEvent.click(button);
    await waitFor(() => expect(pressed()).toHaveLength(1));
    expect(pressed()[0]?.req.body).toMatchObject({ parts: ["One red mug", "a wooden table", "steam"], style: "a close photograph", never: [""] });
  });

  it("can't be pressed with less than two parts, and says so", async () => {
    open(making);
    const button = await makeIt(4);
    for (const name of ["One red mug", "steam"]) {
      const part = screen.getByRole("textbox", { name: `Change: ${name}` });
      part.textContent = "";
      fireEvent.input(part);
    }
    expect([button.disabled, screen.getByTestId("frame-press-says").textContent]).toEqual([true, "Keep at least two parts of the sentence, or put it back how it was."]);
    fireEvent.click(screen.getByRole("button", { name: "Put back how it was" }));
    expect(button.disabled).toBe(false);
  });

  it("says why nothing was sent, and can be pressed again", async () => {
    open(() => making({ order: ORDER, status: "failed", message: "Frame can’t use this list" }));
    expect((await screen.findByTestId("frame-told")).textContent).toContain("Nothing was sent, so you can press it again.");
    fake.route("POST /frame/making/:id/make", () => ({ ok: false, status: 409, body: { error: "kill_switch_engaged", message: "Everything is stopped" } }) as never);
    fireEvent.click(await makeIt(4));
    await screen.findByTestId("frame-press-problem");
    await waitFor(async () => expect((await makeIt(4)).disabled).toBe(false));
  });
});

describe("while it runs and after", () => {
  it("can be stopped, and goes to the thing's own page once it is done", async () => {
    let now = making({ status: "making", order: ORDER, can_make: false, may_count: true, made: 1, item: "made:photo:mug" });
    fake.route("GET /frame/thing", () => ({ ok: false, status: 404, body: { error: "thing_not_found", message: "none" } }) as never);
    fake.route("POST /frame/making/:id/stop", () => ok(now));
    open(() => now);
    await screen.findByText(/Picture 2 of 4 is being made/);
    fireEvent.click(screen.getByRole("button", { name: "Stop" }));
    await waitFor(() => expect(fake.requestsTo("POST /frame/making/:id/stop")).toHaveLength(1));
    now = { ...now, status: "done" };
    await waitFor(() => expect(window.location.hash).toContain("#/frame/library/thing/made%3Aphoto%3Amug"));
  });

  it("says when something may have counted, and offers no second send", async () => {
    open(() => making({ status: "failed", order: ORDER, can_make: false, may_count: true, message: "Grok took too long" }));
    const text = (await screen.findByTestId("frame-stands")).textContent;
    expect(text).toContain("Grok took too long");
    expect(text).toContain("it may have counted against your plan. Studio doesn’t send it again by itself.");
    expect(screen.queryByRole("button", { name: /^Make/ })).toBeNull();
    expect(screen.queryByRole("textbox")).toBeNull();
  });
});
