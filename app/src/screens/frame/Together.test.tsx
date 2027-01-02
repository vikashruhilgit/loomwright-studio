// @vitest-environment jsdom
// D342: selecting several things in Frame's Library, moving and deleting them together, and how much room they take.
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { FrameItem, FrameLibraryResponse, FrameSize } from "../../api/contract";
import { fakeBridge, ok } from "../../store/fake-bridge";
import { FrameScreen } from "./FrameScreen";
import { deleteWords } from "./SelectionBar";
import { sizeWords, totalOf } from "./size";
import type { Selecting } from "./useSelecting";
import { useTogether } from "./useTogether";

afterEach(() => {
  cleanup();
  Reflect.deleteProperty(window, "api");
  window.location.hash = "";
});

const MADE = { state: "ok", version: "0.5.0", reason: null } as const;
const mb = (n: number, more = false): FrameSize => ({ bytes: n * 1e6, more });
const item = (id: string, kind: FrameItem["kind"], name: string, extra: Partial<FrameItem> = {}): FrameItem => ({ id, kind, name, folder: null, at: "2027-01-01T10:00:00.000Z", who: "done", picture: null, moving: null, inside: null, gone: false, approved: 0, size: mb(1), ...extra });
const MUG = item("made:photo:mug", "still", "mug", { folder: 1, size: mb(4.2), approved: 1 });
const CAT = item("made:gif:cat", "moving", "cat", { size: mb(20) });
const FILM = item("project:7", "film", "Red umbrella", { who: null, inside: { made: 3, waiting: 0 }, approved: 2, size: mb(100) });
const BOAT = item("made:clip:boat", "moving", "paper-boat", { at: "2027-01-01T11:00:00.000Z" });
const shelf = (extra: Partial<FrameLibraryResponse> = {}): FrameLibraryResponse => ({ folders: [{ id: 1, name: "Blog" }, { id: 2, name: "Shop" }], items: [BOAT, CAT, MUG, FILM], made: MADE, no_trash: null, ...extra });

async function open(now: () => FrameLibraryResponse = () => shelf()) {
  const fake = fakeBridge();
  fake.route("GET /frame/library", () => ok(now()));
  fake.route("PUT /frame/library/place", () => ok({ moved: [], failed: [] }));
  Object.defineProperty(window, "api", { value: fake.bridge, configurable: true });
  window.location.hash = "#/frame/library";
  render(<FrameScreen pollMs={10} />);
  await screen.findByRole("checkbox", { name: "Select Paper boat" });
  return fake;
}
const check = (name: string) => screen.getByRole<HTMLInputElement>("checkbox", { name: `Select ${name}` });
const chosen = () => screen.getAllByRole<HTMLInputElement>("checkbox").filter((c) => c.checked).map((c) => c.getAttribute("aria-label")?.slice(7));
const bar = () => within(screen.getByTestId("frame-bar"));
const status = () => screen.getByTestId("frame-selected").textContent;
const tile = (name: string) => check(name).closest("li") as HTMLElement;

describe("selecting", () => {
  it("shows nothing of it until something is selected, and a click then selects instead of opening", async () => {
    await open();
    expect([screen.queryByTestId("frame-bar"), status()]).toEqual([null, ""]);
    fireEvent.click(check("Mug"));
    expect([chosen(), status()]).toEqual([["Mug"], "1 selected, 4.2 MB"]);
    fireEvent.click(within(tile("Cat")).getByRole("button"));
    expect([chosen(), status(), window.location.hash]).toEqual([["Cat", "Mug"], "2 selected, 24.2 MB", "#/frame/library"]);
    expect(within(tile("Cat")).getByRole("button").getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(within(tile("Cat")).getByRole("button"));
    fireEvent.click(check("Mug"));
    expect([chosen(), status(), screen.queryByTestId("frame-bar")]).toEqual([[], "Nothing is selected", null]);
    fireEvent.click(within(tile("Cat")).getByRole("button"));
    expect(window.location.hash).toContain("/thing/");
  });

  it("selects a range with Shift, all with Cmd-A or Ctrl-A, and nothing with Esc", async () => {
    await open();
    fireEvent.click(check("Paper boat"));
    fireEvent.click(check("Mug"), { shiftKey: true });
    expect(chosen()).toEqual(["Paper boat", "Cat", "Mug"]);
    fireEvent.keyDown(document.body, { key: "Escape" });
    expect(chosen()).toEqual([]);
    fireEvent.click(within(tile("Cat")).getByRole("button"), { metaKey: true });
    expect(chosen()).toEqual(["Cat"]);
    for (const key of [{ metaKey: true }, { ctrlKey: true }]) {
      fireEvent.keyDown(document.body, { key: "Escape" });
      expect(fireEvent.keyDown(document.body, { key: "a", ...key })).toBe(false);
      expect(chosen()).toHaveLength(4);
    }
    // Only what is shown, and what goes out of sight isn't selected any more.
    fireEvent.click(screen.getByRole("button", { name: /^Stills/ }));
    expect(chosen()).toEqual([]);
    fireEvent.keyDown(document.body, { key: "a", metaKey: true });
    fireEvent.click(screen.getByRole("button", { name: /^Everything/ }));
    expect(chosen()).toEqual([]);
  });

  it("leaves the keys alone in a field and in a dialog", async () => {
    await open();
    fireEvent.click(check("Paper boat"));
    fireEvent.click(screen.getByRole("button", { name: "New folder" }));
    const field = screen.getByLabelText("Name of the folder");
    expect(fireEvent.keyDown(field, { key: "a", metaKey: true })).toBe(true);
    fireEvent.keyDown(field, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(chosen()).toEqual(["Paper boat"]);
    const typed = document.body.appendChild(document.createElement("input"));
    expect(fireEvent.keyDown(typed, { key: "a", metaKey: true })).toBe(true);
    typed.remove();
    expect(chosen()).toEqual(["Paper boat"]);
  });

  it("gives the keyboard back to the list when the bar goes", async () => {
    await open();
    fireEvent.click(check("Paper boat"));
    const clear = bar().getByRole("button", { name: "Clear the selection" });
    clear.focus();
    fireEvent.click(clear);
    expect(document.activeElement?.tagName).toBe("SECTION");
  });

  it("drops what isn't there any more", async () => {
    let now = shelf();
    await open(() => now);
    fireEvent.click(check("Paper boat"));
    fireEvent.click(check("Cat"));
    now = shelf({ items: [CAT, MUG] });
    fireEvent.change(screen.getByLabelText("Folder for Mug"), { target: { value: "2" } });
    await waitFor(() => expect(status()).toBe("1 selected, 20 MB"));
  });
});

describe("moving", () => {
  it("has a list of the folders that works by keyboard, and moves all of it", async () => {
    const fake = await open();
    fireEvent.click(check("Paper boat"));
    fireEvent.click(check("Mug"));
    const button = bar().getByRole("button", { name: "Move to" });
    fireEvent.click(button);
    const names = () => screen.getAllByRole("menuitem").map((m) => m.textContent);
    expect(names()).toEqual(["Blog", "Shop", "In no folder", "New folder"]);
    expect(document.activeElement?.textContent).toBe("Blog");
    for (const [key, to] of [["ArrowDown", "Shop"], ["End", "New folder"], ["ArrowDown", "Blog"], ["ArrowUp", "New folder"], ["Home", "Blog"]] as const) {
      fireEvent.keyDown(document.activeElement as Element, { key });
      expect(document.activeElement?.textContent).toBe(to);
    }
    // Esc closes the list and keeps the selection.
    fireEvent.keyDown(document.activeElement as Element, { key: "Escape" });
    expect([screen.queryByRole("menu"), document.activeElement === button, chosen()]).toEqual([null, true, ["Paper boat", "Mug"]]);
    fireEvent.click(button);
    fireEvent.click(screen.getByRole("menuitem", { name: "In no folder" }));
    await waitFor(() => expect(chosen()).toEqual([]));
    expect(fake.requestsTo("PUT /frame/library/place").map((r) => r.req.body)).toEqual([{ items: [BOAT.id, MUG.id], folder: null }]);
  });

  it("makes a new folder and moves it there", async () => {
    const fake = await open();
    fake.route("POST /frame/library/folders", () => ok({ id: 9, name: "New one" }));
    fireEvent.click(check("Cat"));
    fireEvent.click(bar().getByRole("button", { name: "Move to" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "New folder" }));
    fireEvent.change(screen.getByLabelText("Name of the folder"), { target: { value: "New one" } });
    fireEvent.click(screen.getByRole("button", { name: "Make folder and move" }));
    await waitFor(() => expect(fake.requestsTo("PUT /frame/library/place").map((r) => r.req.body)).toEqual([{ items: [CAT.id], folder: 9 }]));
  });

  it("leaves the others selected when one of them is moved by its own list", async () => {
    await open();
    for (const name of ["Paper boat", "Cat", "Mug"]) fireEvent.click(check(name));
    fireEvent.change(screen.getByLabelText("Folder for Mug"), { target: { value: "2" } });
    await waitFor(() => expect(chosen()).toEqual(["Paper boat", "Cat"]));
  });

  it("drags everything selected with one of them, and another thing alone", async () => {
    const fake = await open();
    const words: string[] = [];
    const dataTransfer = { setData: (_type: string, text: string) => words.push(text), effectAllowed: "" };
    const drag = (name: string): void => {
      fireEvent.dragStart(tile(name), { dataTransfer });
      fireEvent.drop(screen.getByRole("button", { name: /^Blog/ }), { dataTransfer });
    };
    const sent = () => fake.requestsTo("PUT /frame/library/place").map((r) => (r.req.body as { items: string[] }).items);
    fireEvent.click(check("Cat"));
    fireEvent.click(check("Mug"));
    drag("Paper boat");
    expect(words).toEqual(["Paper boat"]);
    await waitFor(() => expect(sent()).toEqual([[BOAT.id]]));
    await waitFor(() => expect(screen.getByLabelText<HTMLSelectElement>("Folder for Paper boat").disabled).toBe(false));
    expect(chosen()).toEqual(["Cat", "Mug"]);
    fireEvent.click(check("Paper boat"));
    // The mug is there already, which the kernel takes as moved: all three leave the selection.
    drag("Cat");
    await waitFor(() => expect(sent()).toEqual([[BOAT.id], [BOAT.id, CAT.id, MUG.id]]));
    await waitFor(() => expect(chosen()).toEqual([]));
    // Nothing is asked when it is all there.
    drag("Mug");
    await new Promise((go) => setTimeout(go, 30));
    expect(sent()).toHaveLength(2);
  });
});

describe("deleting", () => {
  const ask = () => fireEvent.click(bar().getByRole("button", { name: "Delete" }));

  it("asks once, sends what was shown, and keeps selected what couldn't go, with why", async () => {
    const fake = await open();
    fake.route("POST /frame/library/delete", () => ok({ deleted: [CAT.id, FILM.id], failed: [{ item: MUG.id, error: "being_made", message: "it's being made right now" }] }));
    for (const name of ["Cat", "Mug", "Red umbrella"]) fireEvent.click(check(name));
    ask();
    const dialog = screen.getByRole("alertdialog");
    expect(dialog.textContent).toContain("Delete 3 things?");
    expect(dialog.textContent).toContain("The film Red umbrella goes with everything in it: 3 things.");
    expect(dialog.textContent).toContain("You had approved 3 of them.");
    expect(dialog.textContent).toContain("They go to the Trash, 124.2 MB. You can take them back out until you empty it, and only then is the space free again.");
    fireEvent.click(within(dialog).getByRole("button", { name: /^Cancel/ }));
    expect(fake.requestsTo("POST /frame/library/delete")).toHaveLength(0);
    expect(chosen()).toHaveLength(3);
    ask();
    fireEvent.click(screen.getByRole("button", { name: "Move to Trash" }));
    expect((await screen.findByTestId("frame-left")).textContent).toBe("1 of 3 wasn’t deleted:Mug: it's being made right now.");
    expect(chosen()).toEqual(["Mug"]);
    expect(fake.requestsTo("POST /frame/library/delete").map((r) => r.req.body)).toEqual([
      { items: [{ item: CAT.id, made: null, approved: 0, gone: false }, { item: MUG.id, made: null, approved: 1, gone: false }, { item: FILM.id, made: 3, approved: 2, gone: false }] },
    ]);
    fireEvent.click(screen.getByRole("button", { name: "Close this message" }));
    expect(screen.queryByTestId("frame-left")).toBeNull();
  });

  it("says plainly when the kernel refuses, and keeps the selection", async () => {
    const fake = await open();
    fake.route("POST /frame/library/delete", () => ({ ok: false, status: 409, body: { error: "kill_switch_engaged", message: "everything is stopped: nothing is deleted until you resume" } }) as never);
    fireEvent.click(check("Cat"));
    ask();
    fireEvent.click(screen.getByRole("button", { name: "Move to Trash" }));
    expect((await screen.findByTestId("frame-together-problem")).textContent).toContain("Everything is stopped");
    expect(chosen()).toEqual(["Cat"]);
  });

  it("never says that nothing was deleted or moved when the answer is lost, and shows what is really there", async () => {
    let items = shelf().items;
    const fake = await open(() => shelf({ items }));
    const lost = (reason: string) => ({ ok: false, status: 0, connection: { state: "unreachable", reason } }) as never;
    fake.route("POST /frame/library/delete", () => {
      items = items.filter((i) => i.id !== CAT.id);
      return lost("timeout");
    });
    for (const name of ["Cat", "Mug"]) fireEvent.click(check(name));
    ask();
    fireEvent.click(screen.getByRole("button", { name: "Move to Trash" }));
    await screen.findByTestId("frame-together-problem");
    const said = () => screen.getByTestId("frame-together-problem").textContent;
    expect(said()).toContain("The kernel took too long to answer, so Studio can't tell if that worked. See what the Library and the Trash hold before you try again.");
    await waitFor(() => expect(screen.queryByRole("checkbox", { name: "Select Cat" })).toBeNull());
    expect(chosen()).toEqual(["Mug"]);
    fake.route("PUT /frame/library/place", () => lost("connection_dropped"));
    fireEvent.click(bar().getByRole("button", { name: "Move to" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Shop" }));
    await waitFor(() => expect(said()).toContain("The connection to the kernel broke off, so Studio can't tell if that worked."));
    expect(said()).not.toMatch(/nothing was|where it was/i);
  });

  it("asks nothing where there is no Trash, and says why; a missing film can still go", async () => {
    await open(() => shelf({ no_trash: "Studio can't find this computer's Trash", items: [BOAT, item("project:8", "film", "Lost", { who: null, gone: true, size: null })] }));
    fireEvent.click(check("Paper boat"));
    ask();
    expect(screen.getByTestId("frame-together-problem").textContent).toBe("Nothing was deleted: Studio can't find this computer's Trash.");
    expect(screen.queryByRole("alertdialog")).toBeNull();
    fireEvent.click(check("Paper boat"));
    fireEvent.click(check("Lost"));
    ask();
    expect(screen.getByRole("alertdialog").textContent).toContain("Take Lost off the list?Its folder is already missing from your computer.");
  });

  it("works inside a film, where nothing can be moved", async () => {
    const fake = fakeBridge();
    const poster = item("in:7:photo:poster", "still", "poster", { approved: 1, size: mb(3) });
    fake.route("GET /frame/projects/:id", () => ok({ id: 7, kind: "film", name: "Red umbrella", gone: false, items: [poster, item("in:7:photo:end", "still", "end")], made: MADE, no_trash: null }));
    fake.route("POST /frame/library/delete", () => ok({ deleted: [poster.id], failed: [] }));
    Object.defineProperty(window, "api", { value: fake.bridge, configurable: true });
    window.location.hash = "#/frame/library/project/7";
    render(<FrameScreen pollMs={10} />);
    fireEvent.click(await screen.findByRole("checkbox", { name: "Select Poster" }));
    expect(screen.getByTestId("frame-total").textContent).toBe("4 MB");
    expect(bar().queryByRole("button", { name: "Move to" })).toBeNull();
    ask();
    expect(screen.getByRole("alertdialog").textContent).toContain("Delete Poster?You had approved it.Where the film uses it, it will be missing.It goes to the Trash, 3 MB.");
    fireEvent.click(screen.getByRole("button", { name: "Move to Trash" }));
    await waitFor(() => expect(chosen()).toEqual([]));
  });

  it("names what goes, for each kind of selection", () => {
    expect(deleteWords([BOAT]).title).toBe("Delete Paper boat?");
    expect(deleteWords([FILM])).toMatchObject({ title: "Delete the film Red umbrella?", lines: ["Everything in it goes too: 3 things.", "You had approved 2 of them.", expect.stringContaining("It goes to the Trash, 100 MB.")] });
    expect(deleteWords([{ ...FILM, inside: null, approved: 0, size: null }]).lines).toEqual(["Everything in it goes too.", expect.stringMatching(/^It goes to the Trash\. /)]);
    expect(deleteWords([BOAT, { ...FILM, gone: true }]).lines).toEqual([expect.stringContaining("They go to the Trash, 1 MB."), "Red umbrella is only taken off the list: the folder is already missing."]);
  });
});

// Without the page: drawing hundreds of things took seconds on a slow computer, and nothing here is about what is drawn.
describe("more than the kernel takes at once", () => {
  const many = (n: number): readonly FrameItem[] => Array.from({ length: n }, (_, i) => item(`made:photo:p${i}`, "still", `p${i}`));
  const hook = () => {
    const fake = fakeBridge();
    const dropped: string[] = [];
    const selecting = { drop: (ids: ReadonlySet<string>) => void dropped.push(...ids) } as unknown as Selecting;
    return { fake, dropped, now: renderHook(() => useTogether(fake.bridge, selecting, () => undefined)).result };
  };

  it("is sent in parts", async () => {
    const { fake, dropped, now } = hook();
    fake.route("POST /frame/library/delete", () => ok({ deleted: [], failed: [] }));
    await act(() => now.current.remove(many(451)));
    expect(fake.requestsTo("POST /frame/library/delete").map((r) => (r.req.body as { items: unknown[] }).items.length)).toEqual([200, 200, 51]);
    expect([dropped.length, now.current.problem]).toEqual([451, null]);
  });

  it("says that the rest wasn't moved when an earlier part was, and keeps the rest selected", async () => {
    const { fake, dropped, now } = hook();
    let asked = 0;
    fake.route("PUT /frame/library/place", () => (++asked === 1 ? ok({ moved: [], failed: [] }) : ({ ok: false, status: 404, body: { error: "folder_not_found", message: "that folder isn't there any more" } } as never)));
    const items = many(251);
    await act(() => now.current.move(items, 2));
    expect(now.current.problem?.text).toContain("The rest wasn’t moved");
    expect(dropped).toEqual(items.slice(0, 200).map((i) => i.id));
  });
});

describe("how much room things take", () => {
  it("is said with each thing, for what is shown, and sorts by it", async () => {
    await open();
    expect(within(tile("Mug")).getByText("Finished, 4.2 MB")).toBeTruthy();
    expect(within(tile("Red umbrella")).getByText("3 things made in it, 100 MB")).toBeTruthy();
    expect(screen.getByTestId("frame-total").textContent).toBe("125.2 MB");
    fireEvent.change(screen.getByLabelText("Sort"), { target: { value: "size" } });
    expect(screen.getAllByTestId("frame-item").map((i) => i.querySelector("strong")?.textContent)).toEqual(["Red umbrella", "Cat", "Mug", "Paper boat"]);
    fireEvent.click(screen.getByRole("button", { name: /^Blog/ }));
    expect(screen.getByTestId("frame-total").textContent).toBe("4.2 MB");
  });

  it("is never a wrong number", async () => {
    await open(() => shelf({ items: [BOAT, { ...CAT, size: null }] }));
    expect(screen.queryByTestId("frame-total")).toBeNull();
    expect(within(tile("Cat")).getByText("Finished")).toBeTruthy();
    expect(totalOf([BOAT, { gone: false, size: { bytes: 0, more: true } }])).toEqual({ bytes: 1e6, more: true });
    expect(totalOf([BOAT, { gone: true, size: null }])).toEqual(mb(1));
    expect([null, { bytes: 0, more: true }, { bytes: 0, more: false }, { bytes: 999, more: false }, { bytes: 1, more: false }, mb(0.5), mb(4.25, true), mb(4.29, true), mb(1234), mb(2e6)].map(sizeWords)).toEqual(["", "", "0 bytes", "999 bytes", "1 byte", "500 KB", "over 4.2 MB", "over 4.2 MB", "1.23 GB", "2 TB"]);
  });
});
